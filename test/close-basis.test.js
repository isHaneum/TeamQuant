// 결정 75(2026-12-02): 자동 실행의 판단 시점 통일 — 급함 외에는 '지난 종가'로 할 일을 정하고 개장 5분 뒤 현재가로 주문한다. 주간 점검은 금요일 고정이 아니라 그 주 첫 점검일.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPaperLive, createLedgerStore } from '../lib/paper-live.js';

const isKr = code => /^\d{6}$/.test(code);
/** 평평한 일봉: 2024-11-01~2026-11-13(금) 평일마다 open=close=px. 종가와 현재가를 다르게 두어 어느 쪽으로 판단했는지 금액으로 가른다. */
function flat(px, last = '2026-11-13') { const out = []; for (let t = Date.parse('2024-11-01'); t <= Date.parse(last); t += 864e5) { const d = new Date(t); if (d.getUTCDay() && d.getUTCDay() !== 6) out.push({ date: d.toISOString().slice(0, 10), open: px, close: px }); } return out; }
const readMarket = async s => ({ candles: flat(s === 'KRW=X' ? 1400 : s === '^VIX' ? 20 : isKr(s) ? 70000 : 100) });
function broker({ cash, qty = 0, live = 77000 }) {
  const orders = []; let seq = 900; const positions = qty > 0 ? [{ symbol: '005930', name: '삼성전자', market: 'KR', currency: 'KRW', qty, price: live, value: qty * live, valueKrw: qty * live }] : [];
  const state = { placed: [] };
  const client = {
    settings: () => ({ mode: 'vps', accountMasked: '****0000' }),
    async price(code) { return { code, market: 'KR', currency: 'KRW', exchange: null, price: live, upper: 0, lower: 0, halted: false }; },
    async balance() { return { cash, total: cash + qty * live, stock: qty * live, positions, cashUsd: 0, stockUsd: 0 }; },
    async buyingPower() { return { maxQty: 1e6, cashQty: 1e6 }; },
    async place({ code, side, qty, price }) { state.placed.push({ code, side, qty, price }); const odno = String(++seq); orders.push({ market: 'KR', odno, orgno: '', code, side, qty, filled: qty, remaining: 0, price, avgPrice: price, cancelled: false, status: 'filled' }); return { odno, orgno: '' }; },
    async cancel({ odno }) { return { odno }; },
    async orders() { return orders.map(o => ({ ...o })); }
  };
  return { client, state };
}
const L = { maxOrderKrw: 30_000_000, maxDailyKrw: 100_000_000 };
const mk = (b, t, plan = { '005930': { pct: 20, name: '삼성전자', currency: 'KRW' } }) => createPaperLive({ client: b.client, store: createLedgerStore(mkdtempSync(join(tmpdir(), 'tq-cb-'))), readMarket, now: () => t.v, defaultPlan: () => plan, defaultPlanVersion: () => 'T1', limits: L });
const MON = Date.parse('2026-11-16T01:30:00Z'); // 월 10:30 KST · 국내 장중 · 11-13(금) 봉까지 끝남

test('급함이 아닌 자동 실행은 지난 종가(70,000)로 할 일을 정하고 현재가(77,000)로 수량을 낸다 · basis=close 가 기록된다', async () => {
  const t = { v: MON }, b = broker({ cash: 100_000_000, qty: 100 }); const pl = mk(b, t);
  const r = await pl.autoRun(); assert.equal(r.ran, true, JSON.stringify(r)); assert.equal(r.basis, 'close'); assert.match(r.reason, /첫 운용|계획 변경/);
  // 종가 기준: 총 107.0M → 목표 21.4M − 보유 7.0M = 14.4M. 현재가 기준이었다면 총 107.7M → 목표 21.54M − 7.7M = 13.84M. 수량은 현재가 지정가(77,000 +0.5% 호가 올림)로.
  const o = b.state.placed.find(x => x.code === '005930'); assert.ok(o && o.side === 'BUY', JSON.stringify(b.state.placed));
  assert.ok(Math.abs(o.qty * o.price - 14_400_000) < 120_000, `지난 종가로 정한 금액 14.4M(현재가면 13.84M)이어야 한다: ${o.qty}주 × ${o.price} = ${o.qty * o.price}`); assert.ok(o.price > 77_000, '주문 가격은 현재가 기준 지정가');
  const led = pl._ledger(); assert.equal(led.auto['KR:2026-11-16'].basis, 'close'); assert.equal(led.runs.at(-1).basis, 'close');
  // 사람이 화면에서 직접 보내는 preview/run 은 전처럼 현재가
  const pv = await pl.preview({}); assert.equal(pv.basis, 'live');
});

