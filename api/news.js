import { fetchNews } from '../lib/news.js';

// 2026-12-04(결정 78): 공개 프록시 남용 막기 — 다른 사이트에서 부르면 403, 허용된 파라미터(query·sort)만, 검색어 1~40자, 같은 검색어는 함수 안에서 2분 재사용(네이버 하루 한도 보호).
//   응답 캐시 헤더는 전처럼 private·no-store(뉴스 결과를 CDN 에 저장하지 않기로 한 결정 그대로). 전에는 누구나 호출마다 네이버를 부를 수 있었다.
const ALLOWED = new Set(['query', 'sort']), TTL_MS = 120e3, MAX = 200, memo = new Map();
export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'private, no-store');
  if (request.method !== 'GET') { response.setHeader('Allow', 'GET'); return response.status(405).json({ error: 'GET 요청만 지원합니다.' }); }
  if (String(request.headers['sec-fetch-site'] || '') === 'cross-site') return response.status(403).json({ error: '이 사이트 화면에서만 씁니다.' });
  if (Object.keys(request.query || {}).some(k => !ALLOWED.has(k))) return response.status(400).json({ error: '허용되지 않은 파라미터입니다.' });
  const query = String(request.query.query || '');
  if (!query || query !== query.trim() || query.length > 40 || /[\u0000-\u001f]/.test(query)) return response.status(400).json({ error: '검색어는 1~40자입니다(앞뒤 공백 없이).' });
  if (request.query.sort !== undefined && !['date', 'sim'].includes(request.query.sort)) return response.status(400).json({ error: 'sort 는 date 또는 sim 입니다.' }); // 12-04 API 검토: 아무 sort 값이 통과하면 캐시 키가 매번 달라진다
  const sort = request.query.sort === 'sim' ? 'sim' : 'date', key = `${sort}|${query}`, hit = memo.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return response.status(200).json(hit.data);
  try {
    const data = await fetchNews(query, sort);
    if (memo.size >= MAX) memo.delete(memo.keys().next().value);
    memo.set(key, { at: Date.now(), data });
    return response.status(200).json(data);
  } catch (error) { return response.status(error.status || 502).json({ error: error.message }); }
}
