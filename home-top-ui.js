// 홈 맨 위 두 칸: ① 시장 평균과 비교(같은 날짜의 내 계좌 · S&P500(원화 기준) · 코스피, 1·3·6개월, 시작 = 100인 선 3개) ② 오늘 시장(지수·업종 수·환율 숫자 · 출처 링크 · 내 종목 소식).
// 셋째 자리(#hm-tonight)는 비워 둔다. 계산은 이 브라우저 안에서만 하고, 서버에는 지수·종목 코드로 공개 시세만 묻는다.
// 체결 내역·보유는 홈(brief-ui.js)이 이미 받아 둔 것을 다시 쓰고(PC 조회를 늘리지 않음) 저장하지 않는다. 브라우저에 남기는 것은 고른 기간 하나뿐이다.
// 2026-11-29(legal-6 · usability-9): 장 마감 기사 낱말 세기('기사에 많이 나온 이유')·AI 요약·이슈 기사 제목은 보이지 않는다(네이버 검색 결과 가공·제3자 제공 소지). 숫자와 출처 링크만 둔다.
// 2026-12-01(결정 74): '오늘 시장' 카드 아래에 '다가오는 일정'(data/upcoming-events.json · PC 서버의 API 예약 작업이 월·목 갱신) — 날짜·제목·출처 링크만. 파일이 없거나 10일 넘게 오래되면 칸을 그리지 않는다.
import { tip } from '/tooltip-ui.js';
import { upcoming, dateLabel } from '/lib/upcoming-events.js';
import { reportCard } from '/lib/report-card.js';
import { koreaDay } from '/lib/asset-timeline.js';
import { monthsAgo, indexCompare, pickNews } from '/lib/index-compare.js';
import { chartModel, chartSvg, pointAt, nearestIndex, summaryText, keySvg } from '/lib/compare-chart.js';
import { getJson } from '/lib/client-data.js';
import { kstStamp } from '/lib/paper-public.js';
import { mockCached, loadMockAccount } from '/paper-account-ui.js';
import { homeSnapshot, homeBriefs, homeHistory, homeIndex, homeConnection } from '/brief-ui.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => { try { const x = new URL(u); return ['https:', 'http:'].includes(x.protocol) ? x.href : null; } catch { return null; } };
const MINUS = '−';
const signOf = v => v > 0 ? '+' : v < 0 ? MINUS : '';
const pct1 = v => { if (!Number.isFinite(v)) return '—'; const r = Number(v.toFixed(1)); return `${signOf(r)}${Math.abs(r).toFixed(1)}%`; };
const tone = v => !Number.isFinite(v) ? '' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
const today = () => koreaDay(Date.now());
const day = ymd => !ymd ? '' : String(ymd).slice(0, 4) === today().slice(0, 4) ? String(ymd).slice(5, 10) : String(ymd).slice(0, 10);
const stamp = iso => { const k = kstStamp(iso); return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(k) ? `${day(k.slice(0, 10))} ${k.slice(11)}` : ''; };
const shiftDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const clip = (s, n = 40) => { const t = String(s || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const link = (url, text) => { const u = safeUrl(url); return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text); };
const onHome = () => document.querySelector('.view.active')?.dataset.page === 'home';
const $id = id => document.getElementById(id);

// 계산(monthsAgo · indexCompare · pickNews)은 lib/index-compare.js 에 있다(node 시험용). 예전처럼 이 모듈에서도 다시 내보낸다.
export { monthsAgo, indexCompare, pickNews };

// ── ① 지수 대비 수익률 ───────────────────────────────────────
const MONTHS = [1, 3, 6], KEY = 'tq:home-top:months';
let months = (() => { try { const v = Number(localStorage.getItem(KEY)); return MONTHS.includes(v) ? v : 3; } catch { return 3; } })();
const OWN_NAME = { real: '내 계좌', paper: '팀 모의계좌', demo: '예시 자산' }, LINE_NAME = { real: '내 계좌', paper: '모의계좌', demo: '예시' };
// 2026-11-29 초보용(fss-9 · maker-1): 제목 ⓘ는 지수 뜻만, 계산 기준은 기간 줄 ⓘ(기준)에 둔다. 이 칸의 계좌 숫자는 '시작일 대비'라 계좌 띠의 총 손익(원금 대비)과 다르다고 ⓘ에 숫자로 적는다.
const TIP_TITLE = '코스피(한국 큰 회사들)와 S&P500(미국 큰 회사 500곳)은 시장 전체의 평균 성적(지수)입니다. 내 계좌 선이 그보다 위에 있으면 시장보다 잘한 것입니다.';
const TIP_PP = '%p는 두 수익률을 뺀 차이입니다. 예: 내 계좌 +0.2%, S&P500 +0.3%면 0.1%p 낮음.';
const BASIS = { paper: '총자산(현금 포함) · S&P500은 원화로 바꾼 값 · 배당 빠짐 · 아직 안 끝난 미국 장은 전날 종가', hold: '현금 빼고 주식만 · 중간에 더 산 돈은 수익으로 안 셈 · S&P500은 원화로 바꾼 값 · 배당 빠짐' };
const AND = { 'S&P500': 'S&P500과', '코스피': '코스피와' };
const gapHtml = (label, v) => { if (v === null || !Number.isFinite(v)) return ''; const r = Number(v.toFixed(1)); return r === 0 ? `${AND[label]} 같음` : `${label}보다 <b class="${tone(r)}">${Math.abs(r).toFixed(1)}%p ${r > 0 ? '높음' : '낮음'}</b>`; };
const wonShort = v => !Number.isFinite(v) ? '—' : v % 1e8 === 0 ? `${(v / 1e8).toLocaleString('ko-KR')}억 원` : `${Math.round(v / 1e4).toLocaleString('ko-KR')}만 원`;
let cmpRun = 0, cmpTimer = 0, errorAt = 0, lastChart = null;
// 내 계좌 선: 규칙 화면 '내 계좌 최근 기간'과 같은 계산(core-ui.js accountPath)을 먼저 쓴다. 없거나 실패하면 홈이 받아 둔 체결 내역으로 같은 방식(reportCard)으로 계산한다.
const DAYS = { 1: 31, 3: 91, 6: 183 };
let accountPath = null;
import('/core-ui.js').then(m => { if (typeof m.accountPath === 'function') { accountPath = m.accountPath; scheduleCompare(); } }).catch(() => { /* 없으면 아래 계산으로 */ });

async function ownPoints(kind, snap, from, to, fx) {
  if (accountPath) {
    try { const r = await accountPath(DAYS[months]); if (r?.ok && r.points?.length) return { points: r.points, notes: r.notes || [] }; if (r?.reason) return { reason: r.reason }; } catch { /* 아래 계산으로 */ }
  }
  if (kind === 'paper') {
    const pub = mockCached() || await loadMockAccount({ fresh: false, maxAge: 10 * 60e3 }).catch(() => null);
    if (!pub) return { reason: '팀 모의계좌 기록을 받지 못했습니다 · 잠시 뒤 다시 읽습니다' };
    return { points: (pub.marks || []).filter(m => m?.date >= from && m.date <= to && m.total > 0).map(m => ({ date: m.date, own: m.total })), notes: [] };
  }
  const h = homeHistory();
  if (!h) return { wait: true }; // 홈이 체결 내역을 받는 중
  if (h.error) return { reason: '체결 내역을 못 읽어 비교하지 못했습니다' };
  if (h.empty) return { reason: '보유 주식이 없어 비교하지 않습니다' };
  const rc = reportCard({ positions: (snap.positions || []).map(p => ({ symbol: p.symbol, name: p.name, currency: p.currency, quantity: p.quantity })), orders: h.orders, candlesBySymbol: h.candlesBySymbol, fxCandles: fx.length ? fx : h.fxCandles, fxNow: snap.fx?.midRate ?? null, from, to });
  if (!rc.ok) return { points: [], notes: [] };
  return { points: rc.series.map(x => ({ date: x.date, own: x.actual })), notes: [...(rc.notes || []).filter(n => !/규칙 계산 도구/.test(n)), ...(h.paginationComplete ? [] : ['거래 내역을 일부만 불러와 정확하지 않을 수 있음'])] };
}

async function indexCandles(symbol) {
  try { return (await homeIndex(symbol))?.candles || []; }
  catch (e) { if (e?.name !== 'AbortError') return []; try { return (await homeIndex(symbol))?.candles || []; } catch { return []; } } // 홈이 새 계좌로 바뀌며 취소된 요청이면 한 번 더
}
// seg: {hide, off:Set(끈 기간), on(눌린 기간)}. 없으면 세 버튼을 모두 켠다.
function compareHead(kind, seg = null) {
  const s = seg || { hide: false, off: new Set(), on: months };
  const buttons = s.hide ? '' : `<div class="ht-seg" role="group" aria-label="비교 기간">${MONTHS.map(m => `<button type="button" data-ht-months="${m}" aria-pressed="${m === s.on}"${s.off.has(m) ? ' disabled aria-disabled="true"' : ''}>${m}개월</button>`).join('')}</div>`;
  return `<header><h3>시장 평균과 비교 ${tip(TIP_TITLE)}</h3>${kind === 'none' ? '' : buttons}</header>`;
}
function drawCompare(kind, html, seg = null) { const el = $id('ht-compare'); if (!el) return; lastChart = null; el.innerHTML = compareHead(kind, seg) + html; }
// 2026-11-29: 기록이 고른 기간보다 짧으면 더 긴 기간 버튼은 같은 그림이라 끈다(눌러도 안 바뀌어 고장처럼 보였음). 하나만 남으면 버튼 줄을 숨기고 기간 줄만 둔다.
function periodSeg(dataFrom, winFrom, to) {
  if (!(dataFrom > shiftDays(winFrom, 7))) return { hide: false, off: new Set(), on: months }; // 고른 기간 전체에 기록이 있음
  const edge = shiftDays(dataFrom, -7), cover = MONTHS.find(m => monthsAgo(to, m) <= edge); // 기록 전체를 담는 가장 짧은 기간
  const off = new Set(MONTHS.filter(m => m > cover));
  return { hide: MONTHS.length - off.size <= 1, off, on: off.has(months) ? cover : months };
}
// 그래프: 좌표·눈금·이름표는 lib/compare-chart.js(순수 함수 · node 시험)가 만들고, 여기서는 붙이기·마우스·키보드만 한다.
// 세로축 = 시작일 대비 %, 가로축 = 날짜. 마우스를 올리거나 그래프에 포커스를 두고 ←·→ 를 누르면 그날 세 값을 보여 준다.
const CHART_H = 220;
const CHART_CSS = `#ht-compare .ht-chart{position:relative;height:auto;min-height:${CHART_H}px;margin-top:var(--tq-sp-3);border-radius:var(--tq-r-1);outline:none;touch-action:pan-y;cursor:crosshair}
#ht-compare .ht-chart:focus-visible{box-shadow:0 0 0 2px var(--tq-accent)}
#ht-compare .ht-chart svg{display:block;overflow:visible}
#ht-compare .ht-chart text{font-size:var(--tq-fs-1);font-variant-numeric:tabular-nums}
#ht-compare .cc-grid,#ht-compare .cc-axis{stroke:var(--tq-line);stroke-width:1}
#ht-compare .cc-zero{stroke:var(--tq-faint);stroke-width:1.25}
#ht-compare .cc-xtick{stroke:var(--tq-faint);stroke-width:1}
#ht-compare .cc-tick{fill:var(--tq-faint)}#ht-compare .cc-tick0{fill:var(--tq-sub);font-weight:600}#ht-compare .cc-cap{fill:var(--tq-sub)}
#ht-compare .cc-l{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
#ht-compare .cc-l.cc-own{stroke:var(--tq-ink);stroke-width:2.75}
#ht-compare .cc-l.cc-spx{stroke:var(--tq-sub);stroke-dasharray:7 4;stroke-linecap:butt}
#ht-compare .cc-l.cc-kospi{stroke:var(--tq-faint);stroke-dasharray:1 4}
#ht-compare circle{stroke:var(--tq-paper);stroke-width:2}
#ht-compare circle.cc-own{fill:var(--tq-ink)}#ht-compare circle.cc-spx{fill:var(--tq-sub)}#ht-compare circle.cc-kospi{fill:var(--tq-faint)}
#ht-compare .cc-lab{fill:var(--tq-sub)}#ht-compare .cc-t-own{fill:var(--tq-ink);font-weight:700}
#ht-compare .cc-lead{fill:none;stroke:var(--tq-faint);stroke-width:1}
#ht-compare .cc-guide{stroke:var(--tq-sub);stroke-width:1}
#ht-compare .cc-key{display:inline-block;vertical-align:middle;margin-right:var(--tq-sp-1)}
#ht-compare .cc-tip{position:absolute;top:var(--tq-sp-5);z-index:2;padding:var(--tq-sp-2) var(--tq-sp-3);border:1px solid var(--tq-line);border-radius:var(--tq-r-1);background:var(--tq-paper);color:var(--tq-ink);font-size:var(--tq-fs-1);line-height:1.6;white-space:nowrap;pointer-events:none}
#ht-compare .cc-tip[hidden]{display:none}
#ht-compare .cc-tip b{display:block;font-weight:700}
#ht-compare .cc-tip span{display:flex;align-items:center;gap:var(--tq-sp-2)}
#ht-compare .cc-tip em{margin-left:auto;padding-left:var(--tq-sp-3);font-style:normal;font-weight:600;font-variant-numeric:tabular-nums}
#ht-compare .cc-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
#ht-compare .ht-seg button:disabled{color:var(--tq-faint);cursor:default}`;
function chartStyle() { if ($id('ht-chart-style')) return; const s = document.createElement('style'); s.id = 'ht-chart-style'; s.textContent = CHART_CSS; document.head.append(s); }
function chartHide(host) {
  if (lastChart) lastChart.at = null;
  host.querySelector('.cc-hover')?.setAttribute('visibility', 'hidden');
  const t = host.querySelector('.cc-tip'); if (t) t.hidden = true;
}
function chartShow(host, i) {
  const m = lastChart?.model, p = pointAt(m, i); if (!p) return;
  lastChart.at = i;
  const g = host.querySelector('.cc-hover'); if (!g) return;
  g.setAttribute('visibility', 'visible');
  const guide = g.querySelector('.cc-guide'); guide.setAttribute('x1', p.x.toFixed(1)); guide.setAttribute('x2', p.x.toFixed(1));
  for (const c of g.querySelectorAll('.cc-hdot')) {
    const r = p.rows.find(x => x.key === c.dataset.key);
    if (!Number.isFinite(r?.y)) c.setAttribute('visibility', 'hidden'); else { c.removeAttribute('visibility'); c.setAttribute('cx', p.x.toFixed(1)); c.setAttribute('cy', r.y.toFixed(1)); }
  }
  let tipEl = host.querySelector('.cc-tip');
  if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'cc-tip'; tipEl.setAttribute('aria-hidden', 'true'); host.append(tipEl); }
  const head = document.createElement('b'); head.textContent = p.date;
  tipEl.replaceChildren(head, ...p.rows.map(r => { const s = document.createElement('span'); s.insertAdjacentHTML('beforeend', keySvg(r.key)); s.append(document.createTextNode(r.name)); const v = document.createElement('em'); v.textContent = r.text; s.append(v); return s; }));
  tipEl.hidden = false;
  const scale = (host.clientWidth || m.W) / m.W, px = p.x * scale, w = tipEl.offsetWidth;
  tipEl.style.left = `${Math.max(0, px + 12 + w > host.clientWidth ? px - 12 - w : px + 12)}px`;
  const live = host.parentElement?.querySelector('.cc-sr'); if (live) live.textContent = `${p.date} · ${p.rows.map(r => `${r.name} ${r.text}`).join(' · ')}`;
}
function chartBind(host) {
  if (host.dataset.bound) return; host.dataset.bound = '1';
  const at = e => { const svg = host.querySelector('svg'), m = lastChart?.model; if (!svg || !m) return -1; const b = svg.getBoundingClientRect(); return b.width ? nearestIndex(m, (e.clientX - b.left) * m.W / b.width) : -1; };
  host.addEventListener('pointermove', e => { const i = at(e); if (i >= 0) chartShow(host, i); });
  host.addEventListener('pointerdown', e => { const i = at(e); if (i >= 0) chartShow(host, i); });
  host.addEventListener('pointerleave', () => { if (document.activeElement !== host) chartHide(host); });
  host.addEventListener('focus', () => { const n = lastChart?.model?.n || 0; if (n) chartShow(host, lastChart.at ?? n - 1); });
  host.addEventListener('blur', () => chartHide(host));
  host.addEventListener('keydown', e => {
    const n = lastChart?.model?.n || 0; if (!n) return;
    const cur = lastChart.at ?? n - 1;
    const next = { ArrowLeft: cur - 1, ArrowRight: cur + 1, Home: 0, End: n - 1 }[e.key];
    if (e.key === 'Escape') { chartHide(host); return; }
    if (next === undefined) return;
    e.preventDefault(); chartShow(host, Math.min(n - 1, Math.max(0, next)));
  });
}
function paintChart() {
  const host = $id('ht-compare')?.querySelector('.ht-chart'); if (!host || !lastChart) return;
  chartStyle(); chartBind(host);
  const W = Math.max(200, Math.round(host.clientWidth || 480)); if (lastChart.w === W && host.querySelector('svg')) return;
  lastChart.w = W; lastChart.model = chartModel(lastChart.line, { width: W, height: CHART_H, names: lastChart.names });
  const keep = lastChart.at;
  host.innerHTML = chartSvg(lastChart.model);
  if (keep != null && keep < lastChart.model.n) chartShow(host, keep); else lastChart.at = null;
}
const sizer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => paintChart()) : null;

