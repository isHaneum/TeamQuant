// 2026-12-04 API 모듈 검토(결정 79)에서 확인된 결함의 회귀 시험 — 규칙 엔진 · 주문 보호 · 공시 등급 · 가상계좌 평가 · 200일선.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, allocateCash, normalizeRules, DEFAULT_RULES } from '../lib/core-rules.js';
import { checkOrder } from '../lib/order-guard.js';
import { gradeDisclosure } from '../lib/issue-watch.js';
import { valuation } from '../lib/virtual-account.js';
import { buildEngine } from '../lib/core-risk.js';

const R = { ...DEFAULT_RULES, minCash: 10, maxSingle: 25, letWinnersRun: true, noLeverage: true, perAssetVol: false, trendUS: false };

test('규칙 엔진: 새 돈 배분은 새 돈 안에서만 쓴다(기존 현금을 매수로 바꾸지 않고 남는 현금이 음수가 아니다)', () => {
  const s = { rules: R, cashKrw: 50_000_000, positions: [{ symbol: 'A', name: 'A', currency: 'KRW', valueKrw: 50_000_000 }], plan: { A: 90 } };
  const r = allocateCash(s, 1_000_000);
  assert.equal(r.ok, true); const used = r.buys.reduce((a, b) => a + b.amountKrw, 0);
  assert.ok(used <= 1_000_000, `매수 합계 ${used} 가 새 돈 100만 원을 넘음`); assert.ok(r.keepCashKrw >= 0, `남는 현금 ${r.keepCashKrw}`);
});

test('규칙 엔진: 문자열 "false"·"0" 은 꺼진 규칙으로 읽는다 · 계획 0% 는 오른 종목 유지의 예외라 줄이기 안내가 나온다 · 한 종목 최대 초과는 밴드 안이라도 줄이기 · 총자산 0 이면 NaN 이 없다', () => {
  assert.equal(normalizeRules({ noLeverage: 'false' }).rules.noLeverage, false); assert.equal(normalizeRules({ noLeverage: '0' }).rules.noLeverage, false); assert.equal(normalizeRules({ noLeverage: 'true' }).rules.noLeverage, true);
  const exit = evaluate({ rules: R, cashKrw: 90_000_000, positions: [{ symbol: 'X', name: 'X', currency: 'KRW', valueKrw: 10_000_000 }], plan: { X: { pct: 0, exit: true } } });
  assert.equal(exit.rows.find(r => r.symbol === 'X').action, 'reduce', '계획 0% 인데 유지로 나옴');
  const over = evaluate({ rules: R, cashKrw: 73_000_000, positions: [{ symbol: 'Y', name: 'Y', currency: 'KRW', valueKrw: 27_000_000 }], plan: { Y: 25 } });
  const y = over.rows.find(r => r.symbol === 'Y'); assert.equal(over.checks.find(c => c.id === 'maxSingle').ok, false); assert.equal(y.action, 'reduce', '최대 25% 를 27% 로 넘었는데 할 일이 없음');
  const zero = evaluate({ rules: R, cashKrw: 0, positions: [], plan: { Z: 50 } });
  assert.ok(zero.rows.every(r => Number.isFinite(r.currentPct)), 'NaN%'); assert.ok(!JSON.stringify(zero.checks).includes('NaN'));
});

test('주문 보호: 시각이 비면 막는다 · 미국 시장인데 통화가 USD 가 아니면 막는다 · 취소된 주문의 체결 몫은 하루 합계에 들어간다', () => {
  const ctx = { equityKrw: 10_000_000, positions: [], todayOrders: [], dayPnlPct: -0.5, lastPrice: 70100, marketOpenAt: '2026-12-04T00:00:00Z' };
  const base = { symbol: '005930', side: 'BUY', qty: 5, limitPrice: 70000, currency: 'KRW', market: 'KR', tradeDate: '2026-12-04', at: '2026-12-04T01:30:00Z', mode: 'paper' };
  assert.equal(checkOrder(base, ctx).ok, true);
  assert.match(checkOrder({ ...base, at: undefined }, ctx).blocks.join(), /주문 시각/);
  assert.match(checkOrder({ ...base, symbol: 'AAPL', market: 'US', currency: 'KRW', limitPrice: 500, qty: 10 }, { ...ctx, lastPrice: 500 }).blocks.join(), /시장과 통화/);
  const cancelled = { key: 'OI-x', amountKrw: 1_000_000, filledKrw: 600_000, at: '2026-12-04T01:00:00Z', status: 'cancelled', market: 'KR', tradeDate: '2026-12-04' };
  const L = { maxOrderKrw: 5_000_000, maxDailyKrw: 3_000_000, maxWeightPct: 50 };
  const r = checkOrder({ ...base, qty: 36 }, { ...ctx, limits: L, todayOrders: [cancelled] }); // 36×70,000 = 252만 + 체결 60만 = 312만 > 300만
  assert.match(r.blocks.join(), /오늘 주문 합계/, '취소 주문의 체결 60만 원이 합계에서 빠짐');
  const ok = checkOrder({ ...base, qty: 34 }, { ...ctx, limits: L, todayOrders: [cancelled] }); assert.equal(ok.ok, true, ok.blocks.join(' | ')); // 238만 + 60만 = 298만
});

test('공시 등급: 거래정지 해제·액면분할 정지는 긴급이 아니라 주의 · 8-K 3.01 은 주의 · 긴급은 그대로', () => {
  const kr = t => gradeDisclosure({ market: 'KR', title: t }).level;
  assert.equal(kr('주권매매거래정지해제'), 'caution'); assert.equal(kr('관리종목지정해제'), 'caution'); assert.equal(kr('주권매매거래정지(주식의 병합, 분할 등)'), 'caution');
  assert.equal(kr('주권매매거래정지'), 'urgent'); assert.equal(kr('횡령ㆍ배임혐의발생'), 'urgent');
  assert.equal(gradeDisclosure({ market: 'US', form: '8-K', items: '3.01,9.01' }).level, 'caution'); assert.equal(gradeDisclosure({ market: 'US', form: '8-K', items: '4.02' }).level, 'urgent');
});

test('가상계좌 평가: 환율이 없으면 미국 보유를 0원으로 두지 않고 "모름"(complete:false)으로 준다', () => {
  const acc = { cashKrw: 1_000_000, startKrw: 2_000_000, positions: { AAPL: { qty: 2, currency: 'USD', costKrw: 500_000, name: 'AAPL', kind: 'stock' } }, orders: [], marks: [], checks: [] };
  const v = valuation(acc, { prices: { AAPL: 200 }, fx: null });
  assert.equal(v.complete, false); assert.equal(v.rows[0].valueKrw, null);
  assert.equal(valuation(acc, { prices: { AAPL: 200 }, fx: 1300 }).rows[0].valueKrw, 520_000);
});

test('200일선: 0·null 종가는 이동평균에서 빠진다(그 뒤 모든 날이 "아래"로 굳지 않는다)', () => {
  const c = []; let t = Date.UTC(2025, 0, 1); for (let i = 0; i < 260; i++) { c.push({ date: new Date(t).toISOString().slice(0, 10), open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i }); t += 864e5; }
  c[250].close = null; // 결측 하루
  const e = buildEngine({ Q: c }, { Q: { currency: 'KRW', market: 'KR' } }, [], { from: c[200].date });
  const r = e.riskAt('Q', c[259].date); assert.equal(r.ok, true); assert.notEqual(r.above200, false, '오르기만 한 종목이 결측 하루 뒤 200일선 아래로 나옴');
});
