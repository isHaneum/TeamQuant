// 모의계좌 실행 엔진(PC 서버 전용): 규칙·계획으로 오늘 할 일을 정하고(evaluate), 할 일마다 매매 전 확인(preTradeCheck)과
// 주문 보호(order-guard)를 통과한 것만 한투 모의계좌에 지정가로 보낸다. 국내(KRX)와 미국(NASD·NYSE·AMEX) 종목을 함께 다루고,
// 각 종목은 그 시장이 열려 있을 때만 주문한다. 장부는 체크아웃 밖(LOCALAPPDATA/TeamQuant/paper-live)에 남긴다.
// 설계 조건(2026-11-09 방향 메모): ① 재시작해도 주문·체결 보존 ② 같은 신호가 여러 번 와도 중복 제출 없음 ③ 응답이 끊기면 재주문 전에 증권사 목록을 먼저 확인
// ④ 부분 체결·미체결·취소 구분 ⑤ 장이 닫혔거나 시세·잔고·환율을 못 읽으면 보류(fail-closed) ⑥ 전체 정지(킬 스위치) ⑦ 모의 키만(실전 키는 클라이언트가 거부).
import { evaluate, preTradeCheck, normalizeRules, planPctOf } from './core-rules.js';
import { planSig, planChangeGate, planDiff, planTurnover, planChangeSize } from './rule-presets.js';
import { buildEngine } from './core-risk.js';
import { checkOrder, DEFAULT_LIMITS } from './order-guard.js';
import { marketOpen, roundTick, marketOf, marketableLimit } from './kis-orders.js';
import { systemCheck } from './paper-integrity.js';
import { sealEntry, verifyChain } from './paper-chain.js';
import { benchmarkDefinition, createBenchmarkReader, compare as compareBenchmark, BENCHMARK_HOLD_REASON } from './paper-benchmark.js';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { isSealed, atomicWriteSync } from './vault.js';
import { homedir } from 'node:os';

export const PAPER_LIVE_VERSION = 'L6-2026-11-10';
const PENDING = ['sending', 'sent', 'partial', 'unknown', 'cancel_requested'];
// 같은 날 같은 종목에 새 주문을 막는 상태: 끝나지 않은 주문 + 접수되지 않은 것으로 '본' 주문(not_found). 접수 안 됐다는 확인은 증권사가 주지 않으므로 그날은 다시 내지 않는다.
const BLOCKING = [...PENDING, 'not_found'];
// 한도를 쓰지 않은(끝난) 상태. 'expired' = 그 시장 거래일이 끝났는데 증권사에 남은 수량이 있던 당일 주문(한투 모의 주문은 당일만 유효) — 다음 날 같은 종목 주문을 막지 않는다.
const DEAD = ['rejected', 'cancelled', 'not_found', 'expired'];
// 자동 실행에서 "다음 거래일에 다시 시도할 만한" 차단 이유(한도·장 시작 전후·끝나지 않은 주문·시세·예수금·환율·킬 스위치). 이 이유로만 전부 막혔으면 계획을 집행한 것으로 적지 않는다.
// 2026-12-03(오늘 사례): 30일 매매 상한과 이슈 대응(추가 매수 정지)은 날이 지나면 풀리는 이유다 → 다시 시도 대상. 12-02 계획 변경이 이 둘로 전부 막혔는데 '집행'으로 적혀 다시 시도되지 않았다.
const RETRY_BLOCK = /오늘 주문 합계|장 시작|장이 끝났|마감 10분|주말|끝나지 않은 주문|접수 여부를 확인하지|현재가를 받지 못해|주문 가능 수량|환율|킬 스위치|전체 정지|중복 방지|거래정지|상한가|하한가|30일 매매 횟수|이슈 대응/;
const kstDate = iso => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10);
const nyDate = iso => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.parse(iso)));
// 거래일: 국내 주문은 KST 날짜, 미국 주문은 뉴욕 날짜. 미국 장은 KST 자정을 넘기므로 KST 날짜로 세면 같은 세션에 두 번 낼 수 있다.
// 주문번호 비교: 접수 응답은 10자리(앞 0 채움), 체결 목록은 앞 0 을 뗀 번호로 온다(모의 서버 2026-11-12 확인 — 이 차이로 미국 체결 5건이 끝내 매칭되지 않았다).
const odnoKey = v => String(v ?? "").replace(/^0+/, "");
const sameOdno = (a, b) => a != null && b != null && odnoKey(a) !== "" && odnoKey(a) === odnoKey(b);
const tradeDateOf = o => ((o.market || (/^\d{6}$/.test(String(o.symbol)) ? 'KR' : 'US')) === 'US' ? nyDate(o.at) : kstDate(o.at));
const hash8 = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(16).padStart(8, '0'); };
const shiftDays = (ymd, n) => new Date(Date.parse(ymd) + n * 864e5).toISOString().slice(0, 10);
const US_RE = /^[A-Z][A-Z.\-]{0,9}$/;

