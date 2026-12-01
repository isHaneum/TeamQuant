// 토스 거래내역 → 원금·실현손익 합계(순수 함수 · 2026-11-26 · TL1 → 2026-11-30 · TL2). lib/real-record.js 가 토스 실계좌 기록의 원금을 추정(RR2) 대신 실제 입출금으로 센다.
// 입력: GET /api/v1/transactions(토스 Open API 1.2.28) 의 Transaction 배열. 출력: 합계만(거래 한 건씩의 행·주문번호·계좌번호는 내지 않는다).
// 문서에서 가져온 전제(1.2.28 · 2026-11-26 확인):
//   · 금액(filledPrice·amount·commission·tax·netAmount)은 그 거래 currency 단위이고 부호가 없다. 방향은 transactionType 으로 정한다. 정산 금액은 netAmount 를 쓴다(문서: 직접 계산하지 말 것).
//   · exchangeRate = 1 USD 당 원. USD 결제 완료 거래에만 있고 비어 있을 수 있다(없으면 원화로 바꾸지 않고 unknowns 에 적는다 — 0 으로 두지 않는다).
//   · 취소(isCancellation:true): 원래 유형을 유지하고 원거래는 목록에 나오지 않는다 → 원거래 + 취소 = 계좌에 남는 효과 0 이므로 취소 행은 모든 합계에서 뺀다(cancellations 로만 센다).
//     반대 방향 새 거래로 처리한 경우는 isCancellation:false 로 둘 다 나오므로 그대로 더한다(문서 설명).
//   · 미결제(settled:false)는 매매(BUY·SELL)뿐이고 단가·환율·시각이 비어 있으며 국내는 결제 뒤 여러 건으로 바뀔 수 있다 → 결제 뒤에 센다(pending 으로만 센다).
//   · DEPOSIT·WITHDRAWAL 중 assetClass 가 있는 것은 은행 입출금이 아니라 종목에서 나온 돈이라 원금에 넣지 않는다: 채권 만기 원리금·채권 이자 세금은 securityCashKrw,
//     주식(ETF 포함) 종목이 붙은 입금은 분배금·배당이라 dividendsKrw(TL2 · 실제 거래내역에서 분기마다 들어오는 ETF 분배금이 이 모양이었고 증권사 화면의 배당금 합계와 맞았다).
//   · EXCHANGE_IN·EXCHANGE_OUT(환전)은 계좌 안 통화 이동이라 원금이 아니다(환전 차이는 손익의 '그 밖'으로 남는다).
//   · SECURITIES_TRANSFER_IN·_OUT(타사 이관·주식배당 등)은 문서상 amount 가 null 이다 → 금액이 있을 때만 원금 ±, 없으면 unknowns(transfer_no_value) · 그 종목 평균 단가는 모름으로 둔다.
// 순서(TL2): 결제일(settlementDate) → 유형 순위(매수·입고가 매도·출고보다 먼저) → 처리 시각 → 목록에서 뒤에 있는 것 먼저.
//   TL1 은 처리 시각(transactionTime)만으로 줄을 세웠다. 처리 시각은 체결 시각이 아니라 결제 처리 묶음의 시각이라, 같은 날 사고판 종목은 매도 행이 매수 행보다 몇 초 앞에 올 수 있다.
//   그러면 매도가 '기록보다 많이 판 매도'(실현손익 모름)가 되고 그 뒤 매수가 팔리지 않은 보유로 남았다(실제 계좌 2026-11-30 점검에서 확인 · 합성 자료 시험 ⑪).
//   같은 결제일 안에서는 실제 체결 순서를 알 수 없어 매수를 먼저 센다(없는 주식은 팔 수 없다). 그날 판 뒤 다시 산 경우 평균 단가가 실제와 조금 다를 수 있지만 다 팔면 합계는 같다.
// 실현손익(이동평균법 · TL2 는 원화 원가): 종목(통화 + symbol, 없으면 isinCode)별로 매수 금액을 '그 매수 거래의 환율'로 원화로 바꿔 평균 원가를 만들고,
//   매도 한 건의 실현손익 = 매도 금액(그 매도 거래 환율로 원화) − 평균 원화 원가 × 수량 − 그 매도의 수수료·세금(원화). 매수 수수료·세금은 tradeCostsKrw 에만(실현손익에 넣지 않음).
//   TL1 은 달러 차익 × 매도 환율(산 뒤 환율 변화는 '그 밖')이었다. 증권사 화면(판매수익)은 산 날 환율 원가 기준이라 숫자가 달라 보였다 → 같은 기준으로 맞춘다(홈 평가손익도 산 날 환율 원가 · 결정 42).
//   월('YYYY-MM')·연('YYYY')은 그 매도의 처리 시각 KST 날짜. amount 기준이라 옵션(1계약 = 100주)·채권도 같은 식으로 맞는다.
// 판 돈 미리 받기(TL2 · advancesKrw): 국내 주식을 팔고 결제(영업일 2일 뒤) 전에 그 돈을 미리 받으면, 거래내역에는 그 금액이 보통 입금(DEPOSIT)으로 찍히고 결제일에 갚는 행은 없다.
//   그대로 세면 원금이 미리 받은 금액만큼 부풀고(받은 돈은 곧 출금으로도 찍히지만, 갚은 돈은 어디에도 없다) 총손익이 그만큼 줄어 보인다(실제 계좌 2026-11-30 점검 · 원화 현금 대조로 확인).
//   증권사 안내(매도증권(판매금) 담보대출 · 옛 이름 '주식판매금 미리받기' · 2026-11-30 조사): 1만 원 단위 · 판매금의 98%까지 · 당일과 직전 영업일에 판 국내 주식 · 결제일에 자동 상환.
//   가려내는 규칙(행에 표식이 없어 모양으로 본다): 원화 입금(종목 없음)이 ① 만 원 단위이고 ② 그때 아직 결제 안 된 국내 매도 금액의 98%(이미 미리 받은 몫을 뺀 나머지) 이하이며 ③ 그 매도가 곧 결제된다.
//     강한 후보 = 입금 뒤 1시간 안에 출금이 입금의 40% 이상 따라붙음(미리 받아 바로 뺀 것) → 평일 5일 안 결제까지 본다(휴장일 여유) · 강한 후보부터 매도 대금에 짝짓는다.
//     약한 후보 = 바로 출금이 없음 · 평일 2일 안 결제. 매도 날 넣은 진짜 입금도 같은 모양이라 그대로는 세지 않는다 —
//       실제 원화 현금(actualCashKrw)을 받은 조용한 읽기(미결제 없음)에서 '거래내역으로 본 현금 − 강한 후보가 갚은 돈 − 실제 현금'을 허용 차이 안으로 설명하는 묶음만 미리 받기로 센다(memo.confirmed 에 기억 · 다음 읽기에 미결제가 있어도 유지).
//       확인 못 한 약한 후보는 넣은 돈으로 두고 advanceUnconfirmedKrw 로 알린다(원금을 작게 = 수익을 크게 잘못 보이느니 그 반대가 낫다).
//   그래도 틀릴 수 있다(바로 뺀 진짜 입금 · 휴장일이 낀 약한 후보) → 아래 현금 대조(cashKrw·cashUsd)로 부르는 쪽이 확인한다.
// 현금 대조(TL2 · cashKrw·cashUsd): 결제된 거래의 정산 금액을 통화별로 더하고 미리 받은 돈 중 결제로 갚은 몫을 뺀 '거래내역으로 본 현금'. 실제 현금(매수 가능 금액)과 같아야 한다.
//   다르면 거래내역에 없는 돈의 움직임이 있다는 뜻이다 — 부르는 쪽(real-record)이 차이를 원금 옆에 알린다. 금액 없는 행이 섞이면 cashComplete:false.
// 이상한 값(모르는 유형·통화, 숫자가 아닌 금액, 음수, 날짜 모양이 아님)은 0 으로 두지 않고 던진다 — 원금을 틀리게 보여 주느니 추정(RR2)으로 돌아간다.
export const TOSS_LEDGER_VERSION = 'TL2-2026-11-30';
export const TX_TYPES = ['BUY', 'SELL', 'SECURITIES_TRANSFER_IN', 'SECURITIES_TRANSFER_OUT', 'DEPOSIT', 'WITHDRAWAL', 'EXCHANGE_IN', 'EXCHANGE_OUT', 'DIVIDEND', 'INTEREST', 'FEE'];
/** 판 돈 미리 받기 규칙 값: 금액 단위(원) · 매도 금액 대비 한도 · 결제까지 평일 수 · 강한 후보에 허용하는 평일 수(휴장일 여유) · '바로 출금' = quickMs 안의 출금 합이 입금의 quickShare 이상. */
export const ADVANCE_RULE = { unitKrw: 10000, ratio: 0.98, weekdays: 2, slackWeekdays: 5, quickMs: 60 * 60e3, quickShare: 0.4 };
/** 현금 대조 허용 차이: |거래내역으로 본 현금 − 실제 현금| 이 이 금액과 원금의 이 비율 중 큰 쪽을 넘으면 설명되지 않는 돈이 있다고 본다(작은 차이 = 반올림 · 미리 받기 이자 · 거래내역에 없는 소액). */
export const CASH_GAP_FLOOR_KRW = 50_000, CASH_GAP_RATIO = 0.01;
export class LedgerError extends Error { constructor(message) { super(`거래내역 형식 오류: ${message}`); this.code = 'invalid_transaction'; } }
const DEC = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/, YMD = /^\d{4}-\d{2}-\d{2}$/, EPS = 1e-9;
/** 부호 없는 10진 숫자(문자열 · 쉼표 허용) 또는 null. 공백·16진·음수·NaN 은 던진다. */
function dec(v, field, nullable) {
  if (v === null || v === undefined) { if (nullable) return null; throw new LedgerError(`${field} 없음`); }
  const s = typeof v === 'string' ? v.replace(/,/g, '').trim() : null;
  if (s !== null && !DEC.test(s)) throw new LedgerError(`${field} 숫자 아님`);
  const n = s !== null ? Number(s) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n) || n < 0) throw new LedgerError(`${field} 숫자 아님`);
  return n;
}
const kstDate = ms => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
const RANK = { DEPOSIT: 0, EXCHANGE_IN: 1, EXCHANGE_OUT: 1, SECURITIES_TRANSFER_IN: 2, BUY: 3, SELL: 4, SECURITIES_TRANSFER_OUT: 5, DIVIDEND: 6, INTEREST: 6, FEE: 7, WITHDRAWAL: 8 };
const byDay = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * 864e5).toISOString().slice(0, 10);
/** a 다음 날부터 b 까지의 평일 수(a·b = 'YYYY-MM-DD' · 휴장일은 모른다). */
const weekdaysAfter = (a, b) => { let n = 0; for (let t = Date.parse(a) + 864e5, end = Date.parse(b); t <= end; t += 864e5) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) n++; } return n; };

