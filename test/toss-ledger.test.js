// 토스 거래내역 → 원금·실현손익(2026-11-26 · TL1): ① 입출금 = 원금 · 환전·채권 현금은 원금 아님 ② 원화 매매 이동평균 · 일부 매도 뒤 평균 단가 · KST 월·연 ③ 달러 매매 환율 · 환율 없음
// ④ 배당·이자·수수료 합계 ⑤ 취소 행은 원거래와 함께 0 · 미결제는 결제 뒤 ⑥ 모르는 값(환율·입고 금액) ⑦ 이상한 값은 던짐 ⑧ 리더: GET 만 · 쪽 넘김 · 429 한 번 · 쪽 상한
// ⑨ real-record: 거래내역 원금(6시간 캐시 · 실패면 지난 합계) · 한 번도 못 읽으면 추정 그대로. 합성 자료만 · 네트워크 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ledgerFromTransactions, TX_TYPES } from '../lib/toss-ledger.js';
import { createTossReader, TOSS_TX_TYPES } from '../lib/toss.js';
import { createTossRecordReader } from '../lib/toss-record-reader.js';
import { createRealRecord, TX_REFRESH_MS, TX_EARLY_MS, TX_RETRY_MS, TX_PRINCIPAL_NOTE } from '../lib/real-record.js';
import { createLedgerStore } from '../lib/paper-live.js';

const tx = (type, o = {}) => ({ transactionType: type, marketCountry: o.currency === 'USD' ? 'US' : 'KR', currency: 'KRW', symbol: null, assetClass: null, isinCode: null, quantity: null, filledPrice: null, amount: null,
  commission: '0', tax: '0', netAmount: null, exchangeRate: null, settlementDate: '2026-09-10', settled: true, transactionTime: '2026-09-10T06:30:00+09:00', isCancellation: false, ...o });
const cash = (type, amount, o = {}) => tx(type, { amount, netAmount: amount, ...o });
const trade = (type, symbol, qty, amount, time, o = {}) => tx(type, { symbol, assetClass: 'STOCK', quantity: String(qty), filledPrice: null, amount, netAmount: amount, transactionTime: time, settlementDate: time.slice(0, 10), ...o });
const L = (rows, now = Date.parse('2026-11-26T03:00:00Z')) => ledgerFromTransactions(rows, { now: () => now });

test('① 원금 = 은행 입금 − 출금(달러는 그 거래 환율) · 환전·채권 만기·채권 세금은 원금 아님', () => {
  const l = L([
    cash('DEPOSIT', '4000000'), cash('WITHDRAWAL', '500000', { transactionTime: '2026-10-20T06:30:00+09:00', settlementDate: '2026-10-20' }),
    cash('EXCHANGE_OUT', '1385200'), cash('EXCHANGE_IN', '1000', { currency: 'USD', exchangeRate: '1385.2' }),
    cash('DEPOSIT', '100', { currency: 'USD', exchangeRate: '1400' }),
    cash('WITHDRAWAL', '180', { assetClass: 'BOND', isinCode: 'KR103501GA34', tax: '180' }), cash('DEPOSIT', '1000', { currency: 'USD', assetClass: 'BOND', isinCode: 'US912810TV08', exchangeRate: '1385.2' }),
  ]);
  assert.equal(l.method, 'transactions'); assert.equal(l.principalKrw, 4_000_000 - 500_000 + 140_000);
  assert.deepEqual([l.depositsKrw, l.withdrawalsKrw, l.transfersInKrw, l.transfersOutKrw], [4_140_000, 500_000, 0, 0]);
  assert.equal(l.securityCashKrw, Math.round(1000 * 1385.2 - 180), '채권 현금은 손익 쪽');
  assert.deepEqual(l.principalByMonth, { '2026-09': 4_140_000, '2026-10': -500_000 });
  assert.equal(l.counts.EXCHANGE_IN, 1); assert.equal(l.counts.EXCHANGE_OUT, 1); assert.equal(l.counts.DEPOSIT, 3);
  assert.deepEqual([l.firstDate, l.lastDate, l.asOf], ['2026-09-10', '2026-10-20', '2026-11-26T03:00:00.000Z']);
  assert.equal(l.principalComplete, true); assert.deepEqual(l.unknowns, []);
  assert.deepEqual(TX_TYPES, TOSS_TX_TYPES, '리더와 같은 유형 목록');
});

test('② 원화 매매: 이동평균 단가 · 일부 매도 뒤 평균 단가 유지 · 다시 사면 새 평균 · 매도 수수료·세금 차감 · 월·연은 KST', () => {
  const l = L([
    // 목록 순서는 최신순 — 함수가 시각 순으로 다시 센다
    trade('SELL', '005930', 20, '1500000', '2027-01-01T00:30:00+09:00', { commission: '3000', tax: '2700' }), // UTC 로는 2026-12-31
    trade('BUY', '005930', 5, '300000', '2026-10-05T06:30:00+09:00', { commission: '600' }),
    trade('SELL', '005930', 5, '400000', '2026-10-02T06:30:00+09:00', { commission: '800', tax: '720' }),
    trade('BUY', '005930', 10, '800000', '2026-09-20T06:30:00+09:00', { commission: '1600' }),
    trade('BUY', '005930', 10, '700000', '2026-09-15T06:30:00+09:00', { commission: '1400' }),
  ]);
  // 평균 75,000 → 5주 매도: 400,000 − 375,000 − 1,520 = 23,480 · 남은 15주 평균 75,000 + 5주 60,000 → 20주 평균 71,250 → 1,500,000 − 1,425,000 − 5,700 = 69,300
  assert.equal(l.realizedKrw, 23_480 + 69_300); assert.equal(l.realizedSells, 2); assert.equal(l.realizedUnknownSells, 0); assert.equal(l.realizedComplete, true);
  assert.deepEqual(l.realizedByMonth, { '2026-10': 23_480, '2027-01': 69_300 }); assert.deepEqual(l.realizedByYear, { 2026: 23_480, 2027: 69_300 });
  assert.equal(l.tradeCostsKrw, 1400 + 1600 + 1520 + 600 + 5700); assert.equal(l.principalKrw, 0, '매매는 원금이 아니다');
  // 같은 시각이면 매수를 먼저(결제 처리 시각은 체결 시각이 아니다)
  const same = L([trade('SELL', '000660', 1, '120', '2026-09-30T06:30:00+09:00'), trade('BUY', '000660', 1, '100', '2026-09-30T06:30:00+09:00')]);
  assert.equal(same.realizedKrw, 20); assert.deepEqual(same.unknowns, []);
});

