// 결정 76(2026-12-02): 토스 요청 게이트 — 프로세스 안 모든 토스 호출을 한 줄로 세워 시작 간격을 두고, 같은 GET 은 한 번만, 429 는 Retry-After 뒤 한 번 다시. 네트워크 없음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTossGate, createTossReader } from '../lib/toss.js';

test('게이트: 동시에 들어온 호출은 시작 간격 gapMs 이상으로 줄을 선다', async () => {
  let t = 1_000_000; const now = () => t, sleep = async ms => { t += ms; }, starts = [];
  const gate = createTossGate({ gapMs: 400, now, sleep });
  const out = await Promise.all([1, 2, 3].map(i => gate.run(() => { starts.push(now()); return i * 10; })));
  assert.deepEqual(out, [10, 20, 30]); assert.deepEqual(starts.map(s => s - starts[0]), [0, 400, 800]);
  // 한 호출이 실패해도 줄은 계속 간다
  await assert.rejects(gate.run(() => { throw new Error('x'); }), /x/); assert.equal(await gate.run(() => 7), 7);
});

const payload = (url, { rateLimitOnce }) => {
  if (url.endsWith('/oauth2/token')) return { status: 200, data: { access_token: 'fake-token', expires_in: 86400 } };
  if (url.endsWith('/api/v1/accounts')) return { status: 200, data: { result: [{ accountNo: 'private', accountSeq: 1, accountType: 'BROKERAGE' }] } };
  if (url.endsWith('/api/v1/holdings') && rateLimitOnce.hit === 0) { rateLimitOnce.hit = 1; return { status: 429, retryAfter: '1', data: { error: 'rate_limited' } }; }
  return { status: 200, data: { result: { items: [] } } };
};

test('리더 둘이 같은 순간에 읽어도 토스 호출은 한 줄로 가고, 계좌 목록 GET 은 한 번만 가며, 429 한 번은 Retry-After 뒤 다시 읽어 성공한다', async () => {
  let t = 5_000_000; const now = () => t, slept = [], sleep = async ms => { slept.push(ms); t += ms; };
  const gate = createTossGate({ gapMs: 400, now, sleep }), calls = [], rateLimitOnce = { hit: 0 };
  const fetchImpl = async (url, options) => { calls.push({ url: String(url), at: now(), account: options?.headers?.['X-Tossinvest-Account'] || null }); const r = payload(String(url), { rateLimitOnce }); return { ok: r.status < 400, status: r.status, headers: { get: k => (k === 'retry-after' ? r.retryAfter || null : null) }, json: async () => r.data }; };
  const mk = () => createTossReader({ fetchImpl, now, sleep, gate, credentials: async () => ({ clientId: 'fake-id', clientSecret: 'fake-secret' }) });
  const [a, b] = await Promise.all([mk()(), mk()()]);
  assert.equal(a.provider, 'toss'); assert.equal(b.provider, 'toss');
  const paths = calls.map(c => new URL(c.url).pathname);
  assert.equal(paths.filter(p => p === '/api/v1/accounts').length, 1, '겹친 계좌 목록 조회는 한 번: ' + paths.join(','));
  assert.equal(paths.filter(p => p === '/api/v1/holdings').length, 2, '보유 조회: 429 한 번 → 다시 한 번. 같은 계좌의 겹친 조회는 두 리더가 결과를 나눈다');
  assert.ok(slept.includes(1000), '429 뒤 Retry-After 1초를 기다렸다: ' + slept.join(','));
  const ats = calls.filter(c => !c.url.endsWith('/oauth2/token')).map(c => c.at); for (let i = 1; i < ats.length; i++) assert.ok(ats[i] - ats[i - 1] >= 400, `호출 간격 ≥ 400ms: ${ats[i] - ats[i - 1]}`);
});
