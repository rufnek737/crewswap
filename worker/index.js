import { compareAndSwap } from './atomic-store.mjs';
import { createEmailChallenge, verifyEmailChallenge } from './email-verification.mjs';
import webpush from 'web-push';
import {
  matchingSearches,
  sanitizeSavedSearches,
  subscriberCanUsePost,
  subscriberCanTakeUrgentPost,
} from './premium-alerts.mjs';
import gradePolicy from '../grade-policy.js';
import crewGrades from '../crew-grades.js';
import airportAliases from '../airport-aliases.js';
import { buildAccountDeletionPlan } from './account-delete.mjs';
import { handleFriendsList, handleFriendsSearch, handleFriendsRequest, handleFriendsRespond, handleFriendsRemove, handleFriendsSchedule, handleFriendsSettings, handleFriendsSwapStart, removeAllFriends, friendRealNames } from './friends.mjs';
import {
  createStore, listPosts, listRequests, listRequestsForEmail,
  listPremiumAlerts, savePremiumAlerts, saveIndex,
  listSubmitRejections, appendSubmitRejection,
  POSTS_INDEX_KEY, REQUESTS_INDEX_KEY,
} from './store.js';
import { activateProTrial, getProStatus, PRO_SANDBOX_DURATION_MS } from './pro-entitlement.mjs';
import { applyWalletCommand, normalizeWallet, publicWallet } from './credit-wallet.mjs';
import { apnsConfigured, sanitizeNativeDevice, sendApnsNotification } from './apns.mjs';
import { fcmConfigured, sendFcmNotification } from './fcm.mjs';
import { offBalance } from './off-balance.mjs';
import { AVOID_KEY, AVOID_MAX, avoidNamesOfRecord, normalizeAvoidName, dateKeysOf, dutyHasPerson, blockedKeys } from './avoid-person.mjs';
import {
  CREWSWAP_BUNDLE_ID,
  CREWSWAP_PRO_PRODUCT_ID,
  CREWSWAP_COUPON_PRODUCT_IDS,
  couponsForProduct,
  decodeAppleTransaction,
  fetchAppleTransaction,
  validateCrewSwapTransaction,
} from './apple-iap.mjs';
import '../mogiji-policy.js';
import '../cabin-policy.js';

const mogijiPolicy = globalThis.CrewSwapMogijiPolicy;
const cabinPolicy = globalThis.CrewSwapCabinPolicy;

// CrewSwap API — Cloudflare Workers
// 라우팅: /api/send-verify, /api/check-verify, /api/posts-get,
//          /api/posts-create, /api/posts-delete, /api/crewconnex

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PUBLIC_PATHS = new Set([
  '/api/send-verify', '/api/check-verify', '/api/user-signup', '/api/user-login',
  '/api/user-reset-password', '/api/posts-public', '/api/premium-alert-config',
]);

const POLICY_VERSION = '2026-08-21';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function allowedOrigin(origin) {
  if (!origin) return null;
  if ([
    "https://rufnek737.github.io",
    "https://rufnekcrew.com",
    "capacitor://localhost",
    "https://localhost",
  ].includes(origin)) return origin;
  if (/^http:\/\/localhost(?::\d+)?$/.test(origin)) return origin;
  return null;
}

function withCors(response, request) {
  const headers = new Headers(response.headers);
  const origin = allowedOrigin(request.headers.get("Origin"));
  if (origin) headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Vary", "Origin");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CrewSwap-Store-Environment");
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/* ── Web Crypto 헬퍼 (Node.js crypto 대체) ─────────────────── */

async function hmacHex(secret, data) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function toBase64url(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function fromBase64url(str) {
  const padded = str + '='.repeat((4 - str.length % 4) % 4);
  return decodeURIComponent(escape(atob(padded.replace(/-/g, '+').replace(/_/g, '/'))));
}

function requireSecret(env, name) {
  const value = String(env?.[name] || '').trim();
  if (!value) throw new Error(`${name} 서버 설정이 필요합니다`);
  return value;
}

export async function issueSessionToken(env, email, now = Date.now()) {
  const user = await (env.DB ? createStore(env.DB) : env.POSTS).get(`user:${String(email).trim().toLowerCase()}`, { type: 'json' });
  const payload = toBase64url(JSON.stringify({ sv: user?.sessionVersion || null, sub: String(email).trim().toLowerCase(), iat: now, exp: now + SESSION_TTL_MS, v: 1 }));
  const signature = await hmacHex(requireSecret(env, 'AUTH_SECRET'), payload);
  return `${payload}.${signature}`;
}

export async function verifySessionToken(env, token, now = Date.now()) {
  const [payload, signature, extra] = String(token || '').split('.');
  if (!payload || !signature || extra) return null;
  const expected = await hmacHex(requireSecret(env, 'AUTH_SECRET'), payload);
  if (!timingSafeEqual(expected, signature)) return null;
  let data;
  try { data = JSON.parse(fromBase64url(payload)); } catch { return null; }
  if (data?.v !== 1 || !data.sub || !Number.isFinite(data.exp) || data.exp <= now) return null;
  return { email: String(data.sub).trim().toLowerCase(), expiresAt: data.exp, sessionVersion: data.sv || null };
}

async function authenticateRequest(request, env) {
  const match = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const session = await verifySessionToken(env, match[1]);
    if (!session) return null;
    const user = await env.POSTS.get(`user:${session.email}`, { type: 'json' });
    if (!user || (user.sessionVersion || null) !== session.sessionVersion) return null;
    return session;
  } catch { return null; }
}

function requestAllowsSandboxPro(request) {
  return request.headers.get('X-CrewSwap-Store-Environment') === 'sandbox';
}

async function rateLimit(env, request, scope, identity, limit, windowSeconds) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const digest = await hmacHex(requireSecret(env, 'AUTH_SECRET'), `${scope}:${ip}:${String(identity).toLowerCase()}`);
  const limiter = scope === 'verify' ? env.VERIFY_RATE_LIMITER : env.LOGIN_RATE_LIMITER;
  if (limiter?.limit) {
    const result = await limiter.limit({ key: digest.slice(0, 32) });
    return result.success;
  }

  // 로컬 테스트 및 이전 배포 환경용 폴백. 운영 환경에서는 위의 전용
  // Rate Limiting 바인딩을 사용해 사용자 데이터용 쓰기 한도를 소모하지 않는다.
  // 만료(TTL)가 필요한 카운터라 D1 저장소가 아니라 원래 KV를 그대로 쓴다.
  const counter = env.rawKv || env.POSTS;
  if (!counter?.put) return true;
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  const key = `rate:${scope}:${digest.slice(0, 24)}:${bucket}`;
  const count = Number(await counter.get(key) || 0);
  if (count >= limit) return false;
  await counter.put(key, String(count + 1), { expirationTtl: Math.max(60, windowSeconds + 60) });
  return true;
}

/* ── 이메일 인증: D1 공유 시도 제한 및 일회 사용 ─────────────── */
const verifyEmailToken = verifyEmailChallenge;

/* ── 비밀번호 해싱 (PBKDF2-SHA256, 10만 회) ───────────────────── */
function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function hexToBytes(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) arr[i] = parseInt(hex.substr(i * 2, 2), 16);
  return arr;
}
async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const salt = saltHex ? hexToBytes(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256
  );
  return { salt: saltHex || bytesToHex(salt), hash: bytesToHex(bits) };
}
async function verifyPassword(password, saltHex, expectedHash) {
  const { hash } = await hashPassword(password, saltHex);
  return timingSafeEqual(hash, expectedHash);
}

/* ── user-signup / user-login / user-update / user-reset-password ──
   계정 기준 = 회사 이메일(고유). 프로필+비번해시를 user:<email>에 저장해
   여러 기기에서 같은 이메일로 로그인하면 동일 프로필로 동기화된다. ── */

const PROFILE_FIELDS = [
  'nickname', 'airline', 'crewType', 'roleType', 'aircraft', 'base',
  'edto', 'cat2', 'cat3', 'gender', 'languages', 'hasBroadcastRating',
  'realName', 'employeeId', 'phone',
];
function pickProfile(src) {
  const p = {};
  PROFILE_FIELDS.forEach(k => { if (src && src[k] !== undefined) p[k] = src[k]; });
  return p;
}

// 무료 기간에는 매달 급구 쿠폰 1장을 그냥 준다. 쿠폰을 살 수 없는 동안 급구가
// 교착에 빠지지 않게 하기 위한 것이라, 유료화가 시작되면 이 값이 0이 된다.
function freeCouponsPerMonth(env) {
  return String(env.BETA_ALL_PREMIUM || '').toLowerCase() === 'true' ? 1 : 0;
}

async function runWalletCommand(env, email, command = {}) {
  const key = `wallet:${String(email || '').trim().toLowerCase()}`;
  const options = { freeCouponsPerMonth: freeCouponsPerMonth(env) };
  for (let retry = 0; retry < 20; retry++) {
    const raw = await env.POSTS.get(key);
    const stored = raw ? JSON.parse(raw) : null;
    const result = applyWalletCommand(stored, command, Date.now(), options);
    const next = JSON.stringify(result.wallet);
    if (raw === next || await compareAndSwap(env.POSTS, key, raw, next))
      return { ...result, wallet: publicWallet(result.wallet, Date.now(), options) };
  }
  throw new Error('잔액 처리 요청이 겹쳤습니다. 잠시 후 다시 시도해주세요.');
}

async function walletStatus(env, email) {
  return runWalletCommand(env, email, { type: 'status' });
}

async function handleUserSignup(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const { email: rawEmail, code, token, username, password, profile, policyConsent } = body || {};
  const email = (rawEmail || '').trim().toLowerCase();
  if (!email || !username || !password) return json({ error: '이메일·아이디·비밀번호를 모두 입력해주세요' }, 400);
  if (password.length < 6) return json({ error: '비밀번호는 6자 이상이어야 합니다' }, 400);
  if (policyConsent?.privacyVersion !== POLICY_VERSION || policyConsent?.termsVersion !== POLICY_VERSION)
    return json({ error: '개인정보처리방침과 이용약관에 동의해주세요' }, 400);
  const v = await verifyEmailToken(env, email, code, token, true);
  if (!v.ok) return json({ error: v.error }, v.status || 400);
  const existing = await env.POSTS.get(`user:${email}`, { type: 'json' });
  if (existing) return json({ error: '이미 가입된 이메일입니다. 로그인해주세요.' }, 409);
  const { salt, hash } = await hashPassword(password);
  const rec = {
    email, username: username.trim(), salt, hash, sessionVersion: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    profile: { ...pickProfile(profile), nickname: username.trim() },
    policyConsent: {
      privacyVersion: POLICY_VERSION,
      termsVersion: POLICY_VERSION,
      acceptedAt: new Date().toISOString(),
    },
  };
  await env.POSTS.put(`user:${email}`, JSON.stringify(rec));
  const sessionToken = await issueSessionToken(env, email);
  const wallet = await walletStatus(env, email);
  return json({ ok: true, email, username: rec.username, profile: rec.profile, premium: withFreeEra(env, getProStatus(rec)), wallet: wallet.wallet, sessionToken, sessionExpiresAt: Date.now() + SESSION_TTL_MS });
}

async function handleUserLogin(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const email = (body.email || '').trim().toLowerCase();
  const password = body.password || '';
  if (!email || !password) return json({ error: '이메일과 비밀번호를 입력해주세요' }, 400);
  if (!(await rateLimit(env, request, 'login', email, 10, 600)))
    return json({ error: '로그인 시도가 너무 많습니다. 10분 후 다시 시도해주세요.' }, 429);
  const rec = await env.POSTS.get(`user:${email}`, { type: 'json' });
  if (!rec) return json({ error: '가입되지 않은 이메일입니다. 회원가입을 진행해주세요.' }, 404);
  const ok = await verifyPassword(password, rec.salt, rec.hash);
  if (!ok) return json({ error: '비밀번호가 올바르지 않습니다.' }, 401);
  const sessionToken = await issueSessionToken(env, email);
  const wallet = await walletStatus(env, email);
  return json({ ok: true, email, username: rec.username, profile: rec.profile, premium: withFreeEra(env, getProStatus(rec)), wallet: wallet.wallet, sessionToken, sessionExpiresAt: Date.now() + SESSION_TTL_MS });
}

async function handleUserUpdate(request, env, authEmail) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const email = authEmail;
  const rec = await env.POSTS.get(`user:${email}`, { type: 'json' });
  if (!rec) return json({ error: '계정을 찾을 수 없습니다' }, 404);
  rec.profile = { ...rec.profile, ...pickProfile(body.profile) };
  await env.POSTS.put(`user:${email}`, JSON.stringify(rec));
  return json({ ok: true, profile: rec.profile });
}

async function handleCreditsStatus(env, authEmail) {
  const result = await walletStatus(env, authEmail);
  return json({ wallet: result.wallet });
}

/* ── 내 근무 스케줄(CrewConnex 불러오기 결과) ────────────────────
   기존에는 기기 로컬(localStorage)에만 저장돼 다른 기기·브라우저에서
   같은 계정으로 로그인해도 보이지 않았다. 계정당 최신 상태만 보관한다. */
async function handleSchedulesGet(env, authEmail) {
  const rec = await env.POSTS.get(`schedule:${authEmail}`, { type: 'json' });
  return json({ schedules: rec?.schedules || [], updatedAt: rec?.updatedAt || null });
}

/* 알고 있는 A등급 명단.
 *
 * C등급인 사람이 그 비행에 타고 있다는 사실이 반대 좌석이 A임을 증명한다(편조표가
 * 양방향이라서). A만 모은다 — B·C 는 언젠가 상향되는 과도기 등급이라 쌓으면 썩는다.
 *
 * **이 명단은 기기로 내려보내지 않는다.** 판정은 서버가 해서 참/거짓만 알려준다.
 * 가입하지 않은 사람의 이름을 다루는 일이라 밖으로 흘릴 이유가 없다.
 */
const A_GRADE_KEY = name => `agrade:${name}`;

/* 등급 하향은 사고·이벤트가 있을 때만 일어나고 주기가 없다(Kay). 그래서 "몇 달 지나면
   틀렸을 것"이라고 기간을 정할 근거가 없다. 대신 **다시 목격될 때마다 갱신**하고, 오래
   확인되지 않은 기록은 아는 것으로 치지 않는다. 앱이 하향을 알아챌 방법은 없으므로,
   이 명단은 경고를 지우는 데만 쓰고 차단에는 쓰지 않는다.
   동명이인은 근무표가 이름 뒤에 A·B·C 를 붙여 구분해 준다(김단비A). */
const A_GRADE_STALE_MS = 365 * 24 * 60 * 60 * 1000;

async function recordAGrades(env, names, sourceEmail) {
  const now = new Date().toISOString();
  await Promise.all((names || []).slice(0, 200).map(async name => {
    const key = A_GRADE_KEY(name);
    const prev = await env.POSTS.get(key, { type: 'json' });
    await env.POSTS.put(key, JSON.stringify({
      grade: 'A',
      firstSeen: prev?.firstSeen || now,
      lastSeen: now,
      sources: [...new Set([...(prev?.sources || []), sourceEmail])].slice(-5),
    }));
  }));
}

async function knownAGrades(env, names, now = Date.now()) {
  const unique = [...new Set(names || [])].slice(0, 50);
  const found = await Promise.all(unique.map(async name => {
    const rec = await env.POSTS.get(A_GRADE_KEY(name), { type: 'json' });
    if (!rec?.lastSeen) return null;
    const age = now - Date.parse(rec.lastSeen);
    return Number.isFinite(age) && age <= A_GRADE_STALE_MS ? name : null;
  }));
  return new Set(found.filter(Boolean));
}

async function handleSchedulesSync(request, env, authEmail) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const schedules = Array.isArray(body?.schedules) ? body.schedules : null;
  if (!schedules) return json({ error: 'schedules 배열이 필요합니다' }, 400);
  if (schedules.length > 500) return json({ error: '스케줄 항목이 너무 많습니다' }, 400);
  const updatedAt = new Date().toISOString();
  await env.POSTS.put(`schedule:${authEmail}`, JSON.stringify({ schedules, updatedAt }));

  // 이 사람이 C등급이면, 그가 탄 비행의 반대 좌석은 규정상 A로 확정된다.
  const profile = await env.POSTS.get(`user:${authEmail}`, { type: 'json' });
  const names = crewGrades.aGradesFromRoster(schedules, profile?.profile?.roleType, gradePolicy);
  if (names.length) await recordAGrades(env, names, authEmail);

  return json({ ok: true, updatedAt });
}

async function handleUserResetPassword(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const email = (body.email || '').trim().toLowerCase();
  const { code, token, password } = body;
  if (!email || !password) return json({ error: '이메일과 새 비밀번호를 입력해주세요' }, 400);
  if (password.length < 6) return json({ error: '비밀번호는 6자 이상이어야 합니다' }, 400);
  const v = await verifyEmailToken(env, email, code, token, true);
  if (!v.ok) return json({ error: v.error }, v.status || 400);
  const rec = await env.POSTS.get(`user:${email}`, { type: 'json' });
  if (!rec) return json({ error: '가입되지 않은 이메일입니다.' }, 404);
  const { salt, hash } = await hashPassword(password);
  rec.salt = salt; rec.hash = hash;
  rec.sessionVersion = crypto.randomUUID();
  await env.POSTS.put(`user:${email}`, JSON.stringify(rec));
  return json({ ok: true });
}

/* ── user-delete ──────────────────────────────────────────────
   비밀번호를 다시 확인한 뒤 계정과 연결된 글·요청·PRO 푸시정보를
   서버에서 함께 삭제한다. 클라이언트의 로컬 데이터 삭제는 성공 응답 후 수행한다. ── */
async function handleUserDelete(request, env, authEmail) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const email = authEmail;
  const password = String(body?.password || '');
  if (!email || !password) return json({ error: '이메일과 비밀번호를 입력해주세요' }, 400);

  const user = await env.POSTS.get(`user:${email}`, { type: 'json' });
  if (!user) return json({ error: '계정을 찾을 수 없습니다' }, 404);
  if (!(await verifyPassword(password, user.salt, user.hash)))
    return json({ error: '비밀번호가 올바르지 않습니다' }, 401);

  try {
    const [posts, requests, premiumRecords] = await Promise.all([
      getPostsIndex(env),
      getRequestsIndex(env),
      getPremiumAlertIndex(env),
    ]);
    const plan = buildAccountDeletionPlan(email, posts, requests, premiumRecords);

    await Promise.all([
      ...plan.postsToDelete.map(post => env.POSTS.delete(`post:${post.id}`)),
      ...plan.requestsToDelete.map(req => env.POSTS.delete(`req:${req.id}`)),
      ...plan.requestsToDelete.map(req => env.POSTS.delete(`reqval:${req.id}`)),
    ]);
    await Promise.all([
      savePostsIndex(env, plan.remainingPosts),
      saveRequestsIndex(env, plan.remainingRequests),
      savePremiumAlertIndex(env, plan.remainingPremiumRecords),
    ]);
    await Promise.all([
      env.POSTS.delete(`user:${email}`),
      env.POSTS.delete(`wallet:${email}`),
      env.POSTS.delete(`schedule:${email}`),
      env.POSTS.delete(AVOID_KEY(email)),
      removeAllFriends(env, email),
      ...(user?.proPurchase?.originalTransactionId
        ? [
            env.POSTS.delete(`iap:apple:${user.proPurchase.originalTransactionId}`),
            env.POSTS.delete(`iap:apple:production:${user.proPurchase.originalTransactionId}`),
            env.POSTS.delete(`iap:apple:sandbox:${user.proPurchase.originalTransactionId}`),
          ]
        : []),
    ]);

    return json({
      ok: true,
      deleted: {
        posts: plan.postsToDelete.length,
        requests: plan.requestsToDelete.length,
        premiumAlerts: plan.removedPremiumRecords,
      },
    });
  } catch (error) {
    return json({ error: `탈퇴 처리 중 오류: ${error.message}` }, 500);
  }
}

/* ── send-verify ────────────────────────────────────────────── */

