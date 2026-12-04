// 핵심 기능의 규칙 엔진(브라우저·Node 공용).
// 사용자가 정한 규칙과 계획 비중으로 ① 오늘 점검(지금 계좌가 규칙에서 얼마나 벗어났고 무엇을 할지) ② 매매 전 확인을 계산한다.
// 비중은 모두 '총자산(주식 + 현금)' 대비 %. 현금을 모르면 주식 합계 대비로 계산하고 현금 규칙은 확인 불가로 둔다.
export const RULES_VERSION = 'C3-2026-11-06';

export const RULE_DEFS = [
  // help 는 화면의 ⓘ 글이다(2026-11-26 쉬운 말 정리: 결정 번호·영어 키는 ⓘ 에도 넣지 않는다).
  // 2026-11-29 초보 문구: 이름의 한도 말은 '최대·최소'만(한도·기준·상한을 섞지 않음), help 는 1~2문장 + 숫자 예 1개. 과거 검증 이야기는 규칙 › 근거 자료·DECISIONS 에 둔다.
  { id: 'maxSingle', label: '한 종목 최대', unit: '%', min: 5, max: 100, step: 1, default: 25, help: '한 종목이 계좌 전체(현금 포함)에서 차지할 수 있는 최대 몫입니다. 여러 회사를 담은 팀 계획의 지수 상품(S&P500·KODEX 200)은 빼고 셉니다.\n예: 1억 원 계좌에서 25%면 한 종목에 2,500만 원까지.' },
  { id: 'minCash', label: '현금 최소', unit: '%', min: 0, max: 90, step: 1, default: 10, help: '계좌 전체 중 늘 현금으로 남겨 둘 몫입니다. 급락 때 팔지 않고 버틸 여유입니다.\n예: 1억 원에 10%면 1,000만 원은 현금.' },
  { id: 'dailyLoss', label: '나쁜 날 예상 손실 최대', unit: '%', min: 0.5, max: 20, step: 0.5, default: 2.5, help: '운 나쁜 날(한 달에 하루쯤) 잃을 수 있는 돈을 추정해, 이 비율을 넘으면 다음 주문 때 주식을 줄입니다. 손실이 나면 바로 멈추는 손절은 아닙니다.\n예: 1억 원이면 예상 손실이 250만 원을 넘지 않게 맞춤.' },
  { id: 'volTarget', label: '종목 변동성 목표', unit: '%', min: 5, max: 100, step: 1, default: 15, help: '종목별 변동성 규칙을 켰을 때만 씁니다. 종목의 예상 흔들림(변동성)이 이 값보다 크면 그만큼 목표 비율을 줄입니다.\n예: 목표 15%, 예상 30%면 목표 비율의 절반.' },
  { id: 'perAssetVol', label: '종목별 변동성 규칙', type: 'bool', default: false, help: '켜면 종목마다 예상 흔들림(변동성)이 목표보다 큰 만큼 비율을 줄입니다. 여러 종목을 함께 들면 현금이 지나치게 많아져 기본은 꺼 둡니다.' },
  { id: 'trendUS', label: '미국 지수 상품 200일선', type: 'bool', default: true, help: '200일선은 최근 200거래일(약 10개월)의 평균 가격입니다. 미국 지수 상품 값이 그 아래로 내려가면 목표를 0으로 두고, 개별 종목과 팀 계획에 든 종목에는 쓰지 않습니다.\n예: 평균 500달러인데 장 마감 값이 480달러면 목표 0%.' },
  { id: 'letWinnersRun', label: '오른 종목은 최대까지 두기', type: 'bool', default: true, help: '많이 오른 종목을 목표 비율로 되돌려 팔지 않고, 한 종목 최대까지는 그대로 둡니다.\n예: 목표 20%·최대 25%인데 23%가 되면 팔지 않고, 27%가 되면 2%만큼만 팖.' },
  { id: 'noLeverage', label: '2·3배·반대 상품 금지', type: 'bool', default: true, help: '지수보다 2~3배로 움직이거나(레버리지) 반대로 움직이는(인버스) 상품은 사지 않습니다.\n예: 3배 상품은 지수가 하루 −5%면 약 −15%.' },
  { id: 'maxTrades30', label: '30일 매매 최대 횟수', unit: '회', min: 1, max: 200, step: 1, default: 8, help: '너무 자주 사고팔지 않게 30일 동안 할 수 있는 매매 횟수를 정해 둡니다. 넘으면 주문 점검에서 막습니다.\n예: 한 번에 여러 종목을 맞춘 주문은 1회로 셉니다.' }
];
export const DEFAULT_RULES = Object.fromEntries(RULE_DEFS.map(d => [d.id, d.default]));
// 계획 금액의 10% 넘게 차이 날 때만, 주 1회(그 주 마지막 거래일 종가) 맞춘다. 급할 때(evaluate.urgent)는 바로.
export const BAND = 0.10;
export const CADENCE = 'weekly';
// 계획 비중 값: 숫자(%) 또는 {pct, name, currency}
// 화면 금액 '133만 원'(2026-11-29 · 홈과 같은 만 원 표기). 1만 원 밑은 원 단위.
const manWon = v => (Math.abs(v) >= 1e4 ? `${Math.round(v / 1e4).toLocaleString('ko-KR')}만 원` : `${Math.round(v).toLocaleString('ko-KR')}원`);
export const planPctOf = v => typeof v === 'number' ? v : Number(v?.pct); // 계획 금액의 5% 넘게 차이 날 때만 맞춘다(검증과 같은 기준)