export function ledgerDir(env = process.env) { return env.TEAMQUANT_PAPER_DIR || join(env.LOCALAPPDATA || env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'TeamQuant', 'paper-live'); }
/** 계좌별 JSON 장부. 임시 파일에 쓴 뒤 바꿔치기해 중간에 꺼져도 깨지지 않는다. prefix 기본 'kis-vps'(모의) · 실계좌 읽기 전용 기록은 'kis-prod' 로 다른 파일을 쓴다(섞이지 않게). */
// 2026-11-16: vault(lib/vault.js)를 넘기면 장부를 암호화해 쓴다(TQE1 · 용도 ledgers/<파일 이름>). 평문 장부는 처음 읽을 때 같은 내용 그대로 암호화본으로 바꾼다.
export function createLedgerStore(dir, { prefix = 'kis-vps', vault = null } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = acc => join(dir, `${prefix}-${acc}.json`), purpose = acc => `ledgers/${prefix}-${acc}`.toLowerCase().replace(/[^a-z0-9/._-]/g, '-').slice(0, 72);
  return {
    path: file,
    sealed: Boolean(vault),
    load(acc) {
      let buf; try { buf = readFileSync(file(acc)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
      if (!vault) { if (isSealed(buf)) throw new Error('장부가 암호화돼 있는데 금고가 꺼져 있습니다(TEAMQUANT_VAULT=off 를 지우세요).'); return JSON.parse(buf.toString('utf8')); }
      const { bytes, sealed } = vault.decode(buf, purpose(acc)), value = JSON.parse(bytes.toString('utf8'));
      if (!sealed) atomicWriteSync(file(acc), vault.seal(purpose(acc), bytes)); // 평문 → 같은 바이트 그대로 암호화
      return value;
    },
    save(acc, ledger) {
      const body = Buffer.from(JSON.stringify({ ...ledger, updatedAt: new Date().toISOString() }));
      if (vault) { atomicWriteSync(file(acc), vault.seal(purpose(acc), body)); return; }
      const tmp = file(acc) + '.tmp'; writeFileSync(tmp, body); renameSync(tmp, file(acc));
    }
  };
}

/**
 * @param client  createKisClient() 결과(모의 전용)
 * @param store   createLedgerStore() 결과
 * @param readMarket (symbol, range) → {candles:[{date,open,close}]}  (lib/market.js fetchHeldMarketSeries). 'KRW=X' 로 환율도 읽는다.
 * @param defaultPlan () → plan | null  (요청에 계획이 없을 때 쓸 기본 계획, 예: data/paper-plan.json)
 * @param limits  order-guard 한도 덮어쓰기(선택)
 */
export function createPaperLive({ client, store, readMarket, defaultPlan: filePlan = () => null, defaultPlanVersion: fileVersion = () => null, defaultPlanDoc: fileDoc = () => null, nextPlanDoc = () => null, thesisCard = null, dipCard = null, now = () => Date.now(), limits = {}, principalKrw = null, prefsCooldownDays = 0, planChangeMax = 0, planChangeDays = 30 } = {}) {
  const acc = String(client.settings().accountMasked || '').slice(-4) || 'none';
  const L = { ...DEFAULT_LIMITS, ...limits, allowLive: false };
  const iso = () => new Date(now()).toISOString(), todayYmd = () => kstDate(iso()), todayFor = market => (market === 'US' ? nyDate(iso()) : todayYmd());
  const fresh = () => ({ version: PAPER_LIVE_VERSION, mode: 'vps', account: client.settings().accountMasked, killSwitch: false, orders: [], runs: [], marks: [] });
  let ledger = store.load(acc) || fresh(); if (!ledger.marks) ledger.marks = []; if (!ledger.auto) ledger.auto = {}; if (!ledger.planVersion) ledger.planVersion = {}; if (!ledger.hypotheses) ledger.hypotheses = []; if (!ledger.prefs) ledger.prefs = null;
  // 기록 해시 체인(2026-11-12). 옛 장부(chain 없음)는 빈 체인으로 시작해 새 코드가 처음 돈 날이 첫 항목이다. 지난 평가점(marks)을 되메우지 않는다: 되메운 항목은 그날 적은 것이 아니므로 봉인 시각을 꾸미는 일이 된다.
  if (!Array.isArray(ledger.chain)) ledger.chain = []; if (!Array.isArray(ledger.chainBreaks)) ledger.chainBreaks = [];
  const persist = () => store.save(acc, ledger);
  // 계획 변경 한도(결정 36): 계획 파일이 바뀌어도 최근 planChangeDays 일 안에 planChangeMax 번을 넘으면 받아들이지 않고, 장부에 채택해 둔 계획으로 계속 운용한다(대기). 한도가 풀리면 다음 점검에서 받아들인다.
  // planChangeMax 0 = 끔(파일을 그대로 쓴다). 한도를 넣기 전의 계획 교체는 세지 않는다(장부에 처음 채택한 날부터 센다). 공시 대응(+I)·나눠 사기(+T)는 규칙이 정한 움직임이라 계획 변경으로 세지 않는다.
  const gateOn = planChangeMax > 0, sigOf = doc => `${doc.version || ''}#${planSig(doc.weights)}`;
  const docPlan = doc => Object.fromEntries(Object.entries(doc?.weights || {}).map(([k, v]) => [k, { pct: v.pct, name: v.name, currency: v.currency, ...(v.exit ? { exit: true } : {}) }]));
  function adoptedDoc() {
    let doc = null; try { doc = fileDoc?.() || null; } catch { doc = null; }
    if (!doc?.weights) return ledger.planAdopted?.doc || null; // 파일을 못 읽으면 채택해 둔 계획을 쓴다
    const sig = sigOf(doc);
    if (!ledger.planAdopted) { ledger.planAdopted = { sig, version: doc.version || null, at: iso(), doc }; if (!Array.isArray(ledger.planChanges)) ledger.planChanges = []; if (!ledger.planGateSince) ledger.planGateSince = iso(); persist(); return doc; }
    if (ledger.planAdopted.sig === sig) { ledger.planAdopted.doc = doc; if (ledger.planPending) { delete ledger.planPending; persist(); } return doc; }
    const g = planChangeGate(ledger.planChanges, { now: now(), max: planChangeMax, days: planChangeDays });
    if (g.ok) { ledger.planChanges = [...(ledger.planChanges || []), { at: iso(), from: ledger.planAdopted.version, to: doc.version || null }].slice(-50); ledger.planAdopted = { sig, version: doc.version || null, at: iso(), doc }; delete ledger.planPending; persist(); return doc; }
    if (ledger.planPending?.sig !== sig) { ledger.planPending = { sig, version: doc.version || null, seenAt: iso() }; persist(); }
    return ledger.planAdopted.doc;
  }
  const defaultPlanDoc = () => (gateOn ? adoptedDoc() : fileDoc?.() || null);
  const defaultPlanVersion = () => { const d = gateOn ? adoptedDoc() : null; return d ? d.version || null : fileVersion?.() || null; };
  const defaultPlan = () => { const d = gateOn ? adoptedDoc() : null; return d ? docPlan(d) : filePlan(); };
  /** 상태에 싣는 계획 변경 정보: 쓴 횟수 · 다시 가능한 날 · 대기 중인 계획 · 후보 계획(적용 전)과 각각의 예상 거래대금. */
  function planChangeInfo(balance) {
    if (!gateOn) return null; adoptedDoc();
    const g = planChangeGate(ledger.planChanges, { now: now(), max: planChangeMax, days: planChangeDays }), cur = ledger.planAdopted?.doc || null;
    const pos = (balance?.positions || []).filter(p => p.valueKrw > 0), cash = balance ? balance.total - pos.reduce((a, p) => a + p.valueKrw, 0) : null;
    const est = doc => (balance && doc?.weights ? planTurnover({ positions: pos, cashKrw: cash, plan: doc.weights }) : null), base = est(cur);
    const brief = (doc, extra = {}) => { const t = est(doc); return { version: doc.version || null, label: doc.label || null, note: doc.note || null, ...extra, turnover: t ? { ...planChangeSize(cur?.weights, doc.weights, t.totalKrw), tradedKrw: t.tradedKrw, tradedPct: t.tradedPct, buyKrw: t.buyKrw, sellKrw: t.sellKrw, totalKrw: t.totalKrw, baseTradedKrw: base?.tradedKrw ?? null } : null, diff: planDiff(cur?.weights, doc.weights),
      // 바뀌는 종목마다 계획 파일의 마지막 이유 한 줄(정리면 "전환: …", 위성이면 크기·묶음) — 화면이 "왜 빠지나"를 보인다(결정 37).
      reasons: Object.fromEntries(planDiff(cur?.weights, doc.weights).map(d => { const w = Object.entries(doc.weights || {}).find(([k]) => String(k).split('.')[0].toUpperCase() === d.symbol)?.[1]; return [d.symbol, (w?.why || []).slice(-1)[0] || null]; }).filter(([, v]) => v)) }; };
    let file = null, cand = null; try { file = fileDoc?.() || null; } catch { } try { cand = nextPlanDoc?.() || null; } catch { }
    const pending = ledger.planPending && file?.weights && sigOf(file) === ledger.planPending.sig ? brief(file, { seenAt: ledger.planPending.seenAt, allowedAt: g.allowedAt }) : null;
    const candidate = cand?.weights && sigOf(cand) !== ledger.planAdopted?.sig && (!file?.weights || sigOf(cand) !== sigOf(file)) ? brief(cand) : null;
    return { max: planChangeMax, days: planChangeDays, used: g.used, left: g.left, allowedAt: g.allowedAt, since: ledger.planGateSince || null, adoptedAt: ledger.planAdopted?.at || null, changes: (ledger.planChanges || []).slice(-10), pending, candidate };
  }
  // 비교선 정의(2026-11-12 결정 21): 기준선의 계획에서 국가 비중·현금 비중만 뽑은 것이라 시각이 붙은 기록이 아니라 '정의'다. 그래서 체인과 달리 옛 장부(baseline 에 benchmark 없음)에도 지금 만들어 넣어도 꾸미는 것이 없다.
  if (ledger.baseline && !ledger.baseline.benchmark) { ledger.baseline.benchmark = benchmarkDefinition(ledger.baseline.plan || {}); persist(); }
  const openToday = sym => ledger.orders.find(o => o.symbol === sym && BLOCKING.includes(o.status) && tradeDateOf(o) === todayFor(marketOf(sym)));
  if (!ledger.prefsHistory) ledger.prefsHistory = [];
  /** 최근 30일 활동: 매매 '결정' 횟수(보통 주문은 건마다, 재조정 묶음은 1회)는 규칙 상한에 쓰고, 실제 주문·체결 건수와 회전율은 따로 보여 준다. 묶음을 1회로 세는 것은 계획 전환을 가능하게 하려는 정책이지 주문이 한 번이라는 뜻이 아니다. */
  function activity30() {
    // 체결 건수는 체결 수량 기준: 일부 체결 뒤 소멸(expired)된 주문도 산 만큼은 체결이다.
    const within = o => now() - Date.parse(o.at) < 30 * 864e5, rec = ledger.orders.filter(within), done = rec.filter(o => ['filled', 'partial'].includes(o.status) || (o.filledQty || 0) > 0);
    const decisions = rec.filter(o => !o.batch && (done.includes(o) || PENDING.includes(o.status) || o.status === 'expired')).length + new Set(rec.filter(o => o.batch && !['rejected', 'not_found', 'cancelled'].includes(o.status)).map(o => o.batch)).size;
    const tradedKrw = done.reduce((a, o) => a + (o.filledQty || 0) * (o.avgPrice || o.price || 0) * (o.fx || 1), 0);
    const recentMarks = ledger.marks.slice(-30), avgTotal = recentMarks.length ? recentMarks.reduce((a, m) => a + m.total, 0) / recentMarks.length : 0;
    // 체결 품질(2026-11-23): 슬리피지 = 기준가(계산 시점 현재가) 대비 체결가 · 매수는 비싸게, 매도는 싸게 체결된 만큼을 +bp 로 통일. 전량 체결률 = 체결 수량이 주문 수량과 같은 주문 / 거부 아닌 주문.
    const slips = done.filter(o => o.refPrice > 0 && o.avgPrice > 0).map(o => (o.side === 'BUY' ? o.avgPrice / o.refPrice - 1 : 1 - o.avgPrice / o.refPrice) * 1e4), slipBp = slips.length ? Math.round(slips.reduce((a, b) => a + b, 0) / slips.length * 10) / 10 : null;
    const notRejected = rec.filter(o => o.status !== 'rejected'), fullFills = notRejected.filter(o => (o.filledQty || 0) >= o.qty).length, fillRatePct = notRejected.length ? Math.round(fullFills / notRejected.length * 1000) / 10 : null;
    return { decisions, orders: rec.filter(o => o.status !== 'rejected').length, submitted: rec.length, fills: done.length, slipBp, slipN: slips.length, fillRatePct, rejected: rec.filter(o => o.status === 'rejected').length, notFound: rec.filter(o => o.status === 'not_found').length, batches: new Set(rec.filter(o => o.batch).map(o => o.batch)).size, capExceptions: rec.filter(o => o.capException && !['rejected', 'not_found', 'cancelled'].includes(o.status)).length, blocked: (ledger.runs || []).filter(within).reduce((n, r) => n + (Number(r.blocked) || 0), 0), /* 2026-11-30: 최근 30일 실행의 막힌 주문 수(공개 건수용 · status 의 runs 는 최근 5회뿐) */ tradedKrw: Math.round(tradedKrw), turnoverPct: avgTotal > 0 ? Math.round(tradedKrw / avgTotal * 1000) / 10 : null };
  }
  const usable = plan => plan && typeof plan === 'object' && Object.keys(plan).length ? plan : null;
  /** PC 에 저장된 규칙(세 질문 프리셋 또는 화면 저장)을 쓴다. 요청에 규칙이 오면 그것이 우선. */
  const rulesNow = rules => (rules && Object.keys(rules).length ? rules : (ledger.prefs?.rules || {}));
  const openHyp = () => ledger.hypotheses.filter(h => h.status === 'open');
  /** 기본 계획에 열린 가설을 얹는다: 가설 종목은 정한 한도(%)로, 기본 계획은 남는 비중에 맞춰 같은 비율로 줄인다. */
  // 이슈 대응(결정 26): 공시 감시(lib/issue-watch.js)가 건 상태. 주의 = 추가 매수 정지(14일), 긴급 = 계획 비중 절반 + 추가 매수 정지(30일). 핵심 지수·정리 대상에는 걸지 않는다.
  // 절반은 겹쳐 줄이지 않는다(긴급이 또 와도 0.5 그대로 · 기한만 연장). 계획 버전에 긴급 상태를 넣어 다음 열린 장에서 평소 재조정 경로(주문 보호 전부)로 줄인다. 같은 공시는 한 번만 받는다.
  const activeIssues = () => Object.entries(ledger.issues || {}).filter(([, v]) => Date.parse(v.until) > now()).map(([symbol, v]) => ({ symbol, ...v }));
  const issueOf = symbol => { const v = ledger.issues?.[symbol]; return v && Date.parse(v.until) > now() ? v : null; };
  // 'note'(2026-11-17 결정 45) = 기록만: 보이기는 하지만 매수를 막지 않는다(noAdd false). 주의·긴급이 걸려 있으면 기록은 덧쓰지 않는다.
  function setIssue({ symbol, name = null, level, reason = '', source = '', date = null, link = null, sources = null } = {}) {
    const key = String(symbol || '').split('.')[0].toUpperCase(); if (!key || !['caution', 'urgent', 'note'].includes(level)) return { applied: false, why: 'bad_input' };
    const doc = defaultPlanDoc?.()?.weights?.[key]; if (doc?.role === 'core' || doc?.exit) return { applied: false, why: 'not_satellite' };
    const seenKey = hash8(`${key}|${date}|${reason}`); ledger.issueSeen = ledger.issueSeen || []; if (ledger.issueSeen.includes(seenKey)) return { applied: false, why: 'seen' };
    ledger.issueSeen.push(seenKey); if (ledger.issueSeen.length > 500) ledger.issueSeen.splice(0, ledger.issueSeen.length - 500);
    ledger.issues = ledger.issues || {}; const cur0 = issueOf(key), cur = cur0 && cur0.noAdd !== false ? cur0 : null;
    if (level === 'note') { ledger.issueLog = [...(ledger.issueLog || []), { at: iso(), symbol: key, level, reason: String(reason).slice(0, 160), source, date }].slice(-200); if (cur) { persist(); return { applied: false, why: 'stronger_issue_active' }; }
      ledger.issues[key] = { name: name || cur0?.name || key, level: 'note', factor: 1, noAdd: false, reason: String(reason).slice(0, 160), source, date, link, ...(sources ? { sources } : {}), at: iso(), until: new Date(now() + 14 * 864e5).toISOString() }; persist(); return { applied: true, issue: ledger.issues[key] }; }
    const urgent = level === 'urgent' || cur?.level === 'urgent', until = new Date(now() + (urgent ? 30 : 14) * 864e5).toISOString();
    ledger.issues[key] = { name: name || cur0?.name || key, level: urgent ? 'urgent' : 'caution', factor: urgent ? 0.5 : 1, noAdd: true, reason: String(reason).slice(0, 160), source, date, link, ...(sources ? { sources } : {}), at: iso(), until: cur && cur.until > until ? cur.until : until };
    ledger.issueLog = [...(ledger.issueLog || []), { at: iso(), symbol: key, level, reason: String(reason).slice(0, 160), source, date }].slice(-200);
    persist(); return { applied: true, issue: ledger.issues[key] };
  }
  function clearIssue(symbol, why = '') { const key = String(symbol || '').toUpperCase(); if (!ledger.issues?.[key]) return { cleared: false }; ledger.issueLog = [...(ledger.issueLog || []), { at: iso(), symbol: key, level: 'cleared', reason: String(why).slice(0, 160) }].slice(-200); delete ledger.issues[key]; persist(); return { cleared: true }; }
  const withIssues = plan => { const act = activeIssues().filter(i => i.factor < 1); if (!act.length) return plan; const out = { ...plan }; for (const i of act) { const v = out[i.symbol]; if (v === undefined) continue; const pct = planPctOf(v); if (pct > 0) out[i.symbol] = { ...(typeof v === 'object' ? v : {}), pct: Math.round(pct * i.factor * 10) / 10, issue: i.level }; } return out; };
  // 나눠 사기(결정 27): 위성 종목은 목표 비중(targetPct)의 60% → 80% → 100% 로 단계별로 채운다. 단계는 장부(ledger.tranche)에 있고 checkTranches 가 조건이 맞을 때만 올린다.
  const TRANCHES = [0.6, 0.2, 0.2], trancheFrac = step => TRANCHES.slice(0, step).reduce((a, b) => a + b, 0);
  const planDocW = () => defaultPlanDoc?.()?.weights || {};
  const stepOf = (sym, w) => Math.min(3, Math.max(w?.tranche || 1, ledger.tranche?.[sym]?.step || 1));
  const raised = () => Object.entries(planDocW()).filter(([sym, w]) => w.role === 'satellite' && stepOf(sym, w) > (w.tranche || 1)).map(([sym, w]) => `${sym}@${stepOf(sym, w)}`).sort();
  const withTranche = plan => { const up = raised(); if (!up.length) return plan; const out = { ...plan }, doc = planDocW(); for (const x of up) { const sym = x.split('@')[0], w = doc[sym]; if (out[sym] === undefined || !(w.targetPct > 0)) continue; out[sym] = { ...(typeof out[sym] === 'object' ? out[sym] : {}), pct: Math.round(w.targetPct * trancheFrac(stepOf(sym, w)) * 10) / 10 }; } return out; };
  let lastBench = null; // status() 가 마지막으로 계산한 지수 대비(위성 추가 매수 금지 판단용)
  // 공포 예비 현금(결정 46 · 사전 등록 시험 PREREG S3 통과 규칙): 끝난 세션의 VIX 종가가 30·40·50 을 넘을 때마다 예비 현금(계획 reservePct, 기본 15%)의 1/3 을 핵심 지수에 얹는다(각 단계 한 번).
  //   S&P500 ETF 종가가 새 최고점이면 사이클 끝 — 단계를 지워 비중을 되돌린다(예비 현금 되채움). 개별 종목에는 쓰지 않는다(시험한 것은 지수뿐). 1990~2026 S&P500·나스닥100·코스피·S&P500 원화에서
  //   예비를 그냥 둔 것보다 10년 창 75~100% 에서 앞섰고 전체 투자와는 거의 같았다(연 +0.4~0.9%p · 산 뒤 더 떨어진 최악 −44% 코스피 1997). 매일 자동으로 뛰어들지 않게 '끝난 세션 종가'만 쓴다.
  const FEAR_STEPS = [30, 40, 50];
  const fearState = () => (ledger.fear = ledger.fear || { step: 0, used: [], high: null, log: [], vix: null, asOf: null });
  const fearReservePct = () => { const v = defaultPlanDoc()?.reservePct, r = Number(v); return v === undefined || v === null || !Number.isFinite(r) || r < 0 ? 15 : r; }; // 값이 없으면 15 · 0 이면 끔(계획이 예비를 두지 않기로 한 것)
  const fearPp = () => { const f = ledger.fear; if (!(f?.step > 0)) return 0; return Math.round(fearReservePct() / FEAR_STEPS.length * f.step * 10) / 10; };
  const withFear = plan => { const pp = fearPp(); if (!(pp > 0)) return plan; const core = Object.entries(planDocW()).filter(([, w]) => w.role === 'core' && w.pct > 0), sum = core.reduce((a, [, w]) => a + w.pct, 0); if (!(sum > 0)) return plan; const out = { ...plan }; for (const [sym, w] of core) { if (out[sym] === undefined) continue; out[sym] = { ...(typeof out[sym] === 'object' ? out[sym] : {}), pct: Math.round(((planPctOf(out[sym]) || 0) + pp * w.pct / sum) * 10) / 10, fear: ledger.fear.step }; } return out; };
  async function checkFear() {
    const f = fearState(); let vix, spy;
    try { vix = (await readMarket('^VIX', '1y')).candles; spy = (await readMarket('SPY', '5y')).candles; } catch { return; }
    // 끝난 세션만: 뉴욕 날짜가 어제까지인 봉, 그리고 오늘 봉도 미국 장이 끝난 뒤(16:00 ET~자정 ET)라면. 날짜만 보면 06:00~14:00 KST 사이에 끝난 세션이 8시간 늦게 잡힌다(2026-11-18 13:57 KST 확인: 11-17 종가가 있는데 11-16 으로 표시).
    const today = nyDate(iso()), us = marketOpen(new Date(now()), 'US'), closedToday = !us.open && Boolean(us.closeAt) && now() >= Date.parse(us.closeAt) + 20 * 60e3; // VIX 는 16:15 ET 까지 계산되고 종가가 뒤에 확정된다(2026-11-20 16:08 ET 에 38.78 로 읽었는데 확정 종가는 35.89) → 마감 20분 뒤부터 그날 봉을 끝난 세션으로
    const done = cs => (cs || []).filter(c => c && c.close > 0 && (c.date < today || (closedToday && c.date === today)));
    const v = done(vix).at(-1), s = done(spy); if (!v || s.length < 2) return;
    if (!(v.close >= 5 && v.close <= 150)) return; // 역대 VIX 종가는 9~83 — 범위 밖이면 다른 시세가 섞인 것으로 보고(fail-closed) 단계를 바꾸지 않는다
    const last = s.at(-1), stale = v.date !== last.date; // VIX 와 S&P500 ETF 의 마지막 세션 날짜가 다르면(어느 쪽이든 결측·지연) 표시만 갱신하고 단계는 바꾸지 않는다(fail-closed · 데이터 기준 시각 표시 CAP-06)
    let hi = s[0]; for (const c of s.slice(0, -1)) if (c.close >= hi.close) hi = c; // 마지막 봉 전까지의 최고점(날짜 포함)
    let changed = f.vix !== v.close || f.asOf !== v.date || Boolean(f.stale) !== stale;
    f.vix = v.close; f.asOf = v.date; f.stale = stale;
    const atHigh = last.close > hi.close; // 새 최고점 날은 에피소드 밖 — 해제만 하고 그날은 단계를 켜지 않는다(해제→재점화 반복 방지 · 재검증 2026-11-18)
    if (atHigh) { if (f.step > 0) { f.log.push({ at: iso(), event: 'reset', date: last.date, reason: `S&P500 ETF 최고가 경신(${last.date} ${last.close}) → 단계 해제 · 급락 대비 현금 다시 채움` }); f.step = 0; f.used = []; } }
    if (last.close >= hi.close) hi = last; // 같은 값이면 최근 날짜를 최고점으로 적는다(새 최고점 판정은 '넘었을 때'만)
    if (!f.high || f.high.date !== hi.date || f.high.close !== hi.close) { f.high = { date: hi.date, close: hi.close }; changed = true; }
    for (let k = 1; k <= FEAR_STEPS.length; k++) { if (stale || atHigh || !(fearReservePct() > 0) || f.used.includes(k) || v.close < FEAR_STEPS[k - 1]) continue; f.used.push(k); f.step = f.used.length; f.log.push({ at: iso(), event: 'step', step: f.step, date: v.date, vix: v.close, reason: `VIX ${v.date} 종가 ${v.close} ≥ ${FEAR_STEPS[k - 1]} → 급락 대비 현금 1/3을 지수 ETF에` }); changed = true; }
    if (changed) { f.log = f.log.slice(-30); persist(); }
  }
  const fearInfo = () => { const f = ledger.fear || null; return { steps: FEAR_STEPS, reservePct: fearReservePct(), step: f?.step || 0, pp: fearPp(), vix: f?.vix ?? null, asOf: f?.asOf ?? null, stale: Boolean(f?.stale), high: f?.high || null, log: (f?.log || []).slice(-5) }; };
  /** 끝난 세션의 봉만 고르는 조건(결정 60 · checkFear 와 같은 기준): 미국(지수 포함)은 뉴욕 날짜가 오늘 전인 봉, 오늘 봉은 마감 20분 뒤부터. 국내는 KST 날짜가 오늘 전, 오늘 봉은 마감(15:30) 20분 뒤부터. */
  function doneFilter(market) {
    const today = market === 'KR' ? todayYmd() : nyDate(iso()), mk = marketOpen(new Date(now()), market), closedToday = !mk.open && Boolean(mk.closeAt) && now() >= Date.parse(mk.closeAt) + 20 * 60e3;
    return c => Boolean(c) && c.close > 0 && (c.date < today || (closedToday && c.date === today));
  }
  const bad = m => Object.assign(new Error(m), { status: 400 });
  const hypCode = h => String(h.symbol).split('.')[0].toUpperCase();
  /** 가설의 체결 흐름(결정 60): 가설을 연 뒤(같은 종목의 다음 가설이 열리기 전까지) 그 종목의 체결(일부 체결 뒤 소멸 포함)을 산 것·판 것으로 나눠 더한다. 깨짐 뒤 정리 매도도 그 가설 몫이다. */
  function hypFlows(h) {
    const code = hypCode(h), next = ledger.hypotheses.filter(x => x !== h && hypCode(x) === code && x.openedAt > h.openedAt).map(x => x.openedAt).sort()[0] || null;
    const mine = ledger.orders.filter(o => o.symbol === code && (o.filledQty || 0) > 0 && o.at >= h.openedAt && (!next || o.at < next)), px = o => o.avgPrice || o.price;
    const buys = mine.filter(o => o.side === 'BUY'), sells = mine.filter(o => o.side === 'SELL');
    const boughtQty = buys.reduce((a, o) => a + o.filledQty, 0), buyCost = buys.reduce((a, o) => a + o.filledQty * px(o), 0), soldQty = sells.reduce((a, o) => a + o.filledQty, 0), sellProceeds = sells.reduce((a, o) => a + o.filledQty * px(o), 0);
    return { code, boughtQty, buyCost, soldQty, sellProceeds, entryPrice: boughtQty ? buyCost / boughtQty : null, exitPrice: soldQty ? sellProceeds / soldQty : null, lastSell: sells.at(-1) || null };
  }
  /** 현금흐름 수익: (판 돈 + 지금 보유 × 가격) ÷ 산 돈 − 1. 보유가 있는데 가격을 모르거나 보유를 모르면 null. */
  const flowReturn = (f, held, price) => (f.buyCost > 0 && held !== null && held !== undefined && (held === 0 || price > 0) ? (f.sellProceeds + (held ? held * price : 0)) / f.buyCost - 1 : null);
  // 자동 깨짐 조건(결정 60): 사람이 적은 breakIf 글과 별도로, 기계가 끝난 세션 종가로 확인하는 조건. 종류는 셋뿐이고 모르는 종류·종목 형식은 받지 않는다.
  const STOP_INDEX = new Set(['^VIX', '^GSPC', '^NDX', '^IXIC', '^DJI', '^KS11', '^KQ11']);
  function normStops(list) {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list) || list.length > 6) throw bad('자동 제외 조건은 6개까지의 목록이어야 합니다.');
    const symOk = s => /^\d{6}$/.test(s) || US_RE.test(s) || STOP_INDEX.has(s);
    return list.map((x, i) => {
      const k = x?.kind, at = `${i + 1}번째 조건`;
      if (k === 'selfReturn') { const le = Number(x.le); if (!(Number.isFinite(le) && le <= -1 && le >= -95)) throw bad(`${at}: 이 종목 수익 한도(le)는 −1~−95(%)입니다.`); return { kind: k, le }; }
      if (k !== 'close' && k !== 'recoverHigh') throw bad(`${at}: 모르는 종류(${String(k).slice(0, 20)}) — selfReturn · close · recoverHigh 만 받습니다.`);
      const sym = String(x.symbol || '').trim().toUpperCase(); if (!symOk(sym)) throw bad(`${at}: 종목 코드(${String(x.symbol).slice(0, 12)})를 쓸 수 없습니다(국내 6자리 · 미국 티커 · ${[...STOP_INDEX].join('·')}).`);
      if (k === 'close') { const hasB = x.below !== undefined && x.below !== null, hasA = x.atOrAbove !== undefined && x.atOrAbove !== null; if (hasB === hasA) throw bad(`${at}: below 와 atOrAbove 중 하나만 적습니다.`); const v = Number(hasB ? x.below : x.atOrAbove); if (!(Number.isFinite(v) && v > 0)) throw bad(`${at}: 기준값은 양수입니다.`); return hasB ? { kind: k, symbol: sym, below: v } : { kind: k, symbol: sym, atOrAbove: v }; }
      const days = Number(x.days); if (!(Number.isInteger(days) && days >= 5 && days <= 250)) throw bad(`${at}: days 는 5~250 정수입니다.`); return { kind: k, symbol: sym, days };
    });
  }
  const stopLabel = s => (s.kind === 'selfReturn' ? `이 종목 수익 ${s.le}% 이하` : s.kind === 'close' ? `${s.symbol} 종가 ${s.below !== undefined ? `${s.below} 아래` : `${s.atOrAbove} 이상`}` : `${s.symbol} 종가가 직전 ${s.days}거래일 고점 회복`);
  let stopsAt = 0;
  /** 자동 깨짐(결정 60): 열린 가설의 stops 를 끝난 세션 종가로 본다. 하나라도 맞으면 'broken'(자동)으로 닫고 기록한다 → 열린 가설 목록이 바뀌어 계획 버전이 바뀌고, 다음 열린 장의 재조정이 정리 매도한다(mergedHyp exit).
   *  fail-closed: 시세를 못 읽음 · 마지막 끝난 봉이 5일보다 오래됨 · 가설을 연 날 전의 봉 · VIX 값이 5~150 밖 → 아무것도 바꾸지 않는다. 10분에 한 번만 본다(force 면 바로). */
  async function checkHypStops({ force = false } = {}) {
    const list = openHyp().filter(h => Array.isArray(h.stops) && h.stops.length); if (!list.length) return [];
    if (!force && now() - stopsAt < 10 * 60e3) return []; stopsAt = now();
    const cache = new Map(), series = async sym => { if (!cache.has(sym)) { let c = null; try { c = ((await readMarket(sym, '1y')).candles || []).filter(doneFilter(marketOf(sym))); } catch { c = null; } cache.set(sym, c); } return cache.get(sym); };
    const fired = [];
    for (const h of list) {
      const code = hypCode(h);
      for (const s of h.stops) {
        const sym = s.kind === 'selfReturn' ? code : s.symbol, c = await series(sym); if (!c?.length) continue;
        const last = c.at(-1), kr = marketOf(sym) === 'KR', today = kr ? todayYmd() : nyDate(iso()), opened = (kr ? kstDate : nyDate)(h.openedAt);
        if (last.date < shiftDays(today, -5) || last.date < opened) continue;
        if (sym === '^VIX' && !(last.close >= 5 && last.close <= 150)) continue;
        let hit = false, value = null;
        if (s.kind === 'selfReturn') { const f = hypFlows(h), r = flowReturn(f, Math.max(0, f.boughtQty - f.soldQty), last.close); if (r === null) continue; value = Math.round(r * 1e4) / 100; hit = value <= s.le; }
        else if (s.kind === 'close') hit = s.below !== undefined ? last.close < s.below : last.close >= s.atOrAbove;
        else { const prev = c.slice(-1 - s.days, -1); if (prev.length < s.days) continue; hit = last.close >= Math.max(...prev.map(x => x.close)); }
        if (!hit) continue;
        h.status = 'broken'; h.closedAt = iso();
        h.closeNote = `자동 제외: ${stopLabel(s)} (${last.date} ${s.kind === 'selfReturn' ? `이 종목 수익 ${value}% · ${code} 종가 ${last.close}` : `${sym} 종가 ${last.close}`})`;
        h.autoBroken = { at: iso(), rule: s, symbol: sym, date: last.date, close: last.close, ...(value !== null ? { returnPct: value } : {}) };
        ledger.hypLog = [...(ledger.hypLog || []), { at: iso(), id: h.id, symbol: code, event: 'auto-broken', note: h.closeNote }].slice(-100);
        fired.push({ id: h.id, symbol: code, note: h.closeNote }); break;
      }
    }
    if (fired.length) persist();
    return fired;
  }
  const mergedPlan = base => mergedHyp(withIssues(withFear(withTranche(base)))); // 가설은 맨 마지막에: 나눠 사기·공포 예비가 반영된 '실제 투자 비중' 위에 얹어 현금 여유에서 먼저 채운다(결정 57 · 2026-11-23)
  /** 열린 가설을 계획에 얹는다(결정 57 · 2026-11-23 · 현금 먼저): 가설 종목은 정한 한도(%)로. 투자 비중 합 + 가설 합이 (100 − 현금 최소 비중) 안이면 기본 계획은 그대로(현금 여유에서 산다).
   *  넘치는 만큼만 기본 계획을 같은 비율로 줄인다. 전에는 항상 같은 비율로 줄여 현금이 44% 남아 있어도 핵심 지수를 팔았다(2026-11-23 미리보기: KODEX 200 16주 매도). exit 표시 보유는 비중 0 이라도 계획에 남긴다(전에는 가설이 있으면 빠져 정리 매도가 사라졌다). */
  // 결정 60: 깨짐·종료된 가설 종목은 기본 계획에 없고 열린 가설도 아니면 정리(pct 0 · exit) 항목으로 남긴다 — 전에는 '깨짐'으로 표시해도 계획 밖 보유로 영영 남았다(오른 종목 유지 규칙 때문에 평소 점검은 팔지 않음).
  //   보유하지 않은 종목의 exit 항목은 평가에서 무시된다(evaluate 는 비중 0 인 미보유 계획을 줄로 만들지 않음). 열린 가설은 아래에서 덮어쓴다.
  function hypExits(base) {
    const taken = new Set([...Object.keys(base || {}).map(k => String(k).split('.')[0].toUpperCase()), ...openHyp().map(hypCode)]), out = {};
    for (const h of ledger.hypotheses.filter(x => ['broken', 'closed'].includes(x.status))) { const key = hypCode(h); if (taken.has(key) || out[key]) continue; out[key] = { pct: 0, exit: true, name: h.name, currency: h.currency, hypothesis: h.id }; }
    return out;
  }
  function mergedHyp(base) {
    const hyps = openHyp(), exits = hypExits(base); if (!hyps.length) return Object.keys(exits).length ? { ...(base || {}), ...exits } : base || {};
    const out = { ...exits }; const hypPct = hyps.reduce((a, h) => a + h.capPct, 0), invested = Object.values(base || {}).reduce((a, v) => a + (planPctOf(v) || 0), 0);
    const floor = Number(normalizeRules(rulesNow({})).rules.minCash), room = Math.max(0, 100 - (Number.isFinite(floor) ? floor : 10) - invested);
    const scale = hypPct <= room ? 1 : invested > 0 ? Math.max(0, invested - (hypPct - room)) / invested : 0;
    for (const [k, v] of Object.entries(base || {})) { const pct = (planPctOf(v) || 0) * scale, isExit = Boolean(v && typeof v === 'object' && v.exit); if (pct >= 0.5 || isExit) out[k] = { ...(typeof v === 'object' ? v : {}), pct: Math.round(pct * 10) / 10 }; }
    for (const h of hyps) { const key = String(h.symbol).split('.')[0].toUpperCase(); out[key] = { pct: Math.max(out[key]?.pct || 0, h.capPct), name: h.name, currency: h.currency, hypothesis: h.id }; }
    return out;
  }
  const rulesHash = () => (ledger.prefs ? hash8(JSON.stringify({ r: ledger.prefs.rules, c: ledger.prefs.cadence, s: ledger.prefs.sectorCap })) : null);
  const planVersionNow = () => `${defaultPlanVersion?.() || 'none'}${openHyp().length ? '+H:' + openHyp().map(h => `${h.id}@${h.capPct}`).join(',') : ''}${rulesHash() ? '+R:' + rulesHash() : ''}${activeIssues().some(i => i.factor < 1) ? '+I:' + hash8(activeIssues().filter(i => i.factor < 1).map(i => i.symbol).sort().join(',')) : ''}${raised().length ? '+T:' + hash8(raised().join(',')) : ''}${fearPp() > 0 ? '+F:' + ledger.fear.step : ''}`;


  /** 증권사 주문 목록과 장부를 맞춘다. 주문번호가 없는 'sending/unknown' 건은 종목·방향·수량·가격으로 찾아 번호를 붙인다(재주문 전 필수). */
  async function reconcile() {
    // 오늘 것만 보면 밤에 낸 미국 주문이 자정(KST)을 넘긴 뒤 영영 맞춰지지 않는다. 최근 4일의 끝나지 않은 주문을, 그 주문의 KST 날짜(미국 주문은 뉴욕 날짜도)로 조회한다.
    // '목록에 없음'으로 소멸 처리한 주문도 4일 안엔 다시 본다 — 조회 범위가 모자라 못 본 체결(2026-11-10 NYSE·AMEX 4건)을 스스로 바로잡기 위해서다.
    const healable = o => o.status === 'expired' && !(o.filledQty > 0) && /목록에 없음/.test(o.note || '');
    const mine = ledger.orders.filter(o => (PENDING.includes(o.status) || healable(o)) && now() - Date.parse(o.at) < 4 * 864e5);
    if (!mine.length) return { checked: 0, updated: 0 };
    const dates = [...new Set(mine.flatMap(o => [kstDate(o.at).replace(/-/g, ''), ...(o.market === 'US' ? [nyDate(o.at).replace(/-/g, '')] : [])]))];
    const raw = []; for (const d of dates) raw.push(...await client.orders(d)); // 조회 자체가 실패하면 예외 → 어떤 상태도 바꾸지 않는다(fail-closed)
    const seen = new Set(), broker = raw.filter(x => { const k = `${x.market || ''}:${odnoKey(x.odno)}`; if (!x.odno || seen.has(k)) return false; seen.add(k); return true; });
    // client.orders() 는 미국 목록 조회 실패를 삼키고 국내 목록만 돌려준다(kis-orders.js). 그래서 미국 주문이 "목록에 없다"는 것은 목록에 미국 행이 하나라도 있을 때만 증거다 — 아니면 그대로 두고(fail-closed) 다음 재조회를 기다린다.
    const usProven = raw.some(x => x.market === 'US'), absentProven = o => (o.market || marketOf(o.symbol)) !== 'US' || usProven;
    let updated = 0;
    for (const o of mine) {
      let b = o.odno ? broker.find(x => sameOdno(x.odno, o.odno)) : null;
      if (!b && !o.odno) { b = broker.find(x => x.code === o.symbol && x.side === o.side && x.qty === o.qty && Math.abs((x.price || 0) - o.price) < (o.currency === 'USD' ? 0.011 : 0.5) && !ledger.orders.some(y => y.odno && sameOdno(y.odno, x.odno))); if (b) { o.odno = b.odno; o.orgno = b.orgno; o.note = '재조회로 주문번호를 확인했습니다.'; } }
      // 거래일이 지난 당일 주문: 증권사가 아직 'open'(남은 수량 있음)으로 돌려주거나 목록에 없으면 죽은 주문이다 → 소멸(expired). 체결된 수량은 그대로 둔다. 조회가 성공한 뒤에만 여기 온다(fail-closed).
      const dayOver = tradeDateOf(o) < todayFor(o.market || marketOf(o.symbol));
      if (b) {
        o.filledQty = b.filled; o.remaining = b.remaining; o.avgPrice = b.avgPrice; if (b.reason) o.error = b.reason; o.checkedAt = iso(); updated++;
        if ((b.filled || 0) > 0 && !o.filledAt) o.filledAt = iso(); // 체결을 처음 확인한 시각(한 번만). 기록 체인은 이 KST 날짜의 항목에 체결을 넣는다 — 뉴욕 거래일로 고르면 자정 뒤 미국 체결이 닫힌 항목에 속해 빠진다(paper-chain.js).
        const stillOpen = b.status === 'open' || (b.status === 'partial' && (b.remaining ?? (b.qty - b.filled)) > 0);
        if (dayOver && stillOpen) { o.status = 'expired'; o.expiredAt = iso(); o.note = `장 마감으로 소멸(미체결 ${o.remaining ?? Math.max(0, o.qty - (o.filledQty || 0))}주${(o.filledQty || 0) > 0 ? ` · 체결 ${o.filledQty}주` : ''})`; }
        else { const wasExpired = o.status === 'expired'; o.status = b.status === 'open' ? (o.status === 'cancel_requested' ? 'cancel_requested' : 'sent') : b.status; if (wasExpired && o.status !== 'expired') { o.note = `재조회로 체결을 확인했습니다(앞서 '목록에 없음'으로 소멸 처리한 기록을 바로잡음 ${todayYmd()}).`; delete o.expiredAt; } }
      }
      else if (dayOver && absentProven(o)) { o.status = 'expired'; o.expiredAt = iso(); o.checkedAt = iso(); o.note = `장 마감으로 소멸(증권사 ${tradeDateOf(o)} 주문 목록에 없음 · 미체결 ${o.remaining ?? o.qty}주)`; updated++; }
      // 12-04 API 검토: 그 시장의 주문 목록을 실제로 읽은 조회만 '없음'으로 센다 — 미국 목록 조회가 실패한 채 두 번 지나가면 접수된 주문이 not_found 로 굳어 장부에서 빠졌다.
      else if (['sending', 'unknown'].includes(o.status) && absentProven(o)) {
        // 접수되지 않았다는 것이 확인되기 전까지 재주문하지 않는다: 성공한 조회에서 10분 넘게 떨어진 두 번 모두 없어야 not_found 로 '본다'. 그 뒤에도 그날은 같은 종목에 새 주문을 내지 않는다(BLOCKING).
        o.misses = [...(o.misses || []), now()].slice(-6);
        if (o.misses.length >= 2 && o.misses.at(-1) - o.misses[0] >= 10 * 60e3 && now() - Date.parse(o.at) > 10 * 60e3) { o.status = 'not_found'; o.note = `증권사 주문 목록에 없음(성공한 조회 ${o.misses.length}회, ${Math.round((o.misses.at(-1) - o.misses[0]) / 60e3)}분 간격). 접수되지 않은 것으로 보지만 오늘은 같은 종목에 다시 주문하지 않습니다.`; updated++; }
      }
    }
    persist(); return { checked: mine.length, updated };
  }

  async function fxNow() { try { const d = await readMarket('KRW=X', '1y'); const c = (d.candles || []).filter(x => x.close > 0); return { rate: c.at(-1)?.close ?? null, candles: c.map(x => ({ date: x.date, close: x.close })) }; } catch { return { rate: null, candles: [] }; } }
  /** 평가 시각의 지수 가격(BM4): 비교선 다리(KODEX 200 · SPY)의 마지막 봉. 장중이면 그 시각 가격, 장 뒤면 종가 — 환율(marks.fx)과 같은 성질로 평가점에 적는다. 못 읽으면 null(비교선은 BM3 로). */
  async function idxNow() { const out = {}; for (const [leg, sym] of [['KR', '069500'], ['US', 'SPY']]) { try { const c = ((await readMarket(sym, '3mo')).candles || []).filter(x => x && x.close > 0).at(-1); if (c) out[leg] = { date: c.date, close: c.close }; } catch { } } return Object.keys(out).length ? out : null; }
  /** 미국 매매 정산 보정(결정 19 → 38). 한투 모의계좌는 미국 매매를 원화로 정산하지 않는다: 원화로 사도 예수금을 빼지 않고(2026-11-12 확인: 미국 매수 2,816만원 뒤에도
   *  예수금 그대로, 외화예수금 0), 팔아도 예수금에 넣지 않는다(2026-11-13 확인: 원화 예수금 변화 = 국내 순매도 − 세금·수수료, 같은 밤 미국 순매수 462만 원은 안 잡힘).
   *  그래서 현금 = 원화 예수금 − 미국 순매수금액(장부 체결: 산 금액 − 판 금액, 주문 때 환율). 예전 식(지금 가진 미국 종목의 증권사 매입금액)은 판 종목이 산 값
   *  그대로 돌아온 것으로 처리해 미국 매도 손익이 빠졌다(2026-11-16 기준 약 29만 원 높게). 장부의 순수량이 증권사 보유 수량과 다르면(체결을 놓침) 예전 식으로
   *  돌아가고 fundingBasis 'broker' 로 표시한다. 달러로 샀으면(외화예수금 > 0) 빼지 않는다. */
  function usNetFromLedger() {
    const qty = {}; let krw = 0;
    for (const o of ledger.orders) {
      if ((o.market || marketOf(o.symbol)) !== 'US') continue;
      const q = Number(o.filledQty) || 0; if (!(q > 0)) continue;
      const px = Number(o.avgPrice) || Number(o.price) || 0, fx = Number(o.fx) || 0; if (!(px > 0 && fx > 0)) return null;
      const s = o.side === 'SELL' ? -1 : 1; qty[o.symbol] = (qty[o.symbol] || 0) + s * q; krw += s * q * px * fx;
    }
    return { qty, krw };
  }
  // 미국 잔고 조회가 실패하면 증권사 클라이언트는 미국 보유분을 뺀 잔고를 돌려준다(usError). 그 잔고로 판단하면 가진 미국 종목을 또 사게 되고, 그 잔고로 평가하면 그날 기록이 틀린다.
  // 2026-11-13 15:15 게시분이 미국 5종목 없이 나갔다 → 불완전한 잔고는 '읽지 못함'으로 다룬다(주문 없음 · 평가는 마지막 값 유지).
  async function readBalance() { const b = await client.balance(); if (b?.usError) throw new Error(`미국 잔고를 읽지 못했습니다(${String(b.usError).slice(0, 80)}) · 불완전한 잔고로는 판단·기록하지 않습니다.`); return settleUs(b); }
  function settleUs(b) {
    let funding = 0, basis = null;
    if (!((b.cashUsd || 0) > 0)) {
      const n = usNetFromLedger(), held = {};
      for (const p of b.positions || []) if (p.currency === 'USD' && p.qty > 0) held[p.symbol] = (held[p.symbol] || 0) + p.qty;
      const keys = new Set([...Object.keys(held), ...Object.keys(n?.qty || {}).filter(k => n.qty[k])]);
      const match = !!n && [...keys].every(k => Math.abs((held[k] || 0) - (n.qty[k] || 0)) < 1e-6);
      if (match && Math.round(n.krw) !== 0) { funding = Math.round(n.krw); basis = 'ledger'; }
      else if (!match && (b.stockUsd || 0) > 0 && (b.usCostKrw || 0) > 0) { funding = Math.round(b.usCostKrw); basis = 'broker'; }
    }
    return { ...b, cash: b.cash - funding, total: b.total - funding, cashRawKrw: b.cash, usFundingKrw: funding, fundingBasis: basis };
  }
  function mark(bal, fx, idx = null) { // 하루 한 점: 원화 환산 총자산(국내 + 미국×환율 + 외화예수금×환율 − 정산 전 미국 매수대금)
    const usd = (bal.stockUsd || 0) + (bal.cashUsd || 0), d = todayYmd();
    // 해외 자산이 있는데 환율이 없으면 총자산을 알 수 없다. 새 평가점을 적지 않고 마지막 정상 평가를 '보류' 표시로 돌려준다(환율 장애가 자산 급감으로 기록되지 않게).
    if (usd > 0 && !(fx > 0)) { const last = ledger.marks.at(-1); return { ...(last || { date: d, total: Math.round(bal.total), cash: Math.round(bal.cash), stock: Math.round(bal.stock) }), stale: true, note: '환율 미확인 · 평가 보류' }; }
    const total = bal.total + (fx ? usd * fx : 0);
    const m = { date: d, total: Math.round(total), cash: Math.round(bal.cash), stock: Math.round(bal.stock + (fx ? (bal.stockUsd || 0) * fx : 0)), fx: fx || null, at: iso(), ...(bal.usFundingKrw ? { funding: bal.usFundingKrw } : {}), ...(idx ? { idx } : {}) };
    const i = ledger.marks.findIndex(x => x.date === d); if (i >= 0) ledger.marks[i] = m; else ledger.marks.push(m); if (ledger.marks.length > 800) ledger.marks.splice(0, ledger.marks.length - 800);
    seal(m, bal);
    return m;
  }
  /** 하루 봉인: 오늘 평가점(총자산·현금·주식·정산 전 매수대금·환율)과 보유(종목·수량)·그날 체결을 전날 항목의 해시와 묶어 체인에 넣는다. 같은 날은 교체, 지난 날짜는 다시 쓰지 않고 chainBreaks 에만 적는다.
   *  규칙 본문은 lib/paper-chain.js sealEntry(실계좌 기록과 공용). */
  const seal = (m, bal) => sealEntry(ledger, m, { positions: bal.positions || [], fills: ledger.orders, at: iso() });

  /** 잔고·시세로 오늘 할 일을 정한다. plan 은 {코드|티커: pct | {pct,name}}; 국내 6자리 코드와 미국 티커를 쓴다. */
  // keepWinners(결정 47-C): 공포 단계가 올라간 것만 바뀐 재조정은 오른 종목을 목표로 깎지 않는다(letWinnersRun 유지) — 핵심 지수 매수가 주된 결과이고, 비중이 모자란 종목 매수는 함께 나간다(2026-11-23 보정: "지수 매수만"은 틀린 표현). 되채움(해제)과 계획 변경은 평소 재조정.
  async function decide({ rules, plan, rebalance = false, keepWinners = false, asOf = 'live' }) {
    const R = { ...normalizeRules(rulesNow(rules)).rules, ...(rebalance && !keepWinners ? { letWinnersRun: false } : {}) }, bal = await readBalance(), fx = await fxNow();
    const positions = bal.positions.map(p => ({ symbol: p.symbol, name: p.name, currency: p.currency, market: p.market, exchange: p.exchange || null, valueKrw: p.currency === 'USD' ? (fx.rate ? (p.value || 0) * fx.rate : null) : p.valueKrw, qty: p.qty })).filter(p => Number.isFinite(p.valueKrw));
    const P = {}, skipped = [];
    for (const [k, v] of Object.entries(plan || {})) { const code = String(k).split('.')[0].toUpperCase(), pct = planPctOf(v); const kr = /^\d{6}$/.test(code), us = US_RE.test(code); if ((kr || us) && Number.isFinite(pct) && (pct > 0 || (pct === 0 && v?.exit === true))) P[code] = { pct, name: v?.name || positions.find(p => p.symbol === code)?.name || code, currency: kr ? 'KRW' : 'USD', ...(planDocW()[code]?.role === 'core' && planDocW()[code]?.sector === 'index' ? { capExempt: true } : {}) }; else if (!(kr || us)) skipped.push(k); }
    const syms = [...new Set([...positions.map(p => p.symbol), ...Object.keys(P)])], cs = {}, meta = {}, noData = [];
    for (const s of syms) { try { const d = await readMarket(s, '2y'); cs[s] = (d.candles || []).filter(c => c.close > 0).map(c => ({ date: c.date, open: c.open, close: c.close })); } catch { cs[s] = []; } if (cs[s].length < 30) noData.push(s); const cur = marketOf(s) === 'US' ? 'USD' : 'KRW'; meta[s] = { name: positions.find(p => p.symbol === s)?.name || P[s]?.name || s, currency: cur, market: cur === 'USD' ? 'US' : 'KR' }; }
    // 결정 75(2026-12-02): 자동 실행(급함 제외)은 '끝난 세션 종가'로 비중을 판단한다 — 화면 ⓘ·프리셋·"규칙대로였다면" 백테스트와 같은 시점(지난 종가로 판단 → 다음 거래일 시가 체결). 끝난 봉이 없는 종목만 현재가.
    if (asOf === 'close') for (const p of positions) { const done = (cs[p.symbol] || []).filter(doneFilter(marketOf(p.symbol))).at(-1); if (done && p.qty > 0 && (p.currency !== 'USD' || fx.rate > 0)) { p.valueKrw = p.qty * done.close * (p.currency === 'USD' ? fx.rate : 1); p.closeDate = done.date; p.closePx = done.close; } }
    const today = todayYmd(), engine = buildEngine(cs, meta, fx.candles, { from: shiftDays(today, -400) });
    // 위성 종목에는 200일선 규칙을 쓰지 않는다(결정 28): 살 이유는 근거 카드(성장·가치)이고, 싸진 종목은 대개 200일선 아래라 가치 기준·15% 하락 추가 매수와 부딪힌다.
    // 핵심 지수에도 쓰지 않는다(결정 47 · 사전 등록 PREREG-B): 공포 예비 현금 규칙(결정 46)과 200일선은 VIX≥30 구간에서 정면 충돌(지수 전량 매도 vs 지수 매수). 1990~2026 시장 4곳에서 200일선 변형 4개(추세만 · 추세+공포 우선 · 반추세 · 반추세+공포 우선)가 모두 채택 규칙(공포 사다리만)에 뒤졌다 — 10년 창에서 이김 0~54%(기준 70%), 추세만은 연 −1.6~−5.2%p(낙폭은 작음). 계획 밖 종목에는 그대로 적용(가설은 결정 60 으로 제외).
    // 결정 60(2026-11-24): ① 열린 가설 종목에도 쓰지 않는다 — 가설은 자기 깨짐 조건(stops · 수동 breakIf)으로만 닫는다. 2026-11-23 밤 SPXU 가 23:52 KST 에 사고 00:26 에 200일선으로 팔렸다(34분 왕복).
    //   ② 남은 적용 대상(계획 밖 보유)은 '끝난 세션 종가'로만 판정한다(규칙 문구가 종가 · 장중 미완성 봉으로 보면 같은 날 위·아래를 오간다). 끝난 봉을 못 찾으면 적용하지 않는다(그날은 바꾸지 않음).
    const hypSyms = new Set(openHyp().map(h => String(h.symbol).split('.')[0].toUpperCase())), usDone = doneFilter('US');
    const risk = Object.fromEntries(syms.map(s => {
      const r = engine.riskAt(s, today); if (!r) return [s, r];
      if (['satellite', 'core'].includes(planDocW()[s]?.role) || hypSyms.has(s)) return [s, { ...r, trendApplies: false }];
      if (!r.ok || meta[s]?.market !== 'US') return [s, r];
      const d = (cs[s] || []).filter(usDone).at(-1)?.date || null, rd = d ? engine.riskAt(s, d) : null, above200 = rd?.ok ? rd.above200 ?? null : null;
      return [s, { ...r, above200, trendApplies: above200 !== null, trendAsOf: d }];
    })), portVar = h => engine.portVarAt(h, today);
    // 30일 매매 횟수: 보통 주문은 건마다, 재조정 묶음(계획 변경·첫 운용)은 묶음 하나를 1회로 센다(그렇지 않으면 17종목 계획은 상한 8회에 막혀 영영 못 맞춘다).
    const trades30 = activity30().decisions;
    const e = evaluate({ positions, cashKrw: bal.cash, rules: R, plan: P, risk, portVar, trades30 });
    const m = mark(bal, fx.rate, await idxNow());
    // 기준선: 처음 운용을 정한 날의 계획·규칙·총자산을 고정해 둔다. 뒤에 규칙·계획을 바꿔도 "바꾸지 않았다면"을 시뮬 엔진으로 계속 추적할 수 있다.
    // benchmark: 그 계획의 국가 비중·현금 비중으로 고정한 비교선 정의(KODEX 200·S&P500 ETF·현금). 뒤에 계획이 바뀌어도 헤드라인 '지수 대비'는 이 정의로만 잰다.
    if (!ledger.baseline) ledger.baseline = { at: iso(), from: today, capitalKrw: m.total, plan: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, { pct: v.pct, name: v.name, currency: v.currency }])), rules: { ...R, letWinnersRun: true }, planVersion: planVersionNow(), benchmark: benchmarkDefinition(P) };
    persist();
    const fxMissing = !(fx.rate > 0) && (bal.positions.some(p => p.currency === 'USD') || (bal.cashUsd || 0) > 0 || Object.values(P).some(v => v.currency === 'USD'));
    return { rules: R, plan: P, skipped, noData, bal, fx: fx.rate, positions, e, risk, portVar, trades30, mark: m, fxMissing, basis: asOf };
  }

  /** 보내지 않고 할 일마다 통과/차단 이유를 돌려준다. */
  async function preview({ rules, plan, rebalance = false, keepWinners = false, asOf = 'live' } = {}) {
    const planUsed = usable(plan) ? { plan: mergedPlan(plan), source: 'request' } : { plan: mergedPlan(usable(defaultPlan()) || {}), source: 'default' };
    const d = await decide({ rules, plan: planUsed.plan, rebalance, keepWinners, asOf }), markets = { KR: marketOpen(new Date(now()), 'KR'), US: marketOpen(new Date(now()), 'US') };
    try { await reconcile(); } catch (e) { /* 재조회 실패는 아래에서 미확인 주문으로 막힌다 */ }
    const items = []; let settling = d.bal.cash; const view = d.positions.map(p => ({ ...p }));
    for (const a of d.e.actions) {
      const side = a.kind === 'reduce' ? 'SELL' : 'BUY', market = marketOf(a.symbol), mk = markets[market], usd = market === 'US';
      const item = { symbol: a.symbol, name: a.name, market, currency: usd ? 'USD' : 'KRW', side, amountKrw: Math.round(a.amountKrw), why: (a.why || [])[0] || (side === 'SELL' ? '목표 비중보다 많음' : '목표 비중보다 적음'), qty: null, price: null, ok: false, blocks: [], warnings: [] };
      items.push(item);
      if (ledger.killSwitch) item.blocks.push('전체 정지가 켜져 있습니다.');
      if (d.fxMissing) { item.blocks.push('달러 환율을 읽지 못해 총자산·비중을 알 수 없어 주문하지 않습니다.'); continue; }
      if (!mk.open) item.blocks.push(mk.reason);
      // 위성 추가 매수 금지: 포트폴리오가 비교선보다 5%p 넘게 뒤처져 있으면 개별 종목을 더 사지 않는다(지수·매도는 그대로).
      if (side === 'BUY' && planDocW()[a.symbol]?.role === 'satellite' && lastBench?.diffPp != null && lastBench.diffPp <= -5) item.blocks.push(`개별 종목 추가 매수 금지: 지수 대비 ${lastBench.diffPp}%p (기준 −5%p)`);
      const iss = side === 'BUY' ? issueOf(a.symbol) : null; if (iss?.noAdd) item.blocks.push(`이슈 대응: 추가 매수 정지(${iss.level === 'urgent' ? '긴급' : '주의'} · ${iss.reason} · ${String(iss.until).slice(0, 10)}까지)`);
      if (usd && !(d.fx > 0)) { item.blocks.push('달러 환율을 읽지 못해 미국 주문을 내지 않습니다.'); continue; }
      const pend = openToday(a.symbol); if (pend) item.blocks.push(pend.status === 'not_found' ? `${a.name}에 접수 여부를 확인하지 못한 주문이 있어 오늘은 다시 내지 않습니다.` : `${a.name}에 끝나지 않은 주문이 있습니다(${pend.status}${pend.odno ? ' · ' + pend.odno : ''}).`);
      let px; try { px = await client.price(a.symbol); } catch (e) { item.blocks.push(`현재가를 받지 못해 주문하지 않습니다 (${e.message})`); continue; }
      const fx = usd ? d.fx : 1; item.price = marketableLimit(px.price, side, market, L.limitBufferPct ?? 0.5); item.lastPrice = px.price; item.exchange = px.exchange || null; item.fx = usd ? d.fx : null;
      const held = d.positions.find(p => p.symbol === a.symbol);
      let qty = Math.floor(item.amountKrw / (item.price * fx)); if (side === 'SELL') qty = Math.min(qty, held?.qty || 0);
      // 정리 대상(계획 pct 0 · exit)은 전량 판다 — 금액 내림 때문에 1주가 남지 않게(결정 25). 매수가 1회 한도를 넘으면 막지 않고 한도만큼만 산다(나머지는 다음 점검 때).
      if (side === 'SELL' && d.plan[a.symbol]?.pct === 0 && held?.qty > 0) qty = held.qty;
      if (side === 'BUY' && L.maxOrderKrw > 0 && qty * item.price * fx > L.maxOrderKrw) { const cap = Math.floor(L.maxOrderKrw / (item.price * fx)); if (cap > 0) { item.warnings.push(`1회 한도에 맞춰 ${qty}주 → ${cap}주`); qty = cap; } }
      if (!(qty > 0)) { item.blocks.push(side === 'SELL' ? '팔 수량이 없습니다.' : '1주 미만이라 주문하지 않습니다.'); continue; }
      item.qty = qty; item.amountKrw = Math.round(qty * item.price * fx);
      // 결정 75: 지난 종가로 판단한 실행은 매매 전 확인·보유 갱신도 같은 종가 금액으로 한다(주문·장부는 현재가 금액). 그렇지 않으면 전량 매도가 "보유 금액보다 많이 팔 수 없습니다"에 걸린다(종가 < 현재가일 때).
      const chkKrw = d.basis === 'close' && held?.closePx > 0 ? Math.round(qty * held.closePx * fx) : item.amountKrw;
      const order = { symbol: a.symbol, name: a.name, currency: item.currency, side, amountKrw: chkKrw };
      // 2026-11-29(fss-8): 묶음(재조정)도 30일 매매 상한을 지킨다. 묶음 전체가 1회라 묶음 안 주문끼리는 세지 않고(지금까지 + 1), 상한을 이미 채웠으면 묶음 전체가 막힌다(정기 점검·계획 변경 모두).
      // 예외 하나: 규칙 한도를 크게 넘은 급한 상태(e.urgent)에서 위험을 줄이는 매도. 막지 않되 '상한 예외'로 표시하고 주문·실행 기록에 남긴다(capException).
      const chk = preTradeCheck({ positions: view, cashKrw: settling, rules: d.rules, plan: d.plan, portVar: d.portVar, trades30: rebalance ? d.trades30 : d.trades30 + items.filter(i => i.ok).length }, order, d.risk[a.symbol]);
      if (chk.error) item.blocks.push(chk.error); else for (const f of chk.failed) { if (f.id === 'maxTrades30' && side === 'SELL' && d.e.urgent) { item.capException = true; item.warnings.push(`30일 매매 상한 예외: 규칙 한도를 넘어 줄이는 매도(${f.detail})`); continue; } item.blocks.push(`${f.label}: ${f.detail}`); }
      item.unknownChecks = (chk.unknown || []).map(u => u.label);
      // 하루 한도·중복은 이 주문의 시장·거래일(국내 KST, 미국 뉴욕)로 센다. 장부 주문마다 시장·거래일·상태를 붙여 보내고 묶는 일은 order-guard 가 한다.
      const g = checkOrder({ symbol: a.symbol, side, qty, limitPrice: item.price, currency: item.currency, at: iso(), mode: 'paper', market, tradeDate: todayFor(market), capExempt: Boolean(d.plan[a.symbol]?.capExempt) }, {
        limits: L, fx: d.fx, equityKrw: d.e.total, positions: d.positions.map(p => ({ symbol: p.symbol, qty: p.qty, valueKrw: p.valueKrw })), killSwitch: ledger.killSwitch, lastPrice: px.price, halted: px.halted,
        limitUp: px.upper > 0 && px.price >= px.upper, limitDown: px.lower > 0 && px.price <= px.lower, marketOpenAt: mk.openAt,
        todayOrders: ledger.orders.filter(o => !DEAD.includes(o.status) && now() - Date.parse(o.at) < 3 * 864e5).map(o => ({ key: o.key, amountKrw: o.amountKrw, filledKrw: (o.filledQty || 0) > 0 ? Math.round(o.filledQty * (o.avgPrice || o.price || 0) * (o.currency === 'USD' ? (o.fx || 0) : 1)) : 0, at: o.at, status: o.status, market: o.market || marketOf(o.symbol), tradeDate: tradeDateOf(o) }))
      });
      item.key = g.key; item.blocks.push(...g.blocks); item.warnings.push(...g.warnings);
      if (side === 'BUY') { try { const bp = await client.buyingPower(a.symbol, item.price); const can = bp.cashQty ?? bp.maxQty; if (can !== null && can < qty) item.blocks.push(`주문 가능 수량 ${can}주 < ${qty}주 (예수금 기준)`); } catch (e) { item.blocks.push(`주문 가능 수량을 확인하지 못해 주문하지 않습니다 (${e.message})`); } }
      item.ok = item.blocks.length === 0;
      if (item.ok) { settling += side === 'SELL' ? item.amountKrw : -item.amountKrw; /* 현금은 실제 주문 금액(현재가)으로 — 12-04 API 검토: 종가 금액으로 빼면 뒤 주문의 현금 확인이 실제보다 넉넉해진다 */ const vp = view.find(p => p.symbol === a.symbol); if (vp) vp.valueKrw = Math.max(0, vp.valueKrw + (side === 'SELL' ? -chkKrw : chkKrw)); else view.push({ symbol: a.symbol, name: a.name, currency: item.currency, valueKrw: chkKrw }); }
    }
    return { version: PAPER_LIVE_VERSION, at: iso(), account: client.settings().accountMasked, markets, market: markets.KR, killSwitch: ledger.killSwitch, limits: L, fx: d.fx, fxMissing: d.fxMissing, planSource: planUsed.source, planSize: Object.keys(d.plan).length, rebalance, basis: d.basis,
      balance: { cash: d.bal.cash, cashRawKrw: d.bal.cashRawKrw, usFundingKrw: d.bal.usFundingKrw, fundingBasis: d.bal.fundingBasis || null, cashUsd: d.bal.cashUsd, total: d.mark.total, totalKrwOnly: d.bal.total, stock: d.mark.stock, positions: d.positions, usError: d.bal.usError || null },
      evaluation: { urgent: d.e.urgent, okCount: d.e.okCount, known: d.e.known, checks: d.e.checks, actions: d.e.actions.length, total: d.e.total }, items, skipped: d.skipped, noData: d.noData, trades30: d.trades30, mark: d.mark };
  }

  /** 통과한 주문만 순서대로 보낸다. 보내기 전에 장부에 'sending' 으로 먼저 적고, 응답을 못 받으면 'unknown' 으로 남겨 다음 재조회가 번호를 찾게 한다. */
  async function run({ rules, plan, dryRun = false, rebalance = false, keepWinners = false, asOf = 'live' } = {}) {
    if (rebalance && !dryRun) await cancelOpen(); // 재조정은 새 목표로 다시 내므로 열린 주문을 먼저 거둔다
    const pv = await preview({ rules, plan, rebalance, keepWinners, asOf }); const batch = rebalance ? `RB-${todayYmd()}-${Date.now().toString(36)}` : null;
    if (dryRun) return { ...pv, dryRun: true, sent: [] };
    if (ledger.killSwitch) return { ...pv, sent: [], note: '전체 정지가 켜져 있어 주문하지 않았습니다.' };
    const sent = [];
    for (const it of pv.items.filter(i => i.ok)) {
      if (openToday(it.symbol)) continue; // 같은 실행 안에서 두 번 나가지 않게
      const rec = { key: it.key, at: iso(), symbol: it.symbol, name: it.name, market: it.market, currency: it.currency, exchange: it.exchange || null, side: it.side, qty: it.qty, price: it.price, refPrice: it.lastPrice || null, fx: it.fx || null, amountKrw: it.amountKrw, why: it.why, batch, ...(it.capException ? { capException: true } : {}), status: 'sending', odno: null, orgno: '', filledQty: 0, remaining: it.qty }; // refPrice: 계산 시점 현재가(체결 품질용 · 2026-11-23)
      ledger.orders.push(rec); persist();
      try { const r = await client.place({ code: it.symbol, side: it.side, qty: it.qty, price: it.price, exchange: it.exchange || null }); rec.odno = r.odno; rec.orgno = r.orgno; rec.exchange = r.exchange || rec.exchange; rec.status = r.odno ? 'sent' : 'unknown'; rec.brokerMsg = r.msg || ''; }
      catch (e) { rec.status = e.code === 'network' ? 'unknown' : 'rejected'; rec.error = e.message; }
      persist(); sent.push(rec);
    }
    // 차단 이유 요약 키에는 주문 번호를 남기지 않는다("(sent · 0000012345)" → "(sent)"): 이 요약이 공개 스냅샷(runs)으로 나간다.
    const blockedReasons = {}; for (const i of pv.items.filter(i => !i.ok)) { const k = String(i.blocks[0] || '기타').replace(/\(\d{1,2}:\d{2}[^)]*\)/g, '').split(':')[0].replace(/\s·\s[^)]*\)/, ')').slice(0, 40); blockedReasons[k] = (blockedReasons[k] || 0) + 1; }
    ledger.runs.push({ at: iso(), blockedReasons, actions: pv.items.length, sent: sent.filter(r => r.status === 'sent').length, rejected: sent.filter(r => r.status === 'rejected').length, unknown: sent.filter(r => r.status === 'unknown').length, blocked: pv.items.filter(i => !i.ok).length, planSource: pv.planSource, rebalance, batch, basis: pv.basis, capExceptions: pv.items.filter(i => i.ok && i.capException).length });
    if (ledger.runs.length > 200) ledger.runs.splice(0, ledger.runs.length - 200);
    persist();
    try { await reconcile(); } catch { /* 다음 status 에서 다시 맞춘다 */ }
    return { ...pv, dryRun: false, sent: sent.map(r => ({ ...r })), note: pv.items.length && !pv.items.some(i => i.ok) ? '통과한 주문이 없습니다.' : undefined };
  }

  async function cancelOpen() {
    try { await reconcile(); } catch { }
    const open = ledger.orders.filter(o => ['sent', 'partial'].includes(o.status) && o.odno && (o.remaining ?? o.qty) > 0), out = [];
    for (const o of open) { try { await client.cancel({ odno: o.odno, orgno: o.orgno, code: o.symbol, exchange: o.exchange || null, market: o.market || null }); o.status = 'cancel_requested'; o.cancelAt = iso(); out.push({ odno: o.odno, ok: true }); } catch (e) { out.push({ odno: o.odno, ok: false, error: e.message }); } }
    persist(); try { await reconcile(); } catch { }
    return out;
  }
  async function kill(on) { ledger.killSwitch = Boolean(on); ledger.killAt = iso(); persist(); const cancelled = on ? await cancelOpen() : []; return { killSwitch: ledger.killSwitch, cancelled }; }


  /**
   * 자동 실행(서버가 주기적으로 부른다). 시장마다 하루 한 번만 보내며, 보내는 날은 ① 그 주 첫 점검일(주간 점검 · 지난 종가로 판단, 결정 75) ② 규칙이 '급함'이라 할 때(현재가로 바로)
   * ③ 기본 계획 버전이 바뀐 뒤 그 시장에서 아직 안 보냈을 때 ④ 그 시장에 아직 체결이 하나도 없을 때. 그 밖의 날은 점검만 하고(1시간에 한 번) 보내지 않는다.
   * 기본 규칙(C3)과 기본 계획(data/paper-plan.json)만 쓴다. 반환 {ran, market, reason, sent, blocked} 또는 {ran:false}.
   */
  async function autoRun() {
    try { await checkFear(); } catch { } // 공포 단계는 화면(status)뿐 아니라 자동 루프에서도 갱신한다 — 공개 동의(C6)가 없으면 status 가 불리지 않는다(재검증 2026-11-18)
    try { await checkHypStops(); } catch { } // 가설 자동 깨짐(결정 60): 깨지면 열린 가설 목록이 바뀌어 아래 계획 버전이 달라지고 같은 실행에서 정리 재조정으로 이어진다
    const t = new Date(now()), ver = planVersionNow(), cadence = ledger.prefs?.cadence || 'weekly';
    for (const market of ['KR', 'US']) {
      const mk = marketOpen(t, market); if (!mk.open) continue;
      // 장 시작 직후 안전 구간(주문 점검이 막는 시간)에는 그날 기회를 쓰지 않고 기다린다. 2026-11-13 미국 장: 23:31:52 에 돌아 전부 막히고 그날 다시 보지 않았다(결정 35).
      if (mk.openAt && L.minutesAfterOpen > 0) { const m = (now() - Date.parse(mk.openAt)) / 60000; if (m >= 0 && m < L.minutesAfterOpen) continue; }
      const key = `${market}:${todayFor(market)}`; if (ledger.auto[key]) continue;
      const chk = ledger.autoChecked?.[key]; if (chk && (typeof chk === 'number' ? now() - chk < 55 * 60e3 : chk.ver === ver && now() - chk.at < 55 * 60e3)) continue; // 계획·규칙이 바뀌면 바로 다시 본다
      const pv = await preview({});
      // 결정 75: 주간 점검은 그 주(월~일 · 그 시장의 거래일 기준) 첫 점검일에 한다 — 어떤 이유로든 그 주에 이미 보냈으면 끝(월간과 같은 셈). 판단은 지난 종가(asOf 'close'), 주문은 지금(개장 5분 뒤). 전에는 금요일 09:06 현재가로 판단해 ⓘ·백테스트("금요일 종가 → 다음 거래일 시가")와 달랐다.
      const weekOf = ymd => { const d = new Date(Date.parse(`${ymd}T00:00:00Z`)); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10); };
      const weekly = cadence === 'weekly' && !Object.keys(ledger.auto).some(k => k.startsWith(`${market}:`) && weekOf(k.slice(market.length + 1)) === weekOf(todayFor(market)) && ledger.auto[k]?.applied !== false); // 12-04 API 검토: 한도·시간 문제로 전부 막힌 날(applied:false)은 '그 주에 보냄'으로 세지 않는다 — 아니면 그 주 점검이 사라진다
      const planChanged = Boolean(ver) && ledger.planVersion[market] !== ver, never = !ledger.orders.some(o => o.market === market && ['filled', 'partial', 'sent', 'expired'].includes(o.status));
      // 전환 잔여: 계획은 집행으로 적혔지만 정리(exit) 종목이 아직 남아 있다(지정가 미체결 등). 평소 점검은 오른 종목을 그대로 두므로(letWinnersRun) 정리 종목이 영영 남는다 → 다음 거래일에 재조정으로 다시 낸다. 계획 버전·시장마다 3번까지.
      const resKey = `${market}:${ver}`;
      const hypOut = hypExits(usable(defaultPlan()) || {}); // 결정 60: 깨짐·종료 가설의 남은 보유도 정리 잔여로 센다
      const leftN = planChanged || never ? 0 : (pv.balance?.positions || []).filter(p => p.market === market && p.qty > 0 && (planDocW()[p.symbol]?.exit || planDocW()[p.symbol]?.role === 'exit' || hypOut[p.symbol])).length;
      const residual = leftN > 0 && (ledger.residual?.[resKey] || 0) < 3;
      const monthKey = `${market}:${todayFor(market).slice(0, 7)}`; // 12-04 API 검토: 자동 실행 키는 그 시장의 거래일이므로 월도 같은 기준으로(KST 월이면 뉴욕 11-30 세션이 12월로 셈)
      const monthly = cadence === 'monthly' && !Object.keys(ledger.auto).some(k => k.startsWith(monthKey)); // 그 달에 어떤 이유로든 한 번 보냈으면 월간 점검은 끝
      const scheduled = cadence === 'weekly' ? (weekly ? '주간 점검(지난 종가 기준)' : null) : cadence === 'monthly' ? (monthly ? '월간 점검' : null) : null;
      // 공포 단계만 올라간 변경(+F:n 만 다름 · n 증가): 예비 현금을 넣는 재조정 — 오른 종목은 깎지 않고, 비중이 모자란 종목은 함께 산다(결정 47-C · 2026-11-23 문구 보정). 해제(n 감소)와 다른 변경은 평소 재조정.
      const stripF = v => String(v || '').replace(/\+F:\d+$/, ''), fStep = v => Number((String(v || '').match(/\+F:(\d+)$/) || [])[1] || 0), prevVer = ledger.planVersion[market];
      const fearOnly = planChanged && Boolean(prevVer) && stripF(prevVer) === stripF(ver) && fStep(ver) > fStep(prevVer);
      const reason = pv.evaluation.urgent ? '규칙상 급함' : fearOnly ? `공포 ${fStep(ver)}단계(예비 현금 투입 · 오른 종목 유지)` : planChanged ? `계획 변경(${ver.slice(0, 60)})` : never ? '첫 운용' : residual ? '전환 잔여(정리 종목 남음)' : scheduled;
      if (!reason) { ledger.autoChecked = { ...(ledger.autoChecked || {}), [key]: { at: now(), ver } }; persist(); continue; }
      const rebalance = Boolean(planChanged || never || residual), basis = pv.evaluation.urgent ? 'live' : 'close'; // 급함만 현재가로 바로, 나머지는 지난 종가로 판단(결정 75)
      const r = await run({ rebalance, keepWinners: fearOnly, asOf: basis }); if (residual) ledger.residual = { ...(ledger.residual || {}), [resKey]: (ledger.residual?.[resKey] || 0) + 1 };
      const sentN = r.sent.filter(x => !['rejected', 'unknown'].includes(x.status)).length, mine = r.items.filter(i => i.market === market), blockedItems = mine.filter(i => !i.ok);
      // 계획을 '집행했다'고 적는 조건: 하나라도 보냈거나, 할 일이 없었거나, 막힌 것이 전부 다시 시도해도 소용없는 이유(1주 미만·팔 수량 없음·규칙 불합격)일 때.
      // 한도·장 시작 전·끝나지 않은 주문·시세·예수금 같은 이유로 전부 막혔으면 계획 버전을 적지 않아 다음 거래일 자동 실행이 다시 시도한다(같은 날 반복은 날짜 키가 막는다).
      // 막힌 이유가 '전부' 다시 시도할 만한 것일 때만 재시도 대상이다(1주 미만·1회 금액 한도 같은 이유가 하나라도 섞이면 내일도 같은 결과).
      const retryable = blockedItems.filter(i => i.blocks.length > 0 && i.blocks.every(t => RETRY_BLOCK.test(t)));
      // 12-04 API 검토: 통과한 주문이 전부 증권사에서 거부되면(sentN 0 · 막힌 것 없음) '집행'으로 적지 않는다 — 다음 거래일에 다시 시도한다.
      const rejN = r.sent.filter(x => (x.market || marketOf(x.symbol)) === market && x.status === 'rejected').length;
      const applied = sentN > 0 || mine.length === 0 || (retryable.length === 0 && rejN === 0);
      const note = applied ? (sentN > 0 ? `${sentN}건 전송` : mine.length === 0 ? '할 일 없음' : `전부 막힘(${blockedItems.length}건) · 다시 시도해도 같은 결과라 집행으로 적음`) : `미집행 · ${retryable.length}건이 한도·시간·확인 문제로 막힘 → 다음 거래일 다시 시도`;
      ledger.auto[key] = { at: iso(), reason, rebalance, basis, sent: sentN, blocked: blockedItems.length, items: mine.length, applied, note };
      if (ver && applied) ledger.planVersion[market] = ver; persist();
      return { ran: true, market, reason, rebalance, basis, keepWinners: fearOnly, sent: sentN, blocked: blockedItems.length, items: mine.length, applied, note, orders: r.sent.map(x => ({ symbol: x.symbol, name: x.name, side: x.side, qty: x.qty, price: x.price, currency: x.currency, status: x.status })), blockedWhy: [...new Set(blockedItems.flatMap(i => i.blocks))].slice(0, 4) }; // orders·blockedWhy: 휴대폰 알림용(2026-11-23)
    }
    return { ran: false };
  }
  /** 시장별로 지금 계획 버전이 집행됐는가(마지막 자동 실행에서 적어 둔 버전과 같은가). false 면 화면에 '계획 미집행'으로 보인다. */
  const planApplied = () => { const ver = planVersionNow(); return { KR: ledger.planVersion.KR === ver, US: ledger.planVersion.US === ver }; };


  /** 가설마다 진입가(가설 등록 뒤 체결 평균)·지금 가격·수익률·같은 기간 지수를 붙인다. 지수: 국내 KODEX 200, 미국 SPY. */
  // 같은 기간 지수 수익: 진입일 시가(주문은 장 시작 직후에 나간다) → 최근 종가. 진입일 봉이 아직 없으면(오늘 산 종목) null = 아직 비교 전. 2026-11-13 까지는 봉이 없을 때 1년 전 봉으로 떨어져 +42% 같은 값이 나왔고, 값이 서버가 꺼질 때까지 굳어 있었다 → 10분마다 다시 계산.
  const idxCache = new Map();
  async function indexPctSince(market, fromIso) { const sym = market === 'US' ? 'SPY' : '069500', key = `${sym}:${fromIso.slice(0, 10)}`; const hit = idxCache.get(key); if (hit && now() - hit.at < 10 * 60e3) return hit.v; let v = null; try { const d = await readMarket(sym, '1y'); const c = (d.candles || []).filter(x => x.close > 0), from = fromIso.slice(0, 10), base = c.find(x => x.date >= from); v = base ? c.at(-1).close / (base.open > 0 ? base.open : base.close) - 1 : null; } catch { } idxCache.set(key, { v, at: now() }); return v; }
  /** 헤드라인 비교(결정 21): 기준선의 비교선 정의 + 첫 평가점 → 마지막 평가점 구간의 절차·비교선 수익률과 그 차이(%p). 지수 시세 30분 캐시(성공만)·실패 시 정의와 null 숫자 — lib/paper-benchmark.js createBenchmarkReader(실계좌 기록과 공용).
   *  기준선이 없으면(아직 운용을 정하지 않음) null. status() 밖으로 던지지 않는다. */
  const benchmarkFor = createBenchmarkReader({ readMarket, now });
  // 비교 구간은 기준선 날부터: status() 는 기준선 전에도 평가점을 적으므로(현금만 든 날들) marks[0] 에서 시작하면 그 날들의 지수 변동이 영영 들어간다(2026-11-12 검토).
  const benchMarks = () => (ledger.baseline?.from ? ledger.marks.filter(m => m.date >= ledger.baseline.from) : ledger.marks);
  const benchmarkNow = () => benchmarkFor(ledger.baseline?.benchmark || null, benchMarks());
  /** 위성 묶음 성과(결정 27): 위성 종목마다 첫 매수 뒤 수익을 같은 기간 그 나라 지수와 비교하고, 평가액 가중으로 묶는다. "개별 종목을 고른 것이 지수보다 나았는가"를 따로 본다. */
  async function sleeveNow(balance) {
    const items = [];
    for (const [sym, w] of Object.entries(planDocW())) { if (w.role !== 'satellite') continue;
      const fills = ledger.orders.filter(o => o.symbol === sym && o.side === 'BUY' && (o.filledQty || 0) > 0), pos = balance?.positions?.find(p => p.symbol === sym); if (!fills.length || !(pos?.qty > 0) || !(pos.price > 0)) continue;
      const qty = fills.reduce((a, o) => a + o.filledQty, 0), entry = fills.reduce((a, o) => a + o.filledQty * (o.avgPrice || o.price), 0) / qty, since = fills[0].at, ret = pos.price / entry - 1, idx = await indexPctSince(marketOf(sym), since);
      items.push({ symbol: sym, name: w.name, since: since.slice(0, 10), entryPrice: entry, firstPrice: fills[0].avgPrice || fills[0].price || null, price: pos.price, returnPct: ret, indexPct: idx, excessPct: idx === null ? null : ret - idx, valueKrw: pos.valueKrw ?? null, step: stepOf(sym, w), targetPct: w.targetPct ?? null }); }
    const ok = items.filter(i => i.excessPct !== null && i.valueKrw > 0), sum = ok.reduce((a, i) => a + i.valueKrw, 0);
    return { items, n: ok.length, excessPp: sum > 0 ? Math.round(ok.reduce((a, i) => a + i.excessPct * i.valueKrw, 0) / sum * 1e4) / 100 : null };
  }
  /** 하락 매수 검증 카드(data/dip-cards.json · 2026-11-17 결정 45): 매일 1번 사람(Claude Code 분석 루틴)이 "왜 떨어졌나·깨짐 조건·중대 뉴스"를 보고 허용/보류/금지를 적는다. 기한이 지난 카드는 없는 것으로 본다. */
  const dipCardOf = sym => { const c = dipCard?.(sym) || null; if (!c || !['allow', 'hold', 'forbid'].includes(c.verdict)) return null; if (c.until && Date.parse(c.until) <= now()) return { ...c, expired: true }; return c; };
  /** 추가 매수 단계 올리기. 조건(각각 한 번): ① 첫 매수가보다 15% 하락 ② 새 분기 실적으로 다시 만든 카드가 통과 ③ 다시 만든 카드에서 가격이 자기 과거 중간값 이하 ④ 첫 매수가보다 30% 하락(결정 45 · 더 떨어질 때의 3단계).
   *  올리지 않는 조건: 카드가 탈락(근거 깨짐) · 매수를 막는 이슈(주의·긴급 — '기록'은 막지 않음) · 지수 대비 −5%p 이하 · 하락 매수 검증 카드가 보류/금지(없거나 기한이 지났으면 예전처럼 둔다). */
  function checkTranches(sleeve) {
    let changed = false; ledger.tranche = ledger.tranche || {};
    for (const i of sleeve.items) { const w = planDocW()[i.symbol], card = thesisCard?.(i.symbol) || null, t = ledger.tranche[i.symbol] || (ledger.tranche[i.symbol] = { step: w.tranche || 1, used: [], base: { lastQuarter: card?.growth?.lastQuarter || null, cardAsOf: card?.asOf || null }, log: [] });
      // 구조 질문에서 막힌 종목(결정 37: 수요 역풍·중국 경쟁 높음·구조 깨짐 조건 충족)은 값이 내려가도 더 사지 않는다.
      const dc = dipCardOf(i.symbol);
      if (stepOf(i.symbol, w) >= 3 || issueOf(i.symbol)?.noAdd || (card && (card.verdict === 'fail' || card.structure?.ok === false)) || (lastBench?.diffPp != null && lastBench.diffPp <= -5) || (dc && !dc.expired && dc.verdict !== 'allow')) continue;
      const conds = [['drop15', i.price <= (i.firstPrice || i.entryPrice) * 0.85, '첫 매수가보다 15% 하락(근거 유지)'], ['earnings', card?.verdict === 'pass' && t.base.lastQuarter && card.growth?.lastQuarter > t.base.lastQuarter, '새 분기 실적이 성장 근거 확인'], ['median', card?.verdict === 'pass' && t.base.cardAsOf && card.asOf > t.base.cardAsOf && card.value?.pct != null && card.value.pct <= 0.5, '가격이 자기 과거 중간값 이하'], ['drop30', i.price <= (i.firstPrice || i.entryPrice) * 0.70, '첫 매수가보다 30% 하락(근거 유지)']];
      const hit = conds.find(([k, ok]) => ok && !t.used.includes(k)); if (!hit) continue;
      t.step = stepOf(i.symbol, w) + 1; t.used.push(hit[0]); t.log.push({ at: iso(), step: t.step, reason: hit[2] + (dc && !dc.expired ? ` · 검증 카드 허용(${dc.asOf})` : '') }); changed = true; }
    if (changed) persist();
  }
  // 결정 60(2026-11-24 · 틀린 기록 고침): 보유 수량은 잔고에서 읽는다(가설이 산 만큼까지 — 기본 계획과 겹치는 종목이면 가설 몫만). 잔고를 아는데 그 종목이 없으면 0.
  //   전에는 'pos?.qty ?? 산 수량' 이라 규칙이 판 뒤에도 '52주 보유 · 진입가 40.87 · 수익 없음' 으로 보였다(SPXU 2026-11-24 아침 점검). 수익은 현금흐름(판 돈 + 남은 보유 평가 ÷ 산 돈 − 1).
  async function enrichHypotheses(balance, fx) {
    const out = [], balKnown = Boolean(balance && Array.isArray(balance.positions));
    for (const h of ledger.hypotheses) {
      const f = hypFlows(h), code = f.code, pos = balKnown ? balance.positions.find(p => p.symbol === code) : null;
      const heldQty = balKnown ? Math.min(pos?.qty || 0, Math.max(0, f.boughtQty - f.soldQty)) : null, price = pos?.price ?? null;
      const ret = flowReturn(f, heldQty, price), realizedPct = f.soldQty && f.entryPrice ? f.exitPrice / f.entryPrice - 1 : null;
      const state = !f.boughtQty ? 'none' : heldQty === null ? 'unknown' : heldQty <= 0 ? 'sold' : f.soldQty > 0 ? 'partial' : 'holding';
      const idx = h.status === 'open' || h.closedAt ? await indexPctSince(h.market || marketOf(code), h.openedAt) : null;
      out.push({ ...h, entryPrice: f.entryPrice, price, qty: heldQty, heldQty, positionQty: balKnown ? pos?.qty || 0 : null, boughtQty: f.boughtQty, soldQty: f.soldQty, buyCost: f.buyCost, sellProceeds: f.sellProceeds, exitPrice: f.exitPrice, realizedPct, state, lastSellWhy: f.lastSell?.why || null, lastSellAt: f.lastSell?.at || null, stopLabels: (h.stops || []).map(stopLabel), returnPct: ret, indexPct: idx, excessPct: ret !== null && idx !== null ? ret - idx : null, daysOpen: Math.max(0, Math.round((now() - Date.parse(h.openedAt)) / 864e5)), expired: Date.parse(h.closesAt) < now() });
    }
    return out;
  }
  // 운용 시작 시각: 첫 실행·첫 주문 기록 중 이른 것(없으면 null = 아직 운용 전).
  const opStartAt = () => { const t = [...(ledger.runs || []), ...(ledger.orders || [])].map(x => Date.parse(x.at)).filter(Number.isFinite); return t.length ? Math.min(...t) : null; };
  function setPrefs(p) {
    if (!p || typeof p !== 'object') throw Object.assign(new Error('규칙이 없습니다.'), { status: 400 }); const { rules, errors } = normalizeRules(p.rules || {}); if (errors.length) throw Object.assign(new Error(errors.join(' ')), { status: 400 });
    // 2026-11-29(feature-2): 이미 운용을 시작한 계좌는 그동안 기본 규칙으로 움직였다. 그래서 첫 저장도 기본 규칙에서 바꾸는 '변경'으로 보고, 이유를 받고 28일 잠금을 운용 시작일부터 센다. 지금 저장된 규칙(이미 savedAt 있음)에는 영향이 없다.
    const first = !ledger.prefs, op = first ? opStartAt() : null;
    const before = ledger.prefs ? { rules: ledger.prefs.rules, cadence: ledger.prefs.cadence, sectorCap: ledger.prefs.sectorCap } : op !== null ? { rules: normalizeRules({}).rules, cadence: 'weekly', sectorCap: null, defaults: true } : null;
    const next = { rules, cadence: ['weekly', 'monthly', 'urgent'].includes(p.cadence) ? p.cadence : 'weekly', sectorCap: Number.isFinite(Number(p.sectorCap)) ? Number(p.sectorCap) : null };
    const changed = before ? [...Object.keys(rules).filter(k => JSON.stringify(before.rules?.[k]) !== JSON.stringify(rules[k])), ...(before.cadence !== next.cadence ? ['cadence'] : []), ...(before.sectorCap !== next.sectorCap ? ['sectorCap'] : [])] : ['init'];
    // 규칙을 자주 바꾸지 못하게 한다(결정 34): 마지막 저장 뒤 prefsCooldownDays 일 안에는 바꿀 수 없다. 처음 저장과 같은 값 저장은 예외. 바꾼 뒤 20거래일 전의 성과는 새 규칙의 평가가 아니기 때문이다.
    if (before && changed.length && prefsCooldownDays > 0 && (ledger.prefs?.savedAt || op !== null)) { const until = (ledger.prefs?.savedAt ? Date.parse(ledger.prefs.savedAt) : op) + prefsCooldownDays * 864e5; if (now() < until) throw Object.assign(new Error(`규칙은 저장 뒤 ${prefsCooldownDays}일 동안 바꿀 수 없습니다. ${new Date(until + 9 * 3600e3).toISOString().slice(0, 10)}부터 바꿀 수 있습니다.`), { status: 409, code: 'prefs_locked', allowedAt: new Date(until).toISOString() }); }
    // 전략 변경은 근거를 남긴다. 처음 저장은 예외. 수익률이 나빴다는 이유만의 변경은 과적합이므로 기록이 그 판단의 증거가 된다.
    if (before && changed.length && !String(p.reason || '').trim()) throw Object.assign(new Error('규칙을 바꾸는 이유를 적어 주세요(무엇을 근거로 바꾸는지).'), { status: 400 });
    ledger.prefs = changed.length ? { ...next, prefs: p.prefs || null, savedAt: iso() } : first ? { ...next, prefs: p.prefs || null, savedAt: new Date(op).toISOString() } : { ...ledger.prefs, prefs: p.prefs || ledger.prefs.prefs || null }; // 기본 규칙 그대로 첫 저장: 잠금은 운용 시작일 기준 유지
    if (changed.length || first) { ledger.prefsHistory.push({ at: iso(), changed: changed.length ? changed : ['init'], before, after: next, reason: String(p.reason || '').slice(0, 300), expected: String(p.expected || '').slice(0, 300), planVersion: planVersionNow(), lastMark: ledger.marks.at(-1)?.total ?? null }); if (ledger.prefsHistory.length > 50) ledger.prefsHistory.splice(0, ledger.prefsHistory.length - 50); }
    persist(); return { ...ledger.prefs, changed: changed.length || !first ? changed : ['init'] };
  }
  function hypothesis(op, item = {}) {
    if (op === 'add') {
      const code = String(item.symbol || '').split('.')[0].toUpperCase(); if (!(/^\d{6}$/.test(code) || /^[A-Z][A-Z.\-]{0,9}$/.test(code))) throw Object.assign(new Error('종목 코드가 올바르지 않습니다.'), { status: 400 });
      const cap = Number(item.capPct); if (!(cap >= 1 && cap <= 10)) throw Object.assign(new Error('최대 비중은 1~10% 사이입니다.'), { status: 400 });
      if (!String(item.thesis || '').trim()) throw Object.assign(new Error('산 이유(근거)를 적어 주세요.'), { status: 400 });
      if (ledger.hypotheses.some(h => h.symbol === code && ['open', 'proposed'].includes(h.status))) throw Object.assign(new Error('같은 종목이 이미 열려 있거나 계획에 넣기 전입니다.'), { status: 400 });
      if (openHyp().reduce((a, h) => a + h.capPct, 0) + cap > 30) throw Object.assign(new Error('직접 고른 종목의 최대 비중 합은 30%까지입니다.'), { status: 400 });
      const months = [3, 6, 12].includes(Number(item.horizonMonths)) ? Number(item.horizonMonths) : 6, opened = new Date(now()), stops = normStops(item.stops);
      const h = { id: `H${Date.now().toString(36)}`, symbol: code, name: item.name || code, currency: marketOf(code) === 'US' ? 'USD' : 'KRW', market: marketOf(code), capPct: cap, public: item.public !== false, thesis: String(item.thesis).slice(0, 600), breakIf: String(item.breakIf || '').slice(0, 300), evidence: Array.isArray(item.evidence) ? item.evidence.slice(0, 8).map(String) : [], horizonMonths: months, openedAt: opened.toISOString(), closesAt: new Date(opened.getFullYear(), opened.getMonth() + months, opened.getDate()).toISOString(), status: item.approve === true ? 'open' : 'proposed', ...(stops.length ? { stops } : {}) };
      if (h.status === 'open') h.approvedAt = h.openedAt;
      ledger.hypotheses.push(h); persist(); return h;
    }
    const h = ledger.hypotheses.find(x => x.id === item.id); if (!h) throw Object.assign(new Error('직접 고른 종목을 찾지 못했습니다.'), { status: 404 });
    // 승인: 가설 등록은 관심의 기록이고, 계획에 넣어 다음 장중 자동 매수로 이어지는 것은 사용자의 명시적 승인이다. 진입가·기간은 승인 시점부터 센다.
    if (op === 'approve') { if (h.status !== 'proposed') throw Object.assign(new Error('계획에 넣기 전인 종목만 계획에 넣을 수 있습니다.'), { status: 400 }); if (openHyp().reduce((a, x) => a + x.capPct, 0) + h.capPct > 30) throw Object.assign(new Error('직접 고른 종목의 최대 비중 합은 30%까지입니다.'), { status: 400 }); const t = new Date(now()); h.status = 'open'; h.approvedAt = iso(); h.openedAt = h.approvedAt; h.closesAt = new Date(t.getFullYear(), t.getMonth() + h.horizonMonths, t.getDate()).toISOString(); h.approveNote = String(item.note || '').slice(0, 300); }
    // 자동 깨짐 조건 두기·바꾸기(결정 60): 열린(또는 승인 대기) 가설만. 빈 목록이면 지운다. 기록(hypLog)에 남는다.
    else if (op === 'stops') { if (!['open', 'proposed'].includes(h.status)) throw bad('진행 중(또는 계획에 넣기 전)인 종목에만 자동 제외 조건을 둘 수 있습니다.'); if (!Array.isArray(item.stops)) throw bad('stops 목록이 필요합니다(지우려면 빈 목록).'); h.stops = normStops(item.stops); h.stopsSetAt = iso(); ledger.hypLog = [...(ledger.hypLog || []), { at: iso(), id: h.id, symbol: hypCode(h), event: 'stops', note: h.stops.map(stopLabel).join(' · ') || '지움' }].slice(-100); }
    else if (op === 'break') { h.status = 'broken'; h.closedAt = iso(); h.closeNote = String(item.note || '').slice(0, 300); }
    else if (op === 'close') { h.status = 'closed'; h.closedAt = iso(); h.closeNote = String(item.note || '').slice(0, 300); h.verdict = ['right', 'wrong', 'unclear'].includes(item.verdict) ? item.verdict : 'unclear'; }
    else if (op === 'remove') { if (h.status === 'proposed') { ledger.hypotheses = ledger.hypotheses.filter(x => x.id !== item.id); persist(); return h; } if (h.status === 'open') throw Object.assign(new Error('진행 중인 종목은 먼저 끝내 주세요.'), { status: 400 }); ledger.hypotheses = ledger.hypotheses.filter(x => x.id !== item.id); }
    else throw Object.assign(new Error('지원하지 않는 작업입니다.'), { status: 404 });
    persist(); return h;
  }

  async function status() {
    let recon = null, balance = null, error = null, m = null, fx = null;
    try { recon = await reconcile(); } catch (e) { error = `재조회 실패: ${e.message}`; }
    try { const b = await readBalance(); fx = (await fxNow()).rate; m = mark(b, fx, await idxNow()); persist(); balance = { cash: b.cash, cashRawKrw: b.cashRawKrw, usFundingKrw: b.usFundingKrw, fundingBasis: b.fundingBasis || null, cashUsd: b.cashUsd, total: m.total, totalKrwOnly: b.total, stock: m.stock, positions: b.positions.map(p => ({ ...p, valueKrw: p.currency === 'USD' ? (fx ? (p.value || 0) * fx : null) : p.valueKrw })), usError: b.usError || null }; } catch (e) { error = error || `잔고 조회 실패: ${e.message}`; }
    const today = ledger.orders.filter(o => kstDate(o.at) === todayYmd());
    try { await checkHypStops(); } catch { } // 결정 60: 화면에 보이기 전에 자동 깨짐을 먼저 반영(10분에 한 번)
    const hyps = await enrichHypotheses(balance, fx);
    let sleeve = { items: [], n: 0, excessPp: null }; try { sleeve = await sleeveNow(balance); checkTranches(sleeve); } catch { }
    try { await checkFear(); } catch { }
    let benchmark = null; try { benchmark = await benchmarkNow(); lastBench = benchmark; } catch { benchmark = ledger.baseline?.benchmark ? { ...ledger.baseline.benchmark, ...compareBenchmark({ marks: benchMarks(), series: null }), error: BENCHMARK_HOLD_REASON } : null; }
    // 밖으로 내는 체인은 닫힌 날만: 오늘 항목은 자정까지 평가마다 바뀌므로 공개하면 같은 날짜의 해시가 커밋마다 달라져 변조와 구별되지 않는다(2026-11-12 검토). chainCheck 도 같은 조각으로 센다(공개 파일만으로 숫자가 맞아야 한다).
    const pubChain = ledger.chain.filter(e => e.date < todayYmd()).slice(-400);
    return { version: PAPER_LIVE_VERSION, prefsCooldownDays, prefsNextChangeAt: prefsCooldownDays > 0 && (ledger.prefs?.savedAt || opStartAt() !== null) ? new Date((ledger.prefs?.savedAt ? Date.parse(ledger.prefs.savedAt) : opStartAt()) + prefsCooldownDays * 864e5).toISOString() : null, principalKrw: Number.isFinite(principalKrw) && principalKrw > 0 ? principalKrw : null, prefs: ledger.prefs, hypotheses: hyps, benchmark, planVersionNow: planVersionNow(), mode: 'vps', account: client.settings().accountMasked, markets: { KR: marketOpen(new Date(now()), 'KR'), US: marketOpen(new Date(now()), 'US') }, market: marketOpen(new Date(now()), 'KR'), killSwitch: ledger.killSwitch, limits: L, fx, balance, error, reconciled: recon,
      sleeve, fear: fearInfo(), tranche: Object.fromEntries(Object.entries(ledger.tranche || {}).map(([k, v]) => [k, { step: v.step, log: (v.log || []).slice(-3) }])),
      dipCards: Object.fromEntries(Object.entries(planDocW()).filter(([, w]) => w.role === 'satellite').map(([k]) => [k, dipCardOf(k)]).filter(([, c]) => c).map(([k, c]) => [k, { verdict: c.verdict, asOf: c.asOf || null, cause: c.cause || null, reason: String(c.reason || '').slice(0, 200), until: c.until || null, expired: Boolean(c.expired) }])), issues: activeIssues(), issueLog: (ledger.issueLog || []).slice(-20), ordersToday: today, recentOrders: ledger.orders.slice(-20), runs: ledger.runs.slice(-5), marks: ledger.marks.slice(-400), auto: Object.entries(ledger.auto).slice(-6).map(([k, v]) => ({ key: k, ...v })), planVersion: ledger.planVersion, planApplied: planApplied(), ledgerPath: store.path(acc), activity30: activity30(), prefsHistory: ledger.prefsHistory.slice(-10), baseline: ledger.baseline || null, integrity: systemCheck(ledger, now()), chain: pubChain, chainCheck: verifyChain(pubChain), chainBreaks: ledger.chainBreaks.slice(-50), markStale: Boolean(m?.stale), rulesVersion: rulesHash(), hasDefaultPlan: Boolean(usable(defaultPlan())), defaultPlanVersion: defaultPlanVersion?.() || null, planDoc: defaultPlanDoc?.() || null, planChange: planChangeInfo(balance) };
  }
  return { preview, run, status, kill, cancelOpen, reconcile, autoRun, setPrefs, hypothesis, checkHypStops: () => checkHypStops({ force: true }), setIssue, clearIssue, issues: activeIssues, planDoc: () => defaultPlanDoc(), _ledger: () => ledger };
}
