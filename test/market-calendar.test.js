// 2026-11-28: 미국 휴장일·조기 폐장일(반장일)을 몰라 11-27 밤 03:00~06:00 KST 에도 장중으로 보고 자동 주문을 시도하던 문제의 재현 시험.
import test from 'node:test';
import assert from 'node:assert/strict';
import { marketOpen, US_HOLIDAYS, US_EARLY_CLOSE } from '../lib/kis-orders.js';

const at = iso => new Date(iso);
test('추수감사절(2026-11-26 목)은 장중 시각에도 닫힘', () => {
  const m = marketOpen(at('2026-11-26T15:00:00Z'), 'US'); // 10:00 ET
  assert.equal(m.open, false); assert.equal(m.holiday, true); assert.match(m.reason, /휴장일/);
});
test('반장일(2026-11-27 금): 12:00 ET 는 열림 · 12:55 ET 는 새 주문 없음 · 13:00 ET 뒤(한국 03:00~06:00)는 닫힘', () => {
  assert.equal(marketOpen(at('2026-11-27T17:00:00Z'), 'US').open, true);   // 12:00 ET
  const near = marketOpen(at('2026-11-27T17:55:00Z'), 'US');                 // 12:55 ET
  assert.equal(near.open, false); assert.match(near.reason, /10분 전/);
  for (const iso of ['2026-11-27T18:05:00Z', '2026-11-27T19:30:00Z', '2026-11-27T20:50:00Z']) { // 13:05 · 14:30 · 15:50 ET
    const m = marketOpen(at(iso), 'US'); assert.equal(m.open, false, iso); assert.equal(m.earlyClose, true); assert.match(m.reason, /조기 폐장/);
  }
  assert.equal(marketOpen(at('2026-11-27T17:00:00Z'), 'US').closeAt, '2026-11-27T18:00:00.000Z'); // 마감 = 13:00 ET
});
test('보통 평일은 그대로(16:00 ET 마감 · 15:50 부터 새 주문 없음)', () => {
  assert.equal(marketOpen(at('2026-11-30T20:00:00Z'), 'US').open, true);   // 15:00 ET 월
  assert.equal(marketOpen(at('2026-11-30T20:55:00Z'), 'US').open, false);  // 15:55 ET
  assert.equal(marketOpen(at('2026-11-30T20:00:00Z'), 'US').closeAt, '2026-11-30T21:00:00.000Z');
});
test('달력 목록: 날짜 형식 · 휴장일과 조기 폐장일이 겹치지 않음 · 모두 평일', () => {
  for (const d of [...US_HOLIDAYS, ...US_EARLY_CLOSE]) { assert.match(d, /^\d{4}-\d{2}-\d{2}$/); const wd = new Date(d + 'T12:00:00Z').getUTCDay(); assert.ok(wd >= 1 && wd <= 5, d); }
  for (const d of US_EARLY_CLOSE) assert.equal(US_HOLIDAYS.has(d), false, d);
});
test('국내는 바뀌지 않음', () => {
  assert.equal(marketOpen(at('2026-11-30T01:00:00Z'), 'KR').open, true); // 10:00 KST 월
});