export function normalizeRules(input = {}) {
  const rules = { ...DEFAULT_RULES }, errors = [];
  for (const d of RULE_DEFS) {
    if (input[d.id] === undefined || input[d.id] === null || input[d.id] === '') continue;
    if (d.type === 'bool') { rules[d.id] = input[d.id] === true || input[d.id] === 'true' || input[d.id] === 1 || input[d.id] === '1'; continue; } // 12-04 API 검토: 저장·폼에서 온 'false'·'0' 이 true 로 읽히지 않게
    const v = Number(input[d.id]);
    if (!Number.isFinite(v) || v < d.min || v > d.max) errors.push(`${d.label}: ${d.min}~${d.max}${d.unit} 사이로 넣어 주세요.`);
    else rules[d.id] = v;
  }
  if (rules.maxSingle > 100 - rules.minCash + 1e-9) errors.push('한 종목 최대가 (100 − 현금 최소)보다 큽니다.');
  return { rules, errors };
}

const LEV_NAME = /레버리지|인버스|2X|3X|울트라|선물인버스|곱버스|\bBull\b|\bBear\b|ProShares Ultra|Direxion/i;
const LEV_TICKERS = new Set(['TQQQ', 'SQQQ', 'SOXL', 'SOXS', 'UPRO', 'SPXU', 'SPXL', 'SPXS', 'TNA', 'TZA', 'LABU', 'LABD', 'NVDL', 'NVDS', 'TSLL', 'TSLQ', 'UVXY', 'SVXY', 'QLD', 'SSO', 'SDS', 'QID', 'FNGU', 'FNGD', 'TECL', 'TECS', 'YINN', 'YANG', 'BITX', 'CONL', 'MSTU']);
const LEV_KR = new Set(['122630', '252670', '233740', '251340', '114800', '123320', '233160', '304940', '306530', '462330', '465350']);
export function isLeveraged({ symbol = '', name = '' } = {}) { const code = String(symbol).split('.')[0].toUpperCase(); return LEV_TICKERS.has(code) || LEV_KR.has(code) || LEV_NAME.test(name); }

