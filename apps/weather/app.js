/* =====================================================================
 * 간단 날씨 앱
 * - 현재 위치 날씨 자동 표시 / 장소 검색 / 상태·오류 안내
 * - 날씨 데이터: Open-Meteo (API 키 불필요, 무료)
 * - 역 지오코딩(좌표→장소명): BigDataCloud 무료 클라이언트 API
 * 확장 방법은 파일 아래쪽 "확장 안내" 주석을 참고하세요.
 * ===================================================================== */

// ---------- 1. 설정값 모음 (주소·문구를 한곳에서 관리하여 수정이 쉽습니다) ----------
const APP_CONFIG = {
  // 날씨 조회 API 주소
  weatherApiUrl: "https://api.open-meteo.com/v1/forecast",
  // 장소 이름 검색 API 주소
  placeSearchApiUrl: "https://geocoding-api.open-meteo.com/v1/search",
  // 좌표로 장소명을 찾는 API 주소
  reverseGeocodeApiUrl: "https://api.bigdatacloud.net/data/reverse-geocode-client",
  // 검색 결과를 최대 몇 개까지 보여줄지
  maxSearchResults: 5,
  // 위치 확인을 기다리는 최대 시간(밀리초)
  locationTimeoutMs: 10000,
  // 비 올 확률이 이 값(%) 이상이면 우산을 권한다
  umbrellaChancePercent: 50,
};

// ---------- 2. 화면에 보여줄 문구 모음 (문구 변경/다국어 확장 시 여기만 고치면 됩니다) ----------
const MESSAGES = {
  loadingLocation: "현재 위치를 확인하는 중입니다...",
  loadingWeather: "날씨 정보를 불러오는 중입니다...",
  loadingSearch: "장소를 검색하는 중입니다...",
  locationDenied: "위치 사용이 허용되지 않아 현재 위치를 자동으로 확인할 수 없어요. 위 검색창에서 도시를 검색해 주세요.",
  locationUnsupported: "이 브라우저에서는 위치 확인을 지원하지 않아요. 위 검색창에서 도시를 검색해 주세요.",
  locationFailed: "현재 위치를 확인하지 못했어요. 도시 검색을 이용하거나 다시 시도해 주세요.",
  weatherFailed: "날씨 정보를 가져오지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.",
  searchEmpty: "검색어를 입력해 주세요. (예: 서울)",
  searchNoResult: "검색 결과가 없어요. 다른 도시 이름으로 다시 검색해 보세요.",
  searchFailed: "검색 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요.",
  currentLocationName: "현재 위치",
  umbrellaNeeded: "☔ 우산을 챙기세요!",
  umbrellaNotNeeded: "🌂 우산은 필요 없어요.",
};

// ---------- 3. 날씨 코드 → 쉬운 설명/아이콘 표 (새 날씨 종류는 줄만 추가하면 됩니다) ----------
const WEATHER_CODE_TABLE = {
  0:  { icon: "☀️", text: "맑음" },
  1:  { icon: "🌤️", text: "대체로 맑음" },
  2:  { icon: "⛅", text: "구름 조금" },
  3:  { icon: "☁️", text: "흐림" },
  45: { icon: "🌫️", text: "안개" },
  48: { icon: "🌫️", text: "짙은 안개" },
  51: { icon: "🌦️", text: "약한 이슬비" },
  53: { icon: "🌦️", text: "이슬비" },
  55: { icon: "🌦️", text: "강한 이슬비" },
  61: { icon: "🌧️", text: "약한 비" },
  63: { icon: "🌧️", text: "비" },
  65: { icon: "🌧️", text: "강한 비" },
  71: { icon: "🌨️", text: "약한 눈" },
  73: { icon: "❄️", text: "눈" },
  75: { icon: "❄️", text: "강한 눈" },
  80: { icon: "🌦️", text: "약한 소나기" },
  81: { icon: "🌧️", text: "소나기" },
  82: { icon: "⛈️", text: "강한 소나기" },
  95: { icon: "⛈️", text: "천둥번개" },
};
// 표에 없는 코드가 올 때 보여줄 기본값
const UNKNOWN_WEATHER = { icon: "🌡️", text: "날씨 정보" };

