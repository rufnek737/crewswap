// 호텔 정보는 로그인한 실제 사용자에게만 주고, 공개되는 파일에 내용이 들어가지 않는다(2026-12-20).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker, { issueSessionToken } from '../worker/index.js';

const users = new Set(['me@jejuair.net', 'appreview@rufnekcrew.com']);
const env = {
  AUTH_SECRET: 'test-auth-secret-at-least-32-characters', VERIFY_SECRET: 'test-verify-secret-at-least-32-characters',
  POSTS: { get: async () => null, put: async () => {}, delete: async () => {} },
  DB: { prepare: sql => {
    const st = { bind: (...a) => { st.args = a; return st; },
      first: async () => /FROM users/.test(sql) && users.has(st.args[0]) ? { value: JSON.stringify({ email: st.args[0] }) } : null,
      all: async () => ({ results: /FROM hotels/.test(sql) ? [{ code: 'ZZZ', data: '{"hotel":"Test","updated":"2026-01-02"}' }] : [] }),
      run: async () => ({ meta: { changes: 1 } }) };
    return st;
  } },
};
const call = async email => worker.fetch(new Request('https://x.test/api/hotels-get', {
  headers: email ? { Authorization: `Bearer ${await issueSessionToken(env, email)}` } : {} }), env, {});

test('로그인한 사용자만 받고, 데모 계정은 예시만', async () => {
  assert.equal((await call(null)).status, 401);
  assert.equal((await (await call('me@jejuair.net')).json()).hotels.ZZZ.updated, '2026-01-02');
  assert.deepEqual(Object.keys((await (await call('appreview@rufnekcrew.com')).json()).hotels), ['ICN']);
});

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
test('묵는 공항 찾기 — 체류 표시, 도착지에서 다음 근무 시작', () => {
  const src = app.slice(app.indexOf('function layoverStations'), app.indexOf('function renderSelection() {'));
  const ctx = { _hotelsAsked: true, state: {}, cachedHotels: () => ({ BKK: {}, CXR: {} }) };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  const f = ss => [...ctx.layoverStations(ss)];
  assert.deepEqual(f([{ dep: 'ICN', arr: 'BKK' }, { dep: 'BKK', arr: 'ICN' }]), ['BKK']);
  assert.deepEqual(f([{ dep: 'ICN', arr: 'CXR' }, { layoverAirport: 'CXR' }, { dep: 'CXR', arr: 'ICN' }]), ['CXR']);
  assert.deepEqual(f([{ dep: 'ICN', arr: 'ICN' }]), []);
});

test('최종 수정일을 화면에 보인다', () => assert.match(app, /최종 수정일 \$\{escapeHtml\(h\.updated\)\}/));