test('규칙상 급함(한 종목이 상한의 1.2배 넘음)은 현재가로 바로 판단한다 · basis=live', async () => {
  // 현재가로는 23.1M/73.1M = 31.6% > 25%×1.2 = 30%(급함) · 지난 종가로는 21.0M/71.0M = 29.6%(급함 아님) → 급함 판정은 현재가로, 그래서 바로 판다
  const t = { v: MON }, b = broker({ cash: 50_000_000, qty: 300 }); const pl = mk(b, t);
  const r = await pl.autoRun(); assert.equal(r.ran, true, JSON.stringify(r)); assert.equal(r.reason, '규칙상 급함'); assert.equal(r.basis, 'live');
  const o = b.state.placed.find(x => x.code === '005930'); assert.ok(o && o.side === 'SELL', JSON.stringify(b.state.placed));
  // 첫 운용이라 재조정(오른 종목 두기 꺼짐) → 계획 20%까지: 현재가 기준 23.1M − 0.2×73.1M = 8.48M. 지난 종가 기준이었다면 21.0M − 0.2×71.0M = 6.8M.
  assert.ok(Math.abs(o.qty * o.price - 8_480_000) < 150_000, `현재가 기준 20%까지 줄이는 금액 ≈ 8.48M(종가 기준이면 6.8M): ${o.qty * o.price}`);
});

test('주간 점검: 그 주 첫 점검일(월요일)에 지난 종가로 1번 · 그 주에 이미 보냈으면 화~금엔 없음 · 다음 주 월요일에 다시', async () => {
  const t = { v: MON }, b = broker({ cash: 100_000_000, qty: 100 }); const pl = mk(b, t);
  const led = pl._ledger(); led.orders.push({ at: '2026-11-13T00:08:00.000Z', symbol: '005930', name: '삼성전자', market: 'KR', currency: 'KRW', side: 'BUY', qty: 100, price: 70000, filledQty: 100, avgPrice: 70000, status: 'filled', why: 't' });
  led.planVersion.KR = (await pl.status()).planVersionNow; led.planVersion.US = led.planVersion.KR; // 첫 운용·계획 변경 사유 없음
  const r1 = await pl.autoRun(); assert.equal(r1.ran, true, JSON.stringify(r1)); assert.match(r1.reason, /주간 점검\(지난 종가 기준\)/); assert.equal(r1.basis, 'close');
  for (const d of ['17', '18', '19', '20']) { t.v = Date.parse(`2026-11-${d}T01:30:00Z`); const r = await pl.autoRun(); assert.equal(r.ran, false, `${d}일(화~금)엔 주간 점검을 다시 하지 않는다: ${JSON.stringify(r)}`); }
  t.v = Date.parse('2026-11-23T01:30:00Z'); const r2 = await pl.autoRun(); assert.equal(r2.ran, true, JSON.stringify(r2)); assert.match(r2.reason, /주간 점검/);
  // 월요일을 건너뛰었으면(서버 꺼짐 등) 그 주 첫 점검일인 화요일에 한다
  const t2 = { v: Date.parse('2026-11-17T01:30:00Z') }, b2 = broker({ cash: 100_000_000, qty: 100 }); const pl2 = mk(b2, t2);
  pl2._ledger().orders.push({ at: '2026-11-13T00:08:00.000Z', symbol: '005930', name: '삼성전자', market: 'KR', currency: 'KRW', side: 'BUY', qty: 100, price: 70000, filledQty: 100, avgPrice: 70000, status: 'filled', why: 't' });
  pl2._ledger().planVersion.KR = (await pl2.status()).planVersionNow; pl2._ledger().planVersion.US = pl2._ledger().planVersion.KR;
  const r3 = await pl2.autoRun(); assert.equal(r3.ran, true, JSON.stringify(r3)); assert.match(r3.reason, /주간 점검/);
});
