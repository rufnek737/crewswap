// 친구 요청 글은 취소하면 내려가고, 데모 계정 글은 실제 사용자에게 보이지 않는다(2026-12-11 Kay).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { issueSessionToken, closeFriendPostsWithoutRequest } from '../worker/index.js';

const ME = 'me@jejuair.net', PEER = 'peer@jejuair.net', DEMO = 'appreview@rufnekcrew.com', DEMO2 = 'demo2@rufnekcrew.com';
const FP = 'FP-a-b-2099-12-20';
function setup({ posts = [], reqs = [] }) {
  const values = new Map();
  const put = (k, v) => values.set(k, JSON.stringify(v));
  [ME, PEER, DEMO, DEMO2].forEach(e => put(`user:${e}`, { email: e }));
  posts.forEach(p => put(`post:${p.id}`, p)); put('idx:posts', posts);
  reqs.forEach(r => put(`req:${r.id}`, r)); put('idx:requests', reqs);
  const env = {
    AUTH_SECRET: 'test-auth-secret-at-least-32-characters', VERIFY_SECRET: 'test-verify-secret-at-least-32-characters',
    POSTS: {
      async get(k, o) { const v = values.get(k); return v == null ? null : o?.type === 'json' ? JSON.parse(v) : v; },
      async put(k, v) { values.set(k, String(v)); },
      async delete(k) { values.delete(k); },
      async list({ prefix = '' } = {}) { return { keys: [...values.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }; },
    },
  };
  return { env, status: id => JSON.parse(values.get(`post:${id}`)).status };
}
async function call(env, path, email, body = {}) {
  const headers = { 'content-type': 'application/json' };
  if (email) headers.Authorization = `Bearer ${await issueSessionToken(env, email)}`;
  const get = path === '/api/posts-get' || path === '/api/posts-public';
  return worker.fetch(new Request(`https://x.test${path}`, { method: get ? 'GET' : 'POST', headers, ...(get ? {} : { body: JSON.stringify(body) }) }), env, {});
}
const fp = () => ({ id: FP, friendDirect: true, visibleTo: [ME], ownerEmail: PEER, status: 'active', registeredAt: '2026-01-01T00:00:00Z', offered: { days: [20] } });
const req = extra => ({ id: 'REQ-1', postId: FP, friendDirect: true, fromEmail: ME, toEmail: PEER, status: '요청 대기', stage: 1, ...extra });

test('보내지 않고 닫으면 글이 내려간다 — 요청한 본인만', async () => {
  const { env, status } = setup({ posts: [fp()] });
  await call(env, '/api/friends-swap-cancel', DEMO, { postId: FP });
  assert.equal(status(FP), 'active');
  await call(env, '/api/friends-swap-cancel', ME, { postId: FP });
  assert.equal(status(FP), 'cancelled');
});

test('이미 요청이 간 글은 취소 신호가 와도 남는다', async () => {
  const { env, status } = setup({ posts: [fp()], reqs: [req()] });
  await call(env, '/api/friends-swap-cancel', ME, { postId: FP });
  await closeFriendPostsWithoutRequest(env, () => true);
  assert.equal(status(FP), 'active');
});

test('보낸 요청을 취소하거나 친구가 거절하면 글이 내려간다', async () => {
  for (const [path, who] of [['/api/requests-delete', ME], ['/api/requests-decline', PEER]]) {
    const { env, status } = setup({ posts: [fp()], reqs: [req()] });
    assert.equal((await call(env, path, who, { id: 'REQ-1' })).status, 200);
    assert.equal(status(FP), 'cancelled', path);
  }
});

test('매일 정리는 요청 없는 친구 글만 내리고 일반 글·상신 중 글은 그대로', async () => {
  const { env, status } = setup({ posts: [fp(), { ...fp(), id: 'FP-sub', status: 'submitting' }, { id: 'P1', ownerEmail: PEER, status: 'active' }] });
  await closeFriendPostsWithoutRequest(env, () => true);
  assert.deepEqual([status(FP), status('FP-sub'), status('P1')], ['cancelled', 'submitting', 'active']);
});

test('데모 글은 데모 계정끼리만 보이고 요청된다', async () => {
  const demo = { id: 'D1', ownerEmail: DEMO, status: 'active', offered: { days: [20], startDate: '2099-12-20', dateKeys: ['2099-12-20'] }, deadlineMonth: '2099-12', deadlineDay: 20 };
  const real = { ...demo, id: 'R1', ownerEmail: PEER };
  const { env } = setup({ posts: [demo, real] });
  const ids = async (path, who) => { const r = await call(env, path, who); const j = await r.json(); assert.ok(j.posts, JSON.stringify(j)); return j.posts; };
  assert.deepEqual((await ids('/api/posts-get', ME)).map(p => p.id), ['R1']);
  assert.deepEqual((await ids('/api/posts-get', DEMO2)).map(p => p.id), ['D1', 'R1']);
  assert.equal((await ids('/api/posts-public', null)).length, 1);
  const r = await call(env, '/api/requests-create', ME, { postId: 'D1', fromNick: 'x', type: 'request', offered: { days: [20] } });
  assert.equal(r.status, 404);
});