/** 한 종목 상한(%): 계획이 핵심 지수 ETF 로 표시한 종목(capExempt)은 상한 없음(100). 상한의 목적은 개별 종목 집중이고, 지수 ETF 는 그 안에서 이미 분산돼 있다(결정 47). */
/** 200일선 규칙을 쓰지 않는 계획 종목(2026-11-29 · 결정 47): 팀 계획의 핵심(core)·위성(satellite) 역할이거나 핵심 지수(capExempt). lib/virtual-account.js decide 와 core-ui 홈 점검이 같이 쓴다. */
export const trendExemptOf = planned => !!planned && typeof planned === 'object' && (!!planned.capExempt || ['core', 'satellite'].includes(planned.role));
// 2026-11-30(재확인): 주문 점검(preTradeCheck)의 label 은 팀 장부의 막힌 이유 키라 바꾸지 않는다. 화면에는 홈·규칙 표와 같은 이름으로 보인다.
export const CHECK_NAMES = { cash: '현금 충분', maxSingle: '한 종목 최대', volTarget: '종목별 목표 비율', minCash: '현금 최소', dailyLoss: '나쁜 날 예상 손실', noLeverage: '2·3배·반대 상품 금지', maxTrades30: '30일 매매' };
const OLD_CHECK_LABELS = [['한 종목 최대 비중', '한 종목 최대'], ['현금 최소 비중', '현금 최소'], ['하루 손실 한도', '나쁜 날 예상 손실'], ['목표 비중·200일선', '종목별 목표 비율'], ['레버리지·인버스 금지', '2·3배·반대 상품 금지'], ['30일 매매 횟수', '30일 매매']];
/** 점검 한 줄의 화면 이름. */
export const checkName = c => (c?.id === 'volTarget' && /변동성/.test(c?.label || '') ? c.label : CHECK_NAMES[c?.id] || c?.label || '');
/** 엔진이 남긴 '이름: 내용' 문장(막힌 이유)의 이름을 화면 이름으로 읽는다. 저장된 글은 바꾸지 않는다. */
export const plainCheckText = v => OLD_CHECK_LABELS.reduce((t, [a, b]) => t.split(a).join(b), String(v ?? ''));
export const capPctOf = (rules, planned) => (planned && typeof planned === 'object' && planned.capExempt ? 100 : rules.maxSingle);
// 규칙 배수: 변동성 목표 ÷ 예측 변동성(최대 1), 미국 종목이 200일선 아래면 0, 레버리지면 0. 시세가 부족하면 null.
export function multOf(risk, rules, leveraged = false) {
  if (leveraged && rules.noLeverage) return 0;
  if (!risk?.ok || !(risk.vol > 0)) return null;
  if (risk.trendApplies && rules.trendUS && risk.above200 === false) return 0;
  return rules.perAssetVol ? Math.min(1, rules.volTarget / 100 / risk.vol) : 1;
}

/** 지금 비중으로 계획 비중을 채운다(종목 최대 비중으로 자르고, 현금 최소 비중을 남기도록 줄임). positions: [{symbol, valueKrw}] */
export function initialPlan(positions, cashKrw, rules = DEFAULT_RULES) {
  const stock = positions.reduce((a, p) => a + (p.valueKrw || 0), 0), total = stock + (Number.isFinite(cashKrw) ? cashKrw : 0);
  if (!total) return {};
  const plan = {}; for (const p of positions) if (p.valueKrw > 0) plan[p.symbol] = Math.min(rules.maxSingle, p.valueKrw / total * 100);
  const room = 100 - rules.minCash, sum = Object.values(plan).reduce((a, b) => a + b, 0);
  if (sum > room) for (const k of Object.keys(plan)) plan[k] *= room / sum;
  for (const k of Object.keys(plan)) plan[k] = Math.round(plan[k] * 10) / 10;
  return plan;
}

/**
 * 오늘 점검.
 * @param s.positions [{symbol, name, currency, valueKrw}]
 * @param s.cashKrw 현금(원) 또는 null(모름)
 * @param s.rules, s.plan {symbol: 계획 %}
 * @param s.risk {symbol: {ok, mult, vol, above200, trendApplies}}
 * @param s.portVar (holdings:[{symbol, valueKrw}]) → {var95, ...}
 * @param s.trades30 최근 30일 체결 횟수(모르면 null)
 */
