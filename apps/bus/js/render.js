// =====================================================================
// render.js — 받은 자료로 화면(정류소 목록, 버스 카드)을 그립니다.
// API에서 온 글자는 innerHTML이 아니라 textContent로 넣어서, 이상한 글자가 와도 안전합니다.
// =====================================================================

// 태그를 만들고 class와 글자를 한 번에 넣는 도우미
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// ===== 1. 정류소 =====
function stationTitle(station) {
  return station.name || `정류소 ID ${station.id}`;
}

// "정류소 번호 03126 · 수원 · ID 202000005" 같은 한 줄 설명
function stationMeta(station) {
  return [
    station.no && `정류소 번호 ${station.no}`,
    station.region,
    station.name && `ID ${station.id}`,   // 이름이 없으면 제목에 이미 ID가 있으니 뺍니다
  ].filter(Boolean).join(' · ');
}

// 오른쪽 화살표 그림 (고정된 그림이라 innerHTML로 넣어도 안전)
const CHEVRON_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>';

// 정류소 목록 (검색 결과, 최근 본 정류소) 그리기. 누르면 onPick(정류소)를 부릅니다.
function renderStationList(listEl, stations, onPick) {
  const items = stations.map((station) => {
    const li = el('li');
    const button = el('button', 'station-item');
    button.type = 'button';

    const text = el('span', 'station-item__text');
    text.append(el('span', 'station-item__name', stationTitle(station)));
    const meta = stationMeta(station);
    if (meta) text.append(el('span', 'station-item__meta', meta));

    const arrow = el('span', 'station-item__arrow');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = CHEVRON_SVG;

    button.append(text, arrow);
    button.addEventListener('click', () => onPick(station));
    li.append(button);
    return li;
  });
  listEl.replaceChildren(...items);
}

// ===== 2. 시간 글자 =====
// 남은 초 → "곧 도착" / "3분 7초" / "3분"
function formatRemain(sec, withSeconds) {
  if (sec < 60) return '곧 도착';
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  return withSeconds ? `${min}분 ${rest}초` : `${min}분`;
}

// Date → "15:14:03"
function formatClock(date) {
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

// 도착 정보가 없는 노선에 보여 줄 글자
function noInfoText(flag) {
  if (flag === 'STOP') return '운행 종료';
  if (flag === 'WAIT') return '회차지 대기 중';
  return '도착 정보 없음';
}

// ===== 3. 정렬 =====
// time: 빨리 오는 버스부터 (정보 없는 노선은 맨 뒤), route: 노선 번호순
function sortBuses(buses, sort) {
  const firstSec = (bus) => (bus.arrivals.length ? bus.arrivals[0].sec : Infinity);
  const byRoute = (a, b) => a.routeName.localeCompare(b.routeName, 'ko', { numeric: true });

  return [...buses].sort((a, b) => {
    if (sort === 'time') {
      const diff = firstSec(a) - firstSec(b);
      if (diff) return diff;   // 둘 다 Infinity면 NaN이 되어 번호순으로 넘어갑니다
    }
    return byRoute(a, b);
  });
}

// ===== 4. 버스 카드 =====
function renderBus(bus) {
  const li = el('li', 'bus');

  // 맨 윗줄: [직행좌석] 3008
  const head = el('div', 'bus__head');
  head.append(
    el('span', `badge badge--${bus.type.color}`, bus.type.name),
    el('strong', 'bus__no', bus.routeName),
  );
  li.append(head);

  // 둘째 줄: OO 방면
  if (bus.dest) li.append(el('p', 'bus__dest', `${bus.dest} 방면`));

  // 이번 버스 · 다음 버스
  const list = el('ul', 'arrivals');
  if (bus.arrivals.length === 0) {
    const row = el('li', 'arr arr--none');
    row.append(el('span', 'arr__time', noInfoText(bus.flag)));
    list.append(row);
  } else {
    bus.arrivals.forEach((arrival, index) => {
      list.append(renderArrival(arrival, index === 0, bus.type));
    });
  }
  li.append(list);
  return li;
}

// 버스 한 대의 도착 줄: [3분 7초] 2정거장 전 · 효성초등학교 / 빈자리 42 · 저상
function renderArrival(arrival, isFirst, type) {
  const row = el('li', 'arr');

  // 화면 읽기 프로그램용 "이번 버스 / 다음 버스"
  row.append(el('span', 'sr-only', isFirst ? '이번 버스' : '다음 버스'));

  // 남은 시간: 1초마다 updateCountdowns가 글자를 바꿉니다
  const time = el('span', 'arr__time');
  time.dataset.sec = String(arrival.sec);
  if (isFirst) time.dataset.withSeconds = 'true';
  row.append(time);

  const info = el('span', 'arr__info');
  const where = [
    arrival.stops != null ? `${arrival.stops}정거장 전` : '',
    arrival.at,
  ].filter(Boolean).join(' · ');
  if (where) info.append(el('span', 'arr__where', where));

  const tags = arrivalTags(arrival, type);
  if (tags.length) {
    const box = el('span', 'arr__tags');
    tags.forEach(({ text, warn }) => box.append(el('span', warn ? 'tag tag--warn' : 'tag', text)));
    info.append(box);
  }
  row.append(info);
  return row;
}

// 작은 표시: 좌석버스는 빈자리, 일반버스는 혼잡도, 그리고 저상·2층
function arrivalTags(arrival, type) {
  const tags = [];
  if (type.seat && arrival.seats != null && arrival.seats >= 0) {
    tags.push(arrival.seats === 0
      ? { text: '만석', warn: true }
      : { text: `빈자리 ${arrival.seats}`, warn: false });
  } else if (!type.seat && CROWDED[arrival.crowded]) {
    tags.push({ text: CROWDED[arrival.crowded], warn: arrival.crowded >= 3 });
  }
  if (LOW_PLATE[arrival.lowPlate]) tags.push({ text: LOW_PLATE[arrival.lowPlate], warn: false });
  return tags;
}

// ===== 5. 남은 시간 줄이기 (1초마다) =====
// fetchedAt(자료를 받은 시각)부터 지난 시간만큼 빼서 다시 씁니다.
function updateCountdowns(container, fetchedAt) {
  const elapsed = Math.floor((Date.now() - fetchedAt) / 1000);
  container.querySelectorAll('.arr__time[data-sec]').forEach((node) => {
    const remain = Number(node.dataset.sec) - elapsed;
    node.textContent = formatRemain(remain, node.dataset.withSeconds === 'true');
    node.classList.toggle('is-soon', remain < 60);
  });
}