function scheduleCompare(ms = 60) { clearTimeout(cmpTimer); cmpTimer = setTimeout(() => void renderCompare(), ms); }
async function renderCompare() {
  const run = ++cmpRun, snap = homeSnapshot();
  const kind = !snap ? 'none' : snap.paper ? 'paper' : snap.demo ? 'demo' : 'real';
  if (kind === 'none') {
    // 공개 사이트는 PC 조회가 실패한 뒤 팀 모의계좌를 불러오므로 잠깐 기다린 뒤에만 빈 안내를 띄운다.
    if (homeConnection() === 'error' && !errorAt) errorAt = Date.now(); // 이 모듈이 붙기 전에 실패 소식이 온 경우
    const waiting = homeConnection() !== 'error' || Date.now() - errorAt < 3000;
    drawCompare('none', `<p class="ht-empty">${waiting ? '계좌 확인 중…' : '계좌를 연결하면 지수와 비교합니다'}</p>`);
    if (waiting && homeConnection() === 'error') scheduleCompare(3100);
    return;
  }
  const el = $id('ht-compare'); if (!el) return;
  if (!el.querySelector('.ht-chart, .ht-empty')) drawCompare(kind, '<div class="ht-skel shimmer"></div>');
  const [spx, ks, fx] = await Promise.all(['^GSPC', '^KS11', 'KRW=X'].map(indexCandles));
  if (run !== cmpRun) return;
  const to = today(), from = monthsAgo(to, months), notes = [];
  let res = null;
  try {
    const own = await ownPoints(kind, snap, from, to, fx);
    if (run !== cmpRun) return;
    if (own.wait) { if (!el.querySelector('.ht-chart')) drawCompare(kind, '<div class="ht-skel shimmer"></div>'); return; }
    if (own.reason) { drawCompare(kind, `<p class="ht-empty">${esc(own.reason)}</p>`); return; }
    // 팀 모의계좌는 한국 날짜로 찍은 평가점이라 그날 아직 안 끝난 미국 장은 전날 종가로 맞춘다.
    res = indexCompare({ points: own.points, spx, kospi: ks, fx, usLag: kind === 'paper' });
    notes.push(...own.notes.map(n => String(n).replace('체결 이력', '체결 내역')));
    if (res && res.from > shiftDays(from, 7)) notes.push(kind === 'paper' ? `${day(res.from)}부터 기록이 있어 그 뒤만 비교` : `${day(res.from)}부터 시세가 있어 그 뒤만 비교`);
  } catch { res = null; }
  if (run !== cmpRun) return;
  if (!res) { drawCompare(kind, '<p class="ht-empty">거래일이 이틀 넘게 쌓이면 비교합니다</p>'); return; }
  const name = OWN_NAME[kind], noIndex = res.spx === null && res.kospi === null;
  // 2026-11-29: '보다 −0.1%p'(이중 부정처럼 읽힘) → '0.1%p 낮음/높음'. %p 뜻은 줄 끝 ⓘ.
  const vs = [gapHtml('S&P500', res.vsSpx), gapHtml('코스피', res.vsKospi)].filter(Boolean).join(' · ');
  // 2026-11-27 보완 2: 기간 줄은 날짜만 보이고, 기준과 '그 뒤만 비교' 같은 메모는 ⓘ 안에 둔다.
  // 2026-11-29(fss-9 · maker-1): 이 칸은 시작일 대비, 계좌 띠 총 손익은 원금 대비라 ⓘ에 두 숫자를 함께 적는다(계산은 바꾸지 않음).
  const pub = kind === 'paper' ? mockCached() : null;
  const principal = Number.isFinite(pub?.principalKrw) && pub.principalKrw > 0 ? pub.principalKrw : null;
  const vsPrincipal = principal && Number.isFinite(pub?.total) && pub.total > 0 ? (pub.total / principal - 1) * 100 : null;
  const first = kind === 'paper' ? `시작일(${day(res.from)}) 총자산을 0%로 두고 같은 날짜의 지수와 견줍니다.` : `시작일(${day(res.from)}) 보유 주식 값을 0%로 두고 같은 날짜의 지수와 견줍니다.`;
  const second = vsPrincipal === null ? '계좌 띠의 총 손익은 원금 대비라 숫자가 다를 수 있습니다.' : `계좌 띠의 총 손익은 원금(${wonShort(principal)}) 대비라 숫자가 다릅니다. 예: 원금 대비 ${pct1(vsPrincipal)} · ${day(res.from)} 대비 ${pct1(res.own)}.`;
  const metaTip = [`${first} ${second}`, BASIS[kind === 'paper' ? 'paper' : 'hold'], ...notes].join(String.fromCharCode(10));
  const seg = periodSeg(res.from, from, to);
  // 숫자 줄이 범례를 겸한다(선 모양 + 이름 + 기간 수익률). 지수 선이 없으면 그 칸은 '—'.
  const key = (k, has) => has ? keySvg(k) : '';
  const aria = `${summaryText({ months, from: res.from, to: res.to, values: [{ name, v: res.own }, ...(res.spx === null ? [] : [{ name: 'S&P500', v: res.spx }]), ...(res.kospi === null ? [] : [{ name: '코스피', v: res.kospi }])] })}. 세로축은 시작일 대비 %, 가로축은 날짜입니다. 왼쪽·오른쪽 화살표로 날짜별 값을 읽습니다.`;
  drawCompare(kind, `<p class="ht-meta">${esc(day(res.from))} ~ ${esc(day(res.to))} 같은 날짜로 비교 ${tip(metaTip, '기준')}</p>
    <p class="ht-nums"><span>${key('own', true)}${name} <b class="${tone(res.own)}">${pct1(res.own)}</b></span><span>${key('spx', res.spx !== null)}S&P500 <b class="${tone(res.spx)}">${pct1(res.spx)}</b></span><span>${key('kospi', res.kospi !== null)}코스피 <b class="${tone(res.kospi)}">${pct1(res.kospi)}</b></span></p>
    <p class="ht-vs">${noIndex ? '지수 시세를 못 받아 내 계좌만 보여 줍니다' : `${vs} ${tip(TIP_PP, '%p 뜻')}`}</p>
    <div class="ht-chart" tabindex="0" role="img" aria-label="${esc(aria)}"></div><p class="cc-sr" aria-live="polite"></p>`, seg);
  lastChart = { line: res.line, names: { own: LINE_NAME[kind], spx: 'S&P500', kospi: '코스피' }, w: 0, model: null, at: null };
  chartStyle();
  paintChart();
  const host = $id('ht-compare')?.querySelector('.ht-chart'); if (host && sizer) { sizer.disconnect(); sizer.observe(host); }
}
$id('ht-compare')?.addEventListener('click', e => {
  const b = e.target.closest?.('[data-ht-months]'); if (!b) return;
  const m = Number(b.dataset.htMonths); if (!MONTHS.includes(m) || m === months) return;
  months = m; try { localStorage.setItem(KEY, String(m)); } catch { /* 기억 못 해도 이번 화면은 바뀐다 */ }
  void renderCompare();
});