export function evaluate(s) {
  const rules = s.rules || DEFAULT_RULES, cashKnown = Number.isFinite(s.cashKrw);
  const stock = s.positions.reduce((a, p) => a + (p.valueKrw || 0), 0), total = stock + (cashKnown ? s.cashKrw : 0), pct = v => (total > 0 ? v / total * 100 : 0); // 12-04 API 검토: 총자산 0(처음 쓰는 사람)일 때 NaN% 가 나오지 않게
  // 지금 보유한 종목 + 계획에는 있지만 지금은 없는 종목(규칙으로 팔았다가 다시 살 수 있어야 함)
  const held = s.positions.filter(p => p.valueKrw > 0), heldSet = new Set(held.map(p => p.symbol));
  const planned0 = Object.entries(s.plan || {}).filter(([sym, v]) => !heldSet.has(sym) && planPctOf(v) > 0)
    .map(([sym, v]) => ({ ...(s.positions.find(p => p.symbol === sym) || {}), symbol: sym, name: v?.name || s.positions.find(p => p.symbol === sym)?.name || sym, currency: v?.currency || s.positions.find(p => p.symbol === sym)?.currency || 'KRW', valueKrw: 0 }));
  const rows = [...held, ...planned0].map(p => {
    const risk = s.risk?.[p.symbol], lev = isLeveraged(p), planned = planPctOf(s.plan?.[p.symbol]);
    const cap = capPctOf(rules, s.plan?.[p.symbol]), basePlan = Math.min(cap, Number.isFinite(planned) ? planned : pct(p.valueKrw));
    // 오른 종목은 상한까지 계획이 따라 올라간다(되돌려 팔지 않음)
    // 계획 0%(정리)는 오른 종목 유지의 예외 — 아니면 팔라는 안내가 영영 나오지 않는다(12-04 API 검토)
    const planPct = rules.letWinnersRun && planned !== 0 ? Math.min(cap, Math.max(basePlan, pct(p.valueKrw))) : basePlan;
    const m = multOf(risk, rules, lev), mult = m === null ? 1 : m;
    const why = [];
    if (!Number.isFinite(planned)) why.push('목표 비중 없음 → 지금 비중(최대 비중 이내)을 목표로 봄');
    if (lev && rules.noLeverage) why.push('레버리지·인버스 상품');
    else if (risk?.ok && risk.trendApplies && rules.trendUS && risk.above200 === false) why.push('200일선 아래(미국 규칙)');
    else if (rules.perAssetVol && risk?.ok && risk.vol * 100 > rules.volTarget) why.push(`예상 변동성 연 ${Math.round(risk.vol * 100)}% · 목표 ${rules.volTarget}%`);
    if (!risk?.ok && !lev) why.push('시세가 부족해 변동성 규칙은 안 씀');
    return { symbol: p.symbol, name: p.name, currency: p.currency, currentKrw: p.valueKrw, currentPct: pct(p.valueKrw), planPct, mult, capExempt: cap > rules.maxSingle, vol: risk?.vol ?? null, targetPct: planPct * mult, leveraged: lev, why };
  });
  // 현금 최소 비중을 지키도록 목표 합을 제한
  let scale = 1; const room = 100 - (cashKnown ? rules.minCash : 0), sumT = rows.reduce((a, r) => a + r.targetPct, 0);
  if (sumT > room) scale = room / sumT;
  // 하루 손실 한도: 목표 보유로 계산한 95% 손실이 한도를 넘으면 같은 비율로 줄인다(손실은 금액에 거의 비례)
  const at = k => rows.map(r => ({ symbol: r.symbol, valueKrw: total * r.targetPct * k / 100 }));
  let varTarget = s.portVar ? s.portVar(at(scale)) : null, varCut = false;
  for (let it = 0; it < 4 && varTarget?.ok && varTarget.var95 > total * rules.dailyLoss / 100 * 1.001; it++) { scale *= (total * rules.dailyLoss / 100) / varTarget.var95; varTarget = s.portVar(at(scale)); varCut = true; }
  for (const r of rows) {
    r.targetPct *= scale; r.targetKrw = total * r.targetPct / 100; r.diffKrw = r.targetKrw - r.currentKrw;
    const band = Math.max((s.band ?? BAND) * total * r.planPct / 100, 10000);
    // 한 종목 최대를 넘었으면(상한 예외 아님) 밴드 안이라도 줄이기로 둔다 — 점검은 ✕인데 할 일이 비는 일이 없게(12-04 API 검토)
    r.action = r.diffKrw <= -band || (!r.capExempt && r.currentPct > rules.maxSingle + 0.05 && r.diffKrw < 0) ? 'reduce' : r.diffKrw >= band ? 'add' : 'keep';
    if (scale < 0.999 && varCut) r.why.push('계좌 하루 손실 한도로 함께 줄임');
  }
  const varNow = s.portVar ? s.portVar(rows.map(r => ({ symbol: r.symbol, valueKrw: r.currentKrw }))) : null;
  const cashPct = cashKnown ? (total > 0 ? s.cashKrw / total * 100 : 100) : null;
  const over = rows.filter(r => !r.capExempt && r.currentPct > rules.maxSingle + 0.05), levHeld = rows.filter(r => r.leveraged);
  const heavy = rows.filter(r => r.action === 'reduce' && (r.mult < 0.999 || r.currentPct > r.planPct * (1 + BAND)));
  const checks = [
    { id: 'maxSingle', label: '한 종목 최대', ok: !over.length, detail: over.length ? over.map(r => `${r.name} ${r.currentPct.toFixed(1)}%`).join(', ') + ` · 최대 ${rules.maxSingle}%` : `가장 큰 종목 ${rows.length ? Math.max(...rows.map(r => r.currentPct)).toFixed(1) : 0}%` },
    { id: 'minCash', label: '현금 최소', ok: cashKnown ? cashPct >= rules.minCash - 0.05 : null, detail: cashKnown ? `현금 ${cashPct.toFixed(1)}% · 최소 ${rules.minCash}%` : '현금 입력 전이라 확인 못 함' },
    { id: 'dailyLoss', label: '나쁜 날 예상 손실', ok: varNow?.ok ? varNow.var95 <= total * rules.dailyLoss / 100 * 1.001 : null, detail: varNow?.ok ? `지금 ${manWon(varNow.var95)}(${(varNow.var95 / total * 100).toFixed(1)}%) · 최대 ${rules.dailyLoss}%` : '시세가 부족해 계산하지 못함' },
    { id: 'volTarget', label: rules.perAssetVol ? '종목 변동성 규칙' : '종목별 목표 비율', ok: !heavy.length, detail: heavy.length ? heavy.map(r => `${r.name} 지금 ${r.currentPct.toFixed(1)}% · 목표 ${r.targetPct.toFixed(1)}%`).join(', ') : '모든 종목이 목표 비율 안' },
    { id: 'noLeverage', label: '2·3배·반대 상품 금지', ok: rules.noLeverage ? !levHeld.length : true, detail: levHeld.length ? levHeld.map(r => r.name).join(', ') : '해당 상품 없음' },
    { id: 'maxTrades30', label: '30일 매매', ok: Number.isFinite(s.trades30) ? s.trades30 <= rules.maxTrades30 : null, detail: Number.isFinite(s.trades30) ? `지금 ${s.trades30}회 · 최대 ${rules.maxTrades30}회` : '체결 내역을 불러오지 못함' }
  ];
  // 할 일: 줄이기 먼저(큰 금액 순), 그다음 늘리기(현금이 있을 때만)
  // 2026-11-27(LEGAL 4.3 · L3): 글은 지시형('줄이기'·'정리') 대신 내 규칙 계산 결과를 사실로 적는다. kind·amountKrw 는 그대로.
  const actions = [];
  for (const r of rows.filter(r => r.action === 'reduce').sort((a, b) => a.diffKrw - b.diffKrw)) actions.push({ kind: 'reduce', symbol: r.symbol, name: r.name, amountKrw: -r.diffKrw, text: `${r.name} · 내 규칙 목표보다 약 ${manWon(-r.diffKrw)} 많음(목표 계좌의 ${r.targetPct.toFixed(1)}%)`, why: r.why });
  let buyRoom = cashKnown ? Math.max(0, s.cashKrw - total * rules.minCash / 100) + actions.reduce((a, x) => a + x.amountKrw, 0) : null;
  for (const r of rows.filter(r => r.action === 'add').sort((a, b) => b.diffKrw - a.diffKrw)) {
    const amt = buyRoom === null ? r.diffKrw : Math.min(r.diffKrw, buyRoom); if (buyRoom !== null) buyRoom -= amt;
    if (amt >= 10000) actions.push({ kind: 'add', symbol: r.symbol, name: r.name, amountKrw: amt, text: `${r.name} · 내 규칙 목표까지 약 ${manWon(amt)} 모자람${buyRoom === null ? '(현금 확인 필요)' : ''}`, why: r.why });
  }
  if (levHeld.length && rules.noLeverage) for (const r of levHeld) if (!actions.some(a => a.symbol === r.symbol)) actions.unshift({ kind: 'reduce', symbol: r.symbol, name: r.name, amountKrw: r.currentKrw, text: `${r.name} · 2·3배·반대 상품 금지 규칙에 걸림`, why: r.why });
  const okCount = checks.filter(c => c.ok === true).length, known = checks.filter(c => c.ok !== null).length;
  // 바로 할 일: 하루 손실이 한도의 1.25배를 넘거나, 레버리지 보유, 한 종목이 상한의 1.2배를 넘을 때. 그 밖에는 주 1회(그 주 마지막 거래일 종가) 맞춘다.
  const urgent = (varNow?.ok && varNow.var95 > total * rules.dailyLoss / 100 * 1.25) || (levHeld.length > 0 && rules.noLeverage) || rows.some(r => !r.capExempt && r.currentPct > rules.maxSingle * 1.2);
  return { version: RULES_VERSION, urgent, total, stock, cashKnown, cashPct, rows, checks, actions, okCount, known, varNow, varTarget, scale };
}

