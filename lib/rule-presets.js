// 세 질문으로 규칙 만들기: "한 달에 얼마까지 잃어도 견디나 · 몇 개 섹터로 나눌까 · 얼마나 자주 볼까" → 규칙 C3 의 숫자와 섹터 상한·점검 주기.
// 숫자 사이의 관계는 아래에 적힌 대로이고 예측이 아니다. 사용자가 바꾼 세부 숫자는 그대로 둔다(프리셋은 시작점).
import { normalizeRules, DEFAULT_RULES, RULE_DEFS, planPctOf, plainCheckText } from './core-rules.js';
/** 주문 오류 점검 항목의 화면 이름(키별). 예전 공개 자료의 이름('미확인 …')도 이 표로 바꿔 보인다. lib/paper-integrity.js 의 label 과 같은 말. */
export const SYSTEM_CHECK_LABEL = { duplicates: '의도하지 않은 중복 주문', resentAfterNotFound: '확인 안 된 주문 뒤 같은 날 다시 보냄', noReason: '이유 없는 주문', staleUnknown: '1시간 넘게 확인 안 됨', leftOpen: '장 끝난 뒤 안 된 주문', chain: '기록을 고친 흔적' };

export const PRESET_VERSION = 'Q3-2026-11-09';
export const LOSS_OPTIONS = [
  { id: 5, label: '한 달에 5%까지', desc: '보수적. 급락장에서도 계좌가 크게 흔들리지 않게 비중을 낮게 둡니다.' },
  { id: 10, label: '한 달에 10%까지', desc: '보통. 코스피가 20% 빠질 때 절반쯤 따라가는 수준입니다.' },
  { id: 20, label: '한 달에 20%까지', desc: '공격적. 지수만큼 흔들리는 것을 받아들입니다.' }
];
export const SECTOR_OPTIONS = [
  { id: 3, label: '3개 안팎', cap: 40, desc: '집중. 한 섹터가 40%까지. 한 사건에 많이 걸립니다.' },
  { id: 5, label: '5개 안팎', cap: 30, desc: '보통. 한 섹터 30%까지.' },
  { id: 8, label: '8개 이상', cap: 20, desc: '분산. 한 섹터 20%까지. 지수에 가까워집니다.' }
];
export const CADENCE_OPTIONS = [
  { id: 'weekly', label: '주 1번', trades30: 8, desc: '그 주 마지막 거래일 종가에 맞춥니다. 30일 매매 8번(한 번에 낸 비중 맞추기 주문은 1번으로 셈 · 주문 건수는 따로 표시).' },
  { id: 'monthly', label: '월 1번', trades30: 4, desc: '달의 첫 거래일에 맞춥니다. 30일 매매 4번. 비용·감정 개입이 가장 적습니다.' },
  { id: 'urgent', label: '급할 때만', trades30: 3, desc: '하루 손실 한도 1.25배 초과·한 종목 상한 1.2배 초과·레버리지 보유일 때만 움직입니다. 30일 매매 3번.' }
];
const r1 = v => Math.round(v * 10) / 10;

/**
 * prefs {lossMonthly:5|10|20, sectors:3|5|8, cadence:'weekly'|'monthly'|'urgent'} → { rules, sectorCap, cadence, explain:[...] }
 * - 하루 손실 한도 = 월 허용 손실 ÷ √21 (한 달 ≈ 21거래일, 손실이 날마다 독립이라는 거친 가정)
 * - 종목 변동성 목표(연) = 하루 손실 한도 × √252 ÷ 1.645 (95% 한 쪽 꼬리)
 * - 한 종목 최대 비중 = 섹터 수에 따라 25 / 20 / 15 — 섹터 상한의 절반~2/3 안쪽
 * - 현금 최소 = 허용 손실이 작을수록 크게 20 / 10 / 5
 * - 30일 매매 상한 = 점검 주기에 따라 8 / 4 / 3
 */
