import {
  getLocalCalendarParts,
  parseExpenseText,
  parseExplicitTimezoneOffsetMinutes,
  repairSwappedTwoDigitYear,
  toIsoAtLocalTime,
} from './lib/aiParser.js';
import { json } from './lib/json.js';

const SUPPORTED_CURRENCIES = new Set(['CNY', 'USD', 'JPY', 'EUR', 'HKD', 'GBP', 'KRW', 'AMD']);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function formatUtcOffsetLabel(timezoneOffsetMinutes) {
  if (timezoneOffsetMinutes === null) return '';
  const totalEastMinutes = -timezoneOffsetMinutes;
  const sign = totalEastMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(totalEastMinutes);
  const hours = String(Math.floor(absMinutes / 60)).padStart(2, '0');
  const minutes = String(absMinutes % 60).padStart(2, '0');
  return `UTC${sign}${hours}:${minutes}`;
}

function buildTimeContext(formData) {
  const rawNow = String(formData.get('clientNow') ?? '').trim();
  const parsedNow = rawNow ? new Date(rawNow) : new Date();
  const now = Number.isNaN(parsedNow.getTime()) ? new Date() : parsedNow;
  const timezoneOffsetMinutes = parseExplicitTimezoneOffsetMinutes(formData.get('clientTimezoneOffsetMinutes'));
  const timeZone = String(formData.get('clientTimeZone') ?? '').trim().slice(0, 64);
  const sourceType = String(formData.get('sourceType') ?? '').trim();

  return {
    now,
    timezoneOffsetMinutes,
    timeZone,
    sourceType,
  };
}