function parseRow(t, i) {
  if (!t || typeof t !== 'object') throw new LedgerError(`${i}번째 행`);
  if (!TX_TYPES.includes(t.transactionType)) throw new LedgerError('거래 유형');
  if (t.currency !== 'KRW' && t.currency !== 'USD') throw new LedgerError('통화');
  if (typeof t.settled !== 'boolean' || typeof t.isCancellation !== 'boolean') throw new LedgerError('결제·취소 여부');
  if (typeof t.settlementDate !== 'string' || !YMD.test(t.settlementDate) || !Number.isFinite(Date.parse(t.settlementDate))) throw new LedgerError('결제일');
  let ms = null;
  if (t.transactionTime !== null && t.transactionTime !== undefined) { ms = typeof t.transactionTime === 'string' ? Date.parse(t.transactionTime) : NaN; if (!Number.isFinite(ms)) throw new LedgerError('거래 시각'); }
  const rate = dec(t.exchangeRate, 'exchangeRate', true);
  if (rate !== null && !(rate > 0)) throw new LedgerError('환율');
  const key = typeof t.symbol === 'string' && t.symbol ? t.symbol : typeof t.isinCode === 'string' && t.isinCode ? t.isinCode : null;
  return {
    i, type: t.transactionType, currency: t.currency, settled: t.settled, cancel: t.isCancellation, assetClass: t.assetClass ?? null, key, day: t.settlementDate,
    // 처리 시각이 없으면(미결제 · 그 밖 이상한 경우) 결제일 KST 자정
    ms: ms ?? Date.parse(`${t.settlementDate}T00:00:00+09:00`),
    quantity: dec(t.quantity, 'quantity', true), amount: dec(t.amount, 'amount', true), net: dec(t.netAmount, 'netAmount', true),
    commission: dec(t.commission, 'commission', false), tax: dec(t.tax, 'tax', false), rate,
  };
}