export function presetRules(prefs = {}) {
  const loss = LOSS_OPTIONS.find(o => o.id === Number(prefs.lossMonthly)) || LOSS_OPTIONS[1];
  const sec = SECTOR_OPTIONS.find(o => o.id === Number(prefs.sectors)) || SECTOR_OPTIONS[1];
  const cad = CADENCE_OPTIONS.find(o => o.id === prefs.cadence) || CADENCE_OPTIONS[0];
  const dailyLoss = Math.max(0.5, r1(loss.id / Math.sqrt(21)));
  const volTarget = Math.max(5, Math.round(dailyLoss / 100 * Math.sqrt(252) / 1.645 * 100));
  const maxSingle = sec.id <= 3 ? 25 : sec.id <= 5 ? 20 : 15;
  const minCash = loss.id <= 5 ? 20 : loss.id <= 10 ? 10 : 5;
  const { rules } = normalizeRules({ ...DEFAULT_RULES, dailyLoss, volTarget, maxSingle, minCash, maxTrades30: cad.trades30, trendUS: true, letWinnersRun: true, noLeverage: true, perAssetVol: false });
  const explain = [
    `하루 손실 한도 ${dailyLoss}% — 한 달 ${loss.id}% ÷ √21거래일`,
    `한 종목 최대 ${maxSingle}% · 한 섹터 최대 ${sec.cap}% — ${sec.label}로 나누기`,
    `현금 최소 ${minCash}% — 급락 때 팔지 않고 버틸 돈`,
    `30일 매매 ${cad.trades30}회 · ${cad.label} 점검`,
    '미국 지수 200일선 규칙 · 레버리지 금지 · 오른 종목은 상한까지 두기 (기본 유지)'
  ];
  return { version: PRESET_VERSION, prefs: { lossMonthly: loss.id, sectors: sec.id, cadence: cad.id }, rules, sectorCap: sec.cap, cadence: cad.id, explain };
}

/** 지금 규칙이 어느 프리셋에 가장 가까운지(화면에서 선택 상태를 되살릴 때). 정확히 같지 않으면 custom:true */
export function nearestPreset(rules = {}) {
  let best = null;
  for (const l of LOSS_OPTIONS) for (const s of SECTOR_OPTIONS) for (const c of CADENCE_OPTIONS) {
    const p = presetRules({ lossMonthly: l.id, sectors: s.id, cadence: c.id });
    const d = Math.abs((p.rules.dailyLoss - (rules.dailyLoss ?? 0)) / 2.5) + Math.abs((p.rules.maxSingle - (rules.maxSingle ?? 0)) / 25) + Math.abs((p.rules.minCash - (rules.minCash ?? 0)) / 10) + Math.abs((p.rules.maxTrades30 - (rules.maxTrades30 ?? 0)) / 8);
    if (!best || d < best.d) best = { d, prefs: p.prefs };
  }
  return { ...best.prefs, custom: best.d > 0.05 };
}

/**
 * 기록으로 규칙 점검(측정이지 예측이 아니다). status = paper-live status(marks, ordersToday/recentOrders, runs, auto), rules = 지금 규칙.
 * 반환: { days, change, dailyBreaches, trades30, cashAvgPct, blockedTop, findings:[{key, tone, text, tip?, suggest}] } — text 는 화면 한 줄, tip 은 ⓘ 안 설명.
 */