test('③ 달러 매매(TL2): 원가는 산 날 환율로 바꾼 원화 · 매도 금액은 매도 거래 환율 · 환율 없는 매수·매도는 모름(0 아님)', () => {
  const l = L([
    trade('BUY', 'AAPL', 3, '567.36', '2026-10-01T06:30:00+09:00', { currency: 'USD', commission: '0.57', exchangeRate: '1386' }),
    trade('BUY', 'AAPL', 1, '200', '2026-10-03T06:30:00+09:00', { currency: 'USD', commission: '0.2', exchangeRate: '1350' }),
    trade('SELL', 'AAPL', 2, '420', '2026-10-10T06:30:00+09:00', { currency: 'USD', commission: '0.42', tax: '0.01', exchangeRate: '1400' }),
    trade('SELL', 'AAPL', 2, '380', '2026-10-12T06:30:00+09:00', { currency: 'USD' }), // 결제 완료인데 환율 null(문서 예시에 있음)
    trade('BUY', 'MSFT', 1, '400', '2026-10-05T06:30:00+09:00', { currency: 'USD' }), // 산 날 환율을 모르면 원화 원가도 모른다
    trade('SELL', 'MSFT', 1, '410', '2026-10-15T06:30:00+09:00', { currency: 'USD', exchangeRate: '1400' }),
  ]);
  // 원화 원가 = 567.36 × 1386 + 200 × 1350 = 1,056,360.96 → 1주 264,090.24 · 2주 매도: 420 × 1400 − 528,180.48 − 0.43 × 1400 = 59,217.52
  // (TL1 은 달러 차익 × 매도 환율 = 50,246 이었다 — 산 뒤 환율이 오른 만큼이 이제 실현손익에 들어간다 · 증권사 화면과 같은 기준)
  assert.equal(l.realizedKrw, 59_218); assert.equal(l.realizedSells, 1); assert.equal(l.realizedUnknownSells, 2); assert.equal(l.realizedComplete, false);
  assert.deepEqual(l.realizedByMonth, { '2026-10': 59_218 });
  assert.equal(l.tradeCostsKrw, Math.round(0.57 * 1386 + 0.2 * 1350 + 0.43 * 1400));
  assert.deepEqual(l.unknowns.map(u => [u.reason, u.type, u.currency, u.count, u.symbols]), [['usd_no_rate', 'BUY', 'USD', 1, ['MSFT']], ['usd_no_rate', 'SELL', 'USD', 1, ['AAPL']], ['cost_unknown', 'SELL', 'USD', 1, ['MSFT']]]);
  assert.equal(l.principalComplete, true, '매매의 환율 없음은 원금과 무관');
  assert.equal(l.cashUsd, Math.round((-567.36 - 200 + 420 + 380 - 400 + 410) * 100) / 100, '달러 현금은 정산 금액(netAmount) 그대로');
});

test('④ 배당·이자·수수료 합계(세후 정산 금액 · 달러는 그 거래 환율)', () => {
  const l = L([
    cash('DIVIDEND', '3610', { symbol: '005930', assetClass: 'STOCK', tax: '556', netAmount: '3054' }), cash('DIVIDEND', '12.5', { currency: 'USD', symbol: 'AAPL', assetClass: 'STOCK', exchangeRate: '1384.8' }),
    cash('INTEREST', '1230', { tax: '180', netAmount: '1050' }), cash('INTEREST', '21.25', { currency: 'USD', assetClass: 'BOND', exchangeRate: '1384.5' }),
    cash('FEE', '0.5', { currency: 'USD', exchangeRate: '1384.5' }),
  ]);
  assert.deepEqual([l.dividendsKrw, l.interestKrw, l.feesKrw], [3054 + 17_310, Math.round(1050 + 21.25 * 1384.5), Math.round(0.5 * 1384.5)]);
  assert.equal(l.principalKrw, 0);
});

test('⑤ 취소 행은 원거래와 함께 효과 0(모든 합계에서 뺌) · 반대 방향 새 거래는 둘 다 셈 · 미결제는 결제 뒤에 셈', () => {
  const l = L([
    cash('DEPOSIT', '1000000', { isCancellation: true }), cash('WITHDRAWAL', '300000', { isCancellation: true }),
    trade('BUY', '005930', 10, '700000', '2026-09-15T10:00:00+09:00', { isCancellation: true }),
    cash('DEPOSIT', '200000'), cash('WITHDRAWAL', '200000', { transactionTime: '2026-09-11T06:30:00+09:00' }),
    trade('BUY', '005930', 2, '140000', '2026-09-16T06:30:00+09:00'),
    tx('SELL', { symbol: '005930', assetClass: 'STOCK', quantity: '2', amount: '150000', netAmount: '149000', settled: false, transactionTime: null, settlementDate: '2026-11-28' }),
  ]);
  assert.equal(l.cancellations, 3); assert.equal(l.pending, 1);
  assert.deepEqual([l.principalKrw, l.depositsKrw, l.withdrawalsKrw], [0, 200_000, 200_000]);
  assert.equal(l.realizedKrw, 0); assert.equal(l.realizedSells, 0, '결제 전 매도는 아직 실현손익 아님'); assert.equal(l.counts.BUY, 1, '취소된 매수는 세지 않는다'); assert.equal(l.counts.SELL, 0);
});

test('⑥ 모르는 값: 환율 없는 달러 입금 · 금액 없는 증권 입고(원금 미완) · 그 주식 매도는 실현손익 모름 · 기록보다 많이 판 매도', () => {
  const l = L([
    cash('DEPOSIT', '1000000'), cash('DEPOSIT', '50', { currency: 'USD' }),
    tx('SECURITIES_TRANSFER_IN', { symbol: '035420', assetClass: 'STOCK', quantity: '10', transactionTime: '2026-09-12T10:30:00+09:00' }),
    trade('SELL', '035420', 5, '1000000', '2026-09-20T06:30:00+09:00'),
    trade('SELL', '000270', 3, '300000', '2026-09-21T06:30:00+09:00'),
    tx('SECURITIES_TRANSFER_IN', { symbol: '005380', assetClass: 'STOCK', quantity: '1', amount: '250000', transactionTime: '2026-09-13T10:30:00+09:00' }),
  ]);
  assert.equal(l.principalKrw, 1_000_000 + 250_000, '금액 있는 입고만 원금'); assert.equal(l.transfersInKrw, 250_000); assert.equal(l.principalComplete, false);
  const by = Object.fromEntries(l.unknowns.map(u => [`${u.reason}:${u.type}`, u.count]));
  assert.deepEqual(by, { 'usd_no_rate:DEPOSIT': 1, 'transfer_no_value:SECURITIES_TRANSFER_IN': 1, 'cost_unknown:SELL': 1, 'exceeds_holding:SELL': 1 });
  assert.equal(l.realizedUnknownSells, 2); assert.equal(l.realizedKrw, 0);
  // 출력은 합계만 — 거래 행·주문번호·계좌번호 없음
  assert.deepEqual(Object.keys(l).sort(), ['advanceCount', 'advanceLastDate', 'advanceUnconfirmedCount', 'advanceUnconfirmedKrw', 'advancesKrw', 'asOf', 'cancellations', 'cashComplete', 'cashKrw', 'cashUsd', 'counts', 'depositsKrw', 'dividendsKrw', 'feesKrw', 'firstDate', 'interestKrw', 'lastDate', 'method', 'pending', 'principalByMonth', 'principalComplete', 'principalKrw', 'realizedByMonth', 'realizedByYear', 'realizedComplete', 'realizedKrw', 'realizedSells', 'realizedUnknownSells', 'securityCashKrw', 'tradeCostsKrw', 'transfersInKrw', 'transfersOutKrw', 'unknowns', 'version', 'withdrawalsKrw']);
  assert.ok(!JSON.stringify(l).includes('transactionType'));
});