/** 그 행이 현금을 움직이는 금액(그 통화 · 부호 있음). 현금을 움직이지 않는 행(증권 입출고)은 0, 금액을 모르면 null. */
function cashMove(r) {
  const fee = r.commission + r.tax, v = r.net ?? r.amount;
  switch (r.type) {
    case 'DEPOSIT': case 'EXCHANGE_IN': case 'DIVIDEND': case 'INTEREST': return v;
    case 'WITHDRAWAL': case 'EXCHANGE_OUT': case 'FEE': return v === null ? null : -v;
    case 'BUY': return r.net !== null ? -r.net : r.amount === null ? null : -(r.amount + fee);
    case 'SELL': return r.net !== null ? r.net : r.amount === null ? null : r.amount - fee;
    default: return 0;
  }
}
/** 판 돈 미리 받기 후보(맨 위 설명). strong = Map(입금 행 → 결제로 이미 갚은 금액) · weak = [{row, id}](현금 대조로 확인될 때만 센다) · unsure = 모양은 강한 후보인데 한도를 알 수 없는 입금 · fit = 약한 후보 묶음이 남은 한도에 함께 들어가는지.
 *  미결제 매도도 '아직 결제 안 된 매도'다. 금액이 비어 있는 미결제 매도는 한도를 모르므로 짝짓지 않는다 — 그 매도에만 기댈 수 있는 강한 후보는 unsure(넣은 돈으로 두고 알림 · 결제되면 금액이 나와 다시 판정).
 *  출금은 바로 앞(1시간 안)의 후보 입금 하나에만 붙인다(한 출금이 여러 입금을 '바로 뺀 것'으로 만들지 않게). 강한 후보를 먼저 짝지어, 먼저 들어온 진짜 입금이 매도 대금을 차지하지 않게 한다. */
