// 결정 76(2026-12-02): memoAsync — 같은 순간의 호출은 한 번만, 성공은 ttl 동안 기억, 실패는 기억하지 않음.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoAsync } from '../lib/local-bridge.js';

test('memoAsync: 겹친 호출은 한 번만 · ttl 안 재사용 · 지나면 다시 · 실패는 기억 안 함', async () => {
  let t = 1000, calls = 0, fail = false; const now = () => t;
  const fn = memoAsync(async () => { calls++; await new Promise(r => setTimeout(r, 5)); if (fail) throw new Error('bad'); return { n: calls }; }, { ttlMs: 60e3, now });
  const [a, b] = await Promise.all([fn(), fn()]); assert.equal(calls, 1); assert.equal(a, b);
  t += 30e3; assert.equal((await fn()).n, 1, 'ttl 안이면 그대로'); assert.equal(calls, 1);
  t += 31e3; assert.equal((await fn()).n, 2, 'ttl 지나면 다시'); assert.equal(calls, 2);
  t += 61e3; fail = true; await assert.rejects(fn(), /bad/); assert.equal(calls, 3);
  fail = false; assert.equal((await fn()).n, 4, '실패는 기억하지 않아 바로 다시 읽는다'); assert.equal(calls, 4);
});

test('memoAsync keep: {error} 로 돌아온 결과는 기억하지 않는다(12-04 API 검토 — 실계좌 status 는 실패를 던지지 않고 error 필드로 준다)', async () => {
  let n = 0; const fn = memoAsync(async () => ({ n: ++n, error: n === 1 ? '조회 실패' : null }), { ttlMs: 60e3, keep: v => !v?.error });
  assert.equal((await fn()).error, '조회 실패'); assert.equal((await fn()).n, 2, '실패 뒤 바로 다시 읽는다'); assert.equal((await fn()).n, 2, '성공은 기억한다');
});