test('⑦ 이상한 값은 0 이 아니라 던진다', () => {
  const ok = cash('DEPOSIT', '1000');
  for (const bad of [{ amount: '-5', netAmount: '-5' }, { amount: ' ', netAmount: ' ' }, { netAmount: '0x10', amount: '16' }, { amount: null, netAmount: null }, { transactionType: 'FOO' }, { currency: 'JPY' }, { settled: 'yes' }, { isCancellation: null },
    { settlementDate: '2026/09/10' }, { transactionTime: 'yesterday' }, { commission: null }, { exchangeRate: '0', currency: 'USD' }, { exchangeRate: 'abc', currency: 'USD' }])
    assert.throws(() => L([{ ...ok, ...bad }]), e => e.code === 'invalid_transaction', JSON.stringify(bad));
  assert.throws(() => L([trade('BUY', '005930', 0, '100', '2026-09-15T06:30:00+09:00')]), e => e.code === 'invalid_transaction', '수량 0');
  assert.throws(() => L([trade('SELL', '005930', 1, null, '2026-09-15T06:30:00+09:00')]), e => e.code === 'invalid_transaction', '매도 금액 없음');
  assert.throws(() => L(null), e => e.code === 'invalid_transaction');
  assert.equal(L([{ ...ok, amount: '1,000', netAmount: '1,000' }]).principalKrw, 1000, '쉼표 숫자');
  assert.deepEqual(L([]).firstDate, null);
});

test('⑧ 리더 read.transactions: GET /api/v1/transactions 만(계좌 머리글) · nextCursor 로 끝까지 · 간격 · 429 한 번 재시도 · 쪽 상한 · 응답 모양 검사', async () => {
  const calls = [], sleeps = []; let time = 1_000_000, limited = 0, mode = 'normal';
  const page = (n, more) => ({ transactions: [cash('DEPOSIT', String(n))], hasNext: more, nextCursor: more ? `cur_${n}` : null });
  const reader = createTossReader({ now: () => time, sleep: async ms => { sleeps.push(ms); }, credentials: async () => ({ clientId: 'fake-id', clientSecret: 'fake-secret' }),
    fetchImpl: async (url, options) => { calls.push({ url, options });
      if (url.endsWith('/oauth2/token')) return { ok: true, json: async () => ({ access_token: 'fake-token', expires_in: 86400 }) };
      if (url.endsWith('/accounts')) return { ok: true, json: async () => ({ result: [{ accountNo: 'private-no', accountSeq: 7, accountType: 'BROKERAGE' }] }) };
      if (url.includes('/transactions') && limited > 0) { limited--; return { ok: false, status: 429, headers: { get: k => (k === 'retry-after' ? '2' : null) }, json: async () => ({}) }; }
      const cur = new URL(url).searchParams.get('cursor');
      const result = mode === 'endless' ? page(Number((cur || 'cur_0').split('_')[1]) + 1, true) : mode === 'noCursor' ? { transactions: [], hasNext: true, nextCursor: null } : mode === 'noArray' ? { hasNext: false }
        : !cur ? page(1, true) : cur === 'cur_1' ? page(2, true) : page(3, false);
      return { ok: true, json: async () => ({ result }) }; } });
  limited = 1;
  const rows = await reader.transactions({ types: ['DEPOSIT', 'WITHDRAWAL'], from: '2026-01-01' });
  assert.deepEqual(rows.map(r => r.amount), ['1', '2', '3']);
  const tq = calls.filter(c => c.url.includes('/api/v1/transactions'));
  assert.equal(tq.length, 4, '3쪽 + 429 다시 1번');
  const q = new URL(tq.at(-1).url).searchParams; assert.equal(q.get('limit'), '100'); assert.equal(q.get('transactionTypes'), 'DEPOSIT,WITHDRAWAL'); assert.equal(q.get('from'), '2026-01-01'); assert.equal(q.get('cursor'), 'cur_2'); assert.equal(q.get('to'), null);
  assert.equal(new URL(tq[0].url).searchParams.get('cursor'), null, '첫 쪽은 커서 없음');
  assert.ok(tq.every(c => c.options.method === 'GET' && !('body' in c.options) && c.options.headers['X-Tossinvest-Account'] === '7'));
  assert.ok(calls.every(c => c.options.method === 'GET' || c.url.endsWith('/oauth2/token')), 'POST 는 토큰 발급뿐');
  assert.ok(calls.every(c => !c.url.includes('/orders')), '주문 경로에 닿지 않는다');
  assert.ok(sleeps.includes(2000), 'Retry-After 2초'); assert.ok(sleeps.filter(ms => ms !== 2000).every(ms => ms > 0 && ms <= 400), `쪽 사이 간격: ${sleeps}`);
  limited = 2; await assert.rejects(reader.transactions(), e => e.code === 'rate_limited', '두 번 연속 429 면 실패');
  mode = 'endless'; await assert.rejects(reader.transactions({ maxPages: 3 }), e => e.code === 'too_many_pages', '쪽 상한을 넘으면 반쪽 목록을 주지 않는다');
  mode = 'noCursor'; await assert.rejects(reader.transactions(), e => e.code === 'invalid_response');
  mode = 'noArray'; await assert.rejects(reader.transactions(), e => e.code === 'invalid_response');
  for (const bad of [{ from: '2026-1-1' }, { from: '2026-02-01', to: '2026-01-01' }, { types: ['BUY', 'FOO'] }, { types: [] }, { limit: 0 }, { limit: 101 }, { maxPages: 101 }]) await assert.rejects(reader.transactions(bad), Error, JSON.stringify(bad));
  const rr = createTossRecordReader({ read: reader }); assert.equal(typeof rr.transactions, 'function', '기록 리더가 그대로 넘긴다');
  const noTx = async () => ({}); noTx.orders = async () => ({ orders: [] }); assert.equal(typeof createTossRecordReader({ read: noTx }).transactions, 'undefined');
});

