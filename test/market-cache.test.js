// 결정 76(2026-12-02): 시세(Yahoo 일봉) 서버 캐시 — 5분 안 같은 요청은 다시 받지 않고, 겹치면 한 번만, 실패하면 6시간 안의 마지막 성공을 stale 로, 실패는 60초 기억. 네트워크 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarketSeries, clearMarketCache, marketCacheStats } from '../lib/market.js';

function yahoo(n = 40, base = 100) { const ts = [], o = [], h = [], l = [], c = [], v = [], a = []; let t = Date.UTC(2026, 9, 1, 14, 30) / 1000; for (let i = 0; i < n; i++) { ts.push(t); o.push(base + i); h.push(base + i + 1); l.push(base + i - 1); c.push(base + i + 0.5); v.push(1000); a.push(base + i + 0.5); t += 86400; } return { chart: { result: [{ meta: { currency: 'USD', exchangeName: 'NMS', exchangeTimezoneName: 'America/New_York', instrumentType: 'EQUITY' }, timestamp: ts, indicators: { quote: [{ open: o, high: h, low: l, close: c, volume: v }], adjclose: [{ adjclose: a }] } }] } }; }
const okFetch = (log, base = 100) => async url => { log.push(String(url)); return { ok: true, json: async () => yahoo(40, base) }; };
const badFetch = log => async url => { log.push(String(url)); return { ok: false, status: 429, json: async () => ({}) }; };

test('5분 안 같은 종목·기간은 한 번만 받는다 · 지나면 다시 받는다 · 돌려준 배열은 복사본', async () => {
  clearMarketCache(); let t = 1_700_000_000_000; const now = () => t, log = [];
  const a = await fetchMarketSeries('NVDA', '1y', { fetchImpl: okFetch(log), now }); const b = await fetchMarketSeries('nvda', '1y', { fetchImpl: okFetch(log), now });
  assert.equal(log.length, 1); assert.equal(a.candles.length, 40); assert.deepEqual(b.candles, a.candles); assert.notEqual(b.candles, a.candles, '복사본');
  b.candles.push({ date: 'x' }); assert.equal((await fetchMarketSeries('NVDA', '1y', { fetchImpl: okFetch(log), now })).candles.length, 40, '호출자가 바꿔도 캐시는 그대로');
  await fetchMarketSeries('NVDA', '2y', { fetchImpl: okFetch(log), now }); assert.equal(log.length, 2, '기간이 다르면 따로');
  t += 5 * 60e3 + 1; await fetchMarketSeries('NVDA', '1y', { fetchImpl: okFetch(log), now }); assert.equal(log.length, 3, '5분 지나면 다시');
  assert.equal(marketCacheStats().size, 2);
});

test('같은 요청이 겹치면 한 번만 받는다', async () => {
  clearMarketCache(); const log = []; let resolve; const gateFetch = async url => { log.push(String(url)); await new Promise(r => { resolve = r; }); return { ok: true, json: async () => yahoo() }; };
  const p = Promise.all([1, 2, 3].map(() => fetchMarketSeries('SPY', '1y', { fetchImpl: gateFetch }))); await new Promise(r => setTimeout(r, 5)); resolve();
  const out = await p; assert.equal(log.length, 1); assert.equal(out.length, 3); assert.ok(out.every(x => x.candles.length === 40));
});

test('받기에 실패하면 6시간 안의 마지막 성공을 stale 표시로 돌려주고, 그 뒤엔 실패를 던진다 · 성공 기록이 없는 실패는 60초 동안 다시 묻지 않는다', async () => {
  clearMarketCache(); let t = 1_700_000_000_000; const now = () => t, log = [];
  await fetchMarketSeries('AAPL', '1y', { fetchImpl: okFetch(log, 200), now });
  t += 10 * 60e3; const s = await fetchMarketSeries('AAPL', '1y', { fetchImpl: badFetch(log), now });
  assert.equal(s.stale, true); assert.match(s.staleReason, /429/); assert.equal(s.candles[0].open, 200); assert.equal(log.length, 2);
  t += 7 * 3600e3; await assert.rejects(fetchMarketSeries('AAPL', '1y', { fetchImpl: badFetch(log), now }), /429/);
  // 성공 기록이 없는 종목: 첫 실패 뒤 60초 안에는 네트워크 없이 같은 실패
  const n0 = log.length; await assert.rejects(fetchMarketSeries('ZZZZ', '1y', { fetchImpl: badFetch(log), now }), /429/); await assert.rejects(fetchMarketSeries('ZZZZ', '1y', { fetchImpl: badFetch(log), now }), /429/);
  assert.equal(log.length, n0 + 1, '두 번째 실패 조회는 네트워크 없이');
  t += 61e3; await fetchMarketSeries('ZZZZ', '1y', { fetchImpl: okFetch(log), now }); assert.equal(log.length, n0 + 2, '60초 뒤엔 다시 묻는다');
});

test('장애 중에는 60초 동안 다시 묻지 않고 바로 stale 을 준다 · 오류가 좋은 data 를 덮지 않는다(12-04 API 검토)', async () => {
  clearMarketCache(); let t = 1_700_000_000_000; const now = () => t, log = [];
  await fetchMarketSeries('MSFT', '1y', { fetchImpl: okFetch(log, 300), now }); t += 10 * 60e3;
  const s1 = await fetchMarketSeries('MSFT', '1y', { fetchImpl: badFetch(log), now }); assert.equal(s1.stale, true); assert.equal(log.length, 2);
  const s2 = await fetchMarketSeries('MSFT', '1y', { fetchImpl: badFetch(log), now }); assert.equal(s2.stale, true); assert.equal(s2.candles[0].open, 300); assert.equal(log.length, 2, '60초 안에는 네트워크 없이 stale');
  t += 61e3; const s3 = await fetchMarketSeries('MSFT', '1y', { fetchImpl: okFetch(log, 310), now }); assert.equal(s3.stale, undefined); assert.equal(s3.candles[0].open, 310); assert.equal(log.length, 3, '60초 뒤 다시 받아 성공하면 새 값');
});
