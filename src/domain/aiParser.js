const CURRENCY_PATTERNS = [
  { currency: 'USD', regex: /\$\s?(\d+(?:\.\d{1,2})?)/ },
  { currency: 'CNY', regex: /(?:¥|RMB|CNY)\s?(\d+(?:\.\d{1,2})?)/i },
  { currency: 'JPY', regex: /(?:JPY|日元)\s?(\d+(?:\.\d{1,2})?)/i },
  { currency: 'EUR', regex: /€\s?(\d+(?:\.\d{1,2})?)/ },
  { currency: 'HKD', regex: /(?:HKD|港币)\s?(\d+(?:\.\d{1,2})?)/i },
  { currency: 'GBP', regex: /£\s?(\d+(?:\.\d{1,2})?)/ },
  { currency: 'KRW', regex: /₩\s?(\d+(?:\.\d{1,2})?)/ },
  { currency: 'AMD', regex: /(?:AMD|֏|դրամ)\s?(\d+(?:\.\d{1,2})?)/i },
];

const CATEGORY_PATTERNS = [
  { category: '餐饮', regex: /餐|饭|晚餐|午餐|早餐|夜宵|咖啡|奶茶|火锅|烧烤|食堂|餐厅|便利店|Starbucks|coffee/i },
  { category: '交通', regex: /打车|出租|地铁|公交|高铁|火车|机票|航班|滴滴|Uber|taxi|车费/i },
  { category: '住宿', regex: /酒店|民宿|住宿|房费|Airbnb|hotel/i },
  { category: '购物', regex: /购物|超市|商场|衣服|鞋|包|免税|买了/i },
  { category: '门票', regex: /门票|票|景区|博物馆|演唱会|电影|展览/i },
  { category: '日用品', regex: /日用品|纸巾|洗衣|清洁|牙膏|洗发|沐浴|用品/i },
  { category: '房租', regex: /房租|租金|rent/i },
  { category: '水电', regex: /水电|电费|水费|燃气|煤气|网费|宽带|物业/i },
];

function inferCategory(source) {
  const text = String(source ?? '');
  return CATEGORY_PATTERNS.find((item) => item.regex.test(text))?.category ?? '其他';
}

export function parseExplicitTimezoneOffsetMinutes(offsetValue) {
  if (offsetValue === undefined || offsetValue === null || String(offsetValue).trim() === '') {
    return null;
  }
  const parsed = Number(offsetValue);
  if (!Number.isFinite(parsed) || parsed < -840 || parsed > 840) {
    return null;
  }
  return Math.trunc(parsed);
}

export function getLocalCalendarParts(date = new Date(), timezoneOffsetMinutes = null) {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const explicitOffset = parseExplicitTimezoneOffsetMinutes(timezoneOffsetMinutes);

  if (explicitOffset === null) {
    return {
      year: safeDate.getFullYear(),
      month: safeDate.getMonth() + 1,
      day: safeDate.getDate(),
      hour: safeDate.getHours(),
      minute: safeDate.getMinutes(),
      second: safeDate.getSeconds(),
    };
  }

  const shifted = new Date(safeDate.getTime() - explicitOffset * 60000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

export function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year
    && probe.getUTCMonth() === month - 1
    && probe.getUTCDate() === day
  );
}

export function toIsoAtLocalTime({
  year,
  month,
  day,
  hour = 12,
  minute = 0,
  second = 0,
  timezoneOffsetMinutes = null,
}) {
  if (!isValidCalendarDate(year, month, day)) return '';
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return '';

  const explicitOffset = parseExplicitTimezoneOffsetMinutes(timezoneOffsetMinutes);
  if (explicitOffset === null) {
    const date = new Date(year, month - 1, day, hour, minute, second, 0);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
  }

  const wallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  return new Date(wallUtcMs + explicitOffset * 60000).toISOString();
}

export function repairSwappedTwoDigitYear(
  { year, month, day },
  referenceDate = new Date(),
  timezoneOffsetMinutes = null,
) {
  const safeRef = Number.isNaN(referenceDate.getTime()) ? new Date() : referenceDate;
  const { year: refYear } = getLocalCalendarParts(safeRef, timezoneOffsetMinutes);
  const currentTwoDigit = refYear % 100;
  const prevTwoDigit = (refYear - 1) % 100;

  if (year >= 2001 && year <= 2031 && (day === currentTwoDigit || day === prevTwoDigit)) {
    const candidateYear = day === currentTwoDigit ? refYear : refYear - 1;
    const candidateDay = year - 2000;

    if (year !== candidateYear && isValidCalendarDate(candidateYear, month, candidateDay)) {
      const rawMs = Date.UTC(year, month - 1, day, 12, 0, 0);
      const swappedMs = Date.UTC(candidateYear, month - 1, candidateDay, 12, 0, 0);
      const refMs = safeRef.getTime();
      const maxFutureMs = 48 * 3600 * 1000;
      const stalePastMs = 180 * 24 * 3600 * 1000;
      const maxSwappedAgeMs = 120 * 24 * 3600 * 1000;

      if (
        (rawMs > refMs + maxFutureMs || refMs - rawMs > stalePastMs)
        && swappedMs <= refMs + maxFutureMs
        && refMs - swappedMs <= maxSwappedAgeMs
      ) {
        return { year: candidateYear, month, day: candidateDay };
      }
    }
  }

  return { year, month, day };
}

