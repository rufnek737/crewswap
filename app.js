/* ============================================================
   듀티스왑 · 기획 프로토타입 v2
   - 양방향 등록, 패턴 띠, 매칭 점수, 룰 자동 계산
   ============================================================ */

/* ====== 1. 상수 ====== */
// 네이티브 앱(Capacitor)은 capacitor://localhost에서 로드되므로 API를 절대경로로 부른다.
// API는 Cloudflare Worker 한 곳뿐이다 — 서버리스 함수는 모두 Worker로 이관했다.
// URL 변경 시: npx wrangler deploy 출력값으로 교체.
/* 커스텀 도메인. workers.dev 주소도 계속 살아 있다(`wrangler.toml` 의 workers_dev = true) —
   이미 배포된 빌드가 그쪽을 보고 있으므로 절대 끄지 않는다. 한 번 껐다가 설치된 앱 전원이
   약 2분간 서버를 잃었다. */
const API_BASE = "https://api.rufnekcrew.com";
// 앱 버전 표기 — 대부분의 앱처럼 '내 정보' 맨 아래에 버전과 배포일을 담백하게 보여준다.
// 문의가 들어왔을 때 어느 버전을 쓰는지 확인하는 용도이자, 새 빌드가 기기에 제대로
// 반영됐는지 판별하는 기준이기도 하다(빌드 번호는 Debug/Release가 공유해 구분이 안 됨).
// 코드를 배포할 때마다 날짜를 갱신할 것.
const APP_VERSION = "1.3.2";
const APP_RELEASE_DATE = "2026.12.20";
const PUBLIC_API_PATHS = new Set([
  "/api/send-verify", "/api/check-verify", "/api/user-signup", "/api/user-login",
  "/api/user-reset-password", "/api/posts-public", "/api/premium-alert-config",
]);
let _storeEnvironment = 'production';

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.sessionToken) headers.set("Authorization", `Bearer ${state.sessionToken}`);
  if (_storeEnvironment === 'sandbox') headers.set('X-CrewSwap-Store-Environment', 'sandbox');
  const response = await fetch(url, { ...options, headers });
  const path = (() => { try { return new URL(url).pathname; } catch { return ""; } })();
  if (response.status === 401 && !PUBLIC_API_PATHS.has(path)) {
    state.sessionToken = null;
    state.sessionExpiresAt = null;
    state.user.serverAuthed = false;
    saveState();
    setTimeout(() => openLoginModal(state.user.email || ""), 0);
    showToast("로그인이 만료되었습니다. 다시 로그인해주세요.");
  }
  return response;
}
const POLICY_VERSION = "2026-08-21";
const ROLE_LABELS = {
  CAPTAIN_C: "C등급 기장", CAPTAIN_B: "B등급 기장", CAPTAIN_A: "A등급 기장",
  FO_C: "C등급 부기장",   FO_B: "B등급 부기장",   FO_A: "A등급 부기장",
};
// 객실 직급 레이블 (CrewConnex 코드 → 한국어)
const CABIN_ROLE_LABELS = {
  CC: "일반 승무원 (CC)",
  AP: "부사무장 (AP)",
  PS: "사무장 (PS)",
  SP: "선임사무장 (SP)",
  CP: "수석사무장 (CP)",
};
// 객실 직급 위계 (STBY 상향 체크용: 낮을수록 하위)
const CABIN_RANK = { CC:1, AP:2, PS:3, SP:4, CP:5 };

// 등급 조합 판정은 grade-policy.js 한 곳에서만 한다 (목록 노출은 포지션만, 요청은 등급까지)
const GRADE_POLICY = window.CrewSwapGradePolicy;

function today() { return new Date(); }
const HOLIDAYS = new Set(["2026-06-06"]); // 현충일 가정
// 동적 월: state.currentMonth가 진실의 원천
function curMonthLabel() {
  const [y, m] = state.currentMonth.split("-").map(Number);
  return `${y}년 ${m}월`;
}
function firstWeekdayOfCurrentMonth() {
  const [y, m] = state.currentMonth.split("-").map(Number);
  return new Date(y, m - 1, 1).getDay(); // 0=일, 1=월 ... 6=토
}
function daysInCurrentMonth() {
  const [y, m] = state.currentMonth.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}
function changeMonth(delta) {
  const [y, m] = state.currentMonth.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  state.currentMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  saveState();
  renderAll();
}

const AIRPORT_REGION = {
  ICN:"DOMESTIC", GMP:"DOMESTIC", PUS:"DOMESTIC", CJU:"DOMESTIC", TAE:"DOMESTIC",
  KIX:"JAPAN", NRT:"JAPAN", NGO:"JAPAN", FUK:"JAPAN", KMQ:"JAPAN",
  CXR:"SEA", BKI:"SEA", TAG:"SEA", MNL:"SEA", BKK:"SEA", DAD:"SEA",
  PVG:"CHINA", PEK:"CHINA", CTU:"CHINA", TAO:"CHINA",
  GUM:"PACIFIC", SPN:"PACIFIC",   // 제주항공 EDTO 노선
};
const AIRPORT_ALIASES = globalThis.CrewSwapAirportAliases;

const PILL_CLASS = {
  "OFF":"pill-off", "VAC":"pill-off", "국내선":"pill-dom", "국제선":"pill-intl",
  "LAYOV":"pill-lay", "RSV":"pill-rsv", "STBY":"pill-stby", "PICK UP":"pill-pickup",
  "ARRIVAL":"pill-arrival", "GND":"pill-gnd",
};
const BAND_CLASS = { "국내선":"dom", "국제선":"", "LAYOV":"lay", "ARRIVAL":"lay", "GND":"gnd" };

const WANTED_TYPE_OPTIONS = ["OFF","국내선","국제선","LAYOV","RSV","STBY","비행(전체)","아무거나"];
// 표시용 라벨 (내부 값은 유지, 화면 텍스트만 명확하게)
const WANTED_TYPE_LABELS = { "비행(전체)": "모든 비행", "아무거나": "전부 (휴무 포함)" };
const wantedTypeLabel = t => WANTED_TYPE_LABELS[t] || t;
// 연속근무 계산 제외 유형 (휴무/휴가)
const NON_DUTY_TYPES = new Set(["OFF","VAC","VAC_A","VAC_P","UV_ML","OFFMED"]);

/* ====== 회사·직군별 룰 (확장 대비) ======
   사용자는 가입 시 airline + crewType 1회 선택 → 본인 룰 자동 적용.
   현재 베타: JEJU_PILOT만 활성. 객실/타사는 추후 추가.
================================================== */
/* 2026-09 기준 국적 항공사. 아시아나는 대한항공에, 에어부산·에어서울은 진에어에
   합병됐고 티웨이는 트리니티항공으로 사명이 바뀌었다.
   TWAY·ASIANA·AIRBUSAN 키는 지우지 않는다 — 그 값으로 가입한 기존 사용자의 화면에
   코드가 그대로 노출되는 것을 막기 위한 표시용이다. 선택지에서는 뺀다. */
const AIRLINE_LABELS = {
  JEJU: "제주항공", KOREAN: "대한항공", JINAIR: "진에어",
  TRINITY: "트리니티항공", PREMIA: "에어프레미아", ESTAR: "이스타항공",
  // 아래는 예전 값 표시용
  TWAY: "트리니티항공", ASIANA: "대한항공", AIRBUSAN: "진에어"
};
const CREWTYPE_LABELS = { PILOT: "조종사", CABIN: "객실 승무원" };

// 기종 표기 — NG=737-800, MAX=737-8. (올해까지 전원 MAX 교육 전이라 자격 구분 필요)
function aircraftLabel(ac) {
  if (!ac) return "";
  if (ac === "NG") return "737-800";
  if (ac === "MAX") return "MAX";
  if (ac === "NG_MAX") return "737-800/MAX";
  return ac;
}

// 역할 → Position 표기 (카드 배지용)
function positionLabel(roleType) {
  if (!roleType) return "";
  if (roleType.startsWith("CAPTAIN")) return "Capt.";
  if (roleType.startsWith("FO")) return "FO";
  // 객실 직급 (CrewConnex 코드)
  const cabinMap = { CC:"CC", AP:"AP", PS:"PS", SP:"SP", CP:"CP" };
  return cabinMap[roleType] || roleType;
}

const RULES = {
  JEJU_PILOT: {
    label: "제주항공 조종사",
    active: true,
    deadline: { businessDays: 2, hour: 17 },
    grades: ["A","B","C"],
    positions: ["CAPT","FO"],
    aircraftOptions: ["NG","NG_MAX"],
    // 아래 한도는 FOM 비행근무시간 제한 표 기준(확인 시점 REV.70, 2023.08.30 — 개정되면 값을 다시 볼 것).
    // 기본은 기장 1명 + 기장 외 조종사 1명(2인 편조) 행이고, 근무코드가 3으로 시작하는
    // 3인 편조(기장2+부기장1, 예: 발리 3PC/3NC)는 승무시간 12h 행이 적용된다.
    consecutive24hLimit: 8,   // 2인 편조 연속 24시간 최대 승무시간 8h
    consecutive24hAugmentedLimit: 12, // 3인 편조(기장2+부기장1) 연속 24시간 최대 승무시간
    consecutive24hFdpLimit: 13, // 연속 24시간 최대 비행근무시간 13h
    consecutive28dLimit: 100, // 연속 28일 최대 승무시간 100h (종전 consecutive30dLimit 95h는 기간·값 모두 오류)
    duty7dLimit: 60,          // 연속 7일 최대 근무시간 (승무시간이 아니라 근무시간)
    duty28dLimit: 190,        // 연속 28일 최대 근무시간
    dutyConsecLimit: 5,
    fdpHourLimit: 13,         // = consecutive24hFdpLimit. 기존 이름 유지(참조하는 코드 대비)
    qualifications: ["EDTO","CAT II","CAT III"],
    parser: "crewconnex_jejuair",
    submitMenu: "J-CREW → 스케줄 변경 → 스케줄 변경 신청",
    submitContact: "운항편조팀 ☎ 1843",
  },
  JEJU_CABIN: {
    label: "제주항공 객실 승무원",
    active: true,
    deadline: { businessDays: 3, hour: 17 }, // 패턴 시작일 미포함 영업 3일 전 17시
    positions: ["CC","AP","PS","SP","CP"], // CrewConnex AABB 코드 앞 2자리
    swapLimitMonthly: 2,           // 한달 2회 (내가 진행하는 스왑)
    consentLimitMonthly: 1,        // Swap 동의권 한달 1회 (남의 요청을 수락하는 횟수)
    swapLimitYearly: 12,           // 연 12회
    dutyConsecLimit: 7,            // 7일 연속 근무 불가 (STBY 포함)
    restHoursMin: 10,              // 항공안전법 객실승무원 휴식시간
    parser: "crewconnex_jejuair",
    submitMenu: "J-ONE → 스케줄 변경 신청 → 신청",
    submitContact: "객실편조팀 ☎ 070-7420-1756",
  },
  KOREAN_PILOT: { label: "대한항공 조종사", active: false /* 룰·파싱 미확보 */ },
  KOREAN_CABIN: { label: "대한항공 객실", active: false },
  TRINITY_PILOT: { label: "트리니티항공 조종사", active: false },
  TRINITY_CABIN: { label: "트리니티항공 객실", active: false },
  PREMIA_PILOT: { label: "에어프레미아 조종사", active: false },
  PREMIA_CABIN: { label: "에어프레미아 객실", active: false },
  ESTAR_PILOT: { label: "이스타항공 조종사", active: false },
  ESTAR_CABIN: { label: "이스타항공 객실", active: false },
  JINAIR_PILOT: { label: "진에어 조종사", active: false },
  JINAIR_CABIN: { label: "진에어 객실", active: false },
};

function currentRules() {
  const key = `${state.user.airline}_${state.user.crewType}`;
  return RULES[key] || RULES.JEJU_PILOT;
}

/* ====== 2. 상태 ====== */
const state = {
  sessionToken: null,
  sessionExpiresAt: null,
  credits: 3,
  urgentCoupons: 0,
  freeEraUntil: null,
  // 무료 출시 기간 여부(서버 BETA_ALL_PREMIUM). 결제를 걸 수 없는 기간이라
  // 구매 진입점을 감춘다 — 눌러도 살 수 없는 버튼은 심사에서 걸린다.
  freeEra: false,
  creditMonth: null,
  adCreditsThisMonth: 0,
  currentMonth: (() => {
    const d = new Date(); // 실시간 현재월
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  })(),
  selectedDays: new Set(),
  selectionPurpose: null, // null | "post" | "request" | "ask" — 선택값이 다른 작업으로 섞이지 않게 범위 지정
  schedules: [],
  posts: [],
  myPosts: [],      // 내가 등록한 글
  postDraft: null,  // 임시 저장된 등록 폼
  editingPostId: null, // 수정 중인 내 글 id (희망 조건만 수정)
  editingMemo: null,   // 수정 중 입력한 문구 — 앱이 다시 로드돼도 잃지 않게 저장
  pendingRequestPostId: null, // 줄 근무 고르러 간 동안 보류된 요청 대상 글 id
  pendingRequestType: null,   // "request" | "ask"
  guideFlow: null,       // null | "post" | "find" — 단계별 스왑 진행
  managingMyPosts: false,
  findGuideStep: 1,
  requests: { sent: [], received: [] },
  reqViewMode: "sent",
  focusedRequestId: null,   // 알림에서 들어와 한 건만 보고 있을 때의 요청 id
  alerts: [],
  alertFilter: "all",
  savedSearches: [],
  filters: { direction:"all", types:[], date:"all", time:"all", arrTime:"all", region:"all", layover:"all", airports:[] },
  sortBy: "newest",
  wantedTypes: new Set(["OFF"]),
  wantedTimes: new Set(),
  user: {
    hasSignedUp: false,     // 가입 완료 여부 (이 값으로 가입 패널 숨김 결정)
    airline: "JEJU",        // JEJU | KOREAN | ASIANA | TWAY | AIRBUSAN | JINAIR
    crewType: "PILOT",      // PILOT | CABIN
    nickname:"OrangeFlight",
    roleType:"FO_C",
    aircraft:"NG_MAX",   // "NG" | "NG_MAX"
    edto:true, cat2:false, cat3:true,
    base:"GMP",
    rating:4.8,
    monthlySwapUsed: 0,
    monthlyConsentUsed: 0, // Swap 동의권 사용 횟수 (객실: 월 1회)
    swapCountMonth: null,  // 카운터가 속한 달 — 달이 바뀌면 0부터 다시 센다
    swapCountYear: null,
    monthlySwapLimit: 3,
    yearlySwapUsed: 0,    // 연간 누적 (객실: 12회 한도)
    // 객실 전용
    gender: "F",          // "M" | "F"
    languages: [],        // ["Japanese","Chinese","Ann_JA","Ann_CA"]
    hasBroadcastRating: false, // 방송등급 보유 여부 (미보유 시 RSV/STBY 불가)
    isPremium: false,
    proEntitlement: "none",
    proTrialAvailable: true,
    proTrialStartedAt: null,
    proTrialExpiresAt: null,
    proExpiresAt: null,
  },
};

/* ====== 3. MOCK 데이터 ====== */
function createMockSchedules() {
  // mock 데이터는 항상 2026-06에 고정 — 실제 파싱 데이터를 대체하지 않도록 month 명시.
  // 배치 규칙: OFF 9일 · 연속 근무 4일 이하 · RSV 다음날 OFF 금지 ·
  // 레이오버 트립 복귀 다음날은 모기지 휴식(17~19일 → 20일, 25~28일 → 29일).
  // 발리편(3인 편조 12시간 한도 예시)은 달 후반에 둔다 — 심사·촬영 시점에 지난 근무가 되면
  // 스왑 버튼이 잠겨 이 기능을 보여줄 수 없다.
  const M = "2026-06";
  const CREW2 = "김제주(Capt), 이운항(FO), 김애경(PUR), 최크루(JC1), 이객실(FA), 박승무(FA)";
  const CREW3 = "김제주(Capt), 최항공(Capt), 이운항(FO), 김애경(PUR), 최크루(JC1), 이객실(FA), 박승무(FA)";
  const off = day => ({ month:M, day, patternId:null, type:"OFF", title:"OFF", crewComposition:"편조 없음" });
  // RSV는 체크인 시각이 없다 — 종일 대기다.
  const rsv = (day, patternId) => ({ month:M, day, patternId, type:"RSV", title:"RSV", crewComposition:"대기 · 편조 미정" });
  const turn = (day, patternId, type, title, route, report, arrive, release, aircraft, block) =>
    ({ month:M, day, patternId, type, title, dep:route[0], arr:route[0], routeSummary:route[1], legs:2,
       reportTime:report, arrivalTime:arrive, releaseTime:release, aircraft, blockMinutes:block,
       captainGrade:"B", foGrade:"A", crewComposition:CREW2 });
  return [
    off(1),
    turn(2,  "P1", "국내선", "7C101",  ["GMP","GMP→CJU→GMP"], "07:20", "11:30", "12:05", "MAX", 130),
    turn(3,  "P2", "국제선", "7C1301", ["ICN","ICN→KIX→ICN"], "07:40", "14:05", "14:45", "MAX", 210),
    rsv(4,  "P3"),
    turn(5,  "P4", "국내선", "7C103",  ["GMP","GMP→CJU→GMP"], "08:30", "12:40", "13:20", "NG", 130),
    off(6),
    { month:M, day:7, patternId:"P5", type:"STBY", title:"STBY SA2", reportTime:"12:01", releaseTime:"20:01", crewComposition:"대기 · 편조 미정" },
    off(8),
    turn(9,  "P6", "국제선", "7C1401", ["ICN","ICN→FUK→ICN"], "07:15", "13:40", "14:20", "NG", 160),
    turn(10, "P7", "국제선", "7C1325", ["GMP","GMP→KIX→GMP"], "06:40", "13:05", "13:45", "NG", 210),
    turn(11, "P8", "국내선", "7C105",  ["GMP","GMP→CJU→GMP"], "15:30", "19:40", "20:15", "NG", 130),
    off(12),
    rsv(13, "P9"),
    turn(14, "P10", "국제선", "7C1101", ["ICN","ICN→NRT→ICN"], "08:15", "15:30", "16:10", "MAX", 280),
    turn(15, "P11", "국내선", "7C107",  ["GMP","GMP→CJU→GMP"], "10:10", "14:20", "14:55", "MAX", 130),
    off(16),
    { month:M, day:17, patternId:"P12", type:"국제선", title:"7C5303", dep:"ICN", arr:"DPS", reportTime:"19:10", arrivalTime:"01:20+1", releaseTime:"02:00+1", aircraft:"MAX", blockMinutes:420, crewSet:3, captainGrade:"B", foGrade:"A", crewComposition:`${CREW3} · 3인 편조` },
    { month:M, day:18, patternId:"P12", type:"LAYOV",  title:"LAYOV DPS", layoverAirport:"DPS", aircraft:"MAX", crewComposition:"DPS 체류" },
    { month:M, day:19, patternId:"P12", type:"국제선", title:"7C5304", dep:"DPS", arr:"ICN", reportTime:"02:20", arrivalTime:"10:45", releaseTime:"11:25", aircraft:"MAX", blockMinutes:400, crewSet:3, captainGrade:"B", foGrade:"A", crewComposition:`${CREW3} · 3인 편조` },
    off(20),
    rsv(21, "P13"),
    turn(22, "P14", "국내선", "7C907", ["GMP","GMP→PUS→GMP"], "06:40", "10:30", "11:05", "NG", 120),
    off(23),
    off(24),
    { month:M, day:25, patternId:"P15", type:"국제선", title:"7C2107", dep:"ICN", arr:"CXR", reportTime:"19:15", arrivalTime:"00:55+1", releaseTime:"01:35+1", aircraft:"MAX", blockMinutes:320, captainGrade:"B", foGrade:"A", crewComposition:`${CREW2}` },
    { month:M, day:26, patternId:"P15", type:"LAYOV",  title:"LAYOV CXR", layoverAirport:"CXR", aircraft:"MAX", crewComposition:"CXR 체류" },
    { month:M, day:27, patternId:"P15", type:"LAYOV",  title:"LAYOV CXR", layoverAirport:"CXR", aircraft:"MAX", crewComposition:"CXR 체류" },
    { month:M, day:28, patternId:"P15", type:"국제선", title:"7C2108", dep:"CXR", arr:"ICN", reportTime:"00:25", arrivalTime:"09:45", releaseTime:"10:20", aircraft:"MAX", blockMinutes:330, captainGrade:"B", foGrade:"A", crewComposition:`${CREW2}` },
    off(29),
    { month:M, day:30, patternId:"P16", type:"국제선", title:"7C2125", dep:"ICN", arr:"TAG", reportTime:"06:40", arrivalTime:"11:20", releaseTime:"12:00", aircraft:"NG", blockMinutes:280, captainGrade:"B", foGrade:"A", crewComposition:CREW2 },
  ];
}

// 편조에서 특정 포지션 제거 (등록자 본인 제외용)
// e.g. "PIC B · FO B · 객실 4" + "CAPTAIN" → "FO B · 객실 4"
// e.g. "강경태(Capt), 이민혁(FO), 최원준(OBSP)" + "FO" → "강경태(Capt), 최원준(OBSP)"
function buildCrewPublic(crewComposition, ownerRole) {
  if (!crewComposition) return null;
  const isCapt = ownerRole && ownerRole.startsWith("CAPTAIN");
  // 이름 포함 형식 (쉼표 구분)
  if (crewComposition.includes("(Capt)") || crewComposition.includes("(FO)")) {
    const parts = crewComposition.split(",").map(p => p.trim());
    const filtered = isCapt
      ? parts.filter(p => !p.includes("(Capt)"))
      : parts.filter(p => {
          // FO 제거: 첫 번째 (FO) 항목만 제거
          const foIdx = parts.findIndex(x => x.includes("(FO)"));
          return !(p.includes("(FO)") && parts.indexOf(p) === foIdx);
        });
    return filtered.join(", ");
  }
  // 등급 형식 (· 구분): "PIC B · FO B · 객실 4"
  const parts = crewComposition.split("·").map(p => p.trim());
  const filtered = isCapt
    ? parts.filter(p => !p.startsWith("PIC"))
    : parts.filter(p => !/^FO\b/.test(p));
  return filtered.join(" · ");
}

/* 저장된 근무표가 데모인지 판정한다.
 *
 * 예전 버전은 시작할 때 데모 근무표(2026-06)를 넣었고, 그게 localStorage 에 저장됐다.
 * 1.2.1 에서 주입은 멈췄지만, 안드로이드는 앱을 지웠다 다시 깔아도 자동 백업
 * (allowBackup)으로 예전 localStorage 를 되살린다 — 데모 근무표와 로그인 세션까지.
 * 그래서 새로 깐 폰에서 로그인 화면 없이 6월 가짜 근무표가 떴다(2026-10-06).
 *
 * 데모와 정확히 같을 때만 데모로 본다. 실제 근무표를 데모로 잘못 보고 지우면 그 사람의
 * 스케줄이 사라진다 — 그쪽이 훨씬 나쁘다. 그래서 '전부 2026-06 이고, 모든 항목이 데모에
 * 있는 (일·유형·제목) 이며, 개수도 데모와 같은' 경우로 좁힌다. 심사자 계정에 심은
 * 근무표는 9월이라 여기 걸리지 않는다. */
let _demoRosterKeys = null;
function isDemoRoster(schedules) {
  if (!Array.isArray(schedules) || !schedules.length) return false;
  if (!_demoRosterKeys) {
    _demoRosterKeys = new Set(createMockSchedules().map(e => `${e.month}|${e.day}|${e.type}|${e.title}`));
  }
  if (schedules.length !== _demoRosterKeys.size) return false;
  return schedules.every(e => _demoRosterKeys.has(`${e?.month}|${e?.day}|${e?.type}|${e?.title}`));
}

function createMockPosts() {
  return [
    { id:"P-001", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_B", ownerNick:"BlueSky*", ownerRating:4.8, ownerBase:"GMP",
      offered:{ patternName:"6/25-28 CXR 패턴", days:[25,26,27,28], summary:"ICN-CXR · 2박 · CXR-ICN", type:"국제선", aircraft:"NG", edto:false, cat3:true, flightMinutes:790, region:"SEA",
        reportTime:"19:15", releaseTime:"10:20",
        crewPublic:"강민준(Capt), 이서연(OBSP), 박지우(PUR), 최은지(JC1), 정수아(FA), 한가람(FA)" },
      wanted:{ types:["OFF","국내선"], dateFlex:"any", time:["AM"], excludedAirports:["CXR","BKI"], memo:"국내선 또는 OFF 희망" },
      deadlineDay:25, watchers:3, postedHoursAgo:2 },
    { id:"P-002", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_B", ownerNick:"SkyHopper*", ownerRating:4.5, ownerBase:"GMP",
      offered:{ patternName:"6/13 7C1551 (오후)", days:[13], summary:"GMP-CJU · 오후", type:"국내선", aircraft:"NG", edto:false, cat3:false, flightMinutes:65, region:"DOMESTIC",
        reportTime:"15:30", releaseTime:"17:05",
        crewPublic:"김도현(Capt), 윤미래(PUR), 송하늘(FA), 오지은(FA)" },
      wanted:{ types:["OFF"], dateFlex:"sameDay", time:[], excludedAirports:[], memo:"같은 날 OFF 절실" },
      deadlineDay:13, watchers:7, postedHoursAgo:5 },
    { id:"P-003", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_B", ownerNick:"NightOwl*", ownerRating:4.2, ownerBase:"PUS",
      offered:{ patternName:"6/10-12 GUM 패턴 (EDTO)", days:[10,11,12], summary:"ICN-GUM · 1박 · GUM-ICN", type:"국제선", aircraft:"MAX", edto:true, cat3:false, flightMinutes:570, region:"PACIFIC",
        reportTime:"19:10", releaseTime:"09:20",
        crewPublic:"박현우(Capt), 임소연(OBSP), 조혜정(PUR), 안기옥(JC1), 양효정(FA), 김나래(FA)" },
      wanted:{ types:["국내선"], dateFlex:"sameMonth", time:["AM"], excludedAirports:[], memo:"오전 국내선 희망" },
      deadlineDay:10, watchers:2, postedHoursAgo:18 },
    { id:"P-004", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_B", ownerNick:"DayDreamer*", ownerRating:4.9, ownerBase:"GMP",
      offered:{ patternName:"6/18 OFF", days:[18], summary:"OFF 1일", type:"OFF", aircraft:null, edto:false, cat3:false, flightMinutes:0, region:null,
        reportTime:null, releaseTime:null, crewPublic:null },
      wanted:{ types:["RSV","STBY"], dateFlex:"sameDay", time:[], excludedAirports:[], memo:"OFF 양도 · RSV/STBY 가능" },
      deadlineDay:18, watchers:5, postedHoursAgo:30 },
    { id:"P-005", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_B", ownerNick:"MorningFly*", ownerRating:4.1, ownerBase:"GMP",
      offered:{ patternName:"6/21 RSV", days:[21], summary:"RSV 1일", type:"RSV", aircraft:null, edto:false, cat3:false, flightMinutes:0, region:null,
        reportTime:"12:00", releaseTime:"20:00", crewPublic:null },
      wanted:{ types:["OFF"], dateFlex:"sameDay", time:[], excludedAirports:[], memo:"OFF 희망" },
      deadlineDay:21, watchers:1, postedHoursAgo:50 },
    { id:"P-006", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_B", ownerNick:"WindRider*", ownerRating:4.7, ownerBase:"GMP",
      offered:{ patternName:"6/4 RSV", days:[4], summary:"RSV 1일", type:"RSV", aircraft:null, edto:false, cat3:false, flightMinutes:0, region:null,
        reportTime:"09:00", releaseTime:"17:00", crewPublic:null },
      wanted:{ types:["비행(전체)"], dateFlex:"sameDay", time:["AM"], excludedAirports:[], memo:"오전 비행 환영" },
      deadlineDay:4, watchers:2, postedHoursAgo:12 },
    // 기장 글 (필터링 테스트용)
    { id:"P-007", airline:"JEJU", crewType:"PILOT", ownerRole:"CAPTAIN_B", ownerNick:"CaptainK*", ownerRating:4.9, ownerBase:"GMP",
      offered:{ patternName:"6/25 CXR", days:[25,26,27,28], summary:"ICN-CXR", type:"국제선", aircraft:"NG", edto:false, cat3:true, flightMinutes:790, region:"SEA",
        reportTime:"19:15", releaseTime:"10:20",
        crewPublic:"이민혁(FO), 최원준(OBSP), 조혜정(PUR), 안기옥(JC1), 양효정(FA), 김나래(FA)" },
      wanted:{ types:["OFF"], dateFlex:"any", time:[], excludedAirports:[], memo:"OFF 희망" },
      deadlineDay:25, watchers:1, postedHoursAgo:1 },
    { id:"P-008", airline:"JEJU", crewType:"PILOT", ownerRole:"FO_A", ownerNick:"AceFlyer*", ownerRating:5.0, ownerBase:"GMP",
      offered:{ patternName:"6/21 RSV", days:[21], summary:"RSV 1일", type:"RSV", aircraft:null, edto:false, cat3:false, flightMinutes:0, region:null,
        reportTime:"12:00", releaseTime:"20:00", crewPublic:null },
      wanted:{ types:["OFF"], dateFlex:"sameDay", time:[], excludedAirports:[], memo:"" },
      deadlineDay:21, watchers:1, postedHoursAgo:6 },
    // 객실 승무원 글
    { id:"C-001", airline:"JEJU", crewType:"CABIN", ownerRole:"CC", ownerNick:"CabinStar*", ownerRating:4.7, ownerBase:"GMP",
      offered:{ patternName:"6/25-27 NRT 패턴", days:[25,26,27], summary:"ICN-NRT · 1박 · NRT-ICN", type:"국제선", aircraft:null, edto:false, cat3:false, flightMinutes:280, region:"NE",
        reportTime:"17:30", releaseTime:"11:10", crewPublic:null },
      wanted:{ types:["OFF"], dateFlex:"sameMonth", time:[], excludedAirports:[], memo:"OFF 주시면 감사합니다" },
      deadlineDay:25, watchers:4, postedHoursAgo:3 },
    { id:"C-002", airline:"JEJU", crewType:"CABIN", ownerRole:"PS", ownerNick:"PurserMin*", ownerRating:4.9, ownerBase:"GMP",
      offered:{ patternName:"6/18 OFF", days:[18], summary:"OFF 1일", type:"OFF", aircraft:null, edto:false, cat3:false, flightMinutes:0, region:null,
        reportTime:null, releaseTime:null, crewPublic:null },
      wanted:{ types:["국내선","국제선"], dateFlex:"sameDay", time:["AM"], excludedAirports:[], memo:"오전 비행 원합니다" },
      deadlineDay:18, watchers:6, postedHoursAgo:8 },
    { id:"C-003", airline:"JEJU", crewType:"CABIN", ownerRole:"CC", ownerNick:"JerrySky*", ownerRating:4.3, ownerBase:"GMP",
      offered:{ patternName:"6/21 RSV", days:[21], summary:"RSV 1일", type:"RSV", aircraft:null, edto:false, cat3:false, flightMinutes:0, region:null,
        reportTime:"09:00", releaseTime:"17:00", crewPublic:null },
      wanted:{ types:["OFF"], dateFlex:"sameDay", time:[], excludedAirports:[], memo:"" },
      deadlineDay:21, watchers:2, postedHoursAgo:14 },
    { id:"C-004", airline:"JEJU", crewType:"CABIN", ownerRole:"AP", ownerNick:"SunnyAP*", ownerRating:4.6, ownerBase:"PUS",
      offered:{ patternName:"6/13 GMP-CJU 국내선", days:[13], summary:"GMP-CJU · 오후", type:"국내선", aircraft:null, edto:false, cat3:false, flightMinutes:65, region:"DOMESTIC",
        reportTime:"14:00", releaseTime:"16:00", crewPublic:null },
      wanted:{ types:["OFF","RSV"], dateFlex:"any", time:[], excludedAirports:[], memo:"GMP 베이스 글 우선" },
      deadlineDay:13, watchers:3, postedHoursAgo:20 },
    { id:"C-005", airline:"JEJU", crewType:"CABIN", ownerRole:"CC", ownerNick:"MoonFlight*", ownerRating:4.5, ownerBase:"GMP",
      offered:{ patternName:"6/10-12 BKI 패턴", days:[10,11,12], summary:"ICN-BKI · 1박 · BKI-ICN", type:"국제선", aircraft:null, edto:false, cat3:false, flightMinutes:570, region:"SEA",
        reportTime:"19:00", releaseTime:"09:30", crewPublic:null },
      wanted:{ types:["OFF","국내선"], dateFlex:"any", time:[], excludedAirports:[], memo:"국내선 또는 OFF 환영" },
      deadlineDay:10, watchers:5, postedHoursAgo:36 },
  ];
}

function createMockRequests() {
  return {
    sent: [
      { id:"R-001", postTitle:"6/25-28 CXR 패턴", postOwnerRole:"FO_B", aircraft:"NG", quals:"EDTO / CAT III",
        status:"요청 대기", stage:1, sentAgo:"2시간 전", base:"GMP", nickname:"BlueSky*" },
      { id:"R-002", postTitle:"6/18 OFF", postOwnerRole:"FO_B", aircraft:"NG", quals:"일반",
        status:"요청 대기", stage:2, sentAgo:"6시간 전", base:"GMP", nickname:"DayDreamer*" },
      { id:"R-003", postTitle:"6/13 7C1551", postOwnerRole:"FO_B", aircraft:"NG", quals:"일반",
        status:"상호 수락 — 회사 상신 필요", stage:3, sentAgo:"1일 전", base:"GMP", nickname:"SkyHopper*" },
    ],
    received: [
      { id:"R-101", postTitle:"내 6/4 RSV → 오전 비행", requesterRole:"FO_B", aircraft:"NG", quals:"EDTO",
        status:"응답 대기", stage:1, sentAgo:"30분 전", base:"GMP", nickname:"WindRider*" },
      { id:"R-102", postTitle:"내 6/19 7C1407 → OFF", requesterRole:"FO_B", aircraft:"MAX", quals:"EDTO / CAT III",
        status:"상호 수락 — 회사 상신 필요", stage:3, sentAgo:"3시간 전", base:"PUS", nickname:"DayDreamer*" },
    ],
  };
}

// 듀티스왑 사용법 영상 주소. 비어 있으면 사용 안내 공지에 영상 버튼이 안 나온다.
const GUIDE_VIDEO_URL = "https://youtu.be/-qFqoybsZN4";

function createMockAlerts() {
  const alerts = [
    { id:"confirm", kind:"announce", title:"⚠️ 스왑은 회사 승인으로 확정됩니다", date:"2026.09.05",
      body:"이 앱은 조건이 맞는 상대를 찾고 서로 확인하는 단계까지를 돕습니다. 앱에서 상호 수락했다고 근무가 바뀌지는 않습니다.\n\n· 실제 스케줄 변경은 회사 시스템(J-CREW) 신청과 승인으로만 확정됩니다.\n· 앱의 상호 수락은 두 사람의 의사 확인일 뿐, 회사 승인이 아닙니다.\n· 규정 자동 확인은 보조 기능입니다. 원본 일정과 최신 회사 규정을 함께 확인해주세요.",
      time:"공지" },
    { id:"guide", kind:"announce", title:"📢 듀티스왑 사용 안내", date:"2026.08.03",
      body:"1. 내 근무 확인\nCrewConnex에 로그인해 스케줄을 불러오면 달력에서 근무와 세부 일정을 확인할 수 있습니다.\n\n2. 올라온 스왑글 확인하기\n편명·공항·날짜 키워드로 찾거나 모든 스케줄을 볼 수 있습니다. 앱을 열면 첫 화면에 최신 글부터 나옵니다. 글을 누르면 쇼업 시간과 비행 일정을 자세히 확인할 수 있습니다. 친구가 올린 글은 실명으로 표시됩니다.\n\n3. 내 스왑 올리기\n내가 바꾸고 싶은 근무와 원하는 조건을 선택해 등록합니다. 등록한 글은 첫 화면의 ‘내가 올린 글’에서 수정·취소·삭제할 수 있고, 날짜가 지난 글은 목록에서 자동으로 정리됩니다.\n\n4. 요청과 의향 묻기\n정식 요청은 내 근무를 제안해 교환을 요청하는 기능입니다. 의향 묻기는 크레딧 없이 상대방의 교환 의사부터 확인하는 기능입니다.\n\n5. 요청 확인\n‘요청’ 메뉴에서 받은 요청과 보낸 요청을 확인합니다. 필요한 경우 서로의 달력을 비교해 교환할 일정을 선택할 수 있습니다.\n\n6. 규정 및 개인정보\n앱이 휴식시간과 스왑 규정을 확인하며, 교환할 수 없는 일정은 사유와 함께 알려줍니다. 실명·사번·연락처는 상호 수락 후에만 공개됩니다(친구 사이에는 실명이 처음부터 표시됩니다).\n\n7. 최종 변경\n상호 수락 후 실제 스케줄 변경은 회사 시스템을 통해 최종 신청해야 합니다.\n\n8. ⭐ 즐겨찾기 알림받기\n원하는 조건을 저장하면 앱을 열지 않아도 새 글 알림을 받을 수 있습니다. 무료입니다.\n\n9. 👥 친구 스케줄\n「👥 친구」 탭에서 서로 수락한 친구와 전체 스케줄을 공유하고, 친구 스케줄에서 바로 스왑을 요청할 수 있습니다.\n\n10. 🚨 급구 쿠폰\n마감이 급한 스왑을 급구로 올리면 조건이 맞는 승무원에게 바로 알림이 갑니다. 쿠폰은 매달 1장 무료로 지급됩니다.\n\n11. 🏨 레이오버 호텔\n내 근무 화면에서 공항별 호텔의 셔틀·식사·편의 정보를 볼 수 있습니다. 달력에서 레이오버 근무를 누르면 그 공항의 호텔을 바로 열 수 있습니다.",
      time:"공지" },
    { id:"qna", kind:"announce", title:"❓ 자주 묻는 질문", date:"2026.08.21",
      body:"Q1. 스왑 올리기, 의향 묻기, 요청하기는 어떻게 다른가요?\n· 스왑 올리기: 바꾸고 싶은 내 근무를 게시하는 기능\n· 의향 묻기: 크레딧 없이 상대방의 교환 의사를 먼저 확인하는 기능\n· 요청하기: 크레딧을 사용해 정식으로 근무교환을 제안하는 기능\n\nQ2. 스왑을 요청하면 내 스케줄이 모두 공개되나요?\n같은 날짜의 근무를 1:1로 교환할 때는 제안한 근무만 보입니다.\n다만 날짜가 맞지 않거나 상대가 받을 근무를 직접 골라야 할 때는 그달의 내 스케줄이 공개됩니다. 공개하고 싶지 않은 날짜는 '내 스케줄 숨기기'로 설정할 수 있습니다.\n\nQ3. 실명, 사번, 연락처는 언제 공개되나요?\n서로 스왑을 수락한 후 공개됩니다. 그전에는 닉네임, 베이스, 직책만 표시됩니다.\n친구로 연결된 경우에는 실명이 보입니다. 공개된 정보는 회사 스왑 진행 목적으로만 사용해야 합니다.\n\nQ4. 규정 경고가 뜨면 스왑을 요청할 수 없나요?\n항목에 따라 다릅니다.\n휴식시간, 모기지 휴무, 포지션·등급, OFF 맞교환(양쪽 OFF 수가 줄지 않아야 함), 신청 마감, 스왑 횟수(객실)에 맞지 않으면 해당 날짜와 사유가 표시되고 요청이 제한됩니다.\n자격 유지를 위해 배정된 비행과 훈련은 교환할 수 없습니다.\n공휴일·특수공항처럼 확인이 필요한 항목은 경고만 표시되며 진행할 수 있습니다.\n단, 최종 진행 전에는 반드시 회사 규정을 다시 확인해주세요.\n\nQ5. 요청이나 의향을 거절하면 상대에게 어떻게 표시되나요?\n일반 거절은 '개인 사정으로 진행이 어렵다'고 안내됩니다.\n규정상 불가능한 경우에는 문제가 되는 날짜와 규정 사유가 전달됩니다.\n\nQ6. 서로 수락하면 스왑이 완료되나요?\n아니요. 상호 수락 후 회사 시스템에서 별도로 승인을 받아야 합니다.\n일반 스왑은 글을 올린 사람이, 친구 스케줄에서 요청한 스왑은 요청한 사람이 회사에 신청합니다.\n\nQ7. 무료 크레딧은 어떻게 사용하나요?\n스왑 글 등록과 정식 요청에 각각 1크레딧이 사용되며, 의향 묻기는 크레딧 없이 할 수 있습니다.\n매월 3크레딧이 제공되고 이월되지는 않습니다. 현재는 모든 기능이 무료로 운영되어 크레딧도 무제한 사용할 수 있습니다.\n\nQ8. 취소하거나 마감되면 크레딧이 돌아오나요?\n진행 전 글을 취소하면 등록에 사용한 크레딧이 최대 3개 한도 내에서 복원됩니다.\n매칭 없이 마감되면 50%가 자동 환급됩니다.\n\nQ9. 즐겨찾기 알림받기는 무엇인가요?\n원하는 조건(공항·근무 유형·박수)을 저장해 두면, 조건에 맞는 새 스왑 글이 올라올 때 푸시 알림으로 알려드립니다. 무료입니다.\n\nQ10. 앱을 닫아도 즐겨찾기 알림을 받을 수 있나요?\n네. 알림 권한을 켜고 '⭐ 즐겨찾기 알림받기'에 조건을 저장하면 앱을 닫아도 알림이 옵니다.\n단, 휴대폰 설정이나 네트워크 상태에 따라 알림이 지연될 수 있습니다.\n\nQ11. 스왑 횟수에 제한이 있나요?\n객실승무원은 상호 수락된 스왑을 기준으로 월 2회, 연 12회까지 가능합니다. 한도 초과 시 요청이 제한됩니다.\n운항승무원은 현재 별도의 횟수 제한이 없습니다.\n\nQ12. 달력의 👀, ⚠️는 무슨 뜻인가요?\n· 👀 숫자: 해당 날짜에 등록된 스왑 글 수\n· ⚠️: 근무 규정상 주의가 필요한 날짜\n실제 교환 가능 여부는 요청 단계에서 다시 확인됩니다.\n\nQ13. 휴대폰을 바꾸거나 앱을 삭제해도 정보가 남나요?\n네. 같은 계정으로 로그인하면 스케줄, 프로필, 스왑 내역, 크레딧 등이 복원됩니다.\nCrewConnex에서 불러온 근무표도 다른 기기와 동기화됩니다. 단, 회원 탈퇴 시에는 정보가 삭제됩니다.\n\nQ14. 편조구성원은 언제 확인할 수 있나요?\n스왑을 서로 수락한 후 확인할 수 있습니다.\n'나만의 편조 알림'에 최대 2명을 등록하면 같은 편조가 되는 경우 미리 안내받을 수 있습니다.\n단, 편조가 미정이거나 정보가 없는 근무는 표시되지 않을 수 있습니다.\n\nQ15. 표시된 편조구성원이 실제와 다를 수도 있나요?\n네. 스왑 글 등록 또는 요청 당시의 정보를 기준으로 표시되기 때문에 이후 변경될 수 있습니다.\n스왑 전 회사 시스템에서 최신 편조를 확인해주세요.\n\nQ16. 급구는 무엇인가요?\n마감이 임박한 스왑을 빠르게 구하는 기능입니다. 조건이 맞는 승무원에게 즉시 알림이 발송되며, 등록 시 쿠폰 1장이 사용됩니다.\n무료 쿠폰은 매월 지급되고 이월되지 않습니다.\n\nQ17. 급구에 응하면 어떤 보상을 받나요?\n회사 상신이 완료되면 급구 쿠폰 0.5장을 받습니다.\n급구를 두 번 도와주면 쿠폰 1장으로 내 급구 글을 올릴 수 있습니다.\n\nQ18. 급구가 매칭되지 않으면 쿠폰은 어떻게 되나요?\n마감일까지 매칭되지 않으면 쿠폰 1장이 복구됩니다.\n단, 마감 전 직접 취소하면 복구되지 않습니다.\n\nQ19. 지금 무료로 이용할 수 있는 기능은 무엇인가요?\n모든 기능이 무료입니다. 즐겨찾기 알림받기와 무제한 크레딧도 자유롭게 이용할 수 있습니다.\n급구 쿠폰은 매월 1장씩 지급되며, 구매 버튼은 표시되지 않습니다.\n\nQ20. '나만의 편조 알림'은 무엇인가요?\n같은 편조가 되는지 미리 확인하고 싶은 사람을 최대 2명까지 등록하는 무료 기능입니다.\n해당 인원과 같은 편조가 되는 스왑에는 🔔 표시가 뜨고, 최종 진행 전 확인창으로 알려줍니다.\n등록한 이름은 다른 사람에게 공개되지 않으며, '내 근무' 화면에서 관리할 수 있습니다.\n\nQ21. 친구 스케줄은 무엇인가요?\n서로 친구를 수락하면 근무표를 공유하고 비교할 수 있는 기능입니다.\n'👥 친구' 탭에서 실명이나 사번을 정확히 입력해 검색하고 신청할 수 있으며, 최대 50명까지 친구로 등록할 수 있습니다.\n한 화면에서 최대 5명의 스케줄을 비교할 수 있고, 편명·구간·시간은 공유되지만 편조구성원은 공개되지 않습니다.\n\nQ22. 친구 스케줄에서 바로 스왑을 요청할 수 있나요?\n네. 친구의 근무와 내 근무를 선택해 바로 요청할 수 있습니다. 연박 근무는 패턴 단위로 선택됩니다.\nOFF는 양쪽의 개수가 줄지 않는 조건에서 교환할 수 있으며, 휴가·훈련·지상근무는 제외됩니다.\n일반 스왑과 동일한 규정이 적용되고, 상호 수락 후에는 요청한 사람이 회사에 신청합니다.\n\nQ23. '친구가 내 스케줄 보고 스왑 요청 허용'은 무엇인가요?\n친구가 내 스케줄을 보고, 게시판에 올리지 않은 근무에도 스왑을 요청할 수 있도록 하는 설정입니다.\n설정을 꺼도 친구는 내 스케줄을 볼 수 있으며, 내가 직접 올린 스왑 글에는 계속 요청할 수 있습니다.\n\nQ24. 레이오버 호텔 정보는 어디서 보나요?\n'내 근무' 화면의 '🏨 레이오버 호텔'에서 공항을 고르면 됩니다. 로그인한 사용자만 볼 수 있습니다.\n한 번 불러온 정보는 휴대폰에 저장되어 인터넷이 안 될 때도 볼 수 있습니다.\n공항마다 최종 수정일이 표시되며, 이후 바뀐 내용이 있을 수 있으니 지점이나 호텔에 확인해주세요.",
      time:"공지" },
  ];
  // 사용 안내는 영상으로 대신한다(2026-12-04 Kay) — 영상이 나오면 GUIDE_VIDEO_URL 에 주소만 넣는다.
  const guide = alerts.find(item => item.id === "guide");
  if (guide && GUIDE_VIDEO_URL) guide.videoUrl = GUIDE_VIDEO_URL;
  // 본문은 위에 확정본으로 둔다. 예전에는 여기서 .replace()로 문구를 덧칠했는데,
  // 찾는 문자열에 뒤 항목까지 딸려 들어가 Q16 이후가 통째로 지워진 적이 있다.
  const qna = alerts.find(item => item.id === "qna");
  if (qna) qna.date = "2026.12.20";
  const whatsNewAnnouncement = window.CrewSwapReleaseNotice?.whatsNewAnnouncement();
  if (whatsNewAnnouncement) alerts.unshift(whatsNewAnnouncement);
  // 「듀티스왑 모든 기능 무료」 공지는 What's New 와 겹쳐 공지함에서 뺐다(2026-12-04 Kay).
  return alerts;
}

function createMockSavedSearches() {
  return []; // 실제 저장검색은 사용자가 직접 추가
}

/* ====== 4. 유틸 ====== */
const $  = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => Array.from(root.querySelectorAll(sel));

const SERVICE_LINKS = Object.freeze({
  privacy: "https://rufnekcrew.com/crewswap/privacy",
  terms: "https://rufnekcrew.com/crewswap/terms",
  contact: "mailto:info@rufnekcrew.com?subject=듀티스왑%20문의",
});

function isNativeApp() {
  return !!window.Capacitor?.isNativePlatform?.();
}

async function openServiceLink(kind) {
  const url = SERVICE_LINKS[kind];
  if (!url) return;

  try {
    if (kind === "contact") {
      if (isNativeApp() && window.Capacitor?.Plugins?.AppLauncher) {
        await window.Capacitor.Plugins.AppLauncher.openUrl({ url });
      } else {
        window.location.href = url;
      }
      return;
    }

    if (isNativeApp() && window.Capacitor?.Plugins?.Browser) {
      await window.Capacitor.Plugins.Browser.open({ url });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  } catch (error) {
    if (kind === "contact") {
      try { await navigator.clipboard.writeText("info@rufnekcrew.com"); } catch (_) {}
      showToast("메일 앱을 열 수 없어 문의 주소를 복사했습니다: info@rufnekcrew.com");
      return;
    }
    showToast("페이지를 열 수 없습니다. 잠시 후 다시 시도해주세요.");
  }
}


// iOS 핀치 줌 차단 (확대 시 하단 고정바가 떠버리는 문제 방지)
["gesturestart", "gesturechange", "gestureend"].forEach(evt =>
  document.addEventListener(evt, e => e.preventDefault(), { passive: false })
);
// 더블탭 줌 차단 — "같은 자리에서 빠른 두번째 탭"만 막음
// (다른 칩을 빠르게 연속 탭하는 건 거리가 멀어서 안 막힘 → 칩 선택 정상)
let _lastTapInfo = { t: 0, x: 0, y: 0 };
document.addEventListener("touchend", e => {
  const tch = e.changedTouches && e.changedTouches[0];
  if (!tch) return;
  const now = Date.now();
  const dt = now - _lastTapInfo.t;
  const dist = Math.hypot(tch.clientX - _lastTapInfo.x, tch.clientY - _lastTapInfo.y);
  if (dt > 0 && dt < 320 && dist < 40) e.preventDefault(); // 더블탭 줌 제스처
  _lastTapInfo = { t: now, x: tch.clientX, y: tch.clientY };
}, { passive: false });

// 공항 코드 입력 — 쉼표/공백 어느 쪽으로 구분해도 인식 (예: "CXR BKI" 또는 "CXR, BKI")
function parseAirportList(str) {
  return (str || "").split(/[,\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[ch]);
}

function showToast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("is-visible");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => t.classList.remove("is-visible"), 2800);
}

function dayToDate(day, month) {
  return new Date(`${month || state.currentMonth}-${String(day).padStart(2,"0")}T00:00:00`);
}
// 스케줄 객체의 월 숫자 (크로스월 표시용) — s.month "2026-06" → 6
function schedMonthNum(s) {
  return parseInt((s && s.month || state.currentMonth).split("-")[1], 10);
}
// 글의 마감 기준 월 — deadlineMonth 우선, 없으면 패턴 제목("7/7~9")에서 추출, 그래도 없으면 현재월
function postDeadlineMonth(post) {
  if (post && post.deadlineMonth) return post.deadlineMonth;
  const name = post && post.offered && post.offered.patternName || "";
  const m = /^\s*(\d{1,2})\//.exec(name);
  if (m) {
    const yr = (state.currentMonth || "2026-01").split("-")[0];
    return `${yr}-${String(parseInt(m[1], 10)).padStart(2, "0")}`;
  }
  return state.currentMonth;
}
// 스케줄의 월이 현재 보고있는 달과 일치하는지
function scheduleInCurrentMonth(s) {
  return (s.month || state.currentMonth) === state.currentMonth;
}
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function weekdayOf(day) { return dayToDate(day).getDay(); } // 0=일,6=토
function isWeekend(day) { const w = weekdayOf(day); return w === 0 || w === 6; }
function isHoliday(day) { return HOLIDAYS.has(ymd(dayToDate(day))); }
function isBusinessDay(date) {
  const d = date.getDay();
  if (d === 0 || d === 6) return false;
  return !HOLIDAYS.has(ymd(date));
}
function addBusinessDays(start, n) {
  const d = new Date(start);
  let remaining = Math.abs(n);
  const dir = n >= 0 ? 1 : -1;
  while (remaining > 0) {
    d.setDate(d.getDate() + dir);
    if (isBusinessDay(d)) remaining--;
  }
  return d;
}

function parseTimeOfDay(reportTime) {
  if (!reportTime || !/^\d/.test(reportTime)) return null;
  const h = parseInt(reportTime.split(":")[0], 10);
  if (h < 10) return "AM";
  if (h < 18) return "PM";
  return "NIGHT";
}

// BLH (Block Hours · 실제 비행시간) — CrewConnex의 진짜 승무시간
function flightMinutesOf(s) {
  // BLH 데이터가 있으면 그것을 사용 (정확)
  if (typeof s.blockMinutes === "number") return s.blockMinutes;
  // BLH 없으면 0 (재추출 필요)
  return 0;
}

// 근무시간 (report→release) — 11h/24h 룰 등 별도 계산용
function dutyMinutesOf(s) {
  // 출두가 전날 밤인 복귀편 — 전날 출두 시각에서 하루를 빼고 센다.
  const rel = s.releaseTime || s.releaseEst;   // 외지 도착편은 체크아웃이 비어 추정값을 쓴다
  if (!s.reportTime && s.reportPrevDay && rel) {
    const pm = absMinAt(0, s.reportPrevDay), rm = absMinAt(1, rel);
    return pm == null || rm == null ? 0 : Math.max(0, rm - pm);
  }
  if (!s.reportTime || !rel || !/^\d/.test(s.reportTime)) return 0;
  const parseMin = (t) => {
    const m = /^(\d{1,2}):(\d{2})(\+1)?$/.exec(t);
    if (!m) return null;
    return parseInt(m[1],10)*60 + parseInt(m[2],10) + (m[3] ? 24*60 : 0);
  };
  const a = parseMin(s.reportTime), b = parseMin(rel);
  if (a == null || b == null) return 0;
  return Math.max(0, b - a);
}

/* ====== 비행 전후 휴식시간 검증 ======
 * 계획 단계 기준: 실제 비행시각 대신 C/I(reportTime)·STA(arrivalTime)·C/O(releaseTime)로 산정.
 * 새로 받는 근무 블록의 직전/직후 날짜에 내 근무가 남아 있을 때, 그 사이 휴식이
 * 최소 기준을 만족하는지 검사한다.
 *
 * - 운항(PILOT): FOM 비행근무시간 제한 가 — 직전 근무 C/O → 새 근무 C/I 간격이 직전 FDT 기준 휴식 이상.
 * - 객실(CABIN): 회사 SKD Swap 산정기준 — 직전 STA(도착) → 새 근무 C/I(출두) 간격.
 *     도착공항 ICN이면 12h00(인천-김포 셔틀 40분 포함), 그 외(GMP/PUS 등) 11h20.
 *     (Rest 10h 포함값. 객실 FOM상 비행근무 14h 초과 시 휴식 14h → +4h 가산) */

/* [운항] 휴식은 체크아웃 시각부터 바로 세지 않는다.
 *
 * 편조가 스왑을 볼 때 체크아웃에 **1시간 40분**을 더한 시각부터 휴식을 센다(Kay가 편조에
 * 확인). 1시간은 집까지 이동, 40분은 지연 여유다. 체크아웃 자체는 CrewConnex 가 이미
 * 계산해서 준다 — 인천은 램프인 +1시간, 김포는 램프인 +20분.
 *
 *   예) 램프인 13:35 국제선 → 체크아웃 14:35 → 휴식 시작 16:15
 *
 * 이 범퍼가 없으면 앱이 편조보다 느슨해진다. 앱은 통과시켰는데 회사에서 반려되는 쪽이
 * 가장 나쁘다 — 사용자는 앱을 믿고 상대와 약속까지 끝낸 뒤에 되돌려야 한다. */
const REST_START_BUMPER_MIN = window.CrewSwapRestWindow.REST_START_BUMPER_MIN;

// [운항] 비행근무시간(분) → 최소 휴식(분). FOM 비행근무시간 제한 가 표.
function minRestMinForFDT(fdtMin) {
  const h = fdtMin / 60;
  if (h < 8)  return 600;   // 10h
  if (h < 9)  return 660;   // 11h
  if (h < 10) return 720;   // 12h
  if (h < 11) return 780;   // 13h
  if (h < 12) return 840;   // 14h
  if (h < 13) return 900;   // 15h
  if (h < 14) return 960;   // 16h
  if (h < 15) return 1020;  // 17h
  if (h < 16) return 1080;  // 18h
  if (h < 17) return 1200;  // 20h
  if (h < 18) return 1320;  // 22h
  if (h < 19) return 1440;  // 24h
  return 1560;              // 26h (19h 이상)
}

// "HH:MM" 또는 "HH:MM+1" → 해당 day 기준 절대 분 (월 내 가정)
function absMinAt(day, t) {
  const m = /^(\d{1,2}):(\d{2})(\+1)?$/.exec((t || "").trim());
  if (!m) return null;
  return day * 1440 + parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + (m[3] ? 1440 : 0);
}

// 해당 날짜에 시각이 있는 '근무'가 있으면 반환, OFF/VAC/무시간이면 null(=휴식으로 간주)
function dutyOnDay(day) {
  const s = state.schedules.find(x => x.day === day && scheduleInCurrentMonth(x));
  if (!s || !s.reportTime || !s.releaseTime || !/^\d/.test(s.reportTime) || !/^\d/.test(s.releaseTime)) return null;
  return s;
}

function fmtDur(min) {
  if (min == null || isNaN(min)) return "-";
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h}시간 ${m}분` : `${h}시간`;
}

// [객실] 직전 근무 도착공항·비행근무시간 → 최소 STA→C/I 필요시간(분). 회사 SKD Swap 산정기준.
function cabinRestReqMin(arrAirport, nextDepAirport, fdtMin, nextType) {
  const previous = {
    arr: arrAirport,
    reportTime: "00:00",
    releaseTime: fdtMin ? `${String(Math.floor(fdtMin / 60)).padStart(2, "0")}:${String(fdtMin % 60).padStart(2, "0")}` : null,
  };
  const policy = window.CrewSwapCabinPolicy;
  const next = { dep: nextDepAirport, type: nextType };
  // 최소 휴식은 규칙표에서 읽는다 — 숫자를 코드에 박아두면 설정을 고쳐도 반영되지 않는다.
  const minRest = (currentRules()?.restHoursMin || 10) * 60;
  const stdGap = policy?.minimumRestGapMinutes(previous, next, { minRestMinutes: minRest }) ?? minRest;
  return Math.max(minRest, stdGap - (policy?.reportToDepartureMinutes(next) || 0));
}

// offered: { days, reportTime(첫날 C/I), firstDepAirport(첫 출발공항),
//            releaseTime(막날 C/O), lastReport(막날 C/I),
//            lastArrival(막날 STA), lastArrAirport(막날 도착공항) }
// givenAwayDays: 내가 내주는 날짜(이 날들의 내 근무는 사라지므로 인접 검사에서 제외)
// 받은 근무의 실제 달. 휴식 검사는 「지금 달력에서 보는 달」의 날짜로 앞뒤 근무를 찾는데,
// 달력을 10월에 둔 채 11월 요청을 열면 10월 근무와 비교하고 있었다(2026-10-23).
function offeredMonthOf(offered) {
  const key = (offered?.dateKeys || [])[0] || (offered?.daySchedules || [])[0]?.month;
  const m = /^(\d{4}-\d{2})/.exec(String(key || ""));
  return m ? m[1] : state.currentMonth;
}
function inOfferedMonth(offered, fn) {
  const saved = state.currentMonth;
  state.currentMonth = offeredMonthOf(offered);
  try { return fn(); } finally { state.currentMonth = saved; }
}

function restCheckIncoming(offered, givenAwayDays) {
  return inOfferedMonth(offered, () => restCheckIncomingInMonth(offered, givenAwayDays));
}
function restCheckIncomingInMonth(offered, givenAwayDays) {
  if (!offered || !offered.days || !offered.days.length) return { ok: true, issues: [] };
  const days = [...offered.days].sort((a, b) => a - b);
  const firstDay = days[0], lastDay = days[days.length - 1];
  const firstCI = offered.reportTime;
  // 새로 받는 근무에 출두(C/I) 정보가 없으면(OFF/RSV 등) 검사 불가 → 제약 없음
  if (!firstCI || !/^\d/.test(firstCI)) return { ok: true, issues: [], unknown: true };
  const isCabin = state.user.crewType === "CABIN";
  const given = new Set(givenAwayDays || []);
  const issues = [];
  const newCI = absMinAt(firstDay, firstCI);

  // ── 직전 휴식: (firstDay-1)의 내 근무 → 새 근무 첫날 출두(C/I)
  if (!given.has(firstDay - 1)) {
    const prev = dutyOnDay(firstDay - 1);
    if (prev) {
      let gap = null, need = null;
      if (isCabin) {
        // STA(도착) → C/I(출두), 직전 근무 도착공항·FDT 기준
        if (prev.arrivalTime && /^\d/.test(prev.arrivalTime)) {
          gap = newCI - absMinAt(prev.day, prev.arrivalTime);
          need = cabinRestReqMin(prev.arr, offered.firstDepAirport, dutyMinutesOf(prev), offered.type);
        }
      } else {
        // 운항: C/O(퇴근) → C/I(출두), 직전 근무 FDT 기준
        gap = newCI - (absMinAt(prev.day, prev.releaseTime) + REST_START_BUMPER_MIN);
        need = minRestMinForFDT(dutyMinutesOf(prev));
      }
      if (gap != null && !isNaN(gap) && gap < need)
        issues.push({ side: "before", gap, need, label: `${prev.day}일 ${prev.title}` });
    }
  }
  // ── 직후 휴식: 새 근무 막날 → (lastDay+1)의 내 근무 출두(C/I)
  if (!given.has(lastDay + 1)) {
    const next = dutyOnDay(lastDay + 1);
    if (next && next.reportTime && /^\d/.test(next.reportTime)) {
      const nextCI = absMinAt(next.day, next.reportTime);
      let gap = null, need = null;
      if (isCabin) {
        // 새 근무 막날 STA(도착) → 다음 근무 C/I(출두)
        if (offered.lastArrival && /^\d/.test(offered.lastArrival)) {
          const blockFDT = (offered.lastReport && /^\d/.test(offered.lastReport) && offered.releaseTime && /^\d/.test(offered.releaseTime))
            ? Math.max(0, absMinAt(lastDay, offered.releaseTime) - absMinAt(lastDay, offered.lastReport)) : 0;
          gap = nextCI - absMinAt(lastDay, offered.lastArrival);
          need = cabinRestReqMin(offered.lastArrAirport, next.dep, blockFDT, next.type);
        }
      } else {
        // 운항: 새 근무 막날 C/O → 다음 근무 C/I, 막날 FDT 기준
        if (offered.releaseTime && /^\d/.test(offered.releaseTime)) {
          const lastCI = offered.lastReport && /^\d/.test(offered.lastReport) ? offered.lastReport : firstCI;
          // 막날이 출두가 전날 밤인 복귀편이면 전날 출두부터 센다(예전엔 첫날 출두로 계산돼 0이 됐다).
          const lastCIMin = !offered.lastReport && offered.lastReportPrev
            ? absMinAt(lastDay - 1, offered.lastReportPrev) : absMinAt(lastDay, lastCI);
          const blockFDT = Math.max(0, absMinAt(lastDay, offered.releaseTime) - lastCIMin);
          gap = nextCI - (absMinAt(lastDay, offered.releaseTime) + REST_START_BUMPER_MIN);
          need = minRestMinForFDT(blockFDT);
        }
      }
      if (gap != null && !isNaN(gap) && gap < need)
        issues.push({ side: "after", gap, need, label: `${next.day}일 ${next.title}` });
    }
  }
  return { ok: issues.length === 0, issues };
}

// 휴식 검사 결과 → 사용자 메세지 (첫 위반 기준)
function restIssueMessage(rc) {
  if (!rc || rc.ok) return null;
  const i = rc.issues[0];
  const where = i.side === "before" ? "직전" : "직후";
  // 간격이 체크아웃 시각 그대로가 아니라는 점을 밝힌다. 안 밝히면 사용자가 자기 계산과
  // 달라 앱이 틀렸다고 여긴다.
  return `❌ 휴식시간 부족 — ${where} 근무(${i.label}) 기준 ${fmtDur(i.gap)} · 최소 ${fmtDur(i.need)} 필요`
    + `\n(휴식은 체크아웃 ${fmtDur(REST_START_BUMPER_MIN)} 뒤부터 셉니다 — 이동 1시간 + 여유 40분)`;
}

/* ====== 노조 협약(JPUF 단체교섭 협약서) — 모기지 휴식일수 검증 (운항승무원 전용) ======
 * "모기지를 떠난 일수"(오버나이트 LAYOV가 포함된 연속 트립의 총 일수)에 따라
 * 복귀 후 필요한 모기지(집·베이스) 휴식일수가 정해져 있음. 퀵턴(당일 왕복, LAYOV 없음)은 해당 없음.
 * 검사 방향은 직후만: 새 트립 복귀 후 → 다음 LAYOV 트립 출발 전까지 남는 날수가 부족하면 경고. */
function mogijiRestReqDays(tripDays) {
  return window.CrewSwapMogijiPolicy?.requiredRestDays(tripDays) ?? 0;
}

// day 이후(> day) 가장 빠른 "LAYOV 포함 트립"의 시작일 찾기 (현재 달 스케줄 범위 내)
function nextLayoverTripStartAfter(day) {
  const seenPid = new Set();
  let best = null;
  currentMonthSchedules().forEach(s => {
    if (s.day <= day || !s.patternId || seenPid.has(s.patternId)) return;
    seenPid.add(s.patternId);
    const groupDays = connectedPatternDays(s.patternId, s.day);
    const hasLayover = groupDays.some(d => {
      const gs = getSchedule(d);
      return gs && (gs.type === "LAYOV" || gs.type === "ARRIVAL");
    });
    if (!hasLayover) return;
    const start = groupDays[0];
    if (start > day && (best === null || start < best)) best = start;
  });
  return best;
}

// offered: { days, hasLayover }. givenAwayDays: 내가 내주는 날짜(사라지는 근무라 다음 트립 판정에서 제외)
function mogijiRestCheckIncoming(offered, givenAwayDays) {
  return inOfferedMonth(offered, () => mogijiRestCheckIncomingInMonth(offered, givenAwayDays));
}
function mogijiRestCheckIncomingInMonth(offered, givenAwayDays) {
  if (state.user.crewType !== "PILOT") return { ok: true, issues: [] };
  if (!offered || !offered.hasLayover || !offered.days || !offered.days.length) return { ok: true, issues: [] };
  const tripDays = offered.days.length;
  const required = mogijiRestReqDays(tripDays);
  if (required === 0) return { ok: true, issues: [] };
  const lastDay = Math.max(...offered.days);
  const given = new Set(givenAwayDays || []);
  let nextStart = nextLayoverTripStartAfter(lastDay);
  if (nextStart != null && given.has(nextStart)) nextStart = null; // 그 트립도 이번 스왑으로 내가 내주는 근무면 제외
  if (nextStart == null) return { ok: true, issues: [] }; // 이번 달엔 다음 LAYOV 트립 없음 → 판정 불가(제약 없음)
  const available = nextStart - lastDay - 1;
  if (available < required)
    return { ok: false, issues: [{ available, required, nextStart, tripDays }] };
  return { ok: true, issues: [] };
}

function mogijiIssueMessage(rc) {
  if (!rc || rc.ok) return null;
  const i = rc.issues[0];
  return `❌ 모기지 휴식일수 부족 — ${i.tripDays}일 트립 복귀 후 ${i.required}일 필요하나 다음 트립(${i.nextStart}일)까지 ${Math.max(0, i.available)}일뿐 (노조 협약 기준)`;
}

function airportRegion(code) { return AIRPORT_REGION[code] || "OTHER"; }

/* ====== 5. 패턴 / 선택 ====== */
function getSchedule(day) {
  return state.schedules.find(s => s.day === day && scheduleInCurrentMonth(s));
}
function patternDays(pid) {
  return state.schedules.filter(s => s.patternId === pid && scheduleInCurrentMonth(s)).map(s => s.day);
}
function currentMonthSchedules() {
  return state.schedules.filter(scheduleInCurrentMonth);
}

// 데이터가 있는 모든 월 (s.month가 없는 항목은 state.currentMonth로 간주)
function availableMonths() {
  const set = new Set();
  state.schedules.forEach(s => set.add(s.month || state.currentMonth));
  return [...set].sort();
}

// 같은 patternId라도 일자가 떨어져 있으면 별도 패턴 — 클릭한 일자를 포함한
// 연속 구간만 반환. ARRIVAL은 패턴 종단점이며, OFF는 패턴 연결 브릿지로 쓰이지 않음.
function connectedPatternDays(pid, anchorDay) {
  const anchorSched = state.schedules.find(s => s.day === anchorDay && s.patternId === pid && scheduleInCurrentMonth(s));
  // OFF 당일 클릭: 단독 선택
  if (!anchorSched || anchorSched.type === "OFF") return [anchorDay];

  const pidSched = state.schedules
    .filter(s => s.patternId === pid && scheduleInCurrentMonth(s))
    .sort((a, b) => a.day - b.day);
  const allDays = pidSched.map(s => s.day);
  const idx = allDays.indexOf(anchorDay);
  if (idx < 0) return [anchorDay];

  let start = idx, end = idx;
  // 전방 확장: ARRIVAL이 현재 end면 그 이후는 다른 패턴
  while (end < allDays.length - 1 && allDays[end + 1] === allDays[end] + 1) {
    if (pidSched[end].type === "ARRIVAL") break;
    if (pidSched[end + 1].type === "OFF") break;
    end++;
  }
  // 후방 확장: 직전 일이 ARRIVAL이면 이전 패턴의 끝, OFF이면 연결 고리 없음
  while (start > 0 && allDays[start - 1] === allDays[start] - 1) {
    if (pidSched[start - 1].type === "ARRIVAL") break;
    if (pidSched[start - 1].type === "OFF") break;
    start--;
  }
  return allDays.slice(start, end + 1);
}

// selectedDays 키 형식: "YYYY-MM-DD"
function dayKey(day, month) {
  return `${month || state.currentMonth}-${String(day).padStart(2, '0')}`;
}
function parseDayKey(key) {
  return { month: key.slice(0, 7), day: parseInt(key.slice(8), 10) };
}

function refreshScheduleSelectionUi() {
  renderCalendar();
  renderSelection();
  renderRuleCheck();
  syncOfferedSlot();
  renderPendingBar();
}

function resetScheduleSelection(render = true) {
  window.CrewSwapSelectionFlow?.reset(state);
  if (render) refreshScheduleSelectionUi();
}

function beginScheduleSelection(purpose, postId = null, render = false) {
  window.CrewSwapSelectionFlow?.begin(state, purpose, postId);
  if (render) refreshScheduleSelectionUi();
}
function areConsecCalendarDays(k1, k2) {
  return (new Date(k2) - new Date(k1)) === 86400000;
}

// 선택한 날짜들을 독립 패턴 단위로 끊는다. 기본은 연속된 날짜 = 한 글이다.
// 예외는 하나: 전날 비행이 내 베이스로 돌아와 끝났으면(퀵턴) 다음날 비행은 새 글이다.
//   퀵턴 11/20·21·22 → 글 3개 / 부산 레이오버(김포 베이스) 10/15·16·17 → 글 1개
// 근무표의 patternId 는 쓰지 않는다 — 부산을 모두의 베이스로 보는 등 묶음을 잘못 잡아,
// 예전에 자동 묶음을 끄고 날짜 기준으로 바꾼 것이다(1.2.4 에서 다시 써서 레이오버가
// 쪼개졌다, 2026-10-23).
// 등록 시점과 화면 표시가 같은 기준을 쓰도록 여기 한 곳에서만 판단한다.
const SEOUL_BASES = ["GMP", "ICN"];
function myBaseAirports() {
  const base = String(state.user?.base || "").toUpperCase();
  if (!base) return [];
  return SEOUL_BASES.includes(base) ? SEOUL_BASES : [base];
}
function lastArrivalOf(s) {
  const route = String(s?.routeSummary || "").split("→").map(x => x.trim()).filter(Boolean);
  return (route[route.length - 1] || s?.arr || "").toUpperCase();
}
// list·bases 를 넘기면 친구 근무표에도 같은 규칙을 쓴다(친구 스케줄 화면).
function samePatternDayKeys(k1, k2, list = state.schedules, bases = myBaseAirports()) {
  const find = key => {
    const { day, month } = parseDayKey(key);
    return (list || []).find(s => s.day === day && (s.month || state.currentMonth) === month);
  };
  const a = find(k1), b = find(k2);
  if (!a || !b) return true;                  // 근무표에 없는 날은 예전처럼 날짜로만
  const isFlight = s => s.type === "국내선" || s.type === "국제선";
  const isStandby = s => s.type === "RSV" || s.type === "STBY";
  // 이어지는 경우만 묶는다. 나머지(베이스 복귀 다음날, 도착일 다음날, 대기·지상근무와
  // 비행 사이)는 다른 패턴이다 — 날짜만 보던 때는 퀵턴+다음날 RSV 도 한 글이 됐다.
  if (a.type === "LAYOV") return true;                       // 체류 다음날은 이어지는 비행·도착
  if (isStandby(a) && isStandby(b)) return true;              // 연속 RSV·STBY 는 패턴째로
  if (isFlight(a)) {
    if (b.type === "LAYOV" || b.type === "ARRIVAL") return true;
    if (!isFlight(b)) return false;
    if (!bases.length) return true;           // 베이스를 모르면 비행끼리는 예전처럼 묶는다
    return !bases.includes(lastArrivalOf(a)); // 전날 베이스 복귀로 끝났으면 다른 패턴(퀵턴)
  }
  return a.type === b.type && !isFlight(b) && a.type !== "ARRIVAL";  // 같은 종류의 비행 아닌 근무가 이어질 때만
}

function groupConsecutiveDayKeys(dayKeys) {
  const sorted = [...dayKeys].sort();
  if (!sorted.length) return [];
  const groups = [];
  let cur = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (areConsecCalendarDays(sorted[i - 1], sorted[i]) && samePatternDayKeys(sorted[i - 1], sorted[i])) cur.push(sorted[i]);
    else { groups.push(cur); cur = [sorted[i]]; }
  }
  groups.push(cur);
  return groups;
}

// 현재 선택을 독립 패턴 단위로 묶어, 각 그룹의 스케줄 배열로 돌려준다.
function selectedScheduleGroups() {
  return groupConsecutiveDayKeys([...state.selectedDays])
    .map(keys => keys
      .map(key => {
        const { day, month } = parseDayKey(key);
        return state.schedules.find(s => s.day === day && (s.month || state.currentMonth) === month);
      })
      .filter(Boolean))
    .filter(g => g.length);
}


function selectPattern(day) {
  if (!state.selectionPurpose) {
    state.selectionPurpose = state.pendingRequestType || "post";
  }
  let s = getSchedule(day);
  if (!s) {
    // 파싱 데이터가 없는 날(예: 다음 달로 넘어간 직후)도 선택은 가능하게 —
    // 빈 placeholder를 만들어 묶음 등록에 포함시킬 수 있도록 함
    s = { month: state.currentMonth, day, patternId: null, type: "UNKNOWN", title: "미정 (데이터 없음)" };
    state.schedules.push(s);
  }
  // 지난 근무도 선택해 상세와 규정 결과를 볼 수 있게 둔다. 교환만 불가하므로
  // 선택 자체를 막는 대신 아래 renderSelection()에서 진행 버튼을 잠근다.

  // 패턴 자동 묶음 선택 비활성화 — CrewConnex 파싱이 묶음을 잘못 잡는 경우가 있어
  // 클릭한 날짜만 개별 토글 (여러 날을 묶고 싶으면 각각 클릭)
  const key = dayKey(day);
  if (state.selectedDays.has(key)) {
    state.selectedDays.delete(key);
  } else {
    state.selectedDays.add(key);
  }

  renderCalendar();
  renderSelection();
  renderRuleCheck();
  syncOfferedSlot();
  renderPendingBar();
}

// 요청/의향묻기 진행 중일 때 하단에 뜨는 "N일 선택됨 · 다음" 바
function renderPendingBar() {
  const bar = $("#pendingActionBar");
  if (!bar) return;
  if (!state.pendingRequestPostId) { bar.hidden = true; return; }
  const n = selectedSchedules().length; // 이제 '잠금할 근무' 수
  const label = state.pendingRequestType === "ask" ? "의향 표시" : "요청";
  // 내가 바꾸려던 상대 근무(대상 포스트)를 간단히 표시
  const target = state.posts.find(p => p.id === state.pendingRequestPostId);
  const targetHtml = target ? `
    <span class="pending-target">
      <span class="pending-target-label">🎯 바꾸려는 상대 근무</span>
      <span class="pending-target-name">${escapeHtml(target.offered.patternName || "")}</span>
      <span class="pending-target-sub">${escapeHtml(target.offered.summary || target.offered.type || "")} · ${(target.offered.days || []).length}일</span>
    </span>` : "";
  const guide = n > 0
    ? `🙈 내 스케줄 ${n}일 숨김 — 나머지 일정만 상대에게 보여집니다. 다음을 누르세요 (${label})`
    : `상대에게 보여주기 싫은 근무는 달력에서 눌러 '내 스케줄 숨기기'로 선택하세요. (${label})`;
  $("#pendingActionText").innerHTML = `${targetHtml}<span class="pending-guide">${guide}</span>`;
  $("#pendingActionNext").disabled = false; // 잠금 0개(전체 공개)도 진행 가능
  bar.hidden = false;
}

function cancelPendingAction() {
  resetScheduleSelection();
}

function confirmPendingAction() {
  const { postId: pid, type } = window.CrewSwapSelectionFlow?.detachPending(state) || {};
  if (!pid) return;
  renderPendingBar();
  switchTab("find", { preserveSelection: true });
  setTimeout(() => {
    if (type === "ask") openAskModal(pid);
    else openRequestModal(pid);
  }, 50);
}

function selectedSchedules() {
  return [...state.selectedDays].sort().map(key => {
    const { month, day } = parseDayKey(key);
    return state.schedules.find(s => s.day === day && (s.month || state.currentMonth) === month);
  }).filter(Boolean);
}

/* ====== 5b. CrewConnex 텍스트 파서 ====== */
const WEEKDAY_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun|월|화|수|목|금|토|일)$/i;

function normalizeTime(t) {
  if (!t) return null;
  const m = /^(\d{1,2}):?(\d{2})(\+1)?$/.exec(t.trim());
  if (!m) return null;
  return `${m[1].padStart(2,"0")}:${m[2]}${m[3]||""}`;
}

function parseCrewConnexPaste(text) {
  // 근무표 맨 아래 코드표를 먼저 떼어낸다. 그 달에 실제로 쓰인 코드의 뜻이 거기 있어서,
  // 근무 유형을 앱이 추측하지 않고 근무표에 물어볼 수 있다.
  const codeDescriptions = window.CrewSwapActivityCodes.parseDescriptions(text);
  const body = text.split(/Activity\s+Code\s+Descriptions/i)[0];
  const lines = body.split(/\r?\n/).map(l => l.trim().replace(/\([LZ]\)/gi,"").trim()).filter(Boolean);
  const blocks = [];
  let cur = null;
  for (const line of lines) {
    // 일자 시작 감지: 줄 맨 앞 1~31 + 공백 (시간 HH:MM 아닌 것)
    const dayMatch = /^(\d{1,2})(?:\s+|$)/.exec(line);
    const isTime = /^\d{1,2}:\d{2}/.test(line);
    if (dayMatch && !isTime) {
      const n = parseInt(dayMatch[1], 10);
      if (n >= 1 && n <= 31) {
        const rest = line.slice(dayMatch[0].length).trim();
        cur = { day: n, lines: rest ? [rest] : [] };
        blocks.push(cur);
        continue;
      }
    }
    if (cur) cur.lines.push(line);
  }
  const parsed = blocks.map(b => parseDayBlock(b, codeDescriptions));
  return fillLayoverGaps(assignPatternIds(parsed));
}

function parseDayBlock(block, codeDescriptions) {
  // 첫 토큰이 요일이면 제거
  const rawTokens = block.lines.join(" ").split(/\s+/).filter(Boolean);
  const tokens = rawTokens.filter(t => !WEEKDAY_RE.test(t));
  const full = tokens.join(" ");
  const day = block.day;
  const base = { day, patternId: null };

  // 비행이 섞이지 않은 날은 근무표의 코드표에 물어본다. 코드 문자열을 앱에 박아두고
  // 맞히려던 예전 방식은 회사가 코드를 추가할 때마다 조용히 틀렸다.
  const hasFlight = /\b7C\s?\d{3,4}\b/i.test(full) || tokens.some(t => /^\d{3,4}$/.test(t))
    || /([A-Z]{3})\s*[-–]\s*([A-Z]{3})/.test(full);
  if (!hasFlight) {
    const hit = window.CrewSwapActivityCodes.classifyTokens(tokens, codeDescriptions);
    if (hit) {
      const range = /(\d{1,2}:\d{2})\s*[~-]\s*(\d{1,2}:\d{2})/.exec(full);
      const { activityCode, description, source, ...shape } = hit;
      return { ...base, ...shape, activityCode, title: shape.title || activityCode,
        reportTime: normalizeTime(range?.[1]) || null,
        releaseTime: normalizeTime(range?.[2]) || null };
    }
  }

  // OFF
  if (/^(OFF|REST)\b/i.test(full) && !/(LAYOV|7C\d|[A-Z]{3}-[A-Z]{3})/i.test(full)) {
    return { ...base, type:"OFF", title:"OFF", crewComposition:"편조 없음" };
  }
  // LAYOV
  const lay = /LAYOV\s*[\(\[]?\s*([A-Z]{3})/i.exec(full);
  if (lay) {
    const ap = lay[1].toUpperCase();
    return { ...base, type:"LAYOV", title:`LAYOV ${ap}`, layoverAirport:ap, aircraft:"NG", crewComposition:`${ap} 체류` };
  }
  // RSV — 운항승무원은 2025-07-01부 RSV_F를 쓴다. \bRSV\b 는 밑줄 뒤가 단어문자라 RSV_F를 놓친다.
  if (/\bRSV(_[A-Z]+)?\b|Reserve/i.test(full)) {
    const timeRange = /(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/.exec(full);
    return { ...base, type:"RSV", title:"RSV",
      reportTime: normalizeTime(timeRange?.[1]) || "09:00",
      releaseTime: normalizeTime(timeRange?.[2]) || "17:00",
      crewComposition:"대기 · 편조 미정" };
  }
  // STBY
  if (/\bSTBY\b|Standby|\bSA\d\b/i.test(full)) {
    const timeRange = /(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/.exec(full);
    return { ...base, type:"STBY", title:"STBY",
      reportTime: normalizeTime(timeRange?.[1]) || "20:00",
      releaseTime: normalizeTime(timeRange?.[2]) || "02:00",
      crewComposition:"대기 · 편조 미정" };
  }
  // PICK UP (단독)
  if (/\bPICK\s*UP\b/i.test(full) && !/[A-Z]{3}-[A-Z]{3}/.test(full)) {
    return { ...base, type:"PICK UP", title:"PICK UP", crewComposition:"배정 시 확정" };
  }
  // 비행
  const route = /([A-Z]{3})\s*[-–]\s*([A-Z]{3})/.exec(full);
  const flight = /(7C\s?\d{3,4})/i.exec(full);
  const times = [...full.matchAll(/(\d{1,2}:\d{2}(?:\+1)?)/g)].map(m => normalizeTime(m[1])).filter(Boolean);
  // 지상근무·훈련(JCRM 지상수업 / SIM 등): 실제 여객편(7C 편명)이 없고
  // 출·도착 공항이 같은 반복 형태(GMP-GMP, GMP-GMP-GMP)는 비행이 아니다.
  // → 국내선으로 오인하지 않도록 별도 분류하고 스왑 대상에서 제외한다.
  if (route && !flight) {
    // 공항이 아닌 근무 코드(SIM/OPC 등)를 공항으로 오인하지 않도록 제외
    // 월 약어(JAN·SEP…)와 요일도 세 글자 대문자라 공항으로 오인된다 — 실제로 9월 지상근무의
    // 장소가 "SEP"으로 저장되고 있었다.
    const NON_AIRPORT = new Set(["SIM","OPC","LPC","LOFT","SPT","GND","JCRM","RSV","OFF","VAC","REST","STBY","PICK","LAYOV",
      "JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC",
      "MON","TUE","WED","THU","FRI","SAT","SUN"]);
    const airports = [...full.matchAll(/\b([A-Z]{3})\b/g)]
      .map(m => m[1].toUpperCase())
      .filter(a => !NON_AIRPORT.has(a));
    const uniqAir = [...new Set(airports)];
    if (uniqAir.length === 1) {
      // reclassifyGroundDuty() 와 같은 규칙을 쓴다 — 두 파싱 경로가 다르게 판정하면
      // 불러온 방법에 따라 같은 근무가 다르게 보인다.
      const kind = groundDutyKind(full);
      return { ...base, type:"GND", ground: kind.ground,
        title: kind.title,
        station: uniqAir[0],
        reportTime: times[0] || null,
        releaseTime: times[times.length-1] || times[0] || null,
        crewComposition: "비행 아님 · 회사 지정 근무",
        lockReason: `${kind.title} — 비행 아님, SWAP 불가` };
    }
  }
  if (route) {
    const [, dep, arr] = [route[0], route[1].toUpperCase(), route[2].toUpperCase()];
    const region = AIRPORT_REGION[arr] || AIRPORT_REGION[dep] || "OTHER";
    const isDom = region === "DOMESTIC";
    const isEdto = window.CrewSwapAirportAliases.requiresEdto(dep, arr);
    return {
      ...base,
      type: isDom ? "국내선" : "국제선",
      title: flight ? flight[1].replace(/\s/g,"").toUpperCase() : `${dep}-${arr}`,
      dep, arr,
      reportTime: times[0] || null,
      arrivalTime: times[1] || null,
      releaseTime: times[2] || times[1] || null,
      aircraft: "NG",
      requiresEdto: isEdto,
      requiresCat3: false,
      // 근무표에는 편조 등급이 없다. 예전에는 여기에 B 를 박아 넣었는데, 그러면 C등급
      // 기장에게 "B등급 부기장이라 불가"라는 근거 없는 차단이 떴다. 모르는 것은 비워 둔다.
      crewComposition: "편조 정보 없음",
      /* 자격 갱신 비행은 근무표에 어떻게 표시되는지 아직 실물을 못 봤다. 예전에는 도착지가
         TAG 일 때로 판정했는데, 그건 데모용으로 박아둔 값이고 TAG 는 특수공항도 아니다.
         실제 표기(Activity·Remark)를 확인하기 전까지는 판정하지 않는다 — 추측으로 막으면
         멀쩡한 스왑이 근거 없이 막힌다. */
      specialAirports: window.CrewSwapAirportAliases.specialAirportsIn(dep, arr),
    };
  }
  // 인식 불가 — 사용자 편집 유도
  return { ...base, type:"UNKNOWN", title: full.slice(0,40) || "(빈 항목)", raw: full };
}

function assignPatternIds(schedules) {
  // 일자 정렬
  const arr = schedules.slice().sort((a,b) => a.day - b.day);
  let pid = 1;
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if (s.patternId) continue;
    if (s.type === "OFF") continue;
    // 국제선 시작 → 다음 국제선까지 같은 패턴 (연속 일자만)
    if (s.type === "국제선") {
      const tag = `P${pid++}`;
      s.patternId = tag;
      let prevDay = s.day;
      for (let j = i + 1; j < arr.length; j++) {
        const next = arr[j];
        if (next.day !== prevDay + 1) break;
        if (next.type === "LAYOV" || next.type === "국제선") {
          next.patternId = tag;
          prevDay = next.day;
          if (next.type === "국제선") break; // 복귀편
        } else break;
      }
    } else {
      // 단일 일자 패턴 (국내선/RSV/STBY/PICK UP)
      s.patternId = `P${pid++}`;
    }
  }
  return arr;
}

function fillLayoverGaps(schedules) {
  // 국제선 outbound ↔ inbound 사이 미인식 일자를 LAYOV로 보완
  const arr = schedules.slice().sort((a,b) => a.day - b.day);
  for (let i = 0; i < arr.length; i++) {
    const out = arr[i];
    if (out.type !== "국제선" || !out.arr) continue;
    for (let j = i + 1; j < arr.length; j++) {
      const back = arr[j];
      if (back.type === "국제선" && back.dep === out.arr) {
        for (let k = i + 1; k < j; k++) {
          const mid = arr[k];
          if (mid.day === arr[k-1].day + 1 && (mid.type === "UNKNOWN" || mid.type === "PICK UP")) {
            mid.type = "LAYOV";
            mid.title = `LAYOV ${out.arr}`;
            mid.layoverAirport = out.arr;
            mid.aircraft = out.aircraft || "NG";
            mid.crewComposition = `${out.arr} 체류`;
            mid.patternId = out.patternId;
          }
        }
        break;
      }
    }
  }
  return arr;
}

/* ====== 5c. CrewConnex 불러오기 ====== */

function openImportDialog() {
  setImportBusy(false);
  $("#ccLoginStatus").textContent = "";
  openGenericModal("crewDialog", "crewOverlay");
}

// 불러오는 동안 화면을 덮어 진행 중임을 알린다. 10~20초 걸리는 작업이라
// 안내가 없으면 멈춘 것으로 오해하고 앱을 닫는다.
function setImportBusy(busy) {
  const overlay = $("#ccImportBusy");
  if (overlay) overlay.hidden = !busy;
  const form = $("#autoMode");
  if (form) form.classList.toggle("is-busy", busy);
}

// 비행이 아닌 회사 지정 근무의 이름. 근무표 코드로 가린다 — MED(신체검사)를 모르고
// 「지상근무」로 뭉뚱그려 보여주고 있었다(2026-10-22, Kay 11/7 MED).
function groundDutyKind(text) {
  const t = String(text || "");
  if (/\bMED\b|physical\s*exam|신체\s*검사/i.test(t)) return { ground: "MED", title: "신체검사" };
  // R_SIM2 처럼 앞에 접두사가 붙으면 _ 때문에 \b 가 안 걸린다(2026-12 근무표, 정기 심).
  if (/(?:\b|_)(SIM|OPC|LPC|LOFT|SPT|UPRT)\d*\b|\bS_/i.test(t)) return { ground: "SIM", title: "SIM 훈련" };
  if (/\b(RT_G|TR_|GRD|TRN)\w*/i.test(t)) return { ground: "훈련", title: "훈련" };
  return { ground: "지상", title: "지상근무" };
}

// 이미 저장된 근무표에 남은 「지상근무」를 코드대로 다시 이름 붙인다.
function relabelGroundDuty(s) {
  if (!s || s.type !== "GND" || s.title !== "지상근무") return s;
  const kind = groundDutyKind(`${s.activityCode || ""} ${s.pairingCode || ""} ${s.dutyCode || ""}`);
  if (kind.ground === "지상") return s;
  s.ground = kind.ground;
  s.title = kind.title;
  s.lockReason = `${kind.title} — 비행 아님, SWAP 불가`;
  return s;
}

// CrewConnex 서버 파싱은 지상근무(JCRM)·SIM을 GMP-GMP 형태의 '비행'으로 내려준다.
// 실제 여객편(7C 편명)이 없고 출·도착 공항이 동일하면 GND(지상/훈련)로 재분류해
// 국내선 비행으로 오인·스왑되지 않게 한다. (parseDayBlock의 수동 파싱과 동일 기준)
function reclassifyGroundDuty(s) {
  if (!s || !["국내선", "국제선", "UNKNOWN"].includes(s.type)) return s;
  // 근태성 근무코드(휴가·돌봄 등)는 풀근무형 00:01~23:59로 실려 GMP-GMP 한 구간처럼
  // 보인다. 출두 시각도 승무시간도 없으면 지상근무가 아니라 근태다.
  if (!s.reportTime && !s.blockMinutes && /^00:0[01]$/.test(s.departureTime || "") && /^(23:59|24:00)$/.test(s.arrivalTime || "")) {
    const hold = `${s.activityCode || ""} ${s.pairingCode || ""} ${s.title || ""}`.match(/\b(SCHLD|SICKHD)\b/i)?.[0]?.toUpperCase();
    s.type = "VAC";
    s.title = hold ? (hold === "SCHLD" ? "미확정 (SCHLD)" : "비행불가 (SICKHD)")
      : (s.activityCode || s.pairingCode || s.title || "휴가");
    s.crewComposition = hold ? "비행 아님 · 임시 근무코드" : "비행 아님 · 근태";
    if (hold) s.lockReason = "회사가 잡아둔 임시 코드 — 최종 스케줄로 바뀝니다. SWAP 불가";
    delete s.dep; delete s.arr; delete s.routeSummary; delete s.legs; delete s.aircraft;
    return s;
  }
  const title = s.title || "";
  if (/7C\s?\d/i.test(title)) return s; // 실제 여객편은 제외
  const NON_AIRPORT = new Set(["SIM","OPC","LPC","LOFT","SPT","GND","JCRM","RSV","OFF","VAC","REST","STBY","PICK","LAYOV",
    "JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC",
    "MON","TUE","WED","THU","FRI","SAT","SUN"]);
  const codes = [];
  if (s.dep) codes.push(s.dep);
  if (s.arr) codes.push(s.arr);
  `${title} ${s.routeSummary || ""}`.match(/\b[A-Z]{3}\b/g)?.forEach(c => codes.push(c));
  const air = [...new Set(codes.map(c => c.toUpperCase()).filter(c => !NON_AIRPORT.has(c)))];
  if (air.length !== 1) return s;
  // 훈련 여부는 활동코드에 있다(S_L+U = LOFT+UPRT). title·routeSummary만 보면
  // 코드가 거기 없어서 전부 "지상근무"로 떨어진다 — 실제로 그랬다.
  const simText = `${s.activityCode || ""} ${s.pairingCode || ""} ${title} ${s.routeSummary || ""}`;
  // S_ 로 시작하는 활동코드는 시뮬레이터 훈련 계열이다(S_L+U = LOFT+UPRT).
  // 정기 심 코드가 더 있으므로 개별 나열 대신 접두사로 잡는다.
  const kind = groundDutyKind(simText);
  s.type = "GND";
  s.ground = kind.ground;
  s.title = kind.title;
  s.station = air[0];
  s.lockReason = `${kind.title} — 비행 아님, SWAP 불가`;
  s.crewComposition = "비행 아님 · 회사 지정 근무";
  delete s.dep; delete s.arr; delete s.routeSummary; delete s.legs; delete s.aircraft;
  return s;
}


// 편조 이름이 없는 날도 자격 표시는 붙여 준다. 등급은 지어내지 않는다 —
// 근무표가 내려주지 않는 값을 채우면 규정 판정이 그 가짜 값을 믿는다.
function fillCrewComposition(s) {
  if (!s.crewComposition && s.type !== "OFF" && (s.requiresEdto || s.requiresCat3)) {
    s.crewComposition = [s.requiresEdto ? "EDTO" : null, s.requiresCat3 ? "CAT III" : null]
      .filter(Boolean).join(" · ");
  }
  return s;
}

// 불러온 스케줄을 그대로 적용한다. 예전에는 편집 가능한 표를 한 단계 거쳤는데,
// 원본이 회사 시스템이라 손댈 이유가 없고 확인 버튼만 한 번 더 누르는 셈이었다.
function applyImportedSchedules(schedules) {
  const finalSchedules = schedules
    .map(reclassifyGroundDuty)
    .map(relabelGroundDuty)
    .map(fillCrewComposition)
    .filter(s => s.day >= 1 && s.day <= 31)
    .sort((a, b) => {
      const ma = a.month || "", mb = b.month || "";
      if (ma !== mb) return ma < mb ? -1 : 1;
      return a.day - b.day;
    });
  if (!finalSchedules.length) { showToast("불러올 근무가 없습니다."); return; }
  window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(finalSchedules);
  state.schedules = finalSchedules;
  state.selectedDays.clear();
  const monthsAvail = [...new Set(finalSchedules.map(s => s.month).filter(Boolean))].sort();
  if (monthsAvail.length > 0 && !monthsAvail.includes(state.currentMonth)) {
    state.currentMonth = monthsAvail[0];
  }
  saveState();
  syncSchedulesToServer();
  closeGenericModal("crewDialog", "crewOverlay");
  renderAll();
  if (state.guideFlow === "post") switchTab("schedule", { preserveSelection: true });
  showToast(`스케줄 ${finalSchedules.length}건 적용`);
  reconcileMyPostsWithRoster();
}

// 분 → "HH:MM" (CrewConnex 형식)
function formatHM(minutes) {
  const total = Math.max(0, Math.floor(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}

/* 누적 한도(연속 28일·365일 승무시간, 연속 7일·28일 근무시간).
   값은 RULES에 있었지만 읽는 코드가 없어 "통과"로 표시되고 있었다.
   근무표가 창을 못 덮으면 PASS가 아니라 "확인 불가"로 답한다 — 확인하지 않은 것을
   확인했다고 말하면 사용자가 그 말을 믿고 스왑을 진행한다. */
/* 특수공항 — 기장은 최근 12개월 안에 그 공항에 대한 자격 요건을 채워야 운항할 수 있다.
   앱은 내가 어느 공항 자격을 가졌는지 알 수 없으므로 막지 않고 알린다.
   자격 갱신 지정 비행은 그 기장·부기장이 직접 가야 해서 스왑이 불가한데, 근무표에 그것이
   어떻게 표시되는지는 아직 확인되지 않았다(OPEN_ITEMS 1번). */
function specialAirportCheck(ss, hasLocked) {
  if (hasLocked) {
    // 잠긴 근무는 신체검사·훈련·임시코드 등 사유가 제각각이다. 예전에는 무엇이든
    // 「특수공항 자격 갱신 비행」으로 보여줘서 MED 를 고르면 엉뚱한 이유가 떴다.
    const locked = (ss || []).filter(s => s.lockReason);
    return { label: "교환할 수 없는 근무", status: "FAIL",
      detail: locked.map(s => `${schedMonthNum(s)}/${s.day} ${s.lockReason}`).join(" · "),
      ref: "신체검사·훈련처럼 회사가 지정한 근무나 자격 유지를 위해 지정된 비행은 본인이 직접 수행해야 해 스왑할 수 없습니다." };
  }
  const names = [...new Set((ss || []).flatMap(s => s.specialAirports || []))];
  if (!names.length) {
    return { label: "특수공항", status: "PASS", detail: "해당 없음",
      ref: "특수공항은 기장이 최근 12개월 안에 해당 공항 자격 요건을 충족해야 운항할 수 있습니다." };
  }
  return { label: "특수공항", status: "WARN", detail: `${names.join(", ")} — 자격 확인 필요`,
    ref: "특수공항은 기장이 최근 12개월 안에 해당 공항 자격 요건을 충족해야 운항할 수 있습니다." };
}

// 월이 비어 있는 근무는 지금 보고 있는 달로 본다(누적·휴식 모듈은 월이 있어야 날짜를 잡는다).
function withMonth(ss) {
  return (ss || []).map(s => (s.month ? s : { ...s, month: state.currentMonth }));
}

function cumulativeLimitChecks(rules, ss) {
  const api = window.CrewSwapDutyLimits;
  if (!api) return [];
  const entries = state.schedules || [];
  const rows = [
    { key: "consecutive28dLimit", windowDays: 28,  minutes: flightMinutesOf, label: "연속 28일 승무시간",
      ref: "FOM 비행근무시간 제한에 의거 — 연속 28일 최대 승무시간 100시간." },
    { key: "duty7dLimit",         windowDays: 7,   minutes: dutyMinutesOf,   label: "연속 7일 근무시간",
      ref: "FOM 비행근무시간 제한에 의거 — 연속 7일 최대 근무시간 60시간(출두~해제)." },
    { key: "duty28dLimit",        windowDays: 28,  minutes: dutyMinutesOf,   label: "연속 28일 근무시간",
      ref: "FOM 비행근무시간 제한에 의거 — 연속 28일 최대 근무시간 190시간." },
  ];
  /* 승무시간(BLH)이 없는 비행이 섞여 있으면 그 날은 0시간으로 세어진다. 날짜는 다 있으니
     창은 덮이는데 합계만 낮게 나와 "여유 있다"는 틀린 답이 된다 — 붙여넣기로 불러온
     근무표에는 BLH 가 아예 없어 모든 비행이 0h 로 통과하고 있었다.
     날짜가 덮였는지만이 아니라 값이 있는지도 봐야 한다. */
  const blhMissing = entries.some(e =>
    ["국내선", "국제선"].includes(e.type) && typeof e.blockMinutes !== "number");

  return rows.filter(r => rules[r.key]).map(r => {
    const isFlightTime = r.minutes === flightMinutesOf;
    if (isFlightTime && blhMissing) {
      return {
        label: r.label + " (" + rules[r.key] + "h 미만)",
        status: "UNKNOWN",
        detail: "확인 불가 — 승무시간(BLH)이 없는 비행이 있습니다",
        ref: r.ref + " 불러온 근무표에 승무시간이 실려 있지 않아 합계를 낼 수 없습니다.",
      };
    }
    // 선택한 날짜에 걸치는 창만 본다 — 다른 달의 한도 초과가 이번 스왑 문제로 뜨지 않게.
    const res = api.check({ entries: entries, minutesOf: r.minutes, windowDays: r.windowDays, limitHours: rules[r.key], focusEntries: withMonth(ss) });
    const unknownNote = " 근무표가 해당 기간을 덮지 못해 확인하지 못했습니다.";
    return {
      label: r.label + " (" + rules[r.key] + "h 미만)",
      status: res.status,
      detail: api.detailText(res),
      ref: r.ref + (res.status === "UNKNOWN" ? unknownNote : ""),
    };
  });
}

/* 연속 7일마다 30시간 연속 휴식 (FOM 비행근무시간 제한.
   예전에는 "연속 근무일 5일 미만"을 검사했는데, 항공안전법 시행규칙 별표18·JPU
   단체협약·FOM 어디에도 그런 조항이 없었다. 근거 없는 숫자로 "불가"를 띄우고 있었다. */
function restWindowCheck(ss) {
  const api = window.CrewSwapRestWindow;
  const base = { label: "7일 내 30시간 연속 휴식" };
  if (!api) return { ...base, status: "UNKNOWN", detail: "확인 불가", ref: null };
  const result = api.check(state.schedules || [], { focusEntries: withMonth(ss) });
  return {
    ...base,
    status: result.status,
    detail: api.detailText(result),
    ref: "FOM 비행근무시간 제한에 의거 — 연속되는 7일마다 연속되는 30시간 이상의 휴식이 있어야 합니다."
      + (result.status === "UNKNOWN" ? " 근무표가 7일에 미치지 못해 확인하지 못했습니다." : ""),
  };
}

function calcCumulative() {
  const monthScheds = currentMonthSchedules();
  const totalMin = monthScheds.reduce((sum, s) => sum + flightMinutesOf(s), 0);
  const dayCount = daysInCurrentMonth();
  let maxConsec = 0, current = 0;
  for (let d = 1; d <= dayCount; d++) {
    const s = getSchedule(d);
    if (s && !NON_DUTY_TYPES.has(s.type)) { current++; maxConsec = Math.max(maxConsec, current); }
    else current = 0;
  }
  // warnDays: 달력 셀에 ⚠ 경고 아이콘(.is-warn-consec)을 띄우는 날짜 집합.
  // 회사 최대 연속 근무일(dutyConsecLimit, 운항 5일/객실 7일) 한도 "하루 전" 시점에
  // 도달한 날부터 경고 — 이 날짜에 근무를 더 얹으면(스왑 등) 한도 초과 위험이라는 사전 알림.
  // OFF/RSV 등 NON_DUTY_TYPES는 연속 카운트를 리셋시킴.
  const consecLimit = (currentRules().dutyConsecLimit || 5) - 1;
  const warnDays = new Set();
  let run = 0;
  for (let d = 1; d <= dayCount; d++) {
    const s = getSchedule(d);
    if (s && !NON_DUTY_TYPES.has(s.type)) { run++; if (run >= consecLimit) warnDays.add(d); }
    else run = 0;
  }
  return { totalHours: totalMin / 60, maxConsec, warnDays };
}

function dDayInfo(day, month) {
  /* 회사 근무교환 마감 — 패턴 시작일 기준으로 영업일을 거꾸로 센다.
     운항: 영업일 2일 전 17시까지 결재 기안과 **최종승인**이 끝나야 한다(운항가이드
     스케줄 변경 기준 및 절차). 신청 접수가 아니라 승인 완료 기준이라 더 이르다.
     객실: 영업일 3일. 패턴 시작일을 세지 않고 주말을 건너뛴다(객실 Swap Guide).
     마감 시각은 객실 가이드에 없지만 운항과 같은 17시로 통일한다(Kay, 2026-09-23) —
     예전에는 설정에 시각이 없어 코드 기본값이 조용히 끼어들고 있었다. */
  const rules = currentRules();
  const bDays = (rules.deadline && rules.deadline.businessDays) || 2;
  const deadlineHour = (rules.deadline && rules.deadline.hour) || 17;
  const start = dayToDate(day, month);
  const deadline = addBusinessDays(start, -bDays);
  deadline.setHours(deadlineHour, 0, 0, 0);
  const diffMs = deadline - today();
  if (diffMs < 0) return { expired: true, deadlineDate: deadline };
  const days = Math.floor(diffMs / 86400000);
  const hours = Math.floor((diffMs % 86400000) / 3600000);
  return { expired: false, days, hours, deadlineDate: deadline };
}

function sameCalendarDate(a, b) {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

function companyDeadlineDueText(dd) {
  if (!dd?.deadlineDate) return "회사 제출 시각 확인 필요";
  const deadline = dd.deadlineDate;
  const hour = String(deadline.getHours()).padStart(2, "0");
  const minute = String(deadline.getMinutes()).padStart(2, "0");
  const time = minute === "00" ? `${Number(hour)}시` : `${hour}:${minute}`;
  if (sameCalendarDate(deadline, today())) return `오늘 ${time}`;
  return `${deadline.getMonth() + 1}/${deadline.getDate()} ${time}`;
}

function companyDeadlineText(day, month, dd) {
  const target = dayToDate(day, month);
  const targetLabel = `${target.getMonth() + 1}/${target.getDate()} 근무교환`;
  const due = companyDeadlineDueText(dd);
  return dd?.expired
    ? `${targetLabel} 회사 제출 마감됨 (${due})`
    : `${targetLabel} 회사 제출: ${due}까지`;
}

function userAircraftOK(s) {
  if (!s.aircraft) return true;
  if (state.user.aircraft === "NG_MAX") return true;
  return state.user.aircraft === s.aircraft;
}
function userQualOK(s) {
  if (s.requiresEdto && !state.user.edto) return false;
  return true;
}

// 근무 하나의 앞뒤 날짜에 있는 내 근무. 월 경계(10/31 → 11/1)를 넘어도 찾고, 지금 보고
// 있는 달이 아니어도 그 근무의 달 기준으로 찾는다. getSchedule(day) 는 현재 달만 본다.
function neighborSchedule(s, delta) {
  const d = dayToDate(Number(s.day), s.month || state.currentMonth);
  d.setDate(d.getDate() + delta);
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  const day = d.getDate();
  const schedule = (state.schedules || []).find(x => x.day === day && (x.month || state.currentMonth) === month);
  return { schedule, key: dayKey(day, month) };
}

// 레이오버 트립은 패턴째로만 바꿀 수 있다 — 부산 레이오버 11/14~16 중 15·16일만 올리면
// 14일에 부산에 간 사람을 15일에 남이 이어받을 수 없다. 규정 해석이 아니라 구조적으로
// 불가능한 조합이라 등록을 막는다(2026-10-23). 트립 범위는 글 나누기와 같은 기준
// (samePatternDayKeys)으로 앞뒤를 이어 붙여 계산한다.
function dateKeyShift(key, delta) {
  const { day, month } = parseDayKey(key);
  const d = new Date(`${month}-${String(day).padStart(2, "0")}T00:00:00`);
  d.setDate(d.getDate() + delta);
  return dayKey(d.getDate(), `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
}
function tripKeysOf(key, list = state.schedules, bases = myBaseAirports()) {
  const find = k => { const { day, month } = parseDayKey(k);
    return (list || []).find(s => s.day === day && (s.month || state.currentMonth) === month); };
  const isTrip = s => s && ["국내선", "국제선", "LAYOV", "ARRIVAL"].includes(s.type);
  if (!isTrip(find(key))) return [key];
  const keys = [key];
  for (let k = key; ; ) { const prev = dateKeyShift(k, -1);
    if (!isTrip(find(prev)) || !samePatternDayKeys(prev, k, list, bases)) break; keys.unshift(prev); k = prev; }
  for (let k = key; ; ) { const next = dateKeyShift(k, 1);
    if (!isTrip(find(next)) || !samePatternDayKeys(k, next, list, bases)) break; keys.push(next); k = next; }
  return keys;
}
function partialTripCheck() {
  const selected = new Set(state.selectedDays || []);
  const partial = [];
  const seen = new Set();
  for (const key of [...selected].sort()) {
    const trip = tripKeysOf(key);
    const id = trip.join(",");
    if (seen.has(id)) continue;
    seen.add(id);
    if (trip.length > 1 && trip.some(k => !selected.has(k))) partial.push(trip);
  }
  const label = k => { const { day, month } = parseDayKey(k); return `${Number(month.slice(5))}/${day}`; };
  return {
    label: "레이오버 부분 SWAP 차단",
    status: partial.length ? "FAIL" : "PASS",
    detail: partial.length
      ? partial.map(t => `${label(t[0])}~${label(t[t.length - 1])}`).join(", ") + " 패턴 전체를 함께 선택하세요"
      : "해당 없음",
    ref: "레이오버 트립은 일부 날짜만 바꿀 수 없습니다. 출발부터 베이스 복귀까지 패턴 전체를 함께 선택해주세요.",
    blocking: partial.length > 0,
  };
}

function checkRulesCabin(ss, rules) {
  const cum = calcCumulative();
  const firstDay = ss[0].day;
  const dd = dDayInfo(firstDay, ss[0].month);
  const hasLocked = ss.some(s => s.lockReason);
  // 공휴일·주말 제한은 OFFMED 에만 걸린다. 예전에는 공휴일이기만 하면 걸었는데
  // 그런 일반 규정은 어디에도 없다.
  const blockedHoliday = ss.some(s => {
    if (String(s.type || "").toUpperCase() !== "OFFMED") return false;
    const date = dayToDate(s.day, s.month);
    return HOLIDAYS.has(ymd(date)) || [0, 6].includes(date.getDay());
  });

  // 연속 근무 7일 체크
  const consecLimit = rules.dutyConsecLimit || 7;
  const consecFail = cum.maxConsec >= consecLimit;
  const consecWarn = !consecFail && cum.maxConsec >= consecLimit - 1;

  // RSV 다음날 OFF 불가 체크 (RSV 선택 시 다음날이 OFF면 불가)
  let rsvNextOff = false;
  ss.forEach(s => {
    if (s.type !== "RSV") return;
    const next = neighborSchedule(s, 1).schedule;
    if (next && next.type === "OFF") rsvNextOff = true;
  });

  // RSV/STBY 부분 선택 차단 (인접 RSV/STBY 미선택)
  let partialRsvStby = false;
  ss.forEach(s => {
    if (s.type !== "RSV" && s.type !== "STBY") return;
    [-1, 1].forEach(delta => {
      const { schedule: adj, key } = neighborSchedule(s, delta);
      if (adj && (adj.type === "RSV" || adj.type === "STBY") && !state.selectedDays.has(key)) {
        partialRsvStby = true;
      }
    });
  });

  // UV_ML 포함 여부 (변경 불가)
  const hasUvml = ss.some(s => s.type === "UV_ML");

  // STBY/RSV 변경 시 동일 or 상위 직급만 가능
  // (내 직급 코드: roleType이 CC/AP/PS/SP/CP)
  const myRankCode = (state.user.roleType || "CC").toUpperCase();
  const myRank = CABIN_RANK[myRankCode] || 1;
  // 이 체크는 스왑 상대방 정보가 필요해서 여기선 Info 안내만 표시
  const hasStby = ss.some(s => s.type === "STBY" || s.type === "RSV");

  const deadlineLabel = "회사 근무교환 신청 마감";

  // 방송등급 미보유 → RSV/STBY 불가
  const noBroadcast = !state.user.hasBroadcastRating;
  const rsvStbySelected = ss.some(s => s.type === "RSV" || s.type === "STBY");
  const broadcastFail = noBroadcast && rsvStbySelected;

  // 월/연 스왑 횟수 (운항승무원은 제한 없음)
  const isPilotUser  = state.user.crewType !== "CABIN";
  const monthlyLimit = rules.swapLimitMonthly || 2;
  const yearlyLimit  = rules.swapLimitYearly  || 12;
  const monthlyUsed  = state.user.monthlySwapUsed || 0;
  const yearlyUsed   = state.user.yearlySwapUsed  || 0;
  const consentLimit = rules.consentLimitMonthly || 1;
  const consentUsed  = state.user.monthlyConsentUsed || 0;
  const consentFail  = !isPilotUser && consentUsed >= consentLimit;
  const monthlyFail  = !isPilotUser && monthlyUsed >= monthlyLimit;
  const yearlyFail   = !isPilotUser && yearlyUsed  >= yearlyLimit;

  // 노선 언어/성별 자격 안내
  const langs = state.user.languages || [];
  const gender = state.user.gender || "F";
  const langLabels = { Japanese:"일본어 전공", Chinese:"중국어 전공", Ann_JA:"일본어 방송", Ann_CA:"중국어 방송" };
  const langStr = langs.length ? langs.map(k => langLabels[k] || k).join(", ") : "없음";
  const genderStr = gender === "M" ? "남성" : "여성";

  return [
    { label: deadlineLabel,
      status: dd.expired ? "FAIL" : dd.days < 1 ? "WARN" : "PASS",
      detail: companyDeadlineText(firstDay, ss[0].month, dd),
      ref: `객실 Swap Guide에 의거 — 스왑 성사 후 회사 시스템에 근무교환 신청서를 변경 시작일의 ${rules.deadline.businessDays}영업일 전까지 제출해야 합니다. 마감 이후에는 회사 접수가 불가합니다.` },
    { label:`연속 근무일 (${consecLimit}일 미만)`,
      status: consecFail ? "FAIL" : consecWarn ? "WARN" : "PASS",
      detail:`최대 ${cum.maxConsec}일`,
      ref: "객실 Swap Guide에 의거 — 7일 이상 연속 근무가 되면 신청 불가(OFF·VAC 제외)." },
    { label:"RSV 다음날 OFF 불가",
      status: rsvNextOff ? "FAIL" : "PASS",
      detail: rsvNextOff ? "RSV 포함 최소 3일 SKD 필요" : "해당 없음",
      ref: "객실 Swap Guide에 의거 — RSV는 패턴 전체(최소 3일)를 함께 변경해야 합니다." },
    { label:"변경 불가 타입 (UV_ML)",
      status: hasUvml ? "FAIL" : "PASS",
      detail: hasUvml ? "UV_ML은 스왑 불가" : "해당 없음",
      ref: "객실 Swap Guide에 의거 — UV_ML 코드가 포함된 스케줄은 변경 불가 대상입니다." },
    { label:"변경 불가 지정 근무",
      status: hasLocked ? "FAIL" : "PASS",
      detail: hasLocked ? "회사 지정 변경 불가 근무 포함" : "해당 없음",
      ref: "회사 지정 변경 불가 근무(예: 특별편, 의전, 훈련 비행 등)는 스왑 대상에서 제외됩니다." },
    { label:"OFFMED 공휴일·주말 변경 불가",
      status: blockedHoliday ? "FAIL" : "PASS",
      detail: blockedHoliday ? "OFFMED — 공휴일·주말로 변경 불가" : "해당 없음",
      ref: "객실 Swap Guide에 의거 — OFFMED는 공휴일·주말로 변경할 수 없습니다." },
    { label:"RSV/STBY 부분 SWAP 차단",
      status: partialRsvStby ? "FAIL" : "PASS",
      detail: partialRsvStby ? "부분 선택 불가 — 패턴 단위" : "해당 없음",
      ref: "객실 Swap Guide에 의거 — 연속된 RSV·STBY는 전체를 함께 변경해야 합니다." },
    partialTripCheck(),
    vacationCheck(ss),
    { label:"방송등급 미보유 RSV/STBY 불가",
      status: broadcastFail ? "FAIL" : "PASS",
      detail: broadcastFail ? "방송등급 미보유 — RSV·공항대기(STBY) 변경 불가" : "해당 없음",
      ref: "방송등급 미보유자는 RSV·STBY에 배정될 수 없어 해당 스왑이 불가합니다." },
    { label: isPilotUser ? "월 스왑 횟수 (무제한)" : `월 스왑 횟수 (월 ${monthlyLimit}회)`,
      status: monthlyFail ? "FAIL" : (!isPilotUser && monthlyUsed >= monthlyLimit - 1 ? "WARN" : "PASS"),
      detail: isPilotUser ? "운항승무원 — 제한 없음" : `이번 달 ${monthlyUsed}/${monthlyLimit}회 사용`,
      ref: isPilotUser ? null : "객실 Swap Guide에 의거 — 스왑은 월 2회, 연 12회를 초과할 수 없습니다. 카운트는 스왑이 실제 성사(상호 수락)된 경우에만 증가합니다." },
    { label: isPilotUser ? "Swap 동의권 (해당 없음)" : `Swap 동의권 (월 ${consentLimit}회)`,
      status: consentFail ? "FAIL" : "PASS",
      detail: isPilotUser ? "운항승무원 — 제한 없음" : `이번 달 ${consentUsed}/${consentLimit}회 사용`,
      ref: isPilotUser ? null : "Swap Guide — 남의 요청을 수락하는 동의권은 한 달 1회입니다. 내가 진행하는 스왑 횟수(월 2회)와 따로 셉니다." },
    { label: isPilotUser ? "연 스왑 횟수 (무제한)" : `연 스왑 횟수 (연 ${yearlyLimit}회)`,
      status: yearlyFail ? "FAIL" : (!isPilotUser && yearlyUsed >= yearlyLimit - 2 ? "WARN" : "PASS"),
      detail: isPilotUser ? "운항승무원 — 제한 없음" : `올해 ${yearlyUsed}/${yearlyLimit}회 사용`,
      ref: isPilotUser ? null : "객실 Swap Guide에 의거 — 연간 스왑 총 횟수는 12회 한도. 월 한도(2회)와 별도로 적용됩니다." },
    { label:"STBY/RSV 직급 조건",
      status: hasStby ? "WARN" : "PASS",
      detail: hasStby
        ? `STBY/RSV 변경 시 동일 or 상위 직급(${CABIN_ROLE_LABELS[myRankCode] || myRankCode} 이상)만 가능 — 상대방 확인 필요`
        : "해당 없음",
      ref: "객실 Swap Guide에 의거 — STBY·RSV는 동일·상위 직급과만 교환 가능합니다." },
    { label:"6일 연속 근무 랜딩 시간",
      status:"WARN",
      detail:"6일 연속 근무 시 마지막 날 랜딩 20:00 이전 SKD인지 직접 확인 필요",
      ref: "객실 Swap Guide에 의거 — 연속 6일 근무가 되면 6일차 착륙(STA)이 20:00 이전이어야 합니다." },
    { label:"Base별 신청 가능 시간",
      status:"WARN",
      detail:"전날 복귀(STA) 기준 신청 가능 시간 확인 (예: ICN-ICN STA 22:00 기준 당일 13:00 이후 STD)",
      ref: "객실 Swap Guide에 의거 — Base별 휴식시간 기준표에 따라 전날 도착(STA) 이후 충분히 쉬어야 신청할 수 있습니다." },
    { label:"노선 언어/성별 자격",
      status:"WARN",
      detail:`내 자격: ${genderStr} · ${langStr} — MNL(남성 필수), 일본/중국 노선 배정 자격 확인`,
      ref: "객실 편조 기준 — MNL은 남성 승무원 1인 이상 필수. 일본·중국 노선은 해당 언어 자격자 우선 배정." },
  ];
}

/* 연속 24시간 승무시간 한도 (제주항공 조종사 7h).
 *
 * 2026-08-31 실제 반려("연속 24시간내 승무시간 초과")로 드러난 구멍이다.
 * RULES에 consecutive24hLimit가 정의만 되어 있고 읽는 코드가 없어, 앱이 "충족"이라고
 * 답했지만 실제로는 그 항목을 보지도 않았다.
 *
 * 중요한 건 한도 값이 아니라 보는 범위다. 회사는 앞뒤 근무와 겹치는 24시간 창을 보는데,
 * 기존 룰 체크는 사용자가 고른 날짜만 봤다. 그래서 선택한 날들만으로는 한도 안이어도
 * 바로 앞뒤 비행과 합쳐지면 초과하는 조합이 그대로 통과했다.
 * 여기서는 선택 구간 앞뒤 하루씩을 더해 내 로스터 전체에서 창을 계산한다. */
function consecutive24hCheck(ss, rules) {
  const api = window.CrewSwapDutyWindow;
  const limitHours = rules?.consecutive24hLimit;
  if (!api || !limitHours) {
    return { label: "연속 24시간 승무시간", status: "NA", detail: "이 직군에는 해당 기준이 없습니다" };
  }
  // 선택한 날 + 앞뒤 1일까지의 내 근무를 함께 넘긴다. 24시간 창은 하루를 걸쳐 잡히므로
  // 인접 근무를 빼면 이번 반려와 같은 조합을 다시 놓친다.
  // 날짜는 월까지 붙여 비교한다. 일(day)만 보면 10/26~28 을 골랐을 때 9/25~29 근무가
  // 섞여 들어와 "9/26 + 9/27 = 7시간 40분"처럼 다른 달 비행으로 판정했다(2026-10-16).
  const dateIndex = s => {
    const t = dayToDate(Number(s.day), s.month || state.currentMonth).getTime();
    return Number.isNaN(t) ? null : Math.round(t / 86400000);
  };
  const days = new Set();
  ss.forEach(s => { const i = dateIndex(s); if (i !== null) { days.add(i - 1); days.add(i); days.add(i + 1); } });
  const neighbors = (state.schedules || []).filter(s => days.has(dateIndex(s)));
  // 선택분이 로스터에 없을 수도 있어(다른 월 등) 합쳐서 중복을 제거한다.
  const seen = new Set();
  const entries = [...neighbors, ...ss].filter(s => {
    const key = `${s.month || state.currentMonth}|${s.day}|${s.title || s.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const result = api.check(entries, {
    limitHours,
    augmentedLimitHours: rules?.consecutive24hAugmentedLimit || limitHours,
    fallbackMonth: state.currentMonth,
  });
  // 앞뒤 날짜까지 근무표가 다 있는데 비행이 하나도 없으면(STBY·RSV·OFF 뿐) 합산할
  // 승무시간이 없으니 통과다. 근무표가 비어 있는 날이 있을 때만 '판정 불가'로 둔다 —
  // 모르는 것을 통과로 보이게 하지 않는다는 원칙은 그대로다(2026-10-16).
  const covered = [...days].every(i => (state.schedules || []).some(s => dateIndex(s) === i));
  const hasFlight = entries.some(s => ["국내선", "국제선"].includes(s.type));
  if (result.status === "NA" && covered && !hasFlight) {
    return {
      label: result.label,
      status: "PASS",
      detail: "해당 없음 — 앞뒤 하루까지 비행이 없습니다",
      ref: `연속 24시간 안의 승무시간은 2인 편조 ${limitHours}시간, 조종사 3인 이상 ${rules?.consecutive24hAugmentedLimit || limitHours}시간을 넘을 수 없습니다.`,
    };
  }
  return {
    label: result.label,
    status: result.status,
    detail: result.detail,
    ref: `연속 24시간 안의 승무시간은 2인 편조 ${limitHours}시간, 조종사 3인 이상 ${rules?.consecutive24hAugmentedLimit || limitHours}시간을 넘을 수 없습니다.`,
  };
}

/* 휴가는 남에게 넘길 수 없다 — 직종과 무관하다.
 *
 * 연차는 본인이 필요해서 쓴 것이라 교환 대상이 아니다. 가이드가 「OFF, VAC 가능」이라고
 * 하는 것은 내 스케줄 안에서 휴가 날짜를 옮기는 이야기고, 「VAC 양도 불가」가 사람 사이의
 * 이야기다. 듀티스왑 의 교환은 전부 사람 대 사람이라 여기서는 언제나 양도가 된다.
 *
 * 규칙표에 `changeableTypes: ["OFF","VAC"]` 가 있었지만 읽는 코드가 없어, 실제로는 휴가를
 * 올려 남과 바꿀 수 있었다.
 */
const VACATION_TYPES = new Set(["VAC", "VAC_A", "VAC_P"]);

function vacationCheck(ss) {
  const days = (ss || []).filter(s => VACATION_TYPES.has(String(s.type || "").toUpperCase()));
  return {
    label: "휴가(VAC) 양도 불가",
    status: days.length ? "FAIL" : "PASS",
    detail: days.length ? `${days.map(s => `${s.day}일`).join(", ")} — 휴가는 교환할 수 없습니다` : "해당 없음",
    ref: "휴가는 본인에게 부여된 것이라 다른 사람에게 넘길 수 없습니다.",
  };
}

function checkRulesForSelection() {
  const ss = selectedSchedules();
  if (ss.length === 0) return [];
  const rules = currentRules();

  // 객실 승무원: 별도 룰 체크
  if (state.user.crewType === "CABIN") return checkRulesCabin(ss, rules);

  const firstDay = ss[0].day;
  const dd = dDayInfo(firstDay, ss[0].month);

  const needsEdto = ss.some(s => s.requiresEdto);
  const hasLocked = ss.some(s => s.lockReason);

  // 특정 사유로 차단되는 패턴
  const blockedHoliday = ss.some(s => HOLIDAYS.has(ymd(dayToDate(s.day, s.month))));
  // 부분 RSV/STBY: 선택한 RSV/STBY 일자와 인접한 RSV/STBY가 미선택이면 partial
  // (OFF+RSV처럼 RSV가 단독이면 불가 아님 — 인접 RSV/STBY 미선택일 때만 불가)
  let partialRsvStby = false;
  ss.forEach(s => {
    if (s.type !== "RSV" && s.type !== "STBY") return;
    [-1, 1].forEach(delta => {
      const { schedule: adj, key } = neighborSchedule(s, delta);
      if (adj && (adj.type === "RSV" || adj.type === "STBY") && !state.selectedDays.has(key)) {
        partialRsvStby = true;
      }
    });
  });

  return [
    { label:"포지션 매칭", status:"PASS",
      detail: `${ROLE_LABELS[state.user.roleType]} · ${GRADE_POLICY.positionLabelOf(state.user.roleType) || "동일 포지션"} 글 전체 노출`,
      ref: "기장↔기장, 부기장↔부기장 간에만 교환할 수 있습니다." },
    { label:"기종 조건", status: ss.every(userAircraftOK) ? "PASS" : "FAIL",
      detail: ss.every(userAircraftOK) ? "내 기종 자격으로 운항 가능" : "내 기종 자격으로 불가 가능성",
      ref: "내 기종 자격이 없는 비행은 스왑할 수 없습니다." },
    { label:"EDTO 조건", status: needsEdto && !state.user.edto ? "FAIL" : "PASS",
      detail: needsEdto ? (state.user.edto ? "EDTO 자격 보유" : "EDTO 미보유 — 불가") : "해당 없음",
      ref: "EDTO 자격이 없으면 해당 비행은 스왑할 수 없습니다." },
    { label:"회사 근무교환 신청 마감", status: dd.expired ? "FAIL" : dd.days < 1 ? "WARN" : "PASS",
      detail: companyDeadlineText(firstDay, ss[0].month, dd),
      ref: "패턴 시작일 기준 영업일 2일 전 17시까지 결재 기안과 최종승인이 모두 끝나야 합니다. 신청만 해두면 늦습니다." },
    consecutive24hCheck(ss, rules),
    ...cumulativeLimitChecks(rules, ss),
    restWindowCheck(ss),
    specialAirportCheck(ss, hasLocked),
    { label:"공휴일/연휴 SWAP 제한", status: blockedHoliday ? "WARN" : "PASS",
      detail: blockedHoliday ? "공휴일 포함 — 회사 정책 추가 확인" : "해당 없음",
      ref: "설날·추석 등 연휴는 별도 편조 정책이 적용됩니다. 편조팀에 사전 문의하세요." },
    { label:"RSV/STBY 부분 SWAP 차단", status: partialRsvStby ? "FAIL" : "PASS",
      detail: partialRsvStby ? "부분 선택 불가 — 패턴 단위" : "해당 없음",
      ref: "연속된 RSV·STBY는 나눠서 바꿀 수 없습니다. 인접한 것을 모두 함께 선택해주세요." },
    partialTripCheck(),
    vacationCheck(ss),
  ];
}

/* ====== 7. 매칭 / 점수 ====== */
// 친구 직접 요청으로 서버가 만든 비공개 글(FP-) — 이미 요청이 간 글이라 스왑하기 목록·👀 수·알림에서 뺀다.
// state.posts 에는 남겨 둔다(요청함에서 이 글을 찾아 쓴다). 2026-11-22 Kay
function isFriendDirectPost(post) {
  return !!post?.friendDirect || String(post?.id || "").startsWith("FP-");
}

function matchScore(post) {
  if (isFriendDirectPost(post)) return null;
  // 필수 통과: 동일 회사 + 동일 직군
  if ((post.airline || "JEJU") !== state.user.airline) return null;
  if ((post.crewType || "PILOT") !== state.user.crewType) return null;

  // 객실: 포지션 무관 매칭 (직책 규정은 룰 체크에서 안내)
  if (state.user.crewType === "CABIN") {
    const dd = dDayInfo(post.deadlineDay, postDeadlineMonth(post));
    if (dd.expired) return null; // 마감 지난 글은 스왑 찾기 목록에서 제외 (서버 정리 전 클라이언트 안전망)
    const breakdown = {
      roleMatch: 30,
      aircraftMatch: 20,
      qualMatch: 15,
      baseBonus: post.ownerBase === state.user.base ? 10 : 0,
      timeMatch: state.filters.direction === "all" ? 5 : (matchesDirection(post, state.filters.direction) ? 10 : 0),
      deadlineUrgency: !dd.expired ? (dd.days <= 1 ? 10 : dd.days <= 3 ? 6 : 3) : 0,
      ratingBonus: post.ownerRating >= 4.5 ? 5 : 0,
    };
    const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
    return { total: Math.min(100, total), breakdown, dDay: dd };
  }

  // 조종사: 동일 포지션(기장↔기장, 부기장↔부기장) 필수
  const myPos = state.user.roleType.startsWith("CAPTAIN") ? "CAPTAIN" : "FO";
  const postPos = (post.ownerRole || "").startsWith("CAPTAIN") ? "CAPTAIN" : "FO";
  if (myPos !== postPos) return null;
  // 기종 호환
  let aircraftOK = !post.offered.aircraft || state.user.aircraft === "NG_MAX" || post.offered.aircraft === state.user.aircraft;
  if (!aircraftOK) return null;
  // 자격
  if (post.offered.edto && !state.user.edto) return null;

  // 점수 계산 (100 만점)
  const breakdown = {
    roleMatch: 30,           // 동일 등급
    aircraftMatch: aircraftOK ? 20 : 0,
    qualMatch: 15,           // 자격 통과
    baseBonus: post.ownerBase === state.user.base ? 10 : 0,
    timeMatch: 0,            // 시간대 (방향 변환 일치 시)
    deadlineUrgency: 0,
    ratingBonus: post.ownerRating >= 4.5 ? 5 : 0,
  };
  // 마감 임박 시 가중치
  const dd = dDayInfo(post.deadlineDay, postDeadlineMonth(post));
  if (dd.expired) return null; // 마감 지난 글은 스왑 찾기 목록에서 제외 (서버 정리 전 클라이언트 안전망)
  if (!dd.expired) {
    if (dd.days <= 1) breakdown.deadlineUrgency = 10;
    else if (dd.days <= 3) breakdown.deadlineUrgency = 6;
    else breakdown.deadlineUrgency = 3;
  }
  // 방향 변환 일치
  const dir = state.filters.direction;
  if (dir === "all") breakdown.timeMatch = 5;
  else if (matchesDirection(post, dir)) breakdown.timeMatch = 10;

  const total = Object.values(breakdown).reduce((a,b)=>a+b, 0);
  return { total, breakdown, dDay: dd };
}

function matchesDirection(post, dir) {
  // 내가 원하는 변환 방향과 post.offered ↔ post.wanted 가 부합하는가
  const o = post.offered.type;
  const w = post.wanted.types;
  switch (dir) {
    case "AM_TO_PM": return post.offered && post.wanted.time?.includes("PM");
    case "PM_TO_AM": return post.offered && post.wanted.time?.includes("AM");
    case "FLY_TO_OFF": return ["국내선","국제선","LAYOV"].includes(o) && w.includes("OFF");
    case "OFF_TO_FLY": return o === "OFF" && (w.includes("국내선") || w.includes("국제선") || w.includes("비행(전체)"));
    case "RSV_TO_OFF": return o === "RSV" && w.includes("OFF");
    case "OFF_TO_RSV": return o === "OFF" && w.includes("RSV");
    case "LAY_TO_DOM": return o === "LAYOV" && w.includes("국내선");
    case "INTL_TO_DOM": return o === "국제선" && w.includes("국내선");
    default: return false;
  }
}

// 이 글에 요청/의향을 보낼 수 있는가 — 목록 노출(포지션)과 별개로 등급까지 본다.
// 등급이 안 맞아도 목록에는 그대로 두고 여기 결과로 버튼만 막는다.
function postGradeCheck(post) {
  if (state.user.crewType === "CABIN") return { status:"NA", reason:"", detail:"" };
  const result = GRADE_POLICY.check(state.user.roleType, post?.ownerRole, { known: !!state.user.hasSignedUp });
  if (result.status !== "PASS") return result;

  /* 규정이 보는 것은 글쓴이의 등급이 아니라 **내가 가져올 비행의 반대 좌석 등급**이다.
     근무표에 그 등급이 없으면 판정할 수 없다. 막지 않고 알린다 — A등급은 어느 등급과도
     편조되므로 경고할 것이 없고, B·C 등급만 확인이 필요하다. */
  const seatGrade = GRADE_POLICY.positionOf(state.user.roleType) === "CAPTAIN"
    ? post?.offered?.foGrade : post?.offered?.captainGrade;
  const seatLabel = GRADE_POLICY.positionOf(state.user.roleType) === "CAPTAIN" ? "부기장" : "기장";
  // 근무표에 실린 등급이 있으면 그것을, 없으면 글쓴이 등급에서 좁힌 후보를 쓴다.
  const candidates = seatGrade ? [seatGrade] : (post?.offered?.oppositeGrades || null);
  const pairing = GRADE_POLICY.pairsWithin(state.user.roleType, candidates);
  const allowed = GRADE_POLICY.allowedOpposite(state.user.roleType);
  const myGrade = GRADE_POLICY.gradeOf(state.user.roleType);

  if (pairing === false) {
    return {
      status: "FAIL",
      reason: `${myGrade}등급은 ${allowed.join("/")}등급 ${seatLabel}과만 편조할 수 있습니다`,
      detail: `이 비행의 ${seatLabel}: ${candidates.join("/")}등급`,
    };
  }
  if (pairing === null) {
    const known = candidates && candidates.length
      ? `이 비행의 ${seatLabel}은 ${candidates.join("/")}등급 중 하나입니다`
      : `이 비행의 ${seatLabel} 등급을 알 수 없습니다`;
    return {
      status: "WARN",
      reason: "",
      detail: `${known} — ${myGrade}등급은 ${allowed.join("/")}등급 ${seatLabel}과만 편조할 수 있어, 등급이 달라 최종 반려될 수 있습니다`,
    };
  }
  return result;
}

function visiblePosts() {
  const scored = state.posts.map(p => ({ post:p, score: matchScore(p) })).filter(x => x.score !== null);

  // 유형 필터 (복수선택)
  let list = scored;
  if (state.filters.types.length > 0) list = list.filter(x => state.filters.types.includes(x.post.offered.type));
  // 방향 변환 필터 (선택 시)
  if (state.filters.direction !== "all") list = list.filter(x => matchesDirection(x.post, state.filters.direction));
  // 출근 시간대 필터
  if (state.filters.time !== "all") {
    list = list.filter(x => {
      const rt = x.post.offered.reportTime;
      if (!rt) return state.filters.time !== "AM" && state.filters.time !== "NIGHT"; // OFF/VAC: 제외
      if (state.filters.time === "AM") return rt < "10:00";
      if (state.filters.time === "PM") return rt >= "10:00" && rt < "20:00";
      if (state.filters.time === "NIGHT") return rt >= "20:00" || rt < "06:00";
      return true;
    });
  }
  // 퇴근 시간대 필터
  if (state.filters.arrTime !== "all") {
    list = list.filter(x => {
      const rt = x.post.offered.releaseTime;
      if (!rt) return false; // OFF 등 퇴근시간 없음 → 제외
      const isNextDay = rt.includes("+");
      const timeStr = isNextDay ? rt.replace(/\+\d+/, "").trim() : rt;
      if (state.filters.arrTime === "noEarlyArr") return isNextDay || timeStr >= "06:00"; // 새벽 도착 제외
      if (state.filters.arrTime === "beforeNoon") return !isNextDay && timeStr < "12:00";
      if (state.filters.arrTime === "beforeEvening") return !isNextDay && timeStr < "18:00";
      return true;
    });
  }
  // 권역
  if (state.filters.region !== "all") {
    const r = state.filters.region;
    list = list.filter(x => {
      const reg = x.post.offered.region;
      if (r === "DOMESTIC") return reg === "DOMESTIC" || x.post.offered.type === "OFF";
      if (r === "exCHINA") return reg !== "CHINA";
      if (r === "exCXR") return !x.post.offered.summary.includes("CXR");
      if (r === "exBKI") return !x.post.offered.summary.includes("BKI");
      return reg === r;
    });
  }
  // 날짜
  if (state.filters.date === "weekend") list = list.filter(x => x.post.offered.days.some(isWeekend));
  if (state.filters.date === "weekday") list = list.filter(x => x.post.offered.days.some(d => !isWeekend(d)));
  // 키워드 — 편명·공항·노선·날짜(12/24, 24일) 어디든 들어 있으면 보인다.
  const kw = String(state.filters.keyword || "").trim().toUpperCase();
  if (kw) {
    list = list.filter(x => {
      const o = x.post.offered || {};
      const keys = window.CrewSwapPostDates?.dateKeysForPost(x.post) || [];
      const dates = keys.map(k => `${Number(k.slice(5, 7))}/${Number(k.slice(8))} ${Number(k.slice(8))}일`).join(" ");
      const flights = (o.daySchedules || []).map(d => `${d.title || ""} ${d.dep || ""} ${d.arr || ""} ${d.routeSummary || ""}`).join(" ");
      const hay = `${o.patternName || ""} ${o.summary || ""} ${o.type || ""} ${flights} ${dates}`.toUpperCase();
      return kw.split(/[\s,]+/).filter(Boolean).every(t => hay.includes(t));
    });
  }
  // 공항 검색 (포함된 글만)
  if (state.filters.airports.length > 0) {
    list = list.filter(x => {
      const summary = (x.post.offered.summary || "").toUpperCase();
      return state.filters.airports.some(ap => summary.includes(ap));
    });
  }
  // LAYOV 박수
  if (state.filters.layover !== "all") {
    const need = state.filters.layover === "3" ? 3 : parseInt(state.filters.layover, 10);
    list = list.filter(x => {
      const lays = x.post.offered.days.length - 2; // 출발+복귀 제외 가정
      if (need === 3) return lays >= 3;
      return x.post.offered.type === "LAYOV" || x.post.offered.summary.includes(`${need}박`);
    });
  }

  // 정렬
  list.sort((a,b) => {
    switch (state.sortBy) {
      case "deadline": return (a.score.dDay.expired?999:a.score.dDay.days) - (b.score.dDay.expired?999:b.score.dDay.days);
      case "newest":   return a.post.postedHoursAgo - b.post.postedHoursAgo;
      case "off":      return (b.post.offered.type === "OFF") - (a.post.offered.type === "OFF") || b.score.total - a.score.total;
      case "base":     return (b.post.ownerBase === state.user.base) - (a.post.ownerBase === state.user.base) || b.score.total - a.score.total;
      case "flightShort": return a.post.offered.flightMinutes - b.post.offered.flightMinutes;
      default: return b.score.total - a.score.total;
    }
  });
  return list;
}

// 내 글이 노출되는 범위 = 목록 필터와 같은 기준(동일 포지션). 등급은 노출을 가르지 않는다.
function exposureCount() {
  const isCabin = state.user.crewType === "CABIN";
  return state.posts.filter(p => !isFriendDirectPost(p) && (
    isCabin
      ? p.crewType === "CABIN" && p.airline === state.user.airline
      : GRADE_POLICY.samePosition(state.user.roleType, p.ownerRole)
  )).length;
}

function candidateCountForOffered() {
  if (!state.selectedDays.size) return 0;
  // 단순화: 내가 내놓는 type을 다른 사람이 원하는 글 수
  const ss = selectedSchedules();
  const myType = ss[0]?.type;
  if (!myType) return 0;
  const isCabin = state.user.crewType === "CABIN";
  const isFlight = ["국내선","국제선","LAYOV"].includes(myType);
  return state.posts.filter(p => {
    if (isFriendDirectPost(p)) return false;
    const roleOK = isCabin
      ? p.crewType === "CABIN" && p.airline === state.user.airline
      : GRADE_POLICY.samePosition(state.user.roleType, p.ownerRole);
    const typeOK = p.wanted.types.includes(myType)
      || p.wanted.types.includes("아무거나")
      || (isFlight && p.wanted.types.includes("비행(전체)"));
    return roleOK && typeOK;
  }).length;
}

/* ====== 8. 렌더링 ====== */
function renderAll() {
  updateBadges();
  renderProDiscovery();
  renderMetrics();
  renderCalendar();
  renderSelection();
  renderRuleCheck();
  renderWantedChips();
  syncOfferedSlot();
  renderPostFooter();
  renderMyPosts();
  renderHomePosts();
  renderMatches();
  renderRequests();
  renderAlerts();
  renderCredits();
  renderFlowUi();
}

function renderFlowUi() {
  const postFlow = state.guideFlow === "post";
  const findFlow = state.guideFlow === "find";
  const postGuide = document.getElementById("postGuideDetails");
  const findGuide = document.getElementById("findGuide");
  const findView = document.getElementById("find");
  if (postGuide) postGuide.hidden = !postFlow;
  if (findGuide) findGuide.hidden = !findFlow;
  if (findView) findView.classList.toggle("is-guided", findFlow);

  const notice = document.getElementById("flowScheduleNotice");
  if (notice) {
    const months = availableMonths();
    notice.innerHTML = state.schedules.length
      ? `<span>✓</span><div><strong>내 스케줄 준비됨</strong><small>${state.schedules.length}건 · ${months.length || 1}개월</small></div>`
      : `<span>!</span><div><strong>먼저 CrewConnex 스케줄이 필요합니다</strong><small>‘내 스왑 올리기’를 누르면 불러오기부터 안내합니다.</small></div>`;
    notice.classList.toggle("is-ready", state.schedules.length > 0);
  }
  if (findFlow) setFindGuideStep(state.findGuideStep || 1, false);
}

function exitGuideFlow(target = "swapGuide") {
  resetScheduleSelection(false);
  state.guideFlow = null;
  state.managingMyPosts = false;
  state.findGuideStep = 1;
  renderFlowUi();
  switchTab(target);
}

function startPostGuide() {
  state.managingMyPosts = false;
  if (!state.schedules.length) {
    state.guideFlow = "post";
    showToast("먼저 CrewConnex 스케줄을 불러와주세요.");
    openGenericModal("crewDialog", "crewOverlay");
    return;
  }
  state.guideFlow = "post";
  beginScheduleSelection("post");
  renderAll();
  switchTab("schedule", { preserveSelection: true });
}

async function openMyPostsManager() {
  resetScheduleSelection(false);
  state.guideFlow = null;
  state.managingMyPosts = true;
  renderFlowUi();
  switchTab("myPostsManager");
  await fetchMyPosts();
  renderMyPosts();
}

// ── 친구 스케줄 (2026-11-21) ──
// 서로 수락한 친구끼리 근무표를 나란히 본다. 서버는 편조 이름을 빼고 보낸다.
// 친구는 서버가 정한 임의 id 로만 다룬다(이메일은 오지 않는다).
// shown: 비교표에 함께 띄운 친구(최대 FRIENDS_SHOWN_MAX명). selected/schedule: 지금 스왑을 고르는 친구 한 명.
const FRIENDS_SHOWN_MAX = 5;
const friendsState = { friends: [], results: [], shown: [], schedules: {}, selected: null, schedule: null, month: null, allowDirect: true, pickTheirs: new Set(), pickMine: new Set() };

async function friendsApi(path, body) {
  const res = await apiFetch(`${API_BASE}/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "잠시 후 다시 시도해 주세요");
  return data;
}

async function loadFriends() {
  try {
    const data = await friendsApi("friends-list");
    friendsState.friends = data.friends || [];
    friendsState.allowDirect = data.allowDirect !== false;
  } catch (e) { showToast(e.message); }
  const ids = friendsState.friends.filter(f => f.status === "friend").map(f => f.id);
  friendsState.shown = friendsState.shown.filter(id => ids.includes(id));
  if (!friendsState.shown.length && ids.length) friendsState.shown = ids.slice(0, 1);
  if (!friendsState.shown.includes(friendsState.selected)) setSwapFriend(friendsState.shown[0] || null);
  renderFriends();
  await Promise.all(friendsState.shown.map(loadFriendSchedule));
}

async function loadFriendSchedule(id, force = false) {
  if (!id || (friendsState.schedules[id] && !force)) return;
  try {
    const list = (await friendsApi("friends-schedule", { id })).schedules || [];
    window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(list);
    friendsState.schedules[id] = list;
  } catch (e) { showToast(e.message); friendsState.schedules[id] = []; }
  if (id === friendsState.selected) friendsState.schedule = friendsState.schedules[id];
  renderFriends();
}

// 스왑 상대를 바꾸면 받을 근무 선택은 비운다(내 근무 선택은 둔다).
function setSwapFriend(id) {
  if (friendsState.selected !== id) { friendsState.pickTheirs.clear(); friendsState.swapMsg = null; }
  friendsState.selected = id;
  friendsState.schedule = id ? friendsState.schedules[id] || null : null;
}

async function searchFriends() {
  const q = $("#friendSearchInput").value.trim();
  if (q.length < 2) { showToast("사번 또는 실명을 정확히 입력해 주세요"); return; }
  try {
    friendsState.results = (await friendsApi("friends-search", { q })).results || [];
    if (!friendsState.results.length) showToast("일치하는 사람이 없어요. 사번·실명을 정확히 입력했는지 확인해 주세요");
  } catch (e) { showToast(e.message); }
  renderFriends();
}

// 친구 칩 — 누를 때마다 비교표에 넣고 뺀다. 최대 5명까지 한 번에 본다(2026-11-21 Kay).
async function selectFriend(id) {
  const shown = friendsState.shown;
  if (shown.includes(id)) {
    friendsState.shown = shown.filter(x => x !== id);
    if (friendsState.selected === id) setSwapFriend(friendsState.shown[0] || null);
    return renderFriends();
  }
  if (shown.length >= FRIENDS_SHOWN_MAX) { showToast(`한 번에 ${FRIENDS_SHOWN_MAX}명까지 볼 수 있어요. 다른 친구를 먼저 빼 주세요`); return; }
  friendsState.shown = [...shown, id];
  if (!friendsState.selected) setSwapFriend(id);
  renderFriends();
  await loadFriendSchedule(id);
}

async function onFriendsClick(e) {
  const btn = e.target.closest("[data-friend-action]");
  if (!btn) return;
  const { friendAction: action, friendId: id } = btn.dataset;
  try {
    if (action === "select") return selectFriend(id);
    if (action === "month") { friendsState.month = id; return renderFriends(); }
    if (action === "manage") { friendsState.managing = !friendsState.managing; return renderFriends(); }
    if (action === "pick-theirs" || action === "pick-mine") return toggleFriendPick(action, id);
    if (action === "swap-send") return sendFriendSwap();
    if (action === "swap-clear") { friendsState.pickTheirs.clear(); friendsState.pickMine.clear(); friendsState.swapMsg = null; return renderFriends(); }
    if (action === "allow-direct") {
      const data = await friendsApi("friends-settings", { allowDirect: !friendsState.allowDirect });
      friendsState.allowDirect = data.allowDirect;
      showToast(data.allowDirect ? "친구가 내 스케줄을 보고 스왑 요청할 수 있어요" : "친구가 내 스케줄을 보고 스왑 요청할 수 없어요");
      return renderFriends();
    }
    if (action === "request") { await friendsApi("friends-request", { id }); showToast("친구 요청을 보냈어요"); }
    if (action === "accept" || action === "decline") await friendsApi("friends-respond", { id, accept: action === "accept" });
    if (action === "remove") {
      const f = friendsState.friends.find(x => x.id === id);
      const label = f?.status === "friend" ? `${f.name} 님을 친구에서 삭제할까요? 서로의 스케줄이 더 이상 보이지 않아요.` : "보낸 친구 요청을 취소할까요?";
      if (!confirm(label)) return;
      await friendsApi("friends-remove", { id });
    }
    friendsState.results = friendsState.results.map(r => r.id === id ? { ...r, status: action === "request" ? "outgoing" : r.status } : r);
    await loadFriends();
  } catch (err) { showToast(err.message); }
}

function friendRoleText(f) {
  const role = ROLE_LABELS[f.roleType] || CABIN_ROLE_LABELS[f.roleType] || "";
  return [f.crewType === "CABIN" ? "객실" : f.crewType === "PILOT" ? "운항" : "", role, f.base].filter(Boolean).join(" · ");
}

function friendDutyHtml(s) {
  if (!s) return `<span class="fd-empty">-</span>`;
  const t = String(s.type || "");
  if (["OFF", "VAC"].includes(t.toUpperCase()) || /휴가/.test(s.title || "")) return `<strong class="fd-off">${escapeHtml(s.title || t)}</strong>`;
  const route = s.dep && s.arr ? `${s.dep}-${s.arr}` : (s.routeSummary || s.station || "");
  const time = s.reportTime || s.departureTime ? `${s.reportTime || s.departureTime}~${s.releaseTime || s.arrivalTime || ""}` : "";
  return `<strong>${escapeHtml(s.title || t)}</strong>${route ? `<small>${escapeHtml(route)}</small>` : ""}${time ? `<small class="fd-time">${escapeHtml(time)}</small>` : ""}`;
}

// 친구 근무에 바로 요청 — 근무 하나를 누르면 같은 패턴(레이오버 등) 전체가 함께 골라진다.
const fdKey = s => `${s.month || state.currentMonth}-${String(s.day).padStart(2, "0")}`;
// OFF 도 주고받을 수 있다 — 날짜가 안 맞을 때 OFF 를 끼워 맞추는 경우가 있다(2026-11-21 Kay).
// 휴가·훈련·지상근무(lockReason)·지난 날만 못 고른다.
function friendSwappable(s) {
  if (!s || !s.type || String(s.type).toUpperCase() === "VAC" || /휴가/.test(s.title || "") || s.lockReason) return false;
  const d = dayToDate(s.day, s.month || state.currentMonth);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return d && d >= today;
}
// 레이오버 트립은 내 달력과 같은 규칙(tripKeysOf)으로 묶는다. 근무표의 patternId 는
// 날짜마다 따로 붙어 있어 묶음 기준이 못 된다(2026-11-21 Kay — 12/8~10 중 일부만 골라짐).
function patternKeys(list, s, bases) {
  return tripKeysOf(fdKey(s), list, bases);
}
function toggleFriendPick(action, value) {
  const mine = action === "pick-mine";
  // 친구 칸은 "친구id|날짜" — 다른 친구 칸을 누르면 그 친구가 스왑 상대가 된다.
  let key = value;
  if (!mine) { const [fid, k] = value.split("|"); key = k; setSwapFriend(fid); }
  const list = mine ? state.schedules : (friendsState.schedule || []);
  const set = mine ? friendsState.pickMine : friendsState.pickTheirs;
  const s = list.find(x => fdKey(x) === key);
  if (!s) return;
  const friend = friendsState.friends.find(f => f.id === friendsState.selected);
  const fb = String(friend?.base || "").toUpperCase();
  const bases = mine ? myBaseAirports() : !fb ? [] : SEOUL_BASES.includes(fb) ? SEOUL_BASES : [fb];
  const keys = patternKeys(list, s, bases);
  const on = set.has(key);
  keys.forEach(k => on ? set.delete(k) : set.add(k));
  friendsState.swapMsg = null;
  renderFriends();
}
async function sendFriendSwap() {
  const friend = friendsState.friends.find(f => f.id === friendsState.selected);
  if (!friend || !friendsState.pickTheirs.size || !friendsState.pickMine.size) return;
  const isOff = (list, k) => String(list.find(s => fdKey(s) === k)?.type || "").toUpperCase() === "OFF";
  if ([...friendsState.pickTheirs].every(k => isOff(friendsState.schedule || [], k)) && [...friendsState.pickMine].every(k => isOff(state.schedules, k))) {
    friendsState.swapMsg = "❌ 양쪽 모두 OFF 만 골랐어요. 적어도 한쪽은 근무를 골라 주세요."; renderFriends(); return;
  }
  if (!CREDIT_POLICY.canSpend(state, 1, isPremiumUser())) { showToast("크레딧이 부족합니다 — 다음 달 기본 크레딧 또는 PRO를 이용해주세요."); return; }
  const days = [...friendsState.pickTheirs].sort().map(k => ({ month: k.slice(0, 7), day: Number(k.slice(8)) }));
  let post;
  try { post = (await friendsApi("friends-swap-start", { id: friend.id, days })).post; }
  catch (e) { showToast(e.message); return; }
  state.posts = [post, ...state.posts.filter(p => p.id !== post.id)];
  // 회사 규정 — 보내기 전에 내 쪽(받게 될 친구 근무)을 일반 스왑과 같은 기준으로 확인하고,
  // 걸리면 보내지 않는다. 친구 쪽은 친구가 수락할 때 같은 검사가 다시 돈다(서버도 한 번 더).
  const issue = friendSwapIssue(post);
  friendsState.swapMsg = issue;
  if (issue) { cancelFriendPost(post.id); renderFriends(); return; }
  // 내가 줄 근무 — 일반 1:1 요청과 같은 모양(offered)으로 만든다. 편조는 내 근무라 원본에서 붙인다.
  const picks = friendsState.pickMine;
  const entries = validationRosterSnapshot().filter(s => picks.has(fdKey(s))).map(e => {
    const src = state.schedules.find(s => fdKey(s) === fdKey(e));
    return src?.crewComposition ? { ...e, crewComposition: src.crewComposition } : e;
  });
  const offer = offeredFromRosterDays(entries);
  if (!offer) { cancelFriendPost(post.id); showToast("내 근무를 다시 골라 주세요"); return; }
  openRequestModal(post.id, offer);
}

// 보내지 않고 닫은 친구 요청 — 서버에 만들어 둔 글을 내린다. 이미 요청이 간 글은 서버가 남겨 둔다.
function cancelFriendPost(postId) {
  if (String(postId || "").startsWith("FP-")) friendsApi("friends-swap-cancel", { postId }).catch(() => {});
}

function friendSwapIssue(post) {
  // 회사 제출 마감 — 바뀌는 날 중 가장 이른 날 기준(운항 2영업일 전 17시). 지나면 회사가 받지 않는다.
  const firstKey = [...friendsState.pickMine, ...friendsState.pickTheirs].sort()[0];
  if (firstKey) {
    const dd = dDayInfo(Number(firstKey.slice(8)), firstKey.slice(0, 7));
    if (dd.expired) return `❌ ${companyDeadlineText(Number(firstKey.slice(8)), firstKey.slice(0, 7), dd)}. 회사에 제출할 수 없어서 보낼 수 없어요. 더 뒤의 날을 고르세요.`;
  }
  const grade = postGradeCheck(post);
  if (grade.status === "FAIL") return `❌ ${grade.reason}${grade.detail ? ` (${grade.detail})` : ""}`;
  const picks = friendsState.pickMine;
  const myGives = state.schedules.filter(s => picks.has(fdKey(s)));
  const incoming = post.offered.daySchedules || [];
  const givenDays = myGives.map(s => s.day);
  // 겹치는 근무 — 받는 날에 내 다른 근무가 남아 있거나, 친구가 받을 날에 친구 다른 근무가 있으면 안 된다.
  // ARRIVAL(전날 근무의 도착·종료 표시)은 그날 근무가 아니다 — 같은 날 새 근무 가능 여부는 휴식 검사가 본다.
  const busy = s => s && s.type && !["OFF", "ARRIVAL"].includes(String(s.type).toUpperCase());
  const theirGives = new Set(friendsState.pickTheirs);
  const myClash = incoming.map(d => state.schedules.find(s => fdKey(s) === fdKey(d)))
    .find(s => busy(s) && !picks.has(fdKey(s)));
  // 훈련·지상근무처럼 바꿀 수 없는 근무와 겹치면 「함께 내주라」가 아니라 「그날은 안 된다」고 말한다(2026-11-21 Kay).
  const clashText = (who, s) => {
    const md = `${schedMonthNumFromEntry(s)}/${s.day}`, name = escapeHtml(s.title || s.type);
    if (s.lockReason || /VAC|휴가/i.test(`${s.type} ${s.title || ""}`))
      return `❌ ${md}은 ${who} ${name} 날이라 근무를 넣을 수 없어요. 훈련·지상근무·휴가는 바꿀 수 없으니 다른 날을 고르세요.`;
    return who === "내"
      ? `❌ ${md}에 이미 내 근무(${name})가 있어요. 내 ${name}도 함께 내주거나 다른 날을 고르세요.`
      : `❌ ${md}에 이미 친구 근무(${name})가 있어요. 친구 ${name}도 함께 받거나 다른 날을 고르세요.`;
  };
  if (myClash) return clashText("내", myClash);
  const theirClash = myGives.map(g => (friendsState.schedule || []).find(s => fdKey(s) === fdKey(g)))
    .find(s => busy(s) && !theirGives.has(fdKey(s)));
  if (theirClash) return clashText("친구", theirClash);
  if (state.user.crewType === "CABIN") {
    const v = window.CrewSwapCabinPolicy?.findRestViolation(state.schedules, myGives, incoming);
    return cabinRestIssueMessage(v, "내 일정");
  }
  const policy = window.CrewSwapMogijiPolicy;
  // 친구 쪽도 본다 — 내가 주는 근무가 친구의 모기지 휴무일에 들어가거나, 친구의 7일 30시간 휴식을 깨면 회사에서 반려된다(2026-11-21 Kay).
  const theirs = friendsState.schedule || [];
  const theirMogiji = protectedMogijiIssueMessage(policy?.findProtectedRestViolation(theirs, myGives), "친구 일정에서");
  if (theirMogiji) return theirMogiji;
  const after = (base, removeKeys, add) => [...base.filter(s => !removeKeys.has(fdKey(s))), ...add.map(x => ({ ...x }))];
  // 일반 스왑과 같은 회사 룰(연속 24시간 승무, 7·28일 근무시간, 28일 승무시간, 7일 30시간 휴식)을
  // 스왑 뒤 양쪽 근무표에 그대로 돌린다. 친구 쪽만 따로 만든 검사는 빠뜨리기 쉬웠다(2026-11-21 Kay).
  const friend = friendsState.friends.find(f => f.id === friendsState.selected) || {};
  const qualIssue = (who, flights, aircraft, edto) => {
    const f = flights.find(s => s.aircraft && aircraft && aircraft !== "NG_MAX" && s.aircraft !== aircraft);
    if (f) return `❌ ${who}는 ${escapeHtml(f.aircraft)} 자격이 없어 ${schedMonthNumFromEntry(f)}/${f.day} ${escapeHtml(f.title)}를 할 수 없어요.`;
    const e = flights.find(s => s.requiresEdto);
    if (e && !edto) return `❌ ${who}는 EDTO 자격이 없어 ${schedMonthNumFromEntry(e)}/${e.day} ${escapeHtml(e.title)}를 할 수 없어요.`;
    return null;
  };
  const q = qualIssue("나", incoming, state.user.aircraft, state.user.edto) ||
    (friend.aircraft !== undefined ? qualIssue("친구", myGives, friend.aircraft, friend.edto) : null);
  if (q) return q;
  const partialRsv = (list, picked) => list.find(s => ["RSV", "STBY"].includes(s.type) && picked.has(fdKey(s)) &&
    [-1, 1].some(d => { const n = list.find(x => fdKey(x) === fdKey({ ...s, day: s.day + d })); return n && ["RSV", "STBY"].includes(n.type) && !picked.has(fdKey(n)); }));
  const pr = partialRsv(state.schedules, picks) || partialRsv(theirs, theirGives);
  if (pr) return `❌ 이어진 RSV·STBY는 나눠서 바꿀 수 없어요(${schedMonthNumFromEntry(pr)}/${pr.day}). 이어진 날을 모두 함께 고르세요.`;
  const rulesFor = (who, list, focus) => {
    const saved = state.schedules;
    try {
      state.schedules = list;
      const rules = currentRules();
      const fail = [consecutive24hCheck(focus, rules), ...cumulativeLimitChecks(rules, focus), restWindowCheck(focus)]
        .find(c => c && c.status === "FAIL");
      return fail ? `❌ ${who} 일정에서 「${fail.label}」 기준을 넘어요 — ${fail.detail}` : null;
    } finally { state.schedules = saved; }
  };
  // OFF 맞교환 — 월 보장 OFF 수(현재 31일 달 10일·30일 이하 9일)는 바뀔 수 있어 총수로 따지지 않는다.
  // 대신 스왑으로 한쪽의 OFF 가 줄면 안 된다: 내가 OFF 를 하나 받으면 하나 줘야 한다(2026-11-21 Kay).
  {
    const isOff = s => !!s && String(s.type).toUpperCase() === "OFF";
    const mine = new Map(state.schedules.map(s => [fdKey(s), s]));
    const theirMap = new Map(theirs.map(s => [fdKey(s), s]));
    let myDelta = 0, theirDelta = 0;
    for (const k of new Set([...picks, ...theirGives])) {
      // 고른 날은 서로의 근무가 맞바뀐다. 한쪽만 고른 날은 고른 사람이 비우고(OFF) 상대가 그 근무를 맡는다.
      const myBefore = mine.get(k), theirBefore = theirMap.get(k);
      const myAfterOff = theirGives.has(k) ? isOff(theirBefore) : picks.has(k) ? true : isOff(myBefore);
      const theirAfterOff = picks.has(k) ? isOff(myBefore) : theirGives.has(k) ? true : isOff(theirBefore);
      myDelta += (myAfterOff ? 1 : 0) - (isOff(myBefore) ? 1 : 0);
      theirDelta += (theirAfterOff ? 1 : 0) - (isOff(theirBefore) ? 1 : 0);
    }
    if (myDelta < 0) return `❌ 이 스왑으로 내 OFF가 ${-myDelta}일 줄어요. OFF는 주고받는 수가 같아야 해요 — 친구에게서 OFF를 ${-myDelta}일 더 받도록 고르세요.`;
    if (theirDelta < 0) return `❌ 이 스왑으로 친구 OFF가 ${-theirDelta}일 줄어요. OFF는 주고받는 수가 같아야 해요 — 친구에게 OFF를 ${-theirDelta}일 더 주도록 고르세요.`;
  }
  const restApi = window.CrewSwapRestWindow;
  if (restApi) {
    const theirAfter = after(theirs, new Set([...theirGives, ...myGives.map(fdKey)]), myGives);
    // 받는 근무는 친구 근무표 원본을 쓴다 — 글용 요약(daySchedules)에는 승무시간이 없다.
    const theirPicked = theirs.filter(s => theirGives.has(fdKey(s)));
    const myAfter = after(state.schedules, new Set([...picks, ...theirPicked.map(fdKey)]), theirPicked);
    const changed = [...myGives, ...theirPicked];
    const r = rulesFor("친구", theirAfter, changed) || rulesFor("내", myAfter, changed);
    if (r) return r;
  }
  return protectedMogijiIssueMessage(policy?.findProtectedRestViolation(state.schedules, incoming), "내 일정에서") ||
    restIssueMessage(restCheckIncoming(post.offered, givenDays)) ||
    mogijiIssueMessage(mogijiRestCheckIncoming(post.offered, givenDays)) || null;
}

function renderFriends() {
  const card = (f, actions) => `<div class="friend-card"><div><strong>${escapeHtml(f.name)}</strong><small>${escapeHtml(friendRoleText(f))}</small></div><div class="friend-actions">${actions}</div></div>`;
  const btn = (action, id, label, cls = "secondary-button") => `<button type="button" class="${cls}" data-friend-action="${action}" data-friend-id="${escapeHtml(id)}">${label}</button>`;
  const statusOf = id => friendsState.friends.find(f => f.id === id)?.status || "none";

  $("#friendSearchResults").innerHTML = friendsState.results.map(r => {
    const st = statusOf(r.id);
    return card(r, st === "friend" ? "<span class=\"friend-tag\">친구</span>"
      : st === "outgoing" ? "<span class=\"friend-tag\">요청 보냄</span>"
      : st === "incoming" ? btn("accept", r.id, "수락", "primary-button")
      : btn("request", r.id, "친구 요청", "primary-button"));
  }).join("");

  const incoming = friendsState.friends.filter(f => f.status === "incoming");
  const outgoing = friendsState.friends.filter(f => f.status === "outgoing");
  $("#friendRequests").innerHTML = [
    incoming.length ? `<h3>받은 요청</h3>` + incoming.map(f => card(f, btn("accept", f.id, "수락", "primary-button") + btn("decline", f.id, "거절"))).join("") : "",
    outgoing.length ? `<h3>보낸 요청</h3>` + outgoing.map(f => card(f, btn("remove", f.id, "취소"))).join("") : "",
  ].join("");

  const friends = friendsState.friends.filter(f => f.status === "friend");
  $("#friendChips").innerHTML = friends.length
    ? friends.map(f => `<button type="button" class="friend-chip${friendsState.shown.includes(f.id) ? " is-active" : ""}" data-friend-action="select" data-friend-id="${escapeHtml(f.id)}"><span>${escapeHtml(f.name.slice(0, 1))}</span>${escapeHtml(f.name)}</button>`).join("")
    : `<p class="hint">아직 친구가 없어요. 위에서 사번이나 실명으로 찾아 요청해 보세요.</p>`;
  // 친구 삭제 — 비교표 머리글의 「끊기」 대신, 버튼을 누르면 친구 목록에 ✕ 가 붙는다(2026-11-21 Kay).
  if (friends.length) {
    $("#friendChips").insertAdjacentHTML("beforeend", `<button type="button" class="secondary-button friend-manage" data-friend-action="manage">${friendsState.managing ? "삭제 닫기" : "친구 삭제"}</button>`);
    if (friendsState.managing) {
      $("#friendChips").insertAdjacentHTML("beforeend", `<div class="friend-manage-list">${friends.map(f => `<div class="friend-manage-row"><span>${escapeHtml(f.name)}</span><button type="button" class="friend-x" aria-label="${escapeHtml(f.name)} 친구 삭제" data-friend-action="remove" data-friend-id="${escapeHtml(f.id)}">✕</button></div>`).join("")}</div>`);
    }
  }
  $("#friendChips").insertAdjacentHTML("beforeend", `<label class="friend-allow"><input type="checkbox" data-friend-action="allow-direct"${friendsState.allowDirect ? " checked" : ""}> 친구가 내 스케줄 보고 스왑 요청 허용</label>`);

  const box = $("#friendCompare");
  const shownFriends = friendsState.shown.map(id => friends.find(f => f.id === id)).filter(Boolean);
  if (!shownFriends.length) { box.innerHTML = ""; return; }
  if (shownFriends.some(f => !friendsState.schedules[f.id])) { box.innerHTML = `<p class="hint">불러오는 중…</p>`; return; }
  const friend = friends.find(f => f.id === friendsState.selected);
  const all = shownFriends.flatMap(f => friendsState.schedules[f.id]);
  const months = [...new Set([...state.schedules.map(s => s.month || state.currentMonth), ...all.map(s => s.month)].filter(Boolean))].sort();
  if (!months.includes(friendsState.month)) friendsState.month = months.includes(state.currentMonth) ? state.currentMonth : months[months.length - 1];
  const month = friendsState.month;
  if (!month) { box.innerHTML = `<p class="hint">아직 불러온 스케줄이 없어요.</p>`; return; }
  const [y, m] = month.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const mine = d => state.schedules.find(s => s.day === d && (s.month || state.currentMonth) === month);
  const their = (f, d) => friendsState.schedules[f.id].find(s => s.day === d && s.month === month);
  const anyDirect = shownFriends.some(f => f.acceptsDirect !== false);
  const cell = (s, f) => {
    // f 가 없으면 내 칸. 친구 칸은 그 친구가 직접 요청을 받을 때만 고를 수 있다.
    const pickable = (f ? f.acceptsDirect !== false : anyDirect) && friendSwappable(s);
    if (!pickable) return `<div class="fc-cell">${friendDutyHtml(s)}</div>`;
    const key = fdKey(s);
    const picked = f ? f.id === friendsState.selected && friendsState.pickTheirs.has(key) : friendsState.pickMine.has(key);
    return `<button type="button" class="fc-cell is-pickable${picked ? " is-picked" : ""}" data-friend-action="pick-${f ? "theirs" : "mine"}" data-friend-id="${escapeHtml(f ? `${f.id}|${key}` : key)}">${friendDutyHtml(s)}</button>`;
  };
  const cols = `grid-template-columns: 56px repeat(${shownFriends.length + 1}, minmax(0, 1fr)); --fc-cols: ${shownFriends.length + 1}`;
  const dow = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const rows = [];
  for (let d = 1; d <= days; d++) {
    const w = new Date(y, m - 1, d).getDay();
    rows.push(`<div class="fc-row" style="${cols}"><div class="fc-date${w === 0 ? " is-sun" : w === 6 ? " is-sat" : ""}"><strong>${m}/${d}</strong><small>${dow[w]}</small></div>${cell(mine(d))}${shownFriends.map(f => cell(their(f, d), f)).join("")}</div>`);
  }
  const head = shownFriends.map(f => `<div class="${f.id === friendsState.selected && friendsState.pickTheirs.size ? "fc-head-target" : ""}">${escapeHtml(f.name)}${f.acceptsDirect === false ? "<small>스왑 요청 허용 안 함</small>" : ""}</div>`).join("");
  box.innerHTML = `
    <div class="fc-months">${months.map(mo => `<button type="button" class="secondary-button${mo === month ? " is-active" : ""}" data-friend-action="month" data-friend-id="${mo}">${Number(mo.slice(5))}월</button>`).join("")}</div>
    <p class="hint fc-guide">위의 친구 이름을 눌러 최대 ${FRIENDS_SHOWN_MAX}명까지 함께 볼 수 있어요.${anyDirect ? " 스왑하려면 친구 근무(받을 근무)와 내 근무(줄 근무)를 눌러 고르세요. 한 번에 한 친구와만 고를 수 있고, 레이오버는 패턴 전체가 함께 골라져요." : ""}</p>
    <div class="fc-table${shownFriends.length > 2 ? " is-wide" : ""}"><div class="fc-row fc-head" style="${cols}"><div>날짜</div><div>나</div>${head}</div>${rows.join("")}</div>
    ${friend && (friendsState.pickTheirs.size || friendsState.pickMine.size) ? `
    <div class="fc-swapbar">
      <div><small>받을 근무${friendsState.pickTheirs.size ? ` · ${escapeHtml(friend.name)}` : ""}</small><strong>${friendsState.pickTheirs.size ? [...friendsState.pickTheirs].sort().map(k => `${Number(k.slice(5, 7))}/${Number(k.slice(8))}`).join(", ") : "친구 근무를 고르세요"}</strong></div>
      <div><small>줄 근무</small><strong>${friendsState.pickMine.size ? [...friendsState.pickMine].sort().map(k => `${Number(k.slice(5, 7))}/${Number(k.slice(8))}`).join(", ") : "내 근무를 고르세요"}</strong></div>
      ${friendsState.swapMsg ? `<div class="fc-swapbar-msg">${friendsState.swapMsg}</div>` : ""}
      <div class="fc-swapbar-actions">${btn("swap-clear", "", "다시 고르기")}${btn("swap-send", "", "스왑 요청 보내기", "primary-button")}</div>
    </div>` : ""}`;
  const sendBtn = box.querySelector('[data-friend-action="swap-send"]');
  if (sendBtn) sendBtn.disabled = !friendsState.pickTheirs.size || !friendsState.pickMine.size;
}

// 내 근무 상단 버튼 → 「나만의 편조 알림」 전용 화면.
function openAvoidAlert() {
  resetScheduleSelection(false);
  state.guideFlow = null;
  state.managingMyPosts = false;
  renderFlowUi();
  switchTab("crewAlert");
}

function openPremiumAlertManager() {
  resetScheduleSelection(false);
  state.guideFlow = null;
  state.managingMyPosts = false;
  renderFlowUi();
  switchTab("premiumAlerts");
  renderSavedSearches();
}

function startFindGuide() {
  resetScheduleSelection(false);
  state.managingMyPosts = false;
  state.guideFlow = "find";
  state.findGuideStep = 1;
  state.filters.types = [];
  renderFlowUi();
  switchTab("find");
}

function syncGuideTypeChips() {
  document.querySelectorAll("#guideTypeChips [data-guide-type]").forEach(button => {
    button.classList.toggle("is-active", state.filters.types.includes(button.dataset.guideType));
  });
}

function syncMainFilterControls() {
  const allChip = document.querySelector("#typeFilters [data-filter='all']");
  document.querySelectorAll("#typeFilters [data-filter]").forEach(button => {
    button.classList.toggle("is-active",
      button.dataset.filter === "all"
        ? state.filters.types.length === 0
        : state.filters.types.includes(button.dataset.filter));
  });
  if (allChip && state.filters.types.length === 0) allChip.classList.add("is-active");
  const values = {
    dateFilter: state.filters.date,
    timeFilter: state.filters.time,
    regionFilter: state.filters.region,
  };
  Object.entries(values).forEach(([id, value]) => {
    const el = document.getElementById(id);
    if (el) el.value = value || "all";
  });
  const airport = document.getElementById("airportSearchFilter");
  if (airport) airport.value = (state.filters.airports || []).join(", ");
}

function findGuideSummaryText() {
  if (state.filters.keyword) return `「${state.filters.keyword}」 검색 결과`;
  if (!state.filters.types.length) return "올라온 모든 스케줄";
  const typeText = state.filters.types.length ? state.filters.types.join(" · ") : "모든 종류";
  const dateLabels = { all:"날짜 전체", thisMonth:"이번 달", weekend:"주말", weekday:"평일", d7:"D-7 이내" };
  const timeLabels = { all:"시간 전체", AM:"오전 출근", PM:"오후 출근", NIGHT:"야간 출근" };
  const regionLabels = { all:"권역 전체", DOMESTIC:"국내선", JAPAN:"일본", SEA:"동남아", CHINA:"중국", exCHINA:"중국 제외" };
  return [
    typeText,
    dateLabels[state.filters.date] || "날짜 전체",
    timeLabels[state.filters.time] || "시간 전체",
    regionLabels[state.filters.region] || "권역 전체",
    (state.filters.airports || []).length ? `공항 ${(state.filters.airports || []).join(", ")}` : null,
  ].filter(Boolean).join(" · ");
}

function setFindGuideStep(step, scroll = true) {
  state.findGuideStep = Math.max(1, Math.min(3, step));
  document.getElementById("find")?.classList.toggle("show-guide-results", state.findGuideStep === 3);
  document.querySelectorAll("[data-find-step-panel]").forEach(panel => {
    panel.hidden = Number(panel.dataset.findStepPanel) !== state.findGuideStep;
  });
  document.querySelectorAll("[data-find-step-dot]").forEach(dot => {
    const n = Number(dot.dataset.findStepDot);
    dot.classList.toggle("is-active", n === state.findGuideStep);
    dot.classList.toggle("is-done", n < state.findGuideStep);
  });
  syncGuideTypeChips();
  if (state.findGuideStep === 2) {
    const values = {
      guideDate: state.filters.date,
      guideTime: state.filters.time,
      guideRegion: state.filters.region,
    };
    Object.entries(values).forEach(([id, value]) => {
      const el = document.getElementById(id);
      if (el) el.value = value || "all";
    });
    const airport = document.getElementById("guideAirports");
    if (airport) airport.value = (state.filters.airports || []).join(", ");
  }
  const summary = document.getElementById("findGuideSummary");
  if (summary) summary.textContent = findGuideSummaryText();
  if (state.findGuideStep === 3) renderMatches();
  if (scroll) document.getElementById("findGuide")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function updateBadges() {
  const airlineLbl = AIRLINE_LABELS[state.user.airline] || state.user.airline;
  const crewLbl = CREWTYPE_LABELS[state.user.crewType] || state.user.crewType;
  const ab = $("#airlineBadge");
  if (ab) ab.textContent = `${airlineLbl}·${crewLbl}`;
  $("#roleBadge").textContent = ROLE_LABELS[state.user.roleType] || CABIN_ROLE_LABELS[state.user.roleType] || state.user.roleType;
  const isCabin = state.user.crewType === "CABIN";
  const abEl = $("#aircraftBadge");
  const qEl  = $("#qualBadge");
  if (abEl) abEl.hidden = isCabin;
  if (qEl)  qEl.hidden  = isCabin;
  if (!isCabin) {
    if (abEl) abEl.textContent = state.user.aircraft === "NG_MAX" ? "NG + MAX" : "NG";
    const q = [state.user.edto?"EDTO":null, state.user.cat2?"CAT II":null, state.user.cat3?"CAT III":null].filter(Boolean).join(" / ");
    if (qEl) qEl.textContent = q || "추가 자격 없음";
  }
  $("#baseBadge").textContent = state.user.base;
  $("#ratingBadge").textContent = `★ ${state.user.rating.toFixed(1)}`;
  // 헤더 상단: 닉네임 + 소속 한 줄
  const nickEl = $("#headerNick");
  if (nickEl) nickEl.textContent = `${state.user.nickname || "듀티스왑"} 님`;
  const subEl = $("#headerSub");
  const roleLbl = ROLE_LABELS[state.user.roleType] || CABIN_ROLE_LABELS[state.user.roleType] || state.user.roleType;
  if (subEl) subEl.textContent = `${airlineLbl} · ${roleLbl} · ${state.user.base}`;
  const emailEl = $("#profileEmailDisplay");
  if (emailEl) emailEl.textContent = state.user.email || "-";
}

function renderCredits() {
  renderCouponShop();
  const unlimited = isPremiumUser();
  const display = unlimited ? "∞" : (Number.isInteger(state.credits) ? String(state.credits) : state.credits.toFixed(1));
  $("#creditCount").textContent = display;
  if ($("#profileCredits")) $("#profileCredits").textContent = display;
  const nextEl = $("#creditRegenHint");
  if (nextEl) nextEl.textContent = creditRegenHint();
  const adCount = Math.max(0, Number(state.adCreditsThisMonth) || 0);
  const adLabel = `📺 테스트 광고 보고 +1 크레딧${adCount ? ` · 이번 달 ${adCount}회` : ""}`;
  if ($("#watchAdButton")) {
    $("#watchAdButton").textContent = adLabel;
    $("#watchAdButton").hidden = true;
  }
  if ($("#watchAdButtonProfile")) {
    $("#watchAdButtonProfile").textContent = adLabel;
    $("#watchAdButtonProfile").hidden = true;
  }
}

function applyCreditWallet(wallet, shouldRender = true) {
  if (!wallet || !Number.isFinite(Number(wallet.credits))) return false;
  state.credits = Number(wallet.credits);
  state.creditMonth = wallet.creditMonth || CREDIT_POLICY.monthKey();
  state.adCreditsThisMonth = Number(wallet.adCreditsThisMonth) || 0;
  state.urgentCoupons = Number(wallet.urgentCoupons) || 0;
  state.creditWalletServer = true;
  saveState();
  if (shouldRender) renderCredits();
  return true;
}

async function refreshCreditWallet() {
  if (!state.sessionToken || !state.user.serverAuthed) return { ok: false, skipped: true };
  try {
    const response = await apiFetch(`${API_BASE}/api/credits-status`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '크레딧 조회 실패');
    applyCreditWallet(data.wallet);
    return { ok: true, wallet: data.wallet };
  } catch (error) {
    console.warn('credit wallet refresh failed:', error);
    return { ok: false, error: error.message };
  }
}

/* ====== 월 단위 크레딧 정책 ======
 * 매월 첫 실행에 기본 3개로 재설정한다.
 * 광고 보상만 3개를 초과할 수 있고, 다음 달로 이월되지 않는다. */
const CREDIT_POLICY = window.CrewSwapCreditPolicy;
const CREDIT_CAP = CREDIT_POLICY.BASE_MONTHLY_CREDITS;

function regenCredits() {
  if (state.sessionToken && state.user.serverAuthed) {
    refreshCreditWallet();
    return { changed: false, server: true };
  }
  const result = CREDIT_POLICY.reconcileMonth(state);
  delete state.lastCreditAt;
  if (!result.changed) return result;
  saveState();
  renderCredits();
  if (result.changedMonth) showToast("새 달 기본 크레딧 3개가 충전되었습니다.");
  return result;
}

function creditRegenHint() {
  if (isPremiumUser()) return "PRO 이용 중 · 스왑 등록과 정식 요청 크레딧 무제한";
  const adCount = Math.max(0, Number(state.adCreditsThisMonth) || 0);
  return `이번 달 기본 ${CREDIT_CAP}개${adCount ? ` · 광고 시청 ${adCount}회` : ""} · 다음 달 1일 3개로 재설정`;
}

let rewardAdTimer = null;
let rewardAdRunning = false;

function openRewardAd() {
  if (isPremiumUser()) {
    showToast("PRO 이용 중에는 크레딧이 무제한입니다.");
    return;
  }
  regenCredits();
  rewardAdRunning = false;
  const status = $("#rewardAdStatus");
  const start = $("#rewardAdStartButton");
  const cancel = $("#rewardAdCancelButton");
  if (status) status.textContent = "재생을 누르면 5초 테스트가 시작됩니다.";
  if (start) {
    start.disabled = false;
    start.textContent = "테스트 광고 재생";
  }
  if (cancel) cancel.disabled = false;
  openGenericModal("rewardAdDialog", "rewardAdOverlay");
}

function closeRewardAd() {
  if (rewardAdRunning) return;
  if (rewardAdTimer) clearInterval(rewardAdTimer);
  rewardAdTimer = null;
  closeGenericModal("rewardAdDialog", "rewardAdOverlay");
}

function startRewardAd() {
  if (rewardAdRunning) return;
  rewardAdRunning = true;
  let seconds = 5;
  const status = $("#rewardAdStatus");
  const start = $("#rewardAdStartButton");
  const cancel = $("#rewardAdCancelButton");
  if (start) start.disabled = true;
  if (cancel) cancel.disabled = true;
  if (status) status.textContent = `테스트 광고 재생 중 · ${seconds}초`;

  rewardAdTimer = setInterval(() => {
    seconds--;
    if (seconds > 0) {
      if (status) status.textContent = `테스트 광고 재생 중 · ${seconds}초`;
      return;
    }
    clearInterval(rewardAdTimer);
    rewardAdTimer = null;
    CREDIT_POLICY.grantAdCredit(state);
    saveState();
    renderCredits();
    rewardAdRunning = false;
    closeGenericModal("rewardAdDialog", "rewardAdOverlay");
    showToast("테스트 광고 시청 완료 · 이번 달 크레딧 +1");
  }, 1000);
}

function renderMetrics() {
  const usage = window.CrewSwapUsage?.summary(state.user.crewType, state.user, currentRules());
  if (!usage) return;
  const card = document.getElementById("profileSwapCard");
  const status = document.getElementById("profileSwapStatus");
  const counts = document.getElementById("profileSwapCounts");
  const warning = document.getElementById("profileSwapWarning");
  if (!card || !status || !counts || !warning) return;
  card.classList.toggle("is-limit", usage.level === "limit");
  card.classList.toggle("is-over", usage.level === "over");
  status.textContent = usage.status;
  counts.hidden = !usage.limited;
  if (usage.limited) {
    document.getElementById("profileSwapMonthly").textContent = `${usage.monthly.used} / ${usage.monthly.limit}회`;
    document.getElementById("profileSwapYearly").textContent = `${usage.yearly.used} / ${usage.yearly.limit}회`;
  }
  warning.textContent = usage.limited ? usage.warning : "운항승무원은 별도 SWAP 횟수 제한이 없습니다.";
}

function renderAvailableMonths() {
  const el = document.getElementById("availableMonths");
  if (!el) return;
  const months = availableMonths();
  // 1개 이하면 칩 영역 숨김 (의미 없음)
  if (months.length <= 1) { el.innerHTML = ""; el.style.display = "none"; return; }
  el.style.display = "";
  el.innerHTML = months.map(m => {
    const [y, mm] = m.split("-").map(Number);
    const count = state.schedules.filter(s => (s.month || state.currentMonth) === m).length;
    const isActive = m === state.currentMonth;
    return `<button type="button" class="month-chip${isActive ? " is-active" : ""}" data-month="${m}">${y}/${mm} <small>(${count})</small></button>`;
  }).join("");
  el.querySelectorAll(".month-chip").forEach(b => {
    b.onclick = () => {
      if (state.currentMonth === b.dataset.month) return;
      state.currentMonth = b.dataset.month;
      saveState();
      renderAll();
    };
  });
}

function renderCalendar() {
  const grid = $("#calendarGrid");
  $("#calendarMonthLabel").textContent = curMonthLabel();
  renderAvailableMonths();
  grid.innerHTML = "";
  const cum = calcCumulative();

  // 시작 요일 offset (월화수목금토일 그리드 기준)
  const startWeekday = firstWeekdayOfCurrentMonth(); // 0=일 ... 6=토
  const offset = (startWeekday + 6) % 7; // 월=0, ..., 일=6
  for (let i = 0; i < offset; i++) {
    const empty = document.createElement("div");
    empty.className = "calendar-day calendar-empty";
    grid.appendChild(empty);
  }

  const dayCount = daysInCurrentMonth();
  for (let day = 1; day <= dayCount; day++) {
    const s = getSchedule(day);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "calendar-day";
    cell.dataset.day = String(day);
    if (state.selectedDays.has(dayKey(day))) cell.classList.add("is-selected");
    if (isWeekend(day)) cell.classList.add("is-weekend");
    if (isHoliday(day)) cell.classList.add("is-holiday");
    if (cum.warnDays.has(day)) cell.classList.add("is-warn-consec"); // ⚠ 연속근무 한도 임박 (calcCumulative 참고)
    // 👀 등록 글 카운트 — 다른 사용자가 이 날짜의 근무를 내놓은 스왑 글 건수
    // (post.offered.days에 해당 날짜가 포함된 글을 집계).
    // 날짜 숫자만 비교하면 11/7 글이 12/7 에도 세어진다(2026-11-20 Kay) — 월까지 맞춘다.
    const watcherCount = state.posts.filter(p => !isFriendDirectPost(p) && window.CrewSwapPostDates.dateKeysForPost(p).includes(dayKey(day))).length;
    cell.innerHTML = `
      <div class="date-number">
        <span>${day}</span>
        ${watcherCount ? `<span class="watchers">👀 ${watcherCount}</span>` : ""}
      </div>
    `;

    if (s) {
      // 패턴 띠 (해당 일이 패턴의 일부일 때) — 연속된 일자 구간만 한 띠로
      if (s.patternId) {
        const days = connectedPatternDays(s.patternId, day);
        const isStart = day === days[0];
        const isEnd = day === days[days.length - 1];
        const isSingle = days.length === 1;
        const band = document.createElement("div");
        const cls = BAND_CLASS[s.type] || "";
        band.className = `pattern-band ${cls} ${isSingle?"single": isStart?"start": isEnd?"end":""}`;
        cell.appendChild(band);
      }

      const pill = document.createElement("div");
      const tod = parseTimeOfDay(s.reportTime);
      // 다중 leg 페어링이면 전체 경유 표시
      const routeText = s.type === "ARRIVAL" && s.arrivalAirport
        ? `← ${s.arrivalAirport} 도착${s.arrivalTime ? ` ${s.arrivalTime}` : ""}`
        : s.routeSummary
        ? s.routeSummary
        : (s.dep && s.arr && s.dep !== s.arr ? `${s.dep}-${s.arr}` : s.layoverAirport ? `${s.layoverAirport} 체류` : "");
      pill.className = `schedule-pill ${PILL_CLASS[s.type] || ""}`;
      pill.innerHTML = `
        ${tod ? `<span class="pill-time-position">${tod}</span>` : ""}
        <strong>${s.title}${s.legs && s.legs > 1 ? ` <em style="font-style:normal;opacity:.7;font-size:10px;">(${s.legs}leg)</em>` : ""}</strong>
        ${routeText ? `<span class="pill-route">${routeText}</span>` : ""}
        ${s.reportTime && /^\d/.test(s.reportTime) ? `<small>${s.reportTime} check in</small>` : ""}
      `;
      cell.appendChild(pill);
    }

    cell.addEventListener("click", () => selectPattern(day));
    grid.appendChild(cell);
  }
}

// 선택한 근무 중 오늘보다 이전 날짜가 있는지 — 지난 근무는 교환할 수 없다.
function selectionHasPastDuty(schedules) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return schedules.some(s => {
    const d = dayToDate(s.day, s.month);
    return d && d < today;
  });
}

/* ====== 레이오버 호텔 ======
   내용은 서버 DB 에만 있다(공개 저장소·웹 파일에 넣지 않는다). 해외에서 통신이 안 될 때를 위해
   받은 내용을 계정별로 기기에 보관한다. */
const HOTEL_CACHE_KEY = "crewswap_hotels";
const HOTEL_FIELDS = [["toHotel", "공항→호텔"], ["toAirport", "호텔→공항"], ["meal", "식사"], ["wifi", "와이파이"], ["room", "객실"],
  ["gymPool", "피트니스·수영장"], ["laundry", "세탁"], ["perks", "할인·편의"], ["family", "가족 동반"], ["entry", "입국 서류"], ["note", "참고"]];
let _hotelCode = null, _hotelsAsked = false;

function cachedHotels() {
  try {
    const c = JSON.parse(localStorage.getItem(HOTEL_CACHE_KEY) || "null");
    return c && state.user.email && c.email === state.user.email ? c.hotels : {};
  } catch { return {}; }
}

async function loadHotels() {
  renderHotels();
  try {
    const res = await apiFetch(`${API_BASE}/api/hotels-get`);
    if (!res.ok) return;
    const { hotels } = await res.json();
    localStorage.setItem(HOTEL_CACHE_KEY, JSON.stringify({ email: state.user.email, hotels }));
    renderHotels();
  } catch { /* 통신이 안 되면 보관해 둔 내용을 그대로 보여준다 */ }
}

function renderHotels() {
  const hotels = cachedHotels();
  const codes = Object.keys(hotels).sort();
  $("#hotelChips").innerHTML = codes.map(c =>
    `<button type="button" class="hotel-chip${c === _hotelCode ? " is-on" : ""}" data-hotel="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("");
  const h = hotels[_hotelCode];
  if (!h) {
    $("#hotelDetail").innerHTML = `<p class="empty-state">${!codes.length ? "호텔 정보를 불러오지 못했어요. 로그인과 인터넷 연결을 확인해 주세요."
      : _hotelCode ? `${escapeHtml(_hotelCode)} 호텔 정보는 아직 없어요.` : "위에서 공항을 골라 주세요."}</p>`;
    return;
  }
  $("#hotelDetail").innerHTML = `<div class="hotel-card">
    <h3>${escapeHtml(_hotelCode)} · ${escapeHtml(h.hotel)}</h3>
    <p class="hotel-updated">최종 수정일 ${escapeHtml(h.updated)}</p>
    <p><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${h.hotel.replace(/\s*\(.*\)/, "")} ${h.address}`)}" target="_blank" rel="noopener">📍 ${escapeHtml(h.address)}</a></p>
    ${h.tel ? `<p><a href="tel:${escapeHtml(h.tel.replace(/[^+\d]/g, ""))}">📞 ${escapeHtml(h.tel)}</a></p>` : ""}
    <dl>${HOTEL_FIELDS.filter(([k]) => h[k]).map(([k, label]) => `<dt>${label}</dt><dd>${escapeHtml(h[k])}</dd>`).join("")}</dl>
  </div>`;
}

// 고른 근무에서 묵는 공항 — 체류 표시가 있거나, 도착한 곳에서 다음 근무를 시작하는 경우.
function layoverStations(ss) {
  // 처음 쓰는 기기는 보관본이 없다 — 한 번만 받아 온 뒤 다시 그린다.
  if (!_hotelsAsked && state.sessionToken && !Object.keys(cachedHotels()).length) {
    _hotelsAsked = true;
    loadHotels().then(() => { if (Object.keys(cachedHotels()).length) renderSelection(); });
  }
  const legs = ss.filter(s => s.dep && s.arr);
  const codes = ss.map(s => s.layoverAirport).concat(legs.slice(1).map((s, i) => legs[i].arr === s.dep ? s.dep : null));
  return [...new Set(codes)].filter(c => c && cachedHotels()[c]);
}

function renderSelection() {
  const ss = selectedSchedules();
  const has = ss.length > 0;
  const hasPast = has && selectionHasPastDuty(ss);
  // 훈련·지상근무·임시코드는 회사 지정 근무라 교환 대상이 아니다 — 버튼부터 막는다(2026-11-20 Kay).
  const locked = has ? ss.find(s => s.lockReason) : null;
  const lockedTitle = locked ? `${schedMonthNum(locked)}/${locked.day} ${locked.lockReason}` : "";
  const checks = has ? checkRulesForSelection() : [];
  const failItems = checks.filter(c => c.status === "FAIL");
  const hasFail = failItems.length > 0;
  const regBtn = $("#registerSelectionButton");
  const pending = !!state.pendingRequestPostId;
  if (pending) {
    // 의향묻기/요청하기로 진입한 상태 — 버튼이 '스왑 올리기'가 아니라 진행 버튼으로 바뀜
    regBtn.textContent = state.pendingRequestType === "ask" ? "의향묻기로 진행 →" : "요청하기로 진행 →";
    regBtn.disabled = !has || hasPast || !!locked;
    regBtn.title = hasPast ? "이미 지난 근무는 교환할 수 없습니다" : lockedTitle;
  } else {
    regBtn.textContent = state.guideFlow === "post" ? "다음: 희망 조건 입력 →" : "이 근무로 스왑 올리기";
    /* 규정에 걸려도 등록은 막지 않는다. 앱의 판정은 사전 검토일 뿐이고 최종 판단은 회사가
       한다 — 앱이 잘못 걸러서 멀쩡한 스왑을 못 올리는 쪽이 더 나쁘다. 걸린 항목은 위
       목록에 그대로 보인다. 지난 근무는 규정이 아니라 사실의 문제라 그대로 막는다. */
    // 레이오버 일부만 고른 것은 규정이 아니라 조합 자체가 불가능해 지난 근무처럼 막는다.
    const partialTrip = checks.find(c => c.blocking);
    regBtn.disabled = !has || hasPast || !!locked || !!partialTrip;
    regBtn.title = hasPast ? "이미 지난 근무는 교환할 수 없습니다"
      : locked ? lockedTitle
      : partialTrip ? partialTrip.detail
      : hasFail ? `규정 확인 필요: ${failItems.map(c => c.label).join(", ")}` : "";
  }
  $("#clearSelectionButton").disabled = !has;
  if (!has) {
    $("#selectedSummary").className = "empty-state";
    $("#selectedSummary").textContent = "달력에서 패턴을 눌러 선택하세요.";
    $("#ruleCheck").innerHTML = "";
    return;
  }
  // 날짜가 이어지지 않은 선택은 서로 다른 패턴이라 각각 별개의 글로 등록된다.
  // 예전에는 전부 한 덩어리로 요약해 보여줘서, 통으로 하나의 스왑이 올라간다고 오해하기 쉬웠다.
  const groups = selectedScheduleGroups();
  const patternHtml = groups.map(g => {
    const blockMin = g.reduce((sum, s) => sum + flightMinutesOf(s), 0);
    const dutyMin = g.reduce((sum, s) => sum + dutyMinutesOf(s), 0);
    const gdd = dDayInfo(g[0].day, g[0].month);
    const gddText = gdd.expired ? "마감됨" : `${companyDeadlineDueText(gdd)}까지`;
    return `
    <div class="pattern-summary">
      <strong>${patternTitleFor(g)}</strong>
      <div class="meta">
        <span>승무(BLH) <b>${formatHM(blockMin)}</b></span>
        <span>근무 <b>${formatHM(dutyMin)}</b></span>
        <span>일수 <b>${g.length}일</b></span>
        <span>회사 제출 <b>${gddText}</b></span>
      </div>
    </div>`;
  }).join("");

  $("#selectedSummary").className = "";
  $("#selectedSummary").innerHTML = `
    ${groups.length > 1 ? `<div class="split-notice">📌 패턴마다 따로 올라가 <strong>${groups.length}개의 별개 스왑</strong>으로 나뉘어 등록됩니다${isPremiumUser() ? "" : ` · <strong>${groups.length}크레딧</strong> 사용`}</div>` : ""}
    ${patternHtml}
    ${groups.flatMap(layoverStations).filter((c, i, a) => a.indexOf(c) === i).map(c => `<button type="button" class="secondary-button hotel-open" data-hotel="${c}">🏨 ${c} 호텔 정보</button>`).join("")}
    <div class="selected-list">
      ${ss.map(s => {
        return `
        <div class="selected-item">
          <strong>${schedMonthNum(s)}/${s.day} · ${s.title}</strong>
          <dl>
            <div><dt>유형</dt><dd>${s.type}${s.routeSummary ? ` · ${s.routeSummary}${s.legs?` (${s.legs}leg)`:""}` : s.dep ? ` · ${s.dep}-${s.arr}` : s.layoverAirport ? ` · ${s.layoverAirport}` : ""}</dd></div>
            ${s.reportTime ? `<div><dt>check in</dt><dd>${s.reportTime}</dd></div>` : ""}
            ${s.releaseTime ? `<div><dt>check out</dt><dd>${s.releaseTime}</dd></div>` : ""}
            <div><dt>편조</dt><dd>${s.crewComposition || "-"}</dd></div>
            ${s.aircraft ? `<div><dt>기종/자격</dt><dd>${s.aircraft}${s.requiresEdto?" · EDTO":""}${s.requiresCat3?" · CAT III":""}</dd></div>` : ""}
          </dl>
        </div>`;
      }).join("")}
    </div>
  `;
}

function renderRuleCheck() {
  const checks = checkRulesForSelection();
  if (checks.length === 0) { $("#ruleCheck").innerHTML = ""; return; }
  const rule = currentRules();
  const ruleLabel = rule.label || `${AIRLINE_LABELS[state.user.airline] || state.user.airline} ${CREWTYPE_LABELS[state.user.crewType] || state.user.crewType}`;
  const failCount = checks.filter(c => c.status === "FAIL").length;
  const warnCount = checks.filter(c => c.status === "WARN").length;
  // 앱이 확인하지 못한 항목은 "모두 통과"에 섞지 않는다 — 사용자가 다 봤다고 믿게 된다.
  const unknownCount = checks.filter(c => c.status === "UNKNOWN").length;
  const statusSummary = failCount > 0
    ? `<span class="rule-summary-badge fail">불가 ${failCount}건</span>`
    : warnCount > 0
    ? `<span class="rule-summary-badge warn">확인 ${warnCount}건</span>`
    : unknownCount > 0
    ? `<span class="rule-summary-badge warn">확인 불가 ${unknownCount}건</span>`
    : `<span class="rule-summary-badge pass">모두 통과</span>`;
  $("#ruleCheck").innerHTML = `
    <div class="rule-check-header">
      <div class="rule-check-title">
        <span class="rule-scope-badge">${ruleLabel}</span>
        <strong>회사 룰 사전 체크</strong>
      </div>
      ${statusSummary}
    </div>
    ${checks.map((c, i) => `
      <div class="rule-row ${c.status.toLowerCase()}" data-rule-idx="${i}" style="cursor:${c.ref ? "pointer" : "default"}">
        <div style="flex:1;">
          <strong style="display:block;font-size:12px;">${c.label}${c.ref ? ' <span style="font-size:10px;opacity:.6;">▼ 규정 보기</span>' : ""}</strong>
          <span style="font-size:11px;color:var(--muted);">${c.detail}</span>
          ${c.ref ? `<div class="rule-ref-text" id="ruleRef${i}" style="display:none;margin-top:6px;padding:6px 8px;background:var(--bg-card);border-left:3px solid var(--border);font-size:11px;line-height:1.5;border-radius:4px;">${c.ref}</div>` : ""}
        </div>
        <span class="verdict">${c.status === "PASS" ? "통과" : c.status === "WARN" ? "확인" : c.status === "FAIL" ? "불가" : c.status === "UNKNOWN" ? "미확인" : "-"}</span>
      </div>
    `).join("")}
    <p class="disclaimer"><strong>본 결과는 회사 최종 승인 전 사전 검토용입니다.</strong><br>실제 가능 여부는 회사 시스템 및 규정에 따라 달라질 수 있습니다.</p>
  `;
  // 규정 원본 토글
  checks.forEach((c, i) => {
    if (!c.ref) return;
    const row = document.querySelector(`[data-rule-idx="${i}"]`);
    if (row) row.addEventListener("click", () => {
      const ref = $(`#ruleRef${i}`);
      if (ref) ref.style.display = ref.style.display === "none" ? "block" : "none";
    });
  });
}

// "아무거나"(어떤 유형이든), "비행(전체)"(모든 비행)는 배타적 마스터 토글
const MASTER_WANTED_TYPES = ["아무거나", "비행(전체)"];

// 칩 선택 상태만 DOM 클래스로 반영 (innerHTML 재생성 금지 — 빠른 탭 시 터치 엉킴 방지)
function syncWantedChipStates() {
  const w = $("#wantedTypeChips");
  if (w) w.querySelectorAll("button").forEach(b => {
    b.classList.toggle("is-active", state.wantedTypes.has(b.dataset.type));
  });
  const tw = $("#wantedTimeChips");
  if (tw) tw.querySelectorAll("button").forEach(b => {
    b.classList.toggle("is-active", state.wantedTimes.has(b.dataset.time));
  });
}

let _wantedChipsBuilt = false;
function renderWantedChips() {
  const w = $("#wantedTypeChips");
  if (!w) return;
  // 최초 1회만 DOM 생성 + 이벤트 바인딩 (이후엔 클래스만 갱신)
  if (!_wantedChipsBuilt) {
    w.innerHTML = WANTED_TYPE_OPTIONS.map(t =>
      `<button type="button" data-type="${t}">${wantedTypeLabel(t)}</button>`
    ).join("");
    w.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
      const t = b.dataset.type;
      const isMaster = MASTER_WANTED_TYPES.includes(t);
      if (state.wantedTypes.has(t)) {
        state.wantedTypes.delete(t);
      } else if (isMaster) {
        state.wantedTypes.clear();
        state.wantedTypes.add(t);
      } else {
        MASTER_WANTED_TYPES.forEach(m => state.wantedTypes.delete(m));
        state.wantedTypes.add(t);
      }
      syncWantedChipStates();
      renderPostFooter();
    }));
    const tw = $("#wantedTimeChips");
    if (tw) tw.querySelectorAll("button").forEach(b => {
      b.addEventListener("click", () => {
        const t = b.dataset.time;
        if (state.wantedTimes.has(t)) state.wantedTimes.delete(t);
        else state.wantedTimes.add(t);
        syncWantedChipStates();
        renderPostFooter();
      });
    });
    _wantedChipsBuilt = true;
  }
  syncWantedChipStates();
}

function syncOfferedSlot() {
  const slot = $("#offeredSlot");
  if (state.editingPostId) {
    const post = state.myPosts.find(p => p.id === state.editingPostId);
    if (post) {
      slot.className = "slot-card filled is-editing";
      slot.innerHTML = `
        <strong>✏️ 수정 중인 글: ${escapeHtml(post.offered.patternName)}</strong>
        <div>${post.offered.summary || ""}</div>
        <div class="slot-meta">
          <span>오퍼/크레딧은 변경 불가 — 희망 조건만 아래에서 수정</span>
        </div>
      `;
      return;
    }
  }
  const ss = selectedSchedules();
  if (ss.length === 0) {
    slot.className = "slot-card empty";
    slot.innerHTML = `
      <div>달력에서 패턴을 선택하면 자동 입력됩니다.</div>
      <button class="link-button" id="goToCalendar">달력으로 이동 →</button>
    `;
    $("#goToCalendar").onclick = () => switchTab("schedule", { preserveSelection: true });
  } else {
    const totalBlock = ss.reduce((sum, s) => sum + flightMinutesOf(s), 0);
    slot.className = "slot-card filled";
    const routes = ss.map(s => s.routeSummary || (s.dep&&s.arr ? `${s.dep}-${s.arr}` : s.layoverAirport ? `LAYOV ${s.layoverAirport}` : s.type)).join(" · ");
    const totalLegs = ss.reduce((sum, s) => sum + (s.legs || (s.dep && s.arr ? 1 : 0)), 0);
    slot.innerHTML = `
      <strong>${patternTitleFor(ss)}</strong>
      <div>${ss.map(s => s.title).join(" · ")}</div>
      <div style="font-size:11px;color:var(--muted);margin-top:4px;">${routes}</div>
      <div class="slot-meta">
        ${ss[0].aircraft ? `<span>${ss[0].aircraft}</span>` : ""}
        ${ss.some(s=>s.requiresEdto) ? `<span>EDTO</span>` : ""}
        ${ss.some(s=>s.requiresCat3) ? `<span>CAT III</span>` : ""}
        <span>승무 ${formatHM(totalBlock)}</span>
        <span>${ss.length}일${totalLegs>ss.length?` · ${totalLegs}leg`:""}</span>
      </div>
      <button class="link-button" id="editOfferedSlot" style="margin-top:8px;">✏️ 선택 수정하러 가기 →</button>
    `;
    document.getElementById("editOfferedSlot").onclick = () => switchTab("schedule", { preserveSelection: true });
  }
  renderPostFooter();
}

// 선택된 스케줄들의 유형이 섞여 있으면 "혼합 패턴"으로, 같으면 기존처럼 표시
function patternTitleFor(ss) {
  const range = `${schedMonthNum(ss[0])}/${ss[0].day}~${schedMonthNum(ss.at(-1))}/${ss.at(-1).day}`;
  const types = [...new Set(ss.map(s => s.type))];
  if (types.length === 1) return `${range} · ${types[0]} 패턴`;
  return `${range} · ${types.join("→")} 혼합 패턴`;
}

// 희망 조건 표시 — 새 방식(memo) 우선, 구버전(구조화 필드) 호환
function wantedSummary(w) {
  if (!w) return "";
  if (w.memo) return w.memo;
  const parts = [];
  if (w.types && w.types.length) parts.push(w.types.map(wantedTypeLabel).join(" / "));
  if (w.time && w.time.length) parts.push(w.time.join(", "));
  if (w.excludedAirports && w.excludedAirports.length) parts.push(w.excludedAirports.join("/") + " 제외");
  return parts.join(" · ") || "조건 없음";
}

/* 근무표를 다시 불러올 때마다, 올려둔 글이 아직 '내 근무'인지 대조한다.
 *
 * 앱 밖에서 스케줄이 바뀌면 — 동기와 직접 바꾸거나 회사가 바꾸거나 — 글에 적힌 근무는
 * 이미 내 것이 아닌데 글은 그대로 남는다. 그걸 보고 요청을 보낸 사람은 성사될 수 없는
 * 스왑에 크레딧을 쓴다. 서버는 회사 스케줄을 볼 수 없으므로 앱이 근무표를 다시 불러오는
 * 이 순간이 유일한 관문이다.
 *
 * 내리는 건 서버 쪽 status 를 바꾸는 것이라, 누르지 않아도 다른 사람 목록에서 먼저
 * 사라진다. 회사가 바꾼 것이지 본인이 마음을 바꾼 게 아니므로 크레딧은 전액 돌려준다. */
async function reconcileMyPostsWithRoster() {
  const sync = window.CrewSwapRosterSync;
  if (!sync || !state.myPosts.length || !state.schedules.length) return;
  const stale = sync.findStalePosts(state.myPosts.filter(p => !p.friendDirect), state.schedules, state.currentMonth);
  if (!stale.length) return;

  const withdrawn = [];
  for (const { post, changes } of stale) {
    // 구버전 글은 서버에서 내릴 수단이 없다. 지우지 말고 알리기만 한다.
    if (!post.deleteToken) { post.rosterChanged = changes; continue; }
    try {
      const response = await apiFetch(`${API_BASE}/api/posts-delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: post.id, deleteToken: post.deleteToken, reason: "roster-changed" }),
      });
      const result = await response.json().catch(() => ({}));
      if (result.wallet) applyCreditWallet(result.wallet);
      if (!response.ok) continue;
      _deletedPostIds.add(post.id);
      withdrawn.push({ post, changes, refunded: Number(result.refunded) || 0,
        couponRefunded: Number(result.couponRefunded) || 0 });
    } catch (e) {
      // 네트워크 실패면 그대로 둔다 — 다음 불러오기 때 다시 잡힌다.
      console.warn("근무표 변경 자동 내림 실패:", e);
    }
  }
  if (!withdrawn.length) { renderMyPosts(); return; }

  const ids = new Set(withdrawn.map(w => w.post.id));
  state.myPosts = state.myPosts.filter(p => !ids.has(p.id));
  for (const { post, changes, refunded, couponRefunded } of withdrawn) {
    const days = changes.map(c => `${Number(c.month.slice(5))}/${c.day} ${c.before} → ${c.after}`).join("\n");
    const back = [
      refunded > 0 ? `크레딧 ${refunded}개 전액 복원` : "",
      couponRefunded > 0 ? `급구 쿠폰 ${couponRefunded}장 복구` : "",
    ].filter(Boolean).join(" · ");
    state.alerts.unshift({
      kind: "urgent",
      goTo: "myPostsManager",
      title: "🔄 근무표가 바뀌어 스왑 글을 내렸습니다",
      body: `'${post.offered?.patternName || "스왑"}'의 근무가 회사 근무표에서 바뀌어 목록에서 내렸습니다.\n${days}${back ? `\n\n${back}` : ""}`,
      time: "방금",
      createdAt: new Date().toISOString(),
    });
  }
  saveState();
  renderMyPosts();
  renderCredits();
  renderAlerts();
  showToast(`근무표가 바뀐 스왑 글 ${withdrawn.length}건을 내렸습니다 — 알림을 확인해주세요`);
}

function renderMyPosts() {
  // 친구 직접 요청으로 생긴 비공개 글은 내가 올린 글이 아니라 목록에서 뺀다.
  // 날짜가 모두 지난 글도 뺀다(2026-11-22 Kay) — 서버 기록(환급 등)은 남긴다.
  const todayKey = ymd(today());
  const isPastPost = p => { const ks = window.CrewSwapPostDates?.dateKeysForPost(p) || []; return ks.length > 0 && ks.every(k => k < todayKey); };
  const myPosts = state.myPosts.filter(p => !p.friendDirect && !isPastPost(p));
  const el = $("#myPostList");
  if (!el) return;
  const section = $("#myPostSection");
  const title = $("#myPostTitle");
  const closeButton = $("#closeMyPostsManager");
  const menuCount = $("#myPostMenuCount");
  const managing = !!state.managingMyPosts;
  if (title) title.textContent = managing ? "📋 내가 올린 스왑 관리" : "📋 이미 올린 스케줄";
  if (closeButton) closeButton.hidden = !managing;
  if (menuCount) {
    menuCount.textContent = myPosts.length ? `${myPosts.length}건` : "";
  }
  if (myPosts.length === 0) {
    el.innerHTML = managing
      ? `<div class="empty-state">이 계정으로 등록한 스왑이 없습니다.</div>`
      : "";
    if (section) section.hidden = !managing;
    return;
  }
  if (section) section.hidden = false;
  el.innerHTML = myPosts.map(p => {
    const rd = p.registeredAt;
    const rdDisplay = (rd && rd.includes('T'))
      ? (() => { const d = new Date(rd); return `${d.getMonth()+1}/${d.getDate()} 등록`; })()
      : (rd || '');
    const creditSpent = CREDIT_POLICY.recordedSpend(p);
    const refundGranted = Object.prototype.hasOwnProperty.call(p, "refundGranted")
      ? p.refundGranted
      : creditSpent * 0.5;
    const refundedHistory = window.CrewSwapPostHistory.isRefundedHistory(p);
    const statusHtml = refundedHistory
      ? `<span class="my-post-status expired">마감됨${p.refunded ? (refundGranted > 0 ? ` · ${refundGranted}크레딧 환급` : creditSpent === 0 ? " · PRO 등록" : " · 환급 상한 도달") : ""}</span>`
      : `<span class="my-post-status done">등록 완료</span>`;
    return `
    <div class="my-post-card" data-my-post-id="${escapeHtml(p.id)}">
      <div class="my-post-head">
        <strong>${escapeHtml(p.offered.patternName)}</strong>
        ${statusHtml}
      </div>
      <div class="my-post-meta">
        <span>${escapeHtml(p.offered.type)} · ${escapeHtml(p.offered.summary || "")}</span>
        <span class="my-post-time">${rdDisplay}</span>
      </div>
      <details class="my-post-detail">
        <summary>자세히 보기 ▾</summary>
        <dl class="my-post-detail-dl">
          ${p.offered.reportTime ? `<div><dt>Check-in</dt><dd>${escapeHtml(p.offered.reportTime)}</dd></div>` : ""}
          ${p.offered.releaseTime ? `<div><dt>Check-out</dt><dd>${escapeHtml(p.offered.releaseTime)}</dd></div>` : ""}
          ${p.offered.flightMinutes ? `<div><dt>비행시간</dt><dd>${(p.offered.flightMinutes/60).toFixed(1)}h</dd></div>` : ""}
          ${p.offered.aircraft ? `<div><dt>기종</dt><dd>${escapeHtml(p.offered.aircraft)}${p.offered.edto?" · EDTO":""}${p.offered.cat3?" · CAT III":""}</dd></div>` : ""}
          ${p.offered.crewPublic ? `<div><dt>편조</dt><dd>${escapeHtml(p.offered.crewPublic)}</dd></div>` : ""}
          <div><dt>희망 조건</dt><dd>${escapeHtml(wantedSummary(p.wanted))}</dd></div>
        </dl>
      </details>
      ${refundedHistory
        ? `<p class="hint" style="margin:8px 0 0;">이미 마감되어 크레딧 처리가 끝난 글입니다.</p>
          ${managing ? `<button class="delete-post-history-button" data-my-post-id="${escapeHtml(p.id)}">기록 삭제</button>` : ""}`
        : `<div class="my-post-btn-row">
        <button class="secondary-button edit-post-button" data-my-post-id="${escapeHtml(p.id)}">희망 조건 수정</button>
        <button class="cancel-post-button" data-my-post-id="${escapeHtml(p.id)}">${creditSpent > 0 ? `등록 취소 · 최대 ${creditSpent}크레딧 환급` : "등록 취소 · PRO 등록"}</button>
      </div>`}
    </div>
  `;
  }).join("");
  el.querySelectorAll(".edit-post-button").forEach(b => {
    b.onclick = () => enterEditPostMode(b.dataset.myPostId);
  });
  el.querySelectorAll(".cancel-post-button").forEach(b => {
    b.onclick = async () => {
      const pid = b.dataset.myPostId;
      const post = state.myPosts.find(x => x.id === pid);
      if (!post) return;
      // 방어: 이미 마감/환급된 글은 취소 재환급 불가 (중복 환급 차단)
      if (post.status === "expired" || post.refunded) {
        showToast("이미 마감되어 환급된 글입니다.");
        renderMyPosts();
        return;
      }
      const creditSpent = CREDIT_POLICY.recordedSpend(post);
      const creditNote = creditSpent > 0
        ? `기본 크레딧이 3개 미만일 때만 최대 ${creditSpent}크레딧이 환급됩니다.`
        : "PRO 무제한으로 등록한 글이라 크레딧 변동은 없습니다.";
      if (!confirm(`"${escapeHtml(post.offered.patternName)}" 등록을 취소하시겠습니까?\n${creditNote}`)) return;
      if (!post.deleteToken) { showToast("구버전 글은 서버에서 취소할 수 없습니다."); return; }
      let result;
      try {
        const response = await apiFetch(`${API_BASE}/api/posts-delete`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: pid, deleteToken: post.deleteToken, reason: "cancelled" }),
        });
        result = await response.json().catch(() => ({}));
        if (result.wallet) applyCreditWallet(result.wallet);
        if (!response.ok) { showToast(result.error || "등록 취소 실패 — 다시 시도해주세요."); return; }
      } catch (e) { showToast("등록 취소 실패 — 네트워크를 확인해주세요."); return; }
      _deletedPostIds.add(pid);
      state.myPosts = state.myPosts.filter(x => x.id !== pid);
      const refund = Number(result.refunded) || 0;
      saveState();
      renderMyPosts();
      renderCredits();
      showToast(creditSpent === 0
        ? "PRO 등록 취소 완료 — 크레딧 변동 없음"
        : refund > 0
        ? `등록 취소 완료 — ${refund}크레딧 환급됨`
        : "등록 취소 완료 — 기본 크레딧 상한(3개)이라 추가 환급 없음");
    };
  });
  el.querySelectorAll(".delete-post-history-button").forEach(b => {
    b.onclick = async () => {
      const pid = b.dataset.myPostId;
      const post = state.myPosts.find(x => x.id === pid);
      if (!window.CrewSwapPostHistory.isRefundedHistory(post)) return;
      if (!confirm(`"${escapeHtml(post.offered.patternName)}" 환급 완료 기록을 삭제하시겠습니까?\n크레딧은 변동되지 않습니다.`)) return;
      if (post.deleteToken) {
        try {
          await apiFetch(`${API_BASE}/api/posts-delete`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: pid, deleteToken: post.deleteToken }),
          });
        } catch (e) { console.warn("refunded post history delete failed:", e); }
      }
      _deletedPostIds.add(pid);
      state.myPosts = window.CrewSwapPostHistory.remove(state.myPosts, pid);
      saveState();
      renderMyPosts();
      showToast("환급 완료 기록을 삭제했습니다. 크레딧은 변동되지 않습니다.");
    };
  });
}

function enterEditPostMode(postId) {
  const post = state.myPosts.find(p => p.id === postId);
  if (!post) return;
  resetScheduleSelection(false);
  state.editingPostId = postId;
  switchTab("post");
  syncOfferedSlot();
  const memo = document.getElementById("postMemo");
  // 새 글은 memo, 구버전 글은 구조화 필드를 텍스트로 변환해서 채움
  if (memo) memo.value = post.wanted.memo || wantedSummary(post.wanted).replace("조건 없음", "");
  const urgentBox = document.getElementById("postUrgent");
  if (urgentBox) urgentBox.checked = false;
  saveState();
  renderPostFooter();
}

function exitEditPostMode() {
  state.editingPostId = null;
  state.editingMemo = null;
  // 수정하던 문구와 급구 체크가 새 글 화면에 남으면 저장된 것처럼 보인다.
  const memo = document.getElementById("postMemo");
  if (memo) memo.value = "";
  const urgentBox = document.getElementById("postUrgent");
  if (urgentBox) urgentBox.checked = false;
  saveState();
  syncOfferedSlot();
  renderPostFooter();
}

// 급구 쿠폰은 PRO 무제한과 무관한 별도 소모품이라, 잔량과 필요 수를 그대로 보여준다.
function renderUrgentOption(postCount) {
  const box = document.getElementById("postUrgent");
  const note = document.getElementById("postUrgentNote");
  if (!box || !note) return;
  const have = state.urgentCoupons || 0;
  const need = Math.max(1, postCount || 1);
  const enough = have >= need;
  if (!enough) box.checked = false;
  box.disabled = !enough;
  box.closest(".urgent-toggle")?.classList.toggle("is-locked", !enough);
  note.textContent = enough
    ? `등급이 맞는 승무원 전원에게 즉시 알림 · 쿠폰 ${need}장 사용 (보유 ${have}장)`
    : `급구 쿠폰이 없습니다 (필요 ${need}장 · 보유 ${have}장) — 내 정보에서 구매`;
}

function renderPostFooter() {
  const editing = !!state.editingPostId;
  const ss = selectedSchedules();
  const hasOffered = editing || ss.length > 0;

  const submitBtn = $("#submitPostButton");
  const existingBanner = document.getElementById("editPostBanner");
  const urgentBlock = document.querySelector(".urgent-block");
  if (urgentBlock) urgentBlock.hidden = false;
  if (editing) {
    // 이미 급구인 글은 다시 쿠폰을 쓸 일이 없으므로 체크칸을 감춘다.
    const editingPost = state.myPosts.find(p => p.id === state.editingPostId);
    if (urgentBlock) urgentBlock.hidden = !!editingPost?.urgent;
    if (!editingPost?.urgent) renderUrgentOption(1);
    submitBtn.textContent = $("#postUrgent")?.checked ? "수정 완료 · 급구 전환 (쿠폰 1장)" : "희망 조건 수정 완료";
    if (!existingBanner) {
      const banner = document.createElement("div");
      banner.id = "editPostBanner";
      banner.className = "notice";
      banner.style.marginBottom = "10px";
      banner.innerHTML = `✏️ 기존 글의 희망 조건을 수정 중입니다 (오퍼/크레딧 변경 없음, 급구 전환 시 쿠폰 1장). <button type="button" id="cancelEditPostButton" class="secondary-button" style="margin-left:8px;">취소</button>`;
      submitBtn.parentElement.insertBefore(banner, submitBtn);
      document.getElementById("cancelEditPostButton").onclick = exitEditPostMode;
    }
  } else {
    // 날짜가 이어지지 않으면 여러 글로 나뉘어 등록되므로 크레딧도 그만큼 든다.
    const postCount = Math.max(1, selectedScheduleGroups().length);
    submitBtn.textContent = isPremiumUser()
      ? (postCount > 1 ? `${postCount}건 등록하기 · PRO 무제한` : "등록하기 · PRO 무제한")
      : (postCount > 1 ? `${postCount}건 등록하기 · ${postCount}크레딧` : "등록하기 · 1크레딧");
    // 상단 '등록 비용' 요약도 실제 건수에 맞춘다 (예전에는 항상 '무료 1크레딧' 고정)
    const costValue = document.getElementById("previewCostValue");
    const costNote = document.getElementById("previewCostNote");
    if (costValue) costValue.textContent = isPremiumUser()
      ? (postCount > 1 ? `${postCount}건 · PRO 무제한` : "PRO 무제한")
      : (postCount > 1 ? `${postCount}건 · ${postCount}크레딧` : "무료 1크레딧");
    if (costNote) costNote.textContent = postCount > 1
      ? "패턴마다 글이 나뉩니다"
      : (isPremiumUser() ? "PRO 이용 중" : "PRO는 무제한");
    renderUrgentOption(postCount);
    if (existingBanner) existingBanner.remove();
  }

  if (!hasOffered) {
    $("#postRuleCheck").innerHTML = `<h4>회사 룰 사전 체크</h4><p class="hint">달력에서 패턴을 선택하면 룰 체크가 표시됩니다.</p><p class="hint">이미 올린 글을 고치려면 내 스왑 글의 「희망 조건 수정」을 눌러 주세요.</p>`;
    submitBtn.disabled = true;
    $("#saveDraftButton").disabled = !hasOffered;
    return;
  }
  if (editing) {
    submitBtn.disabled = false;
    $("#saveDraftButton").disabled = true;
    $("#postRuleCheck").innerHTML = `<p class="hint">희망 조건 수정 중에는 회사 룰 재검사를 하지 않습니다.</p>`;
    return;
  }
  const checks = checkRulesForSelection();
  const hasFail = checks.some(c => c.status === "FAIL");
  const hasWarn = checks.some(c => c.status === "WARN");
  // 규정 위반만으로는 막지 않는다(위 주석 참고). 크레딧이 없을 때만 막는다.
  submitBtn.disabled = !hasOffered || checks.some(c => c.blocking) || !CREDIT_POLICY.canSpend(state, 1, isPremiumUser());
  $("#saveDraftButton").disabled = !hasOffered;

  const hasUnknown = checks.some(c => c.status === "UNKNOWN");
  const headerNote = hasFail
    ? `<span class="rule-header-note fail">불가 항목 있음 — 회사에서 반려될 수 있습니다</span>`
    : hasWarn
    ? `<span class="rule-header-note warn">확인 항목 있음 — 등록 후 회사 문의 필요</span>`
    : hasUnknown
    ? `<span class="rule-header-note warn">앱이 확인하지 못한 항목 있음 — 회사 시스템에서 확인 필요</span>`
    : `<span class="rule-header-note pass">모두 통과</span>`;

  $("#postRuleCheck").innerHTML = `
    <div class="rule-check-header">
      <div class="rule-check-title">
        <strong>회사 룰 사전 체크</strong>
        <span class="hint" style="font-size:11px;">✗ 불가 · ⚠ 확인 — 모두 등록은 가능하며 회사 승인에서 갈립니다</span>
      </div>
      ${headerNote}
    </div>
    <div class="rule-grid">
      ${checks.map(c => `<div class="${c.status.toLowerCase()}">${c.status==="PASS"?"✓":c.status==="WARN"?"⚠":c.status==="FAIL"?"✗":"–"} ${c.label}</div>`).join("")}
    </div>
  `;
}

// 편조구성원(동료 이름): PRO는 상호 수락 전에도 바로 보이지만(서버가 posts-get
// 응답에 offered.crewPublic을 포함), 무료 사용자에게는 서버가 애초에 이 필드를
// 보내지 않는다. 그래서 없으면 "PRO면 바로, 아니면 상호 수락 후" 안내만 보여준다.
function crewPublicHtml(offered) {
  if (offered.crewPublic) {
    return `<div class="match-crew-public"><small>편조</small><span>${escapeHtml(offered.crewPublic)}</span></div>`;
  }
  return `<div class="match-crew-locked">🔒 편조구성원 — 상호 수락 후 공개</div>`;
}

function matchPostDetailsHtml(offered) {
  const rows = window.CrewSwapPostDetails.rows(offered);
  return `
    <details class="match-flight-detail">
      <summary>운항 상세 보기 ▾</summary>
      <div class="match-flight-detail-list">
        ${crewPublicHtml(offered)}
        ${rows.map(row => {
          const times = [
            [row.fallback ? "첫 Show-up" : "Show-up", row.reportTime],
            [row.fallback ? "첫 STD" : "STD", row.departureTime],
            [row.fallback ? "마지막 STA" : "STA", row.arrivalTime],
            [row.fallback ? "마지막 Check-out" : "Check-out", row.releaseTime],
          ].filter(([, value]) => value);
          return `
            <div class="match-flight-detail-row">
              <div class="match-flight-detail-head">
                <strong>${escapeHtml(row.date)} · ${escapeHtml(row.title)}</strong>
                <span>${escapeHtml(row.type)}</span>
              </div>
              ${row.route ? `<p>${escapeHtml(row.route)}</p>` : ""}
              ${times.length ? `<div class="match-flight-times">
                ${times.map(([label, value]) => `<span><small>${label}</small><b>${escapeHtml(value)}</b></span>`).join("")}
              </div>` : `<div class="match-flight-no-time">추가 시간 정보가 없습니다.</div>`}
            </div>`;
        }).join("")}
      </div>
    </details>`;
}

// 게시일 — 오늘 글은 시각, 그 전 글은 날짜
function boardDate(iso) {
  const d = new Date(iso || "");
  if (!Number.isFinite(d.getTime())) return "-";
  const two = n => String(n).padStart(2, "0");
  return d.toDateString() === new Date().toDateString() ? `${two(d.getHours())}:${two(d.getMinutes())}` : `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// 첫 화면의 올라온 글 목록(2026-12-20 Kay). 찾기 화면의 필터·정렬과 상관없이 항상 최신순으로 전부 보인다.
function renderHomePosts() {
  const list = $("#homePostList");
  if (!list) return;
  const items = state.posts.map(post => ({ post, score: matchScore(post) })).filter(x => x.score !== null)
    .sort((a, b) => a.post.postedHoursAgo - b.post.postedHoursAgo);
  $("#homePostCount").textContent = items.length ? `${items.length}건` : "";
  // 회사 게시판처럼 머리글 + 한 줄에 글 하나(2026-12-20 Kay)
  const rows = items.map(({ post, score }) => {
    const due = post.status === "submitting" ? "상신중" : companyDeadlineDueText(score.dDay);
    return `<button type="button" class="board-row" data-home-post="${escapeHtml(post.id)}">
      <span class="board-type">${escapeHtml(post.offered.type)}</span>
      <span class="board-title">
        <strong>${post.urgent ? `<span class="urgent-badge">급구</span> ` : ""}${escapeHtml(post.offered.patternName)}</strong>
        <small>${escapeHtml(post.offered.summary)}</small>
      </span>
      <span>${due}</span>
      <span>${boardDate(post.registeredAt)}</span>
    </button>`;
  }).join("");
  list.innerHTML = rows
    ? `<div class="board"><div class="board-row board-head"><span>구분</span><span>제목</span><span>제출 마감</span><span>게시일</span></div>${rows}</div>`
    : `<p class="empty-state">지금 올라온 글이 없어요.</p>`;
}

// 첫 화면에서 글 하나를 누르면 전체 목록의 그 글 위치로, 키워드로 찾으면 검색 결과로 간다.
function openHomePost(postId) {
  startFindGuide();
  $("#findGuideShowAll").click();
  setTimeout(() => document.querySelector(`[data-post-card="${CSS.escape(postId)}"]`)?.scrollIntoView({ block: "start" }), 400);
}

function renderMatches() {
  const list = $("#matchList");
  const items = visiblePosts();
  const airlineLbl = AIRLINE_LABELS[state.user.airline] || state.user.airline;
  const crewLbl = CREWTYPE_LABELS[state.user.crewType] || state.user.crewType;
  const roleLabel = ROLE_LABELS[state.user.roleType] || CABIN_ROLE_LABELS[state.user.roleType] || state.user.roleType;
  // CAT III 는 규정에서 뺐으므로 필터에도 적지 않는다 — 거르지 않는 것을 걸렀다고 쓰면 안 된다.
  const pilotQualStr = state.user.crewType !== "CABIN"
    ? ` · ${state.user.aircraft==="NG_MAX"?"NG+MAX":"NG"}${state.user.edto?" · EDTO":""}` : "";
  // 목록은 포지션까지만 거른다 — 등급을 필터로 적으면 "왜 저 글이 뜨지"로 읽힌다
  const roleFilterLbl = state.user.crewType === "CABIN"
    ? roleLabel
    : `${GRADE_POLICY.positionLabelOf(state.user.roleType) || roleLabel} 전체`;
  $("#matchSummary").textContent = items.length
    ? `${items.length}건의 매칭 가능 글 · 자동 필터: ${airlineLbl} · ${crewLbl} · ${roleFilterLbl}${pilotQualStr}`
    : `현재 조건으로 매칭 가능한 글이 없습니다. (다른 회사·직군·포지션 글은 자동 제외)`;
  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state">조건을 완화하거나 저장 검색에 등록하면 새 글이 올라올 때 알림을 받을 수 있습니다.</div>`;
    return;
  }
  list.innerHTML = items.map(({post, score}) => {
    const dd = score.dDay;
    const wantedTxt = wantedSummary(post.wanted);
    const isSubmitting = post.status === "submitting";
    const grade = postGradeCheck(post);
    const gradeBlocked = grade.status === "FAIL";
    // 편조팀 선호 경고 — 막지 않고 버튼 위에 띄운다.
    const gradeWarnHtml = grade.status === "WARN" && grade.detail
      ? `<div class="card-grade-warn">⚠ ${escapeHtml(grade.detail)}</div>` : "";
    return `
    <article data-post-card="${escapeHtml(post.id)}" class="match-card${isSubmitting ? " is-submitting" : ""}${gradeBlocked ? " is-grade-blocked" : ""}">
      <div class="card-head">
        <div>
          <h3>${post.urgent ? `<span class="urgent-badge">급구</span> ` : ""}${escapeHtml(post.offered.patternName)}${isSubmitting ? ` <span class="badge badge-submitting">회사 상신중</span>` : ""}${gradeBlocked ? ` <span class="badge badge-grade-blocked">등급 불가</span>` : ""}</h3>
          <p>${escapeHtml(post.offered.summary)}${post.offered.flightMinutes ? ` · ${(post.offered.flightMinutes/60).toFixed(1)}h` : ""}</p>
          <div class="badges">
            <span class="badge ${post.offered.type==="OFF"?"off":post.offered.type==="국내선"?"dom":post.offered.type==="RSV"?"rsv":""}">${escapeHtml(post.offered.type)}</span>
            <span class="badge badge-position">${positionLabel(post.ownerRole)}</span>
            ${post.friendOwner && post.ownerNick ? `<span class="badge badge-friend">👥 ${escapeHtml(post.ownerNick)}</span>` : ""}
            ${post.offered.aircraft ? `<span class="badge badge-aircraft">✈ ${aircraftLabel(post.offered.aircraft)}</span>` : ""}
            ${post.offered.edto ? `<span class="badge">EDTO</span>` : ""}
            ${post.offered.cat3 ? `<span class="badge">CAT III</span>` : ""}
          </div>
        </div>
        <div class="match-deadline ${dd.days<=1?"urgent":""}">회사 제출<br>${dd.expired?"마감됨":`${companyDeadlineDueText(dd)}까지`}</div>
      </div>

      ${wantedTxt && wantedTxt !== "조건 없음" ? `<div class="match-wanted"><strong>원하는 조건</strong> ${escapeHtml(wantedTxt)}</div>` : ""}

      ${matchPostDetailsHtml(post.offered)}

      ${gradeWarnHtml}
      ${post.avoidBlocked ? `<div class="avoid-notice">🔔 <strong>등록하신 분과 같은 편조 비행입니다</strong> — 진행은 가능하고, 최종 단계에서 한 번 더 확인합니다.</div>` : ""}

      <div class="card-actions">
        ${post.status === "submitting"
          ? `<div class="card-unavailable submitting">🔒 이미 스왑이 성사되어 <strong>회사 상신 중</strong>입니다 — 요청할 수 없습니다</div>`
          : post.contactable === false
          ? `<div class="card-unavailable">이전 버전 글이라 요청할 수 없습니다</div>`
          : gradeBlocked
          ? `<div class="card-unavailable grade-blocked">🚫 <strong>${escapeHtml(grade.reason)}</strong><br><span class="card-unavailable-sub">${escapeHtml(grade.detail)}</span></div>`
          : `<button class="secondary-button" data-action="ask" data-post="${escapeHtml(post.id)}">💬 양도 의향 묻기</button>
        <button class="primary-button" data-action="request" data-post="${escapeHtml(post.id)}">${isPremiumUser() ? "요청하기 · PRO 무제한" : "요청하기 · 1크레딧"}</button>`}
      </div>
    </article>`;
  }).join("");

  list.querySelectorAll("[data-action='request']").forEach(b => b.onclick = () => requestSwap(b.dataset.post));
  list.querySelectorAll("[data-action='ask']").forEach(b => b.onclick = () => askAboutPost(b.dataset.post));
}

/* ====== 공유 포스트 API 로드 (Cloudflare Worker + D1) ====== */
/* ====== PRO 권한 ======
 * 핵심 스왑 기능은 무료이며, PRO는 저장조건 자동 알림, 무제한 크레딧을 제공한다.
 * 가입 즉시가 아니라 사용자가 원할 때 계정당 한 번 30일 무료 이용권을 시작한다. */
const BETA_ALL_PREMIUM = false;
function isPremiumUser() {
  if (BETA_ALL_PREMIUM) return true;
  if (state.user.proEntitlement === 'lifetime') return true;
  if (state.user.proEntitlement === 'free') return true;   // 출시 기념 무료 기간
  if (state.user.proEntitlement === 'sandbox' || state.user.proEntitlement === 'trial' || state.user.proEntitlement === 'legacy') {
    const expiry = Date.parse(state.user.proExpiresAt || state.user.proTrialExpiresAt || '');
    return Number.isFinite(expiry) && expiry > Date.now();
  }
  return false;
}

function applyPremiumStatus(status, shouldRender = true) {
  const premium = status || {};
  state.user.isPremium = !!premium.active;
  state.user.proEntitlement = premium.entitlement || 'none';
  state.user.proTrialAvailable = premium.trialAvailable !== false;
  state.user.proTrialStartedAt = premium.trialStartedAt || null;
  state.user.proTrialExpiresAt = premium.trialExpiresAt || null;
  state.user.proExpiresAt = premium.expiresAt || premium.trialExpiresAt || null;
  if (premium.freeEraUntil) { state.freeEra = true; state.freeEraUntil = premium.freeEraUntil; }
  saveState();
  if (shouldRender) {
    renderProDiscovery();
    renderSavedSearches();
    renderCredits();
    renderPostFooter();
    renderMatches();
  }
}

function formatProDate(value) {
  const date = new Date(value || '');
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}.${date.getMonth() + 1}.${date.getDate()}`;
}

function renderProDiscovery() {
  const status = document.getElementById("profileProStatus");
  const button = document.getElementById("openProfilePro");
  const mainButton = document.getElementById("openMainPro");
  const updateMainButton = (title, detail) => {
    if (!mainButton) return;
    mainButton.innerHTML = `<strong>${title}</strong><small>${detail}</small>`;
  };
  if (state.user.proEntitlement === "lifetime") {
    if (status) status.textContent = "PRO 영구 이용권 사용 중 · 맞춤 알림, 무제한 크레딧";
    if (button) button.textContent = "PRO 기능 관리";
    updateMainButton("👑 PRO 기능 관리", "맞춤 알림 · 무제한 크레딧");
    return;
  }
  if (state.freeEra) {
    // 무료 기간에는 체험권 만료일을 보여주면 안 된다. 곧 끝나는 것처럼 보인다.
    // 모든 기능 무료 전환(2026-11-22 Kay) — 종료일을 보여주지 않는다.
    if (status) status.textContent = "모든 기능 무료 · 맞춤 알림, 무제한 크레딧";
    if (button) button.textContent = "PRO 기능 관리";
    // 모든 기능 무료 — 다른 메뉴(편조 알림·친구 스케줄)처럼 기능 이름으로 보인다(2026-12-04 Kay).
    updateMainButton("⭐ 즐겨찾기 알림받기", "원하는 조건의 새 글 알림 · 무료");
    return;
  }
  if (isPremiumUser()) {
    const until = formatProDate(state.user.proExpiresAt || state.user.proTrialExpiresAt);
    if (status) status.textContent = `${until ? `${until}까지 · ` : ""}맞춤 알림, 무제한 크레딧`;
    if (button) button.textContent = "PRO 기능 관리·영구 이용권 보기";
    updateMainButton("👑 PRO 기능 관리", `${until ? `${until}까지 · ` : ""}혜택 사용 중`);
    return;
  }
  if (status) status.textContent = "맞춤 알림 · 크레딧 무제한";
  if (button) button.textContent = "PRO 자세히·구매";
  updateMainButton("👑 PRO 안내·구매", "맞춤 알림 · 무제한 크레딧");
}

async function refreshPremiumStatus() {
  if (!state.sessionToken || !state.user.email) return { ok: false, skipped: true };
  try {
    const response = await apiFetch(`${API_BASE}/api/premium-status`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'PRO 상태 확인 실패');
    applyPremiumStatus(data.premium);
    return { ok: true, premium: data.premium };
  } catch (error) {
    console.warn('premium status refresh failed:', error);
    return { ok: false, error: error.message };
  }
}

async function activateProTrialPass() {
  if (!state.user.proTrialAvailable) {
    showToast('PRO 30일 무료 이용권은 계정당 한 번만 사용할 수 있습니다.');
    return;
  }
  if (!confirm('PRO 30일 무료 이용권을 지금 시작할까요?\n시작하는 순간부터 30일 동안 사용할 수 있으며 일시정지하거나 다시 시작할 수 없습니다.')) return;
  const button = document.getElementById('activateProTrialBtn');
  if (button) button.disabled = true;
  try {
    const response = await apiFetch(`${API_BASE}/api/premium-trial-activate`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '무료 이용권 활성화 실패');
    applyPremiumStatus(data.premium);
    await syncPremiumAlertSettings();
    showToast(`PRO 무료 이용권 시작 · ${formatProDate(data.premium?.trialExpiresAt)}까지`);
  } catch (error) {
    showToast(error.message || '무료 이용권을 시작하지 못했습니다.');
    await refreshPremiumStatus();
  } finally {
    if (button) button.disabled = false;
  }
}

const PRO_PRODUCT_ID = 'com.rufnekcrewswap.pro.lifetime';

// 서비스 설정은 한 번만 받아 캐시한다. 화면마다 다시 물으면 렌더가 늦어진다.
let _serviceConfigPromise = null;
function loadServiceConfig() {
  if (!_serviceConfigPromise) {
    _serviceConfigPromise = apiFetch(`${API_BASE}/api/premium-alert-config`)
      .then(response => response.json())
      .then(config => {
        state.freeEra = !!config.betaAllPremium;
        if (config.freeEraUntil) state.freeEraUntil = config.freeEraUntil;
        return config;
      })
      .catch(() => ({}));
  }
  return _serviceConfigPromise;
}

function storeKitBridge() {
  if (!isNativeIosCrewSwapApp()) return null;
  return window.Capacitor?.Plugins?.StoreKitBridge || null;
}

async function refreshNativeStoreEnvironment() {
  const StoreKit = storeKitBridge();
  if (!StoreKit) {
    _storeEnvironment = 'production';
    return _storeEnvironment;
  }
  try {
    const result = await StoreKit.getEnvironment();
    _storeEnvironment = result?.environment === 'sandbox' ? 'sandbox' : 'production';
  } catch {
    _storeEnvironment = 'production';
  }
  return _storeEnvironment;
}

async function verifyAndApplyApplePurchase(transaction, { finish = true } = {}) {
  if (!transaction || transaction.status !== 'verified') return { ok: false, skipped: true };
  const response = await apiFetch(`${API_BASE}/api/pro-purchase-verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      productId: PRO_PRODUCT_ID,
      transactionId: transaction.transactionId,
      signedTransaction: transaction.signedTransaction,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'App Store 구매 확인에 실패했습니다.');
  _storeEnvironment = data.environment === 'sandbox' ? 'sandbox' : _storeEnvironment;
  applyPremiumStatus(data.premium);
  if (finish) {
    await storeKitBridge()?.finish({ transactionId: transaction.transactionId }).catch(() => {});
  }
  await syncPremiumAlertSettings();
  return { ok: true, premium: data.premium };
}

async function purchaseLifetimePro() {
  const StoreKit = storeKitBridge();
  if (!StoreKit) {
    showToast('PRO 구매는 iPhone 앱에서 이용할 수 있습니다.');
    return;
  }
  const button = document.getElementById('purchaseLifetimeProBtn');
  if (button) button.disabled = true;
  try {
    const transaction = await StoreKit.purchase();
    if (transaction?.status === 'cancelled') return;
    if (transaction?.status === 'pending') {
      showToast('구매 승인을 기다리고 있습니다. 승인 후 자동으로 반영됩니다.');
      return;
    }
    await verifyAndApplyApplePurchase(transaction);
    showToast('듀티스왑 PRO 영구 이용권이 활성화되었습니다.');
  } catch (error) {
    showToast(error?.message || 'PRO 구매를 완료하지 못했습니다.');
    await refreshPremiumStatus();
  } finally {
    if (button) button.disabled = false;
  }
}

/* 급구 쿠폰 구매 — PRO와 같은 StoreKit 다리를 쓰되 소모형이라 다르게 다룬다.
   지급 수량은 서버가 상품 ID로 정하므로 여기서는 어느 상품을 샀는지만 넘긴다. */
const COUPON_PRODUCTS = [
  { id: 'com.rufnekcrewswap.coupon.urgent5', coupons: 5 },
];

// 결과를 성공/실패로 구분해 돌려준다. 빈 배열만 돌려주면 "아직 못 불러온 것"과
// "App Store에 상품이 없는 것"이 화면에서 똑같이 보여 원인을 알 수 없다.
async function loadCouponProducts() {
  const StoreKit = storeKitBridge();
  if (!StoreKit?.getProducts) return { ok: false, reason: '앱 업데이트가 필요합니다', products: [] };
  try {
    const result = await StoreKit.getProducts({ productIds: COUPON_PRODUCTS.map(p => p.id) });
    const products = Array.isArray(result?.products) ? result.products : [];
    if (!products.length) return { ok: false, reason: 'App Store에서 상품을 찾지 못했습니다', products };
    return { ok: true, products };
  } catch (error) {
    console.warn('coupon product load failed:', error);
    return { ok: false, reason: error?.message || 'App Store 연결에 실패했습니다', products: [] };
  }
}

async function purchaseUrgentCoupons(productId) {
  const StoreKit = storeKitBridge();
  if (!StoreKit) {
    showToast('급구 쿠폰 구매는 iPhone 앱에서 이용할 수 있습니다.');
    return;
  }
  const buttons = [...document.querySelectorAll('[data-coupon-product]')];
  buttons.forEach(b => { b.disabled = true; });
  try {
    const transaction = await StoreKit.purchase({ productId });
    if (transaction?.status === 'cancelled') return;
    if (transaction?.status === 'pending') {
      showToast('구매 승인을 기다리고 있습니다. 승인 후 자동으로 반영됩니다.');
      return;
    }
    if (transaction?.status !== 'verified') throw new Error('App Store 거래를 확인하지 못했습니다.');

    const response = await apiFetch(`${API_BASE}/api/coupon-purchase-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transactionId: transaction.transactionId,
        signedTransaction: transaction.signedTransaction,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '쿠폰 구매 확인에 실패했습니다.');
    if (data.wallet) applyCreditWallet(data.wallet);
    // 소모형은 서버가 지급을 끝낸 뒤에 finish 해야 한다. 먼저 끝내면 검증 실패 시
    // 되살릴 거래가 남지 않는다.
    await StoreKit.finish({ transactionId: transaction.transactionId }).catch(() => {});
    showToast(data.duplicate
      ? `이미 처리된 구매입니다 · 보유 ${state.urgentCoupons}장`
      : `급구 쿠폰 ${data.granted}장이 지급되었습니다 · 보유 ${state.urgentCoupons}장`);
    renderCouponShop();
  } catch (error) {
    showToast(error?.message || '쿠폰 구매를 완료하지 못했습니다.');
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

async function renderCouponShop() {
  const box = document.getElementById('couponShop');
  const have = state.urgentCoupons || 0;
  const mainCount = document.getElementById('mainCouponCount');
  if (mainCount) mainCount.textContent = `보유 ${have}장 · 매달 1장 무료`;
  if (!box) return;
  await loadServiceConfig();
  if (state.freeEra) {
    box.innerHTML = `
      <h4>🚨 급구 쿠폰 <span class="coupon-balance">보유 ${have}장</span></h4>
      <p class="hint">급구로 올리면 등급이 맞는 승무원 전원에게 즉시 알림이 갑니다. 글 하나당 1장.</p>
      <p class="hint">지금은 <strong>매달 1장</strong>이 자동으로 지급됩니다. 급구에 응한 승무원은 회사 상신이 완료될 때 <strong>0.5장</strong>을 보상 받습니다.</p>`;
    return;
  }
  const native = !!storeKitBridge();
  const loaded = native ? await loadCouponProducts() : { ok: false, reason: null, products: [] };
  const priceOf = id => loaded.products.find(p => p.productId === id)?.displayPrice || null;

  box.innerHTML = `
    <h4>🚨 급구 쿠폰 <span class="coupon-balance">보유 ${have}장</span></h4>
    <p class="hint">급구로 올리면 등급이 맞는 승무원 전원에게 즉시 알림이 갑니다. 글 하나당 1장.</p>
    ${COUPON_PRODUCTS.map(product => {
      const price = priceOf(product.id);
      const label = !native ? 'iPhone 앱에서 구매' : (price || loaded.reason || '가격 불러오는 중…');
      return `<button type="button" class="secondary-button coupon-buy" data-coupon-product="${product.id}" ${price ? '' : 'disabled'}>
        <strong>${product.coupons}장</strong>
        <span>${escapeHtml(label)}</span>
      </button>`;
    }).join('')}
    <p class="hint">급구에 응한 승무원은 회사 상신이 완료될 때 급구 쿠폰 0.5장을 보상 받습니다.</p>`;

  box.querySelectorAll('[data-coupon-product]').forEach(button => {
    button.onclick = () => purchaseUrgentCoupons(button.dataset.couponProduct);
  });
}

async function restoreLifetimePro() {
  const StoreKit = storeKitBridge();
  if (!StoreKit) {
    showToast('구매 복원은 iPhone 앱에서 이용할 수 있습니다.');
    return;
  }
  const button = document.getElementById('restoreLifetimeProBtn');
  if (button) button.disabled = true;
  try {
    const transaction = await StoreKit.restore();
    if (transaction?.status !== 'verified') {
      showToast('복원할 듀티스왑 PRO 구매 내역이 없습니다.');
      return;
    }
    await verifyAndApplyApplePurchase(transaction);
    showToast('듀티스왑 PRO 구매 내역을 복원했습니다.');
  } catch (error) {
    showToast(error?.message || '구매 내역을 복원하지 못했습니다.');
  } finally {
    if (button) button.disabled = false;
  }
}

async function refreshNativeStoreEntitlement() {
  await refreshNativeStoreEnvironment();
  const StoreKit = storeKitBridge();
  if (!StoreKit || !state.sessionToken || !state.user.email) return;
  try {
    const transaction = await StoreKit.currentEntitlement();
    if (transaction?.status === 'verified') await verifyAndApplyApplePurchase(transaction, { finish: false });
  } catch (error) {
    console.warn('StoreKit entitlement refresh failed:', error);
  }
}

async function loadProProductDisplay() {
  const button = document.getElementById('purchaseLifetimeProBtn');
  if (!button) return;
  const StoreKit = storeKitBridge();
  if (!StoreKit) {
    button.textContent = 'iPhone 앱에서 PRO 구매';
    button.disabled = true;
    return;
  }
  try {
    const product = await StoreKit.getProduct();
    button.textContent = `PRO 영구 이용권 구매 · ${product.displayPrice}`;
    button.disabled = false;
  } catch {
    // 상품 조회 실패는 사용자가 손쓸 수 없는 일이라, 개발자 사정이 아니라
    // 지금 상태와 다음 행동만 알린다.
    button.textContent = '지금은 구매할 수 없습니다 · 잠시 후 다시 시도해주세요';
    button.disabled = true;
  }
}

function proPurchaseControlsHtml() {
  if (state.freeEra) {
    return `<div class="premium-purchase-box"><small>지금은 <strong>모든 기능이 무료</strong>입니다. PRO 기능을 모두 무료로 쓰실 수 있습니다.</small></div>`;
  }
  if (!isNativeIosCrewSwapApp()) {
    return `<div class="premium-purchase-box"><small>PRO 영구 이용권 구매와 복원은 iPhone 앱에서 제공됩니다.</small></div>`;
  }
  return `<div class="premium-purchase-box">
    <button type="button" id="purchaseLifetimeProBtn" class="primary-button" disabled>PRO 상품 확인 중…</button>
    <button type="button" id="restoreLifetimeProBtn" class="secondary-button">이전 구매 복원</button>
    <small>한 번 구매하면 만료 없이 사용할 수 있으며 자동 결제되지 않습니다.</small>
  </div>`;
}

/* ====== 저장검색(스왑 알림) ======
 * PRO 이용자가 원하는 조건을 서버에 저장하면 새 글 등록 시 서버가 대조해 푸시한다. */
// 글의 박수(nights) 추정: 0=퀵턴(당일), 1=1박, 2+=장박, null=박수 개념 없음(OFF/RSV 등)
// 홈(퇴근 가능) 공항 — 여기서 밤을 보내는 건 '박'으로 치지 않음
function homeAirports() {
  return state.user.base === "PUS" ? ["PUS"] : ["GMP", "ICN"];
}
// 실제 오버나이트(박) 수 추정: 0=퀵턴, 1=1박, 2+=장박, null=박수 개념 없음(OFF/RSV 등)
function postNights(post) {
  const o = post.offered || {};
  const text = `${o.summary || ""} ${o.patternName || ""}`;
  const m = /(\d+)\s*박/.exec(text);            // ① 요약에 'N박' 명시가 있으면 그대로
  if (m) return parseInt(m[1], 10);
  // ② 라우트 기반: 연속 근무일이 같은 '비(非)홈' 공항에서 이어지면 그날 그 공항에서 1박
  const home = homeAirports();
  const segs = (o.summary || "").split("·").map(s => s.trim()).filter(Boolean);
  const airportsOf = seg => (seg.match(/[A-Z]{3}/g) || []);
  let nights = 0;
  for (let i = 0; i < segs.length - 1; i++) {
    const a = airportsOf(segs[i]), b = airportsOf(segs[i + 1]);
    if (!a.length || !b.length) continue;
    const last = a[a.length - 1], first = b[0];
    if (last === first && !home.includes(last)) nights++; // 같은 외지 공항에서 이어짐 = 오버나이트
  }
  const layovCount = (text.match(/LAYOV/gi) || []).length; // ③ LAYOV 표기 수도 참고
  nights = Math.max(nights, layovCount);
  if (nights > 0) return nights;
  if (o.type === "LAYOV" || o.layoverAirport) return 1;   // LAYOV인데 위에서 못 잡으면 최소 1박
  if (o.type === "국제선" || o.type === "국내선") return 0; // 박 근거 없으면 퀵턴/무박
  return null; // OFF/RSV/STBY 등
}
// 박수 → 버킷 라벨
function nightsBucket(n) { return n == null ? null : n === 0 ? "quick" : n === 1 ? "1" : "2plus"; }
const NIGHTS_OPTIONS = [{ v: "quick", label: "퀵턴(당일)" }, { v: "1", label: "1박" }, { v: "2plus", label: "2박+" }];

function postMatchesSavedSearch(post, s) {
  const o = post.offered || {};
  if (s.types && s.types.length && !s.types.includes(o.type)) return false;
  if (s.nights && s.nights.length) {
    const b = nightsBucket(postNights(post));
    if (b === null || !s.nights.includes(b)) return false;
  }
  if (s.keyword && s.keyword.trim()) {
    // 편명(7C1551)도 찾을 수 있어야 한다 — 글에 실려 있는데 대조 대상에서 빠져 있었다.
    const flightNumbers = (o.daySchedules || []).map(d => d?.title).filter(Boolean).join(" ");
    const sourceText = `${o.patternName || ""} ${o.summary || ""} ${o.region || ""} ${o.type || ""} ${o.layoverAirport || ""} ${flightNumbers}`;
    if (!AIRPORT_ALIASES.airportKeywordMatches(sourceText, s.keyword)) return false;
  }
  return true;
}

// 새로 불러온 글들을 저장검색과 대조 → 조건 맞는 '새' 글이면 알림 (내가 실제 스왑 가능한 글만)
function scanSavedSearches() {
  if (!isPremiumUser()) return;
  if (!state.savedSearches || !state.savedSearches.length) return;
  let changed = false;
  state.savedSearches.forEach(s => {
    if (!s.notified) s.notified = [];
    state.posts.forEach(post => {
      if (s.notified.includes(post.id)) return;
      if (matchScore(post) === null) return; // 내 직군/자격으로 스왑 불가한 글은 제외
      if (!postMatchesSavedSearch(post, s)) return;
      s.notified.push(post.id);
      changed = true;
      const sLabel = s.label || s.keyword || (s.types && s.types.join("/")) || (s.nights && s.nights.join("/")) || "저장한 조건";
      state.alerts.unshift({
        kind: "match",
        goTo: "find",
        title: "🔔 관심 스왑 등장",
        body: `저장한 조건 '${sLabel}'에 맞는 스왑이 올라왔습니다 · ${post.offered?.patternName || ""} (${post.offered?.summary || post.offered?.type || ""})`,
        time: "방금",
        createdAt: new Date().toISOString(),
      });
      showToast(`🔔 관심 스왑 등장 — ${s.label}`);
    });
    if (s.notified.length > 300) s.notified = s.notified.slice(-300);
  });
  if (changed) { saveState(); renderAlerts(); }
}

function base64UrlToUint8Array(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, ch => ch.charCodeAt(0));
}

function isNativeCrewSwapApp() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

function isNativeIosCrewSwapApp() {
  return isNativeCrewSwapApp() && window.Capacitor?.getPlatform?.() === 'ios';
}

let _nativePushDevice = null;
let _nativePushListenersReady = false;
let _nativePushWaiters = [];

function nativePushPlugin() {
  return window.Capacitor?.Plugins?.PushNotifications || null;
}

function settleNativePushWaiters(error, device = null) {
  const waiters = _nativePushWaiters;
  _nativePushWaiters = [];
  waiters.forEach(({ resolve, reject }) => error ? reject(error) : resolve(device));
}

async function handleNativePushRoute(data = {}) {
  const route = ['myPostsManager', 'requests', 'friends'].includes(data.route) ? data.route : 'find';
  if (route === 'myPostsManager') await openMyPostsManager();
  else if (route === 'requests') switchTab('requests');
  else if (route === 'friends') switchTab('friends');
  else {
    switchTab('find');
    await fetchPosts();
  }
  setAlertPanel(false);
}

async function initNativePushNotifications() {
  // iOS는 APNs, 안드로이드는 FCM으로 서버가 나눠 보낸다. 여기서는 플랫폼만 실어준다.
  if (!isNativeCrewSwapApp()) return false;
  const PushNotifications = nativePushPlugin();
  if (!PushNotifications) return false;

  if (!_nativePushListenersReady) {
    _nativePushListenersReady = true;
    await PushNotifications.addListener('registration', async token => {
      _nativePushDevice = {
        token: token.value,
        platform: window.Capacitor?.getPlatform?.() === 'android' ? 'android' : 'ios',
        environment: 'auto',
        // iOS 는 2026-10 에 번들 ID 가 바뀌었다(계정 이전이 막혀 새 앱으로 다시 등록).
        // 안드로이드 패키지명은 그대로다. 서버는 이 값을 APNs 토픽으로 쓴다.
        bundleId: window.Capacitor?.getPlatform?.() === 'android' ? 'com.rufnekcrewswap.app' : 'com.rufnekcrew.dutyswap',
      };
      localStorage.setItem('crewswap_premium_push_enabled', '1');
      settleNativePushWaiters(null, _nativePushDevice);
      if (isPremiumUser() && state.sessionToken) await syncPremiumAlertSettings(null, _nativePushDevice);
      renderSavedSearches();
    });
    await PushNotifications.addListener('registrationError', error => {
      const registrationError = new Error(error?.error || '기기 알림 등록 실패');
      settleNativePushWaiters(registrationError);
      console.warn('native push registration failed:', registrationError);
    });
    await PushNotifications.addListener('pushNotificationActionPerformed', action => {
      handleNativePushRoute(action?.notification?.data || {}).catch(console.warn);
    });
    await PushNotifications.addListener('pushNotificationReceived', notification => {
      const data = notification?.data || {};
      state.alerts.unshift({
        kind: 'match',
        goTo: data.route || 'find',
        postId: data.postId || '',
        title: notification?.title || '🔔 조건에 맞는 새 스왑',
        body: notification?.body || '저장한 조건에 맞는 스왑이 올라왔습니다.',
        createdAt: new Date().toISOString(),
      });
      saveState();
      renderAlerts();
    });
  }

  // 이미 허용한 사용자는 앱 실행 때마다 APNs에서 최신 토큰을 다시 받아 서버로 보낸다.
  const permission = await PushNotifications.checkPermissions();
  if (permission.receive === 'granted') await PushNotifications.register();
  return true;
}

async function registerNativePushNotifications() {
  const PushNotifications = nativePushPlugin();
  if (!PushNotifications || !(await initNativePushNotifications())) {
    throw new Error('이 앱 빌드에서 알림 기능을 찾을 수 없습니다.');
  }
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive === 'prompt' || permission.receive === 'prompt-with-rationale') {
    permission = await PushNotifications.requestPermissions();
  }
  if (permission.receive !== 'granted') throw new Error('설정에서 듀티스왑 알림을 허용해주세요.');

  const registration = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('기기 알림 등록 시간이 초과되었습니다.')), 15000);
    _nativePushWaiters.push({
      resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); },
    });
  });
  await PushNotifications.register();
  return registration;
}

async function syncPremiumAlertSettings(subscription = null, nativeDevice = undefined) {
  if (!isPremiumUser() || !state.user.email) return { ok: false, skipped: true };
  try {
    const response = await apiFetch(`${API_BASE}/api/premium-alert-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: state.user.email,
        profile: state.user,
        searches: state.savedSearches || [],
        subscription: subscription ? subscription.toJSON() : null,
        nativeDevice: nativeDevice === undefined ? _nativePushDevice : nativeDevice,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'PRO 알림 동기화 실패');
    return data;
  } catch (error) {
    console.warn('premium alert sync failed:', error);
    return { ok: false, error: error.message };
  }
}

async function enablePremiumBackgroundAlerts() {
  if (!isPremiumUser()) { showToast('PRO 전용 기능입니다. 무료 이용권을 먼저 시작해주세요.'); return; }
  if (isNativeCrewSwapApp()) {
    try {
      const configResponse = await apiFetch(`${API_BASE}/api/premium-alert-config`);
      const config = await configResponse.json().catch(() => ({}));
      if (!configResponse.ok || !config.nativePushEnabled) {
        throw new Error('알림 서버 키가 아직 연결되지 않았습니다.');
      }
      const nativeDevice = await registerNativePushNotifications();
      const synced = await syncPremiumAlertSettings(null, nativeDevice);
      if (!synced.ok || !synced.nativePushEnabled) throw new Error(synced.error || '기기 토큰 서버 등록 실패');
      const testResponse = await apiFetch(`${API_BASE}/api/premium-alert-test`, { method: 'POST' });
      const testResult = await testResponse.json().catch(() => ({}));
      if (!testResponse.ok || !testResult.delivered) {
        throw new Error(testResult.error || '테스트 알림 전송 실패');
      }
      localStorage.setItem('crewswap_premium_push_enabled', '1');
      renderSavedSearches();
      showToast('테스트 알림을 보냈습니다.');
    } catch (error) {
      console.warn('native premium push enable failed:', error);
      showToast(`알림 설정 실패 — ${error.message}`);
    }
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    showToast('이 환경에서는 백그라운드 푸시를 지원하지 않습니다.');
    return;
  }

  try {
    const configResponse = await apiFetch(`${API_BASE}/api/premium-alert-config`);
    const config = await configResponse.json();
    if (!config.enabled || !config.vapidPublicKey) {
      showToast('푸시 서버 설정 준비 중입니다.');
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { showToast('알림 권한을 허용해야 받을 수 있습니다.'); return; }

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(config.vapidPublicKey),
      });
    }
    const synced = await syncPremiumAlertSettings(subscription);
    if (!synced.ok) throw new Error(synced.error || '푸시 등록 실패');
    localStorage.setItem('crewswap_premium_push_enabled', '1');
    renderSavedSearches();
    showToast('백그라운드 스왑 알림을 켰습니다.');
  } catch (error) {
    console.warn('premium push enable failed:', error);
    showToast(`백그라운드 알림 설정 실패 — ${error.message}`);
  }
}

async function fetchPosts() {
  try {
    const res = await apiFetch(`${API_BASE}/api/posts-get`);
    if (!res.ok) return;
    const data = await res.json();
    const myIds = new Set(state.myPosts.map(p => p.id));
    const now = Date.now();
    state.posts = (data.posts || [])
      .filter(p => !myIds.has(p.id))
      .map(p => ({
        ...p,
        postedHoursAgo: p.registeredAt
          ? Math.max(0, Math.round((now - new Date(p.registeredAt).getTime()) / 3600000))
          : 0,
      }));
    renderHomePosts();
    renderMatches();
    scanSavedSearches();
  } catch (e) {
    console.warn("fetchPosts error:", e);
  }
}

/* 카운터를 이번 달 기준으로 맞춘다. 예전에는 초기화가 아예 없어서 객실승무원이
   월 2회를 쓰면 다음 달에도 계속 막혀 있었다. */
function syncSwapCounters() {
  const api = window.CrewSwapUsage;
  if (!api) return;
  if (api.rollOver(state.user)) { saveState(); }
}

// 남의 요청을 수락(동의)했을 때 — 객실 Swap 동의권 월 1회
function recordSwapConsent() {
  syncSwapCounters();
  state.user.monthlyConsentUsed = (state.user.monthlyConsentUsed || 0) + 1;
  saveState();
  renderMetrics();
}

// 매칭 성사(상호 수락) 시 호출 — 월/연 스왑 횟수 카운팅
function recordSwapMatch() {
  syncSwapCounters();
  state.user.monthlySwapUsed = (state.user.monthlySwapUsed || 0) + 1;
  if (state.user.crewType === "CABIN") {
    state.user.yearlySwapUsed = (state.user.yearlySwapUsed || 0) + 1;
  }
  saveState();
  renderMetrics();
}

// 선택된 내 근무를 요청용 offered(X) 객체로 요약

function validationRosterSnapshot() {
  window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(state.schedules);
  const mogijiProtectedDays = state.user.crewType === "PILOT"
    ? window.CrewSwapMogijiPolicy?.collectProtectedDays(state.schedules)
    : null;
  return state.schedules
    .filter(s => s && s.day && (s.month || state.currentMonth))
    .map(s => ({
      day: s.day,
      month: s.month || state.currentMonth,
      type: s.type,
      title: s.title,
      dep: s.dep || null,
      arr: s.arr || null,
      layoverAirport: s.layoverAirport || null,
      routeSummary: s.routeSummary || (s.dep && s.arr ? `${s.dep}-${s.arr}` : null),
      reportTime: s.reportTime || null,
      reportPrevDay: s.reportPrevDay || null,
      departureTime: s.departureTime || null,
      releaseTime: s.releaseTime || null,
      arrivalTime: s.arrivalTime || null,
      patternId: s.patternId || null,
      blockMinutes: Number.isFinite(s.blockMinutes) ? s.blockMinutes : null,
      aircraft: s.aircraft || null,
      requiresEdto: !!s.requiresEdto,
      requiresCat3: !!s.requiresCat3,
      // 자격 유지 비행·훈련처럼 넘길 수 없는 근무 — 상대가 고르지 못하게 표시만 보낸다(사유는 안 보낸다).
      swapLocked: !!s.lockReason,
      // 편조 등급 — 받는 쪽이 자기 등급과 맞춰 봐야 한다. 없으면 없는 대로 보낸다.
      captainGrade: s.captainGrade || null,
      foGrade: s.foGrade || null,
      /* 근무표에 편조 등급이 없어도, 내가 이 비행에 편성돼 있다는 사실이 반대 좌석을
         좁혀 준다 — C등급이 타고 있으면 반대 좌석은 반드시 A다. */
      oppositeGrades: state.user.crewType === "PILOT"
        ? GRADE_POLICY.narrowOpposite(state.user.roleType) : null,
      mogijiRest: state.user.crewType === "PILOT"
        ? window.CrewSwapMogijiPolicy?.markerForEntry(s, mogijiProtectedDays)
        : null,
    }));
}

// 잠금(선택)한 날을 제외한 '해당 월 전체 로스터'를 상대에게 공개용으로 요약
function buildOpenRoster() {
  // 공개 대상은 현재 월 하나이므로 일자를 직접 비교한다. 화면 전환 중 월 기준이
  // 달라져도 사용자가 숨긴 날이 다시 공개 목록에 포함되지 않게 한다.
  const lockedDays = new Set([...state.selectedDays].map(key => parseDayKey(key).day));
  return validationRosterSnapshot()
    .filter(s => (s.month || state.currentMonth) === state.currentMonth)
    .filter(s => !lockedDays.has(Number(s.day)))
    .sort((a, b) => a.day - b.day)
    .map(s => ({
      ...s,
      aircraft: s.aircraft || null,
      requiresEdto: !!s.requiresEdto, requiresCat3: !!s.requiresCat3,
    }));
}

function exactMatchedOffer(post) {
  const entries = window.CrewSwapRequestDisclosure?.exactFlightEntries(
    post,
    validationRosterSnapshot(),
    state.currentMonth,
  );
  // 검증용 스냅샷에는 편조가 빠져 있다(서버로 나가는 값이라 일부러 뺐다).
  // 내 근무이므로 원본 로스터에서 편조만 되찾아 붙인다.
  const withCrew = (entries || []).map(e => {
    const src = (state.schedules || []).find(s => s.day === e.day && (s.month || state.currentMonth) === (e.month || state.currentMonth));
    return src?.crewComposition ? { ...e, crewComposition: src.crewComposition } : e;
  });
  return withCrew.length ? offeredFromRosterDays(withCrew) : null;
}

// 공개 로스터 항목 배열 → offered 요약 객체 (상대가 고른 날들로 만듦; 휴식/표시용)
function offeredFromRosterDays(rosterEntries, ownerRole = state.user.roleType) {
  const ss = [...rosterEntries].sort((a, b) => a.day - b.day);
  if (!ss.length) return null;
  // 편조는 offered에 함께 실어 보낸다. 원문(crewComposition)은 공개 로스터에서 걷어냈고
  // 서버에는 남지 않으므로, 여기서 걸러 담아두지 않으면 나중에 되살릴 방법이 없다.
  const crewSource = ss.find(x => x.crewPublic) || ss.find(x => x.crewComposition && x.crewComposition !== "편조 없음");
  const crewPublic = crewSource?.crewPublic || buildCrewPublic(crewSource?.crewComposition, ownerRole) || null;
  const dLabel = ss.map(s => `${schedMonthNumFromEntry(s)}/${s.day}`).join(",");
  const routes = ss.map(s => s.routeSummary || s.type).join(" · ");
  return {
    patternName: `${dLabel} · ${ss[0].type} 패턴`,
    summary: routes,
    type: ss[0].type,
    days: ss.map(s => s.day),
    dateKeys: ss.map(s => dayKey(s.day, s.month || state.currentMonth)),
    daySchedules: ss.map(s => ({
      month: s.month || state.currentMonth,
      day: s.day,
      type: s.type,
      title: s.title || null,
      dep: s.dep || null,
      arr: s.arr || null,
      routeSummary: s.routeSummary || null,
      reportTime: s.reportTime || null,
      reportPrevDay: s.reportPrevDay || null,
      departureTime: s.departureTime || null,
      arrivalTime: s.arrivalTime || null,
      releaseTime: s.releaseTime || null,
    })),
    crewPublic,
    aircraft: ss[0].aircraft || null,
    reportTime: (ss.find(s => s.reportTime && /^\d/.test(s.reportTime)) || {}).reportTime || null,
    firstDepartureTime: (ss.find(s => s.departureTime && /^\d/.test(s.departureTime)) || {}).departureTime || null,
    firstDepAirport: (ss.find(s => s.dep) || {}).dep || null,
    releaseTime: ([...ss].reverse().find(s => s.releaseTime && /^\d/.test(s.releaseTime)) || {}).releaseTime || null,
    lastReport: (ss[ss.length - 1] && /^\d/.test(ss[ss.length - 1].reportTime || "")) ? ss[ss.length - 1].reportTime : null,
    lastReportPrev: ss[ss.length - 1]?.reportPrevDay || null,
    lastArrival: (ss[ss.length - 1] && /^\d/.test(ss[ss.length - 1].arrivalTime || "")) ? ss[ss.length - 1].arrivalTime : null,
    lastArrAirport: (ss[ss.length - 1] && ss[ss.length - 1].arr) || null,
    hasLayover: ss.some(s => s.type === "LAYOV" || s.type === "ARRIVAL"),
  };
}
function schedMonthNumFromEntry(s) { return parseInt((s.month || state.currentMonth).split("-")[1], 10); }

// 요청하기 진입 — 내 스케줄 전체를 열고(잠금만 선택) 상대가 고르게 함
function requestSwap(postId) {
  if (!CREDIT_POLICY.canSpend(state, 1, isPremiumUser())) { showToast("크레딧이 부족합니다 — 다음 달 기본 크레딧 또는 PRO를 이용해주세요."); return; }
  if (!state.user.email) { showToast("이메일 인증 정보가 없어 요청을 보낼 수 없습니다. 다시 가입해주세요."); return; }
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  // 카드에서 이미 막지만, 알림 링크 등 다른 경로로도 들어올 수 있어 여기서 한 번 더 본다
  const gradeCheck = postGradeCheck(p);
  if (gradeCheck.status === "FAIL") { showToast(gradeCheck.reason); return; }
  const directOffer = exactMatchedOffer(p);
  if (directOffer) {
    beginScheduleSelection("request", null);
    openRequestModal(postId, directOffer);
    return;
  }
  // 날짜가 정확히 일치하는 1:1 교환이 아니면 내 스케줄 전체를 열어야 함 — 왜 갑자기
  // 내 근무 화면으로 넘어가는지 사용자가 모를 수 있어 미리 안내하고 취소할 수 있게 함.
  if (!confirm("상대와 날짜가 정확히 일치하지 않아 1:1 교환이 불가능합니다.\n내 스케줄 전체를 상대에게 공개해 상대가 바꿀 날을 직접 고르게 됩니다.\n(다음 화면에서 보여주기 싫은 날짜는 숨길 수 있습니다)\n\n계속할까요?"))
    return;
  beginScheduleSelection("request", postId);
  // 바꿔줄 내 근무를 고르도록 항상 내 근무 화면으로 이동 — 여러 날을 고른 뒤 "다음"으로 직접 넘어가게 함
  // 상대 글의 월로 달력을 맞춰서 이동 (안 그러면 오늘 보고 있던 달이 그대로 남아 엉뚱한 달이 열림)
  state.currentMonth = postDeadlineMonth(p);
  switchTab("schedule", { preserveSelection: true });
  renderPendingBar();
}

// 양도 의향 묻기 진입 — 자유 텍스트 대신 내 스케줄을 선택해 관심을 표시 (일수 일치 불필요, 크레딧 없음)
function askAboutPost(postId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없어 의향을 보낼 수 없습니다. 다시 가입해주세요."); return; }
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  const gradeCheck = postGradeCheck(p);
  if (gradeCheck.status === "FAIL") { showToast(gradeCheck.reason); return; }
  const directOffer = exactMatchedOffer(p);
  if (directOffer) {
    beginScheduleSelection("ask", null);
    openAskModal(postId, directOffer);
    return;
  }
  // 날짜가 정확히 일치하는 1:1 교환이 아니면 내 스케줄 전체를 열어야 함 — 왜 갑자기
  // 내 근무 화면으로 넘어가는지 사용자가 모를 수 있어 미리 안내하고 취소할 수 있게 함.
  if (!confirm("상대와 날짜가 정확히 일치하지 않아 1:1 교환이 불가능합니다.\n내 스케줄 전체를 상대에게 공개해 상대가 바꿀 날을 직접 고르게 됩니다.\n(다음 화면에서 보여주기 싫은 날짜는 숨길 수 있습니다)\n\n계속할까요?"))
    return;
  beginScheduleSelection("ask", postId);
  // 상대 글의 월로 달력을 맞춰서 이동 (안 그러면 오늘 보고 있던 달이 그대로 남아 엉뚱한 달이 열림)
  state.currentMonth = postDeadlineMonth(p);
  switchTab("schedule", { preserveSelection: true });
  renderPendingBar();
}

// 공개 로스터 요약 HTML (모달에서 '내가 여는 것' 표시)
function openRosterSummaryHtml(roster, lockedCount) {
  const n = roster.length;
  const preview = roster.slice(0, 6).map(s => `${schedMonthNumFromEntry(s)}/${s.day} ${s.type}`).join(" · ");
  return `<strong>📂 내 스케줄 공개 (${n}일)</strong>
    <div>${escapeHtml(preview)}${n > 6 ? " …" : ""}</div>
    <div class="hint" style="margin-top:4px;">${lockedCount > 0 ? `🙈 ${lockedCount}일 숨김 · ` : ""}상대가 바꿀 날을 직접 고릅니다</div>`;
}

function directOfferSummaryHtml(offered) {
  return `<strong>🎯 1:1 날짜 매칭 · 이 비행만 공개</strong>
    <div>${escapeHtml(offered.patternName || "비행 일정")}</div>
    <div class="hint" style="margin-top:4px;">${escapeHtml(offered.summary || offered.type || "")}</div>`;
}

function openAskModal(postId, directOffer = null) {
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  const roster = buildOpenRoster();
  const lockedCount = state.selectedDays.size;
  const askD = document.getElementById("askDialog");
  askD._postId = postId;
  askD._directOffer = directOffer;
  askD._requestId = `REQ-${crypto.randomUUID()}`;
  document.getElementById("askDialogTitle").textContent = `💬 ${p.ownerNick || "상대"} 님에게 의향 표시`;
  document.getElementById("askMine").innerHTML = directOffer
    ? directOfferSummaryHtml(directOffer)
    : openRosterSummaryHtml(roster, lockedCount);
  document.getElementById("askTheirs").innerHTML =
    `<strong>${escapeHtml(p.offered.patternName)}</strong><div>${p.offered.summary || p.offered.type}</div>`;
  const askHint = document.getElementById("askHint");
  askHint.textContent = window.CrewSwapRequestDisclosure.disclosureHint("ask", !!directOffer);
  askHint.style.color = "";
  document.getElementById("askSendButton").disabled = !directOffer && roster.length === 0;
  openGenericModal("askDialog", "askOverlay");
}

async function sendAskInterest() {
  const askD = document.getElementById("askDialog");
  const postId = askD._postId;
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  const directOffer = askD._directOffer || null;
  const roster = buildOpenRoster();
  if (!directOffer && roster.length === 0) { showToast("공개할 근무가 없습니다 (모두 숨김)."); return; }
  await sendOpenSwap(postId, "ask", directOffer ? null : roster, directOffer, askD._requestId);
  closeGenericModal("askDialog", "askOverlay");
}

// 요청/의향 공통 전송 — 공개 로스터를 첨부 (offered는 상대가 고른 뒤 확정)
async function sendOpenSwap(postId, type, roster, offered = null, requestId = null) {
  const lockedDays = [...state.selectedDays].map(k => parseDayKey(k).day);
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: requestId || `REQ-${crypto.randomUUID()}`, postId, type,
        fromEmail: state.user.email, fromNick: state.user.nickname,
        fromBase: state.user.base, fromRole: state.user.roleType,
        fromRealName: state.user.realName || "", fromEmployeeId: state.user.employeeId || "", fromPhone: state.user.phone || "",
        offered,
        openRoster: roster,
        lockedDays,
        validationRoster: validationRosterSnapshot(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (data.wallet) applyCreditWallet(data.wallet);
    if (!res.ok) { showToast(data.error || "전송 실패 — 다시 시도해주세요."); return false; }
  } catch (e) { showToast("전송 실패 — 네트워크 오류"); return false; }
  resetScheduleSelection();
  fetchRequests();
  showToast(type === "ask"
    ? (offered ? "의향을 보냈습니다 — 1:1 매칭 비행만 상대에게 전달했습니다." : "의향을 보냈습니다 — 숨긴 날을 제외한 내 스케줄이 상대에게 열렸습니다.")
    : (offered ? "요청을 보냈습니다 — 1:1 매칭 비행만 상대에게 전달했습니다." : "요청을 보냈습니다 — 숨긴 날을 제외한 내 스케줄이 상대에게 열렸습니다."));
  return true;
}

function openRequestModal(postId, directOffer = null) {
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  const roster = buildOpenRoster();
  const lockedCount = state.selectedDays.size;
  const reqD = document.getElementById("reqDialog");
  reqD._postId = postId;
  reqD._directOffer = directOffer;
  reqD._requestId = `REQ-${crypto.randomUUID()}`;
  document.getElementById("reqDialogTitle").textContent = `${p.ownerNick || "상대"} 님에게 스왑 요청`;
  document.getElementById("reqMine").innerHTML = directOffer
    ? directOfferSummaryHtml(directOffer)
    : openRosterSummaryHtml(roster, lockedCount);
  document.getElementById("reqTheirs").innerHTML =
    `<strong>${escapeHtml(p.offered.patternName)}</strong><div>${p.offered.summary || p.offered.type}</div>`;
  const hintEl = document.getElementById("reqHint");
  hintEl.textContent = window.CrewSwapRequestDisclosure.disclosureHint("request", !!directOffer);
  hintEl.style.color = "";
  const confirmButton = document.getElementById("reqConfirmButton");
  confirmButton.textContent = isPremiumUser() ? "요청 보내기 · PRO 무제한" : "요청 보내기 · 1크레딧";
  confirmButton.disabled = (!directOffer && roster.length === 0) || !CREDIT_POLICY.canSpend(state, 1, isPremiumUser());
  // OFF 맞교환 — 내 근무를 정해서 보낼 때만 미리 본다. 상대 쪽은 글에 올린 날만 보여서 서버가 최종 확인한다.
  if (directOffer) {
    const offMsg = offBalanceMessage(offBalanceDelta(state.schedules, p.offered.daySchedules || [], offeredKeys(directOffer), offeredKeys(p.offered)), false);
    if (offMsg) { hintEl.textContent = offMsg; hintEl.style.color = "#c53030"; confirmButton.disabled = true; }
  }
  openGenericModal("reqDialog", "reqOverlay");
}

async function sendSwapRequest() {
  const reqD = document.getElementById("reqDialog");
  const postId = reqD._postId;
  const p = state.posts.find(x => x.id === postId);
  if (!p) return;
  if (!CREDIT_POLICY.canSpend(state, 1, isPremiumUser())) { showToast("크레딧이 부족합니다 — 다음 달 기본 크레딧 또는 PRO를 이용해주세요."); return; }
  const directOffer = reqD._directOffer || null;
  const roster = buildOpenRoster();
  if (!directOffer && roster.length === 0) { showToast("공개할 근무가 없습니다 (모두 숨김)."); return; }
  reqD._sending = true;
  const ok = await sendOpenSwap(postId, "request", directOffer ? null : roster, directOffer, reqD._requestId);
  reqD._sending = false;
  if (ok) closeGenericModal("reqDialog", "reqOverlay");
}

// 방금 취소한 글 ID — KV 최종일관성으로 목록에 잠시 남아도 다시 안 불러오게 차단 (세션 한정)
const _deletedPostIds = new Set();

async function fetchMyPosts() {
  if (!state.user.email) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/posts-get-mine`);
    if (!res.ok) { processExpiredRefunds(); return; }
    const data = await res.json();
    // 방금 취소한 글은 서버 목록에 남아있어도 제외
    const serverPosts = (data.posts || []).filter(p => !_deletedPostIds.has(p.id));
    // 서버에 없는(구버전·ownerEmail 미포함) 로컬 전용 글은 보존, 같은 id는 서버 데이터로 갱신
    const localOnly = state.myPosts.filter(p => !serverPosts.some(sp => sp.id === p.id) && !_deletedPostIds.has(p.id));
    state.myPosts = [...serverPosts, ...localOnly];
    saveState();
    processExpiredRefunds();
    renderMyPosts();
  } catch (e) { console.warn("fetchMyPosts error:", e); processExpiredRefunds(); }
}

// 마감일이 지났는데 매칭되지 않은 내 스왑 글 → 사용 크레딧 50% 자동 환급
async function processExpiredRefunds() {
  let refundTotal = 0, count = 0, changed = false;
  const newlyExpired = [];
  for (const p of state.myPosts) {
    if (p.matched) continue;
    const dd = dDayInfo(p.deadlineDay, postDeadlineMonth(p));
    if (!dd.expired) continue;
    if (!p.refunded && p.status !== "expired") {
      if (!p.deleteToken) continue;
      let result;
      try {
        const response = await apiFetch(`${API_BASE}/api/posts-delete`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: p.id, deleteToken: p.deleteToken, reason: "expired" }),
        });
        result = await response.json().catch(() => ({}));
        if (result.wallet) applyCreditWallet(result.wallet);
        if (!response.ok) continue;
      } catch (error) {
        console.warn("expired post 서버 처리 실패:", error);
        continue;
      }
      const refund = Number(result.refunded) || 0;
      p.refundGranted = refund;
      p.urgentCouponRefunded = Number(result.couponRefunded) || 0;
      p.refunded = true;
      p.status = "expired";
      refundTotal += refund;
      count++;
      newlyExpired.push(p);
      changed = true;
    }
    if (!p.expiredAlerted && (p.refunded || p.status === "expired")) {
      const refund = Object.prototype.hasOwnProperty.call(p, "refundGranted")
        ? p.refundGranted
        : CREDIT_POLICY.recordedSpend(p) * 0.5;
      p.expiredAlerted = true;
      state.alerts.unshift({
        kind: "urgent",
        goTo: "myPostsManager",
        postId: p.id,
        title: p.urgentCouponRefunded > 0
          ? "⏰ 스왑 마감 · 급구 쿠폰 복구"
          : refund > 0 ? "⏰ 스왑 마감 · 크레딧 환급" : "⏰ 스왑 마감",
        body: p.urgentCouponRefunded > 0
          ? `내가 올린 '${p.offered?.patternName || "스왑"}'이 매칭 없이 마감되어 급구 쿠폰 ${p.urgentCouponRefunded}장을 돌려드렸습니다.${refund > 0 ? ` 크레딧 ${refund}개(50%)도 함께 환급되었습니다.` : ""}`
          : refund > 0
          ? `내가 올린 '${p.offered?.patternName || "스왑"}'이 매칭 없이 마감되어 ${refund}크레딧(50%)이 환급되었습니다.`
          : CREDIT_POLICY.recordedSpend(p) === 0
            ? `내가 올린 '${p.offered?.patternName || "스왑"}'이 매칭 없이 마감되었습니다. PRO 무제한으로 등록한 글이라 크레딧 변동은 없습니다.`
            : `내가 올린 '${p.offered?.patternName || "스왑"}'이 매칭 없이 마감되었습니다. 기본 크레딧이 이미 3개 이상이라 추가 환급은 없습니다.`,
        time: "방금",
        createdAt: new Date().toISOString(),
      });
      changed = true;
    }
  }
  if (changed) {
    saveState();
    renderCredits();
    renderMyPosts();
    renderAlerts();
    if (count > 0) {
      const allProPosts = newlyExpired.every(p => CREDIT_POLICY.recordedSpend(p) === 0);
      showToast(refundTotal > 0
        ? `마감된 미매칭 스왑 ${count}건 — 크레딧 ${refundTotal} 환급`
        : allProPosts
          ? `마감된 미매칭 스왑 ${count}건 — PRO 등록이라 크레딧 변동 없음`
          : `마감된 미매칭 스왑 ${count}건 — 기본 크레딧 상한(3개)이라 추가 환급 없음`);
    }
  }
}

// 이미 종 알림으로 띄운 요청 ID (localStorage 영속화 — 새로고침해도 중복 알림 방지)
function getAlertedReqIds() {
  try { return new Set(JSON.parse(localStorage.getItem("crewswap_alerted_reqs") || "[]")); }
  catch { return new Set(); }
}
function saveAlertedReqIds(set) {
  localStorage.setItem("crewswap_alerted_reqs", JSON.stringify([...set].slice(-200)));
}

// 내가 보낸 의향 문의가 상대에게 수락됐을 때 — 이미 알림 띄운 건 중복 방지
function getSeenAskAcceptedIds() {
  try { return new Set(JSON.parse(localStorage.getItem("crewswap_seen_ask_accepted") || "[]")); }
  catch { return new Set(); }
}
function saveSeenAskAcceptedIds(set) {
  localStorage.setItem("crewswap_seen_ask_accepted", JSON.stringify([...set].slice(-200)));
}

// 친구 요청·수락도 알림 창에 남긴다 — 푸시만 오고 앱 안 어디에도 없었다(2026-11-21).
// 한 번 띄운 건 다시 띄우지 않는다.
async function syncFriendAlerts() {
  if (!state.user.email || !state.sessionToken) return;
  let friends;
  try { friends = (await friendsApi("friends-list")).friends || []; } catch { return; }
  friendsState.friends = friends;
  let seen;
  try { seen = new Set(JSON.parse(localStorage.getItem("crewswap_alerted_friends") || "[]")); } catch { seen = new Set(); }
  let changed = false;
  friends.forEach(f => {
    const key = `${f.status}:${f.id}`;
    if (!["incoming", "friend"].includes(f.status) || seen.has(key)) return;
    seen.add(key); changed = true;
    // 처음 켤 때 이미 친구인 사람까지 「친구가 되었어요」로 쏟아내지 않도록, 받은 요청만 바로 알리고
    // 친구는 내가 요청을 보냈던(보낸 요청 기록이 남은) 경우에만 알린다.
    if (f.status === "friend" && !seen.has(`outgoing:${f.id}`)) return;
    state.alerts.unshift({
      kind: "match", goTo: "friends",
      title: f.status === "incoming" ? "👥 친구 요청 도착" : "👥 친구가 되었어요",
      body: f.status === "incoming" ? `${f.name} 님이 스케줄 공유 친구를 요청했어요 — 친구 탭에서 수락해 주세요` : `${f.name} 님과 서로 스케줄을 볼 수 있어요`,
      time: "방금", createdAt: new Date().toISOString(),
    });
  });
  friends.filter(f => f.status === "outgoing").forEach(f => { const k = `outgoing:${f.id}`; if (!seen.has(k)) { seen.add(k); changed = true; } });
  if (changed) {
    localStorage.setItem("crewswap_alerted_friends", JSON.stringify([...seen].slice(-300)));
    saveState(); renderAlerts();
  }
}

async function fetchRequests() {
  if (!state.user.email) return;
  syncFriendAlerts();
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-get`);
    if (!res.ok) return;
    const data = await res.json();
    const ago = (iso) => {
      const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
      if (mins < 1) return "방금";
      if (mins < 60) return `${mins}분 전`;
      return `${Math.round(mins / 60)}시간 전`;
    };
    const normalizeRoster = r => {
      window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(r.openRoster);
      return r;
    };
    const received = (data.received || []).map(r => normalizeRoster({ ...r, sentAgo: ago(r.createdAt), nickname: r.fromNick, base: r.fromBase })).reverse();
    const sent = (data.sent || []).map(r => normalizeRoster({ ...r, sentAgo: ago(r.createdAt), nickname: r.toNick, base: r.base })).reverse();
    state.requests.sent = sent;
    // 받은 요청 중 아직 종 알림 안 띄운 것 → 종 알림 추가 (있던 것/새 것 모두 한 번씩)
    // 지나간 요청을 가리키는 알림도 함께 지운다.
    const pastIds = new Set([...received, ...sent].filter(requestIsPast).map(r => r.id));
    if (pastIds.size) state.alerts = state.alerts.filter(a => !(a.requestId && pastIds.has(a.requestId)));
    const alerted = getAlertedReqIds();
    let changed = false;
    received.forEach(r => {
      if (alerted.has(r.id) || requestIsPast(r)) return;
      alerted.add(r.id); changed = true;
      const isAsk = r.type === "ask";
      state.alerts.unshift({
        kind: "match",
        title: isAsk ? "💬 양도 의향 문의 도착" : "📩 스왑 요청 도착",
        body: `${r.fromNick || "상대"} 님 · ${r.postTitle || ""}${r.message ? ` — "${r.message}"` : ""}`,
        time: r.sentAgo || "방금",
        createdAt: r.createdAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "received",
      });
      // 토스트는 최근(2분 내) 도착분만 (오래된 것 무더기 토스트 방지)
      const mins = (Date.now() - new Date(r.createdAt).getTime()) / 60000;
      if (mins <= 2) showToast(`${isAsk ? "💬 의향 문의" : "📩 스왑 요청"} 도착 — ${r.fromNick || "상대"} 님`);
    });
    // 내가 보낸 의향 문의가 상대에게 수락됐을 때도 알려줌 (받은 쪽만 알림 가던 문제 보완)
    const seenAccepted = getSeenAskAcceptedIds();
    sent.forEach(r => {
      if (r.type !== "ask" || !r.askAccepted || seenAccepted.has(r.id)) return;
      seenAccepted.add(r.id); changed = true;
      state.alerts.unshift({
        kind: "match",
        title: "✓ 의향 수락됨",
        body: `${r.toNick || "상대"} 님이 관심을 수락했습니다 · ${r.postTitle || ""} — 정식 요청을 보내보세요`,
        time: r.sentAgo || "방금",
        createdAt: new Date().toISOString(),
        requestId: r.id,
        viewMode: "sent",
      });
      showToast(`✓ ${r.toNick || "상대"} 님이 의향을 수락했습니다`);
    });
    // 글작성자가 내 공개 로스터에서 날짜를 골랐을 때 — 요청자의 최종 승인 필요
    const seenPosterPick = new Set(JSON.parse(localStorage.getItem("crewswap_seen_poster_pick") || "[]"));
    sent.forEach(r => {
      if (!r.posterSelected || !r.offered || (r.stage || 1) !== 2 || seenPosterPick.has(r.id)) return;
      seenPosterPick.add(r.id); changed = true;
      state.alerts.unshift({
        kind: "match",
        title: "🔔 스왑 최종 승인 필요",
        body: `${r.toNick || "상대"} 님이 내 공개 스케줄에서 ${(r.offered.days || []).map(d => d + "일").join(", ")}을 선택했습니다 · 교환 내용을 확인해주세요`,
        time: "방금",
        createdAt: r.posterSelectedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "sent",
      });
      showToast(`🔔 ${r.toNick || "상대"} 님의 일정 선택 — 최종 승인이 필요합니다`);
    });
    localStorage.setItem("crewswap_seen_poster_pick", JSON.stringify([...seenPosterPick].slice(-200)));
    // 내가 보낸 정식 요청이 상호 수락됐을 때 알림 (받은 쪽만 알림 가던 문제 보완)
    const seenReqAccepted = new Set(JSON.parse(localStorage.getItem("crewswap_seen_req_accepted") || "[]"));
    sent.forEach(r => {
      if ((r.stage || 1) < 3 || seenReqAccepted.has(r.id)) return;
      // 구버전 ask(offered 즉시)이면서 posterSelected 아닌 건 제외
      if (r.type === "ask" && !r.posterSelected && !r.offered) return;
      seenReqAccepted.add(r.id); changed = true;
      const picked = r.posterSelected && r.offered ? ` (${(r.offered.days || []).map(d => d + "일").join(", ")} 선택됨)` : "";
      state.alerts.unshift({
        kind: "match",
        title: "✓ 스왑 확정 (상호 수락)",
        body: `${r.toNick || "상대"} 님이 내 스케줄에서 바꿀 날을 골랐습니다${picked} · ${r.postTitle || ""} — 회사 상신 단계로 진행하세요`,
        time: "방금",
        createdAt: r.acceptedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "sent",
      });
      showToast(`✓ ${r.toNick || "상대"} 님이 스왑을 확정했습니다`);
    });
    localStorage.setItem("crewswap_seen_req_accepted", JSON.stringify([...seenReqAccepted].slice(-200)));
    // 글작성자에게 요청자의 최종 승인 완료 알림 + 스왑 횟수 1회 반영
    const seenPosterAccepted = new Set(JSON.parse(localStorage.getItem("crewswap_seen_poster_accepted") || "[]"));
    received.forEach(r => {
      if (!r.posterSelected || (r.stage || 1) < 3 || seenPosterAccepted.has(r.id)) return;
      seenPosterAccepted.add(r.id); changed = true;
      recordSwapMatch();
      state.alerts.unshift({
        kind: "match",
        title: "✓ 상대가 스왑을 최종 승인했습니다",
        body: `${r.fromNick || "상대"} 님이 선택한 교환 일정을 승인했습니다 · ${r.postTitle || ""} — 회사 상신을 진행해주세요`,
        time: "방금",
        createdAt: r.acceptedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "received",
      });
      showToast(`✓ ${r.fromNick || "상대"} 님이 스왑을 최종 승인했습니다`);
    });
    localStorage.setItem("crewswap_seen_poster_accepted", JSON.stringify([...seenPosterAccepted].slice(-200)));
    // 내가 보낸 요청이 거절됐을 때 알림
    const seenDeclined = new Set(JSON.parse(localStorage.getItem("crewswap_seen_declined") || "[]"));
    sent.forEach(r => {
      if (!r.declined || seenDeclined.has(r.id)) return;
      seenDeclined.add(r.id); changed = true;
      const isMogijiConflict = r.declineReason === "MOGIJI_REST_CONFLICT";
      const isRestConflict = r.declineReason === "REST_CONFLICT";
      state.alerts.unshift({
        kind: "match",
        title: isMogijiConflict ? "⚠️ 모기지 휴무 규정으로 요청 불가"
          : isRestConflict ? "⚠️ 휴식 규정으로 요청 불가" : "💔 요청/의향 거절됨",
        body: `${r.toNick || "상대"} 님 · ${r.declineMsg || "개인적 사정으로 거절"}`,
        time: "방금",
        createdAt: r.declinedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "sent",
      });
      showToast(isMogijiConflict || isRestConflict
        ? `${isMogijiConflict ? "모기지 휴무" : "휴식"} 규정 불일치로 요청이 진행되지 않았습니다.`
        : `💔 ${r.toNick || "상대"} 님이 요청을 거절했습니다`);
    });
    localStorage.setItem("crewswap_seen_declined", JSON.stringify([...seenDeclined].slice(-200)));
    // #4-a: 글작성자(received)에게 요청자의 회사 상신 독촉 알림
    const seenNudge = new Set(JSON.parse(localStorage.getItem("crewswap_seen_nudge") || "[]"));
    received.forEach(r => {
      if (!r.submitNudgeCount || r.submitted) return;
      const key = `${r.id}:${r.submitNudgeCount}`;
      if (seenNudge.has(key)) return;
      seenNudge.add(key); changed = true;
      state.alerts.unshift({
        kind: "match",
        title: "🔔 회사 상신 확인 요청 도착",
        body: `${r.fromNick || "상대"} 님이 회사 상신 여부를 확인하고 있습니다 · ${r.postTitle || ""} — '회사 상신 완료로 표시'를 눌러주세요`,
        time: "방금",
        createdAt: r.submitNudgedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "received",
      });
      showToast(`🔔 ${r.fromNick || "상대"} 님이 회사 상신 여부를 확인했습니다`);
    });
    localStorage.setItem("crewswap_seen_nudge", JSON.stringify([...seenNudge].slice(-200)));
    // #4-b: 요청자(sent)에게 글작성자의 회사 상신 완료 알림
    const seenSubmitted = new Set(JSON.parse(localStorage.getItem("crewswap_seen_submitted") || "[]"));
    sent.forEach(r => {
      if (!r.submitted || seenSubmitted.has(r.id)) return;
      seenSubmitted.add(r.id); changed = true;
      state.alerts.unshift({
        kind: "match",
        title: "✅ 회사 상신 완료됨",
        body: `${r.toNick || "상대"} 님이 회사에 스왑을 상신했습니다 · ${r.postTitle || ""}`,
        time: "방금",
        createdAt: r.submittedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "sent",
      });
      showToast(`✅ ${r.toNick || "상대"} 님이 회사 상신을 완료했습니다`);
    });
    localStorage.setItem("crewswap_seen_submitted", JSON.stringify([...seenSubmitted].slice(-200)));
    // #4-c: 양쪽 모두에게 회사 상신 반려 알림 — 성사된 줄 알고 있으면 실제 근무를 착각한다
    const seenRejected = new Set(JSON.parse(localStorage.getItem("crewswap_seen_submit_rejected") || "[]"));
    sent.forEach(r => {
      if (!r.submitRejected || seenRejected.has(r.id)) return;
      seenRejected.add(r.id); changed = true;
      state.alerts.unshift({
        kind: "match",
        title: "⛔ 회사 상신 반려됨",
        body: `${r.postTitle || "스왑"} — 회사에서 반려되어 스왑이 성사되지 않았습니다. 사유: ${r.submitRejectedReason || "미기재"}`,
        time: "방금",
        createdAt: r.submitRejectedAt || new Date().toISOString(),
        requestId: r.id,
        viewMode: "sent",
      });
      showToast("⛔ 회사 상신이 반려되었습니다 — 스왑이 성사되지 않았습니다");
    });
    localStorage.setItem("crewswap_seen_submit_rejected", JSON.stringify([...seenRejected].slice(-200)));
    if (changed) { saveAlertedReqIds(alerted); saveSeenAskAcceptedIds(seenAccepted); saveState(); renderAlerts(); }
    state.requests.received = received;
    renderRequests();
    renderReqTabBadge();
  } catch (e) { console.warn("fetchRequests error:", e); }
}

// 앱 켜져 있는 동안 주기적으로 새 요청/글 확인 (가벼운 폴링)
let _pollTimer = null;
function startRequestPolling() {
  if (_pollTimer) return;
  _pollTimer = setInterval(() => {
    if (document.hidden || !state.user.email) return; // 백그라운드면 스킵
    fetchRequests();
    regenCredits(); // 크레딧 시간 재생 체크
  }, 25000);
}

// 받은 요청 중 아직 수락 안 한(대기) 건수를 요청함 탭에 배지로 표시
function renderReqTabBadge() {
  const badge = document.getElementById("reqTabBadge");
  if (!badge) return;
  const pendingReceived = (state.requests.received || []).filter(r => (r.stage || 1) < 3 && !requestIsPast(r)).length;
  const pendingSentApproval = (state.requests.sent || []).filter(r => !requestIsPast(r) &&
    !!r.posterSelected && !!r.offered && (r.stage || 1) === 2).length;
  const pending = pendingReceived + pendingSentApproval;
  if (pending > 0) { badge.textContent = pending; badge.hidden = false; }
  else { badge.hidden = true; }
}

/* 근무유형 칩에서 LAYOV 를 뺐다. 글의 `offered.type` 은 패턴 첫날 유형인데 레이오버
   패턴의 첫날은 아웃바운드라 늘 `국제선`이다. LAYOV 는 중간 체류일에만 붙어서, 이 칩은
   처음부터 한 건도 잡은 적이 없다.
   이미 저장해둔 조건은 지우지 않고 박수 1박 이상으로 옮긴다 — 자세한 이유는
   worker/premium-alerts.mjs 의 migrateLayoverType 주석에 적었다. 두 곳의 규칙은 같아야
   한다. 서버는 알림을 보내고 앱은 화면을 그리므로, 어긋나면 "목록엔 있는데 알림이 안 온다"가
   된다. */
const SAVED_TYPE_OPTIONS = ["OFF", "국내선", "국제선", "RSV", "STBY"];
const LEGACY_LAYOVER_NIGHTS = ["1", "2plus"];

function migrateSavedSearches(searches) {
  const next = (searches || []).map(s => {
    if (!s?.types?.includes("LAYOV")) return s;
    const types = s.types.filter(t => t !== "LAYOV");
    // 이미 박수를 직접 고른 사람은 그 선택이 우선이다 — 덮어쓰지 않는다.
    const nights = s.nights?.length ? s.nights : [...LEGACY_LAYOVER_NIGHTS];
    return { ...s, types, nights };
  }).filter(s => s.keyword || s.types?.length || s.nights?.length);
  return { searches: next };
}
// 「나만의 편조 알림」(무료) — 최대 2명을 등록해 두면, 그분이 있는 비행을 받게 될 때 최종 단계 전에
// 한 번 묻는다. 막지 않는다. 이름은 서버의 내 기록에만 있고 다른 사람에게는 보이지 않는다.
let _avoidNames = null;   // null = 아직 안 불러옴
async function loadAvoidName() {
  if (!state.sessionToken) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/avoid-get`);
    const data = await res.json().catch(() => ({}));
    if (res.ok) { _avoidNames = Array.isArray(data.names) ? data.names : []; renderAvoidBox(); }
  } catch {}
}
function renderAvoidBox() {
  const box = document.getElementById("avoidPersonBox");
  if (!box) return;
  if (_avoidNames === null) { box.innerHTML = ""; loadAvoidName(); return; }
  const input = i => `<input class="avoid-name-input" maxlength="20" placeholder="이름 ${i + 1} (동명이인은 근무표 표기 그대로, 예: 김제주)" value="${escapeHtml(_avoidNames[i] || "")}" />`;
  box.innerHTML = `
    <div class="avoid-row">${input(0)}</div>
    <div class="avoid-row">${input(1)}
      <button type="button" id="avoidSaveBtn" class="secondary-button">${_avoidNames.length ? "변경" : "등록"}</button>
      ${_avoidNames.length ? `<button type="button" id="avoidClearBtn" class="secondary-button">삭제</button>` : ""}
    </div>
    <small>등록한 이름은 나에게만 보이며, 상대방에게는 어떤 알림도 가지 않습니다. 2명까지 등록할 수 있습니다.</small>`;
  const save = async names => {
    try {
      const res = await apiFetch(`${API_BASE}/api/avoid-set`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ names }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { showToast(data.error || "저장하지 못했습니다."); return; }
      _avoidNames = Array.isArray(data.names) ? data.names : [];
      renderAvoidBox();
      showToast(_avoidNames.length ? "등록했습니다." : "등록을 지웠습니다.");
      fetchPosts?.(); fetchRequests?.();
    } catch { showToast("저장 실패 — 네트워크 오류"); }
  };
  document.getElementById("avoidSaveBtn").onclick = () =>
    save([...box.querySelectorAll(".avoid-name-input")].map(el => el.value.trim()).filter(Boolean));
  const clear = document.getElementById("avoidClearBtn");
  if (clear) clear.onclick = () => save([]);
}

function renderSavedSearches() {
  const listEl = document.getElementById("savedList");
  if (!listEl) return;
  renderAvoidBox();
  const searches = state.savedSearches || [];
  const premium = isPremiumUser();
  const nativeApp = isNativeCrewSwapApp();
  const trialExpiry = formatProDate(state.user.proTrialExpiresAt);
  const accessBanner = state.user.proEntitlement === 'trial'
    ? `<div class="premium-access-state is-active"><strong>🎟️ PRO 30일 무료 이용권 사용 중</strong><span>${trialExpiry}까지 자동 알림·무제한 크레딧을 사용할 수 있습니다. 자동 결제되지 않습니다.</span></div>`
    : state.user.proEntitlement === 'lifetime'
      ? `<div class="premium-access-state is-active"><strong>✓ PRO 영구 이용권</strong><span>만료 없이 자동 알림·무제한 크레딧을 사용할 수 있습니다.</span></div>`
      : state.user.proEntitlement === 'sandbox'
        ? `<div class="premium-access-state is-active"><strong>🧪 TestFlight PRO 테스트 이용권</strong><span>${formatProDate(state.user.proExpiresAt)}까지 실제 과금 없이 PRO 기능을 테스트할 수 있습니다.</span></div>`
      : '';

  listEl.innerHTML = !premium
    ? state.user.proTrialAvailable
      ? `<div class="premium-lock"><strong>🎟️ PRO 30일 무료 이용권</strong><small>가입 즉시 시작되지 않습니다. 필요한 시점에 직접 시작하고 30일 동안 자동 알림·무제한 크레딧을 사용해보세요. 결제정보가 필요 없고 자동 결제되지 않습니다.</small><button type="button" id="activateProTrialBtn" class="primary-button">원하는 날짜부터 30일 시작하기</button></div>${proPurchaseControlsHtml()}`
      : `<div class="premium-lock"><strong>PRO 무료 이용권 사용 완료</strong><small>저장한 조건은 그대로 보관되어 있습니다. PRO 영구 이용권을 구매하면 자동 알림을 다시 사용할 수 있습니다.</small></div>${proPurchaseControlsHtml()}`
    : accessBanner + (state.user.proEntitlement === 'trial' ? proPurchaseControlsHtml() : '') + (searches.length
    ? searches.map(s => `
        <div class="saved-item">
          <button class="saved-del" data-id="${s.id}" title="삭제">×</button>
          <strong>🔔 ${escapeHtml(s.label)}</strong>
          <span class="saved-meta">알림 ${(s.notified || []).length}건 받음</span>
        </div>
      `).join("")
    : `<span class="hint">저장한 조건이 없어요.</span>`);

  // 모든 기능이 무료인 동안에는 PRO 혜택 안내를 숨긴다 — 살 것이 없는데 설명만 길어진다(2026-11-22 Kay).
  const benefit = document.getElementById("proBenefitSummary");
  if (benefit) benefit.hidden = !!state.freeEra;
  const addEl = document.getElementById("savedAddForm");
  if (addEl) {
    if (!premium) {
      addEl.innerHTML = '';
    } else {
      const pushEnabled = localStorage.getItem('crewswap_premium_push_enabled') === '1';
      addEl.innerHTML = `
        <div class="premium-push-state ${pushEnabled ? 'is-on' : ''}">
          <strong>${pushEnabled ? '✓ 알림 켜짐' : '알림 꺼짐'}</strong>
          ${pushEnabled ? '' : `<span>${nativeApp ? '앱을 닫아도 받으려면 켜 주세요.' : '홈 화면에 설치한 웹앱에서 받을 수 있어요.'}</span>`}
          <button type="button" id="premiumPushEnableBtn" class="secondary-button">${pushEnabled ? '다시 확인' : '알림 켜기'}</button>
        </div>
        <input id="savedKeyword" placeholder="공항명·IATA·ICAO (예: 다낭, DAD, VVDN)" />
        <div class="saved-field-label">스케줄 유형</div>
        <div class="chip-row" id="savedTypeChips">
          ${SAVED_TYPE_OPTIONS.map(t => `<button type="button" class="filter-chip" data-stype="${t}">${t}</button>`).join("")}
        </div>
        <div class="saved-field-label">박수 <small>(레이오버만)</small></div>
        <div class="chip-row" id="savedNightChips">
          ${NIGHTS_OPTIONS.map(o => `<button type="button" class="filter-chip" data-snight="${o.v}">${o.label}</button>`).join("")}
        </div>
        <button type="button" id="savedAddBtn" class="primary-button" style="width:100%;">+ 이 조건으로 알림받기</button>`;
      let picked = new Set(), pickedNights = new Set();
      document.getElementById("savedTypeChips").querySelectorAll("[data-stype]").forEach(b => {
        b.onclick = () => { const t = b.dataset.stype; if (picked.has(t)) { picked.delete(t); b.classList.remove("is-active"); } else { picked.add(t); b.classList.add("is-active"); } };
      });
      document.getElementById("savedNightChips").querySelectorAll("[data-snight]").forEach(b => {
        b.onclick = () => { const t = b.dataset.snight; if (pickedNights.has(t)) { pickedNights.delete(t); b.classList.remove("is-active"); } else { pickedNights.add(t); b.classList.add("is-active"); } };
      });
      document.getElementById('premiumPushEnableBtn')?.addEventListener('click', enablePremiumBackgroundAlerts);
      document.getElementById("savedAddBtn").onclick = async () => {
        const kw = (document.getElementById("savedKeyword").value || "").trim();
        const types = [...picked];
        const nights = [...pickedNights];
        if (!kw && types.length === 0 && nights.length === 0) { showToast("목적지·유형·박수 중 하나 이상 지정해주세요."); return; }
        const nightLabels = nights.map(n => (NIGHTS_OPTIONS.find(o => o.v === n) || {}).label).filter(Boolean);
        const label = [kw, types.join("/"), nightLabels.join("/")].filter(Boolean).join(" · ");
        state.savedSearches.push({ id: "SS-" + Date.now(), label, keyword: kw, types, nights, notified: [], createdAt: new Date().toISOString() });
        saveState();
        const synced = await syncPremiumAlertSettings();
        renderSavedSearches();
        showToast(synced.ok
          ? `🔔 '${label}' PRO 알림 조건이 서버에 저장됐습니다.`
          : `조건은 기기에 저장됐습니다. 서버 동기화는 다시 시도됩니다.`);
      };
    }
  }
  document.getElementById('activateProTrialBtn')?.addEventListener('click', activateProTrialPass);
  document.getElementById('purchaseLifetimeProBtn')?.addEventListener('click', purchaseLifetimePro);
  document.getElementById('restoreLifetimeProBtn')?.addEventListener('click', restoreLifetimePro);
  loadProProductDisplay();

  listEl.querySelectorAll(".saved-del").forEach(b => b.onclick = async () => {
    state.savedSearches = state.savedSearches.filter(s => s.id !== b.dataset.id);
    saveState();
    await syncPremiumAlertSettings();
    renderSavedSearches();
  });
}

const _posterPick = {};
const _compareOwnInspect = {};

// 알림에서 특정 요청만 보고 있을 때, 지금 걸러 보는 중이라는 것과 전체로 돌아가는 길을 안내한다.
function renderRequestFocusBar(shownReqs) {
  const bar = document.getElementById("requestFocusBar");
  const label = document.getElementById("requestFocusLabel");
  if (!bar) return;
  const focusedReq = state.focusedRequestId ? shownReqs.find(r => r.id === state.focusedRequestId) : null;
  if (!focusedReq) { bar.hidden = true; return; }
  const total = (state.requests[state.reqViewMode] || []).length;
  if (label) {
    label.innerHTML = (state.focusFromAsk ? `💬 이 의향 문의는 아래 <strong>📩 정식 스왑 요청</strong>으로 이어졌습니다<br>` : "")
      + `🔔 알림에서 선택한 <strong>${escapeHtml(focusedReq.postTitle || "요청")}</strong> 1건만 보는 중`
      + (total > 1 ? ` <small>(전체 ${total}건)</small>` : "");
  }
  bar.hidden = false;
}

// 지나간 요청 — 교환하려던 날짜가 모두 오늘 이전이면 더 할 수 있는 게 없다. 목록에서 뺀다(2026-11-21 Kay).
// 서버 기록은 지우지 않는다(상신 반려 분석 등에 쓰인다). 날짜를 알 수 없는 요청은 그대로 둔다.
function requestDateKeys(r) {
  const keysOf = o => {
    if (!o) return [];
    if (Array.isArray(o.dateKeys) && o.dateKeys.length) return o.dateKeys;
    return (o.daySchedules || []).filter(d => d?.month && d?.day).map(d => `${d.month}-${String(d.day).padStart(2, "0")}`);
  };
  return [...keysOf(r.postOffered), ...keysOf(r.offered)];
}
function requestIsPast(r) {
  const keys = requestDateKeys(r);
  if (!keys.length) return false;
  const t = new Date();
  const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  return keys.every(k => k < today);
}

// 의향 묻기 뒤에 같은 사람이 같은 글로 정식 요청을 보냈으면 의향 카드는 숨긴다.
// 둘 다 보이면 같은 근무 카드가 두 장이라 헷갈린다(2026-12-23 Kay). 서버 기록은 그대로 둔다.
function hideAsksWithFormalRequest(list) {
  const who = r => `${r.postId || ""}|${r.fromNick || ""}`;  // 이메일은 상호 수락 전엔 서버가 빼고 보낸다
  const formal = new Set(list.filter(r => r.type !== "ask").map(who));
  return list.filter(r => r.type !== "ask" || !formal.has(who(r)));
}

function renderRequests() {
  const raw = (state.requests[state.reqViewMode] || []).filter(r => !requestIsPast(r));
  const all = hideAsksWithFormalRequest(raw);
  // 숨긴 의향 문의 알림을 눌렀으면 그 의향이 이어진 정식 요청을 보여주고, 그렇다고 알린다.
  state.focusFromAsk = false;
  const hiddenAsk = state.focusedRequestId && !all.some(r => r.id === state.focusedRequestId)
    ? raw.find(r => r.id === state.focusedRequestId && r.type === "ask") : null;
  if (hiddenAsk) {
    const formal = all.find(r => r.type !== "ask" && r.postId === hiddenAsk.postId && r.fromNick === hiddenAsk.fromNick);
    if (formal) { state.focusedRequestId = formal.id; state.focusFromAsk = true; }
  }
  // 알림에서 들어온 경우 그 요청 하나만 보여준다. 목록 전체를 띄우면 최신순 정렬 탓에
  // 다른 요청이 맨 위에 와서, 방금 누른 알림과 다른 내용을 보고 있다고 오해하기 쉽다.
  const focused = state.focusedRequestId
    ? all.filter(r => r.id === state.focusedRequestId)
    : null;
  const reqs = focused && focused.length ? focused : all;
  // 포커스한 요청이 목록에서 사라졌으면(삭제·거절 등) 포커스를 푼다.
  if (state.focusedRequestId && !(focused && focused.length)) state.focusedRequestId = null;
  renderRequestFocusBar(reqs);
  $("#requestList").innerHTML = reqs.length ? reqs.map(r => requestCard(r)).join("") : `<div class="empty-state">${state.reqViewMode==="sent"?"보낸":"받은"} 요청이 없습니다.</div>`;
  $$("#requestList .accept-req-btn").forEach(b => b.onclick = () => acceptRequest(b.dataset.reqId));
  $$("#requestList .ask-accept-btn").forEach(b => b.onclick = () => acceptAsk(b.dataset.reqId));
  $$("#requestList .decline-req-btn").forEach(b => b.onclick = () =>
    declineRequest(b.dataset.reqId, b.dataset.declineReason || null,
      b.dataset.conflict ? JSON.parse(b.dataset.conflict) : null));
  $$("#requestList .delete-req-btn").forEach(b => b.onclick = () => deleteRequest(b.dataset.reqId));
  $$("#requestList .proceed-request-btn").forEach(b => b.onclick = () => proceedToRequestFromAsk(b.dataset.reqId));
  $$("#requestList .submit-nudge-btn").forEach(b => b.onclick = () => nudgeSubmit(b.dataset.reqId));
  $$("#requestList .submit-done-btn").forEach(b => b.onclick = () => markSubmitDone(b.dataset.reqId));
  $$("#requestList .submit-rejected-btn").forEach(b => b.onclick = () => openSubmitRejectDialog(b.dataset.reqId));
  // 내 달력 날짜는 교환 선택과 무관하게 세부 일정만 확인한다.
  $$("#requestList .cmp-own-cell.has-own").forEach(b => b.onclick = () => {
    const reqId = b.dataset.req, day = parseInt(b.dataset.day, 10);
    const isClosing = _compareOwnInspect[reqId] === day;
    _compareOwnInspect[reqId] = isClosing ? null : day;
    $$("#requestList .cmp-own-cell.has-own").forEach(cell => {
      if (cell.dataset.req === reqId) {
        const isInspected = !isClosing && Number(cell.dataset.day) === day;
        cell.classList.toggle("is-inspected", isInspected);
        cell.setAttribute("aria-pressed", String(isInspected));
      }
    });
    updateCompareOwnDetail(reqId);
  });
  // 열린 로스터 달력 날짜 선택 (글작성자가 바꿀 날 고르기 + 세부 일정 표시)
  $$("#requestList .cmp-cell.has-req:not(:disabled)").forEach(b => b.onclick = () => {
    const reqId = b.dataset.req, day = parseInt(b.dataset.day, 10);
    if (!_posterPick[reqId]) _posterPick[reqId] = new Set();
    const set = _posterPick[reqId];
    const isDeselecting = set.has(day);
    if (isDeselecting) set.delete(day);
    else set.add(day);
    b.classList.toggle("is-picked", !isDeselecting);
    b.setAttribute("aria-pressed", String(!isDeselecting));
    updateCompareRequestDetail(reqId);
    updatePosterPickMsg(reqId);
  });
  $$("#requestList .poster-select-btn").forEach(b => b.onclick = () => posterSelectDays(b.dataset.reqId));
  $$("#requestList .requester-approve-btn").forEach(b => b.onclick = () => approvePosterSelection(b.dataset.reqId));
  $$("#requestList .requester-repick-btn").forEach(b => b.onclick = () => rejectPosterSelection(b.dataset.reqId));
  // 25초 폴링으로 카드가 다시 그려져도 선택 조합과 규정 판정 문구를 복원한다.
  // 고정 모기지 충돌은 날짜를 고르기 전부터 안내해야 하므로 열린 요청은 모두 갱신한다.
  reqs.forEach(r => {
    if (document.getElementById(`rosterMsg-${r.id}`)) updatePosterPickMsg(r.id);
  });
}

function compareScheduleDetailHtml(schedule, month) {
  if (!schedule) return "";
  const monthNumber = parseInt((schedule.month || month || state.currentMonth).split("-")[1], 10);
  const title = schedule.title && schedule.title !== "-" ? schedule.title : schedule.type;
  let route = schedule.routeSummary || "";
  if (!route && schedule.type === "ARRIVAL" && schedule.arrivalAirport) route = `${schedule.arrivalAirport} 도착`;
  if (!route && schedule.layoverAirport) route = `${schedule.layoverAirport} 체류`;
  if (!route && schedule.dep && schedule.arr) route = `${schedule.dep} → ${schedule.arr}`;
  const times = [
    schedule.reportTime ? `<span><small>Check-in</small><b>${escapeHtml(schedule.reportTime)}</b></span>` : "",
    schedule.arrivalTime ? `<span><small>도착</small><b>${escapeHtml(schedule.arrivalTime)}</b></span>` : "",
    schedule.releaseTime ? `<span><small>Check-out</small><b>${escapeHtml(schedule.releaseTime)}</b></span>` : "",
  ].filter(Boolean).join("");
  return `<article class="cmp-detail-card">
    <div class="cmp-detail-head">
      <strong>${monthNumber}/${schedule.day} · ${escapeHtml(schedule.type || "일정")}</strong>
      <b>${escapeHtml(title || "일정")}</b>
    </div>
    ${route ? `<p>${escapeHtml(route)}</p>` : ""}
    ${times ? `<div class="cmp-detail-times">${times}</div>` : ""}
  </article>`;
}

function updateCompareOwnDetail(reqId) {
  const request = (state.requests.received || []).find(item => item.id === reqId);
  const panel = document.getElementById(`cmpOwnDetail-${reqId}`);
  if (!request || !panel) return;
  const month = (request.openRoster?.[0] && request.openRoster[0].month) || state.currentMonth;
  const day = _compareOwnInspect[reqId];
  const schedule = state.schedules.find(item =>
    item.day === day && (item.month || state.currentMonth) === month);
  panel.innerHTML = compareScheduleDetailHtml(schedule, month);
  panel.hidden = !schedule;
}

function updateCompareRequestDetail(reqId) {
  const request = (state.requests.received || []).find(item => item.id === reqId);
  const panel = document.getElementById(`cmpRequestDetail-${reqId}`);
  if (!request || !panel) return;
  const picked = _posterPick[reqId] || new Set();
  const schedules = (request.openRoster || [])
    .filter(item => picked.has(item.day))
    .sort((a, b) => a.day - b.day);
  panel.innerHTML = schedules.map(item => compareScheduleDetailHtml(item, item.month)).join("");
  panel.hidden = schedules.length === 0;
}

// 추천일 — 상대의 근무 묶음(연속된 근무일) 중, 받아도 되는 것만 고른다.
//  · 묶음 전체를 받는다(레이오버·연속 비행을 중간에서 자르지 않는다).
//  · 그날 내 일정이 비어 있거나(OFF·근무 없음) 내가 글로 내놓은 날이어야 한다.
//  · 실제 선택과 같은 휴식·모기지 검사(posterPickRestCheckFor)를 통과해야 한다.
//  · 나만의 편조 알림 대상이 있는 날, 오늘 이전 날짜는 뺀다.
// 추천은 표시일 뿐이다. 고른 뒤에는 기존 검사와 서버 검증이 그대로 다시 돈다.
function recommendedPickDays(r) {
  const roster = r.openRoster || [];
  const myPost = (state.myPosts || []).find(p => p.id === r.postId);
  if (!myPost || requesterFixedMogijiViolation(r, myPost)) return new Set();
  const month = (roster[0] && roster[0].month) || state.currentMonth;
  const postedDays = new Set(myPost.offered?.days || []);
  const avoid = new Set(r.avoidDays || []);
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const isDuty = s => s && s.type && s.type !== "OFF";
  const byDay = {}; roster.forEach(s => { byDay[s.day] = s; });
  const days = Object.keys(byDay).map(Number).sort((a, b) => a - b);
  const groups = [];
  for (const d of days) {
    if (!isDuty(byDay[d])) continue;
    const last = groups[groups.length - 1];
    if (last && last[last.length - 1] === d - 1) last.push(d); else groups.push([d]);
  }
  const out = new Set();
  for (const g of groups) {
    const ok = g.every(d => {
      const key = `${month}-${String(d).padStart(2, "0")}`;
      if (key < todayKey || avoid.has(d) || byDay[d].swapLocked) return false;
      const mine = state.schedules.find(s => s.day === d && (s.month || state.currentMonth) === month);
      return postedDays.has(d) || !mine || mine.type === "OFF";
    });
    if (!ok) continue;
    const check = posterPickRestCheckFor(r.id, g);
    if (check.offered && !check.msg && !check.fixed) g.forEach(d => out.add(d));
  }
  return out;
}

// 같은 달을 기준으로 내 로스터와 상대의 공개 로스터를 나란히 렌더한다.
function renderCompareCalendar(r) {
  const roster = r.openRoster || [];
  window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(roster);
  const month = (roster[0] && roster[0].month) || state.currentMonth;
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7; // 월=0
  const openByDay = {}; roster.forEach(s => { openByDay[s.day] = s; });
  const lockedDays = new Set(r.lockedDays || []);
  const picked = _posterPick[r.id] || new Set();
  const myPost = (state.myPosts || []).find(p => p.id === r.postId);
  const fixedMogijiViolation = requesterFixedMogijiViolation(r, myPost);
  if (fixedMogijiViolation && picked.size) picked.clear();
  const postedDays = new Set(myPost?.offered?.days || []);
  const recommended = fixedMogijiViolation ? new Set() : recommendedPickDays(r);
  const inspectedOwnDay = _compareOwnInspect[r.id];
  const dutyShort = t => t === "OFF" ? "OFF" : t === "국내선" ? "국내" : t === "국제선" ? "국제" : t === "GND" ? "지상/훈련" : t;
  const weekday = `<div class="cmp-weekdays"><span>월</span><span>화</span><span>수</span><span>목</span><span>금</span><span>토</span><span>일</span></div>`;
  let myCells = "";
  let requestCells = "";
  for (let i = 0; i < offset; i++) {
    myCells += `<div class="cmp-cell empty"></div>`;
    requestCells += `<div class="cmp-cell empty"></div>`;
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const req = openByDay[d];
    const mine = state.schedules.find(s => s.day === d && (s.month || state.currentMonth) === month);
    const isPosted = postedDays.has(d);
    const ownClass = `${isPosted ? " is-posted" : ""}${inspectedOwnDay === d ? " is-inspected" : ""}`;
    myCells += mine ? `<button type="button" class="cmp-cell cmp-own-cell has-own${ownClass}" data-req="${r.id}" data-day="${d}" aria-pressed="${inspectedOwnDay === d}">
      <span class="cmp-day">${d}</span>
      <span class="cmp-own-duty">${escapeHtml(dutyShort(mine.type))}</span>
      ${mine.routeSummary ? `<em>${escapeHtml(mine.routeSummary)}</em>` : ""}
      ${mine.aircraft ? `<span class="cmp-ac">✈ ${aircraftLabel(mine.aircraft)}</span>` : ""}
      ${isPosted ? `<small>내가 내놓음</small>` : ""}
    </button>` : `<div class="cmp-cell cmp-own-cell"><span class="cmp-day">${d}</span></div>`;
    if (req) {
      const on = picked.has(d) ? " is-picked" : "";
      const route = req.routeSummary && req.routeSummary !== req.type ? `<em>${escapeHtml(req.routeSummary)}</em>` : "";
      requestCells += `<button type="button" class="cmp-cell cmp-request-cell has-req${on}${recommended.has(d) ? " is-recommended" : ""}${fixedMogijiViolation || req.swapLocked ? " is-swap-blocked" : ""}" data-req="${r.id}" data-day="${d}" aria-pressed="${picked.has(d)}"${fixedMogijiViolation ? ' disabled aria-disabled="true" title="내가 내놓은 근무가 상대방의 필수 모기지 휴무와 겹칩니다."' : req.swapLocked ? ' disabled aria-disabled="true" title="상대가 교환할 수 없는 근무입니다."' : ""}>
        <span class="cmp-day">${d}</span>
        <span class="cmp-take">${escapeHtml(dutyShort(req.type))}${route}</span>
        ${req.aircraft ? `<span class="cmp-ac">✈ ${aircraftLabel(req.aircraft)}</span>` : ""}
        ${(r.avoidDays || []).includes(d) ? `<span class="cmp-avoid" title="등록하신 분과 같은 편조 비행">🔔</span>` : ""}
        ${recommended.has(d) ? `<span class="cmp-reco">추천</span>` : ""}
      </button>`;
    } else {
      const locked = lockedDays.has(d);
      requestCells += `<div class="cmp-cell cmp-request-cell is-closed${locked ? " is-locked" : ""}"><span class="cmp-day muted">${d}</span>${locked ? `<small>🔒 비공개</small>` : ""}</div>`;
    }
  }
  return `<div class="compare-month-head"><strong>${y}년 ${m}월</strong><span>두 달력은 같은 날짜 기준입니다</span></div>
  <div class="compare-calendars">
    <section class="cmp-cal cmp-own-cal">
      <h5><span class="cmp-owner-dot mine"></span> 내 스케줄</h5>
      <p>주황색은 내가 스왑 글에 올린 근무입니다.</p>
      ${weekday}
      <div class="cmp-grid">${myCells}</div>
      <div id="cmpOwnDetail-${r.id}" class="cmp-detail-panel" ${inspectedOwnDay ? "" : "hidden"}>
        ${compareScheduleDetailHtml(state.schedules.find(item => item.day === inspectedOwnDay && (item.month || state.currentMonth) === month), month)}
      </div>
    </section>
    <section class="cmp-cal cmp-request-cal">
      <h5><span class="cmp-owner-dot take"></span> 상대가 공개한 스케줄</h5>
      <p>${fixedMogijiViolation ? "내가 내놓은 근무가 상대방의 필수 휴무와 겹쳐 선택할 수 없습니다." : recommended.size ? "⭐ 「추천」은 내 일정이 비어 있고 휴식·모기지 기준을 통과하는 근무입니다. 다른 날도 고를 수 있어요." : "교환받고 싶은 날짜를 누르세요."}</p>
      ${weekday}
      <div class="cmp-grid">${requestCells}</div>
      <div id="cmpRequestDetail-${r.id}" class="cmp-detail-panel" ${picked.size ? "" : "hidden"}>
        ${roster.filter(item => picked.has(item.day)).sort((a, b) => a.day - b.day).map(item => compareScheduleDetailHtml(item, month)).join("")}
      </div>
    </section>
  </div>`;
}

// 글작성자가 고른 날짜 → 휴식검증 미리보기 메세지
function schedulesOfferedByPost(post) {
  if (!post?.offered) return [];
  if (Array.isArray(post.offered.daySchedules) && post.offered.daySchedules.length) {
    return post.offered.daySchedules;
  }
  const keys = Array.isArray(post.offered.dateKeys) && post.offered.dateKeys.length
    ? post.offered.dateKeys
    : (post.offered.days || []).map(day =>
        dayKey(day, post.offered.startDate?.slice(0, 7) || post.deadlineMonth || state.currentMonth));
  return keys.map(key => {
    const { day, month } = parseDayKey(key);
    return state.schedules.find(schedule =>
      schedule.day === day && (schedule.month || state.currentMonth) === month);
  }).filter(Boolean);
}

function protectedMogijiIssueMessage(issue, ownerLabel) {
  if (!issue) return null;
  const restDate = issue.dayKey.split("-").slice(1).map(Number);
  const arrivalDate = issue.arrivalDate.split("-").slice(1).map(Number);
  return `❌ ${ownerLabel} ${restDate[0]}월 ${restDate[1]}일은 ${arrivalDate[0]}월 ${arrivalDate[1]}일 모기지 도착 후 필요한 휴식일입니다. 이 교환으로 근무가 들어가 규정에 맞지 않습니다.`;
}

function requesterFixedMogijiViolation(request, myPost) {
  const policy = window.CrewSwapMogijiPolicy;
  if (!policy || !request || state.user.crewType !== "PILOT") return null;
  const post = myPost || (state.myPosts || []).find(item => item.id === request.postId);
  if (post?.crewType === "CABIN") return null;
  return policy.findProtectedRestViolation(
    request.openRoster || [],
    schedulesOfferedByPost(post),
  );
}

function requesterFixedMogijiMessage(issue) {
  if (!issue) return null;
  const restDate = issue.dayKey.split("-").slice(1).map(Number);
  const arrivalDate = issue.arrivalDate.split("-").slice(1).map(Number);
  const incomingMonth = issue.incoming?.month || issue.dayKey.slice(0, 7);
  const incomingDate = issue.incoming
    ? `${parseInt(incomingMonth.split("-")[1], 10)}월 ${issue.incoming.day}일`
    : `${restDate[0]}월 ${restDate[1]}일`;
  const incomingDuty = issue.incoming?.title || issue.incoming?.type || "근무";
  return `❌ 상대방은 ${arrivalDate[0]}월 ${arrivalDate[1]}일 모기지 도착 후 ${restDate[0]}월 ${restDate[1]}일이 필수 휴무이지만, 내가 내놓은 ${incomingDate} ${escapeHtml(incomingDuty)} 근무를 받게 됩니다.<br><strong>따라서 상대 달력에서 다른 날짜를 선택해도 이 요청자와는 교환할 수 없습니다.</strong>`;
}

function cabinRestIssueMessage(issue, ownerLabel) {
  if (!issue) return null;
  return `❌ ${ownerLabel} 객실 휴식시간 부족 — ${issue.routeKey} 기준 실제 ${fmtDur(Math.max(0, issue.gapMinutes))} · 최소 ${fmtDur(issue.requiredMinutes)} 필요`;
}

function posterPickRestCheck(reqId) {
  return posterPickRestCheckFor(reqId, [...(_posterPick[reqId] || [])]);
}

/* OFF 맞교환 미리 안내 — 서버(off-balance.mjs)와 같은 계산. 스왑 뒤 OFF 가 몇 일 바뀌는지.
   theirRoster 는 화면에서 볼 수 있는 상대 근무만 담겨 있어, 상대 쪽 결과는 참고용이다(서버가 최종 확인). */
function offeredKeys(o) {
  if (Array.isArray(o?.dateKeys) && o.dateKeys.length) return o.dateKeys;
  return (o?.daySchedules || []).map(fdKey);
}
function offBalanceDelta(myRoster, theirRoster, myKeys, theirKeys) {
  const isOff = s => !!s && String(s.type || "").toUpperCase() === "OFF";
  const mine = new Map((myRoster || []).map(s => [fdKey(s), s]));
  const theirs = new Map((theirRoster || []).map(s => [fdKey(s), s]));
  const myGive = new Set(myKeys), theirGive = new Set(theirKeys);
  let me = 0, them = 0;
  for (const k of new Set([...myGive, ...theirGive])) {
    const myAfter = theirGive.has(k) ? isOff(theirs.get(k)) : myGive.has(k) ? true : isOff(mine.get(k));
    const theirAfter = myGive.has(k) ? isOff(mine.get(k)) : theirGive.has(k) ? true : isOff(theirs.get(k));
    me += (myAfter ? 1 : 0) - (isOff(mine.get(k)) ? 1 : 0);
    them += (theirAfter ? 1 : 0) - (isOff(theirs.get(k)) ? 1 : 0);
  }
  return { me, them };
}
function offBalanceMessage(d, checkThem = true) {
  if (d.me < 0) return `❌ 이 스왑으로 내 OFF가 ${-d.me}일 줄어요. OFF는 주고받는 수가 같아야 해요 — 다른 날 상대 OFF를 함께 받거나 내 비행을 고르세요.`;
  if (checkThem && d.them < 0) return `❌ 이 스왑으로 상대 OFF가 ${-d.them}일 줄어요. OFF는 주고받는 수가 같아야 해요 — 다른 날 내 OFF를 함께 주도록 고르세요.`;
  return null;
}

function posterPickRestCheckFor(reqId, days) {
  const r = (state.requests.received || []).find(x => x.id === reqId);
  if (!r) return { offered: null, msg: null, fixed: false };
  const myPost = (state.myPosts || []).find(p => p.id === r.postId);
  const fixedViolation = requesterFixedMogijiViolation(r, myPost);
  if (fixedViolation) {
    return { offered: null, msg: requesterFixedMogijiMessage(fixedViolation), fixed: true };
  }
  if (!days.length) return { offered: null, msg: null, fixed: false };
  const entries = (r.openRoster || []).filter(s => days.includes(s.day));
  const offered = offeredFromRosterDays(entries, r.requesterRole || r.fromRole);
  const givenDays = myPost ? (myPost.offered.days || []) : [];
  if (state.user.crewType === "CABIN") {
    const cabinPolicy = window.CrewSwapCabinPolicy;
    const myPostSchedules = schedulesOfferedByPost(myPost);
    const requesterViolation = cabinPolicy?.findRestViolation(
      r.openRoster || [],
      entries,
      myPostSchedules,
    );
    const posterViolation = cabinPolicy?.findRestViolation(
      state.schedules,
      myPostSchedules,
      entries,
    );
    return {
      offered,
      msg: cabinRestIssueMessage(requesterViolation, "상대 일정") ||
        cabinRestIssueMessage(posterViolation, "내 일정"),
      fixed: false,
    };
  }
  const policy = window.CrewSwapMogijiPolicy;
  const myIncomingViolation = policy?.findProtectedRestViolation(state.schedules, entries);
  const msg =
    offBalanceMessage(offBalanceDelta(state.schedules, r.openRoster || [], offeredKeys(myPost?.offered), entries.map(fdKey))) ||
    protectedMogijiIssueMessage(myIncomingViolation, "내 일정에서") ||
    restIssueMessage(restCheckIncoming(offered, givenDays)) ||
    mogijiIssueMessage(mogijiRestCheckIncoming(offered, givenDays));
  return { offered, msg, fixed: false };
}
function updatePosterPickMsg(reqId) {
  const el = document.getElementById(`rosterMsg-${reqId}`);
  if (!el) return;
  const { offered, msg, fixed } = posterPickRestCheck(reqId);
  if (fixed) {
    if (_posterPick[reqId]) _posterPick[reqId].clear();
    el.classList.add("is-blocked");
    el.innerHTML = msg;
    return;
  }
  el.classList.remove("is-blocked");
  if (!offered) {
    el.innerHTML = `<span>상대 달력에서 받을 근무를 선택하면 교환 내용이 여기에 표시됩니다.</span>`;
    return;
  }
  const r = (state.requests.received || []).find(x => x.id === reqId);
  const myPost = (state.myPosts || []).find(p => p.id === r?.postId);
  const exchange = `<div class="compare-exchange-summary">
    <span><small>내가 줄 근무</small><strong>${escapeHtml(myPost?.offered?.patternName || r?.postTitle || "-")}</strong></span>
    <b>⇄</b>
    <span><small>상대에게 받을 근무</small><strong>${escapeHtml(offered.patternName || "-")}</strong></span>
  </div>`;
  if (msg) { el.innerHTML = `<span style="color:#c53030;">${msg}<br><small>선택한 날짜 조합이 휴식 기준에 맞지 않습니다. 다른 날을 고르세요.</small></span>`; }
  else { el.innerHTML = `${exchange}<span style="color:#1a7a3f;">✓ ${offered.days.map(d=>d+"일").join(", ")} 선택됨 — 휴식 기준 통과</span>`; }
}

async function posterSelectDays(reqId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  const r = (state.requests.received || []).find(x => x.id === reqId);
  if (!r) return;
  const blocked = rosterChangedBlock(r.postId);
  if (blocked) { alert(blocked); reconcileMyPostsWithRoster(); return; }
  const { offered, msg, fixed } = posterPickRestCheck(reqId);
  if (fixed) { showToast("내가 내놓은 근무가 상대방의 필수 모기지 휴무와 겹쳐 이 요청자와는 교환할 수 없습니다."); return; }
  if (!offered) { showToast("바꿀 날을 하나 이상 선택하세요."); return; }
  if (msg) { showToast("휴식 기준 위반 — 다른 날을 선택하세요."); return; }
  try {
    const { res, data, canceled } = await postSwapStep(`${API_BASE}/api/requests-poster-select`,
      { id: reqId, email: state.user.email, offered, realName: state.user.realName || "", employeeId: state.user.employeeId || "", phone: state.user.phone || "" });
    if (canceled) return;
    if (!res.ok) { showToast(data.error || "확정 실패 — 다시 시도해주세요."); return; }
  } catch (e) { showToast("확정 실패 — 네트워크 오류"); return; }
  delete _posterPick[reqId];
  showToast("선택한 일정으로 최종 승인을 요청했습니다.");
  fetchRequests();
}

// 나만의 편조 알림 — 최종 단계에서 서버가 「같은 비행에 그분이 있다」고 알려오면 한 번 묻고,
// 사용자가 진행을 고르면 확인 표시(avoidAck)를 붙여 다시 보낸다. 막지는 않는다(Kay).
async function postSwapStep(url, body) {
  const send = extra => apiFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...extra }) });
  let res = await send({});
  let data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.code === "AVOID_PERSON") {
    if (!confirm("🔔 등록하신 분과 같은 편조 비행입니다. 진행할까요?")) return { res, data, canceled: true };
    res = await send({ avoidAck: true });
    data = await res.json().catch(() => ({}));
  }
  return { res, data };
}

async function approvePosterSelection(reqId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  const r = (state.requests.sent || []).find(x => x.id === reqId);
  if (!confirmScheduleStillMine(offeredText(r?.offered), r?.postTitle, r?.postTitle)) return;
  if (!confirm("상대가 선택한 일정으로 스왑을 최종 승인할까요? 승인 후 서로의 연락처가 공개됩니다.")) return;
  try {
    const { res, data, canceled } = await postSwapStep(`${API_BASE}/api/requests-requester-accept`, {
      id: reqId, email: state.user.email,
      realName: state.user.realName || "", employeeId: state.user.employeeId || "", phone: state.user.phone || "",
    });
    if (canceled) return;
    if (!res.ok) { showToast(data.error || "최종 승인 실패 — 다시 시도해주세요."); return; }
  } catch (e) { showToast("최종 승인 실패 — 네트워크 오류"); return; }
  recordSwapMatch();
  showToast("상호 수락 완료 — 회사 상신 단계로 진행하세요.");
  fetchRequests();
}

async function rejectPosterSelection(reqId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  if (!confirm("이 조합은 거절하고 상대에게 다른 날짜를 골라달라고 할까요?")) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-requester-decline`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: reqId, email: state.user.email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "처리 실패 — 다시 시도해주세요."); return; }
  } catch (e) { showToast("처리 실패 — 네트워크 오류"); return; }
  showToast("상대에게 다른 날짜를 선택해달라고 전달했습니다.");
  fetchRequests();
}

// 요청자 → 글작성자에게 회사 상신 확인 메세지
async function nudgeSubmit(reqId) {
  if (!state.user.email) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-submit-nudge`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: reqId, email: state.user.email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "전송 실패"); return; }
    showToast("🔔 상신 확인 메세지를 보냈습니다.");
    fetchRequests();
  } catch (e) { showToast("전송 실패 — 네트워크 오류"); }
}

// 글작성자가 회사 상신 완료 표시 → 상대에게 알림
async function markSubmitDone(reqId) {
  if (!state.user.email) return;
  if (!confirm("회사에 상신을 완료하셨나요? 완료로 표시하면 상대방에게 알림이 전송됩니다.")) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-submit-done`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: reqId, email: state.user.email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "처리 실패"); return; }
    showToast("✅ 회사 상신 완료로 표시했습니다.");
    fetchRequests();
  } catch (e) { showToast("처리 실패 — 네트워크 오류"); }
}

// 회사 상신이 반려됐을 때 — 사유를 직접 입력받아 기록한다.
// 상호 수락까지 갔는데도 회사에서 막히는 경우가 있고, 그 사유를 모아 두면
// 룰 체크가 무엇을 놓치고 있는지 알 수 있어 다음 업데이트의 근거가 된다.
let _submitRejectReqId = null;

function openSubmitRejectDialog(reqId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  _submitRejectReqId = reqId;
  const field = $("#submitRejectReason");
  if (field) field.value = "";
  const status = $("#submitRejectStatus");
  if (status) status.textContent = "";
  openGenericModal("submitRejectDialog", "submitRejectOverlay");
  setTimeout(() => field?.focus(), 50);
}

function closeSubmitRejectDialog() {
  _submitRejectReqId = null;
  closeGenericModal("submitRejectDialog", "submitRejectOverlay");
}

async function markSubmitRejected(reqId, reason) {
  const res = await apiFetch(`${API_BASE}/api/requests-submit-rejected`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: reqId, reason }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "기록 실패");
  return data;
}

// 상대가 내 양도 의향을 수락했을 때 — 다시 스케줄 고를 필요 없이 바로 정식 요청 모달로
async function proceedToRequestFromAsk(reqId) {
  const r = (state.requests.sent || []).find(x => x.id === reqId);
  if (!r || !r.offered) { showToast("의향 정보를 찾을 수 없습니다."); return; }
  if (!CREDIT_POLICY.canSpend(state, 1, isPremiumUser())) { showToast("크레딧이 부족합니다 — 다음 달 기본 크레딧 또는 PRO를 이용해주세요."); return; }
  let post = state.posts.find(p => p.id === r.postId);
  if (!post) { await fetchPosts(); post = state.posts.find(p => p.id === r.postId); }
  if (!post) { showToast("상대 글이 마감되었거나 삭제되었습니다."); return; }
  // 내가 의향 표시했던 근무를 로스터에서 다시 선택
  const days = r.offered.days || [];
  beginScheduleSelection("request");
  state.schedules.forEach(s => {
    if (days.includes(s.day) && scheduleInCurrentMonth(s)) state.selectedDays.add(dayKey(s.day, s.month));
  });
  if (state.selectedDays.size === 0) {
    showToast("의향 표시했던 근무를 현재 로스터에서 찾지 못했습니다. 요청하기에서 직접 선택해주세요.");
    switchTab("find");
    return;
  }
  renderCalendar();
  renderSelection();
  openRequestModal(r.postId, r.offered);
}

// 받은 의향 문의에 "관심 수락" — 자유 텍스트 답장 없이 구조화된 응답만 허용
async function acceptAsk(reqId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-ask-accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: reqId, email: state.user.email, realName: state.user.realName || "", employeeId: state.user.employeeId || "", phone: state.user.phone || "" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "처리 실패 — 다시 시도해주세요."); return; }
  } catch (e) { showToast("처리 실패 — 네트워크 오류"); return; }
  fetchRequests();
  showToast("💬 관심을 수락했습니다 — 상대가 정식 요청을 보낼 수 있습니다.");
}

// 거절 — 일반 개인 사유와 서버가 검증한 휴식 규정 불일치를 구분해 상대에게 전달한다.
async function declineRequest(reqId, reason = null, conflict = null) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  const isMogijiConflict = reason === "MOGIJI_REST_CONFLICT";
  const isRuleConflict = isMogijiConflict || reason === "REST_CONFLICT";
  const confirmMessage = isMogijiConflict
    ? "휴식 규정 불일치로 거절할까요? 상대방에게 충돌 날짜와 사유가 전달됩니다."
    : reason === "REST_CONFLICT"
      ? "휴식 규정 불일치로 거절할까요? 상대방에게 내 일정의 충돌 날짜와 사유가 전달됩니다."
      : "거절할까요? 상대방에게 개인 사정으로 인한 양해 메세지가 전송됩니다.";
  if (!confirm(confirmMessage)) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-decline`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: reqId, email: state.user.email, reason, conflict }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "거절 처리 실패"); return; }
  } catch (e) { showToast("거절 실패 — 네트워크 오류"); return; }
  state.requests.received = state.requests.received.filter(r => r.id !== reqId);
  renderRequests();
  showToast(isRuleConflict
    ? "규정 불일치로 거절했습니다. 상대방에게 자동 판정 사유가 전달되었습니다."
    : "거절했습니다. 상대방에게 양해 메세지가 전송되었습니다.");
}

async function deleteRequest(reqId, confirmMsg) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  if (!confirm(confirmMsg || "이 요청/의향을 삭제할까요? 상대방 화면에서도 사라집니다.")) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/requests-delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: reqId, email: state.user.email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(data.error || "삭제 실패"); return; }
  } catch (e) { showToast("삭제 실패 — 네트워크 오류"); return; }
  state.requests.sent = state.requests.sent.filter(r => r.id !== reqId);
  state.requests.received = state.requests.received.filter(r => r.id !== reqId);
  renderRequests();
  showToast("삭제했습니다.");
}

function requestCard(r) {
  const newStage = r.stage >= 4 ? 3 : r.stage >= 3 ? 2 : 1;
  const badgeCls = newStage >= 2 ? "accepted" : "";
  const accepted = newStage >= 2;
  const isAsk = r.type === "ask";
  const isSentV = state.reqViewMode === "sent";
  // 새 모델: 요청자가 로스터만 열고 offered 미확정 → 받는 사람(글작성자)이 날짜를 골라야 함
  const isOpenPending = !r.declined && state.reqViewMode === "received" && !r.offered && Array.isArray(r.openRoster) && r.openRoster.length > 0;
  const fixedMogijiViolation = isOpenPending ? requesterFixedMogijiViolation(r) : null;
  const isWaitingSent = !r.declined && isSentV && !r.offered && Array.isArray(r.openRoster) && r.openRoster.length > 0;
  const needsRequesterApproval = !r.declined && isSentV && !!r.posterSelected && !!r.offered && (r.stage || 1) < 3;
  const posterWaitingApproval = !r.declined && state.reqViewMode === "received" && !!r.posterSelected && !!r.offered && (r.stage || 1) < 3;
  // 구버전(offered 즉시 첨부) 수락 버튼 경로 — offered가 있을 때만
  const needsResponse = !r.declined && state.reqViewMode === "received" && !!r.offered && !r.posterSelected && (isAsk ? !r.askAccepted : !accepted);

  // 휴식시간(FOM) + 모기지 휴식일수(노조 협약) 검증 — 받은 정식 요청을 수락하면 내가 r.offered(요청자 근무)를 받게 됨.
  // 내가 내주는 날 = 내 포스트의 days. 상호수락(=내 로스터에 편입) 후 확인.
  let restMsgReceived = null;
  let restDeclineInfo = null;
  if (state.reqViewMode === "received" && !isAsk && needsResponse && r.offered) {
    const myPost = (state.myPosts || []).find(p => p.id === r.postId);
    const givenDays = myPost ? (myPost.offered.days || []) : [];
    const rc = restCheckIncoming(r.offered, givenDays);
    const mc = mogijiRestCheckIncoming(r.offered, givenDays);
    restMsgReceived = restIssueMessage(rc) || mogijiIssueMessage(mc);
    // 휴식시간 부족이면 거절도 「규정 불일치」로 보낸다 — 일반 거절로 보내면 상대에게
    // 「개인적 사정」이라고 전해져 실제 이유를 모른다(2026-10-23).
    // 거절 문구에 넣을 「내 쪽」 충돌 날짜. 상대는 보낼 때 자기 일정만 검사받았으니,
    // 문제가 받는 사람(나) 일정에 있다는 걸 날짜와 함께 알려야 오해가 없다(2026-10-23).
    const monthNum = Number(offeredMonthOf(r.offered).split("-")[1]);
    if (rc && !rc.ok && rc.issues?.[0]) {
      const day = Number(String(rc.issues[0].label || "").match(/^(\d+)일/)?.[1]);
      restDeclineInfo = { kind: "rest", month: monthNum, day: Number.isInteger(day) ? day : null };
    } else if (mc && !mc.ok && mc.issues?.[0]) {
      restDeclineInfo = { kind: "mogiji", month: monthNum, day: Number(mc.issues[0].nextStart) || null };
    }
  }

  // 상호 수락 후 공개할 상대방 연락처
  // received: 상대 = fromRealName/fromEmployeeId/fromPhone
  // sent: 상대 = toRealName/toEmployeeId/toPhone
  const isSent = state.reqViewMode === "sent";
  const otherName = accepted ? (isSent ? r.toRealName : r.fromRealName) : "";
  const otherEmpId = accepted ? (isSent ? r.toEmployeeId : r.fromEmployeeId) : "";
  const otherPhone = accepted ? (isSent ? r.toPhone : r.fromPhone) : "";
  const contactLine = accepted
    ? (otherName || otherEmpId || otherPhone
        ? `${otherName || "미입력"} · ${otherEmpId || "미입력"} · ${otherPhone || "미입력"}`
        : "상대방이 아직 연락처를 등록하지 않았습니다")
    : null;

  const targetPost = (state.myPosts || []).find(post => post.id === r.postId) ||
    (state.posts || []).find(post => post.id === r.postId);
  const targetOffer = r.postOffered || targetPost?.offered || null;
  const targetTitle = targetOffer?.patternName || r.postTitle || "-";
  // 교환하는 두 근무를 같은 깊이로 보여준다. 예전에는 이쪽만 편명·Check-in/out을
  // 펼치고 상대 근무는 요약 한 줄이라, 정작 받을 근무가 몇 시 비행인지 알 수 없었다.
  const exchangeDetailsHtml = offer => {
    const schedules = Array.isArray(offer?.daySchedules) ? offer.daySchedules : [];
    const rows = schedules.map(schedule => {
      const title = schedule.title && schedule.title !== schedule.type ? schedule.title : "";
      const route = schedule.routeSummary || (schedule.dep && schedule.arr ? `${schedule.dep}→${schedule.arr}` : "");
      const times = [
        schedule.reportTime ? `Check-in ${schedule.reportTime}` : "",
        schedule.releaseTime ? `Check-out ${schedule.releaseTime}` : "",
      ].filter(Boolean).join(" · ");
      return [title, route, times].filter(Boolean).join(" · ");
    }).filter(Boolean);
    const detailRows = rows.length ? rows : [offer?.summary || offer?.type || ""].filter(Boolean);
    return detailRows.map(detail => `<small class="req-ex-duty">${escapeHtml(detail)}</small>`).join("");
  };
  const targetDetailsHtml = exchangeDetailsHtml(targetOffer);
  const offeredDetailsHtml = exchangeDetailsHtml(r.offered);

  return `
    <article class="request-card" data-req-card-id="${escapeHtml(r.id || "")}">
      <div class="card-head">
        <div>
          <h3>${escapeHtml(r.postTitle)}</h3>
          <p><span class="req-kind ${r.type === "ask" ? "ask" : "swap"}">${r.type === "ask" ? "💬 의향 묻기" : "📩 스왑 요청"}</span> ${isSent?"내가 보냄":"내가 받음"} · ${r.sentAgo}</p>
        </div>
        <span class="badge ${badgeCls}">${r.status || (isOpenPending ? "바꿀 날 고르기" : isWaitingSent ? "상대가 고르는 중" : needsRequesterApproval ? "내 최종 승인 필요" : "진행 중")}</span>
      </div>
      ${!r.declined && r.message ? `<div class="notice" style="margin-bottom:10px;">💬 ${escapeHtml(r.message)}</div>` : ""}
      ${r.declined && r.declineMsg ? `<div class="notice" style="margin-bottom:10px;border-color:#e53e3e;background:#fff5f5;">${r.declineReason === "MOGIJI_REST_CONFLICT" ? "⚠️" : "💔"} ${escapeHtml(r.declineMsg)}</div>` : ""}
      ${!r.declined && r.offered ? `<div class="req-exchange">
        <div class="req-ex-side"><span>${!isSent?"상대가 줄 근무":"내가 줄 근무"}</span><strong>${escapeHtml(r.offered.patternName || "-")}</strong>${offeredDetailsHtml}</div>
        <div class="req-ex-arrow">⇄</div>
        <div class="req-ex-side"><span>${!isSent?"내가 줄 근무":"상대가 줄 근무"}</span><strong>${escapeHtml(targetTitle)}</strong>${targetDetailsHtml}</div>
      </div>` : ""}
      ${isOpenPending ? `
      <div class="open-roster-pick">
        <h4>📅 내 일정과 상대 일정을 같은 화면에서 비교하세요</h4>
        <p class="cmp-legend">왼쪽(모바일에서는 위)은 내 일정, 오른쪽(아래)은 상대가 공개한 일정입니다.</p>
        ${renderCompareCalendar(r)}
        <div class="roster-pick-msg" id="rosterMsg-${escapeHtml(r.id)}">상대 달력에서 받을 근무를 선택하면 교환 내용이 여기에 표시됩니다.</div>
      </div>` : ""}
      ${isWaitingSent ? `<div class="notice" style="margin-bottom:10px;">⏳ 내 스케줄을 열어 보냈습니다. 상대(글 작성자)가 바꿀 날을 고르는 중입니다.${(r.lockedDays && r.lockedDays.length) ? ` (🔒 ${r.lockedDays.length}일 잠금 제외)` : ""}</div>` : ""}
      ${needsRequesterApproval ? `<div class="approval-notice">🔔 글 작성자가 위 일정을 선택했습니다. 교환 내용을 확인하고 최종 승인해주세요.</div>` : ""}
      ${posterWaitingApproval ? `<div class="approval-notice waiting">⏳ 선택한 일정을 상대에게 보냈습니다. 상대의 최종 승인을 기다리는 중입니다.</div>` : ""}
      ${!r.declined ? `<div class="disclosed-info">
        <h4>공개 정보</h4>
        <div class="info-row"><span>직책/등급</span><strong>${(() => { const rc = r.postOwnerRole || r.requesterRole; return escapeHtml(ROLE_LABELS[rc] || CABIN_ROLE_LABELS[rc] || rc || "-"); })()}</strong></div>
        <div class="info-row"><span>기종/자격</span><strong>${escapeHtml(r.aircraft)} / ${escapeHtml(r.quals)}</strong></div>
        <div class="info-row"><span>베이스</span><strong>${escapeHtml(r.base && r.base !== "비공개" ? r.base : "GMP")}</strong></div>
        <div class="info-row"><span>닉네임</span><strong>${escapeHtml(r.nickname && r.nickname !== "비공개" ? r.nickname : "(상대 닉네임)")}</strong></div>
        <div class="info-row"><span>실명/사번/연락처</span><strong class="${!accepted?"locked":""}">${accepted ? `✓ ${escapeHtml(contactLine)}` : "🔒 상호 수락 후 공개"}</strong></div>
        ${!isAsk ? (() => {
          // 여기 공개 정보는 전부 '상대'의 정보다. 편조만 언제나 글 작성자(postCrewPublic)를
          // 가리키고 있어서, 받은 요청에서는 내 편조가 상대 것처럼 보였다.
          const otherCrew = isSent ? r.postCrewPublic : r.offeredCrewPublic;
          // 편조를 저장하기 전에 올라온 요청은 채울 값이 없다. 안내를 띄워봐야 사용자가
          // 할 수 있는 일이 없으므로 줄 자체를 내보내지 않는다.
          if (!otherCrew && r.offered) return "";
          const locked = !otherCrew;
          const text = otherCrew
            ? `✓ ${escapeHtml(otherCrew)}`
            : "🔒 상호 수락 후 공개";
          return `<div class="info-row"><span>편조구성원</span><strong class="${locked?"locked":""}">${text}</strong></div>`;
        })() : ""}
      </div>` : ""}
      ${r.declined
        ? `<div class="decline-closed-note">${r.declineReason === "MOGIJI_REST_CONFLICT"
            ? "이 요청은 모기지 휴무 규정 불일치로 종료되었습니다."
            : "이 요청은 거절되어 종료되었습니다."}</div>`
        : accepted ? (() => {
        const rules = currentRules();
        const menu = rules.submitMenu || "회사 시스템 → 스케줄 변경 신청";
        const contact = rules.submitContact || "회사 운항편조팀";
        const deadline = rules.deadline
          ? `변경 시작일의 ${rules.deadline.businessDays}영업일 전 ${rules.deadline.hour || 17}시까지`
          : "회사 마감 시각까지";
        // 회사 상신 주체 = 글을 올린 사람(포스트 작성자). received 뷰 = 내가 작성자.
        // 친구 근무에 바로 요청한 건은 요청한 사람이 상신한다(2026-11-21 Kay).
        const friendDirect = !!r.friendDirect || String(r.postId || "").startsWith("FP-");
        const iAmPoster = friendDirect ? isSent : !isSent;
        const submitterRole = friendDirect ? "요청한 사람" : "글 작성자";
        // 친구끼리는 실명으로 — 상대 화면의 이름과 같게(2026-11-21 Kay).
        const myId = (r.friendPeer && state.user.realName) || state.user.nickname || "나";
        const submitted = !!r.submitted;
        const submitRejected = !!r.submitRejected;
        const submitterBanner = iAmPoster
          ? `<div class="submit-owner me">📮 회사 상신은 <strong>${escapeHtml(myId)}(${submitterRole})</strong>님이 진행합니다.</div>`
          : `<div class="submit-owner other">📮 회사 상신은 <strong>${submitterRole}(${r.nickname && r.nickname !== "비공개" ? escapeHtml(r.nickname) : "상대"})</strong>가 진행합니다. 상대의 상신 완료를 기다려 주세요.</div>`;
        // 상신 반려 버튼 — 상신 전후 모두 필요하다. 상신하자마자 반려될 수도 있고,
        // 완료 표시를 한 뒤에 회사에서 반려 통보가 올 수도 있다.
        const rejectBtn = `<button class="withdraw-button submit-rejected-btn" data-req-id="${escapeHtml(r.id)}">⛔ 회사에서 반려됨</button>`;
        // 상신 진행 상태 + 독촉/완료/반려 버튼
        let submitAction = "";
        if (submitRejected) {
          const when = r.submitRejectedAt ? new Date(r.submitRejectedAt) : null;
          const whenTxt = when && !Number.isNaN(when.getTime()) ? ` (${when.getMonth() + 1}/${when.getDate()})` : "";
          submitAction = `<div class="submit-status rejected">⛔ <strong>회사 상신이 반려되었습니다${whenTxt}</strong>
            <div class="submit-reject-reason">사유: ${escapeHtml(r.submitRejectedReason || "사유 미기재")}</div>
            <div class="hint" style="margin-top:6px;">이 스왑은 성사되지 않았습니다. 글은 다시 목록에 노출되며, 필요하면 새 상대를 찾을 수 있습니다.</div></div>`;
        } else if (submitted) {
          const doneMsg = iAmPoster
            ? `<div class="submit-status done">✅ 회사 상신 완료 표시함 — 상대에게 알림이 전송되었습니다.</div>`
            : `<div class="submit-status done">✅ ${submitterRole}가 회사 상신을 완료했습니다.</div>`;
          // 완료 표시 뒤에 반려 통보가 오는 경우가 있어 글 작성자에게는 버튼을 남겨둔다
          submitAction = iAmPoster
            ? `${doneMsg}<div class="submit-actions" style="margin-top:8px;">${rejectBtn}</div>`
            : doneMsg;
        } else if (iAmPoster) {
          const nudged = r.submitNudgeCount ? `<div class="submit-status nudged">🔔 상대가 회사 상신 여부를 확인하고 있습니다 (${r.submitNudgeCount}회).</div>` : "";
          submitAction = `${nudged}<div class="submit-actions" style="margin-top:8px;">
            <button class="primary-button submit-done-btn" data-req-id="${escapeHtml(r.id)}">✅ 회사 상신 완료로 표시</button>
            ${rejectBtn}
          </div>`;
        } else {
          submitAction = `<button class="secondary-button submit-nudge-btn" data-req-id="${escapeHtml(r.id)}" style="width:100%;margin-top:8px;">📩 상신 확인 메세지 보내기</button>`;
        }
        return `
        <div class="submit-guide">
          <h4>📋 회사 상신 방법 (${rules.label || "회사 시스템"})</h4>
          ${submitterBanner}
          <ol>
            <li><strong>${menu}</strong> 메뉴 접속</li>
            <li>본인과 상대방 정보, 변경 일자/패턴 입력</li>
            <li><strong>${deadline}</strong> 회사 근무교환 신청서 작성·제출</li>
            <li>승인/반려 여부는 회사 시스템 알림으로 확인</li>
          </ol>
          <p class="hint">📞 문의: ${contact}</p>
          ${submitAction}
        </div>`;
      })() : `
        <p class="hint">실제 SWAP 가능 여부는 상호 수락 후 회사 J-CREW 시스템 신청을 통해 최종 확정됩니다.</p>
      `}
      ${r.avoidBlocked ? `<div class="avoid-notice">🔔 <strong>등록하신 분과 같은 편조 비행입니다</strong> — 진행은 가능하고, 최종 단계에서 한 번 더 확인합니다.</div>` : ""}
      ${Array.isArray(r.avoidDays) && r.avoidDays.length ? `<div class="avoid-notice">🔔 상대 일정 중 <strong>${r.avoidDays.map(d => `${d}일`).join(", ")}</strong>은 등록하신 분과 같은 편조 비행입니다 — 고를 수는 있습니다.</div>` : ""}
      ${restMsgReceived ? `<div class="notice" style="margin-top:10px;border-color:#e53e3e;background:#fff5f5;color:#c53030;">${restMsgReceived}<br><small>수락 시 휴식시간 기준 위반 — 회사 신청이 반려될 수 있습니다.</small></div>` : ""}
      ${isOpenPending
        ? `<div class="req-respond-buttons">
             <button class="secondary-button decline-req-btn" data-req-id="${escapeHtml(r.id)}"${fixedMogijiViolation ? ' data-decline-reason="MOGIJI_REST_CONFLICT"' : ""}>${fixedMogijiViolation ? "규정 불일치로 거절" : "거절"}</button>
             <button class="primary-button poster-select-btn" data-req-id="${escapeHtml(r.id)}"${fixedMogijiViolation ? " disabled" : ""}>${fixedMogijiViolation ? "필수 휴무 충돌 · 교환 불가" : "이 일정으로 승인 요청"}</button>
           </div>`
        : ""}
      ${needsRequesterApproval
        ? `<div class="req-respond-buttons">
             <button class="secondary-button requester-repick-btn" data-req-id="${escapeHtml(r.id)}">다른 날짜 요청</button>
             <button class="primary-button requester-approve-btn" data-req-id="${escapeHtml(r.id)}">✓ 최종 승인</button>
           </div>`
        : ""}
      ${needsResponse
        ? `<div class="req-respond-buttons">
             <button class="secondary-button decline-req-btn" data-req-id="${escapeHtml(r.id)}"${restDeclineInfo ? ` data-decline-reason="REST_CONFLICT" data-conflict="${escapeHtml(JSON.stringify(restDeclineInfo))}"` : ""}>${restDeclineInfo ? "규정 불일치로 거절" : "거절"}</button>
             <button class="primary-button ${isAsk ? "ask-accept-btn" : "accept-req-btn"}" data-req-id="${escapeHtml(r.id)}"${restMsgReceived ? " disabled" : ""}>${isAsk ? "✓ 관심 수락" : "✓ 상호 수락하기"}</button>
           </div>`
        : ""}
      ${isSent && isAsk && r.askAccepted ? `<button class="primary-button proceed-request-btn" data-req-id="${escapeHtml(r.id)}" style="width:100%;margin-top:10px;">➡ 바로 요청하기 (정식 스왑 요청)</button>` : ""}
      <button class="link-button danger delete-req-btn" data-req-id="${escapeHtml(r.id)}">🗑 삭제</button>
    </article>
  `;
}

/* 최종 승락 직전, 본인 근무표와 대조하라고 한 번 세운다.
 *
 * 앱이 아는 근무표는 마지막으로 불러온 시점의 것이다. 그 뒤에 회사가 바꿨으면 앱은
 * 모른다 — rosterChangedBlock 도 불러온 근무표가 있어야 작동한다. 상호 수락은 되돌릴
 * 수 없고 여기서부터 서로의 실명·연락처가 공개되므로, 마지막 판단은 사람이 한다.
 * 막는 게 아니라 눈으로 확인하게 하는 것이다. */
function confirmScheduleStillMine(give, get, postTitle) {
  const lines = [
    `[${postTitle || "스왑"}]`,
    "",
    give ? `내가 내주는 근무: ${give}` : "",
    get ? `내가 받는 근무: ${get}` : "",
    "",
    "회사 근무표(CrewConnex)에서 위 근무가 지금도 내 근무가 맞는지 확인하셨습니까?",
    "",
    "앱은 마지막으로 불러온 근무표만 알고 있습니다. 그 뒤에 근무가 바뀌었다면 이 스왑은 회사에서 처리되지 않습니다.",
  ].filter(v => v !== null).join("\n");
  return confirm(lines);
}

function offeredText(offered) {
  if (!offered) return "";
  const days = (offered.days || []).map(d => `${d}일`).join(", ");
  const what = offered.patternName || offered.summary || "";
  return [days, what].filter(Boolean).join(" · ");
}

/* 수락 직전에 내 근무표와 한 번 더 대조한다.
 * 불러오기 때 자동으로 내려가지만, 근무표를 안 불러온 채로 요청이 들어오면 그 관문을
 * 지나친다. 여기서 막지 않으면 성사될 수 없는 스왑에 양쪽이 크레딧을 쓴다. */
function rosterChangedBlock(postId) {
  const sync = window.CrewSwapRosterSync;
  const post = (state.myPosts || []).find(p => p.id === postId);
  if (!sync || !post || !state.schedules.length) return null;
  const result = sync.comparePostWithRoster(post, state.schedules, state.currentMonth);
  if (result.status !== "changed") return null;
  const lines = result.changes
    .map(c => `${Number(c.month.slice(5))}/${c.day} ${c.before} → ${c.after}`)
    .join("\n");
  return `이 글의 근무가 회사 근무표에서 바뀌었습니다. 지금은 교환할 수 없습니다.\n${lines}`;
}

async function acceptRequest(reqId) {
  if (!state.user.email) { showToast("이메일 인증 정보가 없습니다."); return; }
  const req = (state.requests.received || []).find(r => r.id === reqId);
  const blocked = rosterChangedBlock(req?.postId);
  if (blocked) { alert(blocked); reconcileMyPostsWithRoster(); return; }
  const myPost = (state.myPosts || []).find(p => p.id === req?.postId);
  if (!confirmScheduleStillMine(offeredText(myPost?.offered), offeredText(req?.offered), req?.postTitle)) return;
  // 객실 Swap 동의권은 월 1회다. 서버 요청 전에 막아야 상대에게 수락 알림이 가지 않는다.
  syncSwapCounters();
  const consent = window.CrewSwapUsage?.canConsent(state.user.crewType, state.user, currentRules());
  if (consent && !consent.ok) { showToast(consent.reason); return; }
  try {
    const { res, data, canceled } = await postSwapStep(`${API_BASE}/api/requests-accept`,
      { id: reqId, email: state.user.email, realName: state.user.realName || "", employeeId: state.user.employeeId || "", phone: state.user.phone || "" });
    if (canceled) return;
    if (!res.ok) { showToast(data.error || "수락 실패 — 다시 시도해주세요."); return; }
  } catch (e) { showToast("수락 실패 — 네트워크 오류"); return; }
  recordSwapMatch();
  recordSwapConsent();   // 남의 요청을 수락한 것 — Swap권과 별도로 센다
  showToast("상호 수락 완료 — 회사 상신 단계로 진행하세요.");
  fetchRequests();
}

function alertTimeAgo(a) {
  if (a.date) return `📅 ${a.date}`;   // 공지 등 게시 날짜가 명시된 경우 날짜 표시
  if (!a.createdAt) return a.time || "방금";
  const mins = Math.max(0, Math.round((Date.now() - new Date(a.createdAt).getTime()) / 60000));
  if (mins < 1) return "방금";
  if (mins < 60) return `${mins}분 전`;
  if (mins < 1440) return `${Math.round(mins / 60)}시간 전`;
  return `${Math.round(mins / 1440)}일 전`;
}

// 앱 아이콘 배지 — 미확인 알림(공지 제외) 수를 iOS/Android 아이콘 숫자로 표시.
// 네이티브(Capacitor)에서만 동작하며, 앱이 실행/폴링 중일 때 갱신됨.
// 배지·벨에 표시할 미읽음 알림 수 (공지 제외). 클릭해서 전체 내용을 확인하면 read=true.
function appBadgeCount() {
  return (state.alerts || []).filter(a => a.kind !== "announce" && !a.read).length;
}

// 알림을 읽음 처리 (배지 숫자 감소). 이미 읽음이면 무시.
function markAlertRead(a) {
  if (!a || a.read) return;
  a.read = true;
  saveState();
  updateBellBadge();
  updateAppBadge();
}
// 벨을 열면 '확인'으로 간주 — 공지 제외 모든 알림을 읽음 처리해 배지를 지운다.
// (기존에는 개별 항목을 탭해야만 읽음 처리돼, 벨만 열면 배지가 안 사라졌음)
function markAllAlertsRead() {
  let changed = false;
  (state.alerts || []).forEach(a => {
    if (a.kind !== "announce" && !a.read) { a.read = true; changed = true; }
  });
  if (changed) saveState();
  updateBellBadge();
  updateAppBadge();
}
async function updateAppBadge() {
  try {
    const Badge = window.Capacitor?.Plugins?.Badge;
    if (!Badge) return; // 웹 프리뷰 등 미지원 환경 — 조용히 무시
    const count = appBadgeCount();
    if (count > 0) await Badge.set({ count });
    else await Badge.clear();
  } catch (e) { /* 권한 없음/미지원 — 무시 */ }
}
async function initAppBadge() {
  try {
    const Badge = window.Capacitor?.Plugins?.Badge;
    if (!Badge) return;
    const perm = await Badge.checkPermissions();
    if (perm.display !== "granted") await Badge.requestPermissions();
    await updateAppBadge();
  } catch (e) { /* 무시 */ }
  // 앱을 백그라운드로 보내거나 다시 열 때마다 배지를 현재 미읽음 수로 재설정.
  // (iOS는 백그라운드 진입 시점에 세팅해야 홈 화면에 안정적으로 표시됨)
  document.addEventListener("visibilitychange", () => { updateAppBadge(); });
}

function setAlertPanel(open) {
  const panel = document.getElementById("alertPanel");
  const backdrop = document.getElementById("alertBackdrop");
  if (panel) panel.hidden = !open;
  if (backdrop) backdrop.hidden = !open;
}

function alertActionLabel(a) {
  if (!a) return "";
  if (a.goTo === "myPostsManager" || (a.kind === "urgent" && a.title?.includes("스왑 마감"))) {
    return "내 스왑 관리로 이동";
  }
  if (a.goTo === "find") return "해당 스왑 확인";
  if (a.goTo === "friends") return "친구 화면으로 이동";
  if (a.kind === "match") {
    return /확정|승인|완료|거절/.test(a.title || "") ? "매칭 결과 확인" : "요청 내용 확인";
  }
  return "";
}

async function openAlertDestination(a) {
  if (!a) return;
  if (a.goTo === "friends") {
    switchTab("friends");
    setAlertPanel(false);
    return;
  }
  if (a.goTo === "find") {
    switchTab("find");
    setAlertPanel(false);
    return;
  }
  if (a.goTo === "myPostsManager" || (a.kind === "urgent" && a.title?.includes("스왑 마감"))) {
    await openMyPostsManager();
    setAlertPanel(false);
    if (a.postId) {
      requestAnimationFrame(() => {
        const target = [...document.querySelectorAll("#myPostList .my-post-card")]
          .find(card => card.dataset.myPostId === String(a.postId));
        if (!target) return;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("is-alert-target");
        setTimeout(() => target.classList.remove("is-alert-target"), 1800);
      });
    }
    return;
  }
  if (a.kind === "match") {
    const mode = a.viewMode || "received";
    state.reqViewMode = mode;
    $$('[data-req-view]').forEach(x => x.classList.toggle("is-active", x.dataset.reqView === mode));
    switchTab("requests");
    setAlertPanel(false);
    // 알림이 가리키는 요청 한 건만 보여준다. switchTab이 안에서 fetchRequests()를
    // fire-and-forget으로 호출해 아직 목록이 없을 수 있으므로, 여기서 await로
    // 응답을 받은 뒤 대상 요청을 특정한다.
    await fetchRequests();
    let targetId = a.requestId;
    if (!targetId) {
      // requestId가 도입되기 전에 만들어진 알림 — 본문에 적힌 글 제목으로 요청을 찾는다.
      // 의향 알림이면 의향 문의를 먼저 찾는다 — 같은 제목의 정식 요청이 먼저 잡히면 안내 없이 그쪽이 열린다.
      const wantAsk = /의향/.test(a.title || "");
      const same = (state.requests[mode] || []).filter(r => r.postTitle && a.body?.includes(r.postTitle));
      const match = same.find(r => (r.type === "ask") === wantAsk) || same[0];
      targetId = match?.id || null;
    }
    state.focusedRequestId = targetId;
    renderRequests();
    if (targetId) {
      const target = document.querySelector(`#requestList .request-card[data-req-card-id="${CSS.escape(targetId)}"]`);
      if (target) {
        target.classList.add("is-alert-target");
        setTimeout(() => target.classList.remove("is-alert-target"), 2600);
      }
    }
  }
}

function renderAlerts() {
  const filter = state.alertFilter;
  const allIndexed = state.alerts.map((a, i) => ({ a, i }));
  const items = filter === "all"
    ? allIndexed.filter(x => !x.a.hiddenInAll)
    : allIndexed.filter(x => x.a.kind === filter);
  $("#alertList").innerHTML = items.length ? items.map(({ a, i }) => {
    const unread = a.kind !== "announce" && !a.read;
    const actionLabel = alertActionLabel(a);
    return `
    <div class="alert-item ${a.kind}${unread ? " is-unread" : ""}" data-alert-idx="${i}" role="button" tabindex="0" aria-expanded="false">
      <button class="alert-del-btn" data-alert-idx="${i}" title="알림 삭제" aria-label="알림 삭제">×</button>
      <strong>${unread ? '<span class="unread-dot"></span>' : ""}${escapeHtml(a.title)}</strong>
      <p class="alert-body">${escapeHtml(a.body)}</p>
      ${a.videoUrl ? `<button type="button" class="secondary-button alert-video-link" data-video-url="${escapeHtml(a.videoUrl)}">▶ 사용법 영상 보기</button>` : ""}
      <span class="time">${alertTimeAgo(a)}</span>
      <span class="alert-expand-hint" hidden>내용 보기 ▾</span>
      ${actionLabel ? `<div class="alert-actions" hidden><button type="button" class="alert-action-button" data-alert-idx="${i}">${actionLabel}</button></div>` : ""}
    </div>`;
  }).join("") : `<div class="empty-state">알림이 없습니다.</div>`;
  $$("#alertList .alert-video-link").forEach(btn => btn.addEventListener("click", async e => {
    e.stopPropagation();
    const url = btn.dataset.videoUrl;
    try {
      if (isNativeApp() && window.Capacitor?.Plugins?.Browser) await window.Capacitor.Plugins.Browser.open({ url });
      else window.open(url, "_blank", "noopener,noreferrer");
    } catch { showToast("영상을 열 수 없습니다. 잠시 후 다시 시도해주세요."); }
  }));
  $$("#alertList .alert-del-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.alertIdx, 10);
      if (state.alertFilter === "all") {
        // 전체 탭: 매칭/마감/공지 메뉴엔 그대로 남기고 '전체'에서만 숨김.
        // 재시작해도 다시 보이지 않도록 알림 자체에 표시해 저장한다.
        if (state.alerts[idx]) state.alerts[idx].hiddenInAll = true;
        saveState();
      } else {
        // 카테고리 탭(매칭/마감/공지): 영구 삭제
        state.alerts.splice(idx, 1);
        saveState();
      }
      renderAlerts();
    });
  });
  // 알림 카드는 내용만 펼치고, 실제 화면 이동은 펼친 뒤 나타나는 별도 버튼으로만 처리한다.
  $$("#alertList .alert-item").forEach(el => {
    const body = el.querySelector(".alert-body");
    const hint = el.querySelector(".alert-expand-hint");
    const action = el.querySelector(".alert-actions");
    const canExpand = Boolean(action) || (body && body.scrollHeight > body.clientHeight + 1);
    if (canExpand) {
      el.classList.add("is-collapsible");
      if (hint) hint.hidden = false;
    } else {
      el.classList.add("is-static");
      el.removeAttribute("role");
      el.removeAttribute("tabindex");
      el.removeAttribute("aria-expanded");
    }
    const toggleDetails = () => {
      if (!el.classList.contains("is-collapsible")) return;
      const a = state.alerts[parseInt(el.dataset.alertIdx, 10)];
      if (!a) return;
      markAlertRead(a);
      const expanded = el.classList.toggle("is-expanded");
      el.setAttribute("aria-expanded", String(expanded));
      el.classList.remove("is-unread");
      const dot = el.querySelector(".unread-dot"); if (dot) dot.remove();
      if (hint) hint.textContent = expanded ? "접기 ▴" : "내용 보기 ▾";
      if (action) action.hidden = !expanded;
    };
    el.addEventListener("click", (event) => {
      if (event.target.closest("button")) return;
      toggleDetails();
    });
    el.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("button")) return;
      event.preventDefault();
      toggleDetails();
    });
  });
  $$("#alertList .alert-action-button").forEach(btn => {
    btn.addEventListener("click", async (event) => {
      event.stopPropagation();
      const a = state.alerts[parseInt(btn.dataset.alertIdx, 10)];
      if (!a) return;
      markAlertRead(a);
      await openAlertDestination(a);
    });
  });
  updateBellBadge();
  updateAppBadge();
}

// 벨 배지 = 미읽음 알림 수 (공지 제외)
function updateBellBadge() {
  const n = appBadgeCount();
  const el = $("#bellBadge");
  if (!el) return;
  el.textContent = n;
  el.style.display = n ? "grid" : "none";
}

/* ====== 9. 이벤트 ====== */
function switchTab(name, { preserveSelection = false } = {}) {
  const currentView = document.querySelector(".view.is-active")?.id;
  if (!preserveSelection && currentView && currentView !== name && state.selectionPurpose) {
    resetScheduleSelection(false);
  }
  state.managingMyPosts = name === "myPostsManager";
  // "스왑하기" 하나로 묶인 find/post는 같은 하단 탭(data-tab="find")을 함께 활성화
  const SWAP_VIEWS = ["swapGuide", "find", "post", "myPostsManager", "premiumAlerts"];
  const bottomActive = SWAP_VIEWS.includes(name) ? "swapGuide" : ["crewAlert", "hotels"].includes(name) ? "schedule" : name;
  $$(".tab").forEach(t => t.classList.toggle("is-active", t.dataset.tab === bottomActive));
  $$(".view").forEach(v => v.classList.toggle("is-active", v.id === name));
  // 사용자·크레딧 헤더는 모든 메뉴에서 숨기고 알림종만 화면에 고정한다.
  document.querySelector(".topbar")?.classList.add("is-compact");
  // 스왑하기 서브탭 상태 동기화
  $$(".swap-subtab").forEach(b => b.classList.toggle("is-active", b.dataset.swaptab === name));
  if (name === "find" || name === "swapGuide") fetchPosts();
  if (name === "premiumAlerts") renderSavedSearches();
  if (name === "crewAlert") renderAvoidBox();
  if (name === "friends") loadFriends();
  if (name === "hotels") loadHotels();
  if (name === "myPostsManager") fetchMyPosts();
  // 하단 탭 등으로 요청함을 직접 열면 전체 목록을 보여준다.
  // (알림에서 들어오는 경로는 switchTab 이후에 focusedRequestId를 세팅한다.)
  if (name === "requests") { state.focusedRequestId = null; fetchRequests(); }
  if (name === "post") fetchMyPosts();
  if (name === "swapGuide") fetchMyPosts();
  renderFlowUi();
  history.replaceState(null, "", "#" + name);
  // 탭 전환 시 항상 맨 위에서 시작 (이전 탭 스크롤 위치 잔존 방지)
  const appEl = document.querySelector(".app");
  if (appEl) appEl.scrollTop = 0;
}

// 직군 변경 시 직책 옵션 교체 · 기종 선택 show/hide
const PILOT_ROLE_OPTIONS = [
  ["CAPTAIN_C","C등급 기장"],["CAPTAIN_B","B등급 기장"],["CAPTAIN_A","A등급 기장"],
  ["FO_C","C등급 부기장"],["FO_B","B등급 부기장"],["FO_A","A등급 부기장"],
];
const CABIN_ROLE_OPTIONS = [
  ["CC","일반 승무원 (CC)"],["AP","부사무장 (AP)"],["PS","사무장 (PS)"],
  ["SP","선임사무장 (SP)"],["CP","수석사무장 (CP)"],
];
function updateRoleSelectForCrewType(crewTypeId, roleSelectId, aircraftLabelId, currentRole) {
  const ct = document.getElementById(crewTypeId);
  const rs = document.getElementById(roleSelectId);
  const al = document.getElementById(aircraftLabelId);
  if (!ct || !rs) return;
  const isCabin = ct.value === "CABIN";
  const opts = isCabin ? CABIN_ROLE_OPTIONS : PILOT_ROLE_OPTIONS;
  const defaultVal = isCabin ? "CC" : "FO_B";
  // new Option() 방식 — innerHTML보다 브라우저 호환성 높음
  while (rs.options.length) rs.remove(0);
  opts.forEach(([v, t]) => rs.add(new Option(t, v)));
  const target = currentRole && opts.find(([v]) => v === currentRole) ? currentRole : defaultVal;
  rs.value = target;
  if (al) al.hidden = isCabin;

  // 조종사/객실 전용 자격 섹션 show/hide
  const isSignup = crewTypeId === "signupCrewType";
  const pilotDiv = document.getElementById(isSignup ? "signupPilotQuals" : "profilePilotQuals");
  const cabinDiv = document.getElementById(isSignup ? "signupCabinQuals" : "profileCabinQuals");
  if (pilotDiv) pilotDiv.hidden = isCabin;
  if (cabinDiv) cabinDiv.hidden = !isCabin;
}

// 당겨서 새로고침 — 현재 탭에 맞는 갱신 (목록 탭만)
const PULL_REFRESH_VIEWS = { find: fetchPosts, requests: fetchRequests, post: fetchMyPosts, schedule: renderAll, swapGuide: fetchPosts };
function currentViewId() {
  const v = document.querySelector(".view.is-active");
  return v ? v.id : "schedule";
}
async function refreshCurrentTab() {
  const fn = PULL_REFRESH_VIEWS[currentViewId()];
  if (!fn) return;
  try { await fn(); } catch (e) { console.warn("pull-refresh error:", e); }
}

// 화면 맨 위에서 아래로 당겼다 놓으면 새로고침 (Capacitor WebView는 기본 새로고침 없음)
function initPullToRefresh() {
  const scroller = document.querySelector(".app");
  if (!scroller) return;
  const ind = document.getElementById("pullRefreshIndicator");
  const THRESHOLD = 70, MAX = 110;
  let startY = 0, pulling = false, dist = 0, refreshing = false;

  scroller.addEventListener("touchstart", e => {
    if (refreshing || scroller.scrollTop > 0 || !PULL_REFRESH_VIEWS[currentViewId()]) { pulling = false; return; }
    startY = e.touches[0].clientY; pulling = true; dist = 0;
  }, { passive: true });

  scroller.addEventListener("touchmove", e => {
    if (!pulling || refreshing) return;
    dist = e.touches[0].clientY - startY;
    if (dist <= 0) { if (ind) ind.style.height = "0px"; return; }
    const pull = Math.min(dist * 0.5, MAX);
    if (ind) {
      ind.style.height = pull + "px";
      ind.textContent = pull >= THRESHOLD ? "↑ 놓으면 새로고침" : "↓ 당겨서 새로고침";
    }
  }, { passive: true });

  const end = async () => {
    if (!pulling || refreshing) { pulling = false; return; }
    pulling = false;
    const trigger = dist * 0.5 >= THRESHOLD;
    if (trigger && ind) {
      refreshing = true;
      ind.style.height = "44px";
      ind.textContent = "⟳ 새로고침 중...";
      await refreshCurrentTab();
      refreshing = false;
    }
    if (ind) { ind.style.height = "0px"; }
    dist = 0;
  };
  scroller.addEventListener("touchend", end, { passive: true });
  scroller.addEventListener("touchcancel", end, { passive: true });
}

function bindEvents() {
  $$('[data-service-link]').forEach(link => link.addEventListener("click", event => {
    event.preventDefault();
    openServiceLink(link.dataset.serviceLink);
  }));
  $$(".tab").forEach(t => t.addEventListener("click", () => {
    const current = document.querySelector(".view.is-active")?.id;
    if (current !== t.dataset.tab) resetScheduleSelection(false);
    switchTab(t.dataset.tab);
  }));
  $("#watchAdButton")?.addEventListener("click", openRewardAd);
  $("#watchAdButtonProfile")?.addEventListener("click", openRewardAd);
  $("#rewardAdStartButton")?.addEventListener("click", startRewardAd);
  $("#rewardAdCancelButton")?.addEventListener("click", closeRewardAd);
  $("#rewardAdOverlay")?.addEventListener("click", closeRewardAd);
  $("#startPostFlow")?.addEventListener("click", startPostGuide);
  $("#homeKeywordForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const keyword = $("#homeKeyword").value.trim();
    if (!keyword) { showToast("찾을 편명·공항·날짜를 입력해 주세요"); return; }
    startFindGuide();
    $("#findKeyword").value = keyword;
    $("#findKeywordForm").requestSubmit();
  });
  $("#homePostList")?.addEventListener("click", e => { const id = e.target.closest("[data-home-post]")?.dataset.homePost; if (id) openHomePost(id); });
  $("#openMyPostsManager")?.addEventListener("click", openMyPostsManager);
  $("#openPremiumAlertManager")?.addEventListener("click", openPremiumAlertManager);
  $("#openProfilePro")?.addEventListener("click", openPremiumAlertManager);
  $("#openMainPro")?.addEventListener("click", openPremiumAlertManager);
  // 급구 쿠폰 — 내 정보의 쿠폰 안내로 바로 간다.
  $("#openMainCoupon")?.addEventListener("click", () => {
    switchTab("profile");
    renderCouponShop();
    setTimeout(() => document.getElementById("couponShop")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  });
  $("#openAvoidAlert")?.addEventListener("click", openAvoidAlert);
  $("#hotelsBack")?.addEventListener("click", () => switchTab("schedule"));
  $("#openHotels")?.addEventListener("click", () => switchTab("hotels"));
  $("#hotelChips")?.addEventListener("click", e => { const c = e.target.closest("[data-hotel]")?.dataset.hotel; if (c) { _hotelCode = c; renderHotels(); } });
  $("#selectedSummary")?.addEventListener("click", e => { const c = e.target.closest("[data-hotel]")?.dataset.hotel; if (c) { _hotelCode = c; switchTab("hotels", { preserveSelection: true }); } });
  $("#crewAlertBack")?.addEventListener("click", () => switchTab("schedule"));
  $("#openFriends")?.addEventListener("click", () => { resetScheduleSelection(false); switchTab("friends"); });
  $("#friendsBack")?.addEventListener("click", () => switchTab("schedule"));
  $("#friendSearchForm")?.addEventListener("submit", e => { e.preventDefault(); searchFriends(); });
  $("#friends")?.addEventListener("click", onFriendsClick);
  $("#premiumAlertBack")?.addEventListener("click", () => exitGuideFlow("swapGuide"));
  $("#closeMyPostsManager")?.addEventListener("click", () => {
    state.managingMyPosts = false;
    renderMyPosts();
    switchTab("swapGuide");
  });
  $("#openSwapMenuFromSchedule")?.addEventListener("click", () => exitGuideFlow("swapGuide"));
  $$(".flow-exit-btn").forEach(button => button.addEventListener("click", () => exitGuideFlow("swapGuide")));
  $$(".find-guide-cancel").forEach(button => button.addEventListener("click", () => exitGuideFlow("swapGuide")));
  $$("#guideTypeChips [data-guide-type]").forEach(button => button.addEventListener("click", () => {
    const type = button.dataset.guideType;
    const index = state.filters.types.indexOf(type);
    if (index >= 0) state.filters.types.splice(index, 1);
    else state.filters.types.push(type);
    syncGuideTypeChips();
  }));
  $("#findGuideNext1")?.addEventListener("click", () => setFindGuideStep(2));
  $("#findKeywordForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const keyword = ($("#findKeyword")?.value || "").trim();
    if (!keyword) { showToast("찾을 편명·공항·날짜를 입력해 주세요"); return; }
    state.filters = { direction: "all", types: [], date: "all", time: "all", arrTime: "all", region: "all", layover: "all", airports: [], keyword };
    setFindGuideStep(3);
  });
  $("#findGuideShowAll")?.addEventListener("click", () => {
    state.filters = {
      direction: "all",
      types: [],
      date: "all",
      time: "all",
      arrTime: "all",
      region: "all",
      layover: "all",
      airports: [],
    };
    syncGuideTypeChips();
    syncMainFilterControls();
    setFindGuideStep(3);
  });
  $("#findGuideBack1")?.addEventListener("click", () => setFindGuideStep(1));
  $("#findGuideEdit")?.addEventListener("click", () => setFindGuideStep(1));
  $("#findGuideNext2")?.addEventListener("click", () => {
    state.filters.date = $("#guideDate")?.value || "all";
    state.filters.time = $("#guideTime")?.value || "all";
    state.filters.region = $("#guideRegion")?.value || "all";
    state.filters.airports = parseAirportList($("#guideAirports")?.value || "");
    syncMainFilterControls();
    setFindGuideStep(3);
  });
  // 스왑하기 서브탭 (바꿀 근무 찾기 / 스왑 요청 올리기)
  $$(".swap-subtab").forEach(b => b.addEventListener("click", () => {
    resetScheduleSelection(false);
    state.managingMyPosts = false;
    switchTab(b.dataset.swaptab);
  }));
  // 스왑 찾기 새로고침
  $("#refreshFindBtn")?.addEventListener("click", () => { fetchPosts(); showToast("최신 글을 불러왔습니다."); });
  // 직군 변경 → 직책 옵션 동적 전환 (가입 팝업 + 프로필 탭)
  const signupCT = $("#signupCrewType");
  if (signupCT) {
    updateRoleSelectForCrewType("signupCrewType", "signupRole", "signupAircraftLabel");
    signupCT.addEventListener("change", () =>
      updateRoleSelectForCrewType("signupCrewType", "signupRole", "signupAircraftLabel"));
  }
  const profileCT = $("#crewTypeInput");
  if (profileCT) {
    updateRoleSelectForCrewType("crewTypeInput", "roleTypeInput", "aircraftInputLabel", state.user.roleType);
    profileCT.addEventListener("change", () =>
      updateRoleSelectForCrewType("crewTypeInput", "roleTypeInput", "aircraftInputLabel"));
  }

  // 월 전환
  const prevBtn = document.getElementById("prevMonthBtn");
  const nextBtn = document.getElementById("nextMonthBtn");
  if (prevBtn) prevBtn.addEventListener("click", () => changeMonth(-1));
  if (nextBtn) nextBtn.addEventListener("click", () => changeMonth(+1));

  // ── 이메일 인증 ──────────────────────────────────────────────
  let _verifyToken = null;   // send-verify 에서 받은 토큰
  let _verifyEmail = null;   // 인증 완료된 이메일 (null = 미완료)
  let _verifyCode  = null;   // 인증 완료된 코드 (user-signup 서버 재검증용)
  let _verifyCooldown = null; // 재발송 쿨다운 타이머 ID

  function setVerifyStatus(msg, type) {
    // type: "ok" | "err" | "hint"
    const el = $("#verifyStatus");
    if (!el) return;
    el.textContent = msg;
    el.style.color = type === "ok" ? "var(--c-pass)" : type === "err" ? "var(--c-fail)" : "var(--muted)";
  }

  // 인증 UI 초기화 (탈퇴/재가입 시 "이미 인증 완료" 잔존 방지)
  function resetVerifyUI() {
    _verifyEmail = null;
    if (_verifyCooldown) { clearInterval(_verifyCooldown); _verifyCooldown = null; }
    const emailEl = $("#signupEmail");
    if (emailEl) { emailEl.value = ""; emailEl.readOnly = false; emailEl.disabled = false; }
    const codeRow = $("#verifyCodeRow"); if (codeRow) codeRow.hidden = true;
    const codeInput = $("#verifyCodeInput"); if (codeInput) codeInput.value = "";
    const sendBtn = $("#sendVerifyBtn"); if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = "코드 발송"; }
    setVerifyStatus("", "hint");
  }
  window.__resetVerifyUI = resetVerifyUI; // 다른 핸들러에서 호출용

  function startCooldown(btn, seconds) {
    let remaining = seconds;
    btn.disabled = true;
    btn.textContent = `재발송 (${remaining}초)`;
    _verifyCooldown = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(_verifyCooldown);
        _verifyCooldown = null;
        btn.disabled = false;
        btn.textContent = "재발송";
      } else {
        btn.textContent = `재발송 (${remaining}초)`;
      }
    }, 1000);
  }

  $("#sendVerifyBtn").addEventListener("click", async () => {
    const email = ($("#signupEmail").value || "").trim();
    const btn = $("#sendVerifyBtn");
    if (!email) { setVerifyStatus("이메일을 입력해주세요.", "err"); return; }
    if (!email.endsWith("@jejuair.net")) {
      setVerifyStatus("제주항공 이메일(@jejuair.net)을 입력해주세요.", "err");
      return;
    }
    btn.disabled = true;
    btn.textContent = "발송 중…";
    setVerifyStatus("인증 코드를 발송하고 있습니다…", "hint");
    try {
      const res = await apiFetch(`${API_BASE}/api/send-verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVerifyStatus(data.error || "발송 실패. 다시 시도해주세요.", "err");
        btn.disabled = false;
        btn.textContent = "코드 발송";
        return;
      }
      _verifyToken = data.token;
      _verifyEmail = null;
      $("#verifyCodeRow").hidden = false;
      $("#verifyCodeInput").value = "";
      $("#verifyCodeInput").focus();
      setVerifyStatus(`${email} 으로 코드를 발송했습니다. 10분 이내 입력해주세요.`, "hint");
      startCooldown(btn, 60);
    } catch (e) {
      setVerifyStatus("네트워크 오류. 잠시 후 다시 시도해주세요.", "err");
      btn.disabled = false;
      btn.textContent = "코드 발송";
    }
  });

  $("#checkVerifyBtn").addEventListener("click", async () => {
    const email = ($("#signupEmail").value || "").trim().toLowerCase();
    const code  = ($("#verifyCodeInput").value || "").trim();
    const btn   = $("#checkVerifyBtn");
    if (!code || code.length !== 6) {
      setVerifyStatus("6자리 코드를 입력해주세요.", "err");
      return;
    }
    if (!_verifyToken) {
      setVerifyStatus("먼저 코드를 발송해주세요.", "err");
      return;
    }
    btn.disabled = true;
    btn.textContent = "확인 중…";
    try {
      const res = await apiFetch(`${API_BASE}/api/check-verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code, token: _verifyToken }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVerifyStatus(data.error || "인증 실패.", "err");
        btn.disabled = false;
        btn.textContent = "인증 확인";
        return;
      }
      _verifyEmail = email;
      _verifyCode = code;
      if (data.registered) {
        setVerifyStatus("이미 가입된 이메일입니다 — 로그인해주세요.", "err");
        openLoginModal(email);
        return;
      }
      setVerifyStatus("✓ 이메일 인증 완료!", "ok");
      $("#verifyCodeRow").hidden = true;
      if (_verifyCooldown) { clearInterval(_verifyCooldown); _verifyCooldown = null; }
      const sendBtn = $("#sendVerifyBtn");
      sendBtn.disabled = true;
      sendBtn.textContent = "인증 완료 ✓";
      btn.textContent = "인증 확인";
    } catch (e) {
      setVerifyStatus("네트워크 오류. 잠시 후 다시 시도해주세요.", "err");
      btn.disabled = false;
      btn.textContent = "인증 확인";
    }
  });

  // ── 가입 폼 제출 (서버 계정 생성) ──────────────────────────────
  $("#signupForm").addEventListener("submit", async e => {
    e.preventDefault();
    if (!_verifyEmail) {
      setVerifyStatus("회사 이메일 인증을 완료해주세요.", "err");
      $("#signupEmail").focus();
      return;
    }
    const username = ($("#signupNickname").value || "").trim();
    const pw  = $("#signupPassword").value || "";
    const pw2 = $("#signupPassword2").value || "";
    const policyAgreed = $("#signupPolicyAgree")?.checked;
    if (!username) { setVerifyStatus("아이디(표시 이름)를 입력해주세요.", "err"); $("#signupNickname").focus(); return; }
    if (pw.length < 6) { setVerifyStatus("비밀번호는 6자 이상이어야 합니다.", "err"); $("#signupPassword").focus(); return; }
    if (pw !== pw2) { setVerifyStatus("비밀번호가 일치하지 않습니다.", "err"); $("#signupPassword2").focus(); return; }
    if (!policyAgreed) { setVerifyStatus("이용약관과 개인정보처리방침에 동의해주세요.", "err"); $("#signupPolicyAgree")?.focus(); return; }

    // 프로필 값 수집
    const crewType = $("#signupCrewType").value;
    const profile = {
      airline: $("#signupAirline").value, crewType,
      nickname: username,
      roleType: $("#signupRole").value,
      aircraft: $("#signupAircraft").value,
      base: $("#signupBase").value,
      edto: $("#signupEdto").checked, cat2: $("#signupCat2").checked, cat3: $("#signupCat3").checked,
      realName: $("#signupRealName").value.trim(),
      employeeId: $("#signupEmployeeId").value.trim(),
      phone: $("#signupPhone").value.trim(),
    };
    if (crewType === "CABIN") {
      profile.gender = $("#signupGender").value;
      profile.hasBroadcastRating = $("#signupBroadcast")?.checked || false;
      profile.languages = ["Japanese","Chinese","Ann_JA","Ann_CA"]
        .filter(k => document.getElementById(`signup${k === "Japanese" ? "LangJP" : k === "Chinese" ? "LangCN" : k === "Ann_JA" ? "AnnJA" : "AnnCA"}`)?.checked);
    }

    const btn = e.submitter || $("#signupForm button[type=submit]");
    if (btn) btn.disabled = true;
    setVerifyStatus("계정을 생성하는 중…", "hint");
    try {
      const res = await apiFetch(`${API_BASE}/api/user-signup`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: _verifyEmail, code: _verifyCode, token: _verifyToken, username, password: pw, profile,
          policyConsent: { privacyVersion: POLICY_VERSION, termsVersion: POLICY_VERSION },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setVerifyStatus("❌ " + (data.error || "가입 실패"), "err");
        if (res.status === 409) openLoginModal(_verifyEmail); // 이미 가입 → 로그인 유도
        return;
      }
      state.sessionToken = data.sessionToken || null;
      state.sessionExpiresAt = data.sessionExpiresAt || null;
      applyLoggedInProfile(_verifyEmail, data.profile || profile, data.premium, data.wallet);
      saveState();
      renderCredits();
      closeSignupModal();
      showToast("가입 완료 · 이번 달 기본 크레딧 3개 지급! '📥 CrewConnex 불러오기'로 내 스케줄을 가져오세요.");
    } catch (err) {
      setVerifyStatus("네트워크 오류 — 잠시 후 다시 시도해주세요.", "err");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // ── 로그인 ────────────────────────────────────────────────────
  $("#loginForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const email = ($("#loginEmail").value || "").trim().toLowerCase();
    const pw = $("#loginPassword").value || "";
    const st = $("#loginStatus");
    const setSt = (m, ok) => { if (st) { st.textContent = m; st.style.color = ok ? "var(--c-pass)" : "var(--c-fail)"; } };
    if (!email || !pw) { setSt("이메일과 비밀번호를 입력해주세요.", false); return; }
    const btn = e.submitter;
    if (btn) btn.disabled = true;
    setSt("로그인 중…", true);
    if (st) st.style.color = "var(--muted)";
    try {
      const res = await apiFetch(`${API_BASE}/api/user-login`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setSt("❌ " + (data.error || "로그인 실패"), false); return; }
      $("#loginPassword").value = "";
      state.sessionToken = data.sessionToken || null;
      state.sessionExpiresAt = data.sessionExpiresAt || null;
      applyLoggedInProfile(data.email || email, data.profile, data.premium, data.wallet);
      closeLoginModal();
      showToast(`${data.username || "님"} 로그인 완료`);
    } catch (err) {
      setSt("네트워크 오류 — 잠시 후 다시 시도해주세요.", false);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  $("#goToLoginBtn")?.addEventListener("click", () => openLoginModal($("#signupEmail")?.value || ""));
  $$("#publicBoardPanel [data-board-crew]").forEach(b => b.addEventListener("click", () => { publicBoard.crewType = b.dataset.boardCrew; renderPublicBoard(false); }));
  $("#publicBoardSignupBtn")?.addEventListener("click", () => { closePublicBoard(); openSignupModal(); });
  $("#publicBoardLoginBtn")?.addEventListener("click", () => { closePublicBoard(); openLoginModal(state.user.email || ""); });
  $("#goToBoardBtn")?.addEventListener("click", openPublicBoard);
  // 로그인 창 ✕ — 로그인하지 않은 상태면 가입 없이 둘러보기로 보낸다. 빈 앱 화면에 두면
  // 뒤에서 도는 요청이 「로그인 만료」로 창을 다시 띄운다(2026-11-22 Kay).
  $("#loginCloseBtn")?.addEventListener("click", () => {
    closeLoginModal();
    if (!state.sessionToken) openPublicBoard();
  });
  $("#goToSignupBtn")?.addEventListener("click", () => { closeLoginModal(); openSignupModal(); });
  $("#goToResetBtn")?.addEventListener("click", () => openResetModal());
  $("#resetBackBtn")?.addEventListener("click", () => { closeResetModal(); openLoginModal(); });

  // ── 비밀번호 재설정 ───────────────────────────────────────────
  let _resetToken = null, _resetVerified = null, _resetCode = null;
  const setResetStatus = (m, type) => {
    const el = $("#resetStatus"); if (!el) return;
    el.textContent = m;
    el.style.color = type === "ok" ? "var(--c-pass)" : type === "err" ? "var(--c-fail)" : "var(--muted)";
  };
  $("#resetSendBtn")?.addEventListener("click", async () => {
    const email = ($("#resetEmail").value || "").trim().toLowerCase();
    const btn = $("#resetSendBtn");
    if (!email.endsWith("@jejuair.net")) { setResetStatus("제주항공 이메일(@jejuair.net)을 입력해주세요.", "err"); return; }
    btn.disabled = true; btn.textContent = "발송 중…";
    try {
      const res = await apiFetch(`${API_BASE}/api/send-verify`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) { setResetStatus(data.error || "발송 실패", "err"); btn.disabled = false; btn.textContent = "코드 발송"; return; }
      _resetToken = data.token; _resetVerified = null;
      $("#resetCodeRow").hidden = false;
      $("#resetCodeInput").value = "";
      $("#resetCodeInput").focus();
      setResetStatus(`${email} 으로 코드를 발송했습니다.`, "hint");
      btn.textContent = "재발송";
      setTimeout(() => { btn.disabled = false; }, 3000);
    } catch (e) { setResetStatus("네트워크 오류", "err"); btn.disabled = false; btn.textContent = "코드 발송"; }
  });
  $("#resetCheckBtn")?.addEventListener("click", async () => {
    const email = ($("#resetEmail").value || "").trim().toLowerCase();
    const code = ($("#resetCodeInput").value || "").trim();
    if (!_resetToken) { setResetStatus("먼저 코드를 발송해주세요.", "err"); return; }
    try {
      const res = await apiFetch(`${API_BASE}/api/check-verify`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, code, token: _resetToken }),
      });
      const data = await res.json();
      if (!res.ok) { setResetStatus(data.error || "인증 실패", "err"); return; }
      if (!data.registered) { setResetStatus("가입되지 않은 이메일입니다. 회원가입을 진행해주세요.", "err"); return; }
      _resetVerified = email; _resetCode = code;
      setResetStatus("✓ 인증 완료 — 새 비밀번호를 설정하세요.", "ok");
      $("#resetCodeRow").hidden = true;
    } catch (e) { setResetStatus("네트워크 오류", "err"); }
  });
  $("#resetForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!_resetVerified) { setResetStatus("이메일 인증을 완료해주세요.", "err"); return; }
    const pw = $("#resetPassword").value || "", pw2 = $("#resetPassword2").value || "";
    if (pw.length < 6) { setResetStatus("비밀번호는 6자 이상이어야 합니다.", "err"); return; }
    if (pw !== pw2) { setResetStatus("비밀번호가 일치하지 않습니다.", "err"); return; }
    const btn = e.submitter; if (btn) btn.disabled = true;
    try {
      const res = await apiFetch(`${API_BASE}/api/user-reset-password`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: _resetVerified, code: _resetCode, token: _resetToken, password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setResetStatus("❌ " + (data.error || "재설정 실패"), "err"); return; }
      showToast("비밀번호가 변경되었습니다. 새 비밀번호로 로그인해주세요.");
      closeResetModal(); openLoginModal(_resetVerified);
    } catch (err) { setResetStatus("네트워크 오류", "err"); }
    finally { if (btn) btn.disabled = false; }
  });

  // ── 로그아웃 ──────────────────────────────────────────────────
  $("#logoutButton")?.addEventListener("click", () => logout());

  $("#importScheduleButton").addEventListener("click", openImportDialog);

  $("#crewCloseButton")?.addEventListener("click", () => closeGenericModal("crewDialog", "crewOverlay"));

  // (import-tab 전환 핸들러 제거 — 단일 모드 사용)

  // Enter 키로 로그인 트리거 (form method="dialog" 가 Enter 로 닫히는 문제 방지)
  ["ccUsername", "ccPassword"].forEach(id => {
    const el = $("#" + id);
    if (el) el.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); $("#ccLoginButton").click(); }
    });
  });

  // 🚀 자동 로그인 (CrewConnex — Worker의 /api/crewconnex)
  $("#ccLoginButton").addEventListener("click", async () => {
    const username = ($("#ccUsername").value || "").trim();
    const password = $("#ccPassword").value || "";
    const userName = username; // CrewConnex ID = 본인 이름 (편조 자기 제외용)
    const status = $("#ccLoginStatus");
    if (!username || !password) {
      status.style.color = "var(--c-fail)";
      status.textContent = "⚠ 아이디/비밀번호를 입력하세요";
      return;
    }
    status.style.color = "var(--muted)";
    status.textContent = "";
    setImportBusy(true);
    $("#ccLoginButton").disabled = true;
    try {
      const resp = await apiFetch(`${API_BASE}/api/crewconnex`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, userName }),
      });
      const data = await resp.json();
      window.__lastCrewconnex = data; // 디버그용 — 마지막 응답 저장
      console.log("%c📡 CrewConnex 응답", "background:#7a4fcf;color:#fff;padding:3px 8px;border-radius:4px;", data);
      if (!resp.ok || data.error) {
        status.style.color = "var(--c-fail)";
        status.textContent = "❌ " + (data.error || "로그인 실패");
        return;
      }
      const schedules = data.schedules || [];
      if (schedules.length === 0) {
        status.style.color = "var(--c-warn)";
        status.textContent = "⚠ 로그인 성공했으나 스케줄을 찾지 못함";
        return;
      }
      status.style.color = "var(--c-pass)";
      const months = data.months || [];
      const metaArr = Array.isArray(data.meta) ? data.meta : [data.meta || {}];
      const totalBLH = metaArr.map(m => m.totalBLH || "-").join(" + ");
      status.innerHTML = `✅ ${schedules.length}건 (월: <strong>${months.join(", ") || "단일"}</strong>, BLH ${totalBLH})`;
      // 디버그 로그 콘솔 출력
      if (data.debug && Array.isArray(data.debug)) {
        console.group("%c🔍 CrewConnex 파싱 디버그", "background:#2e6fd6;color:#fff;padding:3px 8px;border-radius:4px;");
        data.debug.forEach(line => console.log(line));
        console.groupEnd();
      }
      // 비밀번호 즉시 폐기
      $("#ccPassword").value = "";
      applyImportedSchedules(schedules);
    } catch (err) {
      status.style.color = "var(--c-fail)";
      if (!navigator.onLine || /load failed|network|fetch/i.test(err.message || "")) {
        status.textContent = "📶 인터넷 연결을 확인하고 다시 시도해주세요.";
      } else {
        status.textContent = "❌ 연결 오류: " + err.message;
      }
    } finally {
      setImportBusy(false);
      $("#ccLoginButton").disabled = false;
    }
  });



  // 회사 상신 반려 사유 입력
  document.getElementById("submitRejectCancel")?.addEventListener("click", closeSubmitRejectDialog);
  document.getElementById("submitRejectOverlay")?.addEventListener("click", closeSubmitRejectDialog);
  document.getElementById("submitRejectForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const reqId = _submitRejectReqId;
    const field = document.getElementById("submitRejectReason");
    const status = document.getElementById("submitRejectStatus");
    const button = document.getElementById("submitRejectConfirm");
    const reason = (field?.value || "").trim();
    if (!reqId) { closeSubmitRejectDialog(); return; }
    if (!reason) { if (status) status.textContent = "반려 사유를 입력해주세요."; return; }
    if (button) { button.disabled = true; button.textContent = "기록 중…"; }
    try {
      const data = await markSubmitRejected(reqId, reason);
      closeSubmitRejectDialog();
      showToast(data?.postReopened
        ? "⛔ 반려로 기록했습니다. 글이 다시 목록에 노출됩니다."
        : "⛔ 반려로 기록했습니다.");
      fetchRequests();
      fetchPosts();
    } catch (err) {
      if (status) status.textContent = err?.message || "기록 실패 — 네트워크 오류";
    } finally {
      if (button) { button.disabled = false; button.textContent = "반려로 기록"; }
    }
  });

  document.getElementById("withdrawButton")?.addEventListener("click", () => {
    const password = document.getElementById("withdrawPassword");
    const status = document.getElementById("withdrawStatus");
    if (password) password.value = "";
    if (status) { status.textContent = ""; status.style.color = "var(--muted)"; }
    openGenericModal("withdrawDialog", "withdrawOverlay");
    setTimeout(() => password?.focus(), 50);
  });
  document.getElementById("withdrawCancelButton")?.addEventListener("click", () =>
    closeGenericModal("withdrawDialog", "withdrawOverlay"));
  document.getElementById("withdrawForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const password = document.getElementById("withdrawPassword")?.value || "";
    const status = document.getElementById("withdrawStatus");
    const button = document.getElementById("withdrawConfirmButton");
    const setStatus = (message, error = false) => {
      if (!status) return;
      status.textContent = message;
      status.style.color = error ? "var(--c-fail)" : "var(--muted)";
    };
    if (!state.user.email || !state.user.serverAuthed) { setStatus("로그인된 계정을 확인할 수 없습니다.", true); return; }
    if (!password) { setStatus("현재 비밀번호를 입력해주세요.", true); return; }
    if (!confirm("계정과 연결된 모든 정보를 삭제합니다. 이 작업은 되돌릴 수 없습니다.\n정말 탈퇴하시겠습니까?")) return;

    if (button) button.disabled = true;
    setStatus("서버와 기기에서 계정 정보를 삭제하고 있습니다…");
    try {
      const response = await apiFetch(`${API_BASE}/api/user-delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: state.user.email, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setStatus(data.error || "탈퇴 처리에 실패했습니다.", true); return; }

      const crewSwapKeys = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key === STORAGE_KEY || key === "jjswap_lang" || key?.startsWith("crewswap_")) crewSwapKeys.push(key);
      }
      crewSwapKeys.forEach(key => localStorage.removeItem(key));
      closeGenericModal("withdrawDialog", "withdrawOverlay");
      alert("회원 탈퇴가 완료되었습니다. 서버와 이 기기의 듀티스왑 정보가 삭제되었습니다.");
      location.reload();
    } catch (error) {
      setStatus("네트워크 오류로 탈퇴를 완료하지 못했습니다. 다시 시도해주세요.", true);
    } finally {
      if (button) button.disabled = false;
    }
  });

  $("#clearSelectionButton").addEventListener("click", () => {
    state.selectedDays.clear();
    renderCalendar(); renderSelection(); renderRuleCheck(); syncOfferedSlot();
  });
  $("#registerSelectionButton").addEventListener("click", () => {
    // 의향묻기/요청하기로 진입한 상태면 진행, 아니면 스왑 올리기 화면으로
    if (state.pendingRequestPostId) confirmPendingAction();
    else switchTab("post", { preserveSelection: true });
  });

  // 필터 접기/펼치기
  $("#filterToggle").addEventListener("click", () => {
    const body = $("#filterBody");
    const collapsed = body.classList.toggle("is-collapsed");
    $("#filterToggleLabel").textContent = collapsed ? "필터 펼치기" : "필터 접기";
    $("#filterToggleArrow").textContent = collapsed ? "▼" : "▲";
  });

  // 방향 변환 칩
  $$("#directionChips .filter-chip").forEach(c => c.onclick = () => {
    $$("#directionChips .filter-chip").forEach(x => x.classList.remove("is-active"));
    c.classList.add("is-active");
    state.filters.direction = c.dataset.dir;
    renderMatches();
  });
  // 유형 칩 (복수선택)
  $$("#typeFilters .filter-chip").forEach(c => c.onclick = () => {
    const val = c.dataset.filter;
    if (val === "all") {
      state.filters.types = [];
      $$("#typeFilters .filter-chip").forEach(x => x.classList.remove("is-active"));
      c.classList.add("is-active");
    } else {
      const idx = state.filters.types.indexOf(val);
      if (idx === -1) state.filters.types.push(val);
      else state.filters.types.splice(idx, 1);
      const allChip = document.querySelector("#typeFilters [data-filter='all']");
      if (state.filters.types.length === 0) {
        $$("#typeFilters .filter-chip").forEach(x => x.classList.remove("is-active"));
        if (allChip) allChip.classList.add("is-active");
      } else {
        if (allChip) allChip.classList.remove("is-active");
        $$("#typeFilters .filter-chip").forEach(x => {
          x.classList.toggle("is-active", state.filters.types.includes(x.dataset.filter));
        });
      }
    }
    renderMatches();
  });
  // select 필터
  ["dateFilter","timeFilter","arrTimeFilter","regionFilter","layoverFilter","sortSelect"].forEach(id => {
    const el = $("#"+id);
    if (!el) return;
    el.addEventListener("change", () => {
      const key = id === "sortSelect" ? "sortBy" : id.replace("Filter","");
      if (id === "sortSelect") state.sortBy = el.value;
      else state.filters[key] = el.value;
      renderMatches();
    });
  });

  // 공항 입력칸 — 스페이스 누르면 자동으로 ", " 변환 + 대문자
  function wireAirportInput(id, onChange) {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("keydown", e => {
      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        const v = el.value;
        const start = el.selectionStart ?? v.length;
        // 직전 문자가 비었거나 이미 쉼표/공백이면 중복 구분자 방지
        const prev = v.slice(0, start).trimEnd();
        if (!prev || prev.endsWith(",")) return;
        const before = v.slice(0, start).replace(/\s*$/, "");
        const after = v.slice(start);
        el.value = before + ", " + after.replace(/^\s*/, "");
        const pos = before.length + 2;
        el.setSelectionRange(pos, pos);
        el.dispatchEvent(new Event("input"));
      }
    });
    el.addEventListener("input", () => {
      const pos = el.selectionStart;
      const upper = el.value.toUpperCase();
      if (upper !== el.value) { el.value = upper; el.setSelectionRange(pos, pos); }
      if (onChange) onChange();
    });
  }
  wireAirportInput("includedAirports");
  wireAirportInput("excludedAirports");
  wireAirportInput("airportSearchFilter", () => {
    const el = document.getElementById("airportSearchFilter");
    state.filters.airports = parseAirportList(el.value);
    renderMatches();
  });

  // 실제 등록 실행 (WARN 확인 후 or 바로)
  async function doSubmitPost() {
    // 선택된 날짜를 독립 패턴으로 분리 (비연속이거나 패턴이 다르면 따로 = 각 1크레딧)
    if (state.selectedDays.size === 0) return;
    const tripBlock = partialTripCheck();
    if (tripBlock.blocking) { showToast(`레이오버 일부만 선택했습니다 — ${tripBlock.detail}`); return; }
    const groups = groupConsecutiveDayKeys([...state.selectedDays]);

    const needed = groups.length;
    const unlimitedCredits = isPremiumUser();
    if (!CREDIT_POLICY.canSpend(state, needed, unlimitedCredits)) {
      showToast(`크레딧 부족 (필요: ${needed}개, 보유: ${state.credits}개)`);
      return;
    }

    const wanted = { memo: ($("#postMemo").value || "").trim() };
    // 급구는 묶음(글) 하나당 쿠폰 1장이라, 비연속 선택으로 여러 글이 나뉘면 그만큼 든다.
    const urgent = !!$("#postUrgent")?.checked;
    if (urgent && (state.urgentCoupons || 0) < needed) {
      showToast(`급구 쿠폰 부족 (필요: ${needed}장, 보유: ${state.urgentCoupons || 0}장)`);
      return;
    }
    let createdCount = 0;

    for (const keyGroup of groups) {
      const ss = keyGroup.map(key => {
        const { day, month } = parseDayKey(key);
        return state.schedules.find(s => s.day === day && (s.month || state.currentMonth) === month);
      }).filter(Boolean);
      if (ss.length === 0) continue;
      const firstParsed = parseDayKey(keyGroup[0]);
      const mogijiProtectedDays = state.user.crewType === "PILOT"
        ? window.CrewSwapMogijiPolicy?.collectProtectedDays(state.schedules)
        : null;

      const firstFlight = ss.find(s => s.reportTime && /^\d/.test(s.reportTime));
      const lastFlight = [...ss].reverse().find(s => s.releaseTime && /^\d/.test(s.releaseTime));
      const firstCrew = ss.find(s => s.crewComposition && s.crewComposition !== "편조 없음");
      const region = (() => {
        for (const s of ss) {
          for (const ap of [s.arr, s.dep, s.layoverAirport].filter(Boolean)) {
            const r = AIRPORT_REGION[ap];
            if (r && r !== "DOMESTIC") return r;
          }
        }
        return ss.some(s => s.type === "국내선") ? "DOMESTIC" : null;
      })();

      const newPost = {
        id: "POST-" + Date.now() + "-" + firstParsed.day,
        deleteToken: crypto.randomUUID(),
        registeredAt: new Date().toISOString(),
        airline: state.user.airline,
        crewType: state.user.crewType,
        ownerRole: state.user.roleType,
        ownerNick: state.user.nickname,
        ownerEmail: state.user.email,
        ownerRating: state.user.rating || 4.5,
        ownerBase: state.user.base || "GMP",
        ownerValidationRoster: validationRosterSnapshot(),
        deadlineDay: ss[0].day,
        deadlineMonth: ss[0].month || state.currentMonth,
        watchers: 0,
        offered: {
          patternName: patternTitleFor(ss),
          dateKeys: keyGroup,
          startDate: keyGroup[0],
          endDate: keyGroup[keyGroup.length - 1],
          days: keyGroup.map(k => parseDayKey(k).day),
          daySchedules: ss.map(s => ({
            month: s.month || state.currentMonth,
            day: s.day,
            type: s.type,
            title: s.title,
            dep: s.dep || null,
            arr: s.arr || null,
            routeSummary: s.routeSummary || null,
            reportTime: s.reportTime || null,
            departureTime: s.departureTime || null,
            releaseTime: s.releaseTime || null,
            arrivalTime: s.arrivalTime || null,
            blockMinutes: Number.isFinite(s.blockMinutes) ? s.blockMinutes : null,
          })),
          summary: ss.map(s => s.routeSummary || (s.dep&&s.arr?`${s.dep}-${s.arr}`:s.type)).join(" · "),
          type: ss[0].type,
          aircraft: ss[0].aircraft || null,
          edto: ss.some(s=>s.requiresEdto),
          cat3: ss.some(s=>s.requiresCat3),
          flightMinutes: ss.reduce((sum,s)=>sum+flightMinutesOf(s),0),
          region,
          reportTime: firstFlight ? firstFlight.reportTime : null,
          firstDepartureTime: firstFlight?.departureTime || null,
          firstDepAirport: firstFlight?.dep || null,
          releaseTime: lastFlight ? lastFlight.releaseTime : null,
          lastReport: (ss[ss.length - 1] && /^\d/.test(ss[ss.length - 1].reportTime || "")) ? ss[ss.length - 1].reportTime : null,
    lastReportPrev: ss[ss.length - 1]?.reportPrevDay || null,
          lastArrival: (ss[ss.length - 1] && /^\d/.test(ss[ss.length - 1].arrivalTime || "")) ? ss[ss.length - 1].arrivalTime : null,
          lastArrAirport: (ss[ss.length - 1] && ss[ss.length - 1].arr) || null,
          hasLayover: ss.some(s => s.type === "LAYOV" || s.type === "ARRIVAL"),
          mogijiProtectedDays: state.user.crewType === "PILOT"
            ? [...(mogijiProtectedDays?.values() || [])]
              .filter(info => info.dayKey.startsWith(firstParsed.month))
            : [],
          crewPublic: firstCrew ? buildCrewPublic(firstCrew.crewComposition, state.user.roleType) : null,
        },
        wanted,
        creditSpent: unlimitedCredits ? 0 : 1,
        urgent,
        status: "active",
      };

      let created = false;
      try {
        const res = await apiFetch(`${API_BASE}/api/posts-create`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(newPost),
        });
        const data = await res.json().catch(() => ({}));
        if (data.wallet) applyCreditWallet(data.wallet);
        if (!res.ok) {
          showToast(data.error || "스왑 등록 실패 — 다시 시도해주세요.");
          break;
        }
        newPost.creditSpent = Number(data.creditSpent) || 0;
        created = true;
      } catch (e) {
        showToast("스왑 등록 실패 — 네트워크를 확인해주세요.");
        break;
      }

      if (created) {
        state.myPosts.unshift(newPost);
        createdCount++;
      }
      // 스왑 횟수(월/연)는 실제 매칭 성사(상호 수락) 시점에 카운팅 — 등록 시 증가 안 함
    }

    if (createdCount === 0) return;
    state.postDraft = null;
    resetScheduleSelection(false);
    saveState();
    renderAll();
    showToast(unlimitedCredits
      ? `스왑 글 ${createdCount}건 등록 완료 — PRO 크레딧 차감 없음`
      : createdCount > 1
        ? `스왑 글 ${createdCount}건 등록 완료 — ${createdCount}크레딧 차감됨`
        : "스왑 글 등록 완료 — 스왑 등록 탭에서 확인하고 취소할 수 있습니다.");
    if (state.guideFlow === "post") {
      state.guideFlow = null;
      switchTab("swapGuide");
    }
  }

  // 기존 글의 희망 조건만 수정 (오퍼/크레딧 변경 없음)
  async function doUpdatePost() {
    const post = state.myPosts.find(p => p.id === state.editingPostId);
    if (!post) { exitEditPostMode(); return; }
    const wanted = { memo: ($("#postMemo").value || "").trim() };
    const toUrgent = !post.urgent && !!$("#postUrgent")?.checked;
    let result = {};
    try {
      const res = await apiFetch(`${API_BASE}/api/posts-update`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: post.id, deleteToken: post.deleteToken, wanted, urgent: toUrgent }),
      });
      result = await res.json().catch(() => ({}));
      if (!res.ok) { showToast(result.error || "수정 실패 — 다시 시도해주세요."); return; }
    } catch (e) { showToast("수정 실패 — 네트워크 오류"); return; }
    post.wanted = wanted;
    if (toUrgent) post.urgent = true;
    if (result.wallet) applyCreditWallet(result.wallet, false);
    saveState();
    exitEditPostMode();
    renderAll();
    showToast(toUrgent ? "급구로 전환했습니다 — 등급이 맞는 승무원에게 알림이 갑니다" : "희망 조건 수정 완료");
  }

  // 등록 버튼 — WARN 항목 있으면 확인 팝업, 없으면 바로 등록
  $("#postUrgent")?.addEventListener("change", () => { if (state.editingPostId) renderPostFooter(); });
  $("#postMemo")?.addEventListener("input", e => {
    if (state.editingPostId) { state.editingMemo = e.target.value; saveState(); }
  });
  $("#submitPostButton").addEventListener("click", () => {
    if (state.editingPostId) { doUpdatePost(); return; }
    if (!CREDIT_POLICY.canSpend(state, 1, isPremiumUser())) { showToast("크레딧 부족"); return; }
    // 중복 등록 방지: 일(day) 숫자가 아닌 YYYY-MM-DD 전체 날짜로 활성 글만 비교한다.
    // 구버전 글은 patternName(예: 7/23~7/25)에서 날짜를 복원한다.
    const dupPost = window.CrewSwapPostDates.findDuplicatePost(state.myPosts.filter(p => !p.friendDirect), [...state.selectedDays]);
    if (dupPost) {
      showToast(`이미 같은 날짜로 등록된 글이 있습니다 (${dupPost.offered.patternName})`);
      return;
    }
    const checks = checkRulesForSelection();
    const warnItems = checks.filter(c => c.status === "WARN");
    if (warnItems.length > 0) {
      const list = $("#warnConfirmList");
      list.innerHTML = warnItems.map(c => `
        <li class="warn-confirm-item">
          <span class="warn-confirm-label">⚠ ${c.label}</span>
          <span class="warn-confirm-detail">${c.detail}</span>
        </li>
      `).join("");
      $("#warnConfirmDialog").showModal();
    } else {
      doSubmitPost();
    }
  });

  // WARN 확인 팝업 — 확인 후 등록
  $("#warnConfirmOk").addEventListener("click", () => {
    $("#warnConfirmDialog").close();
    doSubmitPost();
  });
  $("#warnConfirmCancel").addEventListener("click", () => {
    $("#warnConfirmDialog").close();
  });

  // 임시 저장
  $("#saveDraftButton").addEventListener("click", () => {
    const ss = selectedSchedules();
    if (ss.length === 0) { showToast("먼저 달력에서 패턴을 선택해주세요."); return; }
    state.postDraft = {
      selectedDays: [...state.selectedDays],
      wantedTypes: [...state.wantedTypes],
      wantedTimes: [...state.wantedTimes],
      dateFlex: $("#wantedDateFlex").value,
      includedAirports: $("#includedAirports").value || "",
      excludedAirports: $("#excludedAirports").value || "",
      memo: $("#postMemo").value || "",
      savedAt: new Date().toISOString(),
    };
    saveState();
    showToast("임시 저장 완료 — 나중에 이어서 등록할 수 있습니다.");
  });
  // 요청함 토글
  $$("[data-req-view]").forEach(b => b.onclick = () => {
    $$("[data-req-view]").forEach(x => x.classList.remove("is-active"));
    b.classList.add("is-active");
    state.reqViewMode = b.dataset.reqView;
    state.focusedRequestId = null;   // 받은/보낸 전환 시 알림 필터 해제
    renderRequests();
  });

  // 알림에서 한 건만 보고 있을 때 전체 목록으로 돌아가기
  $("#requestFocusClear")?.addEventListener("click", () => {
    state.focusedRequestId = null;
    renderRequests();
  });

  // 프로필 저장
  $("#profileForm").addEventListener("submit", e => {
    e.preventDefault();
    state.user.airline = $("#airlineInput").value;
    state.user.crewType = $("#crewTypeInput").value;
    state.user.nickname = $("#nicknameInput").value;
    state.user.roleType = $("#roleTypeInput").value;
    state.user.aircraft = $("#aircraftInput").value;
    state.user.base     = $("#baseInput").value;
    state.user.edto        = $("#edtoInput").checked;
    state.user.cat2        = $("#cat2Input").checked;
    state.user.cat3        = $("#cat3Input").checked;
    state.user.realName    = $("#realNameInput").value.trim();
    state.user.employeeId  = $("#employeeIdInput").value.trim();
    state.user.phone       = $("#phoneInput").value.trim();
    if (state.user.crewType === "CABIN") {
      state.user.gender = $("#genderInput").value;
      state.user.hasBroadcastRating = $("#broadcastInput")?.checked || false;
      state.user.languages = ["Japanese","Chinese","Ann_JA","Ann_CA"]
        .filter(k => document.getElementById(k === "Japanese" ? "langJPInput" : k === "Chinese" ? "langCNInput" : k === "Ann_JA" ? "annJAInput" : "annCAInput")?.checked);
    }
    saveState();
    renderAll();
    showToast("내 정보 저장 — 검색 결과가 새 조건으로 갱신됩니다.");
    // 서버 계정에도 반영 (다른 기기 로그인 시 동기화)
    syncProfileToServer();
  });

  // 알림
  // 양도 의향 묻기 dialog
  $("#askCancelButton").addEventListener("click", () => {
    closeGenericModal("askDialog", "askOverlay");
    resetScheduleSelection();
  });
  $("#askSendButton").addEventListener("click", () => sendAskInterest());
  // 스왑 요청 확인 모달
  $("#reqCancelButton")?.addEventListener("click", () => {
    const reqD = document.getElementById("reqDialog");
    if (!reqD._sending) cancelFriendPost(reqD._postId); // 전송 중이면 이미 보낸 요청이라 글을 남긴다
    closeGenericModal("reqDialog", "reqOverlay");
    resetScheduleSelection();
  });
  $("#reqConfirmButton")?.addEventListener("click", () => sendSwapRequest());
  // 줄 근무 선택 중 하단 진행 바
  $("#pendingActionCancel")?.addEventListener("click", () => cancelPendingAction());
  $("#pendingActionNext")?.addEventListener("click", () => confirmPendingAction());

  $("#bellButton").addEventListener("click", () => {
    setAlertPanel(true);
    renderAlerts();      // 현재 미읽음 표시(점)를 보여준 뒤
    markAllAlertsRead(); // 확인한 것으로 처리해 배지를 지운다
  });
  $("#releaseNoticeConfirm")?.addEventListener("click", () => acknowledgeReleaseNotice(false));
  $("#releaseNoticeHideAgain")?.addEventListener("click", () => acknowledgeReleaseNotice(true));
  $("#betaNoticeConfirm")?.addEventListener("click", acknowledgeBetaNotice);
  // 알림창 좌측 배경(backdrop) 클릭 시 닫힘 (우측 상단 X 대체)
  $("#alertBackdrop")?.addEventListener("click", () => setAlertPanel(false));
  document.getElementById("clearAllAlerts")?.addEventListener("click", () => {
    if (!state.alerts.length) return;
    // 공지(사용 안내)는 모두 삭제에서 제외 — 매칭/마감 알림만 비움
    state.alerts = state.alerts.filter(a => a.kind === "announce");
    saveState();
    renderAlerts();
  });
  $$(".alert-filters button").forEach(b => b.onclick = () => {
    $$(".alert-filters button").forEach(x => x.classList.remove("is-active"));
    b.classList.add("is-active");
    state.alertFilter = b.dataset.alert;
    renderAlerts();
  });

  // 뷰 토글 (월/주/리스트) — month/list 구현
  $$("[data-view]").forEach(b => b.onclick = () => {
    $$("[data-view]").forEach(x => x.classList.remove("is-active"));
    b.classList.add("is-active");
    const v = b.dataset.view;
    if (v === "list") renderListView();
    else { renderCalendar(); $("#calendarGrid").style.display = ""; $("#listView")?.remove(); }
  });
}

function renderListView() {
  $("#calendarGrid").style.display = "none";
  let list = document.getElementById("listView");
  if (!list) {
    list = document.createElement("div");
    list.id = "listView";
    list.style.padding = "12px";
    list.style.display = "grid";
    list.style.gap = "8px";
    $("#calendarGrid").after(list);
  }
  list.innerHTML = currentMonthSchedules().map(s => {
    const tod = parseTimeOfDay(s.reportTime);
    return `
      <div style="display:grid;grid-template-columns:60px 80px 1fr auto;gap:12px;padding:10px;border:1px solid var(--line);border-radius:8px;background:#fff;align-items:center;">
        <strong>${schedMonthNum(s)}/${s.day} ${isWeekend(s.day)?"(주말)":""}</strong>
        <span class="lg lg-${s.type==="OFF"?"off":s.type==="국내선"?"dom":s.type==="국제선"?"intl":s.type==="LAYOV"?"lay":s.type==="RSV"?"rsv":"stby"}">${s.type}</span>
        <div>
          <strong>${s.title}</strong>
          <span style="margin-left:8px;color:var(--muted);font-size:12px;">${s.dep?`${s.dep}-${s.arr}`:s.layoverAirport||""} ${s.reportTime?`· ${s.reportTime}`:""}</span>
          <div style="font-size:11px;color:var(--muted);">${s.crewComposition||""}</div>
        </div>
        ${tod?`<span class="pill-time-position" style="position:static;">${tod}</span>`:""}
      </div>
    `;
  }).join("") || `<div class="empty-state">스케줄 없음</div>`;
}

/* ====== 10. 초기화 ====== */
/* 근무표는 빈 상태로 시작한다.
 *
 * 예전에는 여기서 데모 근무표 26건을 조건 없이 넣었다. 그런데 그 데모는 로그인 전
 * 화면에 그대로 보인다 — 설치하고 로그인/회원가입 창을 닫으면 2026년 6월 가짜 비행이
 * 「내 근무」 달력에 떠 있다(2026-10-06, Play 출시 직후 Kay 가 발견).
 * 승무원 앱에서 가짜 스케줄이 본인 근무표처럼 보이는 건 단순 UI 문제가 아니다.
 *
 * 로그인하면 서버에서 진짜 근무표를 받고(applyLoggedInProfile → pullSchedulesFromServer),
 * 그 전에는 CrewConnex 로 불러오면 된다. 둘 다 아니면 비어 있는 게 맞다.
 *
 * createMockSchedules() 는 심사자 계정 근무표를 콘솔에서 심을 때 쓰므로 남겨 둔다. */
state.schedules = [];
state.posts = [];
state.requests = { sent: [], received: [] };
state.alerts = createMockAlerts();
state.savedSearches = createMockSavedSearches();

/* ====== localStorage 영속화 ====== */
const STORAGE_KEY = "jjswap_v1";

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      v: 4,
      savedAt: new Date().toISOString(),
      sessionToken: state.sessionToken,
      sessionExpiresAt: state.sessionExpiresAt,
      schedules: state.schedules,
      user: state.user,
      credits: state.credits,
      creditMonth: state.creditMonth,
      adCreditsThisMonth: state.adCreditsThisMonth,
      requests: state.requests,
      savedSearches: state.savedSearches,
      currentMonth: state.currentMonth,
      myPosts: state.myPosts,
      postDraft: state.postDraft,
      editingPostId: state.editingPostId,
      editingMemo: state.editingMemo,
      alerts: state.alerts,
    }));
  } catch (e) { console.warn("저장 실패:", e); }
}

function loadStateFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (d.v !== 4) return null;  // v3 이하는 서버 계정 도입 전 로컬-only 세션 — 무효화(재로그인 유도)
    const restoredDemo = isDemoRoster(d.schedules);
    if (Array.isArray(d.schedules) && d.schedules.length && !restoredDemo) state.schedules = d.schedules;
    state.sessionToken = typeof d.sessionToken === "string" ? d.sessionToken : null;
    state.sessionExpiresAt = Number.isFinite(d.sessionExpiresAt) ? d.sessionExpiresAt : null;
    if (!state.sessionToken || (state.sessionExpiresAt && state.sessionExpiresAt <= Date.now())) {
      state.sessionToken = null;
      state.sessionExpiresAt = null;
      if (d.user) d.user.serverAuthed = false;
    }
    state.schedules.forEach(relabelGroundDuty);
    const continuityFixes = window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(state.schedules) || 0;
    if (d.user) Object.assign(state.user, d.user);
    // 과거 전원 PRO 베타값은 신뢰하지 않고, 서버가 발급한 이용권 캐시만 임시 인정한다.
    const cachedTrialExpiry = Date.parse(state.user.proExpiresAt || state.user.proTrialExpiresAt || '');
    state.user.isPremium = state.user.proEntitlement === 'lifetime'
      || (['trial', 'legacy'].includes(state.user.proEntitlement) && Number.isFinite(cachedTrialExpiry) && cachedTrialExpiry > Date.now());
    state.user.proTrialAvailable = state.user.proTrialAvailable !== false;
    if (typeof d.credits === "number") state.credits = d.credits;
    if (typeof d.creditMonth === "string") state.creditMonth = d.creditMonth;
    if (typeof d.adCreditsThisMonth === "number") state.adCreditsThisMonth = d.adCreditsThisMonth;
    // 이전 일 단위 충전 데이터는 이번 월 단위 마이그레이션에서 폐기한다.
    if (typeof d.lastCreditAt === "number") state.lastCreditAt = d.lastCreditAt;
    if (d.requests) state.requests = d.requests;
    // 저장된 LAYOV 조건을 박수로 옮긴다. 서버도 읽을 때마다 같은 규칙으로 옮기므로
    // (sanitizeSavedSearches) 따로 올려보내지 않아도 양쪽이 같은 값으로 수렴한다.
    if (d.savedSearches) state.savedSearches = migrateSavedSearches(d.savedSearches).searches;
    // 데모를 버렸으면 데모가 보던 달(2026-06)도 따라오지 않게 한다 — 빈 6월 달력이 뜬다.
    if (d.currentMonth && !restoredDemo) state.currentMonth = d.currentMonth;
    if (Array.isArray(d.myPosts)) state.myPosts = d.myPosts;
    if (d.postDraft) state.postDraft = d.postDraft;
    if (d.editingPostId) { state.editingPostId = d.editingPostId; state.editingMemo = d.editingMemo ?? null; }
    if (Array.isArray(d.alerts)) {
      state.alerts = d.alerts;
      // 구버전 목업 알림이면 새 공지로 교체
      if (state.alerts.some(a => a.title === "🎯 매칭 후보 등장" || a.title === "⏰ 마감 임박")) {
        state.alerts = createMockAlerts();
      }
      // 공지 안내문 갱신 — 사용 안내·Q&A는 유지하고 업데이트 공지는 최신 1건만 남긴다.
      // 레거시 마이그레이션: id 없던 시절(공지 1개뿐)의 저장분은 "guide"로 간주
      const legacyAnnounces = state.alerts.filter(a => a.kind === "announce" && !a.id);
      if (legacyAnnounces.length === 1) legacyAnnounces[0].id = "guide";
      createMockAlerts().filter(latest => !window.CrewSwapReleaseNotice?.isReleaseAnnouncement(latest)).forEach(latest => {
        const idx = state.alerts.findIndex(a => a.kind === "announce" && a.id === latest.id);
        if (idx >= 0) state.alerts[idx] = { ...state.alerts[idx], ...latest };
        else if (latest.id === "whatsnew") state.alerts.unshift(latest);
        else state.alerts.push(latest);
      });
      state.alerts = window.CrewSwapReleaseNotice?.keepLatestAnnouncement(state.alerts) || state.alerts;
      // 이미 저장된 「모든 기능 무료」 공지도 지운다(2026-12-04 Kay).
      state.alerts = state.alerts.filter(a => !String(a.id || "").startsWith("launch-free"));
    }

    // 복원된 currentMonth에 데이터가 없으면, 데이터 있는 월 중
    // ① 오늘 날짜 월이 있으면 그쪽, ② 없으면 가장 가까운 미래 월, ③ 그것도 없으면 첫 월
    const monthsWithData = [...new Set(
      state.schedules.map(s => s.month).filter(Boolean)
    )].sort();
    const currentHasData = state.schedules.some(s =>
      (s.month || state.currentMonth) === state.currentMonth
    );
    if (!currentHasData && monthsWithData.length > 0) {
      const todayD = new Date();
      const todayYm = `${todayD.getFullYear()}-${String(todayD.getMonth() + 1).padStart(2, "0")}`;
      const pick = monthsWithData.includes(todayYm)
        ? todayYm
        : (monthsWithData.find(m => m >= todayYm) || monthsWithData[0]);
      console.log(`%c📅 ${state.currentMonth}에 데이터 없음 → ${pick}로 자동 전환 (사용 가능: ${monthsWithData.join(", ")})`,
        "background:#b96c00;color:#fff;padding:3px 8px;border-radius:4px;");
      state.currentMonth = pick;
    }
    if (continuityFixes > 0) saveState();
    return d.savedAt;
  } catch (e) { console.warn("복원 실패:", e); return null; }
}

function clearStorage() {
  localStorage.removeItem(STORAGE_KEY);
}

// 초기 복원 (renderAll 전에 실행)
const restoredAt = loadStateFromStorage();
if (restoredAt) {
  const ago = Math.round((Date.now() - new Date(restoredAt).getTime()) / 60000);
  console.log(`%c💾 이전 세션 복원 (${state.schedules.length}건, ${ago}분 전, 가입:${state.user.hasSignedUp?"O":"X"})`, "background:#157a4a;color:#fff;padding:3px 8px;border-radius:4px;");
  setTimeout(() => { syncFormsFromState(); }, 0);
}
// 가입 안 됐으면 모달 자동 표시
function openGenericModal(dialogId, overlayId) {
  const d = document.getElementById(dialogId);
  const ov = document.getElementById(overlayId);
  if (!d) return;
  d.hidden = false;
  if (ov) ov.hidden = false;
  document.body.classList.add("no-scroll");
}

function closeGenericModal(dialogId, overlayId) {
  const d = document.getElementById(dialogId);
  const ov = document.getElementById(overlayId);
  if (d) d.hidden = true;
  if (ov) ov.hidden = true;
  document.body.classList.remove("no-scroll");
}

/* 공지는 사용자가 '다시 보지 않기'를 고를 때까지 앱을 켤 때마다 띄운다.
   한 번 보고 넘기게 두면 놓친 사람은 영영 모른 채로 쓰게 된다. */
function showReleaseNoticeIfNeeded() {
  const api = window.CrewSwapReleaseNotice;
  // 서버 세션 여부는 보지 않는다. 공지는 알림·크레딧과 달리 권한이 필요 없고,
  // 세션이 만료된 사이에 새 안내가 묻히면 그 뒤로는 영영 못 본다.
  if (!state.user.hasSignedUp || !api?.whatsNew) return;
  if (!api.shouldShow(localStorage, api.whatsNew)) return;
  const list = document.getElementById("releaseNoticeChanges");
  if (list) {
    list.replaceChildren(...api.whatsNew.items.map(entry => {
      const item = document.createElement("li");
      const icon = document.createElement("span");
      icon.className = "whats-new-icon";
      icon.textContent = entry.icon;
      const text = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = `[${entry.version}] ${entry.title}`;
      const body = document.createElement("p");
      body.textContent = entry.body;
      text.append(title, body);
      item.append(icon, text);
      return item;
    }));
  }
  openGenericModal("releaseNoticeDialog", "releaseNoticeOverlay");
}

// 「닫기」는 이번만 닫는다 — 다음에 앱을 열면 또 뜬다. 「다시 보지 않기」를 눌러야
// 이 버전 안내가 접힌다. 다음 버전이 나오면(id 가 바뀌면) 다시 뜬다.
function acknowledgeReleaseNotice(hideAgain = false) {
  if (hideAgain) window.CrewSwapReleaseNotice?.markSeen(localStorage, window.CrewSwapReleaseNotice.whatsNew);
  closeGenericModal("releaseNoticeDialog", "releaseNoticeOverlay");
}

function queueReleaseNotice() {
  setTimeout(showReleaseNoticeIfNeeded, 450);
}

/* ── 베타 테스트 안내 ────────────────────────────────────────────
   앱에서 스왑이 성사돼도 실제 근무는 교환되지 않는다는 점을 로그인 후
   첫 화면에서 확실히 알린다. '다시 보지 않기'로 접어둘 수 있다.
   정식 출시 때 BETA_NOTICE_ACTIVE만 false로 두면 된다.

   키에 버전을 붙인다. 고정 키를 쓰면 한 번 접은 사람은 안내 내용이 바뀌어도
   새 내용을 영영 못 본다 — 실제로 '베타 안내'를 접어둔 기기에서 지금의
   '회사 승인' 안내가 뜨지 않았다. 문구를 고칠 때는 이 숫자도 함께 올린다. */
const BETA_NOTICE_ACTIVE = true;
const BETA_NOTICE_VERSION = 2;
const BETA_NOTICE_KEY = `crewswap_beta_notice_hidden_v${BETA_NOTICE_VERSION}`;

function showBetaNoticeIfNeeded() {
  if (!BETA_NOTICE_ACTIVE) return;
  // 공지는 권한이 필요 없는 안내다. 서버 세션까지 보면 세션이 끊긴 사이에
  // 경고가 통째로 사라진다 — 이건 놓치면 안 되는 안내다.
  if (!state.user.hasSignedUp) return;
  // 업데이트 공지가 떠 있으면 겹치지 않게 그 뒤로 미룬다.
  if (!document.getElementById("releaseNoticeDialog")?.hidden) { setTimeout(showBetaNoticeIfNeeded, 800); return; }
  let hidden = "";
  try { hidden = localStorage.getItem(BETA_NOTICE_KEY) || ""; } catch { /* 저장 불가 환경은 매번 표시 */ }
  if (hidden === "never") return;
  const check = document.getElementById("betaNoticeHideToday");
  if (check) check.checked = false;
  openGenericModal("betaNoticeDialog", "betaNoticeOverlay");
}

function todayKeyLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function acknowledgeBetaNotice() {
  const check = document.getElementById("betaNoticeHideToday");
  if (check?.checked) {
    try { localStorage.setItem(BETA_NOTICE_KEY, "never"); } catch { /* 무시 */ }
  }
  closeGenericModal("betaNoticeDialog", "betaNoticeOverlay");
}

function queueBetaNotice() {
  setTimeout(showBetaNoticeIfNeeded, 700);
}

// 가입 전 둘러보기 — 회사 게시판 수준(운항/객실·날짜·편명·체크인/아웃)만 보여주고
// 누가 올렸는지와 요청하기는 가입 후에 연다.
const publicBoard = { crewType: "PILOT", posts: [] };
async function openPublicBoard() {
  closeSignupModal();
  closeLoginModal();
  toggleModal("publicBoardPanel", "publicBoardOverlay", true);
  renderPublicBoard(true);
  try {
    const res = await apiFetch(`${API_BASE}/api/posts-public`);
    publicBoard.posts = res.ok ? (await res.json()).posts || [] : [];
  } catch { publicBoard.posts = []; }
  renderPublicBoard(false);
}
function closePublicBoard() { toggleModal("publicBoardPanel", "publicBoardOverlay", false); }
function renderPublicBoard(loading) {
  $$("#publicBoardPanel [data-board-crew]").forEach(b => b.classList.toggle("is-active", b.dataset.boardCrew === publicBoard.crewType));
  const list = document.getElementById("publicBoardList");
  if (!list) return;
  if (loading) { list.innerHTML = `<p class="hint">불러오는 중…</p>`; return; }
  const posts = publicBoard.posts.filter(p => p.crewType === publicBoard.crewType);
  const fmt = d => { const [, m, day] = String(d || "").split("-"); return m ? `${Number(m)}/${Number(day)}` : "-"; };
  list.innerHTML = posts.length ? posts.map(p => `
    <div class="public-board-card">
      ${p.days.map(d => `<div class="public-board-day"><strong>${escapeHtml(fmt(d.date))}</strong>
        <span>${escapeHtml(d.flight || "")}</span>
        ${d.checkIn || d.checkOut ? `<span>체크인 ${escapeHtml(d.checkIn || "-")} → 체크아웃 ${escapeHtml(d.checkOut || "-")}</span>` : ""}</div>`).join("")}
      <div class="public-board-lock">🔒 노선·올린 사람·희망 조건은 가입 후 볼 수 있어요</div>
    </div>`).join("") : `<p class="hint">지금 올라온 ${publicBoard.crewType === "CABIN" ? "객실" : "운항"} 글이 없습니다.</p>`;
}

function openSignupModal() {
  const sp = document.getElementById("signupPanel");
  const ov = document.getElementById("signupOverlay");
  if (!sp || state.user.serverAuthed) return; // 이미 서버 로그인된 사용자만 차단 (마이그레이션 중엔 허용)
  closeLoginModal();
  closeResetModal();
  sp.hidden = false;
  if (ov) ov.hidden = false;
  document.body.classList.add("no-scroll");
}

function closeSignupModal() {
  const sp = document.getElementById("signupPanel");
  const ov = document.getElementById("signupOverlay");
  if (sp) sp.hidden = true;
  if (ov) ov.hidden = true;
  document.body.classList.remove("no-scroll");
}

// 로그인/재설정 모달 표시 헬퍼
function toggleModal(panelId, overlayId, show) {
  const p = document.getElementById(panelId), o = document.getElementById(overlayId);
  if (p) p.hidden = !show;
  if (o) o.hidden = !show;
  document.body.classList.toggle("no-scroll", show);
}
function openLoginModal(prefillEmail) {
  closeSignupModal();
  toggleModal("resetPanel", "resetOverlay", false);
  // 이미 열려 있는 로그인 창은 건드리지 않는다. 로그인 전 백그라운드 API 가 401 을 받을 때마다 이 함수가
  // 다시 불려, 사용자가 입력 중인 이메일을 예전 계정 주소로 덮어쓰고 있었다(2026-11-22 Kay, 안드로이드).
  const alreadyOpen = document.getElementById("loginPanel")?.hidden === false;
  if (prefillEmail && !alreadyOpen) { const el = document.getElementById("loginEmail"); if (el) el.value = prefillEmail; }
  // 이전에 실패했던 로그인 시도의 빨간 오류 메시지가 남아있다가, 비밀번호
  // 재설정 완료 후 이 창이 다시 열릴 때 "서버 오류"처럼 보이는 문제 방지.
  const st = document.getElementById("loginStatus");
  if (st) { st.textContent = ""; st.style.color = ""; }
  toggleModal("loginPanel", "loginOverlay", true);
}
function closeLoginModal() { toggleModal("loginPanel", "loginOverlay", false); }
function openResetModal() {
  closeLoginModal();
  const st = document.getElementById("resetStatus");
  if (st) { st.textContent = ""; st.style.color = ""; }
  toggleModal("resetPanel", "resetOverlay", true);
}
function closeResetModal() { toggleModal("resetPanel", "resetOverlay", false); }

// 서버 프로필을 state.user에 반영하고 로그인 상태로 전환 (가입/로그인 공통)
function applyLoggedInProfile(email, profile, premiumStatus = null, wallet = null) {
  const p = profile || {};
  const previousEmail = state.user.email || null;
  Object.assign(state.user, {
    email,
    hasSignedUp: true,
    serverAuthed: true,   // 서버 계정으로 인증됨 (구버전 로컬-only 세션과 구분)
    nickname: p.nickname || p.username || state.user.nickname,
    airline: p.airline || state.user.airline,
    crewType: p.crewType || state.user.crewType,
    roleType: p.roleType || state.user.roleType,
    aircraft: p.aircraft || state.user.aircraft,
    base: p.base || state.user.base,
    edto: p.edto ?? state.user.edto,
    cat2: p.cat2 ?? state.user.cat2,
    cat3: p.cat3 ?? state.user.cat3,
    gender: p.gender ?? state.user.gender,
    languages: p.languages ?? state.user.languages,
    hasBroadcastRating: p.hasBroadcastRating ?? state.user.hasBroadcastRating,
    realName: p.realName ?? state.user.realName,
    employeeId: p.employeeId ?? state.user.employeeId,
    phone: p.phone ?? state.user.phone,
  });
  if (premiumStatus) applyPremiumStatus(premiumStatus, false);
  if (wallet) applyCreditWallet(wallet, false);
  // 이 계정으로 이 기기에서 이미 CrewConnex를 불러온 적이 있으면(=같은 이메일로
  // 계속 로그인 상태) 그 스케줄을 유지한다. 그 외(새 기기 첫 로그인, 다른 계정으로
  // 전환)에는 초기 로딩용 데모 스케줄이나 이전 계정 데이터가 남아있지 않도록 비운다.
  if (previousEmail !== email) state.schedules = [];
  resetScheduleSelection(false);
  syncFormsFromState();
  saveState();
  renderAll();
  fetchRequests();
  syncPremiumAlertSettings();
  refreshNativeStoreEntitlement();
  queueReleaseNotice();
  queueBetaNotice();
  pullSchedulesFromServer();
}

// 내 정보 변경을 서버 계정에 반영 (실패해도 로컬은 이미 저장됨)
function syncProfileToServer() {
  if (!state.user.email || !state.user.serverAuthed) return;
  const u = state.user;
  const profile = {
    nickname: u.nickname, airline: u.airline, crewType: u.crewType, roleType: u.roleType,
    aircraft: u.aircraft, base: u.base, edto: u.edto, cat2: u.cat2, cat3: u.cat3,
    gender: u.gender, languages: u.languages, hasBroadcastRating: u.hasBroadcastRating,
    realName: u.realName, employeeId: u.employeeId, phone: u.phone,
  };
  apiFetch(`${API_BASE}/api/user-update`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: u.email, profile }),
  }).catch(e => console.warn("프로필 서버 동기화 실패:", e));
}

// ── 내 근무 스케줄 서버 동기화 ────────────────────────────────────
// CrewConnex 불러오기 결과는 기기 로컬에도 저장하지만, 서버(D1)에도 올려서
// 다른 기기·브라우저에서 같은 계정으로 로그인해도 동일하게 보이게 한다.
function syncSchedulesToServer() {
  if (!state.user.email || !state.user.serverAuthed) return;
  if (isDemoRoster(state.schedules)) return;   // 데모가 그 사람 근무표로 서버에 남으면 안 된다
  apiFetch(`${API_BASE}/api/schedules-sync`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ schedules: state.schedules }),
  }).catch(e => console.warn("스케줄 서버 동기화 실패:", e));
}

// 로그인 직후 서버 스케줄을 가져온다. 이 기기에 이미 스케줄이 있으면(같은 계정으로
// 계속 쓰던 기기) 그대로 두고, 없으면(새 기기 첫 로그인) 서버 것으로 채운다.
// 반대로 이 기기에만 있고 서버엔 없으면(이 기능 이전부터 쓰던 기기) 서버로 올려둔다.
async function pullSchedulesFromServer() {
  if (!state.user.email || !state.user.serverAuthed) return;
  try {
    const res = await apiFetch(`${API_BASE}/api/schedules-get`);
    if (!res.ok) return;
    const data = await res.json();
    const received = Array.isArray(data.schedules) ? data.schedules : [];
    const serverSchedules = isDemoRoster(received) ? [] : received;
    if (serverSchedules.length > 0 && state.schedules.length === 0) {
      state.schedules = serverSchedules;
      state.schedules.forEach(relabelGroundDuty);
      saveState();
      renderAll();
    } else if (serverSchedules.length === 0 && state.schedules.length > 0) {
      syncSchedulesToServer();
    }
  } catch (e) { console.warn("스케줄 서버 조회 실패:", e); }
}

// 로그아웃 — 이 기기 로컬 세션만 종료 (서버 계정·정보는 유지)
function logout() {
  if (!confirm("로그아웃할까요? 이 기기에서만 로그아웃되며 계정 정보는 유지됩니다.")) return;
  try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(HOTEL_CACHE_KEY); } catch (e) {}
  location.reload();
}

function maybeAutoShowSignup() {
  // 서버 계정 인증 안 된 상태면 로그인 화면부터 (구버전 로컬-only 세션은 재로그인 유도)
  if (!state.user.hasSignedUp || !state.user.serverAuthed) openLoginModal(state.user.email || "");
}

// 모든 dialog 닫힐 때 스크롤 잠금 해제

// 스플래시 화면이 있으면 스플래시 종료 후 표시, 없으면 바로 표시
if (!document.getElementById("splashScreen")) {
  setTimeout(maybeAutoShowSignup, 150);
  if (state.user.hasSignedUp) { queueReleaseNotice(); queueBetaNotice(); }
}

/* ====== 스플래시 화면 (영상 + 로그인/회원가입) ====== */
(function initSplash() {
  const splash = document.getElementById("splashScreen");
  if (!splash) return;
  const video = splash.querySelector(".splash-video");

  function hideSplash(afterAction) {
    if (splash.dataset.dismissed === "1") { if (afterAction) afterAction(); return; }
    splash.dataset.dismissed = "1";
    splash.classList.add("is-hiding");
    setTimeout(() => {
      splash.remove();
      if (afterAction) afterAction();
    }, 400);
  }

  // 이미 로그인된 사용자에게는 로그인·회원가입 버튼이 필요 없으므로 숨긴다.
  // 다만 앱을 새로 켰을 때는 인트로 영상을 잠깐 보여주고 자동으로 넘어간다.
  // (백그라운드에서 돌아온 경우는 이 스크립트가 다시 실행되지 않으므로 자연히 생략된다.)
  if (state.user.hasSignedUp && state.user.serverAuthed) {
    const buttons = splash.querySelector(".splash-buttons");
    if (buttons) buttons.hidden = true;
    splash.classList.add("is-intro");
    const done = () => hideSplash(() => { queueReleaseNotice(); queueBetaNotice(); });
    // 영상이 끝나면 넘어간다(3초, 2026-10-27 Kay). 누르면 언제든 건너뛴다.
    // 'ended' 가 안 오는 기기를 위해 영상 길이보다 조금 긴 안전 타이머를 둔다.
    const INTRO_MS = 4000;
    const timer = setTimeout(done, INTRO_MS);
    // 기다리기 싫으면 아무 데나 눌러 바로 넘어갈 수 있게 한다.
    splash.addEventListener("click", () => { clearTimeout(timer); done(); }, { once: true });
    if (video) {
      video.loop = false;
      video.addEventListener("ended", () => { clearTimeout(timer); done(); }, { once: true });
      video.play?.().catch(() => { clearTimeout(timer); done(); });
    }
    return;
  }

  const loginBtn = document.getElementById("splashLoginBtn");
  if (loginBtn) loginBtn.addEventListener("click", () => {
    hideSplash(() => openLoginModal(state.user.email || ""));
  });

  document.getElementById("splashBrowseBtn")?.addEventListener("click", () => {
    hideSplash(() => openPublicBoard());
  });

  const signupBtn = document.getElementById("splashSignupBtn");
  if (signupBtn) signupBtn.addEventListener("click", () => {
    hideSplash(() => openSignupModal());
  });
})();

// state.user → DOM 폼 동기화 (새로고침 후에도 본인 정보가 폼에 표시되도록)
function syncFormsFromState() {
  const u = state.user;
  const set = (id, val) => { const el = document.getElementById(id); if (el && val != null) el.value = val; };
  const check = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  // 회원가입 폼
  set("signupNickname", u.nickname);
  set("signupAirline", u.airline);
  set("signupCrewType", u.crewType);
  updateRoleSelectForCrewType("signupCrewType", "signupRole", "signupAircraftLabel", u.roleType);
  set("signupRole", u.roleType);
  set("signupAircraft", u.aircraft);
  set("signupBase", u.base);
  check("signupEdto", u.edto);
  check("signupCat2", u.cat2);
  check("signupCat3", u.cat3);
  // 내 정보 폼
  set("nicknameInput", u.nickname);
  set("airlineInput", u.airline);
  set("crewTypeInput", u.crewType);
  updateRoleSelectForCrewType("crewTypeInput", "roleTypeInput", "aircraftInputLabel", u.roleType);
  set("roleTypeInput", u.roleType);
  set("aircraftInput", u.aircraft);
  set("baseInput", u.base);
  check("edtoInput", u.edto);
  check("cat2Input", u.cat2);
  check("cat3Input", u.cat3);
  // 객실 전용 자격 복원
  if (u.crewType === "CABIN") {
    set("signupGender", u.gender || "F");
    set("genderInput",  u.gender || "F");
    check("signupBroadcast", !!u.hasBroadcastRating);
    check("broadcastInput",  !!u.hasBroadcastRating);
    const langMap = { Japanese:"signupLangJP", Chinese:"signupLangCN", Ann_JA:"signupAnnJA", Ann_CA:"signupAnnCA" };
    const langMapP = { Japanese:"langJPInput", Chinese:"langCNInput", Ann_JA:"annJAInput", Ann_CA:"annCAInput" };
    const langs = u.languages || [];
    Object.entries(langMap).forEach(([k, id]) => check(id, langs.includes(k)));
    Object.entries(langMapP).forEach(([k, id]) => check(id, langs.includes(k)));
  }
  // 개인 연락처 복원
  set("signupRealName",  u.realName   || "");
  set("signupEmployeeId",u.employeeId || "");
  set("signupPhone",     u.phone      || "");
  set("realNameInput",   u.realName   || "");
  set("employeeIdInput", u.employeeId || "");
  set("phoneInput",      u.phone      || "");
}

/* ====== 언어 토글 (KO ↔ EN) — 핵심 라벨만 ====== */
const I18N = {
  KO: {
    "탭.스케줄":"📅 내 근무","탭.찾기":"🔄 스왑하기","탭.등록":"➕ 스왑하기","탭.요청함":"📨 요청","탭.친구":"👥 친구","탭.정보":"👤 내 정보",
    "버튼.불러오기":"📥 CrewConnex 불러오기","버튼.삭제":"데이터 삭제",
    "월":"월","주":"주","리스트":"리스트","제목.내스케줄":"내 근무","제목.스왑찾기":"가능한 스왑 보기","제목.스왑등록":"내 스왑 올리기","제목.요청함":"받은/보낸 요청","제목.내정보":"내 정보",
  },
  EN: {
    "탭.스케줄":"📅 My Roster","탭.찾기":"🔄 Swap","탭.등록":"➕ Swap","탭.요청함":"📨 Requests","탭.친구":"👥 Friends","탭.정보":"👤 Profile",
    "버튼.불러오기":"📥 Import from CrewConnex","버튼.삭제":"Clear data",
    "월":"Month","주":"Week","리스트":"List","제목.내스케줄":"My Roster","제목.스왑찾기":"Available swaps","제목.스왑등록":"Post my swap","제목.요청함":"Requests","제목.내정보":"Profile",
  }
};
state.lang = localStorage.getItem("jjswap_lang") || "KO";

function applyLang() {
  const t = I18N[state.lang] || I18N.KO;
  // 하단 탭 라벨
  const tabMap = { schedule:"탭.스케줄", swapGuide:"탭.찾기", find:"탭.찾기", myPostsManager:"탭.찾기", premiumAlerts:"탭.찾기", post:"탭.등록", requests:"탭.요청함", friends:"탭.친구", profile:"탭.정보" };
  document.querySelectorAll(".tab[data-tab]").forEach(b => {
    const k = tabMap[b.dataset.tab];
    if (k && t[k]) b.textContent = t[k];
  });
  // h2 제목들
  const h2Map = { schedule:"제목.내스케줄", find:"제목.스왑찾기", post:"제목.스왑등록", requests:"제목.요청함", profile:"제목.내정보" };
  Object.entries(h2Map).forEach(([id, k]) => {
    const sec = document.getElementById(id);
    const h2 = sec?.querySelector("h2");
    if (h2 && t[k]) h2.textContent = t[k];
  });
  // 헤더 import/삭제 버튼
  const btnImport = document.getElementById("importScheduleButton");
  if (btnImport) btnImport.textContent = t["버튼.불러오기"];
  // view-toggle 월/주/리스트
  document.querySelectorAll("[data-view]").forEach(b => {
    if (b.dataset.view === "month") b.textContent = t["월"];
    if (b.dataset.view === "week") b.textContent = t["주"];
    if (b.dataset.view === "list") b.textContent = t["리스트"];
  });
  // 토글 라벨
  const lbl = document.getElementById("langLabel");
  if (lbl) lbl.textContent = state.lang === "KO" ? "한 / EN" : "EN / 한";
}

renderAll();
bindEvents();
initPullToRefresh();
applyLang();
// '내 정보' 맨 아래 버전 표기 (문의 대응 + 새 빌드 반영 확인용)
(() => {
  const el = document.getElementById("buildStamp");
  if (el) el.textContent = `듀티스왑 ${APP_VERSION} · ${APP_RELEASE_DATE}`;
})();
fetchPosts(); // 스왑 찾기 탭 진입 전 포스트 미리 로드
fetchRequests(); // 받은 요청 배지 표시용 미리 로드
loadServiceConfig().then(() => renderCredits()); // 무료 기간 여부를 먼저 확인해 구매 진입점을 정한다
refreshPremiumStatus().then(async () => {
  await refreshNativeStoreEntitlement();
  await syncPremiumAlertSettings();
}); // 서버 권한·App Store 구매 확인 후 저장조건 동기화
// 공지는 스플래시가 끝나는 시점에 뜬다. 그런데 그 경로는 인트로 영상·타이머·클릭에
// 얽혀 있어 하나라도 어긋나면 안내가 통째로 사라진다. 스플래시가 이미 걷힌 뒤라면
// 여기서 한 번 더 확인한다. openGenericModal은 멱등이라 이미 떠 있으면 무해하다.
setTimeout(() => {
  if (document.getElementById("splashScreen")) return;   // 아직 스플래시면 그쪽에 맡긴다
  showReleaseNoticeIfNeeded();
  queueBetaNotice();
}, 3500);

initNativePushNotifications().catch(error => console.warn('native push init failed:', error));
if (state.user.serverAuthed) pullSchedulesFromServer(); // 이 기기에 스케줄이 없으면 서버(다른 기기에서 불러온 것)에서 채움
startRequestPolling(); // 앱 켜진 동안 새 요청 자동 감지
regenCredits();          // 월 변경·구버전 크레딧 정책 마이그레이션
syncSwapCounters();      // 스왑·동의 횟수도 달이 바뀌면 0부터 다시 센다
processExpiredRefunds(); // 마감된 미매칭 글 크레딧 50% 환급 체크
initAppBadge();          // 앱 아이콘 배지 권한 요청 + 초기 표시

// URL 해시 기반 탭 복원 (F5 새로고침 시 현재 탭 유지)
const _hashTab = location.hash.replace("#", "");
const _validTabs = ["schedule", "crewAlert", "swapGuide", "find", "myPostsManager", "premiumAlerts", "post", "requests", "profile"];
if (_validTabs.includes(_hashTab)) switchTab(_hashTab);
// 앱이 다시 로드돼도 하던 글 수정을 이어간다. 다른 화면에서 다시 켰으면 끝난 것으로 본다.
if (state.editingPostId) {
  const _memo = state.editingMemo;
  if (_hashTab === "post" && state.myPosts.some(p => p.id === state.editingPostId)) {
    enterEditPostMode(state.editingPostId);
    if (_memo != null) { $("#postMemo").value = _memo; state.editingMemo = _memo; saveState(); }
  } else {
    exitEditPostMode();
  }
}

document.getElementById("langToggle")?.addEventListener("click", () => {
  state.lang = state.lang === "KO" ? "EN" : "KO";
  localStorage.setItem("jjswap_lang", state.lang);
  applyLang();
  renderAll();
});

// 클립보드 즉시 로드 버튼 동작
const quickBtn = document.getElementById("quickClipboardImport");
if (quickBtn) {
  quickBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) { showToast("클립보드가 비어있습니다. CrewConnex에서 v7 먼저 실행하세요."); return; }
      let arr;
      try { arr = JSON.parse(text); }
      catch { showToast("클립보드 내용이 JSON이 아닙니다."); return; }
      if (!Array.isArray(arr) || arr.length === 0) { showToast("스케줄 배열이 아닙니다."); return; }
      if (!arr[0].day || !arr[0].type) { showToast("스케줄 형식이 아닙니다 (day/type 필수)."); return; }
      window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(arr);
      state.schedules = arr;
      resetScheduleSelection(false);
      const monthsAvail = [...new Set(arr.map(s => s.month).filter(Boolean))].sort();
      if (monthsAvail.length > 0 && !monthsAvail.includes(state.currentMonth)) {
        state.currentMonth = monthsAvail[0];
      }
      saveState();
      renderAll();
      const minfo = monthsAvail.length > 1 ? ` (${monthsAvail.length}개월)` : "";
      showToast(`✅ 클립보드에서 ${arr.length}건${minfo} 로드 + 저장. 새로고침해도 유지.`);
      reconcileMyPostsWithRoster();
    } catch (e) {
      showToast("클립보드 읽기 실패: 브라우저 권한 필요 — F12 콘솔에서 loadRoster() 사용");
      console.error(e);
    }
  });
}

/* ====== 콘솔 헬퍼 (F12 디버그/빠른 로드) ====== */
window.loadRoster = function(json) {
  try {
    const arr = typeof json === 'string' ? JSON.parse(json) : json;
    if (!Array.isArray(arr)) throw new Error("최상위는 배열이어야 함");
    window.CrewSwapScheduleContinuity?.normalizeScheduleContinuity(arr);
    state.schedules = arr;
    resetScheduleSelection(false);
    const monthsAvail = [...new Set(arr.map(s => s.month).filter(Boolean))].sort();
    if (monthsAvail.length > 0 && !monthsAvail.includes(state.currentMonth)) {
      state.currentMonth = monthsAvail[0];
    }
    saveState();
    renderAll();
    console.log(`✅ ${arr.length}건 로드 (월: ${monthsAvail.join(", ") || "단일/미지정"}) + localStorage 저장.`);
    reconcileMyPostsWithRoster();
    return arr.length;
  } catch (e) {
    console.error('❌ 로드 실패:', e.message);
    console.log('사용법: loadRoster(`[{"day":1,"type":"국내선",...},...]`)');
  }
};

window.dumpRoster = function() {
  const json = JSON.stringify(state.schedules, null, 2);
  console.log(json);
  if (navigator.clipboard) navigator.clipboard.writeText(json).then(() => console.log('📋 클립보드 복사됨'));
  return state.schedules;
};

window.JJ = {
  state, renderAll,
  load: window.loadRoster,
  dump: window.dumpRoster,
  clear: () => { state.schedules = []; resetScheduleSelection(false); renderAll(); console.log('🗑️ 스케줄 삭제됨'); },
  showProfile: () => console.log(state.user),
};

console.log('%c🛠️ 듀티스왑 콘솔 헬퍼 활성화', 'background:#F07820;color:#fff;padding:4px 8px;border-radius:4px;font-weight:700;');
console.log('• loadRoster(json)  — JSON 문자열/배열로 스케줄 즉시 로드');
console.log('• dumpRoster()      — 현재 스케줄 JSON 출력 + 클립보드 복사');
console.log('• JJ.clear()        — 스케줄 전체 삭제');
console.log('• JJ.showProfile()  — 내 정보 출력');
console.log('• JJ.state          — 전체 상태 (state.schedules, state.posts, state.user 등)');
