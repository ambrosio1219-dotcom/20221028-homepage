// =====================================================================
// api.js — 공공데이터포털 경기도 버스 API를 부르고, 받은 자료를 쓰기 좋게 정리합니다.
// =====================================================================

// ===== 1. API 주소 =====
const API_BASE = 'https://apis.data.go.kr/6410000';
const ARRIVAL_PATH = 'busarrivalservice/v2/getBusArrivalListv2';        // 정류소에 오는 버스 도착정보
const STATION_SEARCH_PATH = 'busstationservice/v2/getBusStationListv2'; // 정류소 이름 검색
const TIMEOUT_MS = 10 * 1000;                                           // 응답을 기다리는 최대 시간 (10초)

// ===== 2. 인증키 =====
// js/config.js 에서 window.BUS_API_KEY 로 넣어 둔 값을 읽습니다.
const API_KEY = readApiKey();

function readApiKey() {
  const raw = typeof window.BUS_API_KEY === 'string' ? window.BUS_API_KEY.trim() : '';
  // 영문·숫자·(+/=%) 말고 다른 글자가 있으면 (예: '여기에_인증키를_넣으세요') 키가 없는 것으로 봅니다
  if (!/^[A-Za-z0-9+/=%]+$/.test(raw)) return '';
  // '%'가 들어 있는 "인코딩된 키"를 넣었어도 동작하도록 한 번 풀어서 씁니다
  if (raw.includes('%')) {
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
  return raw;
}

// ===== 3. 오류 =====
// code: 어떤 오류인지 (화면에서 경우를 나눌 때 씀), message: 사용자에게 보여 줄 문장
class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// 공공데이터포털 관문에서 막혔을 때 오는 오류 이름과 안내 문장
const GATEWAY_ERRORS = {
  SERVICE_KEY_IS_NOT_REGISTERED_ERROR: '등록되지 않은 인증키예요. js/config.js의 키와 활용신청 상태를 확인해 주세요.',
  SERVICE_ACCESS_DENIED_ERROR: '이 API를 쓸 권한이 없어요. 활용신청 상태를 확인해 주세요.',
  LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR: '오늘 조회할 수 있는 횟수를 모두 썼어요. 내일 다시 시도해 주세요.',
  DEADLINE_HAS_EXPIRED_ERROR: '인증키 사용 기간이 끝났어요. 공공데이터포털에서 연장해 주세요.',
  NO_OPENAPI_SERVICE_ERROR: '없거나 폐기된 API예요.',
};

// ===== 4. API 부르기 =====
// 성공하면 msgBody를, 결과가 없으면 null을 돌려주고, 문제가 있으면 ApiError를 던집니다.
async function callApi(path, params) {
  const url = new URL(`${API_BASE}/${path}`);
  url.searchParams.set('serviceKey', API_KEY);
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  url.searchParams.set('format', 'json');   // XML 대신 JSON으로 받습니다

  // 10초가 지나도 응답이 없으면 요청을 끊습니다
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let text;
  try {
    const res = await fetch(url, { signal: controller.signal });
    text = await res.text();
  } catch (err) {
    const message = err.name === 'AbortError'
      ? '응답이 너무 늦어요. 잠시 뒤 다시 시도해 주세요.'
      : '인터넷 연결을 확인해 주세요.';
    throw new ApiError('NETWORK', message);
  } finally {
    clearTimeout(timer);
  }

  // ① 관문에서 막힌 경우 (키 문제, 횟수 초과 등): JSON이나 XML로 오므로 글자 안에서 오류 이름을 찾습니다
  const gatewayCode = Object.keys(GATEWAY_ERRORS).find((code) => text.includes(code));
  if (gatewayCode) throw new ApiError(gatewayCode, GATEWAY_ERRORS[gatewayCode]);

  // ② 정상적인 JSON 응답인지 확인합니다
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError('FORMAT', '응답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  }

  const header = data && data.response && data.response.msgHeader;
  if (!header) throw new ApiError('FORMAT', '응답을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.');

  // ③ resultCode: 0 = 정상, 4 = 결과 없음, 그 밖 = 오류
  const resultCode = Number(header.resultCode);
  if (resultCode === 4) return null;
  if (resultCode !== 0) {
    throw new ApiError(`RESULT_${resultCode}`, header.resultMessage || '버스 정보를 가져오지 못했어요.');
  }
  return data.response.msgBody || null;
}

// ===== 5. 받은 자료 정리 도우미 =====
// 항목이 하나뿐이면 배열이 아니라 객체 하나로 올 때가 있어서 항상 배열로 바꿉니다
function toArray(value) {
  if (value == null || value === '') return [];
  return Array.isArray(value) ? value : [value];
}

// 빈 문자열('')은 "정보 없음"이라는 뜻이라 null로 바꿉니다
function toNumber(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// 버스 종류(routeTypeCd) → 이름, 색, 좌석버스인지
const ROUTE_TYPES = {
  11: { name: '직행좌석', color: 'red', seat: true },
  12: { name: '좌석', color: 'blue', seat: true },
  13: { name: '일반', color: 'green', seat: false },
  14: { name: '광역급행', color: 'red', seat: true },
  15: { name: '따복', color: 'teal', seat: false },
  16: { name: '경기순환', color: 'orange', seat: false },
  21: { name: '농어촌 직행좌석', color: 'red', seat: true },
  22: { name: '농어촌 좌석', color: 'blue', seat: true },
  23: { name: '농어촌', color: 'green', seat: false },
  30: { name: '마을', color: 'yellow', seat: false },
  41: { name: '시외 고속', color: 'purple', seat: true },
  42: { name: '시외 좌석', color: 'purple', seat: true },
  43: { name: '시외 일반', color: 'purple', seat: false },
  51: { name: '공항 리무진', color: 'navy', seat: true },
  52: { name: '공항 좌석', color: 'navy', seat: true },
  53: { name: '공항 일반', color: 'navy', seat: false },
};
const UNKNOWN_TYPE = { name: '버스', color: 'gray', seat: false };

// 차 안 혼잡도 (일반 버스만 제공)
const CROWDED = { 1: '여유', 2: '보통', 3: '혼잡', 4: '매우 혼잡' };

// 차량 종류
const LOW_PLATE = { 1: '저상', 2: '2층' };

// API의 버스 한 줄 → 화면에서 쓰기 좋은 모양
function toBus(raw) {
  // 이번 버스(1)와 다음 버스(2)를 같은 모양으로 만들고, 도착 정보가 없는 쪽은 뺍니다
  const arrivals = [1, 2].map((n) => {
    const min = toNumber(raw[`predictTime${n}`]);
    let sec = toNumber(raw[`predictTimeSec${n}`]);
    if (sec == null && min != null) sec = min * 60;
    return {
      sec,                                                   // 도착까지 남은 시간(초)
      stops: toNumber(raw[`locationNo${n}`]),                // 몇 정거장 전인지
      at: String(raw[`stationNm${n}`] ?? '').trim(),         // 지금 버스가 있는 정류소
      seats: toNumber(raw[`remainSeatCnt${n}`]),             // 빈자리 (-1이면 정보 없음)
      crowded: toNumber(raw[`crowded${n}`]),                 // 혼잡도
      lowPlate: toNumber(raw[`lowPlate${n}`]),               // 저상·2층
    };
  }).filter((arrival) => arrival.sec != null);

  return {
    routeId: String(raw.routeId ?? ''),
    routeName: String(raw.routeName ?? '').trim(),           // 숫자로 올 때도 있어서 글자로 바꿉니다
    type: ROUTE_TYPES[toNumber(raw.routeTypeCd)] || UNKNOWN_TYPE,
    dest: String(raw.routeDestName ?? '').trim(),            // 어느 방면으로 가는지
    flag: String(raw.flag ?? ''),                            // 운행 상태 (STOP: 운행 종료, WAIT: 회차지 대기)
    arrivals,
  };
}

// API의 정류소 한 줄 → 화면에서 쓰기 좋은 모양
function toStation(raw) {
  let no = String(raw.mobileNo ?? '').trim();
  if (/^\d{1,4}$/.test(no)) no = no.padStart(5, '0');      // 숫자로 오면 앞의 0이 빠지므로 다시 붙입니다
  return {
    id: String(raw.stationId ?? '').trim(),                  // 정류소 ID (9자리)
    name: String(raw.stationName ?? '').trim(),              // 정류소 이름
    no,                                                      // 정류소 번호 (표지판의 5자리)
    region: String(raw.regionName ?? '').trim(),             // 시·군
  };
}

// ===== 6. 화면에서 부르는 함수 =====
// 정류소 ID로 도착 정보 목록 가져오기
async function fetchArrivals(stationId) {
  const body = await callApi(ARRIVAL_PATH, { stationId });
  return toArray(body && body.busArrivalList).map(toBus);
}

// 이름(또는 번호)으로 정류소 찾기 — 「경기도_정류소 조회」 활용신청이 되어 있어야 합니다
async function searchStations(keyword) {
  const body = await callApi(STATION_SEARCH_PATH, { keyword });
  return toArray(body && body.busStationList).map(toStation).filter((station) => station.id);
}
