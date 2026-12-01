// 포트폴리오 화면(예전 "보유 종목·거래"): 보유 종목의 지표와 비중을 내 규칙·기준과 비교해 보는 곳(매수·매도 판단 아님 · 2026-11-27 LEGAL 4.3).
// 왼쪽: 종목 점검 표(투자 지표 + 지표 요약), 종목별로 맞았던 매매 방식. 오른쪽: 현금 기록(PC 저장), 자산 구성, 비중 점검.
// 예전 표·주문 이력·고급 도구는 지우지 않고 맨 아래 "원자료"에 접어 둔다.
import { fundamentals, candles, indexSeries, getStyle, setStyle } from '/lib/client-data.js';
import { scoreStock, STYLES } from '/lib/stock-score.js';
import { advisePortfolio, weightRule } from '/lib/portfolio-advice.js';
import { normalizeRules } from '/lib/core-rules.js';
import { findBestFit, periodStart } from '/lib/strategy-lab.js';
import { privateRead } from '/bridge-client.js';
import { tip } from '/tooltip-ui.js';
import { classify } from '/lib/sectors.js';

// 2026-11-29(usability-5 · design-8): 화면 표기만 고친다(자료는 그대로). 원문 이름·지표 API 업종이 초보에게 뜻이 없거나 틀린 것.
const NAME_FIX = { SPY: 'S&P500 ETF (SPY)', VOO: 'S&P500 ETF (VOO)', IVV: 'S&P500 ETF (IVV)', QQQ: '나스닥100 ETF (QQQ)' };
const SECTOR_FIX = { AMZN: '온라인 소매' }; // 지표 API 업종 번역이 '백화점'으로 나옴
const symCode = s => String(s || '').toUpperCase();
const displayName = p => NAME_FIX[symCode(p.symbol)] || p.name;
/** 업종 표기: 지수·채권 ETF 는 '-' 대신 '지수 ETF'·'채권 ETF'(lib/sectors.js classify 와 같은 분류). */
function sectorLabel(p, f) {
  const id = classify(p.symbol, p.name || '');
  if (id === 'index') return '지수 ETF';
  if (id === 'bond') return '채권 ETF';
  const s = SECTOR_FIX[symCode(p.symbol)] || (f?.sector && !/^[-–—\s]*$/.test(f.sector) ? f.sector : null);
  return s || (f?.isEtf ? 'ETF' : null);
}