export function reviewRules(status = {}, rules = DEFAULT_RULES, { orders = null, indexPct = null } = {}) {
  const marks = (status.marks || []).filter(m => m.total > 0), all = orders || status.recentOrders || [];
  const days = marks.length, first = marks[0], last = marks.at(-1);
  const change = first && last ? last.total / first.total - 1 : null;
  let dailyBreaches = 0, worstDay = 0; for (let i = 1; i < marks.length; i++) { const r = marks[i].total / marks[i - 1].total - 1; if (r < worstDay) worstDay = r; if (r < -rules.dailyLoss / 100) dailyBreaches++; }
  const cashAvgPct = days ? marks.reduce((a, m) => a + (m.cash / m.total) * 100, 0) / days : null;
  const now = Date.now(), recent = all.filter(o => now - Date.parse(o.at) < 30 * 864e5 && ['filled', 'partial'].includes(o.status));
  const trades30 = status.activity30?.decisions ?? (recent.filter(o => !o.batch).length + new Set(recent.filter(o => o.batch).map(o => o.batch)).size);
  const act = status.activity30 || { orders: all.filter(o => now - Date.parse(o.at) < 30 * 864e5 && o.status !== 'rejected').length, fills: recent.length, turnoverPct: null, batches: new Set(recent.filter(o => o.batch).map(o => o.batch)).size };
  const blocked = {}; for (const r of status.runs || []) for (const [k, v] of Object.entries(r.blockedReasons || {})) blocked[k] = (blocked[k] || 0) + v;
  const blockedTop = Object.entries(blocked).sort((a, b) => b[1] - a[1]).slice(0, 3);
  // 화면 글(2026-11-26 쉬운 말 정리): '운용 N일' → 'N일째', '매매 결정' → '매매 N번', '재조정 묶음' → '한 번에 낸 비중 맞추기 주문', '회전율' → '사고판 금액', '시스템 점검' → '주문 오류 점검'.
  const sp = (v, d) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(d)}%`;
  // 2026-11-27 보완 2: text 는 숫자 라벨만, 설명·항목 풀이는 tip(화면 ⓘ)에 둔다.
  const findings = [];
  if (days < 5) findings.push({ key: 'short', tone: 0, text: `자동 매매 ${days}일째`, tip: '규칙을 평가하기엔 짧습니다(최소 20거래일).', suggest: null });
  if (days >= 2) findings.push({ key: 'change', tone: change >= 0 ? 1 : -1, text: `총자산 ${sp(change, 1)}${indexPct !== null ? ` (같은 기간 지수 ${sp(indexPct, 1)})` : ''} · 최악의 하루 ${sp(worstDay, 2)}`, suggest: null });
  if (days >= 5) findings.push({ key: 'dailyLoss', tone: dailyBreaches ? -1 : 1, text: `나쁜 날 예상 손실 최대(${rules.dailyLoss}%)를 넘은 날 ${days - 1}일 중 ${dailyBreaches}일`, suggest: dailyBreaches / Math.max(1, days - 1) > 0.1 ? '한도를 넘는 날이 10%를 넘습니다. 허용 손실을 한 단계 낮추거나(비중 줄임) 그 수준을 받아들일지 정하세요.' : dailyBreaches === 0 && days >= 20 ? '20거래일 넘게 한 번도 안 넘었습니다. 한도가 느슨한 편일 수 있습니다.' : null });
  findings.push({ key: 'trades', tone: trades30 > rules.maxTrades30 ? -1 : 1, text: `30일 매매 ${rules.maxTrades30}회까지 · 지금 ${trades30}회 · 주문 ${act.orders}건 · 실제 거래 ${act.fills}건${act.turnoverPct !== null && act.turnoverPct !== undefined ? ` · 30일 거래액 계좌의 ${(act.turnoverPct / 100).toFixed(1)}배` : ''}`, tip: `${act.batches ? `한 번에 낸 비중 맞추기 주문 ${act.batches}건은 각 1회로 셉니다. ` : ''}주문은 낸 것이고, 실제 거래(체결)는 정말 사고팔린 것입니다.${act.turnoverPct !== null && act.turnoverPct !== undefined ? ' 거래액은 30일 동안 사고판 금액을 평균 총자산으로 나눈 값입니다.' : ''}`, suggest: blocked['30일 매매 횟수'] ? `30일 매매 최대 횟수 때문에 막힌 주문 ${blocked['30일 매매 횟수']}건 · 점검 주기를 늘리거나(월 1회) 최대 횟수를 올리는 방법이 있습니다.` : null });
  if (cashAvgPct !== null) findings.push({ key: 'cash', tone: cashAvgPct < rules.minCash ? -1 : 0, text: `현금 평균 ${cashAvgPct.toFixed(0)}% (최소 ${rules.minCash}%)`, suggest: cashAvgPct > rules.minCash + 25 ? '현금이 최소보다 25%p 넘게 많습니다. 목표 비중 합을 올리거나, 그대로 받아들이세요(수익 기회도 손실도 줄어듭니다).' : null });
  // 막힌 이유는 기록의 서버 문장 그대로라 길다: 화면에는 건수만, 이유별 건수는 ⓘ.
  if (blockedTop.length) findings.push({ key: 'blocked', tone: 0, text: `막힌 주문 ${blockedTop.reduce((a, [, v]) => a + v, 0)}건 (이유 ${blockedTop.length}가지)`, tip: blockedTop.map(([k, v]) => `${plainCheckText(k)} ${v}건`).join('\n'), suggest: null });
  const hist = (status.prefsHistory || []).filter(x => !(x.changed || []).includes('init'));
  if (hist.length) { const lastAt = hist.at(-1).at, since = Math.round((now - Date.parse(lastAt)) / 864e5); findings.push({ key: 'changes', tone: since < 28 ? 0 : 1, text: `규칙 변경 ${hist.length}회 · 마지막 ${String(lastAt).slice(0, 10)} (${since}일 전) · 이유: ${hist.at(-1).reason || '(없음)'}`, suggest: since < 28 ? '바꾼 뒤 20거래일이 지나기 전의 성과는 새 규칙의 평가가 아닙니다. 그 전에는 다시 바꾸지 마세요.' : null }); }
  // 항목 이름은 기록(paper-live)이 붙인 것이지만 화면에서는 쉬운 말로 바꿔 보인다(모르는 키는 기록의 이름 그대로).
  const SYS = SYSTEM_CHECK_LABEL;
  const sys = status.integrity, sysItems = sys?.items || [];
  if (sys) findings.push({ key: 'system', tone: sys.ok ? 1 : -1, text: `주문 오류 ${sysItems.reduce((a, i) => a + (Number(i.count) || 0), 0)}건 (점검 ${sysItems.length}가지)`, tip: sysItems.map(i => `${SYS[i.key] || i.label} ${i.count}건`).join('\n'), suggest: sys.ok ? null : '모두 0건이어야 정상입니다.' });
  return { days, change, worstDay, dailyBreaches, trades30, activity: act, cashAvgPct, blockedTop, findings };
}

// ── 규칙 수준과 변경 잠금(결정 34 · 2026-11-13) ──
// 수준: 과거 검증(data/core-validation.json)이 있는 규칙 묶음만 고르게 한다. variant 는 그 파일의 변형 이름이다. 세 질문(위)의 27개 조합은 검증한 값과 하나도 맞지 않아 화면에서 쓰지 않는다.
export const RULE_LOCK_DAYS = 28;
export const RULE_LEVELS = [
  { id: 'steady', label: '안정', variant: 'B', rules: { dailyLoss: 1.5 }, note: '나쁜 날 예상 손실 최대 1.5% · 덜 잃고 매매가 잦음' },
  { id: 'base', label: '기본', variant: 'C', rules: {}, note: '나쁜 날 예상 손실 최대 2.5% · 과거 자료로 고른 값' },
];
export const levelRules = id => { const L = RULE_LEVELS.find(l => l.id === id); return L ? normalizeRules({ ...DEFAULT_RULES, ...L.rules }).rules : null; };
const sameRules = (a, b) => RULE_DEFS.every(d => a[d.id] === b[d.id]);
export function levelOf(rules) { const r = normalizeRules(rules || {}).rules; return RULE_LEVELS.find(l => sameRules(r, levelRules(l.id)))?.id || 'custom'; }
const kstDay = t => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
/**
 * 브라우저 규칙을 바꿔도 되는가. saved = 저장값({rules, confirmedAt, history}) 또는 null.
 * 처음 확정은 언제나 된다. 그 뒤에는 확정에서 RULE_LOCK_DAYS 일이 지나야 하고 이유(10자 이상)가 필요하다. 같은 값은 변경이 아니다.
 * 반환 { ok, first, changed[], lockedUntil, code?, why? } — code: invalid · same · locked · reason
 */
export function changeGate(saved, nextRules, { now = Date.now(), reason = '' } = {}) {
  const cur = normalizeRules(saved?.rules || {}).rules, { rules: next, errors } = normalizeRules(nextRules || {});
  const changed = RULE_DEFS.map(d => d.id).filter(k => cur[k] !== next[k]), confirmed = saved?.confirmedAt ? Date.parse(saved.confirmedAt) : NaN, first = !Number.isFinite(confirmed);
  const until = first ? null : confirmed + RULE_LOCK_DAYS * 864e5, lockedUntil = until === null ? null : new Date(until).toISOString(), base = { first, changed, lockedUntil };
  if (errors.length) return { ok: false, code: 'invalid', why: errors.join(' '), ...base };
  if (first) return { ok: true, ...base };
  if (!changed.length) return { ok: false, code: 'same', why: '바뀐 값이 없습니다.', ...base };
  if (now < until) return { ok: false, code: 'locked', why: `${kstDay(until)}부터 바꿀 수 있습니다(확정 뒤 ${RULE_LOCK_DAYS}일).`, ...base };
  if (String(reason).trim().length < 10) return { ok: false, code: 'reason', why: '바꾸는 이유를 10자 이상 적어 주세요.', ...base };
  return { ok: true, ...base };
}
/** changeGate 를 통과하면 새 저장값을 만든다: 규칙 · 확정 시각 · 수준 · 이력(최근 20건: 시각, 종류, 바뀐 항목, 전후 값, 이유). */
export function applyChange(saved, nextRules, { now = Date.now(), reason = '' } = {}) {
  const g = changeGate(saved, nextRules, { now, reason }); if (!g.ok) return g;
  const cur = normalizeRules(saved?.rules || {}).rules, next = normalizeRules(nextRules).rules, at = new Date(now).toISOString();
  const entry = { at, kind: g.first ? 'confirm' : 'change', changed: g.changed, before: Object.fromEntries(g.changed.map(k => [k, cur[k]])), after: Object.fromEntries(g.changed.map(k => [k, next[k]])), reason: String(reason).trim().slice(0, 300) };
  return { ok: true, first: g.first, changed: g.changed, value: { ...(saved || {}), rules: next, confirmedAt: at, level: levelOf(next), history: [...(saved?.history || []), entry].slice(-20) } };
}

// ── 계획(목표 비중) 변경 한도(결정 36 · 2026-11-15) ──
// 규칙은 28일 잠기는데 계획은 언제든 바꿀 수 있어 잠금이 샜다(운용 5일에 계획 3번 · 거래대금이 계좌의 1.8배 — 결정 32).
// 30일 안에 2번까지: 실적 발표나 큰 이슈에는 대응하되 매번 바꾸지는 않게 한다(사용자 결정 2026-11-15). 2번·30일은 과거 검증으로 고른 값이 아니라 운영 값이다.
export const PLAN_CHANGE_MAX = 2, PLAN_CHANGE_DAYS = 30;
const symKey = s => String(s).split('.')[0].toUpperCase(), r2 = v => Math.round(v * 100) / 100;
/** 계획의 지문: 종목 · 비중 · 끝까지 살 비중 · 정리 여부만 본다. 이름·설명만 바뀐 것은 변경이 아니다. */
export function planSig(plan = {}) {
  return Object.entries(plan || {}).map(([k, v]) => [symKey(k), r2(planPctOf(v) || 0), r2(Number(v?.targetPct) || 0), v?.exit ? 1 : 0]).filter(x => x[1] > 0 || x[3]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(x => x.join(':')).join('|');
}
/** 계획을 바꿔도 되는가. changes = 센 변경 기록 [{at}] (처음 저장은 넣지 않는다). 최근 days 일 안에 max 번까지. */
export function planChangeGate(changes = [], { now = Date.now(), max = PLAN_CHANGE_MAX, days = PLAN_CHANGE_DAYS } = {}) {
  const recent = (changes || []).map(c => Date.parse(c?.at)).filter(t => Number.isFinite(t) && t <= now && now - t < days * 864e5).sort((a, b) => a - b);
  const used = recent.length, ok = used < max;
  return { ok, used, max, days, left: Math.max(0, max - used), allowedAt: ok ? null : new Date(recent[used - max] + days * 864e5).toISOString() };
}
/** 두 계획에서 비중이 달라지는 종목 [{symbol, name, fromPct, toPct}] (차이가 큰 것부터). */
export function planDiff(prev = {}, next = {}) {
  const A = new Map(Object.entries(prev || {}).map(([k, v]) => [symKey(k), v])), B = new Map(Object.entries(next || {}).map(([k, v]) => [symKey(k), v])), out = [];
  for (const k of new Set([...A.keys(), ...B.keys()])) { const a = planPctOf(A.get(k)) || 0, b = planPctOf(B.get(k)) || 0; if (Math.abs(a - b) >= 0.05) out.push({ symbol: k, name: B.get(k)?.name || A.get(k)?.name || k, fromPct: r2(a), toPct: r2(b) }); }
  return out.sort((x, y) => Math.abs(y.toPct - y.fromPct) - Math.abs(x.toPct - x.fromPct));
}
/** 계획이 바뀌는 크기: 두 계획의 비중 차이를 더한 값(사는 쪽 + 파는 쪽). 지금 보유가 계획과 얼마나 떨어져 있는지와 무관한, "바꾸는 것 자체"의 매매량이다. */
export function planChangeSize(prev = {}, next = {}, totalKrw = null) {
  const changePct = r1(planDiff(prev, next).reduce((a, d) => a + Math.abs(d.toPct - d.fromPct), 0));
  return { changePct, changeKrw: Number.isFinite(totalKrw) && totalKrw > 0 ? Math.round(totalKrw * changePct / 100) : null };
}
/**
 * 그 계획대로 맞추려면 사고팔 금액. 지금 보유와 목표의 차이를 단순히 더한 값이다(1주 단위 · 주문 한도 · 200일선 같은 규칙은 보지 않는다).
 * 계획에 없는 보유는 그대로 둔다(엔진도 계획에 없는 종목은 팔지 않는다). 비중 0 은 정리(exit)일 때만 전량 매도로 센다.
 * positions [{symbol, name, valueKrw}] · 반환 { totalKrw, buyKrw, sellKrw, tradedKrw, tradedPct, items[] } 또는 null(총자산 없음)
 */
export function planTurnover({ positions = [], cashKrw = 0, plan = {} } = {}) {
  const held = new Map(), names = new Map();
  for (const p of positions || []) { const k = symKey(p.symbol), v = Number(p.valueKrw) || 0; held.set(k, (held.get(k) || 0) + v); if (p.name) names.set(k, p.name); }
  const total = [...held.values()].reduce((a, b) => a + b, 0) + (Number.isFinite(cashKrw) ? cashKrw : 0); if (!(total > 0)) return null;
  const items = []; let buy = 0, sell = 0;
  for (const [k0, v] of Object.entries(plan || {})) {
    const k = symKey(k0), pct = planPctOf(v) || 0; if (!(pct > 0) && !v?.exit) continue;
    const now = held.get(k) || 0, d = total * pct / 100 - now; if (d > 0) buy += d; else sell -= d;
    items.push({ symbol: k, name: v?.name || names.get(k) || k, nowPct: r1(now / total * 100), toPct: r2(pct), deltaKrw: Math.round(d) });
  }
  const tradedKrw = Math.round(buy + sell);
  return { totalKrw: Math.round(total), buyKrw: Math.round(buy), sellKrw: Math.round(sell), tradedKrw, tradedPct: r1(tradedKrw / total * 100), items: items.sort((a, b) => Math.abs(b.deltaKrw) - Math.abs(a.deltaKrw)) };
}
