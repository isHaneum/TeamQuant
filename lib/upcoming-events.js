// 다가오는 일정(2026-12-01 결정 74): 금리 결정 · 미국 지표 · 후보 종목 실적 발표 · 휴장일·만기일 · 시행일이 정해진 정책처럼 날짜가 정해진 공개 일정.
// 자료는 PC 서버의 API 예약 작업(personal/claude/upcoming-api.mjs)이 data/upcoming-events.json 에 쓴다. 이 파일은 순수 계산만(브라우저·node 공용).
// 모델 답을 그대로 믿지 않는다: 날짜 형식 · 기간 · 종류 · 출처 주소(실제로 본 것만)를 여기서 다시 검사한다. 계좌·보유·금액은 없다.
export const EVENTS_FILE = 'upcoming-events.json';
export const EVENT_TYPES = { rate: '금리', macro: '지표', earnings: '실적', market: '시장', policy: '정책' };
export const EVENT_COUNTRIES = ['US', 'KR', 'EU', 'JP', 'CN', 'GLOBAL'];
const DAY = '일월화수목금토';
const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const shiftDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const httpUrl = u => { try { const x = new URL(String(u || '')); return ['https:', 'http:'].includes(x.protocol) ? x.href : null; } catch { return null; } };
const slug = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 40);

/** 모델이 낸 일정 하나 → 저장 모양. 틀린 것은 null. urlOk: 실제로 본 주소인지(없으면 http(s) 형식만 본다). */
export function normalizeEvent(e, { today, horizonDays = 60, urlOk = () => true } = {}) {
  if (!e || !isYmd(today)) return null;
  const date = String(e.date || '').slice(0, 10);
  if (!isYmd(date) || date < today || date > shiftDays(today, horizonDays)) return null;
  const type = EVENT_TYPES[e.type] ? e.type : null; if (!type) return null;
  const title = oneLine(e.title, 60); if (!title) return null;
  const url = httpUrl(e.url); if (!url || !urlOk(url)) return null;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(e.time || '')) ? e.time : null;
  const symbol = e.symbol ? oneLine(e.symbol, 12).toUpperCase() : null;
  const country = EVENT_COUNTRIES.includes(e.country) ? e.country : 'GLOBAL';
  const note = e.note ? oneLine(e.note, 80) : null;
  return { id: `${date}:${type}:${slug(title)}`, date, time, type, title, symbol, country, url, confirmed: e.confirmed === true, note };
}

/** 공식 출처로 보는 주소: 정부·중앙은행·거래소·공시·회사 IR(뉴스레터·블로그·데이터 사이트는 아님). */
export function officialUrl(u) {
  try {
    const h = new URL(String(u)).hostname.toLowerCase();
    return /(^|\.)(federalreserve\.gov|bls\.gov|bea\.gov|sec\.gov|ecb\.europa\.eu|boj\.or\.jp|bok\.or\.kr|krx\.co\.kr|dart\.fss\.or\.kr|news\.samsung\.com)$/.test(h)
      || /\.(gov|go\.kr|or\.kr|europa\.eu|or\.jp)$/.test(h) || /^(ir|investor|investors)\./.test(h);
  } catch { return false; }
}

/** 새로 받은 일정 + 전 파일에서 아직 안 지난 일정(이번에 못 찾은 것) → 날짜순 · 같은 id 하나 · 최대 max.
 *  같은 일정을 다시 찾았을 때 전 출처가 공식이고 새 출처가 아니면, 또는 전 것은 확정인데 새 것은 미확정이면 전 출처·확정·메모를 지킨다(2026-12-01 두 번째 실행에서 FOMC 출처가 연준 → 거래소 블로그로 바뀐 것을 막음). */
export function mergeEvents(prevDoc, fresh, { today, horizonDays = 60, max = 60 } = {}) {
  const out = new Map();
  for (const e of fresh || []) if (e?.id && !out.has(e.id)) out.set(e.id, { ...e, seenAt: today });
  const end = shiftDays(today, horizonDays);
  for (const p of prevDoc?.events || []) {
    if (!p?.id || !isYmd(p.date) || p.date < today || p.date > end) continue;
    const f = out.get(p.id);
    if (!f) { out.set(p.id, p); continue; }
    if ((officialUrl(p.url) && !officialUrl(f.url)) || (p.confirmed && !f.confirmed)) out.set(p.id, { ...f, url: p.url, confirmed: p.confirmed === true, note: p.note ?? null, time: f.time ?? p.time ?? null });
    else if (f.time === null && p.time) out.set(p.id, { ...f, time: p.time });
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '99').localeCompare(String(b.time || '99')) || a.title.localeCompare(b.title)).slice(0, max);
}

/** 화면·알림용: 오늘부터 days 일 안의 일정 max 개. 파일이 없거나 staleDays 넘게 오래됐으면 빈 배열. */
export function upcoming(doc, today, { days = 14, max = 6, staleDays = 10, now = Date.now } = {}) {
  if (!doc || !Array.isArray(doc.events) || !isYmd(today)) return [];
  if (doc.asOf && now() - Date.parse(doc.asOf) > staleDays * 864e5) return [];
  const end = shiftDays(today, days);
  return doc.events.filter(e => e && isYmd(e.date) && e.date >= today && e.date <= end).slice(0, max);
}

/** '12/10(목) 04:00' — 시각은 한국 시간. */
export function dateLabel(e) {
  const d = String(e?.date || ''); if (!isYmd(d)) return '';
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}(${DAY[new Date(`${d}T00:00:00Z`).getUTCDay()]})${e.time ? ` ${e.time}` : ''}`;
}