/**
 * 매매 전 확인. order: {symbol, name, currency, side:'BUY'|'SELL', amountKrw}. riskOfOrder: 그 종목의 assetRisk 결과.
 * 매도는 위험을 줄이므로 매매 횟수만 본다. 매수는 모든 규칙을 본다.
 */
export function preTradeCheck(s, order, riskOfOrder) {
  const rules = s.rules || DEFAULT_RULES, cashKnown = Number.isFinite(s.cashKrw), amt = Number(order.amountKrw);
  if (!(amt > 0)) return { ok: false, error: '금액을 0보다 크게 입력해 주세요.' };
  const held = s.positions.find(p => p.symbol === order.symbol), heldKrw = held?.valueKrw || 0;
  // 전량 매도는 주문가(호가 올림)·환율 차이로 금액이 보유 평가보다 조금 클 수 있다 — 2%까지 허용(수량 초과는 order-guard 가 막는다 · 결정 25).
  if (order.side === 'SELL' && amt > heldKrw * 1.02 + 1) return { ok: false, error: `보유 금액(${Math.round(heldKrw).toLocaleString('ko-KR')}원)보다 많이 팔 수 없습니다.` };
  const sign = order.side === 'BUY' ? 1 : -1;
  const after = s.positions.map(p => p.symbol === order.symbol ? { ...p, valueKrw: p.valueKrw + sign * amt } : p);
  if (!held) after.push({ symbol: order.symbol, name: order.name, currency: order.currency, valueKrw: amt });
  const cashAfter = cashKnown ? s.cashKrw - sign * amt : null;
  const total = after.reduce((a, p) => a + Math.max(0, p.valueKrw), 0) + (cashKnown ? cashAfter : 0);
  const posAfter = held ? heldKrw + sign * amt : amt, weightAfter = posAfter / total * 100;
  const lev = isLeveraged(order), planned = s.plan?.[order.symbol];
  const cap = capPctOf(rules, planned), planPct = Math.min(cap, Number.isFinite(planPctOf(planned)) ? planPctOf(planned) : rules.maxSingle);
  const mult = multOf(riskOfOrder, rules, lev);
  const ruleWeight = mult === null ? null : planPct * mult;
  const varAfter = s.portVar ? s.portVar(after.filter(p => p.valueKrw > 0).map(p => ({ symbol: p.symbol, valueKrw: p.valueKrw }))) : null;
  const trades = Number.isFinite(s.trades30) ? s.trades30 + 1 : null;
  const checks = [];
  if (order.side === 'BUY') {
    checks.push({ id: 'cash', label: '현금 충분', ok: cashKnown ? cashAfter >= 0 : null, detail: cashKnown ? `주문 뒤 현금 ${Math.round(cashAfter).toLocaleString('ko-KR')}원` : '현금 입력 전이라 확인 못 함' });
    checks.push({ id: 'maxSingle', label: '한 종목 최대 비중', ok: weightAfter <= cap + 0.05, detail: `주문 뒤 ${weightAfter.toFixed(1)}% (${cap > rules.maxSingle ? '지수 ETF · 최대 예외' : `최대 ${rules.maxSingle}%`})` });
    checks.push({ id: 'volTarget', label: rules.perAssetVol ? '종목 변동성 규칙' : '목표 비중·200일선', ok: ruleWeight === null ? null : weightAfter <= ruleWeight * (1 + BAND) + 0.05, detail: ruleWeight === null ? '시세가 부족해 계산하지 못함' : `목표 비율 ${ruleWeight.toFixed(1)}%${riskOfOrder?.ok ? ` (예상 변동성 연 ${Math.round(riskOfOrder.vol * 100)}%${riskOfOrder.trendApplies && !riskOfOrder.above200 && rules.trendUS ? ', 200일선 아래' : ''})` : ''}` });
    checks.push({ id: 'minCash', label: '현금 최소 비중', ok: cashKnown ? cashAfter / total * 100 >= rules.minCash - 0.05 : null, detail: cashKnown ? `주문 뒤 현금 ${(cashAfter / total * 100).toFixed(1)}% (최소 ${rules.minCash}%)` : '현금 입력 전이라 확인 못 함' });
    checks.push({ id: 'dailyLoss', label: '하루 손실 한도', ok: varAfter?.ok ? varAfter.var95 <= total * rules.dailyLoss / 100 * 1.001 : null, detail: varAfter?.ok ? `주문 뒤 나쁜 날 예상 손실 ${Math.round(varAfter.var95).toLocaleString('ko-KR')}원 · ${(varAfter.var95 / total * 100).toFixed(2)}% · 최대 ${rules.dailyLoss}%` : '시세가 부족해 계산하지 못함' });
    checks.push({ id: 'noLeverage', label: '레버리지·인버스 금지', ok: !(lev && rules.noLeverage), detail: lev ? '2·3배·반대 상품' : '해당 없음' });
  }
  checks.push({ id: 'maxTrades30', label: '30일 매매 횟수', ok: trades === null ? null : trades <= rules.maxTrades30, detail: trades === null ? '체결 내역을 불러오지 못함' : `이 주문까지 ${trades}회 (최대 ${rules.maxTrades30}회)` });
  const failed = checks.filter(c => c.ok === false), unknown = checks.filter(c => c.ok === null);
  return { ok: !failed.length, failed, unknown, checks, after: { weightPct: weightAfter, cashKrw: cashAfter, total, var95: varAfter?.var95 ?? null }, ruleWeight, planPct, mult };
}