// ---------- 4. 화면 요소 모음 (id로 한 번만 찾아 두고 재사용합니다) ----------
const screenElements = {
  searchForm: document.getElementById("search-form"),       // 검색 폼
  searchInput: document.getElementById("search-input"),     // 검색 입력창
  searchResults: document.getElementById("search-results"), // 검색 결과 목록
  statusBox: document.getElementById("status-box"),         // 상태 안내 박스
  statusMessage: document.getElementById("status-message"), // 상태 문구
  retryButton: document.getElementById("retry-button"),     // 다시 시도 버튼
  weatherCard: document.getElementById("weather-card"),    // 날씨 카드
  weatherPlace: document.getElementById("weather-place"),  // 장소명
  weatherIcon: document.getElementById("weather-icon"),    // 날씨 아이콘
  weatherTemp: document.getElementById("weather-temp"),    // 기온
  weatherDesc: document.getElementById("weather-desc"),    // 날씨 설명
  weatherTip: document.getElementById("weather-tip"),      // 우산 안내
  weatherDetails: document.getElementById("weather-details"), // 세부 정보
};

// ---------- 5. 앱 상태 (다시 시도 시 "무엇을 다시 할지" 기억합니다) ----------
const appState = {
  retryAction: null, // 다시 시도 버튼을 눌렀을 때 실행할 함수
};

// =====================================================================
// 6. 상태 안내 관련 함수 (PRD 5번)
// =====================================================================

// 안내 문구를 보여준다. isError가 true면 붉은색, retryAction이 있으면 '다시 시도' 버튼 표시
function showStatusMessage(message, { isError = false, retryAction = null } = {}) {
  screenElements.statusMessage.textContent = message;                       // 문구 넣기
  screenElements.statusBox.classList.toggle("status--error", isError);      // 오류 색상 적용 여부
  appState.retryAction = retryAction;                                       // 다시 시도 동작 저장
  screenElements.retryButton.hidden = !retryAction;                         // 동작이 있을 때만 버튼 표시
  screenElements.statusBox.hidden = false;                                  // 박스 보이기
}

// 안내 박스를 숨긴다
function hideStatusMessage() {
  screenElements.statusBox.hidden = true;
}

// =====================================================================
// 7. 화면 그리기 함수
// =====================================================================

// 날씨 코드를 쉬운 설명과 아이콘으로 바꿔 준다
function getWeatherDescription(weatherCode) {
  return WEATHER_CODE_TABLE[weatherCode] || UNKNOWN_WEATHER; // 표에 없으면 기본값
}

// 우산 안내 문구를 만든다 (비/눈 여부 또는 강수확률 기준)
function makeUmbrellaTip(precipitationMm, rainChancePercent) {
  const isRainingNow = precipitationMm > 0;                                   // 지금 내리는지
  const isRainLikely = rainChancePercent >= APP_CONFIG.umbrellaChancePercent; // 곧 내릴 가능성이 큰지
  return isRainingNow || isRainLikely ? MESSAGES.umbrellaNeeded : MESSAGES.umbrellaNotNeeded;
}

// 세부 정보 한 줄(<li>)을 목록에 추가한다
function addDetailItem(label, value) {
  const item = document.createElement("li");   // 목록 항목 만들기
  item.textContent = `${label}: ${value}`;     // textContent 사용 → 안전하게 글자만 삽입
  screenElements.weatherDetails.appendChild(item); // 목록에 붙이기
}

// 날씨 카드를 화면에 표시한다
function showWeatherCard(placeName, weather) {
  const description = getWeatherDescription(weather.weatherCode);  // 쉬운 설명 찾기
  screenElements.weatherPlace.textContent = placeName;             // 장소명 표시
  screenElements.weatherIcon.textContent = description.icon;       // 아이콘 표시
  screenElements.weatherTemp.textContent = `${Math.round(weather.temperature)}°C`; // 기온(반올림)
  screenElements.weatherDesc.textContent = description.text;       // 날씨 설명 표시
  screenElements.weatherTip.textContent =
    makeUmbrellaTip(weather.precipitation, weather.rainChance);    // 우산 안내 표시
  screenElements.weatherDetails.innerHTML = "";                    // 이전 세부 정보 비우기
  // 새 세부 항목은 아래 줄만 추가하면 됩니다 (확장 포인트)
  addDetailItem("체감온도", `${Math.round(weather.feelsLike)}°C`);
  addDetailItem("습도", `${weather.humidity}%`);
  addDetailItem("바람", `${weather.windSpeed} km/h`);
  addDetailItem("강수확률", `${weather.rainChance}%`);
  screenElements.weatherCard.hidden = false;                       // 카드 보이기
}

