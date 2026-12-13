import { afterEach, describe, expect, it, vi } from 'vitest';
import handler from './ai-drafts.js';

async function postAiDraft(formData) {
  return handler(new Request('http://localhost/api/ai-drafts', {
    method: 'POST',
    body: formData,
  }));
}

function disableSupabasePersistence() {
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('VITE_SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  vi.stubEnv('SUPABASE_ANON_KEY', '');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
}

describe('ai draft endpoint', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('returns a normalized draft for text input', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    disableSupabasePersistence();

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'text');
    formData.set('text', '东京便利店 JPY 1280 Ivan 已付');

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      sourceType: 'text',
      status: 'draft',
      draft: {
        amount: 1280,
        currency: 'JPY',
      },
    });
  });

  it('keeps AMD text drafts as Armenian dram', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    disableSupabasePersistence();

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'text');
    formData.set('text', 'Yerevan dinner AMD 12000 Ivan 已付');

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.draft).toMatchObject({
      amount: 12000,
      currency: 'AMD',
    });
  });

  it('persists text drafts to Supabase when backend credentials are configured', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      expect(String(url)).toBe('https://example.supabase.co/rest/v1/ai_drafts');
      expect(options.headers.apikey).toBe('anon-key');
      expect(options.headers.Authorization).toBe('Bearer anon-key');
      expect(options.headers.Prefer).toBe('return=representation');
      expect(JSON.parse(options.body)).toMatchObject({
        project_id: 'project-1',
        source_type: 'text',
        source_ref: '东京便利店 JPY 1280 Ivan 已付',
        status: 'draft',
        draft_payload: {
          amount: 1280,
          currency: 'JPY',
        },
      });

      return new Response(JSON.stringify([{ id: 'draft-1' }]), { status: 201 });
    }));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'text');
    formData.set('text', '东京便利店 JPY 1280 Ivan 已付');

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      aiDraftId: 'draft-1',
      persisted: true,
      draft: {
        amount: 1280,
        currency: 'JPY',
      },
    });
  });

  it('keeps returning a draft when Supabase persistence fails', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('failed', { status: 500 })));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'text');
    formData.set('text', '晚餐 ¥88 Ivan 已付');

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      persisted: false,
      draft: {
        amount: 88,
        currency: 'CNY',
      },
    });
  });

  it('uses OpenAI structured parsing for text input when configured', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    disableSupabasePersistence();
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      const body = JSON.parse(options.body);
      const schema = body.text.format.schema;
      const prompt = body.input[0].content[0].text;

      expect(prompt).toContain('账单文字');
      expect(prompt).toContain('张三 已付');
      expect(schema.required).toContain('payerName');
      expect(schema.required).toContain('participantNames');
      expect(schema.required).toContain('createdAt');
      expect(schema.required).toContain('category');
      expect(schema.properties.currency.enum).toContain('AMD');

      return new Response(JSON.stringify({
        output_text: JSON.stringify({
          amount: 96,
          currency: 'CNY',
          description: '打车',
          category: '交通',
          payerName: '张三',
          participantNames: ['小陈', 'Ivan'],
          confidence: 0.9,
          createdAt: '2026-06-14T12:30:00.000Z',
        }),
      }), { status: 200 });
    }));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'text');
    formData.set('text', '张三 已付 打车 ¥96，平分 小陈 Ivan');

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.draft).toMatchObject({
      amount: 96,
      currency: 'CNY',
      description: '打车',
      category: '交通',
      payerName: '张三',
      participantNames: ['小陈', 'Ivan'],
      createdAt: '2026-06-14T12:30:00.000Z',
    });
  });

  it('falls back to deterministic text parsing when OpenAI text parsing fails', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    disableSupabasePersistence();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('failed', { status: 500 })));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'text');
    formData.set('text', '东京便利店 JPY 1280 Ivan 已付');

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.draft).toMatchObject({
      amount: 1280,
      currency: 'JPY',
    });
  });

  it('returns an empty manual draft for images without an AI provider', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    disableSupabasePersistence();

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'screenshot');
    formData.set('file', new File(['fake-image'], 'wechat-pay.png', { type: 'image/png' }));

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      sourceType: 'screenshot',
      status: 'draft',
      draft: {
        amount: 0,
        currency: 'CNY',
        description: '',
        payerName: '',
        participantNames: [],
        confidence: 0,
      },
    });
  });

  it('asks OpenAI image parsing for payer and participant names', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    disableSupabasePersistence();
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      const body = JSON.parse(options.body);
      const schema = body.text.format.schema;

      expect(schema.required).toContain('payerName');
      expect(schema.required).toContain('participantNames');
      expect(schema.required).toContain('createdAt');
      expect(schema.required).toContain('category');
      expect(schema.properties.participantNames.type).toBe('array');

      return new Response(JSON.stringify({
        output_text: JSON.stringify({
          amount: 88,
          currency: 'CNY',
          description: '微信支付晚餐',
          category: '餐饮',
          payerName: '张三',
          participantNames: ['张三', 'Ivan'],
          confidence: 0.91,
          createdAt: '',
        }),
      }), { status: 200 });
    }));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'screenshot');
    formData.set('file', new File(['fake-image'], 'wechat-pay.png', { type: 'image/png' }));

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.draft).toMatchObject({
      amount: 88,
      currency: 'CNY',
      payerName: '张三',
      participantNames: ['张三', 'Ivan'],
      confidence: 0.91,
    });
  });

  it('converts receipt wall-clock timestamps using client timezone offset and repairs swapped DD.MM.YY years', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    disableSupabasePersistence();
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      const body = JSON.parse(options.body);
      const prompt = body.input[0].content[0].text;

      expect(prompt).toContain('2026-08-29 12:55');
      expect(prompt).toContain('UTC+04:00');
      expect(prompt).toContain('DD.MM.YY');

      return new Response(JSON.stringify({
        output_text: JSON.stringify({
          amount: 5400,
          currency: 'AMD',
          description: '超市购物',
          category: '购物',
          payerName: '',
          participantNames: [],
          confidence: 0.92,
          // Simulates LLM misreading "29.08.26 12:54" as 2029-08-26 and appending fake Z
          createdAt: '2029-08-26T12:54:00Z',
        }),
      }), { status: 200 });
    }));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'photo');
    formData.set('clientNow', '2026-08-29T08:55:48.417Z');
    formData.set('clientTimeZone', 'Asia/Yerevan');
    formData.set('clientTimezoneOffsetMinutes', '-240');
    formData.set('file', new File(['fake-receipt'], 'receipt.jpg', { type: 'image/jpeg' }));

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.draft.createdAt).toBe('2026-08-29T08:54:00.000Z');
  });

  it('interprets timezone-less local receipt time in client timezone so evening bills do not roll to next day', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    disableSupabasePersistence();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      output_text: JSON.stringify({
        amount: 3200,
        currency: 'AMD',
        description: '购物小票',
        category: '购物',
        payerName: '',
        participantNames: [],
        confidence: 0.95,
        createdAt: '2026-06-21T20:52:00',
      }),
    }), { status: 200 })));

    const formData = new FormData();
    formData.set('projectId', 'project-1');
    formData.set('sourceType', 'photo');
    formData.set('clientNow', '2026-06-21T16:54:06.683Z');
    formData.set('clientTimeZone', 'Asia/Yerevan');
    formData.set('clientTimezoneOffsetMinutes', '-240');
    formData.set('file', new File(['fake-receipt'], 'receipt.jpg', { type: 'image/jpeg' }));

    const response = await postAiDraft(formData);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.draft.createdAt).toBe('2026-06-21T16:52:00.000Z');
  });

  it('handles UTC+0 (offset 0), half-hour offsets (-330), and colon-less timezone suffixes (+0400)', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    disableSupabasePersistence();

    // 1) London UTC+0 (offset 0) must not drop 0 as falsy
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      const prompt = JSON.parse(options.body).input[0].content[0].text;
      expect(prompt).toContain('UTC+00:00');
      return new Response(JSON.stringify({
        output_text: JSON.stringify({
          amount: 15,
          currency: 'GBP',
          description: 'Lunch',
          category: '餐饮',
          payerName: '',
          participantNames: [],
          confidence: 0.9,
          createdAt: '2026-12-13T13:20:00',
        }),
      }), { status: 200 });
    }));

    const fdZero = new FormData();
    fdZero.set('projectId', 'project-1');
    fdZero.set('sourceType', 'photo');
    fdZero.set('clientNow', '2026-12-13T13:25:00.000Z');
    fdZero.set('clientTimezoneOffsetMinutes', '0');
    fdZero.set('file', new File(['x'], 'uk.jpg', { type: 'image/jpeg' }));
    expect((await (await postAiDraft(fdZero)).json()).draft.createdAt).toBe('2026-12-13T13:20:00.000Z');

    // 2) Half-hour offset (-330 = UTC+05:30) and colon-less +0400 suffix
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      output_text: JSON.stringify({
        amount: 20,
        currency: 'USD',
        description: 'Taxi',
        category: '交通',
        payerName: '',
        participantNames: [],
        confidence: 0.9,
        createdAt: '2026-12-13T16:05:00+0400',
      }),
    }), { status: 200 })));

    const fdHalf = new FormData();
    fdHalf.set('projectId', 'project-1');
    fdHalf.set('sourceType', 'text');
    fdHalf.set('text', 'Taxi $20');
    fdHalf.set('clientNow', '2026-12-13T12:10:00.000Z');
    fdHalf.set('clientTimezoneOffsetMinutes', '-330');
    expect((await (await postAiDraft(fdHalf)).json()).draft.createdAt).toBe('2026-12-13T12:05:00.000Z');
  });
});