// ── ② 오늘 시장 ──────────────────────────────────────────────
// 2026-11-29(legal-6 · usability-9·12 · 초보용): 숫자(지수 등락 · 오른/내린 업종 수 · 환율)와 출처 링크만. 줄마다 '국내 11-27 마감'처럼 마감 날짜를 붙이고, 가져온 시각은 ⓘ 안에 둔다.
const MARKET_TIP = '코스피는 한국 큰 회사들, 코스닥은 한국 중소·기술 회사들, S&P500은 미국 큰 회사 500곳, 나스닥은 미국 기술 회사들의 평균 주가(지수)입니다. 예: 코스피 +4.3%면 한국 큰 회사들이 평균 4.3% 올랐다는 뜻.\n평소보다 큰 움직임: 최근 60거래일(약 3개월) 하루 움직임의 2배를 넘은 날입니다.';
const TIP_SECTOR = '업종은 같은 일을 하는 회사 묶음(은행·반도체 등)입니다. 예: 오른 73 · 내린 6이면 오늘 73개 묶음은 평균이 올랐다는 뜻.';
const TIP_MINE = '3일 안에 공시가 나왔거나, 평소의 2배 넘게 움직였거나, 오늘 기사가 2건 넘는 종목을 3개까지 보여 줍니다.';
const SRC_URL = 'https://m.stock.naver.com/';
const ISSUE_KEY = { '^KS11': 'KOSPI', '^KQ11': 'KOSDAQ', '^GSPC': 'SPX', '^IXIC': 'IXIC', 'KRW=X': 'USDKRW' };
const mk = { at: 0, data: null, failed: false, issues: null, issuesAt: 0, loading: null };
// 다가오는 일정(결정 74): 공개 파일 하나를 30분에 한 번 읽는다. 종목 코드·보유를 보내지 않는다.
const TIP_UPCOMING = '금리 결정(미국 FOMC·한국은행), 미국 물가·고용 지표, 후보 종목의 실적 발표, 휴장일·만기일처럼 날짜가 정해진 일정입니다. AI(Claude)가 공개 일정 페이지에서 모았고, 날짜·시각은 바뀔 수 있습니다. 시각은 한국 시간. 제목을 누르면 출처가 열립니다.';
const up = { at: 0, doc: null };
async function loadUpcoming() { if (up.at && Date.now() - up.at < 30 * 60e3) return; up.at = Date.now(); try { up.doc = await getJson('/data/upcoming-events.json'); } catch { up.doc = null; } }
function upcomingBlock() {
  const items = upcoming(up.doc, today(), { days: 14, max: 6 }); if (!items.length) return '';
  const got = up.doc?.asOf ? stamp(up.doc.asOf) : '';
  return `<div class="ht-mine ht-upcoming"><h4>다가오는 일정 ${tip(`${TIP_UPCOMING}${got ? `\n${got} 갱신` : ''}`)}</h4><ul class="ht-lines">${items.map(e => `<li><span class="ht-k">${esc(dateLabel(e))}</span> ${link(e.url, e.title)}${e.confirmed ? '' : ' <small>예정 · 미확정</small>'}</li>`).join('')}</ul></div>`;
}
const closeLabel = (where, x) => x?.open ? `${where} 장중` : x?.at ? `${where} ${esc(day(String(x.at).slice(0, 10)))} 마감` : where;
const fxText = v => Number.isFinite(v) ? `${v.toLocaleString('ko-KR', { maximumFractionDigits: 1 })}원` : '—';