function extractExpenseDate(source, now = new Date(), options = {}) {
  const text = String(source ?? '');
  const baseDate = Number.isNaN(now.getTime()) ? new Date() : now;
  const timezoneOffsetMinutes = parseExplicitTimezoneOffsetMinutes(options.timezoneOffsetMinutes);
  const baseParts = getLocalCalendarParts(baseDate, timezoneOffsetMinutes);
  const timeMatch = text.match(/(?:^|[^\d])([01]?\d|2[0-3])[:：]([0-5]\d)(?:[^\d]|$)/);
  const hour = timeMatch ? Number(timeMatch[1]) : 12;
  const minute = timeMatch ? Number(timeMatch[2]) : 0;

  const isoDate = text.match(/\b(20\d{2})[-/.](1[0-2]|0?[1-9])[-/.](3[01]|[12]\d|0?[1-9])\b/);
  if (isoDate) {
    return toIsoAtLocalTime({
      year: Number(isoDate[1]),
      month: Number(isoDate[2]),
      day: Number(isoDate[3]),
      hour,
      minute,
      timezoneOffsetMinutes,
    });
  }

  const dmyDate = text.match(/\b(3[01]|[12]\d|0?[1-9])[./](1[0-2]|0?[1-9])[./](20\d{2}|\d{2})\b/);
  if (dmyDate) {
    const rawYear = Number(dmyDate[3]);
    const repaired = repairSwappedTwoDigitYear(
      {
        year: rawYear < 100 ? 2000 + rawYear : rawYear,
        month: Number(dmyDate[2]),
        day: Number(dmyDate[1]),
      },
      baseDate,
      timezoneOffsetMinutes,
    );
    if (rawYear >= 100 || Math.abs(repaired.year - baseParts.year) <= 1) {
      return toIsoAtLocalTime({
        ...repaired,
        hour,
        minute,
        timezoneOffsetMinutes,
      });
    }
  }

  const chineseDate = text.match(/(?:(20\d{2})年)?(1[0-2]|0?[1-9])月(3[01]|[12]\d|0?[1-9])日?/);
  if (chineseDate) {
    return toIsoAtLocalTime({
      year: chineseDate[1] ? Number(chineseDate[1]) : baseParts.year,
      month: Number(chineseDate[2]),
      day: Number(chineseDate[3]),
      hour,
      minute,
      timezoneOffsetMinutes,
    });
  }

  const relativeDays = [
    { regex: /前天/, offset: -2 },
    { regex: /昨天|昨日/, offset: -1 },
    { regex: /今天|今日/, offset: 0 },
  ];
  const relativeDay = relativeDays.find((item) => item.regex.test(text));
  if (relativeDay) {
    const shiftedDay = new Date(Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day + relativeDay.offset));
    return toIsoAtLocalTime({
      year: shiftedDay.getUTCFullYear(),
      month: shiftedDay.getUTCMonth() + 1,
      day: shiftedDay.getUTCDate(),
      hour,
      minute,
      timezoneOffsetMinutes,
    });
  }

  if (timeMatch) {
    return toIsoAtLocalTime({
      year: baseParts.year,
      month: baseParts.month,
      day: baseParts.day,
      hour,
      minute,
      timezoneOffsetMinutes,
    });
  }

  return '';
}

function extractGenericAmount(source) {
  const text = String(source ?? '');
  const amountMatches = [...text.matchAll(/(\d+(?:\.\d{1,2})?)/g)]
    .filter((match) => {
      const previous = text.slice(Math.max(0, match.index - 2), match.index);
      const next = text.slice(match.index + match[0].length, match.index + match[0].length + 2);
      return !/[年月日:/：.-]/.test(previous + next);
    });

  return amountMatches.at(-1)?.[1];
}

export function parseExpenseText(text, now = new Date(), options = {}) {
  const source = String(text ?? '');
  const matched = CURRENCY_PATTERNS
    .map((pattern) => {
      const match = source.match(pattern.regex);
      return match ? { currency: pattern.currency, amount: Number(match[1]) } : null;
    })
    .find(Boolean);

  const genericAmount = extractGenericAmount(source);
  const createdAt = extractExpenseDate(source, now, options);

  return {
    amount: matched?.amount ?? (genericAmount ? Number(genericAmount) : 0),
    currency: matched?.currency ?? 'CNY',
    description: source.slice(0, 80) || '未命名账单',
    category: inferCategory(source),
    confidence: matched ? 0.82 : 0.42,
    createdAt,
  };
}
