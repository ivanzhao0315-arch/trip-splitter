import { describe, expect, it } from 'vitest';
import { parseExpenseText, repairSwappedTwoDigitYear } from '../../src/domain/aiParser.js';

function localIso(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

describe('parseExpenseText', () => {
  it('extracts USD amounts', () => {
    expect(parseExpenseText('Starbucks $40.00')).toMatchObject({
      amount: 40,
      currency: 'USD',
      confidence: 0.82,
    });
  });

  it('defaults ambiguous currency to CNY', () => {
    expect(parseExpenseText('晚餐 286')).toMatchObject({
      amount: 286,
      currency: 'CNY',
      confidence: 0.42,
    });
  });

  it('extracts JPY amounts from travel text', () => {
    expect(parseExpenseText('东京便利店 JPY 1280 Ivan 已付')).toMatchObject({
      amount: 1280,
      currency: 'JPY',
      category: '餐饮',
      confidence: 0.82,
    });
  });

  it('extracts Armenian dram amounts', () => {
    expect(parseExpenseText('Yerevan dinner AMD 12000 Ivan 已付')).toMatchObject({
      amount: 12000,
      currency: 'AMD',
      confidence: 0.82,
    });
  });

  it('infers expense categories from common text hints', () => {
    expect(parseExpenseText('滴滴打车 ¥96 张三 已付')).toMatchObject({ category: '交通' });
    expect(parseExpenseText('民宿房费 ¥1200 Ivan 已付')).toMatchObject({ category: '住宿' });
    expect(parseExpenseText('水电网费 ¥300 大家平分')).toMatchObject({ category: '水电' });
  });

  it('extracts Chinese month-day and time without treating date numbers as amount', () => {
    const draft = parseExpenseText('6月12日 20:30 晚餐 88 Ivan 已付', new Date('2026-06-15T08:00:00.000Z'));

    expect(draft).toMatchObject({
      amount: 88,
      currency: 'CNY',
    });
    expect(draft.createdAt).toBe(localIso(2026, 6, 12, 20, 30));
  });

  it('extracts relative dates with time', () => {
    const draft = parseExpenseText('昨天 19:45 夜宵 ¥66', new Date('2026-06-15T08:00:00.000Z'));

    expect(draft).toMatchObject({
      amount: 66,
      currency: 'CNY',
      createdAt: localIso(2026, 6, 14, 19, 45),
    });
  });

  it('parses DD.MM.YY receipt dates using client timezone offset on UTC servers', () => {
    const draft = parseExpenseText(
      '29.08.26 12:54 超市购物 AMD 5400',
      new Date('2026-08-29T08:55:48.000Z'),
      { timezoneOffsetMinutes: -240 },
    );

    expect(draft).toMatchObject({
      amount: 5400,
      currency: 'AMD',
      createdAt: '2026-08-29T08:54:00.000Z',
    });
  });

  it('computes relative days in client local calendar across UTC midnight boundary', () => {
    // 2026-06-15T21:30Z is already 2026-06-16 01:30 in UTC+4 (-240)
    const draft = parseExpenseText(
      '今天 01:15 夜宵 AMD 3000',
      new Date('2026-06-15T21:30:00.000Z'),
      { timezoneOffsetMinutes: -240 },
    );

    expect(draft.createdAt).toBe('2026-06-15T21:15:00.000Z');
  });

  it('repairs DD.MM.YY swapped into 20DD-MM-YY without touching legitimate recent cross-year dates', () => {
    expect(
      repairSwappedTwoDigitYear(
        { year: 2029, month: 8, day: 26 },
        new Date('2026-08-29T08:55:00.000Z'),
        -240,
      ),
    ).toEqual({ year: 2026, month: 8, day: 29 });

    expect(
      repairSwappedTwoDigitYear(
        { year: 2005, month: 9, day: 26 },
        new Date('2026-09-05T11:30:00.000Z'),
        -240,
      ),
    ).toEqual({ year: 2026, month: 9, day: 5 });

    // Legitimate Dec 26, 2025 receipt scanned on Jan 10, 2026 must NOT be swapped to future Dec 25, 2026
    expect(
      repairSwappedTwoDigitYear(
        { year: 2025, month: 12, day: 26 },
        new Date('2026-01-10T10:00:00.000Z'),
        -240,
      ),
    ).toEqual({ year: 2025, month: 12, day: 26 });

    // Cross-year: Dec 31, 2026 receipt ("31.12.26") scanned on Jan 2, 2027 misread as 2031-12-26 -> 2026-12-31
    expect(
      repairSwappedTwoDigitYear(
        { year: 2031, month: 12, day: 26 },
        new Date('2027-01-02T06:00:00.000Z'),
        -240,
      ),
    ).toEqual({ year: 2026, month: 12, day: 31 });

    // Future flight booking for Jan 26, 2027 scanned on Dec 14, 2026 must NOT be swapped to Jan 27, 2026
    expect(
      repairSwappedTwoDigitYear(
        { year: 2027, month: 1, day: 26 },
        new Date('2026-12-14T10:00:00.000Z'),
        -240,
      ),
    ).toEqual({ year: 2027, month: 1, day: 26 });
  });

  it('repairs Chinese YY.MM.DD text input instead of inverting it into 20DD-MM-YY', () => {
    const draft = parseExpenseText(
      '26.12.14 19:00 晚餐 ¥88',
      new Date('2026-12-14T15:30:00.000Z'),
      { timezoneOffsetMinutes: -240 },
    );

    expect(draft.createdAt).toBe('2026-12-14T15:00:00.000Z');

    // Ambiguous older YY.MM.DD outside 120d window falls back to empty instead of absurd 2001 year
    const olderAmbiguous = parseExpenseText(
      '26.08.01 晚餐 ¥88',
      new Date('2026-12-14T15:30:00.000Z'),
      { timezoneOffsetMinutes: -240 },
    );
    expect(olderAmbiguous.createdAt).toBe('');
  });
});