async function loadMarket(force = false) {
  if (mk.loading) return mk.loading;
  if (!force && mk.at && Date.now() - mk.at < 5 * 60e3) { drawMarket(); return; }
  mk.loading = (async () => {
    const wantIssues = !mk.issues || Date.now() - mk.issuesAt > 5 * 60e3;
    // 2026-11-29: 업종 수가 필요해 part=index 대신 전체 응답(서버 45초 캐시 · 시장 화면과 같은 캐시)을 받는다. 장 마감 기사(/api/news)·AI 요약 파일은 더 받지 않는다.
    const [ov, iss] = await Promise.allSettled([
      getJson(`/api/market-overview?market=KOSPI&t=${Math.floor(Date.now() / 60e3)}`),
      wantIssues ? getJson('/api/issues?file=latest') : Promise.resolve(mk.issues), // '평소보다 큰 움직임' 판정(z)만 쓴다
      loadUpcoming() // 다가오는 일정 파일(없으면 칸을 안 그림)
    ]);
    if (ov.status === 'fulfilled') { mk.data = ov.value; mk.failed = false; } else mk.failed = true;
    if (iss.status === 'fulfilled' && wantIssues) { mk.issues = iss.value; mk.issuesAt = Date.now(); }
    mk.at = Date.now();
    drawMarket();
  })().finally(() => { mk.loading = null; });
  return mk.loading;
}
// 이슈 자료의 '평소의 몇 배'(z)는 같은 거래일 값일 때만 쓴다.
function bigMoves() {
  const out = new Set(), list = mk.issues?.available === false ? [] : mk.issues?.markets || [];
  const at = Object.fromEntries((mk.data?.indices || []).map(x => [x.key, String(x.at || '').slice(0, 10)]));
  for (const m of list) { const key = ISSUE_KEY[m?.symbol]; if (key && m.available !== false && Math.abs(m.z) >= 2 && at[key] && m.date === at[key]) out.add(key); }
  return out;
}
function indexLine() {
  const d = mk.data; if (!d?.indices?.length) return `<li class="ht-empty">시장 자료를 받지 못했습니다 · 잠시 뒤 다시 읽습니다</li>`;
  const ix = Object.fromEntries(d.indices.map(x => [x.key, x])), big = bigMoves();
  const one = (key, label) => { const x = ix[key]; return x ? `<span class="ht-ix">${label} <b class="${tone(x.pct)}">${pct1(x.pct)}</b>${big.has(key) ? '<span class="ht-big">평소보다 큰 움직임</span>' : ''}</span>` : ''; };
  const kr = [one('KOSPI', '코스피'), one('KOSDAQ', '코스닥')].filter(Boolean).join(' · ');
  const us = [one('SPX', 'S&P500'), one('IXIC', '나스닥')].filter(Boolean).join(' · ');
  const f = ix.USDKRW;
  // 업종: 전체 응답의 sectors(업종별 평균 등락)에서 오른·내린 묶음 수만 센다.
  const sec = Array.isArray(d.sectors) ? d.sectors.filter(s => Number.isFinite(s?.pct)) : [];
  const up = sec.filter(s => s.pct > 0).length, down = sec.filter(s => s.pct < 0).length;
  return [kr ? `<li><span class="ht-k">${closeLabel('국내', ix.KOSPI || ix.KOSDAQ)}</span> ${kr}</li>` : '',
    sec.length ? `<li><span class="ht-k">국내 업종${tip(TIP_SECTOR)}</span> 오른 <b class="up">${up}</b> · 내린 <b class="down">${down}</b></li>` : '',
    us ? `<li><span class="ht-k">${closeLabel('미국', ix.SPX || ix.IXIC)}</span> ${us}</li>` : '',
    f ? `<li>달러 환율 <b>${fxText(f.price)}</b> <small class="${tone(f.pct)}">${pct1(f.pct)}</small>${big.has('USDKRW') ? '<span class="ht-big">평소보다 큰 움직임</span>' : ''}</li>` : ''].join('');
}
function mineBlock() {
  const snap = homeSnapshot(), head = `<h4>내 종목 소식 ${tip(TIP_MINE)}</h4>`;
  if (!snap) return `<div class="ht-mine">${head}<p class="ht-empty">계좌를 연결하면 내 종목 소식이 보입니다</p></div>`;
  const positions = snap.positions || []; if (!positions.length) return `<div class="ht-mine">${head}<p class="ht-empty">보유 종목이 없습니다</p></div>`;
  const briefs = homeBriefs(), items = pickNews(positions, briefs, today()), pending = positions.some(p => !briefs.has(p.symbol));
  if (!items.length) return `<div class="ht-mine">${head}<p class="ht-empty">${pending ? '내 종목 소식 확인 중…' : '내 종목: 오늘 공시·큰 움직임 없음'}</p></div>`;
  return `<div class="ht-mine">${head}<ul class="ht-lines">${items.map(x => `<li><button type="button" class="ht-name" data-open-stock="${esc(x.symbol)}">${esc(x.name)}</button> <b class="${tone(x.day)}">${pct1(x.day)}</b>${x.big ? ` · 평소보다 큰 폭${Number.isFinite(x.typical) ? `(평소 ±${x.typical}%)` : ''}` : ''}${x.disc ? ` · 공시 ${link(x.disc.link, `「${clip(x.disc.title)}」`)}` : x.news && safeUrl(x.news.first?.link) ? ` · ${link(x.news.first.link, '오늘 기사')}` : ''}</li>`).join('')}</ul></div>`; // 2026-11-29: 뉴스 검색 결과의 기사 제목·건수는 보이지 않고 원문 링크만(legal-6). 공시(DART) 제목은 그대로.
}
function drawMarket() {
  const el = $id('ht-market'); if (!el) return;
  const got = mk.data?.asOf ? stamp(mk.data.asOf) : '';
  const tipText = `${MARKET_TIP}\n시세: 네이버 증권${got ? ` · ${got} 가져옴` : ''} · 늦을 수 있음 · AI 요약은 11-27부터 멈춤`;
  el.innerHTML = `<header><h3>오늘 시장 ${tip(tipText)}</h3><span class="ht-when">${link(SRC_URL, '네이버 증권')}</span></header><ul class="ht-lines">${indexLine()}</ul>${mineBlock()}${upcomingBlock()}`;
}
$id('ht-market')?.addEventListener('click', e => { const b = e.target.closest?.('[data-open-stock]'); if (b) window.dispatchEvent(new CustomEvent('teamquant:open-stock', { detail: { symbol: b.dataset.openStock } })); });