/** 모든 매수 규칙을 지키는 최대 매수 금액(원). 이분 탐색. 매매 횟수 규칙은 금액과 무관하므로 따로 본다. */
/**
 * 새 돈 배분: 들어온 금액을 계획(규칙 적용 뒤) 대비 모자란 종목부터 나눈다. 한 종목 상한·현금 최소·하루 손실 한도를 지키고,
 * 남는 돈은 현금으로 둔다. 무작위 포트폴리오 모의 운용에서 '모자란 종목부터'는 균등 적립과 수익·손실이 비슷하면서 매매가 약 40% 적었고,
 * 떨어진 종목에 자연히 더 들어가 따로 '하락 시 추가 매수' 규칙을 둔 것과 결과가 같았다.
 */
export function allocateCash(s, amountKrw) {
  const amt = Number(amountKrw); if (!(amt > 0)) return { ok: false, error: '넣을 금액을 0보다 크게 입력해 주세요.' };
  const rules = s.rules || DEFAULT_RULES, cashKnown = Number.isFinite(s.cashKrw);
  const next = { ...s, cashKrw: (cashKnown ? s.cashKrw : 0) + amt };
  const e = evaluate(next), total = e.total, keepCash = total * rules.minCash / 100;
  let room = Math.min(amt, Math.max(0, next.cashKrw - keepCash)); // 12-04 API 검토: 새 돈 배분은 새 돈 안에서만 — 기존 현금까지 매수로 바뀌고 남는 현금이 음수로 나왔다
  const gaps = e.rows.map(r => ({ r, gap: Math.max(0, Math.min(r.targetKrw, total * (r.capExempt ? 100 : rules.maxSingle) / 100) - r.currentKrw) })).filter(g => g.gap >= 10000 && !g.r.leveraged);
  const gapSum = gaps.reduce((a, g) => a + g.gap, 0), spend = Math.min(room, gapSum), buys = [];
  for (const g of gaps.sort((a, b) => b.gap - a.gap)) { const x = gapSum ? spend * g.gap / gapSum : 0; if (x >= 10000) buys.push({ symbol: g.r.symbol, name: g.r.name, amountKrw: Math.floor(x / 1000) * 1000, why: g.r.currentPct < g.r.planPct * 0.8 ? '목표보다 많이 모자람(떨어졌거나 덜 산 종목)' : '목표보다 모자람' }); }
  // 하루 손실 한도 확인: 넘으면 같은 비율로 줄인다
  const after = e.rows.map(r => ({ symbol: r.symbol, valueKrw: r.currentKrw + (buys.find(b => b.symbol === r.symbol)?.amountKrw || 0) }));
  let v = s.portVar ? s.portVar(after) : null, k = 1, overNow = false;
  if (v?.ok && v.var95 > total * rules.dailyLoss / 100) { const base = s.portVar(e.rows.map(r => ({ symbol: r.symbol, valueKrw: r.currentKrw }))); overNow = (base?.var95 || 0) >= total * rules.dailyLoss / 100; const extra = v.var95 - (base?.var95 || 0); k = overNow ? 0 : extra > 0 ? Math.max(0, Math.min(1, (total * rules.dailyLoss / 100 - (base?.var95 || 0)) / extra)) : 0; for (const b of buys) b.amountKrw = Math.floor(b.amountKrw * k / 1000) * 1000; }
  const kept = buys.filter(b => b.amountKrw >= 10000), used = kept.reduce((a, b) => a + b.amountKrw, 0);
  const note = overNow ? `나쁜 날 예상 손실이 이미 최대(${rules.dailyLoss}%)를 넘어 새 돈은 현금으로 둡니다. 최대 안으로 돌아오면 모자란 종목부터 넣습니다.` : k < 1 ? '나쁜 날 예상 손실 최대 때문에 일부만 사고 나머지는 현금으로 둡니다.' : used < amt ? '모자란 종목을 다 채우고 남는 돈은 현금으로 둡니다(현금 최소 포함).' : '';
  return { ok: true, amountKrw: amt, buys: kept, keepCashKrw: amt - used, limitedByRisk: k < 1, overLimitNow: overNow, note };
}

export function maxBuyAmount(s, order, riskOfOrder, { cap = 1e12 } = {}) {
  const ok = a => { const r = preTradeCheck(s, { ...order, side: 'BUY', amountKrw: a }, riskOfOrder); return !r.error && r.checks.every(c => c.id === 'maxTrades30' || c.ok !== false); };
  let hi = Number.isFinite(s.cashKrw) ? Math.max(0, s.cashKrw) : Math.min(cap, s.positions.reduce((a, p) => a + p.valueKrw, 0));
  if (hi < 1000 || !ok(1000)) return 0;
  if (ok(hi)) return Math.floor(hi);
  let lo = 1000; for (let k = 0; k < 40 && hi - lo > 1000; k++) { const mid = (lo + hi) / 2; if (ok(mid)) lo = mid; else hi = mid; }
  return Math.floor(lo / 1000) * 1000;
}
