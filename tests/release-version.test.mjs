// 릴리스 번호가 어긋나지 않는지 본다.
//
// 문구를 고치고 캐시를 안 올려 예전 화면이 그대로 뜬 일이 두 번 있었다(2026-09-11, 09-21).
// 사람의 기억 대신 테스트가 잡는다. 올릴 때는 `npm run bump`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const sw = read('sw.js');
const html = read('index.html');
const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
const gradle = read('android/app/build.gradle');

const cache = /crewswap-v(\d+)/.exec(sw)[1];

test('자산 버전이 모두 캐시 번호와 같다', () => {
  // 파일마다 따로 세면 "이 파일을 고쳤으니 이 번호도" 를 사람이 기억해야 한다.
  // 그 기억이 실패해서 캐시가 안 갱신됐다. 번호를 하나로 합쳐 둔다.
  for (const [label, text] of [['sw.js', sw], ['index.html', html]]) {
    const tags = [...new Set(text.match(/\?v=[\d.]+/g) || [])];
    assert.deepEqual(tags, [`?v=${cache}`], `${label} 의 자산 버전이 캐시 v${cache} 와 다르다`);
  }
});

test('sw.js 가 캐시하는 파일이 index.html 이 부르는 파일을 빠짐없이 담는다', () => {
  // 새 모듈을 index.html 에만 넣고 SHELL 에 안 넣으면 오프라인에서만 깨진다.
  const loaded = [...html.matchAll(/<script src="([^"?]+)/g)].map(m => m[1]);
  for (const src of loaded) {
    assert.ok(sw.includes(`./${src}?v=`), `sw.js SHELL 에 ${src} 가 없다`);
  }
});

test('표시 버전이 iOS·Android 에서 같다', () => {
  // 빌드 번호는 스토어별 카운터라 달라도 되지만, 제품 버전은 하나여야 한다.
  const ios = /MARKETING_VERSION = ([\d.]+);/.exec(pbx)[1];
  const android = /versionName "([\d.]+)"/.exec(gradle)[1];
  assert.equal(ios, android);
});

test('빌드 번호는 스토어별로 따로 센다', () => {
  // 두 스토어의 카운터를 억지로 맞추려 들면 한쪽이 거절된다 — 되돌릴 수 없는 숫자다.
  assert.match(pbx, /CURRENT_PROJECT_VERSION = \d+;/);
  assert.match(gradle, /versionCode \d+/);
});

test('근무교환 마감은 두 직군 모두 시각을 명시한다', () => {
  // 설정에 시각이 없으면 코드 기본값이 조용히 끼어들어, 어디서 온 숫자인지 알 수 없다.
  const app = read('app.js');
  const deadlines = [...app.matchAll(/deadline: \{ businessDays: (\d+), hour: (\d+) \}/g)];
  assert.equal(deadlines.length, 2, '운항·객실 두 곳 모두 시각이 적혀 있어야 한다');
  for (const [, , hour] of deadlines) assert.equal(hour, '17');
});

test('공지 팝업의 버전이 앱 표시 버전과 같다', () => {
  // 팝업에 버전이 찍혀 나간다. 버전을 올리고 이것을 잊으면 스토어 스크린샷에 옛 버전이
  // 박힌다 — 실제로 1.2.0 빌드에서 v1.1.9 가 떠 있었다.
  const notice = read('release-notice.js');
  const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
  const appVersion = /MARKETING_VERSION = ([\d.]+);/.exec(pbx)[1];
  const noticeVersion = /version: "([\d.]+)"/.exec(notice)[1];
  assert.equal(noticeVersion, appVersion);
  // What's New 팝업도 새 버전 항목을 달고 나가야 한다 — 안 그러면 업데이트해도 안 뜬다.
  assert.match(notice, new RegExp(`id: "whatsnew-${appVersion.replace(/\./g, '\\.')}(-r\\d+)?"`));
});

test('앱 안에 표시되는 버전이 스토어 표시 버전과 같다', () => {
  // bump.mjs 가 APP_VERSION 을 안 건드려 1.1.9 에 멈춰 있었다(2026-10-06).
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const gradle = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  const appVersion = /const APP_VERSION = "([\d.]+)";/.exec(app)[1];
  const marketing = /versionName "([\d.]+)"/.exec(gradle)[1];
  assert.equal(appVersion, marketing);
});

test('iOS 번들 ID 가 Xcode 프로젝트·앱·서버에서 같다', () => {
  // 2026-10 에 iOS 앱을 새 번들 ID 로 다시 등록했다. 세 곳 중 하나라도 어긋나면
  // 푸시(APNs 토픽)나 영수증 검증이 조용히 실패한다.
  const pbx = readFileSync(new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const iap = readFileSync(new URL('../worker/apple-iap.mjs', import.meta.url), 'utf8');
  const ids = [...new Set([...pbx.matchAll(/PRODUCT_BUNDLE_IDENTIFIER = ([\w.]+);/g)].map(m => m[1]))];
  assert.equal(ids.length, 1, 'Debug·Release 번들 ID 가 다르다');
  const appIos = /: '([\w.]+)',\s*$/m.exec(app.split('\n').find(l => l.includes("getPlatform?.() === 'android' ? 'com.rufnekcrewswap.app'")) || '')?.[1];
  const server = /CREWSWAP_BUNDLE_ID = '([\w.]+)'/.exec(iap)[1];
  assert.equal(appIos, ids[0]);
  assert.equal(server, ids[0]);
});