// ── 이벤트 ───────────────────────────────────────────────────
let mineTimer = 0;
const redrawMine = () => { clearTimeout(mineTimer); mineTimer = setTimeout(drawMarket, 150); };
window.addEventListener('teamquant:asset-snapshot', () => { scheduleCompare(); redrawMine(); });
window.addEventListener('teamquant:asset-clear', () => { errorAt = Date.now(); scheduleCompare(); redrawMine(); }); // 지운 뒤 팀 모의계좌가 다시 뜰 때까지 잠깐 기다린다
window.addEventListener('teamquant:home-history', () => scheduleCompare());
window.addEventListener('teamquant:core-ready', () => scheduleCompare());
window.addEventListener('teamquant:connection', e => { if (e.detail?.status === 'error') errorAt = Date.now(); scheduleCompare(); });
window.addEventListener('teamquant:brief', redrawMine);
// 이슈 화면이 같은 자료를 이미 받았으면 그것을 쓴다(요청을 줄인다).
window.addEventListener('teamquant:issues', e => { if (e.detail) { mk.issues = e.detail; mk.issuesAt = Date.now(); if (mk.at) drawMarket(); } });
window.addEventListener('teamquant:page', () => { if (onHome() && Date.now() - mk.at > 5 * 60e3) void loadMarket(true); });
setInterval(() => { if (document.visibilityState === 'visible' && onHome()) void loadMarket(true); }, 5 * 60e3);
void renderCompare();
void loadMarket();