// ⑨ real-record 통합
const pos = (symbol, currency, quantity, price, avgCost = price) => ({ symbol, name: symbol, currency, quantity, price, value: quantity * price, avgCost });
function fakeToss(st) {
  const read = async () => ({ positions: st.positions.map(p => ({ ...p })), fx: { midRate: st.rate }, cashKnown: false, fetchedAt: '2026-11-27T06:00:00.000Z' });
  read.orders = async () => ({ orders: [] });
  read.cash = async c => st.cash[c];
  if (st.tx !== undefined) read.transactions = async opts => { st.txCalls.push(opts); if (st.txFail) { const e = new Error('조회 실패'); e.code = st.txFail; throw e; } return st.tx.map(r => ({ ...r })); };
  return read;
}
function flat(close) { const out = []; for (let t = Date.parse('2025-11-01'); t <= Date.parse('2027-03-31'); t += 864e5) out.push({ date: new Date(t).toISOString().slice(0, 10), open: close, close }); return out; }
const readMarket = async s => ({ candles: flat(s === 'KRW=X' ? 1300 : 100) });
const store = () => createLedgerStore(mkdtempSync(join(tmpdir(), 'tq-txl-')), { prefix: 'real' });
const at = d => Date.parse(`${d}T06:00:00Z`);
const history = [
  cash('DEPOSIT', '3000000', { transactionTime: '2026-08-01T09:00:00+09:00', settlementDate: '2026-08-01' }), cash('WITHDRAWAL', '400000', { transactionTime: '2026-10-01T09:00:00+09:00', settlementDate: '2026-10-01' }),
  trade('BUY', '005930', 10, '700000', '2026-08-05T06:30:00+09:00'), trade('SELL', '005930', 10, '750000', '2026-09-05T06:30:00+09:00'),
  cash('DIVIDEND', '10000', { symbol: 'AAPL', assetClass: 'STOCK' }), cash('DEPOSIT', '999999', { isCancellation: true }),
  // TL2 현금 대조: 3,000,000 − 400,000 − 700,000 + 750,000 + 10,000 − 690,000 − 1,470,000 = 원화 500,000 · 1,050 − 800 = 250달러
  trade('BUY', '000660', 10, '690000', '2026-08-10T06:30:00+09:00'),
  cash('EXCHANGE_OUT', '1470000', { transactionTime: '2026-08-11T09:00:00+09:00', settlementDate: '2026-08-11' }), cash('EXCHANGE_IN', '1050', { currency: 'USD', exchangeRate: '1400', transactionTime: '2026-08-11T09:00:00+09:00', settlementDate: '2026-08-11' }),
  trade('BUY', 'AAPL', 10, '800', '2026-08-12T06:30:00+09:00', { currency: 'USD', exchangeRate: '1400' }),
];

test('⑨ real-record: 원금은 거래내역(입금 − 출금) · 총손익 = 총자산 − 원금 · 6시간에 한 번만 읽음 · 실패면 지난 합계 · 응답에 거래 행 없음', async () => {
  let t = at('2026-11-27'); const st = { positions: [pos('AAPL', 'USD', 10, 100, 80), pos('000660', 'KRW', 10, 70000)], rate: 1400, cash: { KRW: 500_000, USD: 250 }, tx: history, txCalls: [] };
  const rec = createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t });
  let s = await rec.status();
  assert.equal(s.error, null); assert.equal(s.balance.total, 2_950_000); assert.equal(s.marks.length, 1); assert.equal(s.chainCheck.ok, true);
  assert.deepEqual(st.txCalls, [{}], '전체 기간 · 전체 유형 한 번');
  const p = s.principal;
  assert.deepEqual({ krw: p.krw, method: p.method, since: p.since, deposits: p.deposits, withdrawals: p.withdrawals, transfersIn: p.transfersIn, transfersOut: p.transfersOut, complete: p.complete, cancellations: p.cancellations, estimatedKrw: p.estimatedKrw, fetchError: p.fetchError },
    { krw: 2_600_000, method: 'transactions', since: '2026-08-01', deposits: 3_000_000, withdrawals: 400_000, transfersIn: 0, transfersOut: 0, complete: true, cancellations: 1, estimatedKrw: 2_670_000, fetchError: null });
  assert.deepEqual([p.advances, p.advanceCount, p.cashCheck && p.cashCheck.ok, p.cashCheck && p.cashCheck.gapKrw], [0, 0, true, 0], '현금 대조: 거래내역으로 본 현금 = 실제 현금');
  assert.equal(p.asOf, new Date(t).toISOString()); assert.equal(p.note, TX_PRINCIPAL_NOTE); assert.deepEqual(p.byMonth, { '2026-08': 3_000_000, '2026-10': -400_000 });
  const r = s.returns;
  assert.deepEqual([r.method, r.totalPnlKrw, r.returnPct, r.realizedKrw, r.unrealizedKrw, r.dividendsKrw, r.interestKrw, r.feesKrw, r.otherKrw], ['transactions', 350_000, 13.46, 50_000, 280_000, 10_000, 0, 0, 10_000]);
  assert.deepEqual(r.realizedByMonth, { '2026-09': 50_000 }); assert.deepEqual(r.realizedByYear, { 2026: 50_000 });
  assert.deepEqual([r.since, r.asOf, r.twrSince, r.totalKrw], ['2026-08-01', '2026-11-27', '2026-11-27', 2_950_000]); assert.equal(r.twrPct, 0);
  for (const k of ['realizedUnknownSells', 'note', 'twrPct']) assert.ok(k in r, `기존 필드 ${k} 유지`);
  const text = JSON.stringify(s); assert.ok(!text.includes('transactionType') && !text.includes('settlementDate') && !text.includes('isCancellation'), '응답에 거래 행 없음');
  // 6시간 안에는 다시 읽지 않는다 · 지나면 읽는다 · 실패하면 지난 합계 + fetchError
  t += 3600e3; s = await rec.status(); assert.equal(st.txCalls.length, 1);
  t += TX_REFRESH_MS; st.txFail = 'rate_limited'; s = await rec.status(); assert.equal(st.txCalls.length, 2);
  assert.equal(s.principal.method, 'transactions'); assert.equal(s.principal.krw, 2_600_000); assert.equal(s.principal.fetchError, 'rate_limited'); assert.equal(s.returns.method, 'transactions');
  t += 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 2, '실패도 6시간에 한 번');
  t += TX_REFRESH_MS; st.txFail = null; st.tx = [...history, cash('DEPOSIT', '100000', { transactionTime: '2026-11-27T09:00:00+09:00', settlementDate: '2026-11-27' })]; s = await rec.status();
  assert.equal(s.principal.krw, 2_700_000); assert.equal(s.principal.fetchError, null);
  // 거래내역에는 입금 10만 원이 있는데 실제 현금은 그대로 → 현금 대조가 어긋남을 알린다(원금 '일부 모름')
  assert.deepEqual([s.principal.cashCheck.ok, s.principal.cashCheck.gapKrw, s.principal.complete], [false, 100_000, false]);
});

