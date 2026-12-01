// 결정 74: 다가오는 일정 — 모델 답 검사(날짜·기간·종류·출처) · 합치기 · 화면용 고르기 · 날짜 표기. 네트워크 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEvent, mergeEvents, upcoming, dateLabel, shiftDays, officialUrl, EVENT_TYPES } from '../lib/upcoming-events.js';

const TODAY = '2026-12-01';
const E = (o = {}) => ({ date: '2026-12-10', time: '04:00', type: 'rate', title: ' 미국  FOMC 금리 결정 ', symbol: null, country: 'US', url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', confirmed: true, note: null, ...o });

test('일정 검사: 날짜 형식·지난 날·기간 밖·모르는 종류·출처 없음은 버리고, 공백·길이·시각·나라를 정리한다', () => {
  const e = normalizeEvent(E(), { today: TODAY, horizonDays: 45 });
  assert.equal(e.title, '미국 FOMC 금리 결정'); assert.equal(e.time, '04:00'); assert.equal(e.country, 'US'); assert.equal(e.confirmed, true); assert.equal(e.id, '2026-12-10:rate:미국fomc금리결정');
  assert.equal(normalizeEvent(E({ date: '2026-11-30' }), { today: TODAY }), null, '지난 날');
  assert.equal(normalizeEvent(E({ date: '2027-02-01' }), { today: TODAY, horizonDays: 45 }), null, '기간 밖');
  assert.equal(normalizeEvent(E({ date: '2026-13-01' }), { today: TODAY }), null, '없는 달');
  assert.equal(normalizeEvent(E({ date: '12/10/2026' }), { today: TODAY }), null, '형식');
  assert.equal(normalizeEvent(E({ type: 'rumor' }), { today: TODAY }), null, '모르는 종류');
  assert.equal(normalizeEvent(E({ url: 'ftp://x' }), { today: TODAY }), null, '주소 형식');
  assert.equal(normalizeEvent(E({ url: 'https://made.up/x' }), { today: TODAY, urlOk: u => u.includes('federalreserve') }), null, '안 본 주소');
  assert.equal(normalizeEvent(E({ title: '   ' }), { today: TODAY }), null, '빈 제목');
  const loose = normalizeEvent(E({ time: '4am', country: 'MARS', symbol: 'nvda', title: 'x'.repeat(80), note: 'n'.repeat(100), confirmed: 'yes' }), { today: TODAY });
  assert.equal(loose.time, null); assert.equal(loose.country, 'GLOBAL'); assert.equal(loose.symbol, 'NVDA'); assert.equal(loose.title.length, 60); assert.equal(loose.note.length, 80); assert.equal(loose.confirmed, false);
  assert.deepEqual(Object.keys(EVENT_TYPES), ['rate', 'macro', 'earnings', 'market', 'policy']);
});

test('합치기: 새 일정 먼저 · 전 파일의 안 지난 일정은 남김(지난 것·기간 밖은 버림) · 같은 id 하나 · 날짜·시각순', () => {
  const n = o => normalizeEvent(E(o), { today: TODAY, horizonDays: 45 });
  const prev = { events: [{ ...n({ date: '2026-12-15', type: 'macro', title: '미국 CPI', time: '22:30' }), seenAt: '2026-11-27' }, { ...n({ date: '2026-12-10' }), seenAt: '2026-11-27' }, { id: 'old', date: '2026-11-20', time: null, type: 'rate', title: '지난 것' }, { id: 'far', date: '2027-03-01', time: null, type: 'rate', title: '먼 것' }] };
  const fresh = [n({ date: '2026-12-10' }), n({ date: '2026-12-10', time: '03:00', type: 'market', title: '선물 만기' }), n({ date: '2026-12-05', type: 'macro', title: '미국 고용', time: '22:30' })];
  const m = mergeEvents(prev, fresh, { today: TODAY, horizonDays: 45 });
  assert.deepEqual(m.map(e => `${e.date} ${e.time} ${e.title}`), ['2026-12-05 22:30 미국 고용', '2026-12-10 03:00 선물 만기', '2026-12-10 04:00 미국 FOMC 금리 결정', '2026-12-15 22:30 미국 CPI']);
  assert.equal(m.find(e => e.title === '미국 CPI').seenAt, '2026-11-27', '전 파일 것은 본 날짜 유지'); assert.equal(m.find(e => e.date === '2026-12-10' && e.type === 'rate').seenAt, TODAY, '새로 본 것은 오늘');
  assert.equal(mergeEvents(null, fresh, { today: TODAY, max: 2 }).length, 2);
});

test('같은 일정을 다시 찾았을 때: 공식 출처(연준·BLS·한은·회사 IR)를 블로그 출처로 바꾸지 않고, 확정을 미확정으로 낮추지 않는다 · 빈 시각은 전 값', () => {
  for (const u of ['https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', 'https://www.bls.gov/schedule/', 'https://www.bok.or.kr/portal/main/main.do', 'https://www.boj.or.jp/about/calendar/index.htm', 'https://www.ecb.europa.eu/press/calendars/', 'https://ir.micron.com/events', 'https://news.samsung.com/kr/x', 'https://dart.fss.or.kr/x']) assert.ok(officialUrl(u), u);
  for (const u of ['https://www.mexc.com/learn/article/fomc-meeting-schedule-2026', 'https://www.liveexchanges.com/ecb-meeting-schedule', 'https://blog.cheongdam.group/tax', 'https://kr.investing.com/news/x', 'x']) assert.equal(officialUrl(u), false, u);
  const n = o => normalizeEvent(E(o), { today: TODAY, horizonDays: 45 });
  const prev = { events: [{ ...n({}), seenAt: '2026-11-27' }, { ...n({ date: '2026-12-18', type: 'earnings', title: '마이크론 실적 발표', symbol: 'MU', time: null, url: 'https://ir.micron.com/events', confirmed: true }), seenAt: '2026-11-27' }] };
  const fresh = [n({ url: 'https://www.mexc.com/learn/article/fomc-meeting-schedule-2026', note: '다른 사이트' }), n({ date: '2026-12-18', type: 'earnings', title: '마이크론 실적 발표', symbol: 'MU', time: '06:30', url: 'https://equibles.com/research/mu', confirmed: false, note: '보도 기준' })];
  const m = mergeEvents(prev, fresh, { today: TODAY, horizonDays: 45 });
  const fomc = m.find(e => e.type === 'rate'), mu = m.find(e => e.type === 'earnings');
  assert.equal(fomc.url, 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm'); assert.equal(fomc.note, null); assert.equal(fomc.seenAt, TODAY, '다시 본 날짜는 오늘');
  assert.equal(mu.url, 'https://ir.micron.com/events'); assert.equal(mu.confirmed, true); assert.equal(mu.time, '06:30', '새로 안 시각은 받는다');
  const m2 = mergeEvents({ events: [{ ...n({ url: 'https://www.mexc.com/a' }), seenAt: '2026-11-27' }] }, [n({ url: 'https://www.federalreserve.gov/b', time: null })], { today: TODAY, horizonDays: 45 });
  assert.equal(m2[0].url, 'https://www.federalreserve.gov/b', '새 출처가 공식이면 새 것'); assert.equal(m2[0].time, '04:00', '빈 시각은 전 값으로 채움');
});

test('화면용 고르기: 기간 안 · 최대 개수 · 10일 넘게 오래된 파일은 빈 배열 · 날짜 표기', () => {
  const doc = { asOf: '2026-12-01T00:00:00Z', events: ['2026-12-02', '2026-12-09', '2026-12-15', '2026-12-16', '2026-12-30'].map((d, i) => ({ id: String(i), date: d, time: i === 0 ? '22:30' : null, type: 'macro', title: `일정 ${i}` })) };
  const now = () => Date.parse('2026-12-01T09:00:00Z');
  assert.deepEqual(upcoming(doc, TODAY, { days: 14, max: 6, now }).map(e => e.date), ['2026-12-02', '2026-12-09', '2026-12-15']);
  assert.equal(upcoming(doc, TODAY, { days: 14, max: 2, now }).length, 2);
  assert.deepEqual(upcoming(doc, TODAY, { now: () => Date.parse('2026-12-12T09:00:00Z') }), [], '11일 지난 파일');
  assert.deepEqual(upcoming(null, TODAY), []); assert.deepEqual(upcoming({ events: 'x' }, TODAY), []);
  assert.equal(dateLabel({ date: '2026-12-10', time: '04:00' }), '12/10(목) 04:00'); assert.equal(dateLabel({ date: '2026-12-01' }), '12/1(화)'); assert.equal(dateLabel({ date: 'x' }), '');
  assert.equal(shiftDays('2026-12-31', 1), '2027-01-01');
});