function findAdvances(live, pend) {
  const sells = [...live, ...pend].filter(r => r.type === 'SELL' && r.currency === 'KRW').map(r => ({ day: r.day, left: r.amount === null ? 0 : r.amount * ADVANCE_RULE.ratio, unknown: r.amount === null, settled: r.settled })).sort(byDay);
  const amt = d => d.net ?? d.amount;
  const deps = live.filter(r => r.type === 'DEPOSIT' && r.currency === 'KRW' && !r.assetClass && amt(r) > 0 && amt(r) % ADVANCE_RULE.unitKrw === 0).sort((a, b) => a.ms - b.ms || b.i - a.i);
  const out = new Map();
  for (const w of live) { if (w.type !== 'WITHDRAWAL' || w.currency !== 'KRW' || w.assetClass) continue; let near = null; for (const d of deps) if (d.ms <= w.ms && w.ms - d.ms <= ADVANCE_RULE.quickMs && (!near || d.ms >= near.ms)) near = d; if (near) out.set(near, (out.get(near) || 0) + (amt(w) ?? 0)); }
  const isQuick = d => (out.get(d) || 0) >= amt(d) * ADVANCE_RULE.quickShare;
  // 평일 within 일은 달력으로 within + 9 일보다 멀 수 없다 → 먼 매도까지 날짜를 세지 않는다(긴 내역에서 느려지지 않게)
  const windowOf = (d, within) => { const last = addDays(d.day, within + 9); return s => s.day > d.day && s.day <= last && weekdaysAfter(d.day, s.day) <= within; };
  const take = (S, d, within) => {
    const a = amt(d), inWin = windowOf(d, within), open = S.filter(s => s.left > 0 && inWin(s));
    if (!open.length || a > open.reduce((t, s) => t + s.left, 0) + 1) return null;
    let need = a, repaid = 0;
    for (const s of open) { const u = Math.min(need, s.left); s.left -= u; need -= u; if (s.settled) repaid += u; if (need <= 0) break; }
    return repaid;
  };
  const strong = new Map(), weak = [], unsure = [];
  for (const d of deps) if (isQuick(d)) { const r = take(sells, d, ADVANCE_RULE.slackWeekdays); if (r !== null) strong.set(d, r); else { const inWin = windowOf(d, ADVANCE_RULE.slackWeekdays); if (sells.some(s => s.unknown && inWin(s))) unsure.push(d); } }
  // 약한 후보: 강한 후보가 쓰고 남은 한도에 '혼자서는' 들어가는 입금 전부(서로 겹치는 한도는 묶음을 고를 때 fit 으로 본다)
  for (const d of deps) if (!isQuick(d)) { const inWin = windowOf(d, ADVANCE_RULE.weekdays), room = sells.reduce((t, s) => t + (s.left > 0 && inWin(s) ? s.left : 0), 0); if (room > 0 && amt(d) <= room + 1) weak.push({ row: d, id: `${d.day}|${amt(d)}|${d.ms}` }); }
  const fit = rows => { const S = sells.map(s => ({ ...s })), m = new Map(); for (const d of [...rows].sort((a, b) => a.ms - b.ms || b.i - a.i)) { const r = take(S, d, ADVANCE_RULE.weekdays); if (r === null) return null; m.set(d, r); } return m; };
  return { strong, weak, unsure, fit };
}
/** 약한 후보 가운데, 남은 한도에 함께 들어가면서 갚은 돈의 합이 target 에 가장 가까운 묶음(12개까지는 전부 따져 보고, 넘으면 큰 것부터 맞는 만큼). */
function bestSubset(weak, target, fit) {
  let best = { repaid: new Map(), resid: target };
  const consider = rows => { const m = fit(rows); if (!m) return false; let sum = 0; for (const v of m.values()) sum += v; if (Math.abs(target - sum) < Math.abs(best.resid) - 1e-9) { best = { repaid: m, resid: target - sum }; return true; } return false; };
  if (weak.length <= 12) { for (let mask = 1; mask < (1 << weak.length); mask++) { const rows = []; for (let k = 0; k < weak.length; k++) if (mask & (1 << k)) rows.push(weak[k].row); consider(rows); } }
  else { const rows = []; for (const w of [...weak].sort((a, b) => (b.row.net ?? b.row.amount) - (a.row.net ?? a.row.amount))) { if (consider([...rows, w.row])) rows.push(w.row); } }
  return best;
}