test('⑨ real-record 대체 경로: 한 번도 못 읽으면 추정(estimated) 그대로 + 사유 코드 · 형식 오류도 같음 · transactions 없는 리더는 예전 그대로', async () => {
  const t = at('2026-11-27'), base = { positions: [pos('AAPL', 'USD', 10, 100, 80), pos('000660', 'KRW', 10, 70000)], rate: 1400, cash: { KRW: 500_000, USD: 250 } };
  let st = { ...base, tx: history, txCalls: [], txFail: 'upstream_failed' };
  let s = await createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t }).status();
  assert.equal(s.principal.method, 'estimated'); assert.equal(s.principal.krw, 2_670_000); assert.equal(s.principal.fetchError, 'upstream_failed');
  assert.deepEqual([s.returns.method, s.returns.dividendsKrw, s.returns.interestKrw, s.returns.feesKrw, s.returns.totalPnlKrw], ['estimated', null, null, null, 280_000]);
  st = { ...base, tx: [{ ...cash('DEPOSIT', '1000'), amount: 'oops', netAmount: 'oops' }], txCalls: [] };
  s = await createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t }).status();
  assert.equal(s.principal.method, 'estimated'); assert.equal(s.principal.fetchError, 'invalid_transaction', '이상한 행은 원금을 틀리게 하지 않고 추정으로');
  st = { ...base, txCalls: [] };
  s = await createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t }).status();
  assert.equal(s.principal.method, 'estimated'); assert.ok(!('fetchError' in s.principal)); assert.equal(s.returns.method, 'estimated');
});

test('⑩ real-record: 읽은 뒤 새 추정 입출금이 보이면 10분 뒤 일찍 다시 읽음(넣은 돈이 손익으로 오래 보이지 않게) · 기록보다 많이 판 매도는 원금 미완', async () => {
  let t = Date.parse('2026-11-27T14:50:00Z'); // 23:50 KST
  const st = { positions: [pos('AAPL', 'USD', 10, 100, 80), pos('000660', 'KRW', 10, 70000)], rate: 1400, cash: { KRW: 500_000, USD: 250 }, tx: history, txCalls: [] };
  const rec = createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t });
  let s = await rec.status(); assert.equal(st.txCalls.length, 1); assert.equal(s.principal.complete, true);
  t += 20 * 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 1, '다음 날 첫 평가점에 입출금이 없으면 다시 읽지 않는다');
  st.cash.KRW += 1_000_000; t += 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 2, '새 추정 입출금 → 일찍 다시 읽음');
  t += 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 2, '같은 입출금으로는 다시 읽지 않는다');
  st.cash.KRW += 500_000; t += 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 2, `${TX_EARLY_MS / 60e3}분 안에는 다시 읽지 않는다`);
  t += TX_EARLY_MS; s = await rec.status(); assert.equal(st.txCalls.length, 3);
  // 거래내역 밖에서 들어온 주식(기록보다 많이 판 매도)은 원금을 '일부 모름'으로
  st.tx = [...history, trade('SELL', '035420', 5, '1000000', '2026-11-20T06:30:00+09:00')]; t += TX_REFRESH_MS; s = await rec.status();
  assert.equal(st.txCalls.length, 4); assert.equal(s.principal.complete, false); assert.ok(s.principal.unknowns.some(u => u.reason === 'exceeds_holding'));
});

// ── TL2(2026-11-30) ───────────────────────────────────────────────────────────────────────────────
// 실제 계좌 점검에서 찾은 세 가지를 합성 자료로 다시 만든다(실제 금액·종목은 넣지 않는다).
const day = (d, hm = '00:06:00') => `${d}T${hm}+09:00`;
const kr = (type, symbol, qty, amount, d, hm, o = {}) => trade(type, symbol, qty, String(amount), day(d, hm), o);
const dep = (amount, d, hm) => cash('DEPOSIT', String(amount), { transactionTime: day(d, hm), settlementDate: d });
const wd = (amount, d, hm) => cash('WITHDRAWAL', String(amount), { transactionTime: day(d, hm), settlementDate: d });

test('⑪ 순서(TL2): 같은 결제일에 사고판 종목은 매도 행의 처리 시각이 앞서도 매수를 먼저 센다 — 없는 보유가 남지 않고 실현손익을 모름으로 두지 않는다', () => {
  const l = L([
    kr('BUY', '111111', 10, 100_000, '2026-03-02', '00:05:10'),
    // 03-04 결제: 그날 다 팔고(00:05:01) 다시 20주 삼(00:05:09) — 매도 행이 8초 앞
    kr('SELL', '111111', 10, 120_000, '2026-03-04', '00:05:01'), kr('BUY', '111111', 20, 220_000, '2026-03-04', '00:05:09'),
    // 03-06 결제: 당일 매매(보유 20 → 30주 팔고 10주 삼) — 매도가 앞에 와도 '기록보다 많이 판 매도'가 아니다
    kr('SELL', '111111', 30, 345_000, '2026-03-06', '00:05:00'), kr('BUY', '111111', 10, 112_000, '2026-03-06', '00:05:30'),
  ]);
  assert.equal(l.realizedUnknownSells, 0); assert.equal(l.realizedSells, 2); assert.equal(l.realizedComplete, true); assert.deepEqual(l.unknowns, []);
  // 03-04: (100,000 + 220,000) ÷ 30주 → 10주 원가 106,666.67 → +13,333.33 · 03-06: 남은 20주 213,333.33 + 112,000 = 325,333.33 → 30주 전부 팔아 +19,666.67 · 합 = 판 돈 465,000 − 산 돈 432,000
  assert.equal(l.realizedKrw, 33_000); assert.equal(l.cashKrw, 465_000 - 432_000);
});