const $ = s => root.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = v => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
const pct = (v, d = 1) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}%` : '—'; // 2026-11-29: 빼기는 '−'(design-10)
const won = v => { if (!Number.isFinite(v)) return '—'; const a = Math.abs(v), s = v < 0 ? '−' : ''; return a >= 1e8 ? `${s}${(a / 1e8).toFixed(2)}억 원` : a >= 1e4 ? `${s}${Math.round(a / 1e4).toLocaleString('ko-KR')}만 원` : `${s}${Math.round(a).toLocaleString('ko-KR')}원`; };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const STANCE_CLASS = { buy: 's-buy', hold: 's-hold', trim: 's-trim', unknown: 's-unknown' };

const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/lab.css?v=20261129'; document.head.append(css);

const root = document.createElement('section'); root.className = 'pf'; root.id = 'portfolio';
root.innerHTML = `
<div class="pf-empty" id="pf-empty" hidden><b>계좌 연결 전</b><button type="button" class="primary" data-go-home>홈에서 계좌 연결</button><button type="button" class="secondary" data-demo-start>예시로 보기</button></div>
<div class="hm-demo" id="pf-demo" hidden><b id="pf-demo-name">예시 자산</b>${tip('현금 기록은 저장하지 않습니다.')}<button type="button" class="text-button" id="pf-demo-stop" data-demo-stop>예시 끄기</button></div>
<div class="pf-style"><span>투자 성향 ${tip(Object.values(STYLES).map(x => `${x.label}: ${x.desc}`).join('\n'))}</span><div class="lt-seg" role="radiogroup">${Object.entries(STYLES).map(([k, s]) => `<label><input type="radio" name="pf-style" value="${k}"><span>${s.label}</span></label>`).join('')}</div></div>
<div class="pf-grid">
  <div class="pf-main">
    <article class="pf-card"><header><h3>종목 점검 <span id="pf-how-tip"></span></h3></header>
      <div class="table-wrap"><table class="pf-table"><thead><tr><th>종목</th><th>계좌의 % ${tip('전체 돈(현금을 기록했으면 현금 포함)에서 이 종목이 차지하는 몫입니다. 예: 1억 원 중 2,100만 원이면 21%.')}</th><th>수익률 ${tip('산 값의 평균보다 지금 얼마나 올랐는지입니다. 예: 10만 원에 사서 11만 원이면 +10%.')}</th><th>PER ${tip('주가가 회사 1년 이익의 몇 배인지입니다(낮을수록 싸다는 뜻). 예: PER 20배 = 지금 이익으로 20년 벌어야 주가만큼.')}</th><th>ROE ${tip('회사가 가진 돈으로 1년에 몇 %를 벌었는지입니다. 예: 100억 원으로 15억 원을 벌면 15%.')}</th><th>배당률 ${tip('1년 배당금을 주가로 나눈 값입니다. 예: 10만 원 주식에 배당 3,000원이면 3%.')}</th><th>매출 성장률 ${tip('지난해 매출이 그 전 해보다 늘어난 비율입니다.')}</th><th>목표주가까지 ${tip('증권사들이 낸 목표 주가 평균이 지금 주가보다 몇 % 위인지입니다. 예상치라 참고만 하고 주문에 쓰지 않습니다. 예: 지금 10만 원, 목표가 평균 12만 원이면 +20%.')}</th><th>지난 1년 나았던 방식 ${tip('지난 1년 동안 4가지 사고파는 방식과 그냥 들고 있기를 종목마다 비교해 가장 나았던 것입니다. 지난 결과라 앞으로도 같다는 보장은 없습니다.')}</th><th>지표 요약 ${tip("PER·ROE 같은 숫자를 좋음·보통·나쁨으로 매겨 합친 결과입니다. 예: 좋은 숫자가 많으면 '좋은 지표가 많음'.")}</th></tr></thead><tbody id="pf-rows"><tr><td colspan="10" class="pf-muted">계좌를 불러오면 점검합니다.</td></tr></tbody></table></div>
      <p id="pf-fit" class="pf-fit-sum"></p>
    </article>
  </div>
  <aside class="pf-side">
    <article class="pf-card"><header><h3>현금 ${tip('증권 계좌에 남은 돈·CMA·투자용 통장 합계입니다. 이 PC에만 기록되고 서버에는 저장하지 않습니다.')}</h3></header>
      <form id="pf-cash-form" class="pf-cash"><input id="pf-cash" inputmode="numeric" autocomplete="off" placeholder="금액 (원)" aria-label="현금 (원)"><input id="pf-cash-note" maxlength="60" placeholder="메모 (선택)" aria-label="메모"><button class="primary" type="submit">현금 저장</button></form>
      <p id="pf-cash-state" class="pf-muted" role="status"></p><ol id="pf-cash-log" class="pf-cash-log"></ol></article>
    <article class="pf-card"><header><h3>자산 구성</h3></header><div id="pf-mix"><p class="pf-muted">계좌를 불러오면 표시합니다.</p></div></article>
    <article class="pf-card pf-advice"><header><h3>비중 점검 <span id="pf-advice-tip"></span></h3></header><div id="pf-advice"><p class="pf-muted">종목 점검과 현금 기록으로 계산합니다.</p></div></article>
  </aside>
