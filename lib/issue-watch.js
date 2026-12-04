// 긴급 대응 감시(PC 서버 전용 · 2026-11-12 결정 26). 위성 종목의 공시를 10분마다 읽어 등급을 매기고, 엔진에 "추가 매수 정지"(주의) 또는 "절반 축소"(긴급)를 건다.
// 왜 공시인가: 뉴스 해석은 오탐이 많고 이미 가격에 반영된 뒤다. 공시 유형은 사실이고 근거 카드의 깨짐 조건(횡령·배임·감사의견·거래정지·계약 해지…)과 바로 대응된다. 뉴스·발언(예: 경영자 발언)은 v1 에서 다루지 않는다.
// 행동은 엔진이 제한한다(lib/paper-live.js setIssue): 위성 종목만 · 추가 매수 정지 또는 계획 비중 절반 · 핵심 지수는 건드리지 않음 · 주문은 평소의 주문 보호를 그대로 거친다. 이 파일은 주문을 만들지 않는다.
// 판정은 규칙(정규식·8-K 항목 번호)이다. AI 판정은 붙이지 않았다 — 같은 입력에 같은 결과가 나오고 비용이 없다. 한계: 제목만 보므로 규모(유상증자 금액 등)는 모른다 → 규모가 필요한 것은 '주의'로만 둔다.
export const ISSUE_WATCH_VERSION = 'IW1-2026-11-12';
const KR_URGENT = [[/횡령|배임/, '횡령·배임'], [/의견\s*거절|감사의견.*(한정|부적정)|감사보고서.*(거절|한정|부적정)/, '감사의견 문제'], [/상장폐지|관리종목|매매거래\s*정지|거래정지/, '거래정지·상장폐지 관련'], [/회생절차|파산|부도|영업정지/, '회생·부도·영업정지'], [/불성실공시법인\s*지정(?!\s*예고)/, '불성실공시법인 지정'], [/(단일판매|공급계약).*해지/, '주요 계약 해지']];
const KR_CAUTION = [[/유상증자/, '유상증자'], [/전환사채|신주인수권부사채|교환사채/, '주식 관련 사채 발행'], [/소송|가처분/, '소송'], [/불성실공시법인\s*지정\s*예고|조회공시/, '거래소 조회·예고'], [/영업\(?잠정\)?실적.*정정|정정.*(실적|매출)/, '실적 정정'], [/최대주주\s*변경|대표이사\s*변경/, '지배구조 변경'], [/감자/, '감자']];
// 미국 8-K 항목: 4.02 재무제표 신뢰 불가 · 1.03 파산 → 긴급. 3.01 상장 유지 요건 미달 통지(거래소 이전에도 쓰여 제목 없이 구분 못 함 · 12-04 API 검토로 주의로 내림) · 4.01 감사인 변경 · 5.02 임원 사임·해임 · 2.06 대규모 손상 · 1.02 주요 계약 종료 · 2.04 채무 조기상환 사유 → 주의.
const US_URGENT = { '4.02': '재무제표 신뢰 불가(8-K 4.02)', '1.03': '파산·관리(8-K 1.03)' };
const US_CAUTION = { '3.01': '상장 유지 요건 미달 통지 또는 거래소 이전(8-K 3.01)', '4.01': '감사인 변경(8-K 4.01)', '5.02': '임원 사임·선임(8-K 5.02)', '2.06': '대규모 손상(8-K 2.06)', '1.02': '주요 계약 종료(8-K 1.02)', '2.04': '채무 조기상환 사유(8-K 2.04)' };