test('⑫ 판 돈 미리 받기(TL2): 강한 후보(만 원 단위 · 결제 전 매도 금액의 98% 이하 · 1시간 안 출금) → 입금이 아니라 advances — 원금에서 빠지고 현금이 맞는다', () => {
  // 3,000,000 넣어 삼 → 월요일(03-09)에 3,300,000 에 팔고(결제 03-11) 그날 3,200,000 을 미리 받아 4분 뒤 3,200,050 출금 → 결제일에 갚는 행은 거래내역에 없다
  const base = [dep(3_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 30, 3_000_000, '2026-03-04', '00:05:00'), kr('SELL', '222222', 30, 3_300_000, '2026-03-11', '00:06:00')];
  const out = wd(3_200_050, '2026-03-09', '14:53:00');
  const l = L([...base, dep(3_200_000, '2026-03-09', '14:49:00'), out]);
  assert.deepEqual([l.advancesKrw, l.advanceCount, l.advanceLastDate, l.advanceUnconfirmedKrw], [3_200_000, 1, '2026-03-09', 0]);
  assert.deepEqual([l.depositsKrw, l.withdrawalsKrw, l.principalKrw], [3_000_000, 3_200_050, -200_050], '미리 받은 돈은 넣은 돈이 아니다(TL1 은 입금 6,200,000 · 원금 2,999,950)');
  assert.equal(l.realizedKrw, 300_000); assert.deepEqual(l.principalByMonth, { '2026-03': -200_050 });
  assert.equal(l.cashKrw, 3_000_000 - 3_000_000 + 3_300_000 - 3_200_050, '결제로 갚은 3,200,000 을 뺀 현금 = 실제로 남은 99,950');
  // 바로 출금이 따라붙어도 미리 받기가 아닌 것: 만 원 단위 아님 · 매도 금액의 98%(3,234,000)보다 큼 · 결제일 당일 입금 · 매도가 평일 6일 뒤 결제
  for (const [name, row, w] of [['만 원 단위 아님', dep(3_199_999, '2026-03-09', '14:49:00'), out], ['98% 보다 큼', dep(3_240_000, '2026-03-09', '14:49:00'), wd(3_240_000, '2026-03-09', '14:53:00')],
    ['결제일 입금', dep(3_200_000, '2026-03-11', '14:49:00'), wd(3_200_000, '2026-03-11', '14:53:00')], ['평일 6일 뒤 결제', dep(3_200_000, '2026-03-03', '14:49:00'), wd(3_200_000, '2026-03-03', '14:53:00')]]) {
    const x = L([...base, row, w]); assert.equal(x.advancesKrw, 0, name); assert.equal(x.advanceUnconfirmedKrw, 0, name); assert.equal(x.depositsKrw, 3_000_000 + Number(row.amount), name);
  }
  // 휴장일 여유: 평일 3~5일 뒤 결제도 '1시간 안 출금'이 따라붙으면 미리 받기. 출금이 작으면(입금의 40% 미만) 따라붙은 것으로 보지 않는다.
  assert.equal(L([...base, dep(3_200_000, '2026-03-06', '14:49:00'), wd(3_200_000, '2026-03-06', '15:20:00')]).advancesKrw, 3_200_000);
  assert.equal(L([...base, dep(3_200_000, '2026-03-06', '14:49:00'), wd(3_200_000, '2026-03-06', '16:30:00')]).advancesKrw, 0, '1시간 넘어 뺀 것');
  assert.equal(L([...base, dep(3_200_000, '2026-03-06', '14:49:00'), wd(10_000, '2026-03-06', '14:50:00')]).advancesKrw, 0, '만 원만 뺀 것');
  // 강한 후보 먼저: 아침에 넣은 진짜 입금(출금 없음)이 매도 대금을 먼저 차지하지 않는다 → 진짜 미리 받기가 그대로 잡히고, 아침 입금은 넣은 돈
  const first = L([...base, dep(1_000_000, '2026-03-09', '09:00:00'), dep(3_200_000, '2026-03-09', '14:49:00'), out]);
  assert.deepEqual([first.advancesKrw, first.advanceCount, first.depositsKrw, first.advanceUnconfirmedKrw], [3_200_000, 1, 4_000_000, 0]);
  // 두 번 나눠 받기(각각 바로 출금): 남은 한도(98%)까지만
  const two = L([...base, dep(2_000_000, '2026-03-09', '10:00:00'), wd(2_000_000, '2026-03-09', '10:01:00'), dep(1_200_000, '2026-03-09', '11:00:00'), wd(1_200_000, '2026-03-09', '11:01:00'), dep(500_000, '2026-03-10', '10:00:00'), wd(500_000, '2026-03-10', '10:01:00')]);
  assert.deepEqual([two.advancesKrw, two.advanceCount, two.depositsKrw], [3_200_000, 2, 3_000_000 + 500_000]);
  // 아직 결제 전인 매도(미결제 행)도 '결제 전 매도'다 — 갚은 몫은 아직 0 이라 받은 돈이 현금 흐름에 그대로 있다
  const pend = L([dep(3_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 30, 3_000_000, '2026-03-04', '00:05:00'), tx('SELL', { symbol: '222222', assetClass: 'STOCK', quantity: '30', amount: '3300000', netAmount: '3300000', settled: false, transactionTime: null, settlementDate: '2026-03-11' }), dep(3_200_000, '2026-03-09', '14:49:00'), wd(3_200_000, '2026-03-09', '14:53:00')]);
  assert.deepEqual([pend.advancesKrw, pend.pending, pend.principalKrw, pend.cashKrw], [3_200_000, 1, -200_000, 0]);
});

test('⑫-2 약한 후보(바로 출금 없음): 매도 날의 진짜 입금과 모양이 같아 그대로는 세지 않는다 — 실제 현금과 맞을 때만 미리 받기로 센다 · 확인된 것은 기억한다', () => {
  // 팔고(결제 03-11) 03-09 에 3,200,000 이 들어오고 다음 날 3,200,000 을 뺐다. 미리 받기였다면 결제 뒤 실제 현금은 100,000, 진짜 입금이었다면 3,300,000.
  const rows = [dep(3_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 30, 3_000_000, '2026-03-04', '00:05:00'), kr('SELL', '222222', 30, 3_300_000, '2026-03-11', '00:06:00'), dep(3_200_000, '2026-03-09', '14:49:00'), wd(3_200_000, '2026-03-10', '10:00:00')];
  const run = (r, o) => ledgerFromTransactions(r, { now: () => Date.parse('2026-11-26T03:00:00Z'), ...o });
  const blind = run(rows, {}); // 실제 현금을 모르면 넣은 돈으로 두고 알린다(수익을 크게 잘못 보이는 쪽을 피한다)
  assert.deepEqual([blind.advancesKrw, blind.advanceUnconfirmedKrw, blind.advanceUnconfirmedCount, blind.depositsKrw, blind.cashKrw], [0, 3_200_000, 1, 6_200_000, 3_300_000]);
  const memo = { confirmed: new Set(), seen: new Set() };
  const adv = run(rows, { actualCashKrw: 100_000, memo }); // 현금이 3,200,000 모자람 → 그 입금이 설명한다
  assert.deepEqual([adv.advancesKrw, adv.advanceCount, adv.advanceUnconfirmedKrw, adv.depositsKrw, adv.principalKrw, adv.cashKrw], [3_200_000, 1, 0, 3_000_000, -200_000, 100_000]);
  // 다음 읽기에 미결제 매매가 있어 대조를 못 해도, 확인된 것은 그대로 미리 받기(원금이 읽을 때마다 오르내리지 않는다)
  const later = run([...rows, tx('BUY', { symbol: '333333', assetClass: 'STOCK', quantity: '1', amount: '50000', netAmount: '50000', settled: false, transactionTime: null, settlementDate: '2026-03-13' })], { actualCashKrw: 50_000, memo });
  assert.deepEqual([later.pending, later.advancesKrw, later.advanceUnconfirmedKrw], [1, 3_200_000, 0]);
  const real = run(rows, { actualCashKrw: 3_300_000, memo: { confirmed: new Set(), seen: new Set() } }); // 현금이 맞는다 → 진짜 입금
  assert.deepEqual([real.advancesKrw, real.advanceUnconfirmedKrw, real.depositsKrw, real.cashKrw], [0, 0, 6_200_000, 3_300_000]);
  // 어느 묶음으로도 설명되지 않으면 세지 않는다(현금 대조가 차이를 알린다)
  const odd = run(rows, { actualCashKrw: 1_500_000, memo: { confirmed: new Set(), seen: new Set() } });
  assert.deepEqual([odd.advancesKrw, odd.advanceUnconfirmedKrw, odd.cashKrw], [0, 3_200_000, 3_300_000]);
  // 약한 후보가 여럿이면 현금 차이에 가장 가까운 묶음만: 차이 500,000 ← {300,000 + 200,000} (400,000 은 진짜 입금)
  const many = [dep(5_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 50, 5_000_000, '2026-03-04', '00:05:00'), kr('SELL', '222222', 50, 5_500_000, '2026-03-11', '00:06:00'), dep(300_000, '2026-03-09', '10:00:00'), dep(400_000, '2026-03-09', '11:00:00'), dep(200_000, '2026-03-10', '10:00:00')];
  const m = run(many, { actualCashKrw: 5_500_000 + 900_000 - 500_000 });
  assert.deepEqual([m.advancesKrw, m.advanceCount, m.depositsKrw, m.advanceUnconfirmedKrw], [500_000, 2, 5_400_000, 0]);
});

