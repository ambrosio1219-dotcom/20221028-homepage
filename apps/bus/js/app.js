// =====================================================================
// app.js — 화면 전환, 버튼 동작, 자동 새로고침을 맡습니다.
// (api.js, storage.js, render.js 를 먼저 불러온 뒤에 실행됩니다)
//
// 주소 뒤의 #으로 화면을 나눕니다. 그래서 휴대폰 "뒤로" 버튼도 자연스럽게 동작합니다.
//   (없음)                → 정류소 검색 화면
//   #/station/202000005   → 그 정류소의 도착 정보 화면
// =====================================================================

const REFRESH_MS = 30 * 1000;   // 도착 정보 자동 새로고침 간격 (30초)

// ===== 1. 화면 요소 =====
const $ = (id) => document.getElementById(id);

const searchForm = $('search-form');
const searchInput = $('search-input');
const setupNotice = $('setup-notice');

const searchView = $('search-view');
const searchStatus = $('search-status');
const resultList = $('result-list');
const stationApiNotice = $('station-api-notice');
const recentBlock = $('recent-block');
const recentList = $('recent-list');
const recentClearBtn = $('recent-clear');

const arrivalView = $('arrival-view');
const backBtn = $('back-btn');
const stationNameEl = $('station-name');
const stationMetaEl = $('station-meta');
const updatedAtEl = $('updated-at');
const refreshBtn = $('refresh-btn');
const sortButtons = document.querySelectorAll('[data-sort]');
const arrivalStatus = $('arrival-status');
const arrivalMessage = $('arrival-message');
const retryBtn = $('retry-btn');
const busList = $('bus-list');

// ===== 2. 지금 상태 =====
const stationCache = new Map();   // 검색에서 본 정류소 정보 (ID → 이름·번호)
let currentStationId = null;      // 지금 보고 있는 정류소 (검색 화면이면 null)
let currentBuses = [];            // 마지막으로 받은 버스 목록
let hasShownBuses = false;        // 이 정류소의 목록을 한 번이라도 보여 줬는지
let fetchedAt = 0;                // 마지막으로 자료를 받은 시각
let sortOrder = loadSort();       // 'time' 또는 'route'
let openedFromSearch = false;     // 검색 화면에서 들어왔는지 (뒤로 버튼 처리용)
let arrivalSeq = 0;               // 늦게 도착한 옛 응답을 버리기 위한 번호
let searchSeq = 0;
let refreshTimer = null;          // 30초 자동 새로고침
let tickTimer = null;             // 1초마다 남은 시간 줄이기