// 검색 결과 목록을 화면에 그린다
function showSearchResults(places) {
  screenElements.searchResults.innerHTML = "";             // 이전 결과 비우기
  places.forEach((place) => {                              // 장소마다 반복
    const listItem = document.createElement("li");         // 목록 항목
    const button = document.createElement("button");       // 선택용 버튼
    button.type = "button";                                // 폼 제출 방지
    button.className = "search__result-button";            // 스타일 클래스
    const regionText = [place.admin1, place.country].filter(Boolean).join(", "); // 지역·국가 합치기
    button.innerHTML = "";                                 // 내용 초기화
    const nameSpan = document.createElement("strong");     // 장소명
    nameSpan.textContent = place.name;
    const regionSpan = document.createElement("span");     // 지역·국가 (동명 지역 구분용)
    regionSpan.className = "search__result-region";
    regionSpan.textContent = ` ${regionText}`;
    button.append(nameSpan, regionSpan);                    // 버튼에 넣기
    // 클릭하면 해당 장소의 날씨를 보여준다
    button.addEventListener("click", () => handlePlaceSelected(place));
    listItem.appendChild(button);                          // 항목에 버튼 넣기
    screenElements.searchResults.appendChild(listItem);    // 목록에 항목 넣기
  });
  screenElements.searchResults.hidden = false;             // 목록 보이기
}

// 검색 결과 목록을 숨긴다
function hideSearchResults() {
  screenElements.searchResults.hidden = true;
  screenElements.searchResults.innerHTML = "";
}

// =====================================================================
// 8. 외부 데이터 요청 함수 (API 통신)
// =====================================================================

// 주소로 요청해 JSON 결과를 돌려준다. 실패하면 오류를 던진다
async function fetchJson(url) {
  const response = await fetch(url);                            // 서버에 요청
  if (!response.ok) throw new Error(`요청 실패: ${response.status}`); // 응답 오류 처리
  return response.json();                                       // JSON으로 변환
}

// 위도·경도의 현재 날씨를 가져와 사용하기 쉬운 형태로 돌려준다
async function fetchWeatherByCoordinates(latitude, longitude) {
  const params = new URLSearchParams({
    latitude,                                                   // 위도
    longitude,                                                  // 경도
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m", // 현재 항목
    hourly: "precipitation_probability",                        // 시간별 강수확률
    forecast_days: 1,                                           // 오늘만
    timezone: "auto",                                           // 지역 시간대 자동
  });
  const data = await fetchJson(`${APP_CONFIG.weatherApiUrl}?${params}`); // 요청
  const current = data.current;                                 // 현재 날씨 부분
  // 현재 시각에 해당하는 강수확률 찾기 (없으면 0)
  const currentHourIndex = new Date().getHours();
  const rainChance = (data.hourly.precipitation_probability || [])[currentHourIndex] ?? 0;
  return {
    temperature: current.temperature_2m,        // 기온
    feelsLike: current.apparent_temperature,    // 체감온도
    humidity: current.relative_humidity_2m,     // 습도
    precipitation: current.precipitation,       // 강수량(mm)
    weatherCode: current.weather_code,          // 날씨 코드
    windSpeed: current.wind_speed_10m,          // 풍속
    rainChance,                                 // 강수확률(%)
  };
}

// 좌표로 장소명을 찾는다. 실패해도 앱이 멈추지 않도록 기본 문구를 돌려준다
async function fetchPlaceNameByCoordinates(latitude, longitude) {
  try {
    const params = new URLSearchParams({ latitude, longitude, localityLanguage: "ko" }); // 한국어 요청
    const data = await fetchJson(`${APP_CONFIG.reverseGeocodeApiUrl}?${params}`);
    return data.city || data.locality || data.principalSubdivision || MESSAGES.currentLocationName;
  } catch (error) {
    return MESSAGES.currentLocationName; // 장소명 실패는 치명적이지 않으므로 기본값 사용
  }
}

// 입력한 이름과 일치하는 장소 목록을 가져온다
async function fetchPlacesByName(placeName) {
  const params = new URLSearchParams({
    name: placeName,                         // 검색어
    count: APP_CONFIG.maxSearchResults,      // 최대 개수
    language: "ko",                          // 한국어 결과
  });
  const data = await fetchJson(`${APP_CONFIG.placeSearchApiUrl}?${params}`);
  return data.results || [];                 // 결과 없으면 빈 목록
}

// =====================================================================
// 9. 사용자 행동 처리 함수
// =====================================================================

// 좌표와 장소명으로 날씨를 불러와 화면에 보여준다 (공통 흐름)
async function loadAndShowWeather(latitude, longitude, placeName) {
  screenElements.weatherCard.hidden = true;                  // 이전 카드 숨기기
  showStatusMessage(MESSAGES.loadingWeather);                // 로딩 안내
  try {
    const weather = await fetchWeatherByCoordinates(latitude, longitude); // 날씨 조회
    hideStatusMessage();                                     // 로딩 안내 닫기
    showWeatherCard(placeName, weather);                     // 날씨 표시
  } catch (error) {
    // 실패 시 로딩을 끝내고 같은 요청을 다시 할 수 있는 버튼을 제공
    showStatusMessage(MESSAGES.weatherFailed, {
      isError: true,
      retryAction: () => loadAndShowWeather(latitude, longitude, placeName),
    });
  }
}

