// =====================================================================
// storage.js — 최근 본 정류소와 정렬 방식을 이 브라우저(localStorage)에 저장합니다.
// 개인정보 보호 모드 등에서는 localStorage가 막혀 오류가 나므로 모두 try/catch로 감쌉니다.
// 저장이 안 되더라도 조회는 그대로 됩니다.
// =====================================================================

const RECENT_KEY = 'gbus.recentStations';   // 최근 본 정류소
const RECENT_MAX = 6;                       // 최대 몇 개까지 기억할지
const SORT_KEY = 'gbus.sort';               // 도착순(time) / 번호순(route)

function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value == null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장 못 해도 계속 */ }
}

function removeStorage(key) {
  try { localStorage.removeItem(key); } catch { /* 지우지 못해도 계속 */ }
}

// ===== 최근 본 정류소 =====
function loadRecent() {
  const list = readStorage(RECENT_KEY, []);
  return Array.isArray(list) ? list.filter((station) => station && typeof station.id === 'string') : [];
}

// 정류소를 최근 목록 맨 앞에 넣습니다.
// ID만 알고 들어와도, 전에 저장한 이름·번호가 있으면 합쳐서 돌려줍니다.
function rememberStation(info) {
  const list = loadRecent();
  const old = list.find((station) => station.id === info.id) || {};
  const station = {
    id: info.id,
    name: info.name || old.name || '',
    no: info.no || old.no || '',
    region: info.region || old.region || '',
  };
  const others = list.filter((item) => item.id !== info.id);
  writeStorage(RECENT_KEY, [station, ...others].slice(0, RECENT_MAX));
  return station;
}

function clearRecent() {
  removeStorage(RECENT_KEY);
}

// ===== 정렬 방식 =====
function loadSort() {
  return readStorage(SORT_KEY, 'time') === 'route' ? 'route' : 'time';
}

function saveSort(sort) {
  writeStorage(SORT_KEY, sort);
}