// ===== 3. 화면 전환 =====
function route() {
  const match = location.hash.match(/^#\/station\/(\d+)$/);
  if (match) showArrival(match[1]);
  else showSearch();
}

// 정류소를 골랐을 때: 주소의 #만 바꾸면 route()가 화면을 바꿉니다
function openStation(info) {
  stationCache.set(info.id, { ...(stationCache.get(info.id) || {}), ...info });
  openedFromSearch = !searchView.hidden;
  const target = `#/station/${info.id}`;
  if (location.hash === target) route();   // 같은 정류소를 또 누르면 #이 안 바뀌므로 직접 부릅니다
  else location.hash = target;
}

function goToSearch() {
  if (!arrivalView.hidden) location.hash = '';
}

function showSearch() {
  stopArrivalUpdates();
  currentStationId = null;
  arrivalView.hidden = true;
  searchView.hidden = false;
  document.title = '경기 버스 도착정보';
  renderRecent();
}

// 이 정류소에 대해 아는 정보 모으기 (검색에서 본 것 + 최근 본 정류소에 저장된 것)
function findStation(stationId) {
  const seen = stationCache.get(stationId) || {};
  const saved = loadRecent().find((station) => station.id === stationId) || {};
  return {
    id: stationId,
    name: seen.name || saved.name || '',
    no: seen.no || saved.no || '',
    region: seen.region || saved.region || '',
  };
}

function showArrival(stationId) {
  stopArrivalUpdates();

  const station = findStation(stationId);
  stationCache.set(stationId, station);

  currentStationId = stationId;
  currentBuses = [];
  hasShownBuses = false;

  searchView.hidden = true;
  arrivalView.hidden = false;

  stationNameEl.textContent = stationTitle(station);
  const meta = stationMeta(station);
  stationMetaEl.textContent = meta;
  stationMetaEl.hidden = !meta;
  document.title = `${stationTitle(station)} - 경기 버스 도착정보`;

  busList.replaceChildren();
  updatedAtEl.textContent = '';
  updatedAtEl.classList.remove('is-error');
  showArrivalStatus('도착 정보를 불러오는 중…');

  window.scrollTo(0, 0);
  stationNameEl.focus({ preventScroll: true });   // 화면 읽기 프로그램이 정류소 이름부터 읽도록

  tickTimer = setInterval(() => updateCountdowns(busList, fetchedAt), 1000);
  loadArrivals();
}

// 도착 정보 화면을 떠날 때 타이머를 멈추고, 오고 있는 응답은 버립니다
function stopArrivalUpdates() {
  arrivalSeq++;
  clearTimeout(refreshTimer);
  clearInterval(tickTimer);
  setRefreshing(false);
}

// ===== 4. 정류소 검색 =====
function setSearchStatus(message, isError = false) {
  searchStatus.textContent = message;
  searchStatus.hidden = !message;
  searchStatus.classList.toggle('status--error', isError);
}

async function runSearch(keyword) {
  const seq = ++searchSeq;
  stationApiNotice.hidden = true;
  resultList.hidden = true;
  resultList.replaceChildren();
  setSearchStatus(`'${keyword}' 찾는 중…`);

  try {
    const stations = await searchStations(keyword);
    if (seq !== searchSeq) return;   // 그사이 다른 검색을 했으면 버립니다

    if (stations.length === 0) {
      setSearchStatus(`'${keyword}'(으)로 찾은 정류소가 없어요. 다른 이름으로 검색해 보세요.`);
      return;
    }
    stations.forEach((station) => stationCache.set(station.id, station));
    setSearchStatus(`정류소 ${stations.length}곳을 찾았어요.`);
    renderStationList(resultList, stations, openStation);
    resultList.hidden = false;
  } catch (err) {
    if (seq !== searchSeq) return;
    // 「경기도_정류소 조회」 활용신청이 안 된 키: 신청 방법과 ID 조회를 안내합니다
    if (err.code === 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR' || err.code === 'SERVICE_ACCESS_DENIED_ERROR') {
      setSearchStatus('');
      stationApiNotice.hidden = false;
      return;
    }
    setSearchStatus(err.message, true);
  }
}

function renderRecent() {
  const recent = loadRecent();
  recentBlock.hidden = recent.length === 0;
  renderStationList(recentList, recent, openStation);
}

// ===== 5. 도착 정보 =====
function showArrivalStatus(message, { error = false, retry = false } = {}) {
  arrivalMessage.textContent = message;
  arrivalStatus.classList.toggle('status--error', error);
  retryBtn.hidden = !retry;
  arrivalStatus.hidden = false;
}

function setRefreshing(isLoading) {
  refreshBtn.disabled = isLoading;
  refreshBtn.classList.toggle('is-loading', isLoading);
}

async function loadArrivals() {
  const stationId = currentStationId;
  if (!stationId) return;

  const seq = ++arrivalSeq;
  clearTimeout(refreshTimer);
  setRefreshing(true);

  try {
    const buses = await fetchArrivals(stationId);
    if (seq !== arrivalSeq) return;   // 그사이 다른 정류소로 갔으면 버립니다

    // 버스 정보가 실제로 온 정류소만 "최근 본 정류소"에 넣습니다 (잘못 친 ID는 저장 안 함)
    if (!hasShownBuses && buses.length > 0) rememberStation(stationCache.get(stationId));

    fetchedAt = Date.now();
    currentBuses = buses;
    hasShownBuses = true;
    drawBuses();
    updatedAtEl.textContent = `${formatClock(new Date(fetchedAt))} 기준 · 30초마다 자동 갱신`;
    updatedAtEl.classList.remove('is-error');
  } catch (err) {
    if (seq !== arrivalSeq) return;
    if (hasShownBuses) {
      // 이미 보이는 목록은 그대로 두고, 윗줄에만 실패를 알립니다
      updatedAtEl.textContent = `갱신 실패 · ${err.message}`;
      updatedAtEl.classList.add('is-error');
    } else {
      busList.replaceChildren();
      showArrivalStatus(err.message, { error: true, retry: true });
    }
  } finally {
    if (seq === arrivalSeq) {
      setRefreshing(false);
      scheduleRefresh();
    }
  }
}

function drawBuses() {
  const sorted = sortBuses(currentBuses, sortOrder);
  busList.replaceChildren(...sorted.map(renderBus));
  updateCountdowns(busList, fetchedAt);

  if (sorted.length === 0) {
    showArrivalStatus('지금은 이 정류소에 도착 예정인 버스 정보가 없어요. 정류소 ID가 맞는지, 버스 운행 시간인지 확인해 주세요.');
  } else {
    arrivalStatus.hidden = true;
  }
}

// 다음 자동 새로고침 예약 (다른 탭을 보고 있을 때는 멈춥니다: 하루 조회 횟수 아끼기)
function scheduleRefresh(delay = REFRESH_MS) {
  clearTimeout(refreshTimer);
  if (!currentStationId || document.hidden) return;
  refreshTimer = setTimeout(loadArrivals, delay);
}

function updateSortButtons() {
  sortButtons.forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.sort === sortOrder));
  });
}