test('⑬ 종목이 붙은 주식 입금(ETF 분배금)은 배당 — 원금도 채권 현금도 아니다 · 현금에는 들어간다', () => {
  const l = L([dep(1_000_000, '2026-02-02', '09:00:00'), kr('BUY', '333333', 2, 48_000, '2026-02-04', '00:05:00'), cash('DEPOSIT', '1950', { symbol: '333333', assetClass: 'STOCK', transactionTime: day('2026-02-03', '16:00:00'), settlementDate: '2026-02-03' }), cash('DIVIDEND', '500')]);
  assert.deepEqual([l.dividendsKrw, l.securityCashKrw, l.depositsKrw, l.principalKrw, l.cashKrw], [2_450, 0, 1_000_000, 1_000_000, 1_000_000 - 48_000 + 1_950 + 500]);
});

test('⑭ real-record(TL2): 미리 받은 판 돈을 뺀 원금으로 총손익 · 현금 대조 · 약한 후보는 실제 현금으로 확인 · 화면 요약(0 이하 원금 포함)', async () => {
  const { accountSummary } = await import('../lib/holdings-view.js');
  const t = at('2026-11-27'), mk = st => createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t }).status();
  const view = (s, cashKrw) => accountSummary({ kind: 'real', holdings: { value: 0, pnl: 0, returnPct: 0 }, cashKrw, real: { principal: s.principal, returns: s.returns, balance: s.balance }, today: '2026-11-27' });
  // 3,000,000 넣음 → 30주 사서 3,300,000 에 팔고 3,200,000 을 미리 받아 3,200,050 출금 → 남은 현금 99,950 · 보유 없음
  const rows = [dep(3_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 30, 3_000_000, '2026-03-04', '00:05:00'), kr('SELL', '222222', 30, 3_300_000, '2026-03-11', '00:06:00'), dep(3_200_000, '2026-03-09', '14:49:00'), wd(3_200_050, '2026-03-09', '14:53:00')];
  const s = await mk({ positions: [], rate: 1400, cash: { KRW: 99_950, USD: 0 }, tx: rows, txCalls: [] });
  assert.deepEqual([s.principal.krw, s.principal.deposits, s.principal.withdrawals, s.principal.advances, s.principal.advanceCount, s.principal.advanceUnconfirmed], [-200_050, 3_000_000, 3_200_050, 3_200_000, 1, 0]);
  assert.deepEqual([s.principal.cashCheck.ok, s.principal.cashCheck.gapKrw, s.principal.complete], [true, 0, true]);
  assert.deepEqual([s.returns.totalPnlKrw, s.returns.realizedKrw], [99_950 + 200_050, 300_000], '총손익 = 총자산 − 원금 = 실현손익(TL1 이면 원금 2,999,950 · 총손익 −2,900,000 으로 보였다)');
  // 화면 요약: 원금이 0 이하(넣은 돈보다 뺀 돈이 많음)여도 원금·총손익을 그대로 보이고 수익률(%)만 비운다
  const v = view(s, 99_950);
  assert.deepEqual([v.principal.krw, v.principal.advances, v.principal.advanceCount, v.principal.cashGapKrw, v.totalPnl.krw, v.totalPnl.pct], [-200_050, 3_200_000, 1, null, 300_000, null]);
  // 규칙이 못 가려낸 경우(만 원 단위가 아닌 미리 받기)는 현금 대조가 잡는다 → 원금 '일부 모름' + 차이 금액
  const s2 = await mk({ positions: [], rate: 1400, cash: { KRW: 99_950, USD: 0 }, tx: [...rows.slice(0, 3), dep(3_199_999, '2026-03-09', '14:49:00'), wd(3_200_049, '2026-03-09', '14:53:00')], txCalls: [] });
  assert.deepEqual([s2.principal.advances, s2.principal.cashCheck.ok, s2.principal.cashCheck.gapKrw, s2.principal.complete], [0, false, 3_200_000, false]);
  const v2 = view(s2, 99_950); assert.deepEqual([v2.principal.advances, v2.principal.cashGapKrw, v2.principal.complete], [0, 3_200_000, false]);
  // 약한 후보(바로 출금 없음 · 다음 날 출금): 실제 현금이 100,000 이면 미리 받기로 확인, 3,300,000 이면 진짜 입금 — 둘 다 현금 대조 통과
  const weakRows = [...rows.slice(0, 3), dep(3_200_000, '2026-03-09', '14:49:00'), wd(3_200_000, '2026-03-10', '10:00:00')];
  const w1 = await mk({ positions: [], rate: 1400, cash: { KRW: 100_000, USD: 0 }, tx: weakRows, txCalls: [] });
  assert.deepEqual([w1.principal.krw, w1.principal.advances, w1.principal.advanceUnconfirmed, w1.principal.cashCheck.ok, w1.returns.totalPnlKrw], [-200_000, 3_200_000, 0, true, 300_000]);
  const w2 = await mk({ positions: [], rate: 1400, cash: { KRW: 3_300_000, USD: 0 }, tx: weakRows, txCalls: [] });
  assert.deepEqual([w2.principal.krw, w2.principal.advances, w2.principal.advanceUnconfirmed, w2.principal.cashCheck.ok, w2.returns.totalPnlKrw], [3_000_000, 0, 0, true, 300_000]);
});

test('⑭-2 real-record: 잔고를 못 읽은 조회(보류)에서는 거래내역 다시 읽기를 미룬다 — 현금 짝이 없는 합계로 바뀌어 현금 대조가 사라지지 않게', async () => {
  let t = at('2026-11-27'); const rows = [dep(3_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 30, 3_000_000, '2026-03-04', '00:05:00'), kr('SELL', '222222', 30, 3_300_000, '2026-03-11', '00:06:00'), dep(3_199_999, '2026-03-09', '14:49:00'), wd(3_200_049, '2026-03-09', '14:53:00')];
  const st = { positions: [], rate: 1400, cash: { KRW: 99_950, USD: 0 }, tx: rows, txCalls: [] }, read = fakeToss(st), cash0 = read.cash;
  let failUsd = false; read.cash = async c => { if (failUsd && c === 'USD') { const e = new Error('x'); e.code = 'us_cash_failed'; throw e; } return cash0(c); };
  const rec = createRealRecord({ reader: createTossRecordReader({ read }), store: store(), readMarket, now: () => t });
  let s = await rec.status(); assert.deepEqual([st.txCalls.length, s.principal.cashCheck.ok, s.principal.complete], [1, false, false]);
  t += TX_REFRESH_MS + 1000; failUsd = true; s = await rec.status(); // 다시 읽을 때가 됐지만 이번 조회는 달러 현금을 못 읽음
  assert.deepEqual([s.markStale, st.txCalls.length, s.principal.cashCheck.ok, s.principal.complete], [true, 1, false, false], '다시 읽지 않고, 알던 현금 대조 결과를 그대로 둔다');
  t += 25 * 60e3; failUsd = false; s = await rec.status(); assert.deepEqual([s.markStale, st.txCalls.length, s.principal.cashCheck.ok], [false, 2, false], '다음 정상 조회에서 다시 읽는다');
});