</div>`;
const raw = document.createElement('details'); raw.className = 'pf-raw'; raw.innerHTML = '<summary>자세히 (보유 내역)</summary>';

function mount() {
  const page = document.querySelector('#toss'), head = page?.querySelector(':scope > .page-head');
  if (!page || !head) return false;
  // 조회 중·실패 문구(#toss-status)가 머리 바로 아래에 보이도록 본문은 그 뒤에 둔다.
  if (!root.isConnected) { const status = page.querySelector(':scope > #toss-status'); (status || head).after(root); head.querySelector('h1').textContent = '내 포트폴리오'; }
  // 주문 내역(orders-ui #order-history)은 '자세히' 안에 숨기지 않고 따로 접어 둔다.
  for (const node of [...page.children]) if (![head, root, raw].includes(node) && node.id !== 'toss-status' && node.id !== 'order-history') raw.append(node);
  if (!raw.isConnected) page.append(raw);
  const orders = page.querySelector('#order-history'); if (orders && orders.previousElementSibling !== raw) raw.after(orders);
  page.classList.add('pf-page');
  return true;
}
if (!mount()) { const w = new MutationObserver(() => { if (mount()) w.disconnect(); }); w.observe(document.body, { childList: true, subtree: true }); }
window.addEventListener('teamquant:page', () => { if (root.isConnected) mount(); });

let snapshot = null, epoch = 0, cash = null, funds = new Map(), briefs = new Map(), fits = new Map(), style = getStyle();
const valueKrw = (v, c) => c === 'KRW' ? v : snapshot?.fx?.midRate ? v * snapshot.fx.midRate : null;
const cashAmount = () => (cash?.latest ? cash.latest.amount : null);
// 비중 열·지표 요약 라벨은 비중 점검과 같은 한도·기준(weightRule)을 쓴다(2026-11-27: 라벨의 '내 한도'가 성향 기준값이고 비중도 규칙 화면과 기준이 달랐다).
let wr = weightRule({});
function positions() {
  const exempt = planExempt();
  // 2026-11-29(usability-5): 핵심 지수 ETF 는 한 종목 최대에서 뺀다(결정 47 · 홈 점검과 같음). 계획의 capExempt 표시 또는 지수 ETF 분류.
  const list = (snapshot?.positions || []).map(p => ({ ...p, name: displayName(p), valueKrw: valueKrw(p.value, p.currency), capExempt: exempt.has(p.symbol) || classify(p.symbol, p.name || '') === 'index' }));
  const stocks = list.reduce((s, p) => s + (p.valueKrw || 0), 0);
  wr = weightRule({ stocks, cash: cashAmount(), style, rules: myRules() });
  for (const p of list) p.weightPct = wr.base ? (p.valueKrw || 0) / wr.base * 100 : null;
  return list.sort((a, b) => (b.valueKrw || 0) - (a.valueKrw || 0));
}
function judge(p) { const f = funds.get(p.symbol); return f && !f.error ? scoreStock(f, { style, price: p.price, brief: briefs.get(p.symbol), weightPct: p.weightPct, weightLimit: p.capExempt ? 100 : wr.single, limitMine: wr.mine }) : null; }

function renderStyle() {
  root.querySelectorAll('[name="pf-style"]').forEach(r => { r.checked = r.value === style; });
  // 2026-11-29: 초보용으로 줄임(1~2문장 + 예). 점수 경계값은 lib/stock-score.js 에 그대로 있다.
  $('#pf-how-tip').innerHTML = tip(`종목마다 PER·ROE·배당·매출 성장 같은 숫자를 좋음·보통·나쁨으로 매겨 고른 투자 성향에 맞게 합칩니다. 숫자가 좋아도 한 종목 최대 비율을 넘으면 '(한도 넘음)'을 붙입니다. 줄을 누르면 종목 상세가 열립니다.`);
}
root.querySelectorAll('[name="pf-style"]').forEach(r => r.onchange = () => setStyle(r.value));
window.addEventListener('teamquant:style', e => { style = e.detail; renderStyle(); renderAll(); });

function cell(v, fmt, good, bad) { if (!Number.isFinite(v)) return '<td class="pf-muted">—</td>'; return `<td class="${good(v) ? 'good' : bad(v) ? 'bad' : ''}">${fmt(v)}</td>`; }
function renderTable() {
  const list = positions();
  if (!list.length) { $('#pf-rows').innerHTML = '<tr><td colspan="10" class="pf-muted">보유 주식이 없습니다.</td></tr>'; return; }
  $('#pf-rows').innerHTML = list.map(p => {
    const f = funds.get(p.symbol), a = f?.annual || {}, j = judge(p), up = f?.targetPrice && p.price ? (f.targetPrice / p.price - 1) * 100 : null;
    const q = Number.isFinite(a.roe) ? a.roe : a.roa;
    return `<tr data-symbol="${esc(p.symbol)}" tabindex="0"><td><b>${esc(p.name)}</b><small>${esc(sectorLabel(p, f) || (f?.error ? '지표 없음' : f ? '분류 없음' : '…'))}</small></td><td>${Number.isFinite(p.weightPct) ? p.weightPct.toFixed(0) + '%' : '—'}</td><td class="${tone(p.returnPct)}">${pct(p.returnPct)}</td>
      ${f?.isEtf ? '<td class="pf-muted">ETF</td>' : cell(f?.forwardPer > 0 ? f.forwardPer : f?.per, v => v.toFixed(1) + '배', v => v > 0 && v < 12, v => v > 40 || v <= 0)}
      ${cell(q, v => v.toFixed(1) + '%' + (Number.isFinite(a.roe) ? '' : '<small>ROA</small>'), v => v >= 15, v => v < 5)}
      ${cell(f?.dividendYield, v => v.toFixed(2) + '%', v => v >= 3, () => false)}
      ${cell(a.revenueGrowth, v => pct(v), v => v >= 15, v => v < 0)}
      ${cell(up, v => pct(v, 0), v => v >= 15, v => v < 0)}
      ${fitCell(fits.get(p.symbol))}
      <td>${j ? `<span class="pf-stance ${STANCE_CLASS[j.stance]}">${esc(j.label)}</span><small>${esc(j.summary)}</small>` : f?.error ? '<span class="pf-stance s-unknown">지표 없음</span>' : '<span class="pf-muted">점검 중…</span>'}</td></tr>`;
  }).join('');
  $('#pf-rows').querySelectorAll('tr[data-symbol]').forEach(tr => { const open = () => window.dispatchEvent(new CustomEvent('teamquant:open-stock', { detail: { symbol: tr.dataset.symbol } })); tr.onclick = open; tr.onkeydown = e => { if (e.key === 'Enter' && !e.target.closest?.('.tip')) open(); }; /* 칸 안 ⓘ 에서 Enter 는 ⓘ 만 연다 */ });
}
// 종목별로 맞았던 매매 방식(지난 1년): 따로 카드를 두지 않고 종목 점검 표의 한 칸으로 보인다.
function fitCell(f) {
  if (!f) return '<td class="pf-muted">계산 중…</td>';
  // 2026-11-27 보완 2(R2): title(마우스 전용) 대신 누르면 열리는 ⓘ.
  if (!f.available) return `<td class="pf-muted">—${f.message ? tip(f.message) : ''}</td>`;
  const title = `${f.best.title} ${pct(f.best.return)} · 그냥 보유 ${pct(f.best.hold)}`;
  return f.fitsHold ? `<td class="pf-fit">그냥 보유${tip(title)}</td>`
    : `<td class="pf-fit">${esc(f.best.title)}${tip(title)}</td>`; // 2026-11-27: '지금 보유 중 / 현금 대기'는 매매 시점 신호처럼 읽혀 뺐다
}
function renderFit() {
  const list = positions(); if (!list.length) return;
  const rows = list.map(p => fits.get(p.symbol)), done = rows.filter(f => f?.available);
  if (!done.length) { $('#pf-fit').innerHTML = ''; return; }
  const hold = done.filter(f => f.fitsHold).length;
  $('#pf-fit').innerHTML = hold === rows.length
    ? `모든 종목에서 <b>그냥 보유</b>가 나았습니다 ${tip('사고팔 때보다 무엇을 얼마나 담을지(종목 점검)가 더 중요했습니다.')}`
    : `${rows.length}종목 중 그냥 보유가 나음 ${hold} · 다른 방식이 나음 ${done.length - hold}`;
}
// 규칙 화면에서 정한 내 한도(core-ui와 같은 저장 위치·기본값).
// 2026-11-29(usability-5 · design-8): 팀 모의계좌는 성향 기준 대신 팀 기본 규칙(홈 점검과 같은 한 종목 최대·현금 최소)으로 판정한다 — 홈 '✓'와 이 화면 '✕'가 반대로 나왔다.
function storedRules() {
  try { return JSON.parse(localStorage.getItem(`teamQuantRules:${sessionStorage.getItem('teamQuantSession') || 'guest'}${snapshot?.demo ? ':demo' : ''}`) || 'null'); } catch { return null; }
}
function myRules() {
  if (!snapshot) return null;
  if (snapshot.paper) return normalizeRules(snapshot.paperRules || {}).rules;
  return normalizeRules(storedRules()?.rules || {}).rules;
}
/** 계획에서 핵심 지수로 표시한 종목(capExempt). 팀 모의계좌는 지수 ETF 분류로 충분해 비워 둔다. */
function planExempt() {
  if (!snapshot || snapshot.paper) return new Set();
  const plan = storedRules()?.plan; return new Set(plan && typeof plan === 'object' ? Object.entries(plan).filter(([, v]) => v?.capExempt).map(([k]) => k) : []);
}
function renderSide() {
  const list = positions(), holdings = list.map(p => { const f = funds.get(p.symbol); return { name: p.name, valueKrw: p.valueKrw, sector: sectorLabel(p, f), capExempt: p.capExempt, country: p.currency === 'KRW' ? '국내' : '해외', dividendYield: f?.dividendYield }; });
  const a = advisePortfolio(holdings, { cash: cashAmount(), style, rules: myRules(), rulesName: snapshot?.paper ? '팀 규칙' : '내 규칙' });
  const parts = [['국내 주식', a.countries.find(c => c.label === '국내')?.value || 0, 'kr'], ['해외 주식', a.countries.find(c => c.label === '해외')?.value || 0, 'us'], ['현금', Number.isFinite(a.cash) ? a.cash : 0, 'cash']], total = parts.reduce((s, x) => s + x[1], 0);
  $('#pf-mix').innerHTML = `<p class="pf-total">${Number.isFinite(a.cash) ? '현금 포함 총자산' : '주식 평가액'} <b>${won(Number.isFinite(a.cash) ? a.total : a.stocks)}</b></p>
    <div class="pf-bar">${parts.filter(x => x[1] > 0).map(x => `<i class="${x[2]}" style="--w:${(x[1] / total * 100).toFixed(1)}%" title="${x[0]}"></i>`).join('')}</div>
    <ul class="pf-legend">${parts.map(x => `<li><i class="${x[2]}"></i>${x[0]}${x[2] === 'cash' && !Number.isFinite(a.cash) ? '<b>—</b><span>입력 전</span>' : `<b>${total ? (x[1] / total * 100).toFixed(0) : 0}%</b><span>${won(x[1])}</span>`}</li>`).join('')}</ul>
    ${a.sectors.length ? `<h4>업종 (주식 기준)</h4><ul class="pf-sectors">${a.sectors.filter(s => Number.isFinite(s.pct)).slice(0, 6).map(s => `<li><span>${esc(s.label)}</span><i style="--w:${s.pct.toFixed(1)}%"></i><b>${s.pct.toFixed(0)}%</b></li>`).join('')}</ul>` : ''}`;
  // 2026-11-29: 끝의 '지시 아님' 고지 문장은 뺐다(고지는 머리글 배지 하나 · 사용자 규칙).
  $('#pf-advice-tip').innerHTML = tip(a.targets.mine
    ? `${snapshot?.paper ? '팀 규칙' : '내 규칙'}: 한 종목 최대 ${a.targets.single}% · 현금 최소 ${a.targets.cash[0]}%(전체 돈 기준, 지수 ETF는 한 종목 최대에서 뺌). 한 업종 최대 ${a.targets.sector}%는 ${STYLES[style].label} 성향 기준입니다.`
    : `${STYLES[style].label} 성향 기준: 현금 ${a.targets.cash[0]}~${a.targets.cash[1]}% · 한 종목 최대 ${a.targets.single}%(지수 ETF는 뺌) · 한 업종 최대 ${a.targets.sector}%.`);
  $('#pf-advice').innerHTML = `<ol class="pf-actions">${a.actions.map(x => `<li>${esc(x)}</li>`).join('')}</ol><ul class="pf-checks">${a.checks.map(c => `<li class="t-${tone(c.tone)}"><b>${esc(c.title)}</b>${tip(c.text)}</li>`).join('')}</ul>`;
}
function renderAll() { if (!snapshot) return; renderTable(); renderFit(); renderSide(); }

// 현금 기록 (PC 저장)
function renderCash() {
  if (!cash) return;
  const l = cash.latest;
  // 2026-11-29(최종 검증): 팀 모의계좌로 볼 때는 저장 칸을 숨기고, 날짜는 오늘이 아니라 팀 기록 날짜(MM-DD)로 보인다.
  const team = Boolean(snapshot?.paper), form = $('#pf-cash-form'); if (form) form.hidden = team;
  const when = team && snapshot?.paperMeta?.asOf ? `${String(snapshot.paperMeta.asOf).slice(5, 10)} 기록` : l ? new Date(l.recordedAt).toLocaleDateString('ko-KR') : '';
  $('#pf-cash-state').textContent = l ? `마지막 기록 ${won(l.amount)} · ${when}${l.note ? ' · ' + l.note : ''}` : '아직 기록이 없습니다.';
  $('#pf-cash-log').innerHTML = cash.entries.slice(-5).reverse().map(e => `<li><span>${new Date(e.recordedAt).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}</span><b>${won(e.amount)}</b><small>${esc(e.note || '')}</small></li>`).join('');
  window.dispatchEvent(new CustomEvent('teamquant:cash', { detail: l ? { amount: l.amount, recordedAt: l.recordedAt } : null }));
}
// 현금이 바뀌면 비중 기준(총자산·주식 합계)도 바뀔 수 있어 표도 다시 그린다.
const afterCash = () => { renderCash(); if (snapshot) renderTable(); renderSide(); };
async function loadCash() { if (snapshot?.demo) { cash = { latest: { amount: snapshot.demoCash, note: snapshot.paper ? '팀 모의계좌 예수금' : '예시', recordedAt: new Date().toISOString() }, entries: [] }; afterCash(); return; } try { cash = await privateRead('cash-get'); afterCash(); } catch (e) { $('#pf-cash-state').textContent = `현금 기록을 불러오지 못했습니다: ${e.message}`; } }
$('#pf-cash').addEventListener('input', e => { const d = e.target.value.replace(/[^\d]/g, ''); e.target.value = d ? Number(d).toLocaleString('ko-KR') : ''; });
$('#pf-cash-form').onsubmit = async e => {
  e.preventDefault(); const amount = Number($('#pf-cash').value.replace(/[^\d]/g, ''));
  if (!$('#pf-cash').value.trim()) { $('#pf-cash-state').textContent = '금액을 적어 주세요.'; return; }
  if (snapshot?.demo) { cash = { latest: { amount, note: snapshot.paper ? '팀 모의계좌(저장 안 함)' : '예시', recordedAt: new Date().toISOString() }, entries: [] }; afterCash(); return; }
  try { cash = await privateRead('cash-set', { amount, note: $('#pf-cash-note').value.trim() }); $('#pf-cash').value = ''; $('#pf-cash-note').value = ''; afterCash(); }
  catch (err) { $('#pf-cash-state').textContent = `저장하지 못했습니다: ${err.message}`; }
};

async function build() {
  const run = ++epoch, list = positions(); funds = new Map(); fits = new Map();
  renderAll(); void loadCash();
  for (let k = 0; k < list.length; k += 3) {
    await Promise.all(list.slice(k, k + 3).map(async p => { try { funds.set(p.symbol, await fundamentals(p.symbol)); } catch (e) { funds.set(p.symbol, { error: e.message }); } }));
    if (run !== epoch) return; renderTable(); renderSide();
  }
  const from = periodStart(today(), 12);
  for (const p of list) {
    try { const d = await candles(p.symbol, p.currency), idx = await indexSeries(d.index[0]).catch(() => null); fits.set(p.symbol, findBestFit(d.candles, idx?.candles || [], from)); }
    catch (e) { fits.set(p.symbol, { available: false, message: e.message }); }
    if (run !== epoch) return; renderTable(); renderFit();
  }
}
window.addEventListener('teamquant:asset-snapshot', e => { snapshot = e.detail; void build(); });
window.addEventListener('teamquant:brief', e => { briefs.set(e.detail.symbol, e.detail.brief); if (snapshot) { renderTable(); renderSide(); } });
window.addEventListener('teamquant:asset-clear', () => { epoch++; snapshot = null; funds = new Map(); briefs = new Map(); fits = new Map(); $('#pf-rows').innerHTML = '<tr><td colspan="10" class="pf-muted">화면의 자산 정보를 지웠습니다.</td></tr>'; $('#pf-fit').innerHTML = ''; $('#pf-mix').innerHTML = ''; $('#pf-advice').innerHTML = ''; });
renderStyle();
let connection = 'unknown';
function syncState() { $('#pf-empty').hidden = !(!snapshot && connection === 'error'); $('#pf-demo').hidden = !snapshot?.demo; $('#pf-demo-name').textContent = snapshot?.paper ? '팀 모의계좌' : '예시 자산'; $('#pf-demo-stop').hidden = !!snapshot?.paper; /* 팀 모의계좌도 demo 표식이 있어 이름을 맞춘다(2026-11-27) */ root.classList.toggle('pf-state-empty', !snapshot && connection === 'error'); }
window.addEventListener('teamquant:connection', e => { connection = e.detail?.status || 'unknown'; syncState(); });
window.addEventListener('teamquant:asset-snapshot', syncState);
window.addEventListener('teamquant:asset-clear', () => { connection = 'error'; cash = null; syncState(); });
root.addEventListener('click', e => { if (e.target.closest('[data-go-home]')) document.querySelector('[data-workspace="home"]')?.click(); });