function formatReferenceTimeLine(timeContext = {}) {
  const now = timeContext.now instanceof Date && !Number.isNaN(timeContext.now.getTime())
    ? timeContext.now
    : new Date();
  if (timeContext.timezoneOffsetMinutes === null || timeContext.timezoneOffsetMinutes === undefined) {
    return `当前参考时间（UTC）：${now.toISOString().slice(0, 16).replace('T', ' ')}`;
  }
  const parts = getLocalCalendarParts(now, timeContext.timezoneOffsetMinutes);
  const pad2 = (n) => String(n).padStart(2, '0');
  const dateLabel = `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
  const tzPieces = [formatUtcOffsetLabel(timeContext.timezoneOffsetMinutes), timeContext.timeZone].filter(Boolean);
  return `当前参考本地时间：${dateLabel}${tzPieces.length ? `（${tzPieces.join(' ')}）` : ''}`;
}

function expenseDraftSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['amount', 'currency', 'description', 'payerName', 'participantNames', 'confidence', 'createdAt', 'category'],
    properties: {
      amount: { type: 'number', minimum: 0 },
      currency: { type: 'string', enum: Array.from(SUPPORTED_CURRENCIES) },
      description: { type: 'string' },
      category: { type: 'string', enum: ['餐饮', '交通', '住宿', '购物', '门票', '日用品', '房租', '水电', '其他'] },
      payerName: { type: 'string' },
      participantNames: {
        type: 'array',
        items: { type: 'string' },
      },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      createdAt: { type: 'string' },
    },
  };
}

function expenseDraftPrompt(sourceType, timeContext = {}) {
  return [
    '你是中文共享记账工具的账单识别器。',
    '请识别一笔最主要的共同支出。',
    '如果来源是聊天记录，请结合上下文判断金额、币种、描述、付款人和参与人。',
    '如果写了“大家平分”“全员”“所有人”，participantNames 可以为空数组，让前端按当前项目全员处理。',
    formatReferenceTimeLine(timeContext),
    '注意日期格式消歧：境外及亚美尼亚/欧洲 POS 小票常印 DD.MM.YY、DD/MM/YY 或 DD.MM.YYYY（日.月.年，例如 29.08.26 表示 2026-08-29，05.09.26 表示 2026-09-05），切勿把日期 DD 当作年份 20DD。',
    '只返回 JSON，不要解释。字段：amount 数字；currency 三位大写币种，支持 CNY/USD/JPY/EUR/HKD/GBP/KRW/AMD；description 简短中文或原文商户描述；category 为 餐饮/交通/住宿/购物/门票/日用品/房租/水电/其他 之一；payerName 付款人昵称或空字符串；participantNames 参与人昵称数组；confidence 0 到 1；createdAt 请输出账单上的本地消费时间，格式为不带 Z 的 YYYY-MM-DDTHH:mm:ss（若仅有日期无时间则填 12:00:00；若原文已显式写明时区偏移则保留该偏移；无法判断日期时间则返回空字符串）。',
    `来源类型：${sourceType}`,
  ].join('\n');
}

function getRuntimeEnv(env) {
  return env ?? globalThis.process?.env ?? {};
}

function getSupabaseConfig(env) {
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY;

  if (!url || !key) return null;
  return { url, key };
}

function sourceReference({ sourceType, text, file }) {
  if (sourceType === 'text') {
    return String(text ?? '').trim().slice(0, 500) || null;
  }

  if (file && typeof file === 'object') {
    return file.name ? String(file.name).slice(0, 160) : null;
  }

  return null;
}

function isZeroUtcSuffix(suffix) {
  if (!suffix) return false;
  const upper = suffix.toUpperCase();
  return upper === 'Z' || upper === '+00:00' || upper === '+0000' || upper === '-00:00' || upper === '-0000';
}

export function normalizeDraftCreatedAt(rawValue, timeContext = {}) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return '';

  const refNow = timeContext.now instanceof Date && !Number.isNaN(timeContext.now.getTime())
    ? timeContext.now
    : new Date();
  const timezoneOffsetMinutes = timeContext.timezoneOffsetMinutes ?? null;
  const sourceType = String(timeContext.sourceType ?? '');

  const dateOnly = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const repaired = repairSwappedTwoDigitYear(
      { year: Number(dateOnly[1]), month: Number(dateOnly[2]), day: Number(dateOnly[3]) },
      refNow,
      timezoneOffsetMinutes,
    );
    return toIsoAtLocalTime({
      ...repaired,
      hour: 12,
      minute: 0,
      second: 0,
      timezoneOffsetMinutes,
    });
  }

  const isoLike = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i);
  if (isoLike) {
    const repaired = repairSwappedTwoDigitYear(
      { year: Number(isoLike[1]), month: Number(isoLike[2]), day: Number(isoLike[3]) },
      refNow,
      timezoneOffsetMinutes,
    );
    const hour = Number(isoLike[4]);
    const minute = Number(isoLike[5]);
    const second = isoLike[6] ? Number(isoLike[6]) : 0;
    const tzSuffix = isoLike[7] ?? '';
    const treatZeroUtcAsClientLocal = (
      isZeroUtcSuffix(tzSuffix)
      && timezoneOffsetMinutes !== null
      && (sourceType === 'photo' || sourceType === 'screenshot')
    );

    if (!tzSuffix || treatZeroUtcAsClientLocal) {
      return toIsoAtLocalTime({
        ...repaired,
        hour,
        minute,
        second,
        timezoneOffsetMinutes,
      });
    }

    const normalizedSuffix = /^[+-]\d{4}$/.test(tzSuffix)
      ? `${tzSuffix.slice(0, 3)}:${tzSuffix.slice(3)}`
      : tzSuffix;
    const pad2 = (n) => String(n).padStart(2, '0');
    const pad4 = (n) => String(n).padStart(4, '0');
    const rebuilt = `${pad4(repaired.year)}-${pad2(repaired.month)}-${pad2(repaired.day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${normalizedSuffix}`;
    const rebuiltDate = new Date(rebuilt);
    return Number.isNaN(rebuiltDate.getTime()) ? '' : rebuiltDate.toISOString();
  }

  const fallbackDate = new Date(raw);
  return Number.isNaN(fallbackDate.getTime()) ? '' : fallbackDate.toISOString();
}

function normalizeDraft(draft, fallback = {}, timeContext = {}) {
  const amount = Number(draft?.amount);
  const currency = String(draft?.currency ?? fallback.currency ?? 'CNY').toUpperCase();
  const description = String(draft?.description ?? fallback.description ?? '').trim();
  const category = String(draft?.category ?? fallback.category ?? '其他').trim();
  const confidence = Number(draft?.confidence);
  const rawCreatedAt = String(draft?.createdAt ?? fallback.createdAt ?? '').trim();

  return {
    amount: Number.isFinite(amount) && amount >= 0 ? amount : 0,
    currency: SUPPORTED_CURRENCIES.has(currency) ? currency : 'CNY',
    description: description.slice(0, 80) || '未命名账单',
    category: ['餐饮', '交通', '住宿', '购物', '门票', '日用品', '房租', '水电', '其他'].includes(category) ? category : '其他',
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    payerName: String(draft?.payerName ?? '').trim(),
    participantNames: Array.isArray(draft?.participantNames)
      ? draft.participantNames.map((name) => String(name).trim()).filter(Boolean)
      : [],
    createdAt: normalizeDraftCreatedAt(rawCreatedAt, timeContext),
  };
}

async function persistAiDraft({ env, projectId, sourceType, sourceRef, draft }) {
  const config = getSupabaseConfig(env);
  if (!config) return null;

  const response = await fetch(`${config.url.replace(/\/$/, '')}/rest/v1/ai_drafts`, {
    method: 'POST',
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({
      project_id: projectId,
      source_type: sourceType,
      source_ref: sourceRef,
      draft_payload: draft,
      status: 'draft',
    }),
  });

  if (!response.ok) return null;

  const rows = await response.json();
  return Array.isArray(rows) ? rows[0] : null;
}

async function draftResponse({ env, projectId, sourceType, sourceRef, draft, note }) {
  const aiDraft = await persistAiDraft({ env, projectId, sourceType, sourceRef, draft });

  return json({
    sourceType,
    draft,
    status: 'draft',
    aiDraftId: aiDraft?.id,
    persisted: Boolean(aiDraft?.id),
    ...(note ? { note } : {}),
  });
}

async function requestOpenAiDraft(input, env, timeContext = {}) {
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: env.OPENAI_VISION_MODEL || 'gpt-4.1-mini',
      input,
      text: {
        format: {
          type: 'json_schema',
          name: 'expense_draft',
          schema: expenseDraftSchema(),
          strict: true,
        },
      },
    }),
  });

  if (!response.ok) {
    throw new Error('OpenAI draft parsing failed');
  }

  return normalizeDraft(extractResponseJson(await response.json()), {}, timeContext);
}

async function parseTextWithOpenAI({ text, sourceType, env, timeContext = {} }) {
  return requestOpenAiDraft([
    {
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: `${expenseDraftPrompt(sourceType, timeContext)}\n\n账单文字：\n${text}`,
        },
      ],
    },
  ], env, timeContext);
}

function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = '';

  for (let index = 0; index < bytes.length; index += 0x8000) {
    const chunk = bytes.subarray(index, index + 0x8000);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

async function fileToDataUrl(file) {
  if (!file || typeof file.arrayBuffer !== 'function') return null;
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image is too large');
  }

  const mimeType = file.type || 'image/jpeg';
  return `data:${mimeType};base64,${arrayBufferToBase64(await file.arrayBuffer())}`;
}

function extractResponseJson(payload) {
  const outputText = payload.output_text
    ?? payload.output
      ?.flatMap((item) => item.content ?? [])
      .map((content) => content.text ?? '')
      .join('');

  if (!outputText) {
    throw new Error('AI response did not include text output');
  }

  return JSON.parse(outputText);
}

async function parseImageWithOpenAI({ file, sourceType, env, timeContext = {} }) {
  const imageUrl = await fileToDataUrl(file);
  if (!imageUrl) {
    throw new Error('Missing image file');
  }

  return requestOpenAiDraft([
    {
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: expenseDraftPrompt(sourceType, timeContext),
        },
        {
          type: 'input_image',
          image_url: imageUrl,
        },
      ],
    },
  ], env, timeContext);
}

export default async function handler(request, env) {
  const runtimeEnv = getRuntimeEnv(env);

  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const formData = await request.formData();
  const projectId = formData.get('projectId');
  const sourceType = formData.get('sourceType');
  const text = formData.get('text');
  const file = formData.get('file');
  const sourceRef = sourceReference({ sourceType, text, file });
  const timeContext = buildTimeContext(formData);

  if (!projectId || !sourceType) {
    return json({ error: 'Missing projectId or sourceType' }, 400);
  }

  if (sourceType === 'text') {
    if (runtimeEnv.OPENAI_API_KEY) {
      try {
        return draftResponse({
          env: runtimeEnv,
          projectId,
          sourceType,
          sourceRef,
          draft: await parseTextWithOpenAI({ text, sourceType, env: runtimeEnv, timeContext }),
        });
      } catch {
        // Fall through to deterministic parsing so text entry remains usable.
      }
    }

    return draftResponse({
      env: runtimeEnv,
      projectId,
      sourceType,
      sourceRef,
      draft: normalizeDraft(
        parseExpenseText(text, timeContext.now, {
          timezoneOffsetMinutes: timeContext.timezoneOffsetMinutes,
        }),
        {},
        timeContext,
      ),
    });
  }

  if (file && runtimeEnv.OPENAI_API_KEY) {
    try {
      return draftResponse({
        env: runtimeEnv,
        projectId,
        sourceType,
        sourceRef,
        draft: await parseImageWithOpenAI({ file, sourceType, env: runtimeEnv, timeContext }),
      });
    } catch (error) {
      return json({ error: error.message || 'Image parsing failed' }, 502);
    }
  }

  return draftResponse({
    env: runtimeEnv,
    projectId,
    sourceType,
    sourceRef,
    draft: {
      amount: 0,
      currency: 'CNY',
      description: '',
      payerName: '',
      participantNames: [],
      confidence: 0,
    },
    note: 'No AI provider configured; user must complete the draft manually.',
  });
}