test('⑮ real-record: 한 번도 못 읽은 채 실패하면(서버를 막 띄운 뒤 조회 한도) 6시간이 아니라 15분 뒤 다시 읽는다 · retry-after 가 더 길면 그만큼 · 읽은 뒤의 실패는 6시간 그대로', async () => {
  let t = at('2026-11-27'); const st = { positions: [pos('AAPL', 'USD', 10, 100, 80), pos('000660', 'KRW', 10, 70000)], rate: 1400, cash: { KRW: 500_000, USD: 250 }, tx: history, txCalls: [], txFail: 'rate_limited' };
  const rec = createRealRecord({ reader: createTossRecordReader({ read: fakeToss(st) }), store: store(), readMarket, now: () => t });
  let s = await rec.status(); assert.deepEqual([st.txCalls.length, s.principal.method, s.principal.fetchError], [1, 'estimated', 'rate_limited']);
  t += TX_RETRY_MS - 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 1, '15분 안에는 다시 읽지 않는다');
  t += 2 * 60e3; s = await rec.status(); assert.equal(st.txCalls.length, 2, '15분 뒤 다시 읽음(아직 실패)'); assert.equal(s.principal.method, 'estimated');
  st.txFail = null; t += TX_RETRY_MS + 1000; s = await rec.status(); assert.deepEqual([st.txCalls.length, s.principal.method, s.principal.krw, s.principal.fetchError], [3, 'transactions', 2_600_000, null]);
  st.txFail = 'rate_limited'; t += TX_REFRESH_MS + 1000; s = await rec.status(); assert.equal(st.txCalls.length, 4); assert.equal(s.principal.method, 'transactions', '읽은 뒤의 실패는 지난 합계');
  t += TX_RETRY_MS + 1000; s = await rec.status(); assert.equal(st.txCalls.length, 4, '읽은 적이 있으면 실패 뒤에도 6시간에 한 번');
  // retry-after 가 15분보다 길면 그만큼 기다린다
  let t2 = at('2026-11-27'); const st2 = { ...st, txCalls: [], txFail: 'rate_limited', retryAfter: 1800 };
  const read2 = fakeToss(st2), tx0 = read2.transactions; read2.transactions = async o => { try { return await tx0(o); } catch (e) { e.retryAfterSeconds = st2.retryAfter; throw e; } };
  const rec2 = createRealRecord({ reader: createTossRecordReader({ read: read2 }), store: store(), readMarket, now: () => t2 });
  await rec2.status(); st2.cash.KRW += 1_000_000; t2 += TX_RETRY_MS + 1000; await rec2.status(); assert.equal(st2.txCalls.length, 1, 'retry-after 30분 안 — 새 입출금이 보여도(이른 다시 읽기) 그 시간은 지킨다');
  t2 += 15 * 60e3; await rec2.status(); assert.equal(st2.txCalls.length, 2);
});

test('⑯ 미리 받기 경계(API 코드 검토 2026-11-30): 금액 없는 미결제 매도 · 한 출금을 두 입금이 함께 쓰는 경우 · 앞선 진짜 입금이 한도를 차지하는 경우 · 환율 없는 달러 분배금', () => {
  const base = [dep(3_000_000, '2026-03-02', '09:00:00'), kr('BUY', '222222', 30, 3_000_000, '2026-03-04', '00:05:00')];
  const run = (r, o) => ledgerFromTransactions(r, { now: () => Date.parse('2026-11-26T03:00:00Z'), ...o });
  // 1) 미결제 매도의 금액이 비어 있으면 한도를 모른다 → 큰 입금을 바로 뺐어도 미리 받기로 세지 않고 '확인 못 함'으로 알린다
  const blind = run([...base, tx('SELL', { symbol: '222222', assetClass: 'STOCK', quantity: '30', settled: false, transactionTime: null, settlementDate: '2026-03-11' }), dep(5_000_000, '2026-03-09', '14:49:00'), wd(3_000_000, '2026-03-09', '14:53:00')]);
  assert.deepEqual([blind.advancesKrw, blind.advanceUnconfirmedKrw, blind.advanceUnconfirmedCount, blind.depositsKrw, blind.pending], [0, 5_000_000, 1, 8_000_000, 1]);
  // 2) 10:00 입금(진짜) · 10:30 입금(미리 받기) · 10:40 출금 하나 → 출금은 바로 앞 입금에만 붙는다
  const sell = kr('SELL', '222222', 30, 3_000_000, '2026-03-11', '00:06:00');
  const share = run([...base, sell, dep(1_000_000, '2026-03-09', '10:00:00'), dep(2_900_000, '2026-03-09', '10:30:00'), wd(2_000_000, '2026-03-09', '10:40:00')]);
  assert.deepEqual([share.advancesKrw, share.advanceCount, share.depositsKrw], [2_900_000, 1, 4_000_000]);
  // 3) 앞선 진짜 입금 1,000,000 과 뒤의 미리 받기 3,000,000(다음 날 출금): 둘 다 약한 후보로 두고, 실제 현금에 맞는 쪽만 센다(둘을 함께는 한도를 넘는다)
  const rows = [...base, kr('SELL', '222222', 30, 3_300_000, '2026-03-11', '00:06:00'), dep(1_000_000, '2026-03-09', '09:00:00'), dep(3_000_000, '2026-03-09', '14:00:00'), wd(3_000_000, '2026-03-10', '10:00:00')];
  const pick = run(rows, { actualCashKrw: 1_300_000 });
  assert.deepEqual([pick.advancesKrw, pick.advanceCount, pick.advanceUnconfirmedKrw, pick.depositsKrw, pick.cashKrw], [3_000_000, 1, 0, 4_000_000, 1_300_000]);
  const none = run(rows, {}); assert.deepEqual([none.advancesKrw, none.advanceUnconfirmedKrw, none.advanceUnconfirmedCount], [0, 4_000_000, 2]);
  // 4) 환율 없는 달러 분배금: 배당 금액은 모르지만 원금은 다 센 것이다
  const div = run([...base, cash('DEPOSIT', '12.5', { currency: 'USD', symbol: 'SPYM', assetClass: 'STOCK' })]);
  assert.equal(div.principalComplete, true); assert.deepEqual(div.unknowns.map(u => [u.reason, u.type, u.currency]), [['usd_no_rate_income', 'DEPOSIT', 'USD']]);
});