/** 공시 한 건 → { level: 'urgent' | 'caution' | 'watch', reason }. market 'KR' 은 제목, 'US' 는 form·items. */
export function gradeDisclosure({ market, title = '', form = '', items = '' } = {}) {
  if (market === 'US') {
    if (!/^8-K/.test(form)) return { level: 'watch', reason: form || '공시' };
    const its = String(items).split(',').map(s => s.trim()).filter(Boolean), u = its.find(i => US_URGENT[i]), c = its.find(i => US_CAUTION[i]);
    return u ? { level: 'urgent', reason: US_URGENT[u] } : c ? { level: 'caution', reason: US_CAUTION[c] } : { level: 'watch', reason: `8-K ${its.join(', ')}` };
  }
  const t = String(title); // 기재정정은 원 공시와 같은 등급으로 본다(제목에 원 공시 이름이 들어 있다)
  // 해제·병합·분할이 든 제목(거래정지해제 · 관리종목지정해제 · 액면분할에 따른 매매거래정지)은 긴급이 아니다 → 주의로 낮춘다(12-04 API 검토)
  for (const [re, reason] of KR_URGENT) if (re.test(t)) return /해제|병합|분할/.test(t) ? { level: 'caution', reason: `${reason}(해제·병합·분할 — 주의로 낮춤)` } : { level: 'urgent', reason };
  for (const [re, reason] of KR_CAUTION) if (re.test(t)) return { level: 'caution', reason };
  return { level: 'watch', reason: '일반 공시' };
}

