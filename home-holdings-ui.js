// 홈 '종목별 수익률' 카드(2026-11-26 사용자 요청: 넓은 화면 오른쪽 맨 위에 종목별 수익률 · 그래프). brief-ui.js 가 같은 보유 스냅샷으로 부른다.
// 줄마다: 이름(누르면 종목 상세) · 비중 · 가운데 0 선에서 좌우로 뻗는 수익률 막대 · 수익률과 원 손익 · 오늘 등락. 계산은 lib/holdings-view.js(node 시험).
// 매수·매도 권유를 하지 않는다. 브라우저에 남기는 것은 고른 정렬 하나뿐이다(보유 정보는 저장하지 않음).
import { tip } from '/tooltip-ui.js';
import { holdingsView } from '/lib/holdings-view.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MINUS = '−';
const tone = v => !Number.isFinite(v) ? '' : v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
const pct = (v, d = 2) => { if (!Number.isFinite(v)) return '—'; const r = Number(v.toFixed(d)); return `${r > 0 ? '+' : r < 0 ? MINUS : ''}${Math.abs(r).toFixed(d)}%`; };
const weight = v => !Number.isFinite(v) ? '—' : v > 0 && v < 0.5 ? '1% 미만' : `${v < 10 ? v.toFixed(1) : v.toFixed(0)}%`;
const scaleText = v => `${Number.isInteger(v) ? v : Number(v.toPrecision(3))}%`;
const SORT_KEY = 'tq:home-holdings:sort', LIMIT = 10;
// 2026-11-29 초보용: '비중' → '계좌의 %', '비중순' → '많이 가진 순'(정렬 키 'weight'·저장 키는 그대로).
const SORTS = [['weight', '많이 가진 순'], ['return', '수익률순']];
let sort = (() => { try { return localStorage.getItem(SORT_KEY) === 'return' ? 'return' : 'weight'; } catch { return 'weight'; } })();
let expanded = false, last = null;

// 2026-11-29 초보용: ⓘ는 1~2문장 + 예 하나. 비중·오늘 뜻은 표 머리 ⓘ로 나눴다.
const TIP = '산 값의 평균보다 지금 얼마나 올랐는지입니다(미국 주식은 달러 기준). 오른쪽 빨강은 이익, 왼쪽 파랑은 손실입니다. 예: 10만 원에 사서 11만 원이면 +10%.';
const TIP_WEIGHT = '전체 돈(현금 포함)에서 이 종목이 차지하는 몫입니다(현금을 모르면 주식끼리 나눈 몫). 예: 1억 원 중 2,100만 원이면 21%.';
const TIP_DAY = '어제 장이 끝날 때보다 오늘 얼마나 올랐는지입니다.';
const head = (body = '') => `<header><h3 id="hh-title">종목별 수익률 ${tip(TIP)}</h3>${body}</header>`;

/**
 * @param host  #hm-holdings
 * @param state 'none'(계좌 확인 중) | 'clear'(지움) | 'ok'
 * @param data  {positions, fxRate, cashKrw, dayPct, total:{pnl,returnPct,basis}, asOf, won, signedWon}
 */