async function handleSendVerify(request, env) {
  let email;
  try { ({ email } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = (email || '').trim().toLowerCase();
  if (!email) return json({ error: '이메일을 입력해주세요' }, 400);
  if (!email.endsWith('@jejuair.net'))
    return json({ error: '제주항공 이메일(@jejuair.net)만 가입할 수 있습니다' }, 400);
  if (!(await rateLimit(env, request, 'verify', email, 5, 600)))
    return json({ error: '인증 코드 요청이 너무 많습니다. 10분 후 다시 시도해주세요.' }, 429);

  const challenge = await createEmailChallenge(env, email);
  if (!challenge.ok) return json({ error: challenge.error }, 429);
  const { code, token, expiresAt } = challenge;

  if (!env.RESEND_API_KEY || !env.RESEND_FROM) {
    console.error('Email delivery is not configured: RESEND_API_KEY or RESEND_FROM is missing');
    return json({ error: '이메일 발송 설정 오류입니다. 잠시 후 다시 시도해주세요.' }, 503);
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: email,
        subject: '[듀티스왑] 이메일 인증 코드',
        html: `<div style="font-family:sans-serif;max-width:420px;margin:0 auto;padding:24px;">
          <div style="background:#2B9FD9;color:#fff;padding:14px 20px;border-radius:10px 10px 0 0;">
            <strong style="font-size:18px;">듀티스왑</strong>
            <span style="opacity:.8;font-size:12px;margin-left:8px;">승무원 스케줄 스왑 매칭</span>
          </div>
          <div style="border:1px solid #dce3ec;border-top:0;padding:28px;border-radius:0 0 10px 10px;background:#fff;">
            <p style="color:#637083;font-size:14px;margin:0 0 20px;">아래 인증 코드를 10분 이내에 입력해 주세요.</p>
            <div style="letter-spacing:8px;font-size:34px;font-weight:800;color:#17202e;
                        padding:18px;background:#f5f7fa;border-radius:8px;text-align:center;">${code}</div>
            <p style="color:#9ba6b7;font-size:12px;margin:18px 0 0;line-height:1.6;">
              본인이 요청하지 않았다면 이 메일을 무시해도 됩니다.<br/>코드는 10분 후 만료됩니다.
            </p>
          </div>
        </div>`,
      }),
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      return json({ error: `이메일 발송 실패 (${res.status}): ${b.message || '알 수 없는 오류'}` }, 502);
    }
  } catch (e) {
    return json({ error: `이메일 발송 중 오류: ${e.message}` }, 502);
  }
  return json({ token, expiresAt });
}

/* ── check-verify ───────────────────────────────────────────── */