/** SEC 최근 제출 목록(8-K 만). User-Agent 는 SEC 요구 사항(연락처 형식) — 개인 이메일을 쓰지 않는다 · 연구 스크립트와 같은 이름(주소 형식은 SEC 가 403 으로 거부함 · 2026-11-12 확인). */
export async function fetchSecFilings(cik, { days = 5, now = new Date(), fetchImpl = fetch } = {}) {
  const url = `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`;
  const r = await fetchImpl(url, { headers: { 'User-Agent': 'TeamQuant academic research prototype', Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`SEC 응답 ${r.status}`);
  const f = (await r.json()).filings?.recent || {}, from = new Date(now.getTime() - days * 864e5).toISOString().slice(0, 10), out = [];
  for (let i = 0; i < (f.form || []).length; i++) { if (!/^8-K/.test(f.form[i]) || !(f.filingDate[i] >= from)) continue; const acc = String(f.accessionNumber[i] || '');
    out.push({ date: f.filingDate[i], form: f.form[i], items: f.items?.[i] || '', title: `${f.form[i]} ${f.items?.[i] || ''}`.trim(), link: acc ? `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${f.primaryDocument?.[i] || ''}` : null }); }
  return out;
}

/**
 * @param engine  { setIssue({symbol, level, reason, source, date, link}) → {applied, …} }  (paper-live)
 * @param symbols () → [{symbol, market:'KR'|'US', name}]  감시 대상(위성 종목)
 * @param fetchKR (code, {days, now}) → [{date,title,link}]   · fetchUS (symbol, {days, now}) → [{date,form,items,title,link}]
 * 조회 실패는 그 종목만 건너뛴다(다음 주기에 다시). 같은 공시는 엔진이 한 번만 받는다(열쇠 = 종목·날짜·제목).
 */
export const DROP_PP = 8;
const NEWS_RISK = [[/횡령|배임|분식/, '회계·횡령'], [/구속|기소|압수수색|검찰\s*수사/, '수사'], [/수출\s*(규제|통제|금지)|제재/, '규제·제재'], [/리콜|결함/, '리콜'], [/해킹|유출/, '보안 사고'], [/파업/, '파업'], [/경영권\s*분쟁|사임|해임/, '경영진'], [/과징금|담합|집단\s*소송|소송|제소/, '소송·과징금']];
// 뉴스 낱말의 경중(2026-11-17 결정 45): 근거(수요·고객·지배구조·규제)와 닿는 것만 '주의'(추가 매수 정지). 소송·과징금·파업은 '기록'만 — 전례상 규모가 이익의 1% 안쪽이고(D램 담합 2005년 벌금 1.85억 달러 vs 분기 영업이익 수십조),
// 판결까지 수년이라 매수를 막을 근거가 못 된다. 금액이 큰 소송은 공시(DART '소송등의 제기'는 자기자본 5% 이상만 공시)로 들어와 '주의'가 된다. 종목별 판정은 하락 매수 검증 카드(data/dip-cards.json)가 덧씌운다.
const NEWS_NOTE = new Set(['소송·과징금', '파업']);
export const newsLevel = label => (NEWS_NOTE.has(label) ? 'note' : 'caution');
/** 뉴스 제목 한 줄 → 위험 낱말 이름 또는 null. 회사 이름이 제목에 있어야 한다(다른 회사 기사 오탐 방지). */
/** 회사 이름 대신 사람 이름으로 제목에 나오는 경우(종목 → 별칭). */
export const NEWS_ALIAS = { NVDA: ['젠슨 황', '젠슨황'] };
const cleanName = n => String(n || '').replace(/\s*\(.*\)\s*$/, '').trim();
/** 조건: ① 회사 이름(또는 별칭)이 위험 낱말보다 앞에 있다 ② 위험 낱말에 더 가까운 다른 감시 종목 이름(others)이 없다.
 *  2026-11-13 오탐: "젠슨 황 사임에도 … 삼성전자·SK하이닉스 급등"이 삼성전자·SK하이닉스의 경영진 이슈로 잡혔다. 낱말이 이름보다 앞에 오는 제목은 놓치지만, 뉴스는 주의까지만이고 공시가 주 경로다. */
/** 뉴스 주의에 필요한 서로 다른 언론사 수(2026-11-13 결정 32). */
export const NEWS_MIN_SOURCES = 2;
const hostOf = n => { try { return new URL(n.link).hostname.replace(/^www\./, ''); } catch { return 'title:' + String(n.title || '').slice(0, 40); } };
export function gradeNews(name, title = '', { aliases = [], others = [] } = {}) {
  const t = String(title), mine = [cleanName(name), ...aliases].filter(Boolean); if (!mine.some(k => t.includes(k))) return null;
  const gap = (keys, at) => { let best = Infinity; for (const k of keys) for (let i = t.indexOf(k); i >= 0 && i < at; i = t.indexOf(k, i + 1)) best = Math.min(best, Math.max(0, at - i - k.length)); return best; };
  for (const [re, label] of NEWS_RISK) { const m = re.exec(t); if (!m) continue; const own = gap(mine, m.index); if (own === Infinity || gap(others.filter(Boolean), m.index) < own) continue; return label; }
  return null;
}
const issueAlive = (engine, symbol) => (engine.issues ? engine.issues() : []).some(x => x.symbol === symbol);
export function createIssueWatch({ engine, symbols, fetchKR, fetchUS, priceDrop = null, news = null, now = () => Date.now(), days = 3, gapMs = 400, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  async function scan() {
    const out = { checked: 0, failed: 0, events: [] }, at = new Date(now());
    const all = symbols() || [];
    for (const s of all) {
      const opt = { aliases: NEWS_ALIAS[s.symbol] || [], others: all.filter(x => x.symbol !== s.symbol).flatMap(x => [cleanName(x.name), ...(NEWS_ALIAS[x.symbol] || [])]).filter(k => (/[가-힣]/.test(k) ? k.length >= 2 : k.length >= 3)) }; // 12-04 API 검토: 기아·한화 같은 2글자 한글 이름도 다른 회사 판정에 쓴다
      let list; try { list = s.market === 'US' ? await fetchUS(s.symbol, { days, now: at }) : await fetchKR(s.symbol, { days, now: at }); out.checked++; } catch { out.failed++; continue; }
      for (const d of list || []) { const g = gradeDisclosure({ market: s.market, ...d }); if (g.level === 'watch') continue;
        const r = engine.setIssue({ symbol: s.symbol, name: s.name, level: g.level, reason: `${g.reason}: ${String(d.title).slice(0, 80)}`, source: s.market === 'US' ? 'SEC' : 'DART', date: d.date, link: d.link || null });
        if (r?.applied) out.events.push({ symbol: s.symbol, level: g.level, reason: g.reason, date: d.date }); }
      // 가격 급락(하루 수익이 그 나라 지수보다 8%p 이상 나쁨) · 뉴스 제목(회사 이름 + 위험 낱말) → 주의(추가 매수 정지)까지만. 뉴스·가격으로는 팔지 않는다.
      try { const p = priceDrop ? await priceDrop(s) : null; if (p && p.dropPp <= -DROP_PP) { const r = engine.setIssue({ symbol: s.symbol, name: s.name, level: 'caution', reason: `가격 급락: 지수 대비 ${p.dropPp.toFixed(1)}%p`, source: '시세', date: p.date }); if (r?.applied) out.events.push({ symbol: s.symbol, level: 'caution', reason: '가격 급락', date: p.date }); } } catch { }
      // 걸려 있는 뉴스 주의를 지금 기준으로 다시 본다: 저장된 제목이 더는 이 회사 기사로 판정되지 않으면 푼다(기준이 바뀌었을 때 옛 오탐이 14일 남지 않게).
      try { const cur = (engine.issues ? engine.issues() : []).find(x => x.symbol === s.symbol), m = cur && cur.source === '뉴스' ? /^뉴스\(([^)]*)\): (.*)$/.exec(cur.reason || '') : null;
        if (m) { const g2 = gradeNews(s.name, m[2], opt);
          if (!g2) { engine.clearIssue(s.symbol, `뉴스 주의 해제: 다른 회사 기사로 다시 판정 — ${m[2].slice(0, 60)}`); out.events.push({ symbol: s.symbol, level: 'cleared', reason: '뉴스 재판정', date: cur.date }); }
          // 기준이 바뀌어 지금은 '기록'인 낱말(소송·과징금 등)에 걸린 옛 주의는 기록으로 내린다(매수 정지 해제).
          else if (cur.noAdd !== false && cur.level !== 'urgent' && newsLevel(g2) === 'note') { engine.clearIssue(s.symbol, `뉴스 주의 → 기록: ${g2}은 근거와 무관(규모 작음)`); engine.setIssue({ symbol: s.symbol, name: s.name, level: 'note', reason: `뉴스(${g2} · 기록): ${m[2].slice(0, 80)}`, source: '뉴스', date: cur.date, link: cur.link || null, sources: cur.sources || null }); out.events.push({ symbol: s.symbol, level: 'note', reason: '뉴스 재판정(기록)', date: cur.date }); } } } catch { }
      try { const hits = {}; for (const n of (news ? await news(s) : []) || []) { const g = gradeNews(s.name, n.title, opt); if (!g) continue; const h = hits[g] ||= { src: new Set(), first: n }; h.src.add(hostOf(n)); }
        const best = Object.entries(hits).sort((a, b) => b[1].src.size - a[1].src.size)[0], strong = best && best[1].src.size >= NEWS_MIN_SOURCES;
        // 기준 전(출처 수 없이) 걸린 뉴스 주의: 지금 뉴스에서 2곳 이상 보도가 없으면 푼다.
        const cur = (engine.issues ? engine.issues() : []).find(x => x.symbol === s.symbol); if (cur && cur.source === '뉴스' && cur.sources == null && !strong && issueAlive(engine, s.symbol)) { engine.clearIssue(s.symbol, `뉴스 주의 해제: 보도 1곳뿐(기준 2곳 이상) — ${String(cur.reason || '').slice(0, 60)}`); out.events.push({ symbol: s.symbol, level: 'cleared', reason: '보도 1곳', date: cur.date }); }
        if (strong) { const [g, h] = best, n = h.first, lv = newsLevel(g); const r = engine.setIssue({ symbol: s.symbol, name: s.name, level: lv, reason: `뉴스(${g}): ${String(n.title).slice(0, 80)}`, source: '뉴스', date: n.date, link: n.link || null, sources: h.src.size }); if (r?.applied) out.events.push({ symbol: s.symbol, level: lv, reason: `뉴스(${g}·${h.src.size}곳)`, date: n.date }); } } catch { }
      if (gapMs) await sleep(gapMs);
    }
    return out;
  }
  return { scan };
}