export function renderHoldings(host, state, data = null) {
  if (!host) return;
  last = { host, state, data };
  if (!host.dataset.hhBound) { host.dataset.hhBound = '1'; host.addEventListener('click', onClick); }
  if (state !== 'ok') { expanded = false; host.innerHTML = head() + `<p class="hm-empty">${state === 'clear' ? '화면의 자산 정보를 지웠습니다.' : '계좌를 불러오는 중입니다.'}</p>`; return; }
  const { positions = [], fxRate = null, cashKrw = null, dayPct = {}, total = null, asOf = '', won, signedWon } = data;
  if (!positions.length) { host.innerHTML = head() + `<p class="hm-empty">보유 주식이 없습니다.${Number.isFinite(cashKrw) ? ` 현금 ${esc(won(cashKrw))}` : ''}</p>`; return; }
  const v = holdingsView(positions, { fxRate, cashKrw, dayPct, sort, limit: LIMIT, expanded });
  const seg = `<div class="ht-seg" role="group" aria-label="정렬">${SORTS.map(([k, label]) => `<button type="button" data-hh-sort="${k}" aria-pressed="${k === sort}">${label}</button>`).join('')}</div>`;
  const n = v.rows.length + v.hidden;
  // 2026-11-27 보완 2: '미국 주식 수익률은 달러 기준'은 제목 ⓘ(TIP)와 같은 말이라 뺐다.
  const meta = [asOf ? `${asOf} 기준` : '', `${n}종목${v.cash ? ' + 현금' : ''}`].filter(Boolean).join(' · ');
  const row = r => {
    const bar = v.bars.get(r.symbol), w = bar ? bar.widthPct.toFixed(1) : '0';
    return `<tr><th scope="row"><button type="button" class="ht-name hh-name" data-open-stock="${esc(r.symbol)}" title="${esc(r.name)}">${esc(r.name)}</button><small>계좌의 ${weight(r.weightPct)}</small></th>
      <td class="hh-bar" aria-hidden="true"><span class="hh-track">${bar && bar.side !== 'flat' ? `<i class="${bar.side}" style="--w:${w}%"></i>` : ''}</span></td>
      <td class="num"><b class="${tone(r.returnPct)}">${pct(r.returnPct, 1)}</b><small class="${tone(r.pnlKrw)}">${Number.isFinite(r.pnlKrw) ? esc(signedWon(r.pnlKrw)) : '산 값 모름'}</small></td>
      <td class="num hh-day ${tone(r.dayPct)}">${pct(r.dayPct, 1)}</td></tr>`;
  };
  const cashRow = v.cash ? `<tr class="hh-cash"><th scope="row">현금<small>계좌의 ${weight(v.cash.weightPct)}</small></th><td class="hh-bar" aria-hidden="true"></td><td class="num" colspan="2"><small>${esc(won(v.cash.valueKrw))}</small></td></tr>` : '';
  // 합계: 예전 계좌 띠 '평가 손익(보유 중)'과 같은 값(holdingsReturn)을 먼저 쓴다(2026-11-29 띠에서는 빼기로 함 · usability-7). 없으면 줄 손익의 합.
  const useR = total && Number.isFinite(total.pnl), tPnl = useR ? total.pnl : v.total.pnlKrw, tPct = useR ? total.returnPct : v.total.returnPct;
  const tTip = useR && total.basis === 'purchase_fx' ? '지금 가진 종목의 손익을 더한 값입니다(판 종목·현금 제외). 토스 앱 합계처럼 미국 주식은 산 날 환율로 계산해 위 줄들의 합과 조금 다를 수 있습니다.' : `지금 가진 종목의 손익을 더한 값입니다(판 종목·현금 제외).${v.total.counted < v.total.of ? ` 산 값을 아는 ${v.total.counted}종목(${v.total.of}종목 중)만 더했습니다.` : ''}`;
  const more = v.hidden > 0 ? `<button type="button" class="text-button hh-more" data-hh-more aria-expanded="false">나머지 ${v.hidden}개 보기</button>` : expanded && n > LIMIT ? `<button type="button" class="text-button hh-more" data-hh-more aria-expanded="true">접기</button>` : '';
  host.innerHTML = head(seg) + `<p class="ht-meta">${esc(meta)}</p>
    <table class="hh">
      <caption class="tq-vh">종목별 수익률 · ${sort === 'return' ? '수익률 높은 순' : '많이 가진 순'}</caption>
      <colgroup><col><col class="hh-c-bar"><col class="hh-c-ret"><col class="hh-c-day"></colgroup>
      <thead><tr><th scope="col">종목 · 계좌의 % ${tip(TIP_WEIGHT)}</th><th scope="col" class="hh-axis-h"><span class="tq-vh">수익률 막대(글자 값과 같음)</span><span class="hh-axis" aria-hidden="true"><span>${MINUS}${scaleText(v.scale)}</span><span>0</span><span>+${scaleText(v.scale)}</span></span></th><th scope="col" class="num">수익률 · 손익</th><th scope="col" class="num">오늘 ${tip(TIP_DAY)}</th></tr></thead>
      <tbody>${v.rows.map(row).join('')}${cashRow}</tbody>
      <tfoot><tr><th scope="row">가진 종목 손익 합계 ${tip(tTip)}</th><td class="hh-bar" aria-hidden="true"></td><td class="num"><b class="${tone(tPnl)}">${Number.isFinite(tPnl) ? esc(signedWon(tPnl)) : '—'}</b><small class="${tone(tPct)}">${pct(tPct, 1)}</small></td><td></td></tr></tfoot>
    </table>${more}`;
}

function onClick(e) {
  const s = e.target.closest?.('[data-hh-sort]');
  if (s) { const k = s.dataset.hhSort; if (k !== sort && SORTS.some(([x]) => x === k)) { sort = k; try { localStorage.setItem(SORT_KEY, k); } catch { /* 기억 못 해도 이번 화면은 바뀐다 */ } redraw('[data-hh-sort="' + k + '"]'); } return; }
  if (e.target.closest?.('[data-hh-more]')) { expanded = !expanded; redraw('[data-hh-more]'); return; }
  const b = e.target.closest?.('[data-open-stock]');
  if (b) window.dispatchEvent(new CustomEvent('teamquant:open-stock', { detail: { symbol: b.dataset.openStock } }));
}
// 다시 그린 뒤 누른 버튼에 초점을 되돌린다(키보드 사용자가 자리를 잃지 않게).
function redraw(focusSel) { if (!last) return; renderHoldings(last.host, last.state, last.data); last.host.querySelector(focusSel)?.focus(); }