async function handleCheckVerify(request, env) {
  let email, code, token;
  try { ({ email, code, token } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  const v = await verifyEmailToken(env, email, code, token);
  if (!v.ok) return json({ error: v.error }, v.status || 400);
  // 이미 가입된 이메일인지도 알려줌 (클라이언트가 가입/로그인 분기)
  const registered = !!(await env.POSTS.get(`user:${v.email}`, { type: 'json' }));
  return json({ verified: true, email: v.email, registered });
}

/* ── 글/요청 목록 조회 ────────────────────────────────────────────
   예전에는 KV list()의 낮은 한도를 피하려고 전체 목록을 idx:posts / idx:requests
   키 하나에 캐싱했는데, 글이 1건 바뀔 때마다 목록 전체를 다시 써야 해서
   쓰기 한도를 빠르게 소진시켰다. D1에서는 행 단위로 저장·조회하므로
   캐시 키와 그 재작성이 모두 필요 없다. ── */

async function getPostsIndex(env) {
  return listPosts(env.DB, env.POSTS);
}
async function getRequestsIndex(env) {
  return listRequests(env.DB, env.POSTS);
}
// D1에서는 레코드를 저장하면 목록에 바로 반영되므로 아무것도 하지 않는다.
// KV 폴백(테스트·로컬)에서만 기존처럼 목록 캐시를 갱신한다.
async function savePostsIndex(env, arr) {
  await saveIndex(env.DB, env.POSTS, POSTS_INDEX_KEY, arr);
}
async function saveRequestsIndex(env, arr) {
  await saveIndex(env.DB, env.POSTS, REQUESTS_INDEX_KEY, arr);
}
async function updateRequestsIndexEntry(env, updated) {
  if (env.DB) return;
  const idx = await getRequestsIndex(env);
  const i = idx.findIndex(r => r.id === updated.id);
  if (i >= 0) idx[i] = updated; else idx.push(updated);
  await saveRequestsIndex(env, idx);
}

/* ── PRO 저장조건·백그라운드 Web Push ────────────────────────────
   PRO는 1회성 영구 이용권이며, 가입자는 원하는 시점에 계정당 한 번
   30일 무료 이용권을 활성화할 수 있다. ── */

const PREMIUM_ALERT_INDEX_KEY = 'idx:premium-alert-subscribers';

function webPushConfigured(env) {
  return !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
}

// 출시 기념 무료 기간. 전원에게 PRO를 여는 것과, 그 사실을 사용자 화면에 제대로
// 알리는 것은 다른 문제다. 서버만 알고 있으면 사용자에게는 30일 체험권이 곧 끝나는
// 것처럼 보인다.
function freeEraUntil(env) {
  if (String(env.BETA_ALL_PREMIUM || '').toLowerCase() !== 'true') return null;
  const raw = String(env.FREE_ERA_UNTIL || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00.000Z` : null;
}

async function isPremiumAccount(env, email, allowSandbox = false) {
  if (String(env.BETA_ALL_PREMIUM || '').toLowerCase() === 'true') return true;
  const user = await env.POSTS.get(`user:${email}`, { type: 'json' });
  return getProStatus(user || {}, Date.now(), { allowSandbox }).active;
}

async function handlePremiumStatus(env, authEmail, allowSandbox = false) {
  const user = await refreshStoredApplePurchase(env, authEmail);
  if (!user) return json({ error: '가입된 계정을 찾을 수 없습니다' }, 404);
  return json({ ok: true, premium: withFreeEra(env, getProStatus(user, Date.now(), { allowSandbox })) });
}

/* 무료 기간에는 영구 이용권을 산 사람 말고는 전부 '무료 기간' 상태로 알린다.
   체험권 정보(trialAvailable)는 건드리지 않는다 — 무료 기간이 끝난 뒤에도
   아직 안 쓴 체험권을 그대로 쓸 수 있어야 한다. */
function withFreeEra(env, status) {
  const until = freeEraUntil(env);
  if (!until || status.entitlement === 'lifetime') return status;
  return { ...status, active: true, entitlement: 'free', expiresAt: until, freeEraUntil: until };
}

const APPLE_PURCHASE_REFRESH_MS = 6 * 60 * 60 * 1000;

function appleIapConfigured(env) {
  return !!(env.APPLE_IAP_KEY_ID && env.APPLE_IAP_ISSUER_ID && env.APPLE_IAP_PRIVATE_KEY);
}

function applePurchasePublicConfig(env) {
  return {
    productId: CREWSWAP_PRO_PRODUCT_ID,
    bundleId: CREWSWAP_BUNDLE_ID,
    verificationEnabled: appleIapConfigured(env),
  };
}

async function refreshStoredApplePurchase(env, email, force = false) {
  const key = `user:${email}`;
  const user = await env.POSTS.get(key, { type: 'json' });
  if (!user?.proPurchase?.transactionId || user.proLifetimeSource !== 'apple' || !appleIapConfigured(env)) return user;
  const checkedAt = Date.parse(user.proPurchase.lastVerifiedAt || '');
  if (!force && Number.isFinite(checkedAt) && Date.now() - checkedAt < APPLE_PURCHASE_REFRESH_MS) return user;
  try {
    const verified = await fetchAppleTransaction(env, user.proPurchase.transactionId);
    const sandboxPurchase = verified.environment === 'sandbox';
    const next = {
      ...user,
      proLifetime: sandboxPurchase ? user.proLifetime === true : verified.ok,
      proSandboxExpiresAt: sandboxPurchase
        ? (verified.ok ? user.proSandboxExpiresAt || new Date(Date.now() + PRO_SANDBOX_DURATION_MS).toISOString() : null)
        : user.proSandboxExpiresAt || null,
      proPurchase: {
        ...user.proPurchase,
        environment: verified.environment,
        lastVerifiedAt: new Date().toISOString(),
        revokedAt: verified.revoked ? new Date().toISOString() : null,
      },
    };
    await env.POSTS.put(key, JSON.stringify(next));
    return next;
  } catch (error) {
    console.warn('Apple PRO entitlement refresh failed', error?.message || error);
    return user;
  }
}

async function handleProPurchaseConfig(env) {
  return json(applePurchasePublicConfig(env));
}

async function handleProPurchaseVerify(request, env, authEmail) {
  if (!appleIapConfigured(env)) return json({ error: 'App Store 결제 검증 서버 설정이 필요합니다', code: 'APPLE_IAP_NOT_CONFIGURED' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청입니다' }, 400); }
  const transactionId = String(body?.transactionId || '').trim();
  const signedTransaction = String(body?.signedTransaction || '').trim();
  if (!transactionId || !signedTransaction) return json({ error: 'App Store 거래 정보가 필요합니다' }, 400);

  try {
    const clientPayload = decodeAppleTransaction(signedTransaction);
    const clientValidation = validateCrewSwapTransaction(clientPayload, transactionId);
    if (!clientValidation.ok && !clientValidation.revoked) {
      return json({ error: '듀티스왑 PRO 거래 정보가 일치하지 않습니다', code: clientValidation.code }, 400);
    }
  } catch {
    return json({ error: 'App Store 거래 정보 형식이 올바르지 않습니다' }, 400);
  }

  let verified;
  try {
    verified = await fetchAppleTransaction(env, transactionId);
  } catch (error) {
    return json({ error: 'Apple에서 구매 내역을 확인하지 못했습니다', code: 'APPLE_VERIFY_FAILED' }, 502);
  }

  const payload = verified.payload || {};
  const originalTransactionId = String(payload.originalTransactionId || '');
  const bindingKey = `iap:apple:${verified.environment}:${originalTransactionId}`;
  const existingOwner = await env.POSTS.get(bindingKey, { type: 'json' });
  if (existingOwner?.email && existingOwner.email !== authEmail) {
    return json({ error: '이 App Store 구매는 다른 듀티스왑 계정에 연결되어 있습니다', code: 'PURCHASE_ALREADY_LINKED' }, 409);
  }

  const userKey = `user:${authEmail}`;
  const user = await env.POSTS.get(userKey, { type: 'json' });
  if (!user) return json({ error: '가입된 계정을 찾을 수 없습니다' }, 404);
  const now = new Date().toISOString();
  const sandboxPurchase = verified.environment === 'sandbox';
  const next = {
    ...user,
    proLifetime: sandboxPurchase ? user.proLifetime === true : verified.ok,
    proLifetimeSource: sandboxPurchase ? user.proLifetimeSource || null : 'apple',
    proSandboxExpiresAt: sandboxPurchase && verified.ok
      ? new Date(Date.now() + PRO_SANDBOX_DURATION_MS).toISOString()
      : user.proSandboxExpiresAt || null,
    proPurchase: {
      productId: CREWSWAP_PRO_PRODUCT_ID,
      transactionId: String(payload.transactionId || transactionId),
      originalTransactionId,
      environment: verified.environment,
      purchasedAt: payload.purchaseDate ? new Date(Number(payload.purchaseDate)).toISOString() : now,
      lastVerifiedAt: now,
      revokedAt: verified.revoked ? now : null,
    },
  };
  await env.POSTS.put(userKey, JSON.stringify(next));
  await env.POSTS.put(bindingKey, JSON.stringify({ email: authEmail, productId: CREWSWAP_PRO_PRODUCT_ID, linkedAt: existingOwner?.linkedAt || now }));

  if (!verified.ok) {
    return json({ error: '환불되거나 취소된 구매입니다', code: verified.code, premium: getProStatus(next, Date.now(), { allowSandbox: sandboxPurchase }) }, 409);
  }
  return json({
    ok: true,
    premium: getProStatus(next, Date.now(), { allowSandbox: sandboxPurchase }),
    transactionId: next.proPurchase.transactionId,
    environment: verified.environment,
  });
}

/* ── coupon-purchase-verify (급구 쿠폰 구매 검증·지급) ──────────
   PRO(비소모형)와 다른 점이 셋이다.
   1. 소모형이라 같은 사람이 몇 번이든 산다 — 거래를 originalTransactionId가 아니라
      transactionId로 묶어야 두 번째 구매가 막히지 않는다.
   2. 지급 수량은 상품 ID에서만 나온다. 클라이언트가 보낸 수량은 쓰지 않는다.
   3. 지갑의 operationId가 그대로 멱등키라, 같은 거래로 두 번 요청해도 한 번만 쌓인다. */
async function handleCouponPurchaseVerify(request, env, authEmail) {
  if (!appleIapConfigured(env)) return json({ error: 'App Store 결제 검증 서버 설정이 필요합니다', code: 'APPLE_IAP_NOT_CONFIGURED' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청입니다' }, 400); }
  const transactionId = String(body?.transactionId || '').trim();
  const signedTransaction = String(body?.signedTransaction || '').trim();
  if (!transactionId || !signedTransaction) return json({ error: 'App Store 거래 정보가 필요합니다' }, 400);

  try {
    const clientPayload = decodeAppleTransaction(signedTransaction);
    const clientValidation = validateCrewSwapTransaction(clientPayload, transactionId, CREWSWAP_COUPON_PRODUCT_IDS);
    if (!clientValidation.ok) {
      return json({ error: '급구 쿠폰 거래 정보가 일치하지 않습니다', code: clientValidation.code }, 400);
    }
  } catch {
    return json({ error: 'App Store 거래 정보 형식이 올바르지 않습니다' }, 400);
  }

  let verified;
  try {
    verified = await fetchAppleTransaction(env, transactionId, fetch, CREWSWAP_COUPON_PRODUCT_IDS);
  } catch {
    return json({ error: 'Apple에서 구매 내역을 확인하지 못했습니다', code: 'APPLE_VERIFY_FAILED' }, 502);
  }
  if (!verified.ok) {
    return json({ error: '환불되거나 취소된 구매입니다', code: verified.code }, 409);
  }

  const payload = verified.payload || {};
  const productId = String(payload.productId || '');
  const coupons = couponsForProduct(productId);
  if (!coupons) return json({ error: '급구 쿠폰 상품이 아닙니다', code: 'PRODUCT_MISMATCH' }, 400);

  // 소모형은 거래 하나가 곧 구매 하나다. 다른 계정이 같은 영수증을 들고 와도 막는다.
  const bindingKey = `iap:coupon:${verified.environment}:${payload.transactionId || transactionId}`;
  const existingOwner = await env.POSTS.get(bindingKey, { type: 'json' });
  if (existingOwner?.email && existingOwner.email !== authEmail) {
    return json({ error: '이 App Store 구매는 다른 듀티스왑 계정에 연결되어 있습니다', code: 'PURCHASE_ALREADY_LINKED' }, 409);
  }

  const grant = await runWalletCommand(env, authEmail, {
    type: 'grant-coupon',
    operationId: `iap:coupon:${verified.environment}:${payload.transactionId || transactionId}`,
    amount: coupons,
  });
  if (!grant.ok) return json({ error: '쿠폰 지급에 실패했습니다', code: grant.code }, 500);

  await env.POSTS.put(bindingKey, JSON.stringify({
    email: authEmail,
    productId,
    coupons,
    environment: verified.environment,
    linkedAt: existingOwner?.linkedAt || new Date().toISOString(),
  }));

  return json({
    ok: true,
    productId,
    granted: grant.duplicate ? 0 : coupons,
    duplicate: !!grant.duplicate,
    environment: verified.environment,
    wallet: grant.wallet,   // runWalletCommand가 이미 공개용으로 정리해 돌려준다
  });
}

async function handlePremiumTrialActivate(env, authEmail) {
  // 무료 기간에는 이미 PRO가 열려 있다. 여기서 체험권을 켜면 아무 이득 없이
  // 계정당 한 번뿐인 권리만 소진된다.
  if (freeEraUntil(env)) {
    return json({ error: '지금은 무료 이용 기간이라 PRO 기능을 모두 쓰실 수 있습니다. 체험권은 그대로 남겨둡니다.', code: 'FREE_ERA' }, 409);
  }
  const key = `user:${authEmail}`;
  const user = await env.POSTS.get(key, { type: 'json' });
  if (!user) return json({ error: '가입된 계정을 찾을 수 없습니다' }, 404);
  const activation = activateProTrial(user);
  if (!activation.ok) {
    const error = activation.code === 'PRO_ALREADY_LIFETIME'
      ? '이미 PRO 영구 이용권을 사용 중입니다'
      : 'PRO 30일 무료 이용권은 계정당 한 번만 사용할 수 있습니다';
    return json({ error, code: activation.code, premium: activation.status }, 409);
  }
  await env.POSTS.put(key, JSON.stringify(activation.user));
  return json({ ok: true, premium: activation.status });
}

async function getPremiumAlertIndex(env) {
  return listPremiumAlerts(env.DB, env.POSTS);
}

async function savePremiumAlertIndex(env, records) {
  await savePremiumAlerts(env.DB, env.POSTS, records);
}

function sanitizePushSubscription(value) {
  const endpoint = String(value?.endpoint || '').trim();
  const p256dh = String(value?.keys?.p256dh || '').trim();
  const auth = String(value?.keys?.auth || '').trim();
  if (!endpoint.startsWith('https://') || !p256dh || !auth) return null;
  return { endpoint: endpoint.slice(0, 2048), expirationTime: value?.expirationTime || null, keys: { p256dh, auth } };
}

async function handlePremiumAlertConfig(env) {
  return json({
    enabled: webPushConfigured(env) || nativePushConfigured(env),
    webPushEnabled: webPushConfigured(env),
    nativePushEnabled: nativePushConfigured(env),
    vapidPublicKey: env.VAPID_PUBLIC_KEY || '',
    betaAllPremium: String(env.BETA_ALL_PREMIUM || '').toLowerCase() === 'true',
    freeEraUntil: freeEraUntil(env),
  });
}

async function handlePremiumAlertSync(request, env, authEmail, allowSandbox = false) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const email = authEmail;
  if (!email.endsWith('@jejuair.net')) return json({ error: '제주항공 계정이 필요합니다' }, 400);
  const user = await env.POSTS.get(`user:${email}`, { type: 'json' });
  if (!user) return json({ error: '가입된 계정을 찾을 수 없습니다' }, 404);
  // 기기 등록 자체는 무료 사용자에게도 열어둔다 — 급구 알림은 등급이 맞는 사람
  // 전원에게 가야 성사되기 때문이다. 저장 조건(searches)만 PRO 혜택으로 남긴다.
  const isPro = await isPremiumAccount(env, email, allowSandbox);
  if (!isPro && body?.searches !== undefined && sanitizeSavedSearches(body.searches).length) {
    return json({ error: '조건 저장은 PRO 전용입니다', code: 'PREMIUM_REQUIRED' }, 403);
  }

  const searches = isPro ? sanitizeSavedSearches(body?.searches) : [];
  const subscription = sanitizePushSubscription(body?.subscription);
  const nativeDevice = sanitizeNativeDevice(body?.nativeDevice);
  const profile = pickProfile(user.profile || {});
  const records = await getPremiumAlertIndex(env);
  const index = records.findIndex(record => record.email === email);
  const previous = index >= 0 ? records[index] : { email, subscriptions: [], nativeDevices: [], notifiedPostIds: [] };
  const subscriptions = Array.isArray(previous.subscriptions) ? previous.subscriptions : [];
  const nativeDevices = Array.isArray(previous.nativeDevices) ? previous.nativeDevices : [];

  if (subscription && !subscriptions.some(item => item.endpoint === subscription.endpoint)) {
    subscriptions.push(subscription);
  }
  if (nativeDevice) {
    const deviceIndex = nativeDevices.findIndex(item => item.token === nativeDevice.token);
    if (deviceIndex >= 0) nativeDevices[deviceIndex] = nativeDevice;
    else nativeDevices.push(nativeDevice);
  }

  const next = {
    ...previous,
    email,
    profile,
    searches,
    subscriptions: subscriptions.slice(-5),
    nativeDevices: nativeDevices.slice(-5),
    notifiedPostIds: Array.isArray(previous.notifiedPostIds) ? previous.notifiedPostIds.slice(-300) : [],
    storeEnvironment: allowSandbox ? 'sandbox' : 'production',
    sandboxProUntil: allowSandbox ? user.proSandboxExpiresAt || null : null,
    updatedAt: new Date().toISOString(),
  };

  if (index >= 0) records[index] = next; else records.push(next);
  await savePremiumAlertIndex(env, records);
  return json({
    ok: true,
    searches: searches.length,
    devices: next.subscriptions.length + next.nativeDevices.length,
    webPushEnabled: webPushConfigured(env),
    nativePushEnabled: nativePushConfigured(env),
  });
}

async function handlePremiumAlertTest(env, authEmail, allowSandbox = false) {
  if (!(await isPremiumAccount(env, authEmail, allowSandbox))) {
    return json({ error: 'PRO 전용 기능입니다', code: 'PREMIUM_REQUIRED' }, 403);
  }
  if (!apnsConfigured(env)) return json({ error: 'APNs 서버 설정이 필요합니다' }, 503);

  const records = await getPremiumAlertIndex(env);
  const index = records.findIndex(record => record.email === authEmail);
  if (index < 0 || !(records[index].nativeDevices || []).length) {
    return json({ error: '등록된 iPhone 알림 기기가 없습니다' }, 409);
  }

  const record = records[index];
  const alive = [];
  const failures = [];
  let delivered = 0;
  for (const device of record.nativeDevices || []) {
    try {
      const result = await sendNativeNotification(env, device, {
        title: '🔔 듀티스왑 알림 테스트',
        body: '백그라운드 알림이 정상 연결되었습니다.',
        route: 'find',
        postId: '',
        data: { url: './#find' },
      });
      if (result.ok) {
        alive.push(result.environment ? { ...device, environment: result.environment } : device);
        delivered += 1;
      } else {
        failures.push(result.reason || 'PUSH_DELIVERY_FAILED');
        if (!result.gone) alive.push(device);
      }
    } catch (error) {
      failures.push(error?.message || 'APNS_DELIVERY_FAILED');
      alive.push(device);
    }
  }

  record.nativeDevices = alive;
  record.updatedAt = new Date().toISOString();
  records[index] = record;
  await savePremiumAlertIndex(env, records);
  if (!delivered) return json({ error: 'iPhone 테스트 알림 전송에 실패했습니다', failures }, 502);
  return json({ ok: true, delivered });
}

/* 급구 알림 — 등급이 맞는 가입자 전원에게 보낸다.
   조건 알림(notifyPremiumSubscribers)과 다른 점이 둘 있다. 저장한 조건을 보지 않고,
   PRO 여부도 보지 않는다. 급구는 닿는 사람이 많아야 성사되는 기능이기 때문이다. */
async function notifyUrgentPost(env, post) {
  const canWebPush = webPushConfigured(env);
  const canNativePush = nativePushConfigured(env);
  if (!canWebPush && !canNativePush) return;
  const records = await getPremiumAlertIndex(env);
  if (!records.length) return;
  if (canWebPush) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

  const title = '🚨 급구 스왑';
  const body = `${post.offered?.patternName || post.offered?.summary || '급하게 바꿀 근무'} · 지금 확인해주세요`;
  const payload = JSON.stringify({ title, body, tag: `crewswap-urgent-${post.id}`, data: { url: './#find', postId: post.id } });
  let changed = false;

  for (const record of records) {
    if (!record?.email || record.email === post.ownerEmail) continue;
    if ((record.notifiedPostIds || []).includes(post.id)) continue;
    if (hiddenDemoPost(post, record.email)) continue;
    if (!subscriberCanTakeUrgentPost(record.profile, post, gradePolicy)) continue;

    const alive = [];
    let delivered = false;
    for (const subscription of canWebPush ? (record.subscriptions || []) : []) {
      try {
        await webpush.sendNotification(subscription, payload, { TTL: 3600, urgency: 'high', topic: String(post.id).slice(-32) });
        alive.push(subscription); delivered = true;
      } catch (error) {
        const status = error?.statusCode || error?.status || 0;
        if (status !== 404 && status !== 410) alive.push(subscription);
      }
    }
    record.subscriptions = alive;

    const aliveNative = [];
    for (const device of canNativePush ? (record.nativeDevices || []) : []) {
      const result = await sendNativeNotification(env, device, {
        title, body, tag: `crewswap-urgent-${post.id}`,
        route: 'find', postId: post.id, data: { url: './#find', postId: post.id },
      });
      if (result.ok) delivered = true;
      if (!result.gone) aliveNative.push(device);
    }
    record.nativeDevices = aliveNative;

    if (delivered) {
      record.notifiedPostIds = [...(record.notifiedPostIds || []), post.id].slice(-300);
      changed = true;
    }
  }
  if (changed) await savePremiumAlertIndex(env, records);
}

/* 기기 하나에 알림 한 건. iOS는 APNs, 안드로이드는 FCM으로 갈린다.
   호출하는 쪽이 플랫폼을 신경 쓰지 않도록 여기서 나눈다.
   돌려주는 값: { ok, gone } — gone이면 등록이 끊긴 토큰이라 목록에서 지운다. */
function nativePushConfigured(env) {
  return apnsConfigured(env) || fcmConfigured(env);
}

async function sendNativeNotification(env, device, payload) {
  if (device?.platform === 'android') {
    if (!fcmConfigured(env)) return { ok: false, gone: false };
    try {
      await sendFcmNotification(env, device, payload);
      return { ok: true, gone: false };
    } catch (error) {
      return { ok: false, gone: !!error?.gone, reason: error?.message };
    }
  }
  if (!apnsConfigured(env)) return { ok: false, gone: false };
  try {
    const result = await sendApnsNotification(env, device, payload);
    return { ok: result?.ok !== false, gone: !!result?.permanent, environment: result?.environment };
  } catch (error) {
    return { ok: false, gone: error?.status === 410, reason: error?.message };
  }
}

/* 한 사람에게 알림 한 건 — 받은 요청·의향 알림. 기기 등록은 PRO 알림과 같은 목록을 쓴다.
   끊긴 기기는 목록에서 지운다. 보냈으면 true. */
async function notifyUser(env, email, { title, body, tag, route = 'requests' }) {
  const canWebPush = webPushConfigured(env);
  const canNativePush = nativePushConfigured(env);
  if (!email || (!canWebPush && !canNativePush)) return false;
  const records = await getPremiumAlertIndex(env);
  const record = records.find(r => r?.email === email);
  if (!record) return false;
  if (canWebPush) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const url = `./#${route}`;
  const payload = JSON.stringify({ title, body, tag, data: { url } });
  let delivered = false, changed = false;
  const alive = [];
  for (const subscription of canWebPush ? (record.subscriptions || []) : []) {
    try { await webpush.sendNotification(subscription, payload, { TTL: 86400, urgency: 'high' }); alive.push(subscription); delivered = true; }
    catch (error) { const s = error?.statusCode || error?.status || 0; if (s !== 404 && s !== 410) alive.push(subscription); else changed = true; }
  }
  const aliveNative = [];
  for (const device of canNativePush ? (record.nativeDevices || []) : []) {
    const result = await sendNativeNotification(env, device, { title, body, tag, route, data: { url } });
    if (result.ok) delivered = true;
    if (!result.gone) aliveNative.push(device); else changed = true;
  }
  if (changed) {
    if (canWebPush) record.subscriptions = alive;
    if (canNativePush) record.nativeDevices = aliveNative;
    await savePremiumAlertIndex(env, records);
  }
  return delivered;
}

const AWAITING_RECIPIENT = new Set(['상대가 바꿀 날 고르는 중', '의향 문의', '요청 대기']);
const REMIND_AFTER_MS = 2 * 24 * 3600e3;

function requestArrivalMessage(rec) {
  const ask = rec.type === 'ask';
  return {
    title: ask ? '💬 양도 의향이 도착했어요' : '📩 스왑 요청이 도착했어요',
    body: `${rec.fromNick || '동료'} 님 · ${rec.postTitle || '내 스왑 글'} — 요청 탭에서 확인해 주세요`,
    tag: `crewswap-request-${rec.id}`,
  };
}

/* 받은 쪽이 2일 넘게 답하지 않은 요청에 한 번 더 알린다. 글이 끝났으면 건너뛴다.
   remindedAt 을 남겨 한 요청에 한 번만 보낸다. */
async function remindStalledRequests(env, now = Date.now()) {
  const idx = await getRequestsIndex(env);
  let sent = 0;
  for (const item of idx) {
    if (!item || !AWAITING_RECIPIENT.has(item.status) || item.remindedAt) continue;
    if (now - Date.parse(item.createdAt || 0) < REMIND_AFTER_MS) continue;
    const rec = await env.POSTS.get(`req:${item.id}`, { type: 'json' });
    if (!rec || !AWAITING_RECIPIENT.has(rec.status) || rec.remindedAt) continue;
    const post = await env.POSTS.get(`post:${rec.postId}`, { type: 'json' });
    rec.remindedAt = new Date(now).toISOString();
    if (post && post.status === 'active' && !postDeadlinePassed(post, now)) {
      const days = Math.floor((now - Date.parse(rec.createdAt)) / 864e5);
      const msg = requestArrivalMessage(rec);
      if (await notifyUser(env, rec.toEmail, {
        title: '⏰ 답을 기다리는 요청이 있어요',
        body: `${rec.fromNick || '동료'} 님이 ${days}일째 기다리고 있어요 · ${rec.postTitle || ''}`,
        tag: msg.tag,
      })) sent++;
    }
    await env.POSTS.put(`req:${rec.id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
  }
  return sent;
}

// 친구 스케줄 — 처리는 friends.mjs, 여기서는 입출력과 알림만.
async function handleFriends(path, request, env, me, ctx) {
  let body = {};
  try { body = await request.json(); } catch { /* 목록 조회는 본문 없음 */ }
  let r;
  if (path === '/api/friends-list') r = { body: await handleFriendsList(env, me) };
  else if (path === '/api/friends-search') r = { body: await handleFriendsSearch(env, me, body.q) };
  else if (path === '/api/friends-request') r = await handleFriendsRequest(env, me, body.id);
  else if (path === '/api/friends-respond') r = await handleFriendsRespond(env, me, body.id, !!body.accept);
  else if (path === '/api/friends-remove') r = await handleFriendsRemove(env, me, body.id);
  else if (path === '/api/friends-schedule') r = await handleFriendsSchedule(env, me, body.id);
  else if (path === '/api/friends-settings') r = await handleFriendsSettings(env, me, body.allowDirect);
  else if (path === '/api/friends-swap-start') {
    r = await handleFriendsSwapStart(env, me, body.id, body.days, mogijiPolicy);
    if (r.created) { const idx = await getPostsIndex(env); idx.push(r.created); await savePostsIndex(env, idx); }
  }
  else if (path === '/api/friends-swap-cancel') {
    await closeFriendPostsWithoutRequest(env, p => p.id === body.postId && (p.visibleTo || []).includes(me));
    r = { body: { ok: true } };
  }
  else return json({ error: 'Not found' }, 404);
  if (r.notify && ctx?.waitUntil) {
    const user = await env.POSTS.get(`user:${me}`, { type: 'json' });
    const name = user?.profile?.realName || user?.profile?.nickname || '동료';
    const accepted = r.body?.status === 'friend';
    ctx.waitUntil(notifyUser(env, r.notify, {
      title: accepted ? '👥 친구가 되었어요' : '👥 친구 요청이 왔어요',
      body: accepted ? `${name} 님과 서로 스케줄을 볼 수 있어요` : `${name} 님이 스케줄 공유 친구를 요청했어요`,
      tag: `crewswap-friend-${accepted ? 'ok' : 'req'}`, route: 'friends',
    }).catch(() => {}));
  }
  return json(r.body, r.status || 200);
}

async function notifyPremiumSubscribers(env, post) {
  const canWebPush = webPushConfigured(env);
  const canNativePush = nativePushConfigured(env);
  if (!canWebPush && !canNativePush) return;
  const records = await getPremiumAlertIndex(env);
  if (!records.length) return;

  if (canWebPush) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  let changed = false;

  for (const record of records) {
    if (!record?.email || record.email === post.ownerEmail) continue;
    const sandboxRecord = record.storeEnvironment === 'sandbox'
      && Date.parse(record.sandboxProUntil || '') > Date.now();
    if (!(await isPremiumAccount(env, record.email, sandboxRecord))) continue;
    if (hiddenDemoPost(post, record.email)) continue;
    if (!subscriberCanUsePost(record.profile, post)) continue;
    if ((record.notifiedPostIds || []).includes(post.id)) continue;

    const matched = matchingSearches(post, record.searches);
    if (!matched.length) continue;
    const label = matched.map(search => search.label).filter(Boolean).slice(0, 2).join(', ') || '저장한 조건';
    const body = `${label} · ${post.offered?.patternName || post.offered?.summary || post.offered?.type || '새 스왑'}`;
    const payload = JSON.stringify({
      title: '🔔 조건에 맞는 새 스왑',
      body,
      tag: `crewswap-${post.id}`,
      data: { url: './#find', postId: post.id },
    });

    const alive = [];
    let delivered = false;
    for (const subscription of canWebPush ? (record.subscriptions || []) : []) {
      try {
        await webpush.sendNotification(subscription, payload, { TTL: 3600, urgency: 'high', topic: String(post.id).slice(-32) });
        alive.push(subscription);
        delivered = true;
      } catch (error) {
        const status = error?.statusCode || error?.status || 0;
        if (status !== 404 && status !== 410) alive.push(subscription);
      }
    }

    record.subscriptions = alive;
    const aliveNative = [];
    for (const device of canNativePush ? (record.nativeDevices || []) : []) {
      const result = await sendNativeNotification(env, device, {
        title: '🔔 조건에 맞는 새 스왑',
        body,
        route: 'find',
        postId: post.id,
        data: { url: './#find', postId: post.id },
      });
      if (result.ok) {
        aliveNative.push(result.environment ? { ...device, environment: result.environment } : device);
        delivered = true;
      } else if (!result.gone) {
        aliveNative.push(device);
      }
    }
    record.nativeDevices = aliveNative;
    if (delivered) record.notifiedPostIds = [...(record.notifiedPostIds || []), post.id].slice(-300);
    changed = true;
  }

  if (changed) await savePremiumAlertIndex(env, records);
}

/* ── 나만의 편조 알림 (무료) ──────────────────────────────────────
   피할 이름은 avoid:<이메일> 에만 둔다. 응답에는 이름을 절대 싣지 않고, 걸리는지 여부만
   내려 보낸다. 누구나 쓰는 무료 기능이다(2026-10-27 Kay). */
async function avoidNamesOf(env, email) {
  if (!email) return [];
  const names = avoidNamesOfRecord(await env.POSTS.get(AVOID_KEY(email), { type: 'json' }));
  return names;
}

function scheduleLoader(env) {
  const cache = new Map();
  return email => {
    const key = String(email || '').toLowerCase();
    if (!cache.has(key)) cache.set(key, env.POSTS.get(`schedule:${key}`, { type: 'json' }).then(r => r?.schedules || []).catch(() => []));
    return cache.get(key);
  };
}

async function handleAvoidGet(env, authEmail) {
  const rec = await env.POSTS.get(AVOID_KEY(authEmail), { type: 'json' });
  return json({ ok: true, names: avoidNamesOfRecord(rec) });   // 본인에게만 본인 목록을 돌려준다
}

async function handleAvoidSet(request, env, authEmail) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const raw = (Array.isArray(body?.names) ? body.names : []).map(v => String(v || '').trim()).filter(Boolean);
  if (raw.length > AVOID_MAX) return json({ error: `최대 ${AVOID_MAX}명까지 등록할 수 있습니다` }, 400);
  if (!raw.length) { await env.POSTS.delete(AVOID_KEY(authEmail)); return json({ ok: true, names: [] }); }
  const names = [...new Set(raw.map(normalizeAvoidName))];
  if (names.some(n => !n)) return json({ error: '이름은 한글·영문 2~20자로 입력해 주세요 (동명이인 구분 글자 포함)' }, 400);
  await env.POSTS.put(AVOID_KEY(authEmail), JSON.stringify({ names, updatedAt: new Date().toISOString() }));
  return json({ ok: true, names });
}

// 편조구성원 미리보기(PRO)는 꺼 둔다 — 동료 실명은 누구에게나 상호 수락 후에만 공개(Kay, OPEN 70).
const PRO_CREW_PREVIEW = false;

/* ── posts-get ──────────────────────────────────────────────── */

// PRO 구독 혜택: 편조구성원(동료 이름)을 상호 수락 전에도 미리 볼 수 있다.
// 무료 사용자에게는 이 글이 공개 목록에 뜨는 시점에 crewPublic을 아예 보내지
// 않고, 상호 수락 완료 후(handleRequestsRequesterAccept)에만 별도로 공개한다.
/* ── posts-public (가입 전 둘러보기) ──────────────────────────
   회사 게시판처럼 누구나 보는 범위만 내준다: 운항/객실, 날짜, 편명, 체크인·체크아웃.
   누가 올렸는지(닉네임·직책·베이스)와 노선·메모·기종은 가입해야 보인다(posts-get). */
function publicBoardPost(p) {
  const o = p.offered || {};
  const days = (Array.isArray(o.daySchedules) && o.daySchedules.length ? o.daySchedules : [{
    month: (o.startDate || '').slice(0, 7), day: Number((o.startDate || '').slice(8, 10)) || null,
    title: null, reportTime: o.reportTime, releaseTime: o.releaseTime,
  }]).map(d => ({
    date: d.month && d.day ? `${d.month}-${String(d.day).padStart(2, '0')}` : null,
    // 편명·근무코드만 (일부 근무는 title 에 'DAD-ICN' 같은 노선이 들어 있어 뺀다)
    flight: d.title && !/[-→]/.test(d.title) ? d.title : null,
    checkIn: d.reportTime || null,
    checkOut: d.releaseTime || null,
  }));
  return { id: p.id, crewType: p.crewType === 'CABIN' ? 'CABIN' : 'PILOT', days };
}

// 심사·시연용 데모 계정의 글은 데모 계정끼리만 보인다(2026-12-11 Kay).
const DEMO_EMAILS = new Set(['appreview@rufnekcrew.com', 'demo2@rufnekcrew.com']);
function hiddenDemoPost(post, viewerEmail) {
  return DEMO_EMAILS.has(post?.ownerEmail) && !DEMO_EMAILS.has(viewerEmail);
}

/* 친구 직접 요청 글(FP-)은 살아 있는 요청이 없으면 내린다(2026-12-11 Kay).
   취소·거절 때 바로, 구버전 앱이 남긴 것은 매일 한 번 정리한다. */
async function closeFriendPostsWithoutRequest(env, match) {
  const live = new Set((await getRequestsIndex(env)).filter(r => r && !r.declined).map(r => r.postId));
  const idx = await getPostsIndex(env);
  for (const post of idx) {
    if (!post?.friendDirect || post.status !== 'active' || live.has(post.id) || !match(post)) continue;
    post.status = 'cancelled';
    post.closedAt = new Date().toISOString();
    await env.POSTS.put(`post:${post.id}`, JSON.stringify(post));
  }
  await savePostsIndex(env, idx);
}

// 스테이션 호텔 정보 — 승무원 숙소는 보안에 민감해 로그인한 실제 사용자에게만 준다.
// 심사용 데모 계정에는 화면을 확인할 수 있게 예시 한 건만 준다(심사 메모에 그렇게 적는다).
const DEMO_HOTELS = { ICN: { updated: '2026-12-20', hotel: '예시 호텔 (Sample Hotel)', address: 'Incheon International Airport', tel: '',
  toHotel: '1층 도착장 셔틀 정류장 · 10분', toAirport: '호텔 로비 · 10분', meal: '조식 06:00~10:00', wifi: '객실 무료',
  note: '심사용 예시입니다. 실제 호텔 정보는 항공사 임직원 계정에만 표시됩니다. (Sample for review; real hotel data is shown only to verified airline staff.)' } };
async function handleHotelsGet(env, authEmail) {
  if (DEMO_EMAILS.has(authEmail)) return json({ hotels: DEMO_HOTELS });
  if (!env.DB) return json({ hotels: {} });
  const { results } = await env.DB.prepare('SELECT code, data FROM hotels ORDER BY code').all();
  return json({ hotels: Object.fromEntries(results.map(r => [r.code, JSON.parse(r.data)])) });
}

async function handlePostsPublic(env) {
  const idx = await getPostsIndex(env);
  // 지난 근무는 뺀다 — 마감 처리 전이라 active 로 남은 글이 있다. 날짜는 한국 시간 기준.
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const posts = idx.filter(p => p && p.status === 'active' && !p.friendDirect && !hiddenDemoPost(p)).map(publicBoardPost)
    .filter(p => p.days.some(d => d.date && d.date >= today))
    .sort((a, b) => String(a.days[0]?.date).localeCompare(String(b.days[0]?.date)));
  return json({ posts });
}

async function handlePostsGet(request, env) {
  try {
    const auth = await authenticateRequest(request, env);
    const viewerIsPro = PRO_CREW_PREVIEW && auth ? await isPremiumAccount(env, auth.email) : false;
    const idx = await getPostsIndex(env);
    // 상호 수락돼 상신을 기다리는 글('submitting')도 함께 내려준다. 목록에서 사라지면
    // 왜 없어졌는지 알 수 없어 중복 요청을 반복하게 되므로, 진행 중이라는 사실을
    // 보여주되 클라이언트에서 요청 버튼을 막는다.
    // 나만의 편조 알림 — 내가 받게 될 근무(글 주인의 근무) 편조에 그 사람이 있으면 잠근다.
    const avoidNames = auth ? await avoidNamesOf(env, auth.email) : [];
    const loadSchedules = scheduleLoader(env);
    const avoidBlockedIds = new Set();
    if (avoidNames.length) {
      await Promise.all(idx.filter(p => p && p.ownerEmail && (p.status === 'active' || p.status === 'submitting')).map(async p => {
        if (dutyHasPerson(await loadSchedules(p.ownerEmail), dateKeysOf(p.offered, p.deadlineMonth), avoidNames)) avoidBlockedIds.add(p.id);
      }));
    }
    // 친구가 올린 글은 닉네임 대신 실명으로 보인다(2026-11-22 Kay).
    const friendNames = auth ? await friendRealNames(env, auth.email) : new Map();
    // 친구 직접 요청용 비공개 글은 요청한 사람에게만 보인다.
    const posts = idx.filter(p => p && (p.status === 'active' || p.status === 'submitting'))
      .filter(p => !hiddenDemoPost(p, auth?.email))
      .filter(p => !p.friendDirect || (auth && (p.visibleTo || []).includes(auth.email))).map(p => {
      const { deleteToken, ownerEmail, ownerValidationRoster, visibleTo, ...pub } = p;
      // 이메일 자체는 비공개, 연락 가능 여부만 노출 (구버전 글 식별용)
      pub.contactable = !!ownerEmail;
      if (friendNames.has(ownerEmail)) { pub.ownerNick = friendNames.get(ownerEmail); pub.friendOwner = true; }
      if (avoidBlockedIds.has(p.id)) pub.avoidBlocked = true;
      if (pub.offered && !viewerIsPro) {
        const { crewPublic, ...offeredPublic } = pub.offered;
        pub.offered = offeredPublic;
      }
      return pub;
    });

    // Use the server's original post snapshot: public crew names may already
    // have been removed for this viewer, and offered has no crewComposition.
    const viewerRecord = auth ? await env.POSTS.get(`user:${auth.email}`, { type: 'json' }) : null;
    const viewer = viewerRecord?.profile;
    if (viewer?.crewType === 'PILOT' && gradePolicy.gradeOf(viewer.roleType)) {
      const gradeInputs = new Map(idx.map(p => [p.id, { crewComposition: p.offered?.crewPublic }]));
      const everyName = posts.flatMap(p => crewGrades.parseCrew(gradeInputs.get(p.id)?.crewComposition).map(c => c.name));
      const known = await knownAGrades(env, everyName);
      for (const p of posts) {
        if (!p.offered) continue;
        const verdict = crewGrades.oppositeIsKnownA(gradeInputs.get(p.id), viewer.roleType, known, gradePolicy);
        if (verdict === true) p.offered.oppositeGrades = ['A'];
      }
    }
    return json({ posts });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── posts-get-mine (같은 계정이면 어느 기기에서든 내가 등록한 글 동기화) ── */

async function handlePostsGetMine(request, env, authEmail) {
  const email = authEmail;
  try {
    const idx = await getPostsIndex(env);
    const mine = idx
      .filter(p => p && p.ownerEmail === email && p.status === 'active')
      .map(({ ownerValidationRoster, ...post }) => post);
    return json({ posts: mine });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── posts-create ───────────────────────────────────────────── */

const POST_FIELDS = [
  'id', 'deleteToken', 'registeredAt',
  'airline', 'crewType', 'ownerRole', 'ownerNick', 'ownerRating', 'ownerBase', 'ownerEmail',
  'offered', 'wanted', 'ownerValidationRoster',
  'deadlineDay', 'deadlineMonth', 'watchers', 'status', 'creditSpent',
  'urgent',
];

async function handlePostsCreate(request, env, ctx, authEmail, allowSandbox = false) {
  let post;
  try { post = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  if (!post.id || !post.deleteToken || !post.offered || !post.wanted)
    return json({ error: '필수 필드 누락' }, 400);

  const clean = {};
  POST_FIELDS.forEach(k => { if (post[k] !== undefined) clean[k] = post[k]; });
  clean.ownerEmail = authEmail;
  clean.status = 'active';
  clean.registeredAt = clean.registeredAt || new Date().toISOString();
  // 등록비는 서버의 PRO 권한을 기준으로 확정한다. 무료 체험과 영구 PRO 모두 무제한이다.
  const unlimited = await isPremiumAccount(env, authEmail, allowSandbox);
  clean.creditSpent = unlimited ? 0 : 1;

  let debited = false;
  try {
    const existing = await env.POSTS.get(`post:${clean.id}`, { type: 'json' });
    if (existing) {
      if (existing.ownerEmail !== authEmail) return json({ error: '이미 사용된 글 ID입니다' }, 409);
      const current = await walletStatus(env, authEmail);
      return json({ id: existing.id, creditSpent: existing.creditSpent || 0, wallet: current.wallet, duplicate: true });
    }
    // 급구는 유료 쿠폰 1장. PRO 무제한은 등록 크레딧에만 해당하고 쿠폰에는 적용되지 않는다
    // — 쿠폰은 매달 나눠주는 무료분이 아니라 사서 쓰는 소모품이기 때문이다.
    clean.urgent = !!clean.urgent;
    if (clean.urgent) {
      const coupon = await runWalletCommand(env, authEmail, {
        type: 'spend-coupon', operationId: `post:urgent:${clean.id}`, amount: 1,
      });
      if (!coupon.ok) return json({ error: '급구 쿠폰이 없습니다', code: coupon.code, wallet: coupon.wallet }, 402);
    }
    const debit = await runWalletCommand(env, authEmail, {
      type: 'spend', operationId: `post:create:${clean.id}`, amount: 1, unlimited,
    });
    if (!debit.ok) {
      if (clean.urgent) await runWalletCommand(env, authEmail, {
        type: 'grant-coupon', operationId: `post:urgent-reverse:${clean.id}`, amount: 1, restoreOf: `post:urgent:${clean.id}`,
      }).catch(() => {});
      return json({ error: '크레딧이 부족합니다', code: debit.code, wallet: debit.wallet }, 402);
    }
    debited = clean.creditSpent > 0;
    await env.POSTS.put(`post:${clean.id}`, JSON.stringify(clean));
    const idx = await getPostsIndex(env);
    idx.push(clean);
    await savePostsIndex(env, idx);
    if (ctx?.waitUntil) {
      ctx.waitUntil(notifyPremiumSubscribers(env, clean));
      if (clean.urgent) ctx.waitUntil(notifyUrgentPost(env, clean));
    }
    return json({ id: clean.id, creditSpent: clean.creditSpent, wallet: debit.wallet });
  } catch (e) {
    if (debited) await runWalletCommand(env, authEmail, {
      type: 'reverse', operationId: `post:create-reverse:${clean.id}`, amount: clean.creditSpent,
    }).catch(() => {});
    return json({ error: e.message }, 500);
  }
}

/* ── posts-update (희망 조건 수정 + 일반 글의 급구 전환, 오퍼/크레딧 변경 없음) ──── */

async function handlePostsUpdate(request, env, authEmail, ctx) {
  let id, deleteToken, wanted, urgent;
  try { ({ id, deleteToken, wanted, urgent } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  if (!id || !deleteToken || !wanted) return json({ error: '필수 필드 누락' }, 400);

  try {
    const raw = await env.POSTS.get(`post:${id}`);
    const post = raw ? JSON.parse(raw) : null;
    if (!post) return json({ error: '글을 찾을 수 없음' }, 404);
    if (post.ownerEmail !== authEmail || post.deleteToken !== deleteToken) return json({ error: '권한 없음' }, 403);
    post.wanted = wanted;
    // 급구 전환: 등록 때와 같은 operationId 라 쿠폰은 글 하나당 한 번만 걷힌다.
    // 저장 충돌(409) 후 다시 눌러도 이중 차감되지 않고, 환급 경로도 그대로 쓴다.
    const toUrgent = !!urgent && !post.urgent;
    let wallet;
    if (toUrgent) {
      if (post.status !== 'active' || postDeadlinePassed(post)) return json({ error: '마감된 글은 급구로 바꿀 수 없습니다' }, 409);
      const coupon = await runWalletCommand(env, authEmail, {
        type: 'spend-coupon', operationId: `post:urgent:${id}`, amount: 1,
      });
      if (!coupon.ok) return json({ error: '급구 쿠폰이 없습니다', code: coupon.code, wallet: coupon.wallet }, 402);
      wallet = coupon.wallet;
      post.urgent = true;
    }
    if (!await compareAndSwap(env.POSTS, `post:${id}`, raw, JSON.stringify(post)))
      return json({ error: '글 상태가 변경되었습니다. 새로고침 후 다시 시도해주세요.' }, 409);
    const idx = await getPostsIndex(env);
    const i = idx.findIndex(p => p.id === id);
    if (i >= 0) idx[i] = post; else idx.push(post);
    await savePostsIndex(env, idx);
    if (toUrgent && ctx?.waitUntil) ctx.waitUntil(notifyUrgentPost(env, post));
    return json({ ok: true, urgent: !!post.urgent, wallet });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-create (요청하기 / 양도 의향 묻기 — 서버 경유 전달) ── */

function randId() {
  return Math.random().toString(36).slice(2, 10);
}

// 메시지에 연락처/신상정보 포함 시 차단 (크레딧 우회 직거래 방지) — 실제 보안 경계는 서버
const PERSONAL_INFO_RE = /(01[0-9][-.\s]?\d{3,4}[-.\s]?\d{4})|(\d{6}[-.\s]?[1-4]\d{6})|(카카오\s?(아이디|id|톡)?\s?[:：]?\s?[a-zA-Z0-9_.]{2,})|(010|011|016|017|018|019)\s*[-.\s]?\s*\d/;

function normalizedLockedDays(value) {
  return new Set((Array.isArray(value) ? value : [])
    .map(Number)
    .filter(day => Number.isInteger(day) && day >= 1 && day <= 31));
}

function publicOpenRoster(openRoster, lockedDays) {
  const hidden = normalizedLockedDays(lockedDays);
  return (Array.isArray(openRoster) ? openRoster : [])
    .filter(entry => !hidden.has(Number(entry?.day)));
}

// 편조구성원에서 내가 대체할 자리(같은 직책)를 빼고 남는 동료만 보여준다.
// 클라이언트 buildCrewPublic과 같은 규칙이다.
function crewPublicFor(crewComposition, ownerRole) {
  if (!crewComposition) return null;
  const isCapt = !!ownerRole && String(ownerRole).startsWith('CAPTAIN');
  if (crewComposition.includes('(Capt)') || crewComposition.includes('(FO)')) {
    const parts = crewComposition.split(',').map(p => p.trim());
    const foIdx = parts.findIndex(x => x.includes('(FO)'));
    const filtered = isCapt
      ? parts.filter(p => !p.includes('(Capt)'))
      : parts.filter((p, i) => !(p.includes('(FO)') && i === foIdx));
    return filtered.join(', ') || null;
  }
  const parts = crewComposition.split('·').map(p => p.trim());
  const filtered = isCapt ? parts.filter(p => !p.startsWith('PIC')) : parts.filter(p => !/^FO\b/.test(p));
  return filtered.join(' · ') || null;
}

// 공개 로스터에는 편조구성원 원문이 그대로 실려 있었다. 그대로 내려주면 상호 수락
// 전에도 동료 실명이 노출되고, PRO 혜택으로 만든 편조 공개와도 어긋난다.
// 원문은 항상 지우고, 볼 자격이 있는 사람에게만 걸러낸 값을 붙인다.
function openRosterForViewer(openRoster, { ownerRole, includeCrew }) {
  return (Array.isArray(openRoster) ? openRoster : []).map(entry => {
    const { crewComposition, ...rest } = entry || {};
    const crewPublic = includeCrew ? crewPublicFor(crewComposition, ownerRole) : null;
    return crewPublic ? { ...rest, crewPublic } : rest;
  });
}

// 요청에서 상대가 내주는 근무의 편조. 원문은 openRoster에만 있으므로 조회 시 만든다.
function offeredCrewPublicOf(record, includeCrew) {
  if (!includeCrew) return null;
  if (record?.offered?.crewPublic) return record.offered.crewPublic;
  const days = new Set((record?.offered?.days || []).map(Number));
  const source = (record?.openRoster || [])
    .filter(e => !days.size || days.has(Number(e?.day)))
    .find(e => e?.crewComposition && e.crewComposition !== '편조 없음');
  return crewPublicFor(source?.crewComposition, record?.fromRole);
}

function requestWithPrivateDaysRemoved(record, viewerIsPro = false) {
  if (!record) return record;
  // PRO 구독 혜택: 편조구성원을 상호 수락 전에도 미리 볼 수 있다.
  // 상호 수락이 끝난 뒤에는(postCrewPublic이 채워짐) 무료 사용자에게도 공개된다.
  const includeCrew = viewerIsPro || !!record.postCrewPublic;
  const out = { ...record, offeredCrewPublic: offeredCrewPublicOf(record, includeCrew) };
  // PRO may disclose crew names; it never authorizes personal contact details.
  if (!(record.stage >= 3)) {
    for (const field of ['fromRealName', 'fromEmployeeId', 'fromPhone', 'toRealName', 'toEmployeeId', 'toPhone', 'fromEmail', 'toEmail']) delete out[field];
  }
  if (Array.isArray(record.openRoster)) {
    out.openRoster = openRosterForViewer(
      publicOpenRoster(record.openRoster, record.lockedDays),
      { ownerRole: record.fromRole, includeCrew },
    );
  }
  return out;
}

// 요청 화면에서 글 작성자의 근무를 식별하는 데 필요한 정보만 전달한다.
// 원본 offered의 편조/연락처 등 공개 전 개인정보는 요청 응답에 포함하지 않는다.
function requestPostOfferSnapshot(offered) {
  if (!offered) return null;
  const daySchedules = (Array.isArray(offered.daySchedules) ? offered.daySchedules : []).map(schedule => ({
    day: schedule?.day,
    date: schedule?.date,
    title: schedule?.title || '',
    type: schedule?.type || '',
    routeSummary: schedule?.routeSummary || '',
    dep: schedule?.dep || '',
    arr: schedule?.arr || '',
    reportTime: schedule?.reportTime || '',
    releaseTime: schedule?.releaseTime || '',
    // 편조 등급 — 받는 쪽이 자기 등급과 맞춰 봐야 규정 판정이 된다. 이름은 싣지 않는다.
    captainGrade: schedule?.captainGrade || null,
    foGrade: schedule?.foGrade || null,
  }));
  return {
    patternName: offered.patternName || '',
    summary: offered.summary || '',
    type: offered.type || '',
    days: Array.isArray(offered.days) ? offered.days : [],
    dateKeys: Array.isArray(offered.dateKeys) ? offered.dateKeys : [],
    captainGrade: offered.captainGrade || null,
    foGrade: offered.foGrade || null,
    oppositeGrades: Array.isArray(offered.oppositeGrades) ? offered.oppositeGrades : null,
    daySchedules,
  };
}

async function handleRequestsCreate(request, env, authEmail, allowSandbox = false, ctx) {
  let body;
  try { body = await request.json(); } catch { return json({ error: '잘못된 요청' }, 400); }
  const {
    requestId, postId, fromNick, fromBase, fromRole,
    fromRealName, fromEmployeeId, fromPhone,
    type, message, offered, openRoster, lockedDays, validationRoster,
  } = body || {};
  if (!postId || !fromNick || !type)
    return json({ error: '필수 필드 누락' }, 400);
  const safeLockedDays = [...normalizedLockedDays(lockedDays)];
  const safeOpenRoster = publicOpenRoster(openRoster, safeLockedDays);
  // 새 모델: offered 대신 openRoster(공개 로스터)를 첨부. 둘 중 하나는 있어야 함.
  if (!offered && !safeOpenRoster.length)
    return json({ error: '공개할 근무가 없습니다' }, 400);
  if (PERSONAL_INFO_RE.test(message || ''))
    return json({ error: '연락처/신상정보는 보낼 수 없습니다 (상호 수락 후 공개)' }, 400);

  let debitSpent = 0;
  let requestKey = '';
  try {
    const post = await env.POSTS.get(`post:${postId}`, { type: 'json' });
    if (!post) return json({ error: '글을 찾을 수 없음' }, 404);
    if (post.status !== 'active') return json({ error: '종료되었거나 이미 성사된 글입니다' }, 409);
    if (!post.ownerEmail) return json({ error: '상대방 연락 정보가 없는 글입니다 (구버전 글)' }, 400);
    if (hiddenDemoPost(post, authEmail)) return json({ error: '글을 찾을 수 없음' }, 404);
    if (post.friendDirect && !(post.visibleTo || []).includes(authEmail)) return json({ error: '글을 찾을 수 없음' }, 404);
    // OFF 맞교환 — 보낼 때 이미 내 근무를 정했으면 여기서 먼저 막는다(수락 단계에서도 다시 본다).
    if (offered && type !== 'ask') {
      const offIssue = await offBalanceViolation(env, { fromEmail: authEmail, toEmail: post.ownerEmail, openRoster: safeOpenRoster }, post, offered);
      if (offIssue) return offBalanceResponse(offIssue);
    }

    const requestedId = String(requestId || '').trim();
    const id = /^REQ-[A-Za-z0-9-]{8,100}$/.test(requestedId)
      ? requestedId
      : 'REQ-' + Date.now() + '-' + randId();
    requestKey = `req:${id}`;
    const existing = await env.POSTS.get(requestKey, { type: 'json' });
    if (existing) {
      if (existing.fromEmail !== authEmail) return json({ error: '이미 사용된 요청 ID입니다' }, 409);
      const current = await walletStatus(env, authEmail);
      return json({ id, creditSpent: existing.creditSpent || 0, wallet: current.wallet, duplicate: true });
    }
    const unlimited = await isPremiumAccount(env, authEmail, allowSandbox);
    const chargeable = type === 'request';
    const debit = await runWalletCommand(env, authEmail, {
      type: 'spend', operationId: `request:create:${id}`, amount: chargeable ? 1 : 0, unlimited,
    });
    if (!debit.ok) return json({ error: '크레딧이 부족합니다', code: debit.code, wallet: debit.wallet }, 402);
    debitSpent = chargeable && !unlimited ? 1 : 0;
    const rec = {
      id, postId, type,
      postTitle: post.offered?.patternName || '',
      postOffered: requestPostOfferSnapshot(post.offered),
      postOwnerRole: post.ownerRole || null,
      aircraft: post.offered?.aircraft || '-',
      quals: [post.offered?.edto ? 'EDTO' : null, post.offered?.cat3 ? 'CAT III' : null].filter(Boolean).join(' / ') || '일반',
      base: post.ownerBase || null,
      message: message || '',
      fromEmail: authEmail, fromNick: (post.friendDirect && (await friendRealNames(env, post.ownerEmail)).get(authEmail)) || fromNick, fromBase: fromBase || null, fromRole: fromRole || null,
      fromRealName: fromRealName || '', fromEmployeeId: fromEmployeeId || '', fromPhone: fromPhone || '',
      offered: offered || null,             // 상대가 날짜를 고르면 확정됨 (구버전은 즉시 값 있음)
      openRoster: Array.isArray(openRoster) ? safeOpenRoster : null, // 비공개 날짜를 서버에서도 강제 제거
      lockedDays: safeLockedDays,
      toEmail: post.ownerEmail, toNick: post.ownerNick || null,
      // 친구 근무에 바로 요청한 건 — 요청한 사람이 먼저 바꾸자고 했으니 회사 상신도 요청한 사람이 한다.
      friendDirect: !!post.friendDirect,
      status: offered ? (type === 'ask' ? '의향 문의' : '요청 대기') : '상대가 바꿀 날 고르는 중',
      stage: 1,
      creditSpent: debitSpent,
      createdAt: new Date().toISOString(),
    };
    await env.POSTS.put(requestKey, JSON.stringify(rec));
    if (Array.isArray(validationRoster) && validationRoster.length) {
      await env.POSTS.put(`reqval:${id}`, JSON.stringify(validationRoster));
    }
    const idx = await getRequestsIndex(env);
    idx.push(rec);
    await saveRequestsIndex(env, idx);
    if (ctx?.waitUntil) ctx.waitUntil(notifyUser(env, rec.toEmail, requestArrivalMessage(rec)).catch(() => {}));
    return json({ id, creditSpent: debitSpent, wallet: debit.wallet });
  } catch (e) {
    if (debitSpent && requestKey) await runWalletCommand(env, authEmail, {
      type: 'reverse', operationId: `request:create-reverse:${requestKey.slice(4)}`, amount: debitSpent,
    }).catch(() => {});
    return json({ error: e.message }, 500);
  }
}

/* ── requests-accept (받은 요청 상호 수락) ───────────────────── */

// 받게 될 근무 편조에 내 등록한 분이 있는지. 막지는 않는다 — 본인에게 한 번 묻고, 진행은 본인이 고른다(Kay).
async function avoidViolation(env, actorEmail, dutyOwnerEmail, keys) {
  const names = await avoidNamesOf(env, actorEmail);
  if (!names.length) return false;
  const roster = (await env.POSTS.get(`schedule:${String(dutyOwnerEmail || '').toLowerCase()}`, { type: 'json' }))?.schedules || [];
  return dutyHasPerson(roster, keys, names);
}
const AVOID_RESPONSE = () => json({ error: '등록하신 분과 같은 편조 비행입니다', code: 'AVOID_PERSON' }, 409);

async function handleRequestsAccept(request, env, authEmail) {
  let id, email, realName, employeeId, phone, avoidAck;
  try { ({ id, email, realName, employeeId, phone, avoidAck } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (rec.toEmail !== email) return json({ error: '수락 권한이 없습니다' }, 403);
    if ((rec.stage || 1) !== 1 || rec.declined || rec.posterSelected || !rec.offered || rec.type === 'ask')
      return json({ error: '현재 상태에서는 수락할 수 없습니다' }, 409);
    const post = rec.postId ? await env.POSTS.get(`post:${rec.postId}`, { type: 'json' }) : null;
    const requesterValidationRoster = await env.POSTS.get(`reqval:${id}`, { type: 'json' });
    const cabinViolation = validateCabinExchange(rec, post, rec.offered, requesterValidationRoster);
    if (cabinViolation) return cabinRestViolationResponse(cabinViolation);
    const mogijiViolation = validateMogijiExchange(rec, post, rec.offered, requesterValidationRoster);
    if (mogijiViolation) return mogijiViolationResponse(mogijiViolation);
    const offIssue = await offBalanceViolation(env, rec, post, rec.offered);
    if (offIssue) return offBalanceResponse(offIssue);
    // 나만의 편조 알림 — 막지 않고 한 번 묻는다. 본인이 확인(avoidAck)하면 그대로 진행한다.
    if (!avoidAck && await avoidViolation(env, rec.toEmail, rec.fromEmail, dateKeysOf(rec.offered, rec.openRoster?.[0]?.month))) return AVOID_RESPONSE();
    if (!await claimPostForRequest(env, rec.postId, rec.id))
      return json({ error: '이미 다른 요청과 성사되었거나 종료된 글입니다' }, 409);
    rec.stage = 3;
    rec.status = '상호 수락 — 회사 상신 필요';
    rec.acceptedAt = new Date().toISOString();
    // 수락자(받은 사람) 연락처 저장
    rec.toRealName = realName || '';
    rec.toEmployeeId = employeeId || '';
    rec.toPhone = phone || '';
    // 편조구성원(동료 이름)은 PRO는 처음부터 보이지만, 무료 사용자는 상호
    // 수락이 끝난 지금 시점에만 공개한다 — 요청 레코드에 함께 저장해 둔다.
    rec.postCrewPublic = post?.offered?.crewPublic || null;
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    await env.POSTS.delete(`reqval:${id}`);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-poster-select (글작성자가 상대 공개 로스터에서 바꿀 날을 골라 승인 요청) ── */

function scheduleEntriesFromPost(post) {
  const offered = post?.offered;
  if (!offered) return [];
  if (Array.isArray(offered.daySchedules) && offered.daySchedules.length) return offered.daySchedules;
  const month = String(offered.startDate || post.deadlineMonth || '').slice(0, 7);
  const firstDay = Math.min(...(offered.days || []));
  return (offered.days || []).map(day => ({
    month,
    day,
    type: day === firstDay && offered.reportTime ? (offered.type || '근무') : 'OFF',
    title: day === firstDay ? offered.patternName : 'OFF',
  }));
}

function markerEntries(markers) {
  return (Array.isArray(markers) ? markers : []).map(marker => {
    const [year, month, day] = String(marker.dayKey || '').split('-');
    return {
      month: year && month ? `${year}-${month}` : null,
      day: Number(day),
      type: 'OFF',
      mogijiRest: marker,
    };
  }).filter(entry => entry.month && entry.day);
}

/* OFF 맞교환 — 스왑 뒤 어느 한쪽 OFF 가 줄면 막는다. 두 사람의 지금 근무표로 본다(2026-11-21 Kay). */
async function offBalanceViolation(env, rec, post, requesterOffered) {
  const posterKeys = dateKeysOf(post?.offered || rec.postOffered, post?.deadlineMonth);
  const requesterKeys = dateKeysOf(requesterOffered, rec.openRoster?.[0]?.month || post?.deadlineMonth);
  if (!posterKeys.length || !requesterKeys.length) return null;
  const roster = async email => (await env.POSTS.get(`schedule:${String(email || '').toLowerCase()}`, { type: 'json' }))?.schedules || [];
  const posterEmail = post?.ownerEmail || rec.toEmail;
  const { aDelta: posterDelta, bDelta: requesterDelta } = offBalance(await roster(posterEmail), await roster(rec.fromEmail), posterKeys, requesterKeys);
  if (requesterDelta < 0) return `이 스왑으로 요청한 사람의 OFF가 ${-requesterDelta}일 줄어요. OFF는 주고받는 수가 같아야 합니다.`;
  if (posterDelta < 0) return `이 스왑으로 글 작성자의 OFF가 ${-posterDelta}일 줄어요. OFF는 주고받는 수가 같아야 합니다.`;
  return null;
}
const offBalanceResponse = msg => json({ error: msg, code: 'OFF_BALANCE' }, 409);

function validateMogijiExchange(rec, post, selectedOffered, requesterValidationRoster) {
  if (!mogijiPolicy || post?.crewType === 'CABIN') return null;
  const selectedDays = new Set(selectedOffered?.days || []);
  const requesterRoster = requesterValidationRoster || rec.openRoster || [];
  const requesterGives = requesterRoster.filter(entry => selectedDays.has(entry.day));
  const requesterViolation = mogijiPolicy.findProtectedRestViolation(
    requesterRoster,
    scheduleEntriesFromPost(post),
  );
  if (requesterViolation) return { side: '상대 일정', issue: requesterViolation };

  const posterProtectedRoster = markerEntries(post?.offered?.mogijiProtectedDays);
  const posterViolation = mogijiPolicy.findProtectedRestViolation(
    posterProtectedRoster,
    requesterGives,
  );
  return posterViolation ? { side: '내 일정', issue: posterViolation } : null;
}

function validateCabinExchange(rec, post, selectedOffered, requesterValidationRoster) {
  if (!cabinPolicy || post?.crewType !== 'CABIN') return null;
  const selectedDays = new Set(selectedOffered?.days || []);
  const requesterGives = (requesterValidationRoster || rec.openRoster || []).filter(entry => selectedDays.has(entry.day));
  const posterGives = scheduleEntriesFromPost(post);
  const requesterViolation = cabinPolicy.findRestViolation(
    requesterValidationRoster || rec.openRoster || [],
    requesterGives,
    posterGives,
  );
  if (requesterViolation) return { side: '상대 일정', issue: requesterViolation };

  const posterViolation = cabinPolicy.findRestViolation(
    post.ownerValidationRoster || [],
    posterGives,
    requesterGives,
  );
  return posterViolation ? { side: '내 일정', issue: posterViolation } : null;
}

function mogijiViolationResponse(violation) {
  const [, restMonth, restDay] = violation.issue.dayKey.split('-').map(Number);
  const [, arrivalMonth, arrivalDay] = violation.issue.arrivalDate.split('-').map(Number);
  return json({
    error: `${violation.side}에서 ${restMonth}월 ${restDay}일은 ${arrivalMonth}월 ${arrivalDay}일 모기지 도착 후 필요한 휴식일입니다.`,
    code: 'MOGIJI_REST_VIOLATION',
  }, 409);
}

function cabinRestViolationResponse(violation) {
  const issue = violation.issue;
  return json({
    error: `${violation.side}의 객실 휴식시간이 ${Math.max(0, issue.gapMinutes)}분으로, ${issue.routeKey} 기준 최소 ${issue.requiredMinutes}분보다 부족합니다.`,
    code: 'CABIN_REST_VIOLATION',
  }, 409);
}

async function handleRequestsPosterSelect(request, env, authEmail) {
  let id, email, offered, realName, employeeId, phone, avoidAck;
  try { ({ id, email, offered, realName, employeeId, phone, avoidAck } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  if (!offered || !Array.isArray(offered.days) || !offered.days.length) return json({ error: '바꿀 날을 선택해주세요' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (rec.toEmail !== email) return json({ error: '선택 권한이 없습니다 (글 작성자만)' }, 403);
    if ((rec.stage || 1) >= 3) return json({ error: '이미 상호 수락된 요청입니다' }, 409);
    // 공개 로스터에 없는 날을 고르는 부정 방지
    const visibleRoster = publicOpenRoster(rec.openRoster, rec.lockedDays);
    const openDays = new Set(visibleRoster.map(r => r.day));
    if (rec.openRoster && !offered.days.every(d => openDays.has(d)))
      return json({ error: '공개된 근무가 아닙니다' }, 400);
    if (visibleRoster.some(r => r.swapLocked && offered.days.includes(r.day)))
      return json({ error: '상대가 교환할 수 없는 근무예요. 다른 날을 골라주세요' }, 400);
    const post = rec.postId ? await env.POSTS.get(`post:${rec.postId}`, { type: 'json' }) : null;
    const requesterValidationRoster = await env.POSTS.get(`reqval:${id}`, { type: 'json' });
    const cabinViolation = validateCabinExchange(rec, post, offered, requesterValidationRoster);
    if (cabinViolation) return cabinRestViolationResponse(cabinViolation);
    const mogijiViolation = validateMogijiExchange(rec, post, offered, requesterValidationRoster);
    if (mogijiViolation) return mogijiViolationResponse(mogijiViolation);
    const offIssue = await offBalanceViolation(env, rec, post, offered);
    if (offIssue) return offBalanceResponse(offIssue);
    if (!avoidAck && await avoidViolation(env, rec.toEmail, rec.fromEmail, dateKeysOf(offered, rec.openRoster?.[0]?.month))) return AVOID_RESPONSE();
    rec.offered = offered;                  // 글작성자가 제안한 '요청자가 줄 근무'
    rec.stage = 2;
    rec.status = '요청자 최종 승인 대기';
    rec.posterSelectedAt = new Date().toISOString();
    rec.posterSelected = true;
    // 글작성자(받는 사람=상신 주체) 연락처 저장
    rec.toRealName = realName || '';
    rec.toEmployeeId = employeeId || '';
    rec.toPhone = phone || '';
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-requester-accept (요청자가 글작성자의 날짜 선택을 최종 승인) ── */

async function handleRequestsRequesterAccept(request, env, authEmail) {
  let id, email, realName, employeeId, phone, avoidAck;
  try { ({ id, email, realName, employeeId, phone, avoidAck } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (rec.fromEmail !== email) return json({ error: '최종 승인 권한이 없습니다 (요청자만)' }, 403);
    if (!rec.posterSelected || !rec.offered || (rec.stage || 1) !== 2)
      return json({ error: '최종 승인할 일정 선택이 없습니다' }, 409);
    const post = rec.postId ? await env.POSTS.get(`post:${rec.postId}`, { type: 'json' }) : null;
    const requesterValidationRoster = await env.POSTS.get(`reqval:${id}`, { type: 'json' });
    const cabinViolation = validateCabinExchange(rec, post, rec.offered, requesterValidationRoster);
    if (cabinViolation) return cabinRestViolationResponse(cabinViolation);
    const mogijiViolation = validateMogijiExchange(rec, post, rec.offered, requesterValidationRoster);
    if (mogijiViolation) return mogijiViolationResponse(mogijiViolation);
    const offIssue = await offBalanceViolation(env, rec, post, rec.offered);
    if (offIssue) return offBalanceResponse(offIssue);
    // 나만의 편조 알림 — 최종 단계에서 최신 근무표로 본다. 막지 않고 묻기만 한다.
    if (!avoidAck && await avoidViolation(env, rec.fromEmail, rec.toEmail, dateKeysOf(post?.offered || rec.postOffered, post?.deadlineMonth))) return AVOID_RESPONSE();
    if (!await claimPostForRequest(env, rec.postId, rec.id))
      return json({ error: '이미 다른 요청과 성사되었거나 종료된 글입니다' }, 409);
    rec.stage = 3;
    rec.status = '상호 수락 — 회사 상신 필요';
    rec.acceptedAt = new Date().toISOString();
    rec.fromRealName = realName || rec.fromRealName || '';
    rec.fromEmployeeId = employeeId || rec.fromEmployeeId || '';
    rec.fromPhone = phone || rec.fromPhone || '';
    // 편조구성원(동료 이름)은 PRO는 처음부터 보이지만, 무료 사용자는 상호
    // 수락이 끝난 지금 시점에만 공개한다 — 요청 레코드에 함께 저장해 둔다.
    rec.postCrewPublic = post?.offered?.crewPublic || null;
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    await env.POSTS.delete(`reqval:${id}`);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-requester-decline (선택 조합만 거절하고 글작성자가 다시 고르게 함) ── */

async function handleRequestsRequesterDecline(request, env, authEmail) {
  let id, email;
  try { ({ id, email } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (rec.fromEmail !== email) return json({ error: '거절 권한이 없습니다 (요청자만)' }, 403);
    if (!rec.posterSelected || (rec.stage || 1) !== 2)
      return json({ error: '거절할 일정 선택이 없습니다' }, 409);
    rec.offered = null;
    rec.posterSelected = false;
    rec.stage = 1;
    rec.status = '다른 날짜 선택 요청 — 글작성자가 다시 고르는 중';
    rec.posterSelectionDeclinedAt = new Date().toISOString();
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-ask-accept (받은 의향 문의에 "관심 수락" — 자유 텍스트 답장 없음) ── */

async function handleRequestsAskAccept(request, env, authEmail) {
  let id, email;
  try { ({ id, email } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (rec.toEmail !== email) return json({ error: '수락 권한이 없습니다' }, 403);
    if (rec.type !== 'ask') return json({ error: '의향 문의가 아닙니다' }, 400);
    rec.askAccepted = true;
    rec.status = '💬 의향 수락 — 정식 요청을 기다리는 중';
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-decline (받은 요청 거절 — 양해 메세지 상태로 저장) ─────── */

async function handleRequestsDecline(request, env, authEmail) {
  let id, email, reason, conflict;
  try { ({ id, email, reason, conflict } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ ok: true, alreadyGone: true });
    if (rec.toEmail !== email) return json({ error: '거절 권한이 없습니다' }, 403);
    if (reason === 'MOGIJI_REST_CONFLICT') {
      const post = rec.postId ? await env.POSTS.get(`post:${rec.postId}`, { type: 'json' }) : null;
      const violation = validateMogijiExchange(rec, post, { days: [] });
      if (!violation || violation.side !== '상대 일정')
        return json({ error: '모기지 휴무 규정 충돌을 확인할 수 없습니다' }, 409);
      rec.status = '⚠️ 모기지 휴무 규정 불일치';
      rec.declineReason = 'MOGIJI_REST_CONFLICT';
      // 서버가 검증한 충돌은 요청자(상대) 일정 쪽이다 — 어느 쪽 일정인지 밝힌다.
      const [, restMonth, restDay] = violation.issue.dayKey.split('-').map(Number);
      rec.declineMsg = `요청하신 스왑은 보내주신 일정의 ${restMonth}/${restDay} 모기지 필수 휴무와 겹쳐 진행할 수 없습니다.`;
    } else if (reason === 'REST_CONFLICT') {
      // 휴식시간은 받는 사람 로스터 전체로 앱이 계산한다. 상대에게는 짧게 사유만 알린다(Kay 지시).
      // 문제는 받는 사람(글쓴이) 일정 쪽이다 — 상대는 보낼 때 자기 일정만 검사받았으니
      // 「제 일정」과 날짜를 밝힌다(2026-10-23 Kay 확정 문구).
      // 날짜는 숫자만 받고 문구는 서버가 만든다(자유 문구를 상대에게 그대로 보내지 않는다).
      const m = Number(conflict?.month), d = Number(conflict?.day);
      const date = Number.isInteger(m) && m >= 1 && m <= 12 && Number.isInteger(d) && d >= 1 && d <= 31 ? `${m}/${d} ` : '';
      rec.status = '⚠️ 휴식 규정 불일치';
      rec.declineReason = 'REST_CONFLICT';
      rec.declineMsg = conflict?.kind === 'mogiji'
        ? `요청하신 근무를 제가 받으면 제 ${date}근무가 모기지 필수 휴무와 겹쳐 진행할 수 없습니다.`
        : `요청하신 근무를 제가 받으면 제 ${date}근무와의 휴식시간이 규정보다 짧아져 진행할 수 없습니다.`;
    } else {
      rec.status = '💔 거절됨';
      rec.declineReason = 'PERSONAL';
      rec.declineMsg = '관심(요청) 감사합니다. 하지만 개인적 사정으로 거절함을 양해 부탁드립니다.';
    }
    rec.declined = true;
    rec.declinedAt = new Date().toISOString();
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    if (isFriendDirectRequest(rec)) await closeFriendPostsWithoutRequest(env, p => p.id === rec.postId);
    await env.POSTS.delete(`reqval:${id}`);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-submit-nudge (요청자 → 글작성자에게 "회사 상신 독촉") ── */

async function handleRequestsSubmitNudge(request, env, authEmail) {
  let id, email;
  try { ({ id, email } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (nudgerEmail(rec) !== email) return json({ error: '확인 메세지 권한이 없습니다' }, 403); // 상신하지 않는 쪽만
    if ((rec.stage || 1) < 3) return json({ error: '상호 수락 후에만 확인 메세지를 보낼 수 있습니다' }, 400);
    if (rec.submitted) return json({ error: '이미 상신 완료된 건입니다' }, 400);
    rec.submitNudgedAt = new Date().toISOString();
    rec.submitNudgeCount = (rec.submitNudgeCount || 0) + 1;
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

// 회사 상신을 하는 사람. 보통은 글 작성자(받은 쪽), 친구 직접 요청은 요청한 사람.
function isFriendDirectRequest(rec) { return !!rec?.friendDirect || String(rec?.postId || '').startsWith('FP-'); }
function submitterEmail(rec) { return isFriendDirectRequest(rec) ? rec.fromEmail : rec.toEmail; }
function nudgerEmail(rec) { return isFriendDirectRequest(rec) ? rec.toEmail : rec.fromEmail; }

/* 상호 수락된 글은 더 이상 다른 사람이 요청할 수 없어야 한다.
   글을 목록에서 지우는 대신 'submitting'(회사 상신중)으로 바꿔, 남들에게는
   진행 중이라는 사실이 보이되 선택은 막는다. 실제 삭제는 글 작성자가
   회사 상신을 완료했다고 표시할 때 이뤄진다. */
async function claimPostForRequest(env, postId, requestId) {
  if (!postId || !requestId) return false;
  const key = `post:${postId}`;
  for (let retry = 0; retry < 12; retry++) {
    const raw = await env.POSTS.get(key);
    const post = raw ? JSON.parse(raw) : null;
    if (!post) return false;
    if (post.status === 'submitting' && post.matchedRequestId === requestId) return true;
    if (post.status !== 'active') return false;
    const next = { ...post, status: 'submitting', matched: true,
      matchedRequestId: requestId, matchedAt: new Date().toISOString() };
    if (await compareAndSwap(env.POSTS, key, raw, JSON.stringify(next))) {
      const idx = await getPostsIndex(env);
      const i = idx.findIndex(p => p?.id === postId);
      if (i >= 0) { idx[i] = next; await savePostsIndex(env, idx); }
      return true;
    }
  }
  return false;
}

/* 급구 보상 — 급구 쿠폰 0.5장. 크레딧은 주지 않는다.
   급구로 생긴 값은 급구 안에서만 돌게 둔다. 내가 급할 때 쓸 수단이 돌아오는
   구조라야 응할 이유가 생기고, 회사 밖으로 현금이 나가지 않는다.
   반 장씩 주는 이유는 급구를 올리는 데 1장이 들기 때문이다. 두 번 도와야 한 번
   올릴 수 있어야 쿠폰이 무한히 순환하지 않는다.
   operationId로 묶어 같은 요청에 두 번 지급되지 않게 한다. */
const URGENT_REWARD = { coupons: 0.5 };

async function grantUrgentReward(env, email, requestId) {
  try {
    await runWalletCommand(env, email, {
      type: 'grant-coupon', operationId: `urgent:reward-coupon:${requestId}`, amount: URGENT_REWARD.coupons,
    });
    return { ok: true };
  } catch { return { ok: false }; }
}

/* ── requests-submit-done (글작성자가 "회사 상신 완료" 표시) ───────── */

async function handleRequestsSubmitDone(request, env, authEmail) {
  let id, email;
  try { ({ id, email } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (submitterEmail(rec) !== email) return json({ error: '상신 완료 권한이 없습니다 (상신하는 사람만)' }, 403);
    if ((rec.stage || 1) < 3) return json({ error: '상호 수락 후에만 상신할 수 있습니다' }, 400);
    rec.submitted = true;
    rec.submittedAt = new Date().toISOString();
    rec.status = '✅ 회사 상신 완료';
    // 급구에 응해 근무를 내준 사람에게 보상. 상호 수락이 아니라 상신 완료를 기준으로
    // 삼는다 — 아는 사이끼리 급구를 올렸다 취소하며 보상만 빼가는 것을 막기 위해서다.
    const rewardedPost = await env.POSTS.get(`post:${rec.postId}`, { type: 'json' });
    if (rewardedPost?.urgent && rec.fromEmail) {
      const reward = await grantUrgentReward(env, rec.fromEmail, rec.id);
      rec.urgentRewarded = reward.ok;
    }
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);
    // 상신까지 끝난 글은 역할을 다했으므로 목록에서 지운다.
    // (요청 레코드는 남아 양쪽이 진행 이력을 계속 볼 수 있다.)
    if (rec.postId) {
      await env.POSTS.delete(`post:${rec.postId}`);
      const idx = await getPostsIndex(env);
      const next = idx.filter(p => p && p.id !== rec.postId);
      if (next.length !== idx.length) await savePostsIndex(env, next);
    }
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-submit-rejected (상신했으나 회사가 반려함 — 사유 직접입력) ──
   상호 수락까지 갔는데도 회사에서 반려되는 경우가 있다. 그 사유를 모아
   두면 어떤 조건을 앱이 미리 못 걸러내는지 알 수 있어, 룰 체크를 넓히는
   근거가 된다. 그래서 요청 레코드에 남기고 분석용 로그에도 함께 쌓는다. ── */

const SUBMIT_REJECT_REASON_MAX = 300;

// 저장은 반드시 store 헬퍼를 거친다. D1 경로에서 idx:* 키는 route()에 걸리지 않아
// put()이 조용히 아무것도 하지 않으므로, 직접 env.POSTS에 쓰면 운영에서만 유실된다.
async function appendSubmitRejectionLog(env, entry) {
  try {
    await appendSubmitRejection(env.DB, env.rawKv || env.POSTS, entry);
  } catch (e) {
    // 로그 적재 실패가 반려 기록 자체를 막지는 않는다
    console.warn('submit rejection log failed:', e && e.message);
  }
}

/* 반려됐으면 스왑은 없던 일이 된다. 'submitting'으로 잠가둔 글을 그대로 두면
   아무도 요청할 수 없는 죽은 글로 남으므로 다시 'active'로 되돌린다.
   이미 상신 완료 표시로 글이 지워진 뒤라면 되돌릴 대상이 없다. */
async function reopenSubmittingPost(env, postId) {
  if (!postId) return false;
  const post = await env.POSTS.get(`post:${postId}`, { type: 'json' });
  if (!post || post.status !== 'submitting') return false;
  post.status = 'active';
  post.matched = false;
  delete post.matchedAt;
  delete post.matchedRequestId;
  await env.POSTS.put(`post:${postId}`, JSON.stringify(post));
  const idx = await getPostsIndex(env);
  const i = idx.findIndex(p => p && p.id === postId);
  if (i >= 0) { idx[i] = post; await savePostsIndex(env, idx); }
  return true;
}

/* 쌓인 반려 사유를 읽는다. 읽기 전용이고 개인정보가 없지만, 운영자만
   보도록 SUBMIT_REJECTION_VIEWERS(쉼표로 구분된 이메일)에 있는 계정에만
   허용한다. 값이 비어 있으면 아무도 볼 수 없다(기본 잠금). */
async function handleSubmitRejectionsGet(env, authEmail) {
  const allowed = String(env.SUBMIT_REJECTION_VIEWERS || '')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(String(authEmail || '').toLowerCase()))
    return json({ error: '조회 권한이 없습니다' }, 403);
  const log = await listSubmitRejections(env.DB, env.rawKv || env.POSTS);
  return json({ ok: true, count: log.length, rejections: log.slice().reverse() });
}

async function handleRequestsSubmitRejected(request, env, authEmail) {
  let id, reason;
  try { ({ id, reason } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  const email = authEmail;
  if (!id) return json({ error: '필수 필드 누락' }, 400);
  reason = String(reason || '').trim();
  if (!reason) return json({ error: '거절 사유를 입력해주세요' }, 400);
  if (reason.length > SUBMIT_REJECT_REASON_MAX)
    reason = reason.slice(0, SUBMIT_REJECT_REASON_MAX);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ error: '요청을 찾을 수 없음' }, 404);
    if (submitterEmail(rec) !== email) return json({ error: '상신 결과를 기록할 권한이 없습니다 (상신하는 사람만)' }, 403);
    if ((rec.stage || 1) < 3) return json({ error: '상호 수락 후에만 기록할 수 있습니다' }, 400);
    if (rec.submitRejected) return json({ ok: true, alreadyRejected: true });

    rec.submitRejected = true;
    rec.submitRejectedAt = new Date().toISOString();
    rec.submitRejectedReason = reason;
    rec.status = '⛔ 회사 상신 반려됨';
    await env.POSTS.put(`req:${id}`, JSON.stringify(rec));
    await updateRequestsIndexEntry(env, rec);

    const postReopened = await reopenSubmittingPost(env, rec.postId);
    await appendSubmitRejectionLog(env, {
      reqId: rec.id,
      at: rec.submitRejectedAt,
      reason,
      // 이메일·실명·사번은 담지 않는다 — 사유 분석에 필요 없다.
      // 어떤 조건에서 반려되는지 보려면 아래 정도면 충분하다.
      postTitle: rec.postTitle || null,
      offeredType: rec.postOffered?.type || null,
      ownerRole: rec.postOwnerRole || null,
      aircraft: rec.aircraft || null,
      base: rec.base || null,
      requestType: rec.type || null,
      wasSubmitted: !!rec.submitted,
    });
    return json({ ok: true, postReopened });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-delete (보낸/받은 요청·의향 삭제) ──────────────────── */

async function handleRequestsDelete(request, env, authEmail) {
  let id, email;
  try { ({ id, email } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  email = authEmail;
  if (!id || !email) return json({ error: '필수 필드 누락' }, 400);
  try {
    const rec = await env.POSTS.get(`req:${id}`, { type: 'json' });
    if (!rec) return json({ ok: true, alreadyGone: true });
    if (rec.fromEmail !== email && rec.toEmail !== email)
      return json({ error: '삭제 권한이 없습니다' }, 403);
    await Promise.all([
      env.POSTS.delete(`req:${id}`),
      env.POSTS.delete(`reqval:${id}`),
    ]);
    const idx = await getRequestsIndex(env);
    await saveRequestsIndex(env, idx.filter(r => r.id !== id));
    if (isFriendDirectRequest(rec)) await closeFriendPostsWithoutRequest(env, p => p.id === rec.postId);
    return json({ ok: true });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── requests-get (보낸/받은 요청 조회) ───────────────────────── */

async function handleRequestsGet(request, env, authEmail) {
  const email = authEmail;
  const viewerIsPro = PRO_CREW_PREVIEW && await isPremiumAccount(env, email);

  try {
    const idx = env.DB ? await listRequestsForEmail(env.DB, email) : await getRequestsIndex(env);
    // 구버전 요청에는 대상 글의 상세 일정이 저장되지 않았다. 현재 글이 남아 있으면
    // 조회 시 보강해 요청 카드에서 양쪽 근무를 모두 확인할 수 있게 한다.
    const relevant = idx.filter(r => r.fromEmail === email || r.toEmail === email);
    // PRO는 글 작성자의 편조도 미리 보므로, 상호 수락 전이라도 원본 글을 읽어와야 한다.
    const missingPostIds = [...new Set(relevant
      .filter(r => r.postId && (!r.postOffered || (viewerIsPro && !r.postCrewPublic)))
      .map(r => r.postId))];
    const loadedPosts = await Promise.all(missingPostIds.map(async postId => [
      postId,
      await env.POSTS.get(`post:${postId}`, { type: 'json' }),
    ]));
    const postById = new Map(loadedPosts);
    const withPostDetails = record => {
      if (record.postOffered) return record;
      const post = postById.get(record.postId);
      return post?.offered ? { ...record, postOffered: requestPostOfferSnapshot(post.offered) } : record;
    };
    // 글 작성자의 편조 — 상호 수락 시 저장되지만, PRO는 그전에도 볼 수 있다.
    const withPostCrew = record => {
      if (record.postCrewPublic || !viewerIsPro) return record;
      const crew = postById.get(record.postId)?.offered?.crewPublic;
      return crew ? { ...record, postCrewPublic: crew } : record;
    };
    // 예전 요청에 공개 목록과 비공개 날짜가 함께 저장됐어도 조회할 때 즉시 가린다.
    const forViewer = record => requestWithPrivateDaysRemoved(withPostCrew(withPostDetails(record)), viewerIsPro);
    // 나만의 편조 알림 — 받게 될 근무의 편조에 그 사람이 있으면 표시만 한다(이름은 안 싣는다).
    const avoidNames = await avoidNamesOf(env, email);
    const loadSchedules = scheduleLoader(env);
    const withAvoid = async record => {
      if (!avoidNames.length || record.declined) return record;
      if (record.fromEmail === email) {
        // 내가 보낸 요청 — 내가 받는 건 글 주인의 근무
        const post = postById.get(record.postId) || await env.POSTS.get(`post:${record.postId}`, { type: 'json' });
        const keys = dateKeysOf(post?.offered || record.postOffered, post?.deadlineMonth);
        return dutyHasPerson(await loadSchedules(record.toEmail), keys, avoidNames) ? { ...record, avoidBlocked: true } : record;
      }
      // 받은 요청 — 내가 받는 건 요청자의 근무
      const roster = await loadSchedules(record.fromEmail);
      if (record.offered) {
        return dutyHasPerson(roster, dateKeysOf(record.offered, record.openRoster?.[0]?.month), avoidNames) ? { ...record, avoidBlocked: true } : record;
      }
      if (Array.isArray(record.openRoster) && record.openRoster.length) {
        const keys = record.openRoster.map(x => `${x.month}-${String(x.day).padStart(2, '0')}`);
        const days = blockedKeys(roster, keys, avoidNames).map(k => Number(k.slice(8)));
        return days.length ? { ...record, avoidDays: days } : record;
      }
      return record;
    };
    // 친구끼리는 실명으로 — 이메일은 forViewer 에서 지워지므로 그 전에 바꾼다.
    const friendNames = await friendRealNames(env, email);
    const withFriendName = r => {
      const fromName = friendNames.get(r.fromEmail), toName = friendNames.get(r.toEmail);
      return fromName || toName ? { ...r, friendPeer: true, ...(fromName && { fromNick: fromName }), ...(toName && { toNick: toName }) } : r;
    };
    const view = r => withAvoid(forViewer(withFriendName(r)));
    const sent = await Promise.all(idx.filter(r => r.fromEmail === email).map(view));
    const received = await Promise.all(idx.filter(r => r.toEmail === email).map(view));
    return json({ sent, received });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── posts-delete ───────────────────────────────────────────── */

function postDeadlinePassed(post, now = Date.now()) {
  const month = /^\d{4}-\d{2}$/.test(String(post?.deadlineMonth || '')) ? post.deadlineMonth : null;
  const day = Number(post?.deadlineDay);
  if (!month || !Number.isInteger(day) || day < 1 || day > 31) return false;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
  return `${month}-${String(day).padStart(2, '0')}` < today;
}

async function handlePostsDelete(request, env, authEmail) {
  let id, deleteToken, reason;
  try { ({ id, deleteToken, reason } = await request.json()); } catch { return json({ error: '잘못된 요청' }, 400); }
  if (!id || !deleteToken) return json({ error: '필수 필드 누락' }, 400);

  try {
    const post = await env.POSTS.get(`post:${id}`, { type: 'json' });
    if (!post) {
      const current = await walletStatus(env, authEmail);
      return json({ ok: true, alreadyGone: true, wallet: current.wallet, refunded: 0 });
    }
    if (post.ownerEmail !== authEmail || post.deleteToken !== deleteToken) return json({ error: '권한 없음' }, 403);
    if (post.status !== 'active') {
      const current = await walletStatus(env, authEmail);
      return json({ ok: true, alreadyClosed: true, status: post.status, refunded: post.refundGranted || 0, wallet: current.wallet });
    }
    /* 회사가 근무표를 바꿔 글의 내용이 더 이상 내 근무가 아니게 된 경우다. 앱이
       근무표를 다시 불러오면서 스스로 내린다. 본인이 마음을 바꾼 게 아니라 회사가
       바꾼 것이므로 쓴 크레딧은 전액 돌려준다 — 월 상한(3)에도 묶지 않는다.
       상한은 매달 나눠주는 무료분에 대한 것이고, 이건 이미 낸 값을 되돌리는 것이다. */
    const rosterChanged = reason === 'roster-changed';
    const expired = !rosterChanged && (reason === 'expired' || (!reason && postDeadlinePassed(post)));
    const spent = Number(post.creditSpent || 0);
    const refundRequested = rosterChanged ? spent : spent * (expired ? 0.5 : 1);
    const refund = await runWalletCommand(env, authEmail, {
      type: rosterChanged ? 'reverse' : 'refund',
      operationId: `post:${rosterChanged ? 'roster-changed' : expired ? 'expire' : 'cancel'}:${id}`,
      amount: refundRequested,
    });
    // 급구 쿠폰은 마감까지 매칭되지 않았거나 회사가 근무표를 바꿨을 때 되돌린다.
    // 직접 취소는 되돌리지 않는다 — 등록하는 순간 등급이 맞는 전원에게 알림이
    // 나가므로 쿠폰의 값어치는 이미 쓰인 것이고, 돌려주면 알림만 뿌리고 취소하는
    // 짓을 반복할 수 있다. 회사가 바꾼 건 본인이 벌인 일이 아니라 되돌려 준다.
    let couponRefunded = 0;
    if (post.urgent && (expired || rosterChanged)) {
      const back = await runWalletCommand(env, authEmail, {
        type: 'grant-coupon', operationId: `post:urgent-refund:${id}`, amount: 1, restoreOf: `post:urgent:${id}`,
      });
      couponRefunded = back.couponsGranted || 0;
      if (back.ok) refund.wallet = back.wallet;
    }
    post.status = rosterChanged ? 'withdrawn' : expired ? 'expired' : 'cancelled';
    if (rosterChanged) post.withdrawReason = 'roster-changed';
    post.refunded = true;
    post.refundGranted = refund.refunded || 0;
    post.urgentCouponRefunded = couponRefunded;
    post.closedAt = new Date().toISOString();
    await env.POSTS.put(`post:${id}`, JSON.stringify(post));
    const idx = await getPostsIndex(env);
    const index = idx.findIndex(item => item.id === id);
    if (index >= 0) idx[index] = post;
    await savePostsIndex(env, idx);
    return json({ ok: true, status: post.status, refunded: refund.refunded || 0, couponRefunded, wallet: refund.wallet });
  } catch (e) { return json({ error: e.message }, 500); }
}

/* ── crewconnex (CrewConnex 자동 로그인·스케줄 파싱) ─────────── */

const BASE = 'https://crewconnex.jejuair.net';

function stripHtml(s) {
  return (s || '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/[ \t]+/g, ' ').replace(/\n+/g, '\n').trim();
}
function fmtTime(s) {
  const t = (s || '').trim();
  if (!t) return null;
  const suffix = /\+1/.test(t) ? '+1' : '';
  const clean = t.replace('+1', '').trim();
  if (/^\d{4}$/.test(clean)) return `${clean.slice(0, 2)}:${clean.slice(2)}${suffix}`;
  if (/^\d{1,2}:\d{2}/.test(clean)) return `${clean.slice(0, 5)}${suffix}`;
  return null;
}
function blhToMin(s) {
  if (!s) return 0;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  return m ? parseInt(m[1]) * 60 + parseInt(m[2]) : 0;
}
function renameF(s) { return s ? s.replace(/^F(\d)/, '7C$1') : s; }
function formatFlight(num) { return /^\d{2,4}$/.test(num) ? `7C${num.padStart(4, '0')}` : num; }
function updateJar(jar, arr) {
  for (const c of arr || []) {
    const [kv] = c.split(';'); const i = kv.indexOf('=');
    if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  }
}
function jarStr(jar) { return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '); }
function getSetCookies(r) {
  if (typeof r.headers.getSetCookie === 'function') return r.headers.getSetCookie();
  const h = r.headers.get('set-cookie'); return h ? [h] : [];
}
function extractTableRows(tableHtml) {
  const rows = []; const rRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi; let rM;
  while ((rM = rRe.exec(tableHtml)) !== null) {
    const cells = []; const cRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi; let cM;
    while ((cM = cRe.exec(rM[1])) !== null) cells.push(stripHtml(cM[1]));
    if (cells.length) rows.push(cells);
  }
  return rows;
}
function findRosterTable(html) {
  const tRe = /<table[^>]*>([\s\S]*?)<\/table>/gi; let tM;
  while ((tM = tRe.exec(html)) !== null) {
    const t = tM[0];
    if (/Date/.test(t) && /Pairing/.test(t) && /Activity/.test(t) && /BLH/.test(t)) return t;
  }
  return null;
}
function mapColumns(headerRow) {
  const norm = (s) => s.toLowerCase().replace(/[\s()\/.#]/g, '');
  const headers = headerRow.map(norm);
  const find = (name) => {
    const t = norm(name);
    const exact = headers.findIndex(h => h === t);
    if (exact >= 0) return exact;
    return headers.findIndex(h => t.length >= 3 && h.includes(t));
  };
  const iSTD = find('STDL');
  return {
    iDate: find('Date'), iPair: find('Pairing'), iAct: find('Activity'),
    iFrom: find('From'), iTo: find('To'), iCI: find('CIL'), iCO: find('COL'),
    iSTD: iSTD >= 0 ? iSTD : find('STD'),
    iSTA: find('STAL'), iAC: find('ACHotel'), iBLH: find('BLH'),
    iCC: find('CC'), iPos: find('Pos'),
  };
}
function detectMonth(html) {
  const monthRe = /(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})\b/i;
  const m = monthRe.exec(html); if (!m) return null;
  const monthMap = { JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12 };
  return { year: 2000 + parseInt(m[2]), month: monthMap[m[1].toUpperCase()] };
}
function detectUserName(html) {
  const m = /([가-힣]{2,4})\s+(?:Mr|Ms)\.?\s+[A-Z]/i.exec(html); return m ? m[1] : null;
}
const DOM_AIRPORTS = new Set(['ICN','GMP','PUS','CJU','TAE','CJJ','RSU','MWX','KPO','USN','WJU','HIN','KUV','KWJ','YEC','KAG']);
const HOME_BASES = new Set(['GMP','ICN','PUS','CJU']);
const STBY_CODES = /^S[AB]\d*$/i;
// 휴가/비근무 코드 (CrewConnex 실제 코드): 모두 근무 아님 → 연속근무 계산 제외
//   OV_FE(경조) OV_MAT(배우자출산) OV_MV(주거이전) OV_FLT(비행휴직) OVSICK(공상)
//   OVAC(공무/장기근속) UV_ML(여성보건) VAC(연차) VASICK(연차소진병가) VO(연차/OFF)
//   + 한글 키워드 fallback
const VAC_CODES = /^(OV|UV|VA|VO)([_A-Z0-9]|$)|연차|휴가|경조|병가|공가|공상|휴직|보건|출산|환갑|고희|주거이전|돌봄|난임|육아|가족/i;

// 임시 근무코드(운항승무원 GUIDE '미확정 스케줄에 대한 임시 근무코드').
// 원문 그대로는 뜻을 알 수 없어 정의된 이름을 붙인다. 확정된 근태가 아니라
// 자리만 잡아둔 상태이므로 최종 스케줄로 바뀐다는 점도 함께 알린다.
const HOLD_CODES = /\b(SCHLD|SICKHD)\b/i;
const HOLD_CODE_LABELS = {
  SCHLD: '미확정 (SCHLD)',
  SICKHD: '비행불가 (SICKHD)',
};

// 근태성 근무코드는 로스터에 '풀근무형(00:01~24:00)'으로 실린다(운항승무원 GUIDE
// '미확정 스케줄에 대한 임시 근무코드'). 출발·도착 공항이 같아 GMP-GMP 한 구간짜리
// 국내선처럼 보이지만, 출두(C/I)도 승무시간(BLH)도 없다. 그 조합이면 비행이 아니다.
// 실제 지상근무(JCRM)는 12:00~18:00처럼 시각이 잡히므로 여기 걸리지 않는다.
function isFullDayDutyCode(rows, cols) {
  const val = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
  const clean = v => (/^\|*$/.test(v) ? '' : v);
  const std = rows.map(r => clean(val(r, cols.iSTD))).find(Boolean) || '';
  const sta = rows.map(r => clean(val(r, cols.iSTA))).reverse().find(Boolean) || '';
  if (!/00:0[01]/.test(std) || !/23:59|24:00/.test(sta)) return false;
  const hasCheckIn = rows.some(r => clean(val(r, cols.iCI)));
  const hasBlh = cols.iBLH >= 0 && rows.some(r => clean(val(r, cols.iBLH)));
  return !hasCheckIn && !hasBlh;
}

// 자격 유지 비행 — 근무표 줄이나 코드표에는 표시가 없고, 표 아래 Crew Notes 에 날짜와 함께 적힌다(2026-12-20 실물).
//   ddMMMyy hhmm   공항코드 자격 유지를 위한 비행 배정
// 본인이 직접 가야 자격이 유지되므로 그 비행이 든 패턴 전체를 스왑에서 잠근다. 목적지만 보고는 잠그지 않는다.
const QUAL_LOCK_REASON = '자격 유지 비행 — 본인이 직접 수행해야 합니다. SWAP 불가';
function qualificationNotes(html) {
  const text = stripHtml(html).replace(/\s+/g, ' ');
  const stamp = '\\d{1,2} ?(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC) ?\\d{2} \\d{4}\\b';
  const re = new RegExp(`\\b(?=${stamp})(\\d{1,2})((?:(?!${stamp}).){1,200}?)자격 ?(?:유지|갱신)`, 'gi');
  return [...text.matchAll(re)].map(m => ({ day: Number(m[1]), airports: m[2].slice(m[2].search(/\d{4}\b/) + 4).match(/\b[A-Z]{3}\b/g) || [] }));
}
function lockQualificationFlights(entries, html) {
  const isFlight = e => e.type === '국내선' || e.type === '국제선';
  const touches = (e, ap) => [e.dep, e.arr, ...(e.routeSummary || '').split('→')].includes(ap);
  for (const { day, airports } of qualificationNotes(html)) {
    const flights = entries.filter(isFlight);
    const named = flights.filter(e => airports.some(ap => touches(e, ap)));
    // 메모 시각이 UTC 일 수 있어, 그날 그 공항 비행이 없으면 앞뒤 하루까지 본다.
    let hits = named.filter(e => e.day === day);
    if (!hits.length) hits = named.filter(e => Math.abs(e.day - day) === 1);
    if (!hits.length && !airports.length) hits = flights.filter(e => e.day === day);
    const patterns = new Set(hits.map(e => e.patternId));
    entries.filter(e => patterns.has(e.patternId)).forEach(e => { e.lockReason = QUAL_LOCK_REASON; });
  }
}

function parseRosterToSchedules(html, userNameHint) {
  const tableHtml = findRosterTable(html);
  if (!tableHtml) return { schedules: [], meta: { error: 'roster_table_not_found' } };
  const allRows = extractTableRows(tableHtml);
  if (allRows.length < 2) return { schedules: [], meta: { error: 'no_data_rows' } };
  const headerIdx = allRows.findIndex(r =>
    r.some(c => /Date/i.test(c)) && r.some(c => /Pairing/i.test(c)) && r.some(c => /Activity/i.test(c))
  );
  if (headerIdx < 0) return { schedules: [], meta: { error: 'header_row_not_found' } };
  const cols = mapColumns(allRows[headerIdx]);
  const dataRows = allRows.slice(headerIdx + 1);
  const userName = userNameHint || detectUserName(html);
  const groups = []; let cur = null;
  dataRows.forEach(row => {
    if (row.length < 5) return;
    const dateText = row[cols.iDate] || '';
    if (/\d{1,2}/.test(dateText)) { cur = { primary: row, legs: [], dateText }; groups.push(cur); }
    else if (cur) cur.legs.push(row);
  });
  const entries = [];
  groups.forEach(g => {
    const p = g.primary; const allRowsG = [p, ...g.legs];
    const dayM = /(\d{1,2})/.exec(p[cols.iDate]); if (!dayM) return;
    const day = parseInt(dayM[1], 10); if (day < 1 || day > 31) return;
    const activity = (p[cols.iAct] || '').trim(); const pairing = (p[cols.iPair] || '').trim();
    let type, title, ground;
    const restrictedType = cabinPolicy?.preserveRestrictedType(activity, pairing);
    const actPair = activity + ' ' + pairing;
    if (restrictedType) {
      type = restrictedType;
      title = restrictedType;
    } else if (/\bSIM\d*\b|\bOPC\b|\bLPC\b|\bLOFT\b|\bSPT\b/i.test(actPair)) {
      // 시뮬레이터 훈련(SIM1 등) — GMP-GMP 형태지만 비행이 아님. SWAP 불가.
      type = 'GND'; ground = 'SIM'; title = 'SIM 훈련';
    } else if (/\bMED\b/i.test(actPair)) {
      // 신체검사(MED, Physical Examination) — 비행 아님. SWAP 불가.
      // 예전에는 여기 걸리지 않아 「지상근무」로 저장됐다(2026-10-22).
      type = 'GND'; ground = 'MED'; title = '신체검사';
    } else if (/\bJCRM\b|\bGND\b|GROUND/i.test(actPair)) {
      // 지상수업(JCRM 등) — 비행 아님. SWAP 불가.
      type = 'GND'; ground = '지상'; title = '지상근무';
    } else if (STBY_CODES.test(activity) || STBY_CODES.test(pairing) || /STBY/i.test(activity + ' ' + pairing)) {
      type = 'STBY'; const sc = STBY_CODES.test(activity) ? activity : STBY_CODES.test(pairing) ? pairing : 'STBY'; title = `STBY ${sc}`;
    } else if (/^OFF/i.test(activity) || /^OFF/i.test(pairing)) { type = 'OFF'; title = 'OFF'; }
    else if (VAC_CODES.test(activity) || VAC_CODES.test(pairing)) { type = 'VAC'; title = '휴가'; }
    else if (isFullDayDutyCode(allRowsG, cols)) {
      // 코드 종류까지는 알 수 없으므로 원본 코드를 그대로 제목에 남긴다.
      // 비행이 아니라는 것만 확실하므로 스왑 대상에서 빠지는 것이 중요하다.
      type = 'VAC'; title = HOLD_CODE_LABELS[actPair.match(HOLD_CODES)?.[0]?.toUpperCase()] || renameF(pairing) || activity || '휴가';
    }
    else if (/RSV/i.test(activity + ' ' + pairing)) { type = 'RSV'; title = 'RSV'; }
    else if (/LAYOV/i.test(activity + ' ' + pairing)) {
      type = 'LAYOV'; const m = /LAYOV\s*\(?([A-Z]{3})/i.exec(activity + ' ' + pairing);
      title = m ? `LAYOV ${m[1]}` : 'LAYOV';
    } else {
      const fr = allRowsG.filter(r => r[cols.iFrom] && r[cols.iTo] && !/^\|$/.test(r[cols.iFrom]));
      if (fr.length) {
        const allDom = fr.every(r => DOM_AIRPORTS.has(r[cols.iFrom]) && DOM_AIRPORTS.has(r[cols.iTo]));
        type = allDom ? '국내선' : '국제선'; title = renameF(pairing) || `${fr[0][cols.iFrom]}-${fr[fr.length - 1][cols.iTo]}`;
      } else { type = 'UNKNOWN'; title = renameF(pairing) || activity || '-'; }
    }
    const ciR = allRowsG.find(r => r[cols.iCI] && !/^\|$/.test(r[cols.iCI]));
    const stdR = allRowsG.find(r => cols.iSTD >= 0 && r[cols.iSTD] && !/^\|$/.test(r[cols.iSTD]));
    const coR = [...allRowsG].reverse().find(r => r[cols.iCO] && !/^\|$/.test(r[cols.iCO]));
    const staR = [...allRowsG].reverse().find(r => r[cols.iSTA] && !/^\|$/.test(r[cols.iSTA]));
    const acR = allRowsG.find(r => r[cols.iAC] && !/^\|$/.test(r[cols.iAC]));
    let aircraft = null;
    if (acR) { const a = acR[cols.iAC]; if (/7M8|MAX/i.test(a)) aircraft = 'MAX'; else if (/73[78]/i.test(a)) aircraft = 'NG'; }
    let blockMin = 0;
    if (cols.iBLH >= 0) allRowsG.forEach(r => { const b = (r[cols.iBLH] || '').trim(); if (b && !/^\|$/.test(b)) blockMin += blhToMin(b); });
    const ccText = (p[cols.iCC] || '').trim(); const posText = (p[cols.iPos] || '').trim();
    const namesRaw = ccText.split(/\n+/).map(s => s.trim()); const positions = posText.split(/\n+/).map(s => s.trim());
    const userIdx = userName ? namesRaw.findIndex(n => n && n.includes(userName)) : -1;
    const userPos = userIdx >= 0 ? (positions[userIdx] || '').trim() : '';
    const others = [];
    for (let i = 0; i < namesRaw.length; i++) {
      if (i === userIdx) continue; const nm = namesRaw[i]; if (!nm || /^\s*\|+\s*$/.test(nm)) continue;
      const ps = (positions[i] || '').replace(/^\s*\|+\s*$/, '').replace(/\s*\([^)]*\)/g, '').trim();
      others.push(`${nm}${ps ? `(${ps})` : ''}`);
    }
    const fr = allRowsG.filter(r => r[cols.iFrom] && r[cols.iTo] && !/^\|$/.test(r[cols.iFrom]));
    const overnightLeg = fr.find(r => /\+1/.test(r[cols.iSTA] || ''));
    let overnightInfo = null;
    if (overnightLeg) {
      const legActNum = (overnightLeg[cols.iAct] || '').trim();
      overnightInfo = { flightTitle: formatFlight(legActNum) || renameF(pairing) || '야간 복귀', from: overnightLeg[cols.iFrom], to: overnightLeg[cols.iTo], arrivalTime: fmtTime(overnightLeg[cols.iSTA] || '') };
    }
    const e = { day, type, title, patternId: null };
    if (type === '국내선' || type === '국제선') {
      if (fr.length) {
        e.dep = fr[0][cols.iFrom]; e.arr = fr[fr.length - 1][cols.iTo];
        if (fr.length > 1) { e.routeSummary = [fr[0][cols.iFrom], ...fr.map(r => r[cols.iTo])].join('→'); e.legs = fr.length; }
        if (type === '국제선' && fr.some(r => airportAliases.requiresEdto(r[cols.iTo], r[cols.iFrom]))) e.requiresEdto = true;
      }
    } else if (type === 'LAYOV') { const m = /LAYOV\s*\(?([A-Z]{3})/i.exec(activity + ' ' + pairing); if (m) e.layoverAirport = m[1]; }
    else if (type === 'GND') {
      e.ground = ground;
      const frG = allRowsG.filter(r => r[cols.iFrom] && !/^\|$/.test(r[cols.iFrom]));
      if (frG.length) e.station = frG[0][cols.iFrom];
      e.lockReason = `${title} — 비행 아님, SWAP 불가`;
      e.crewComposition = '비행 아님 · 회사 지정 근무';
    }
    if (ciR) e.reportTime = fmtTime(ciR[cols.iCI]);
    if (stdR) e.departureTime = fmtTime(stdR[cols.iSTD]);
    if (staR) e.arrivalTime = fmtTime(staR[cols.iSTA]);
    if (coR) e.releaseTime = fmtTime(coR[cols.iCO]);
    if (aircraft) e.aircraft = aircraft;
    if (others.length) e.crewComposition = others.join(', ');
    if (blockMin > 0) e.blockMinutes = blockMin;
    if (userPos) {
      e.dutyCode = userPos;
      /* 근무표는 좌석(Pos)만 내려주고 편조 등급(A/B/C)은 내려주지 않는다.
         예전에는 좌석을 보고 'B' 를 넣었는데 그건 등급이 아니라 자리 표시자였고,
         규정 판정이 그 가짜 값을 진짜 등급으로 믿었다. 좌석은 좌석으로 남긴다. */
      /* 근무표는 좌석(Pos)만 내려주고 편조 등급(A/B/C)은 내려주지 않는다.
         예전에는 좌석을 보고 'B' 를 넣었는데 그건 등급이 아니라 자리 표시자였고,
         규정 판정이 그 가짜 값을 진짜 등급으로 믿었다. 좌석은 좌석으로 남긴다.
         좌석 코드표는 crew-grades.js 한 곳에만 둔다 — 사본을 두면 어긋난다. */
      const seat = crewGrades.seatOf(userPos);
      if (seat) e.mySeat = seat;
      if (/^3/i.test(userPos)) e.crewSet = 3; else if (/^2|^[PN]C$/i.test(userPos)) e.crewSet = 2;
    }
    if (type === 'VAC' && HOLD_CODES.test(actPair)) {
      e.lockReason = '회사가 잡아둔 임시 코드 — 최종 스케줄로 바뀝니다. SWAP 불가';
      e.crewComposition = '비행 아님 · 임시 근무코드';
    }
    if (activity) e.activityCode = activity;
    if (pairing) e.pairingCode = pairing;
    if (pairing) e._pairing = pairing;
    if (overnightInfo) e._overnightArrival = overnightInfo;
    entries.push(e);
  });
  const seen = new Set(); const dedup = [];
  entries.forEach(e => {
    const key = `${e.day}|${e.title}|${e.reportTime || ''}|${e.dep || ''}|${e.arr || ''}|${e.type}`;
    if (!seen.has(key)) { seen.add(key); dedup.push(e); }
  });
  dedup.sort((a, b) => a.day - b.day);
  for (let i = 0; i < dedup.length; i++) {
    const e = dedup[i]; if (e.type === 'UNKNOWN') {
      const prev = dedup.find(x => x.day === e.day - 1);
      const next = dedup.find(x => x.day === e.day + 1);
      if (prev) {
        if (prev._overnightArrival) { const info = prev._overnightArrival; e.type = 'ARRIVAL'; e.title = `← ${info.flightTitle} 도착`; e.arrivalAirport = info.to; e.arrivalTime = info.arrivalTime; e.crewComposition = `${info.flightTitle} ${info.from}→${info.to} 도착일`; }
        else if (prev.arr && next?.dep && prev.arr === next.dep) { e.type = 'LAYOV'; e.title = `LAYOV ${prev.arr}`; e.layoverAirport = prev.arr; e.crewComposition = `${prev.arr} 체류 (자동)`; }
        else if (prev.type === 'LAYOV' && prev.layoverAirport) { e.type = 'LAYOV'; e.title = `LAYOV ${prev.layoverAirport}`; e.layoverAirport = prev.layoverAirport; e.crewComposition = `${prev.layoverAirport} 체류 (자동)`; }
        else if (prev.type === '국제선' && prev.arr && !DOM_AIRPORTS.has(prev.arr)) { e.type = 'LAYOV'; e.title = `LAYOV ${prev.arr}`; e.layoverAirport = prev.arr; e.crewComposition = `${prev.arr} 체류 (자동)`; }
      }
    }
  }
  let pid = 1;
  for (let i = 0; i < dedup.length; i++) {
    const e = dedup[i]; const prev = i > 0 ? dedup[i - 1] : null;
    const adjacent = !!(prev && prev.day === e.day - 1 && prev.month === e.month);
    let joined = false;
    if (adjacent) {
      if (e._pairing && prev._pairing && e._pairing === prev._pairing && !/^OFF/i.test(e._pairing)) joined = true;
      else if (e.type === 'LAYOV' && prev.type === 'LAYOV' && e.layoverAirport && e.layoverAirport === prev.layoverAirport) joined = true;
      else if (e.type === 'LAYOV' && prev.type === '국제선' && e.layoverAirport && e.layoverAirport === prev.arr) joined = true;
      else if (e.type === '국제선' && prev.type === 'LAYOV' && e.dep && e.dep === prev.layoverAirport) joined = true;
      else if (e.type === 'ARRIVAL' && (prev.type === 'LAYOV' || prev.type === '국제선' || prev.type === '국내선')) joined = true;
      else if (e.type === '국제선' && prev.type === '국제선' && e.dep && e.dep === prev.arr && !DOM_AIRPORTS.has(e.dep)) joined = true;
      else if (e.title && e.title === prev.title && e.type === prev.type && e.type !== '국내선' && e.type !== '국제선') joined = true;
      else if ((e.type === '국내선' || e.type === '국제선') && (prev.type === '국내선' || prev.type === '국제선') && prev.arr && e.dep && prev.arr === e.dep && !HOME_BASES.has(prev.arr)) joined = true;
    }
    e.patternId = joined ? prev.patternId : `P${pid++}`;
    delete e._pairing; delete e._inheritFrom; delete e._overnightArrival;
  }
  for (let i = 1; i < dedup.length; i++) {
    const cur = dedup[i], prev = dedup[i - 1];
    if (cur.month !== prev.month) continue;
    if (prev.day !== cur.day - 1) continue;
    const isStandby = (t) => t === 'RSV' || t === 'STBY';
    if (isStandby(cur.type) && isStandby(prev.type)) cur.patternId = prev.patternId;
  }
  lockQualificationFlights(dedup, html);
  const totalBlh = dedup.reduce((s, e) => s + (e.blockMinutes || 0), 0);
  return { schedules: dedup, meta: { userName, count: dedup.length, totalBLH: `${Math.floor(totalBlh / 60)}:${String(totalBlh % 60).padStart(2, '0')}`, stbyCount: dedup.filter(e => e.type === 'STBY').length, arrivalCount: dedup.filter(e => e.type === 'ARRIVAL').length, monthDetected: detectMonth(html) } };
}

function extractAllHiddenInputs(html) {
  const inputs = {}; const inputRe = /<input([^>]*)>/gi; let m;
  while ((m = inputRe.exec(html)) !== null) {
    const attrs = m[1]; if (!/\btype=["']hidden["']/i.test(attrs)) continue;
    const nameMatch = attrs.match(/\bname=["']([^"']+)["']/i); const valueMatch = attrs.match(/\bvalue=["']([^"']*)["']/i);
    if (nameMatch) inputs[nameMatch[1]] = valueMatch ? valueMatch[1] : '';
  }
  return inputs;
}
function getFormAction(html, defaultUrl) {
  const m = html.match(/<form[^>]+action=["']([^"']*)["']/i);
  if (!m || !m[1]) return defaultUrl;
  try { return new URL(m[1], defaultUrl).href; } catch { return defaultUrl; }
}
function findPeriodDropdown(html) {
  const monthCodeRe = /(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}/i;
  const selectRe = /<select([^>]*)>([\s\S]*?)<\/select>/gi; let m; const candidates = [];
  while ((m = selectRe.exec(html)) !== null) {
    const attrs = m[1]; const inner = m[2]; const nameMatch = attrs.match(/\bname=["']([^"']+)["']/i);
    if (!nameMatch) continue; const name = nameMatch[1]; const options = []; let selectedValue = null;
    const optRe = /<option([^>]*?)>([^<]*)<\/option>/gi; let oM;
    while ((oM = optRe.exec(inner)) !== null) {
      const oAttrs = oM[1]; const label = oM[2].trim(); const valM = oAttrs.match(/value=["']([^"']+)["']/i);
      if (!valM) continue; const isSelected = /\bselected\b/i.test(oAttrs);
      options.push({ value: valM[1], label }); if (isSelected) selectedValue = valM[1];
    }
    const hasMonthCode = options.some(o => monthCodeRe.test(o.value) || monthCodeRe.test(o.label));
    if (hasMonthCode && options.length > 0) candidates.push({ name, options, selectedValue, optionCount: options.length });
  }
  candidates.sort((a, b) => b.optionCount - a.optionCount); return candidates[0] || null;
}
const MONTH_NAME_TO_NUM = { JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12 };
function parsePeriodCode(code) {
  if (!code) return null;
  let m = /^([A-Z]{3})(\d{2})$/.exec(code);
  if (m) { const mn = MONTH_NAME_TO_NUM[m[1].toUpperCase()]; if (mn) return { year: 2000 + parseInt(m[2]), month: mn }; }
  m = /^(\d{4})-(\d{1,2})/.exec(code);
  if (m) { const mn = parseInt(m[2]); if (mn >= 1 && mn <= 12) return { year: parseInt(m[1]), month: mn }; }
  return null;
}
function extractFromAjaxResponse(text) {
  if (!text || text.length < 10) return text;
  if (!/^\d+\|[a-zA-Z]+\|/.test(text)) return text;
  const out = []; let i = 0;
  while (i < text.length) {
    const pipe1 = text.indexOf('|', i); if (pipe1 < 0) break;
    const len = parseInt(text.slice(i, pipe1), 10); if (isNaN(len)) break;
    const pipe2 = text.indexOf('|', pipe1 + 1); if (pipe2 < 0) break;
    const type = text.slice(pipe1 + 1, pipe2);
    const pipe3 = text.indexOf('|', pipe2 + 1); if (pipe3 < 0) break;
    const content = text.slice(pipe3 + 1, pipe3 + 1 + len);
    if (type === 'updatePanel' || type === 'pageRedirect') out.push(content);
    i = pipe3 + 1 + len + 1;
  }
  return out.length > 0 ? out.join('\n') : text;
}

async function tryFetchRoster(url, jar, referer, userNameHint) {
  try {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*', 'Accept-Language': 'ko-KR,ko', 'Cookie': jarStr(jar), 'Referer': referer }, redirect: 'follow' });
    updateJar(jar, getSetCookies(r));
    if (!r.ok || r.url.includes('login')) return null;
    const raw = await r.text();
    const html = /^\d+\|[a-zA-Z]+\|/.test(raw) ? extractFromAjaxResponse(raw) : raw;
    const result = parseRosterToSchedules(html, userNameHint);
    if (result.meta && result.meta.monthDetected) {
      const m = result.meta.monthDetected; const monthStr = `${m.year}-${String(m.month).padStart(2,'0')}`;
      result.schedules.forEach(s => { s.month = monthStr; });
    }
    return { ...result, finalUrl: r.url, rawHtml: html, rawResponse: raw };
  } catch (_) { return null; }
}

async function fetchPeriod(postUrl, jar, referer, allHidden, ddlName, periodValue, userName) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const body = new URLSearchParams();
  Object.entries(allHidden).forEach(([k, v]) => body.set(k, v));
  body.set('__EVENTTARGET', ddlName); body.set('__EVENTARGUMENT', ''); body.set('__LASTFOCUS', ''); body.set(ddlName, periodValue);
  const r = await fetch(postUrl, { method: 'POST', headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.9', 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8', 'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': jarStr(jar), 'Referer': referer, 'Origin': BASE }, body: body.toString(), redirect: 'follow' });
  updateJar(jar, getSetCookies(r));
  if (!r.ok) return { error: `HTTP ${r.status}`, status: r.status };
  let html = extractFromAjaxResponse(await r.text());
  let result = parseRosterToSchedules(html, userName);
  if (result.schedules.length === 0) {
    try {
      const urlWithParam = postUrl + (postUrl.includes('?') ? '&' : '?') + `period=${periodValue}`;
      const r2 = await fetch(urlWithParam, { method: 'GET', headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*', 'Cookie': jarStr(jar), 'Referer': referer }, redirect: 'follow' });
      updateJar(jar, getSetCookies(r2));
      if (r2.ok) { const html2 = await r2.text(); const result2 = parseRosterToSchedules(html2, userName); if (result2.schedules.length > 0) { html = html2; result = result2; } }
    } catch (_) {}
  }
  if (result.schedules.length === 0) return { error: 'no_schedules_parsed' };
  const parsed = parsePeriodCode(periodValue);
  if (parsed) { const monthStr = `${parsed.year}-${String(parsed.month).padStart(2,'0')}`; result.schedules.forEach(s => { s.month = monthStr; }); }
  return { ...result, html };
}

async function handleCrewConnex(request) {
  const ok = body => json(body);
  const fail = (code, msg) => json({ error: msg }, code);

  let username, password, userName;
  try { ({ username, password, userName } = await request.json()); } catch { return fail(400, '잘못된 요청'); }
  if (!username || !password) return fail(400, '아이디/비밀번호를 입력해 주세요');

  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const jar = {};
  const H = (extra = {}) => ({ 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.9', 'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8', 'Cookie': jarStr(jar), ...extra });

  try {
    const r0 = await fetch(`${BASE}/`, { headers: H(), redirect: 'follow' });
    updateJar(jar, getSetCookies(r0));
    const loginHtml = await r0.text();
    const actionM = loginHtml.match(/<form[^>]+action=["']([^"']*)["']/i);
    const postUrl = (actionM && actionM[1]) ? new URL(actionM[1], r0.url).href : `${BASE}/default.aspx`;
    const inputs = {}; const iRe = /<input([^>]*)>/gi; let iM;
    while ((iM = iRe.exec(loginHtml)) !== null) {
      const attrs = iM[1]; const nm = (attrs.match(/\bname=["']([^"']+)["']/i) || [])[1];
      const tp = (attrs.match(/\btype=["']([^"']+)["']/i) || ['', 'text'])[1].toLowerCase();
      const val = (attrs.match(/\bvalue=["']([^"']*)["']/i) || ['', ''])[1];
      if (nm) inputs[nm] = { type: tp, value: val };
    }
    const userField = Object.keys(inputs).find(k => { const t = inputs[k].type, kl = k.toLowerCase(); return (t === 'text' || t === 'email') && (kl.includes('user') || kl.includes('id') || kl.includes('emp') || kl.includes('login') || kl.includes('name') || kl.includes('nm') || kl.includes('acc')); }) || Object.keys(inputs).find(k => { const t = inputs[k].type; return (t === 'text' || t === 'email') && !inputs[k].value; }) || 'username';
    const pwField = Object.keys(inputs).find(k => inputs[k].type === 'password') || 'password';
    const postBody = new URLSearchParams();
    postBody.set(userField, username); postBody.set(pwField, password);
    for (const [k, v] of Object.entries(inputs)) { if (v.type === 'hidden') postBody.set(k, v.value); }
    const submitRe = /<input([^>]+)>/gi; let sbM;
    while ((sbM = submitRe.exec(loginHtml)) !== null) {
      const attrs = sbM[1]; const tp = (attrs.match(/\btype=["']([^"']+)["']/i) || ['', ''])[1].toLowerCase();
      const nm = (attrs.match(/\bname=["']([^"']+)["']/i) || [])[1]; const val = (attrs.match(/\bvalue=["']([^"']*)["']/i) || ['', 'Login'])[1];
      if ((tp === 'submit' || tp === 'image') && nm) { postBody.set(nm, val || 'Login'); break; }
    }
    const r1 = await fetch(postUrl, { method: 'POST', headers: H({ 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': r0.url, 'Origin': BASE }), body: postBody.toString(), redirect: 'manual' });
    updateJar(jar, getSetCookies(r1));
    if (r1.status === 401 || r1.status === 403) return fail(401, '로그인 실패 — 아이디/비밀번호를 확인해 주세요');
    let mainUrl; const loc1 = r1.headers.get('location') || '';
    if (r1.status >= 300 && r1.status < 400) { mainUrl = new URL(loc1, r0.url).href; }
    else {
      const r1Body = await r1.text();
      if (/invalid|incorrect|실패|오류|틀린|없는|만료|wrong|fail/i.test(r1Body)) return fail(401, '로그인 실패 — 아이디/비밀번호를 확인해 주세요');
      const direct = parseRosterToSchedules(r1Body, userName); if (direct.schedules.length > 0) return ok(direct);
      const jsM = r1Body.match(/(?:location\.href|location\.replace|window\.location)\s*=\s*["']([^"']+)["']/);
      if (jsM) mainUrl = new URL(jsM[1], r0.url).href;
      if (!mainUrl) { const metaM = r1Body.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^;]*;\s*url=([^\s"']+)/i); if (metaM) mainUrl = new URL(metaM[1], r0.url).href; }
      if (!mainUrl) mainUrl = BASE;
    }
    const r2 = await fetch(mainUrl, { headers: H({ 'Referer': r0.url }), redirect: 'follow' });
    updateJar(jar, getSetCookies(r2)); const mainHtml = await r2.text();
    const mainTitle = (mainHtml.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || '';
    if (r2.url.includes('login') || /login|로그인/i.test(mainTitle)) return fail(401, '로그인 실패 — 아이디/비밀번호를 확인해 주세요');
    const directPaths = ['/roster.aspx', '/roster.do', '/crew/roster', '/main/roster'];
    let firstFetch = null; let rosterUrl = null;
    for (const path of directPaths) { const url = BASE + path; const fetched = await tryFetchRoster(url, jar, r2.url, userName); if (fetched) { firstFetch = fetched; rosterUrl = url; break; } }
    if (!firstFetch) {
      const findUrl = (html) => { let m = html.match(/href=["']([^"'#][^"']*(?:roster|checkin|check-in|pairing|schedule)[^"']*)["']/i); return m ? m[1] : null; };
      const rel = findUrl(mainHtml);
      if (rel) { const url = rel.startsWith('http') ? rel : BASE + (rel.startsWith('/') ? rel : '/' + rel); const fetched = await tryFetchRoster(url, jar, r2.url, userName); if (fetched) { firstFetch = fetched; rosterUrl = url; } }
    }
    if (!firstFetch) {
      const mainParsed = parseRosterToSchedules(mainHtml, userName);
      if (mainParsed.schedules.length > 0) { if (mainParsed.meta.monthDetected) { const mm = mainParsed.meta.monthDetected; const ms = `${mm.year}-${String(mm.month).padStart(2,'0')}`; mainParsed.schedules.forEach(s => { s.month = ms; }); } return ok({ schedules: mainParsed.schedules, meta: [mainParsed.meta] }); }
      return fail(404, `로그인은 성공했지만 Roster 페이지를 찾지 못했습니다.\n현재 페이지: ${r2.url}\n제목: ${mainTitle}`);
    }
    const allSchedules = [...firstFetch.schedules]; const allMeta = [firstFetch.meta]; const debugLog = [];
    debugLog.push(`초기 fetch: ${firstFetch.schedules.length}건, URL=${firstFetch.finalUrl}`);
    let allHidden = extractAllHiddenInputs(firstFetch.rawHtml);
    const formAction = getFormAction(firstFetch.rawHtml, firstFetch.finalUrl);
    const ddl = findPeriodDropdown(firstFetch.rawHtml);
    if (ddl && allHidden.__VIEWSTATE) {
      const curParsed = parsePeriodCode(ddl.selectedValue); const curYM = curParsed ? curParsed.year * 12 + curParsed.month : null;
      const otherOptions = ddl.options.filter(o => o.value !== ddl.selectedValue).map(o => ({ ...o, parsed: parsePeriodCode(o.value) })).filter(o => { if (!curYM || !o.parsed) return true; return (o.parsed.year * 12 + o.parsed.month) >= curYM; }).slice(0, 2);
      for (const opt of otherOptions) {
        try {
          const result = await fetchPeriod(formAction, jar, firstFetch.finalUrl, allHidden, ddl.name, opt.value, userName);
          if (!result.error && result.schedules && result.schedules.length > 0) { allSchedules.push(...result.schedules); allMeta.push(result.meta); allHidden = extractAllHiddenInputs(result.html); }
        } catch (_) {}
      }
    }
    const seen2 = new Set(); const finalSchedules = [];
    allSchedules.forEach(s => { const k = `${s.month}|${s.day}|${s.type}|${s.title}`; if (!seen2.has(k)) { seen2.add(k); finalSchedules.push(s); } });
    const months = [...new Set(finalSchedules.map(s => s.month).filter(Boolean))].sort();
    return ok({ schedules: finalSchedules, meta: allMeta, months, debug: debugLog });
  } catch (e) { return fail(500, `서버 오류: ${e.message}`); }
}

/* ── 메인 라우터 ─────────────────────────────────────────────── */

export { parseRosterToSchedules, remindStalledRequests, requestArrivalMessage, closeFriendPostsWithoutRequest };
export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return withCors(new Response(null, { status: 204 }), request);
    }
    // 데이터 저장소를 D1로 바꾼다. 호출부는 기존 KV와 같은 get/put/delete를 그대로 쓴다.
    // 인증 요청 제한 폴백은 TTL이 필요해 원래 KV(rawKv)를 계속 사용한다.
    if (env.DB) env = { ...env, rawKv: env.POSTS, POSTS: createStore(env.DB) };
    const path = new URL(request.url).pathname;
    let auth = null;
    if (!PUBLIC_PATHS.has(path)) {
      auth = await authenticateRequest(request, env);
      if (!auth) return withCors(json({ error: '로그인이 만료되었거나 유효하지 않습니다', code: 'AUTH_REQUIRED' }, 401), request);
    }
    const allowSandboxPro = requestAllowsSandboxPro(request);

    let response;
    try {
      if (path === '/api/send-verify') response = await handleSendVerify(request, env);
      else if (path === '/api/check-verify') response = await handleCheckVerify(request, env);
      else if (path === '/api/user-signup') response = await handleUserSignup(request, env);
      else if (path === '/api/user-login') response = await handleUserLogin(request, env);
      else if (path === '/api/user-update') response = await handleUserUpdate(request, env, auth.email);
      else if (path === '/api/credits-status') response = await handleCreditsStatus(env, auth.email);
      else if (path === '/api/schedules-get') response = await handleSchedulesGet(env, auth.email);
      else if (path === '/api/schedules-sync') response = await handleSchedulesSync(request, env, auth.email);
      else if (path === '/api/user-reset-password') response = await handleUserResetPassword(request, env);
      else if (path === '/api/user-delete') response = await handleUserDelete(request, env, auth.email);
      else if (path === '/api/posts-public') response = await handlePostsPublic(env);
      else if (path === '/api/posts-get') response = await handlePostsGet(request, env);
      else if (path === '/api/posts-get-mine') response = await handlePostsGetMine(request, env, auth.email);
      else if (path === '/api/posts-create') response = await handlePostsCreate(request, env, ctx, auth.email, allowSandboxPro);
      else if (path === '/api/posts-delete') response = await handlePostsDelete(request, env, auth.email);
      else if (path === '/api/posts-update') response = await handlePostsUpdate(request, env, auth.email, ctx);
      else if (path === '/api/requests-create') response = await handleRequestsCreate(request, env, auth.email, allowSandboxPro, ctx);
      else if (path.startsWith('/api/friends-')) response = await handleFriends(path, request, env, auth.email, ctx);
      else if (path === '/api/requests-get') response = await handleRequestsGet(request, env, auth.email);
      else if (path === '/api/requests-accept') response = await handleRequestsAccept(request, env, auth.email);
      else if (path === '/api/requests-poster-select') response = await handleRequestsPosterSelect(request, env, auth.email);
      else if (path === '/api/requests-requester-accept') response = await handleRequestsRequesterAccept(request, env, auth.email);
      else if (path === '/api/requests-requester-decline') response = await handleRequestsRequesterDecline(request, env, auth.email);
      else if (path === '/api/requests-ask-accept') response = await handleRequestsAskAccept(request, env, auth.email);
      else if (path === '/api/requests-decline') response = await handleRequestsDecline(request, env, auth.email);
      else if (path === '/api/requests-submit-nudge') response = await handleRequestsSubmitNudge(request, env, auth.email);
      else if (path === '/api/requests-submit-done') response = await handleRequestsSubmitDone(request, env, auth.email);
      else if (path === '/api/requests-submit-rejected') response = await handleRequestsSubmitRejected(request, env, auth.email);
      else if (path === '/api/submit-rejections') response = await handleSubmitRejectionsGet(env, auth.email);
      else if (path === '/api/requests-delete') response = await handleRequestsDelete(request, env, auth.email);
      else if (path === '/api/premium-alert-config') response = await handlePremiumAlertConfig(env);
      else if (path === '/api/premium-status') response = await handlePremiumStatus(env, auth.email, allowSandboxPro);
      else if (path === '/api/premium-trial-activate') response = await handlePremiumTrialActivate(env, auth.email);
      else if (path === '/api/pro-purchase-config') response = await handleProPurchaseConfig(env);
      else if (path === '/api/pro-purchase-verify') response = await handleProPurchaseVerify(request, env, auth.email);
      else if (path === '/api/coupon-purchase-verify') response = await handleCouponPurchaseVerify(request, env, auth.email);
      else if (path === '/api/premium-alert-sync') response = await handlePremiumAlertSync(request, env, auth.email, allowSandboxPro);
      else if (path === '/api/premium-alert-test') response = await handlePremiumAlertTest(env, auth.email, allowSandboxPro);
      else if (path === '/api/avoid-get') response = await handleAvoidGet(env, auth.email);
      else if (path === '/api/avoid-set') response = await handleAvoidSet(request, env, auth.email);
      else if (path === '/api/hotels-get') response = await handleHotelsGet(env, auth.email);
      else if (path === '/api/crewconnex') response = await handleCrewConnex(request, env);
      else response = new Response('Not Found', { status: 404 });
    } catch (error) {
      console.error('CrewSwap API error', error);
      response = json({ error: '서버 설정 또는 처리 중 오류가 발생했습니다' }, 500);
    }
    return withCors(response, request);
  },
  // 매일 한 번 — 답이 없는 요청 다시 알림 (wrangler.toml [triggers] crons)
  async scheduled(event, env, ctx) {
    if (env.DB) env = { ...env, rawKv: env.POSTS, POSTS: createStore(env.DB) };
    ctx.waitUntil(remindStalledRequests(env).catch(e => console.error('remind failed', e)));
    // 지금 보내는 중인 글은 건드리지 않게 한 시간 지난 것만.
    const before = Date.now() - 3600e3;
    ctx.waitUntil(closeFriendPostsWithoutRequest(env, p => Date.parse(p.registeredAt) < before).catch(e => console.error('friend post sweep failed', e)));
  },
};