/**
 * @param transactions 토스 거래내역 배열(여러 페이지를 이은 것 · 순서 무관)
 * @param now          () => ms — asOf 에 쓴다
 * @param actualCashKrw 이 읽기와 같은 때의 실제 원화 현금(모르면 null) — 약한 미리 받기 후보를 현금 대조로 가려내는 데만 쓴다
 * @param memo          {confirmed:Set} — 확인된 약한 후보를 읽기 사이에 기억한다(부르는 쪽이 들고 있는다 · 없으면 기억하지 않음)
 * @returns 합계만. 원화 숫자는 원 단위 정수(Math.round). 달러 거래는 그 거래 환율로 바꾼 값.
 */
export function ledgerFromTransactions(transactions, { now = () => Date.now(), actualCashKrw = null, memo = null } = {}) {
  if (!Array.isArray(transactions)) throw new LedgerError('목록 아님');
  const rows = transactions.map(parseRow);
  const counts = Object.fromEntries(TX_TYPES.map(t => [t, 0])); let cancellations = 0, pending = 0;
  const unknown = new Map(); // reason|type|currency → {reason, type, currency, count, symbols:Set}
  const flag = (reason, r) => { const k = `${reason}|${r.type}|${r.currency}`; const u = unknown.get(k) || { reason, type: r.type, currency: r.currency, count: 0, symbols: new Set() }; u.count++; if (r.key) u.symbols.add(r.key); unknown.set(k, u); };
  const live = [], pend = [];
  for (const r of rows) { if (r.cancel) { cancellations++; continue; } if (!r.settled) { pending++; pend.push(r); continue; } counts[r.type]++; live.push(r); }
  // 결제일 → 유형 순위(매수 먼저) → 처리 시각 → 목록은 최신순이라 뒤에 있는 것이 먼저 일어난 것(맨 위 '순서')
  live.sort((a, b) => byDay(a, b) || RANK[a.type] - RANK[b.type] || a.ms - b.ms || b.i - a.i);
  const krw = (r, v) => (r.currency === 'KRW' ? v : r.rate ? v * r.rate : null);
  const cashOf = r => { const v = r.net ?? r.amount; if (v === null) throw new LedgerError(`${r.type} 금액 없음`); return v; };
  const pos = new Map(), P = r => { const k = `${r.currency}:${r.key}`; if (!pos.has(k)) pos.set(k, { qty: 0, cost: 0, costKrw: 0, costUnknown: false }); return pos.get(k); };
  const close = p => { if (p.qty < EPS) { p.qty = 0; p.cost = 0; p.costKrw = 0; p.costUnknown = false; } };
  // 현금 흐름(통화별 · 결제된 행의 정산 금액 합) — 미리 받기 판정과 현금 대조에 함께 쓴다
  const cash = { KRW: 0, USD: 0 }; let cashComplete = true;
  for (const r of live) { const v = cashMove(r); if (v === null) cashComplete = false; else cash[r.currency] += v; }
  // 판 돈 미리 받기: 강한 후보는 센다. 약한 후보는 현금 대조로 확인된 묶음만(맨 위 설명).
  const cand = findAdvances(live, pend), advance = new Map(cand.strong), unconfirmed = new Set(cand.unsure);
  if (cand.weak.length) {
    const quiet = pending === 0 && cashComplete && Number.isFinite(actualCashKrw), strongRepaid = [...cand.strong.values()].reduce((a, b) => a + b, 0);
    let chosen = null, decided = false;
    if (quiet) {
      const amt = r => r.net ?? r.amount ?? 0, rough = live.reduce((a, r) => a + (r.currency !== 'KRW' || r.assetClass ? 0 : r.type === 'DEPOSIT' ? (cand.strong.has(r) ? 0 : amt(r)) : r.type === 'WITHDRAWAL' ? -amt(r) : 0), 0);
      const tol = Math.max(CASH_GAP_FLOOR_KRW, Math.abs(rough) * CASH_GAP_RATIO), target = cash.KRW - strongRepaid - actualCashKrw;
      if (Math.abs(target) <= tol) chosen = new Map(); // 강한 후보만으로 현금이 맞는다 → 약한 후보는 진짜 입금
      else { const b = bestSubset(cand.weak, target, cand.fit); if (b.repaid.size && Math.abs(b.resid) <= tol) chosen = b.repaid; }
      if (chosen) { decided = true; if (memo) { memo.confirmed = new Set(cand.weak.filter(w => chosen.has(w.row)).map(w => w.id)); memo.seen = new Set(cand.weak.map(w => w.id)); } }
    }
    if (!chosen) chosen = cand.fit(cand.weak.filter(w => memo?.confirmed?.has(w.id)).map(w => w.row)) || new Map(); // 확인 못 하는 읽기(미결제 · 현금 모름 · 설명 안 됨)는 전에 확인된 것만
    for (const [row, repaid] of chosen) advance.set(row, repaid);
    // 확인 못 함 = 세지 않았고, 이번에도 전에도 현금 대조로 판정된 적이 없는 약한 후보(판정에서 '진짜 입금'으로 갈린 것은 여기 넣지 않는다)
    for (const w of cand.weak) if (!advance.has(w.row) && !decided && !memo?.seen?.has(w.id)) unconfirmed.add(w.row);
  }
  let deposits = 0, withdrawals = 0, transfersIn = 0, transfersOut = 0, securityCash = 0, dividends = 0, interest = 0, fees = 0, tradeCosts = 0, realized = 0, realizedSells = 0, realizedUnknownSells = 0;
  let advances = 0, advanceCount = 0, advanceRepaid = 0, advanceLastDate = null, advanceUnconfirmed = 0;
  const realizedByMonth = {}, realizedByYear = {}, principalByMonth = {};
  const addP = (r, v) => { const m = kstDate(r.ms).slice(0, 7); principalByMonth[m] = (principalByMonth[m] || 0) + v; };
  for (const r of live) {
    const fee = r.commission + r.tax;
    switch (r.type) {
      case 'DEPOSIT': case 'WITHDRAWAL': {
        const raw = cashOf(r), v = krw(r, raw), sign = r.type === 'DEPOSIT' ? 1 : -1;
        if (v === null) { flag(r.assetClass ? 'usd_no_rate_income' : 'usd_no_rate', r); break; } // 종목에서 나온 돈은 원금이 아니라서 환율을 몰라도 원금은 다 센 것이다
        if (r.assetClass) { if (sign > 0 && r.assetClass === 'STOCK' && r.key) dividends += v; else securityCash += sign * v; break; } // 종목에서 나온 돈(분배금 · 채권 만기 원리금 · 채권 이자 세금)
        if (advance.has(r)) { advances += v; advanceCount++; advanceRepaid += advance.get(r); advanceLastDate = r.day; break; } // 판 돈 미리 받기 = 넣은 돈이 아니다
        if (unconfirmed.has(r)) advanceUnconfirmed += v; // 미리 받기처럼 보이지만 확인 못 함 → 넣은 돈으로 둔다
        if (sign > 0) deposits += v; else withdrawals += v; addP(r, sign * v); break;
      }
      case 'EXCHANGE_IN': case 'EXCHANGE_OUT': break;
      case 'DIVIDEND': case 'INTEREST': case 'FEE': {
        const raw = cashOf(r), v = krw(r, raw);
        if (v === null) { flag('usd_no_rate', r); break; }
        if (r.type === 'DIVIDEND') dividends += v; else if (r.type === 'INTEREST') interest += v; else fees += v; break;
      }
      case 'BUY': case 'SECURITIES_TRANSFER_IN': {
        if (!(r.quantity > 0)) throw new LedgerError(`${r.type} 수량`);
        if (r.type === 'BUY' && r.amount === null) throw new LedgerError('BUY 금액 없음');
        if (r.type === 'BUY') { const c = krw(r, fee); if (c === null) { if (fee > 0) flag('usd_no_rate_fee', r); } else tradeCosts += c; }
        if (!r.key) { flag('no_symbol', r); break; }
        const p = P(r); p.qty += r.quantity;
        if (r.amount !== null) {
          const v = krw(r, r.amount); p.cost += r.amount;
          if (v === null) { p.costUnknown = true; flag('usd_no_rate', r); } // 산 날 환율을 모르면 원화 원가도 모른다
          else { p.costKrw += v; if (r.type === 'SECURITIES_TRANSFER_IN') { transfersIn += v; addP(r, v); } }
        }
        else { p.costUnknown = true; flag('transfer_no_value', r); }
        break;
      }
      case 'SELL': case 'SECURITIES_TRANSFER_OUT': {
        if (!(r.quantity > 0)) throw new LedgerError(`${r.type} 수량`);
        if (r.type === 'SELL' && r.amount === null) throw new LedgerError('SELL 금액 없음');
        if (r.type === 'SECURITIES_TRANSFER_OUT') { if (r.amount === null) flag('transfer_no_value', r); else { const v = krw(r, r.amount); if (v === null) flag('usd_no_rate', r); else { transfersOut += v; addP(r, -v); } } }
        if (!r.key) { if (r.type === 'SELL') { realizedUnknownSells++; flag('no_symbol', r); } break; }
        const p = P(r), matched = Math.min(r.quantity, p.qty), avg = p.qty > 0 ? p.cost / p.qty : null, avgKrw = p.qty > 0 ? p.costKrw / p.qty : null, wasUnknown = p.costUnknown;
        if (r.quantity > p.qty + EPS) flag('exceeds_holding', r); // 기록 밖에서 들어온 주식(조회 기간 · 입고 누락)
        if (r.type === 'SELL') {
          const c = krw(r, fee); if (c === null) { if (fee > 0) flag('usd_no_rate_fee', r); } else tradeCosts += c;
          const proceeds = krw(r, r.amount);
          if (wasUnknown || avg === null || matched + EPS < r.quantity || proceeds === null) { realizedUnknownSells++; if (proceeds === null) flag('usd_no_rate', r); else if (wasUnknown) flag('cost_unknown', r); }
          else {
            const v = proceeds - avgKrw * matched - (c ?? 0), m = kstDate(r.ms);
            realized += v; realizedSells++; realizedByMonth[m.slice(0, 7)] = (realizedByMonth[m.slice(0, 7)] || 0) + v; realizedByYear[m.slice(0, 4)] = (realizedByYear[m.slice(0, 4)] || 0) + v;
          }
        }
        if (avg !== null) { p.cost -= avg * matched; p.costKrw -= avgKrw * matched; } p.qty -= matched; close(p);
        break;
      }
    }
  }
  const round = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, Math.round(v)]));
  const unknowns = [...unknown.values()].map(u => ({ ...u, symbols: [...u.symbols].slice(0, 20) }));
  const PRINCIPAL_REASONS = new Set(['transfer_no_value']), principalUnknown = unknowns.some(u => PRINCIPAL_REASONS.has(u.reason) || (u.reason === 'usd_no_rate' && ['DEPOSIT', 'WITHDRAWAL', 'SECURITIES_TRANSFER_IN', 'SECURITIES_TRANSFER_OUT'].includes(u.type)));
  const dates = live.map(r => kstDate(r.ms)).sort();
  return {
    version: TOSS_LEDGER_VERSION, method: 'transactions', asOf: new Date(now()).toISOString(), firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null,
    principalKrw: Math.round(deposits - withdrawals + transfersIn - transfersOut), depositsKrw: Math.round(deposits), withdrawalsKrw: Math.round(withdrawals), transfersInKrw: Math.round(transfersIn), transfersOutKrw: Math.round(transfersOut), principalByMonth: round(principalByMonth),
    advancesKrw: Math.round(advances), advanceCount, advanceLastDate, advanceUnconfirmedKrw: Math.round(advanceUnconfirmed), advanceUnconfirmedCount: unconfirmed.size,
    realizedKrw: Math.round(realized), realizedByMonth: round(realizedByMonth), realizedByYear: round(realizedByYear), realizedSells, realizedUnknownSells,
    dividendsKrw: Math.round(dividends), interestKrw: Math.round(interest), feesKrw: Math.round(fees), tradeCostsKrw: Math.round(tradeCosts), securityCashKrw: Math.round(securityCash),
    cashKrw: Math.round(cash.KRW - advanceRepaid), cashUsd: Math.round(cash.USD * 100) / 100, cashComplete,
    counts, cancellations, pending, principalComplete: !principalUnknown, realizedComplete: realizedUnknownSells === 0, unknowns,
  };
}
