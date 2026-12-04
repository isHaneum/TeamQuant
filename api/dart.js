import { fetchCompanyBrief } from '../lib/dart.js';

// 2026-12-04(결정 78): 공개 프록시 남용 막기 — 다른 사이트에서 부르면 403, 파라미터는 code(6자리 숫자)만 받아 캐시 키를 고정(의미 없는 파라미터로 CDN 캐시를 우회해 DART 하루 한도를 소진시키는 것 차단). 응답 캐시 10분은 전과 같다.
export default async function handler(request, response) {
  if (request.method !== 'GET') { response.setHeader('Allow', 'GET'); return response.status(405).json({ error: 'GET 요청만 지원합니다.' }); }
  if (String(request.headers['sec-fetch-site'] || '') === 'cross-site') return response.status(403).json({ error: '이 사이트 화면에서만 씁니다.' });
  if (Object.keys(request.query || {}).some(k => k !== 'code')) return response.status(400).json({ error: '허용되지 않은 파라미터입니다.' });
  const code = String(request.query.code || '');
  if (!/^\d{6}$/.test(code)) return response.status(400).json({ error: '종목 코드는 숫자 6자리입니다.' });
  try {
    const data = await fetchCompanyBrief(code);
    response.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=1800');
    return response.status(200).json(data);
  } catch (error) { response.setHeader('Cache-Control', 'private, no-store'); return response.status(error.status || 502).json({ error: error.message }); }
}