// ===== 6. 버튼·입력 연결 =====
searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const keyword = searchInput.value.trim();
  if (!keyword) {
    searchInput.focus();
    return;
  }
  searchInput.blur();   // 휴대폰 키보드를 내립니다

  // 숫자 9자리는 정류소 ID로 보고 바로 엽니다
  if (/^\d{9}$/.test(keyword)) {
    openStation({ id: keyword });
    return;
  }

  goToSearch();
  if (keyword.length < 2) {
    setSearchStatus('두 글자 이상 입력해 주세요.', true);
    return;
  }
  runSearch(keyword);
});

// 예시 정류소 버튼 (data-station에 ID가 적혀 있음)
document.querySelectorAll('[data-station]').forEach((button) => {
  button.addEventListener('click', () => openStation({ id: button.dataset.station }));
});

recentClearBtn.addEventListener('click', () => {
  clearRecent();
  renderRecent();
});

// 뒤로: 검색 화면에서 왔으면 브라우저 뒤로가기와 똑같이, 아니면 검색 화면으로
backBtn.addEventListener('click', () => {
  if (openedFromSearch) history.back();
  else location.hash = '';
});

refreshBtn.addEventListener('click', loadArrivals);

retryBtn.addEventListener('click', () => {
  showArrivalStatus('다시 불러오는 중…');
  loadArrivals();
});

sortButtons.forEach((button) => {
  button.addEventListener('click', () => {
    if (button.dataset.sort === sortOrder) return;
    sortOrder = button.dataset.sort;
    saveSort(sortOrder);
    updateSortButtons();
    if (hasShownBuses) drawBuses();
  });
});

// 다른 탭에 갔다가 돌아오면: 30초가 지났으면 바로 새로고침, 아니면 남은 시간 뒤에
document.addEventListener('visibilitychange', () => {
  if (!currentStationId) return;
  if (document.hidden) {
    clearTimeout(refreshTimer);
    return;
  }
  const age = Date.now() - fetchedAt;
  if (age >= REFRESH_MS) loadArrivals();
  else scheduleRefresh(REFRESH_MS - age);
});

window.addEventListener('hashchange', route);

// ===== 7. 시작 =====
function start() {
  updateSortButtons();

  // 인증키가 없으면 안내만 보여 주고 멈춥니다
  if (!API_KEY) {
    setupNotice.hidden = false;
    searchView.hidden = true;
    searchInput.disabled = true;
    searchForm.querySelector('button').disabled = true;
    return;
  }
  route();
}

start();