// 브라우저에게 현재 위치(좌표)를 물어본다. 결과를 Promise로 돌려준다
function requestCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {                     // 위치 기능 미지원
      reject({ code: "UNSUPPORTED" });
      return;
    }
    navigator.geolocation.getCurrentPosition(                // 한 번만 확인(지속 추적 안 함)
      (position) => resolve(position.coords),                // 성공
      (error) => reject(error),                              // 실패
      { timeout: APP_CONFIG.locationTimeoutMs }              // 시간 제한
    );
  });
}

// 현재 위치 날씨를 보여준다 (첫 접속 시 자동 실행)
async function showCurrentLocationWeather() {
  showStatusMessage(MESSAGES.loadingLocation);               // 위치 확인 중 안내
  try {
    const coords = await requestCurrentPosition();           // 위치 확인
    const placeName = await fetchPlaceNameByCoordinates(coords.latitude, coords.longitude); // 장소명
    await loadAndShowWeather(coords.latitude, coords.longitude, placeName); // 날씨 표시
  } catch (error) {
    if (error.code === "UNSUPPORTED") {                      // 브라우저 미지원
      showStatusMessage(MESSAGES.locationUnsupported, { isError: true });
    } else if (error.code === 1) {                           // 1 = 사용자가 권한 거부
      showStatusMessage(MESSAGES.locationDenied, { isError: true });
    } else {                                                 // 그 외 위치 확인 실패
      showStatusMessage(MESSAGES.locationFailed, { isError: true, retryAction: showCurrentLocationWeather });
    }
  }
}

// 검색 폼 제출을 처리한다
async function handleSearchSubmit(event) {
  event.preventDefault();                                    // 페이지 새로고침 방지
  const keyword = screenElements.searchInput.value.trim();   // 앞뒤 공백 제거
  hideSearchResults();                                       // 이전 결과 정리
  if (keyword === "") {                                      // 빈 검색어는 검색 전에 안내
    showStatusMessage(MESSAGES.searchEmpty, { isError: true });
    return;
  }
  showStatusMessage(MESSAGES.loadingSearch);                 // 검색 중 안내
  try {
    const places = await fetchPlacesByName(keyword);         // 장소 검색
    if (places.length === 0) {                               // 결과 없음
      showStatusMessage(MESSAGES.searchNoResult, { isError: true });
      return;
    }
    hideStatusMessage();                                     // 안내 닫기
    showSearchResults(places);                               // 결과 목록 표시
  } catch (error) {
    showStatusMessage(MESSAGES.searchFailed, {
      isError: true,
      retryAction: () => screenElements.searchForm.requestSubmit(), // 같은 검색 다시 실행
    });
  }
}

// 검색 결과에서 장소를 골랐을 때 처리한다
function handlePlaceSelected(place) {
  hideSearchResults();                                       // 목록 닫기
  loadAndShowWeather(place.latitude, place.longitude, place.name); // 선택 장소 날씨 표시
}

// '다시 시도' 버튼을 눌렀을 때 저장해 둔 동작을 실행한다
function handleRetryClick() {
  if (appState.retryAction) appState.retryAction();
}

// =====================================================================
// 10. 앱 시작
// =====================================================================

// 이벤트를 연결하고 현재 위치 날씨를 자동으로 불러온다
function startApp() {
  screenElements.searchForm.addEventListener("submit", handleSearchSubmit); // 검색 제출
  screenElements.retryButton.addEventListener("click", handleRetryClick);   // 다시 시도
  showCurrentLocationWeather();                                             // 첫 화면: 현재 위치 날씨
}

startApp(); // 페이지가 열리면 앱 시작

/* =====================================================================
 * 확장 안내
 * - 세부 정보 추가: API의 current 항목에 값을 추가하고 showWeatherCard에 addDetailItem 한 줄 추가
 * - 문구/언어 변경: MESSAGES 객체만 수정
 * - 날씨 종류 추가: WEATHER_CODE_TABLE에 줄 추가
 * - 다른 날씨 서비스 사용: fetchWeatherByCoordinates 내부만 교체 (반환 형태 유지)
 * - 예보 기능: 새 fetch 함수와 새 표시 함수를 만들어 loadAndShowWeather에서 호출
 * ===================================================================== */
