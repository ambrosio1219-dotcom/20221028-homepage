// 사이트 배경 음악(audio/bgm.mp3)을 만드는 도구
//
//   node tools/make_bgm.js
//
// 기타 소리를 만드는 js/tone.js 의 부품(줄 떨림, 픽업, 앰프, 울림)을 그대로 써서
// 기타 · 베이스 · 드럼 세 악기가 느린 블루스(12/8 박자, A 키, 24마디)를 연주하게 한다.
// 곡은 이 사이트를 위해 새로 쓴 것이다. 분위기는 존 메이어 같은 요즘 블루스를 참고했다:
//   - 스트라토캐스터 넥+미들 픽업(4번 자리)의 둥글면서도 '꽥' 하는 소리
//   - 덤블 앰프처럼 깨끗하지만 세게 치면 살짝 갈라지는 앰프
//   - 화음을 치면서 꼭대기 음을 해머링으로 꾸미고, 6도 겹음으로 다음 화음에 미끄러져 들어가기
//   - 2절은 한 음을 밀어 올려(벤딩) 길게 흔드는 리드
//
// 끝없이 되풀이해 틀어도 이음매가 들리지 않도록, 마지막 마디의 여운을 곡 맨 앞에 겹쳐 놓고
// 파일 앞뒤에 1초씩 곡의 끝과 처음을 덧붙인다. 재생기(js/bgm.js)는 1초 ~ 91초 구간을 돌린다.
//
// ffmpeg 가 PATH 에 없으면 FFMPEG 환경 변수로 위치를 알려 준다:
//   FFMPEG="C:/.../ffmpeg.exe" node tools/make_bgm.js

var fs = require("fs");
var path = require("path");
var os = require("os");
var spawnSync = require("child_process").spawnSync;

var T = require("../js/tone.js");
var N = T._score.N, chord = T._score.chord, D = T._dsp, FS = T.sampleRate;

var TEMPO = 64;                  // 한 박(점4분음표, 셋잇단 셋)이 1분에 64번
var SPB = 60 / TEMPO;
var BARS = 24;
var LOOP = BARS * 4 * SPB;       // 되풀이 한 바퀴 = 90초
var TAIL = 6;                    // 마지막 음의 여운을 계산할 여유
var PAD = 1;                     // 파일 앞뒤에 덧붙이는 길이 (재생기의 loopStart 와 맞춘다)
var LEN = Math.round((LOOP + TAIL) * FS);

// 마디(0부터), 박(0~3), 셋잇단 몇 번째(0~2) → 곡 처음부터 몇 박째인지
function at(bar, beat, trip) { return bar * 4 + (beat || 0) + (trip || 0) / 3; }

function copy(o, extra) {
    var r = {}, k;
    for (k in o || {}) r[k] = o[k];
    for (k in extra || {}) r[k] = extra[k];
    return r;
}

// ------------------------------------------------------------------
// 화음 잡는 모양 (6번 줄 → 1번 줄, null 은 치지 않는 줄)
// ------------------------------------------------------------------
var A7   = [5, null, 5, 6, 5, null];     // A  G  C# E
var A7t  = [5, null, 5, 6, 5, 5];        // 위에 A 를 더한 것
var D9   = [null, 5, 4, 5, 5, 5];        // D  F# C  E  A
var D13  = [null, 5, 4, 5, 5, 7];        // 맨 위 A → B
var Ddim = [null, 6, 7, 5, 7, null];     // D#° (D# A C F#) : D9 에서 A/E 로 반음씩 올라가는 다리
var AE   = [null, 7, 5, 6, 5, 5];        // A7 의 E 를 맨 아래에
var Fs79 = [null, 9, 8, 9, 10, null];    // F#7#9 (지미 헨드릭스 화음)
var Bm7  = [7, null, 7, 7, 7, null];     // B  A  D  F#
var E9   = [null, 7, 6, 7, 7, 7];        // E  G# D  F# B
var F79  = [null, 8, 7, 8, 9, null];     // F7#9 : E7#9 로 내려앉기 직전 반음 위에서 한 번
var E79  = [null, 7, 6, 7, 8, null];     // E7#9

// ------------------------------------------------------------------
// 기타 악보
// ------------------------------------------------------------------
function guitarScore() {
    var s = [];
    function n(t, str, fret, v, o) { s.push(N(t, str, fret, v, o)); }
    function c(t, grip, v, spread, o) { s.push.apply(s, chord(t, grip, v, spread, o)); }
    // 위로 긁기 (가는 줄부터)
    function up(t, grip, v, spread, o) {
        var k = 0;
        for (var i = 5; i >= 0; i--) {
            if (grip[i] === null) continue;
            s.push(N(t, 6 - i, grip[i], v * (1 - k * 0.04), copy(o, { dt: k * spread })));
            k++;
        }
    }
    // 두 줄을 같이 (6도·3도 겹음)
    function two(t, a, b, v, o) {
        n(t, a[0], a[1], v, o);
        n(t, b[0], b[1], v * 0.95, copy(o, { dt: ((o && o.dt) || 0) + 0.008 }));
    }
    // 아래 프렛에서 미끄러져 올라오기 (from 반음 아래에서 len 박 동안)
    function slide(t, str, fret, v, from, len, o) {
        n(t, str, fret - from, v, copy(o, { b: [[0, len, from]] }));
    }

    // ===== 1절: 화음을 길게 울리고, 사이사이 짧게 대답한다 =====
    // 1 · A7
    c(at(0, 0), A7t, 0.66, 0.03, { st: 1.9 });
    n(at(0, 1, 1), 2, 7, 0.46, { h: 1 });                 // 꼭대기 E → F# (A13 빛깔) → E
    n(at(0, 1, 2), 2, 5, 0.42, { h: 1 });
    two(at(0, 3, 0), [3, 9], [1, 9], 0.52, { st: 0.32 }); // 6도 겹음으로 반음씩 내려가 D9 에 닿는다
    two(at(0, 3, 1), [3, 7], [1, 7], 0.48, { st: 0.32 });
    two(at(0, 3, 2), [3, 6], [1, 5], 0.5, { st: 0.4 });
    // 2 · D9
    c(at(1, 0), D9, 0.64, 0.032, { st: 1.75 });
    n(at(1, 1, 1), 1, 7, 0.46, { h: 1 });                 // 9 → 13 → 9
    n(at(1, 1, 2), 1, 5, 0.4, { h: 1 });
    up(at(1, 2, 0), [null, null, null, 5, 5, 5], 0.38, 0.012, { st: 0.55 });
    n(at(1, 3, 0), 2, 8, 0.55);                           // G E D → C#
    n(at(1, 3, 1), 2, 5, 0.5, { h: 1 });
    n(at(1, 3, 2), 3, 7, 0.52, { st: 0.4 });
    // 3 · A7
    c(at(2, 0), A7, 0.62, 0.03, { st: 1.2 });
    n(at(2, 1, 2), 2, 7, 0.44, { st: 0.5 });
    n(at(2, 2, 0), 1, 5, 0.55);                           // A F# E → C# 길게
    n(at(2, 2, 1), 2, 7, 0.5);
    n(at(2, 2, 2), 2, 5, 0.5, { h: 1 });
    n(at(2, 3, 0), 3, 6, 0.56, { vib: [0.3, 5, 0.15], st: 0.9 });
    // 4 · A7 → D 로 가는 길
    c(at(3, 0), A7t, 0.6, 0.03, { st: 1.6 });
    two(at(3, 2, 0), [3, 6], [2, 8], 0.5, { st: 0.55 });  // C# + G (A7 의 핵심 두 음)
    two(at(3, 2, 2), [3, 6], [2, 8], 0.4, { st: 0.3 });
    n(at(3, 3, 0), 1, 8, 0.56, { b: [[0.02, 0.15, 0.5]] }); // C 를 살짝 올리는 블루 노트
    n(at(3, 3, 1), 1, 5, 0.5, { h: 1 });
    n(at(3, 3, 2), 2, 8, 0.5, { st: 0.4 });
    // 5 · D9
    c(at(4, 0), D9, 0.68, 0.032, { st: 1.85 });
    n(at(4, 2, 0), 3, 7, 0.5, { st: 1.1 });               // D 위에서 E → F# 해머링
    n(at(4, 2, 0), 2, 5, 0.48, { dt: 0.01 });
    n(at(4, 2, 1), 2, 7, 0.46, { h: 1 });
    n(at(4, 2, 2), 1, 5, 0.45, { st: 0.8 });
    // 6 · D13 → D#°
    c(at(5, 0), D13, 0.6, 0.032, { st: 1.7 });
    n(at(5, 1, 0), 1, 5, 0.42, { h: 1 });
    c(at(5, 2, 0), Ddim, 0.62, 0.028, { st: 1.75 });
    // 7 · A7/E
    c(at(6, 0), AE, 0.64, 0.032, { st: 1.6 });
    n(at(6, 2, 0), 2, 5, 0.5);                            // E F# A B C# 로 올라가 F#7 에 닿는다
    n(at(6, 2, 1), 2, 7, 0.48, { h: 1 });
    n(at(6, 2, 2), 1, 5, 0.5);
    n(at(6, 3, 0), 1, 7, 0.52, { h: 1 });
    n(at(6, 3, 1), 1, 9, 0.56, { vib: [0.25, 5, 0.18], st: 0.62 });
    // 8 · F#7#9
    c(at(7, 0), Fs79, 0.66, 0.026, { st: 1.0 });
    n(at(7, 1, 0), 2, 11, 0.5, { h: 1 });                 // #9 → 3 (A → A#)
    n(at(7, 2, 0), 1, 12, 0.55);                          // E C# A# A F#
    n(at(7, 2, 1), 1, 9, 0.5, { h: 1 });
    n(at(7, 2, 2), 2, 11, 0.5);
    n(at(7, 3, 0), 2, 10, 0.48, { h: 1 });
    n(at(7, 3, 1), 3, 11, 0.52, { st: 0.6 });
    // 9 · Bm7
    c(at(8, 0), Bm7, 0.62, 0.03, { st: 1.8 });
    n(at(8, 2, 0), 1, 7, 0.5);                            // B A F# E D → G#
    n(at(8, 2, 1), 1, 5, 0.46, { h: 1 });
    n(at(8, 2, 2), 2, 7, 0.48);
    n(at(8, 3, 0), 2, 5, 0.48, { h: 1 });
    n(at(8, 3, 1), 3, 7, 0.5);
    n(at(8, 3, 2), 4, 6, 0.52, { st: 0.4 });
    // 10 · E9
    c(at(9, 0), E9, 0.66, 0.032, { st: 1.5 });
    n(at(9, 1, 1), 1, 9, 0.46, { h: 1 });                 // 9 → 13 → 9
    n(at(9, 1, 2), 1, 7, 0.4, { h: 1 });
    n(at(9, 2, 0), 2, 10, 0.6, { b: [[0.03, 0.28, 2], [1.15, 0.3, 0]], vib: [0.45, 5, 0.18], st: 1.75 });
    // 11 · A7 | D9
    c(at(10, 0), A7t, 0.62, 0.03, { st: 1.9 });
    n(at(10, 1, 1), 2, 7, 0.44, { h: 1 });
    n(at(10, 1, 2), 2, 5, 0.4, { h: 1 });
    c(at(10, 2), D9, 0.62, 0.03, { st: 1.9 });
    n(at(10, 3, 1), 1, 7, 0.44, { h: 1 });
    n(at(10, 3, 2), 1, 5, 0.4, { h: 1 });
    // 12 · 턴어라운드: 위의 A 를 붙잡고 안쪽 음이 반음씩 내려간다 → F7#9 → E7#9
    n(at(11, 0, 0), 3, 6, 0.58, { st: 0.6 });
    n(at(11, 0, 0), 1, 5, 0.56, { dt: 0.008, st: 1.4 });
    n(at(11, 0, 2), 3, 5, 0.52, { st: 0.6 });
    n(at(11, 1, 1), 3, 4, 0.52, { st: 0.4 });
    c(at(11, 1, 2), F79, 0.55, 0.015, { st: 0.3 });
    c(at(11, 2, 0), E79, 0.7, 0.022, { st: 1.6 });
    n(at(11, 3, 1), 1, 5, 0.55);                          // 2절로 넘어가는 이음 가락
    n(at(11, 3, 2), 1, 8, 0.6, { st: 0.4 });

    // ===== 2절: 리드 =====
    // 13 · A7 : G 를 A 로 밀어 올려 길게 흔들고, C(살짝 올림) A G E 로 내려와 D 를 E 로 민다
    n(at(12, 0, 0), 2, 8, 0.82, { b: [[0, 0.18, 2]], vib: [0.55, 5.2, 0.3], st: 1.75 });
    n(at(12, 2, 0), 1, 8, 0.72, { b: [[0.02, 0.14, 0.5]] });
    n(at(12, 2, 1), 1, 5, 0.64, { h: 1 });
    n(at(12, 2, 2), 2, 8, 0.66);
    n(at(12, 3, 0), 2, 5, 0.62, { h: 1 });
    n(at(12, 3, 1), 3, 7, 0.76, { b: [[0.12, 0.35, 2], [1.9, 0.4, 0]], vib: [0.75, 5, 0.26], st: 2.7 });
    // 14 · D9 : 밀어 올린 음을 D 로 풀고, C → A 로 내려앉는다
    n(at(13, 1, 2), 3, 5, 0.6, { h: 1, st: 0.5 });
    n(at(13, 2, 0), 4, 7, 0.66, { vib: [0.4, 4.8, 0.22], st: 1.7 });
    up(at(13, 3, 1), [null, null, null, 5, 5, 5], 0.4, 0.014, { st: 0.6 });   // 빈자리를 D9 위쪽 세 줄로 살짝
    // 15 · A7 : 겹음으로 미끄러져 들어와 장조 펜타토닉으로 내려온다
    slide(at(14, 0, 0), 2, 10, 0.72, 2, 0.14, { st: 1.0 });
    slide(at(14, 0, 0), 1, 9, 0.7, 2, 0.14, { dt: 0.007, st: 1.0 });
    two(at(14, 1, 1), [2, 10], [1, 9], 0.5, { st: 0.5 });
    n(at(14, 2, 0), 1, 12, 0.72);
    n(at(14, 2, 1), 1, 9, 0.64, { h: 1 });
    n(at(14, 2, 2), 2, 10, 0.64);
    n(at(14, 3, 0), 3, 11, 0.64);
    n(at(14, 3, 1), 3, 9, 0.6, { h: 1 });
    n(at(14, 3, 2), 4, 11, 0.64, { st: 0.5 });
    // 16 · A7 : 으뜸음 A 에서 쉬었다가 C# E G A C D 로 올라간다
    n(at(15, 0, 0), 4, 7, 0.72, { vib: [0.35, 5, 0.25], st: 1.6 });
    n(at(15, 2, 0), 3, 6, 0.6);
    n(at(15, 2, 1), 2, 5, 0.6);
    n(at(15, 2, 2), 2, 8, 0.62);
    n(at(15, 3, 0), 1, 5, 0.66);
    n(at(15, 3, 1), 1, 8, 0.7, { b: [[0.03, 0.15, 0.5]] });
    n(at(15, 3, 2), 1, 10, 0.72, { h: 1 });
    // 17 · D9 : D 를 다시 쳐서 E 까지 밀고, C A G 를 지나 F 를 F# 로 살짝 민다
    n(at(16, 0, 0), 1, 10, 0.86, { b: [[0.04, 0.25, 2], [1.5, 0.3, 0]], vib: [0.45, 5.4, 0.3], st: 1.95 });
    n(at(16, 2, 0), 2, 13, 0.68);
    n(at(16, 2, 1), 2, 10, 0.62, { h: 1 });
    n(at(16, 2, 2), 3, 12, 0.62);
    n(at(16, 3, 0), 3, 10, 0.66, { b: [[0.05, 0.2, 1]], vib: [0.4, 5, 0.2], st: 0.95 });
    // 18 · D9 | D#° : 짧게 반주를 넣고, 감화음을 타고 올라가 E 로
    c(at(17, 0, 0), [null, 5, 4, 5, 5, null], 0.52, 0.022, { st: 1.8 });
    n(at(17, 2, 0), 3, 11, 0.62);
    n(at(17, 2, 1), 2, 10, 0.62);
    n(at(17, 2, 2), 2, 13, 0.64);
    n(at(17, 3, 0), 1, 11, 0.72, { vib: [0.3, 5.2, 0.2], st: 0.62 });
    // 19 · A7/E : 높은 E 를 넓게 흔들고, 빠르게 쏟아지는 펜타토닉 (셋잇단을 다시 반으로)
    n(at(18, 0, 0), 1, 12, 0.84, { vib: [0.3, 5.5, 0.34], st: 1.8 });
    [[1, 15], [1, 12], [2, 15], [2, 13], [3, 14], [3, 12]].forEach(function (p, k) {
        n(at(18, 2) + k / 6, p[0], p[1], k === 0 ? 0.7 : 0.62, k % 2 ? { h: 1 } : null);
    });
    n(at(18, 3, 0), 3, 11, 0.66, { h: 1, vib: [0.4, 5, 0.22], st: 1.25 });
    // 20 · F#7 : 3도+5도, #9+5도 겹음 → E C# A# A F#
    two(at(19, 0, 2), [2, 11], [1, 9], 0.6, { st: 0.55 });
    two(at(19, 1, 1), [2, 10], [1, 9], 0.56, { st: 0.5 });
    n(at(19, 2, 0), 1, 12, 0.7);
    n(at(19, 2, 1), 1, 9, 0.64, { h: 1 });
    n(at(19, 2, 2), 2, 11, 0.64);
    n(at(19, 3, 0), 2, 10, 0.6, { h: 1 });
    n(at(19, 3, 1), 3, 11, 0.62, { st: 0.6 });
    // 21 · Bm7 : B 를 C# 로 밀어 올리고, D E F# 로 올라가 G 를 G# 로 (다음 E9 의 3도)
    n(at(20, 0, 0), 2, 12, 0.84, { b: [[0.05, 0.3, 2]], vib: [0.6, 5.2, 0.3], st: 1.7 });
    n(at(20, 2, 0), 1, 10, 0.68);
    n(at(20, 2, 1), 1, 12, 0.66, { h: 1 });
    n(at(20, 2, 2), 1, 14, 0.7, { h: 1 });
    n(at(20, 3, 0), 1, 15, 0.86, { b: [[0.05, 0.3, 1]], vib: [0.55, 5.5, 0.28], st: 1.9 });
    // 22 · E9 : E D B G# F# E → C#
    n(at(21, 1, 1), 1, 12, 0.7);
    n(at(21, 1, 2), 2, 15, 0.66);
    n(at(21, 2, 0), 2, 12, 0.66, { h: 1 });
    n(at(21, 2, 1), 3, 13, 0.64);
    n(at(21, 2, 2), 3, 11, 0.62, { h: 1 });
    n(at(21, 3, 0), 3, 9, 0.64, { h: 1 });
    n(at(21, 3, 1), 4, 11, 0.66, { st: 0.6 });
    // 23 · A7 | D9 : 다시 화음으로 (처음으로 돌아갈 준비)
    c(at(22, 0), A7t, 0.64, 0.03, { st: 1.9 });
    n(at(22, 1, 1), 1, 8, 0.55, { b: [[0.02, 0.14, 0.5]] });
    n(at(22, 1, 2), 1, 5, 0.5, { h: 1 });
    c(at(22, 2), D9, 0.62, 0.03, { st: 1.9 });
    n(at(22, 3, 1), 1, 7, 0.46, { h: 1 });
    n(at(22, 3, 2), 1, 5, 0.42, { h: 1 });
    // 24 · 턴어라운드 (6도 겹음으로 반음씩) → F7#9 → E7#9 → G# 에서 처음의 A 로
    two(at(23, 0, 0), [3, 9], [1, 9], 0.6, { st: 0.6 });
    two(at(23, 0, 2), [3, 8], [1, 8], 0.54, { st: 0.45 });
    two(at(23, 1, 1), [3, 7], [1, 7], 0.54, { st: 0.3 });
    c(at(23, 1, 2), F79, 0.55, 0.015, { st: 0.3 });
    c(at(23, 2, 0), E79, 0.68, 0.022, { st: 1.55 });
    n(at(23, 3, 2), 1, 4, 0.48, { st: 0.4 });

    // 사람이 치는 것처럼 박자와 세기를 아주 조금씩 흔든다
    var rnd = D.makeRandom(4242);
    s.forEach(function (e) {
        e.dt = (e.dt || 0) + (rnd() - 0.5) * 0.012;
        e.v = Math.min(1, e.v * (1 + (rnd() - 0.5) * 0.08));
    });
    return s;
}

// 스트라토캐스터 넥+미들 픽업, 덤블 느낌 앰프
var GUITAR = {
    tempo: TEMPO, tail: 0, seed: 101,
    t60: [5.0, 0.55],
    pick: { at: 0.2, bright: 3300, click: 0.018 },     // 픽업 사이를 부드럽게
    coils: [[0.155, 0.5], [0.25, 0.5]],                 // 미들 + 넥 코일을 나란히
    res: [5200, 1.1], aperture: 9000,
    amp: [
        ["comp", -22, 2.5, 8, 160],
        ["eq", [["hp", 80, 0.7], ["peak", 700, 0.8, 1.5]]],
        ["drive", [[1.6, 0.08, 40, 7500], [1.25, -0.05, 0, 0]]],     // 깨끗한데 세게 치면 살짝 갈라진다
        ["eq", [["low", 140, 0.7, 1.5], ["peak", 350, 0.8, -1.5], ["peak", 1100, 0.9, 1.5], ["high", 3000, 0.7, 0.5]]],
        ["eq", [["hp", 75, 0.7], ["peak", 120, 1, 1], ["peak", 2200, 1.1, 1.5], ["lp", 6000, 0.7], ["lp", 8500, 0.6]]]
    ],
    fx: { delay: [625, 625, 0.28, 0.1, 4], verb: [0.24, 0.72, 0.5, 24] },
    score: guitarScore()
};

// ------------------------------------------------------------------
// 베이스: 줄 네 개(E A D G)를 손가락으로, 박마다 '둥 - 다' 하는 셋잇단 걸음
// ------------------------------------------------------------------
var BASS_OPEN = [28, 33, 38, 43];

function bassScore() {
    var s = [], rnd = D.makeRandom(777);
    // 같은 음을 낼 수 있는 줄 가운데 5프렛 근처를 고른다
    function note(t, midi, v, len) {
        var best = null;
        for (var i = 0; i < 4; i++) {
            var f = midi - BASS_OPEN[i];
            if (f < 0 || f > 12) continue;
            if (!best || Math.abs(f - 5) < Math.abs(best.f - 5)) best = { s: 6 - i, f: f };
        }
        s.push(N(t, best.s, best.f, v, { st: len, dt: (rnd() - 0.5) * 0.008 }));
    }
    // 마디마다 네 박의 음과, 다음 마디로 이어 주는 음(4박 끝)
    var bars = [
        [[33, 37, 40, 42], 39],     // A7   : A C# E F#  → D# → D
        [[38, 42, 45, 47], 46],     // D9   : D F# A B   → A# → A
        [[45, 43, 40, 37], 34],     // A7   : A G E C#   (내려오기)
        [[33, 37, 40, 42], 39],     // A7
        [[38, 42, 45, 47], 39],     // D9
        [[38, 42, 39, 42], 41],     // D9 | D#°
        [[40, 45, 43, 40], 41],     // A7/E : E A G E    → F → F#
        [[42, 40, 37, 34], 36],     // F#7  : F# E C# A# → C → B
        [[35, 38, 42, 45], 41],     // Bm7  : B D F# A   → F → E
        [[40, 44, 47, 49], 46],     // E9   : E G# B C#  → A# → A
        [[45, 40, 38, 42], 44],     // A7 | D9           → G# → A
        [[45, 43, 40, 35], 32]      // A7 | E7#9         → G# → A
    ];
    for (var bar = 0; bar < BARS; bar++) {
        var b = bars[bar % 12], lift = bar >= 12 ? 0.05 : 0;
        for (var beat = 0; beat < 4; beat++) {
            var m = b[0][beat];
            note(at(bar, beat, 0), m, 0.82 + lift, 0.6);
            var ghost = m, gv = 0.42;
            if (beat === 3) { ghost = b[1]; gv = 0.55; }
            if (bar % 12 === 11 && beat === 1) { ghost = 41; gv = 0.5; }  // F7#9 에 맞춰 F
            note(at(bar, beat, 2), ghost, gv + lift, 0.28);
        }
    }
    return s;
}

var BASS = {
    tempo: TEMPO, tail: 0, seed: 202,
    open: [28, 33, 38, 43, 48, 53],
    t60: [2.4, 0.22],
    pick: { at: 0.18, bright: 1100, click: 0.004 },
    coils: [[0.16, 1]],
    res: [1400, 0.9], aperture: 3500,
    amp: [
        ["comp", -18, 3, 10, 200],
        ["drive", [[1.4, 0.1, 25, 3000]]],
        ["eq", [["hp", 32, 0.7], ["low", 80, 0.7, 2.5], ["peak", 250, 0.9, -2], ["peak", 800, 1, 1.5], ["lp", 2600, 0.7]]]
    ],
    fx: {},
    score: bassScore()
};

// ------------------------------------------------------------------
// 드럼: 킥 · 스네어 · 림(크로스 스틱) · 하이햇 · 크래시를 소리 파형부터 직접 만든다
// ------------------------------------------------------------------
function drums() {
    var rnd = D.makeRandom(909);
    var kick = new Float32Array(LEN), snT = new Float32Array(LEN), snN = new Float32Array(LEN),
        rim = new Float32Array(LEN), hat = new Float32Array(LEN), cym = new Float32Array(LEN);
    var TAU = Math.PI * 2;
    function pos(beat) { return Math.round((beat * SPB + (rnd() - 0.5) * 0.008) * FS); }
    function hv(v) { return v * (1 + (rnd() - 0.5) * 0.12); }
    function noise() { return rnd() * 2 - 1; }

    function addKick(beat, v) {
        var n0 = pos(beat), L = Math.round(0.6 * FS), ph = 0;
        v = hv(v);
        for (var i = 0; i < L && n0 + i < LEN; i++) {
            var t = i / FS, f = 46 + 60 * Math.exp(-t / 0.025);
            ph += TAU * f / FS;
            kick[n0 + i] += v * Math.sin(ph) * Math.exp(-t / 0.3) * (1 - Math.exp(-t / 0.001));
            if (t < 0.006) kick[n0 + i] += v * 0.18 * noise() * Math.exp(-t / 0.0012);
        }
    }
    function addSnare(beat, v) {
        var n0 = pos(beat), L = Math.round(0.5 * FS);
        v = hv(v);
        for (var i = 0; i < L && n0 + i < LEN; i++) {
            var t = i / FS, a = 1 - Math.exp(-t / 0.0008);
            snT[n0 + i] += v * a * (Math.sin(TAU * 185 * t) * Math.exp(-t / 0.055) * 0.7 +
                                    Math.sin(TAU * 330 * t + 1) * Math.exp(-t / 0.03) * 0.35);
            snN[n0 + i] += v * a * noise() * (Math.exp(-t / 0.09) * 0.8 + Math.exp(-t / 0.012) * 0.6);
        }
    }
    function addRim(beat, v) {      // 스틱을 눕혀 테두리를 치는 '딱' 소리 (조용한 1절)
        var n0 = pos(beat), L = Math.round(0.12 * FS);
        v = hv(v);
        for (var i = 0; i < L && n0 + i < LEN; i++) {
            var t = i / FS;
            rim[n0 + i] += v * (Math.sin(TAU * 480 * t) * Math.exp(-t / 0.018) * 0.6 +
                                Math.sin(TAU * 1650 * t) * Math.exp(-t / 0.01) * 0.35 +
                                noise() * Math.exp(-t / 0.004) * 0.8) * (1 - Math.exp(-t / 0.0004));
        }
    }
    // 금속판 소리: 서로 배수가 아닌 네모파 여섯 개 + 잡음 (뒤에서 높은 소리만 남긴다)
    var METAL = [205.3, 304.4, 369.6, 522.7, 540, 800];
    function metal(buf, beat, v, decay, ratio, noiseMix) {
        var n0 = pos(beat), L = Math.round(decay * 7 * FS);
        var ph = METAL.map(function () { return rnd(); });
        v = hv(v);
        for (var i = 0; i < L && n0 + i < LEN; i++) {
            var t = i / FS, sq = 0;
            for (var k = 0; k < 6; k++) sq += ((METAL[k] * ratio * t + ph[k]) % 1) < 0.5 ? 1 : -1;
            buf[n0 + i] += v * Math.exp(-t / decay) * (1 - Math.exp(-t / 0.0005)) *
                           (sq / 6 * (1 - noiseMix) + noise() * noiseMix);
        }
    }

    for (var bar = 0; bar < BARS; bar++) {
        var second = bar >= 12, last = bar % 12 === 11;
        for (var beat = 0; beat < 4; beat++) {
            // 하이햇: 한 박에 셋 (첫째 세게, 셋째 중간, 둘째 약하게)
            [0.75, 0.32, 0.52].forEach(function (v, tr) {
                metal(hat, at(bar, beat, tr), v * (second ? 1.1 : 1), tr === 0 ? 0.055 : 0.035, 1.6, 0.45);
            });
        }
        // 킥: 1박, 2박 끝, 3박
        addKick(at(bar, 0), 0.95);
        addKick(at(bar, 1, 2), 0.42);
        addKick(at(bar, 2), 0.8);
        if (bar % 2 === 1) addKick(at(bar, 3, 2), 0.35);
        // 2·4박: 1절은 림, 2절은 스네어 (곡이 점점 커지게)
        [1, 3].forEach(function (beat) {
            if (last && beat === 3) return;           // 마지막 마디 4박은 필인
            if (second) addSnare(at(bar, beat), 0.85);
            else addRim(at(bar, beat), 0.85);
        });
        if (second) {                                  // 2절: 작게 섞는 고스트 노트
            addSnare(at(bar, 0, 2), 0.12);
            addSnare(at(bar, 2, 2), 0.16);
        }
        // 필인: 1절 끝은 2절을 향해 세게, 2절 끝은 다시 처음으로 부드럽게
        if (last && !second) {
            addSnare(at(bar, 3, 0), 0.5); addSnare(at(bar, 3, 1), 0.62); addSnare(at(bar, 3, 2), 0.78);
            addKick(at(bar, 3, 0), 0.6);
        }
        if (last && second) {
            addSnare(at(bar, 3, 0), 0.55); addSnare(at(bar, 3, 1), 0.4); addSnare(at(bar, 3, 2), 0.55);
        }
    }
    metal(cym, at(0, 0), 0.6, 1.1, 1.47, 0.6);        // 처음과 2절 시작에 심벌
    metal(cym, at(12, 0), 0.8, 1.3, 1.47, 0.6);

    D.eq(kick, [["peak", 60, 1, 2], ["peak", 400, 1, -4], ["lp", 4000, 0.7]], FS);
    D.eq(snT, [["hp", 100, 0.7]], FS);
    D.eq(snN, [["hp", 1500, 0.7], ["peak", 4500, 0.8, 3], ["lp", 10000, 0.7]], FS);
    D.eq(rim, [["hp", 300, 0.7], ["peak", 1800, 1, 3], ["lp", 7000, 0.7]], FS);
    D.eq(hat, [["hp", 7000, 0.7], ["hp", 7000, 0.7], ["peak", 10000, 1, 3], ["lp", 14000, 0.7]], FS);
    D.eq(cym, [["hp", 3500, 0.7], ["peak", 8000, 0.8, 2], ["lp", 14000, 0.7]], FS);

    // 북마다 가장 큰 소리를 맞춰 놓고 섞는다
    function peak(b) { var p = 0; for (var i = 0; i < b.length; i++) p = Math.max(p, Math.abs(b[i])); return p || 1; }
    var snare = new Float32Array(LEN), i;
    for (i = 0; i < LEN; i++) snare[i] = snT[i] + snN[i];
    var gK = 1 / peak(kick), gS = 0.75 / peak(snare), gR = 0.45 / peak(rim), gH = 0.2 / peak(hat), gC = 0.3 / peak(cym);
    var L = new Float32Array(LEN), R = new Float32Array(LEN), room = new Float32Array(LEN);
    for (i = 0; i < LEN; i++) {
        var mid = kick[i] * gK + snare[i] * gS + rim[i] * gR;
        L[i] = mid + hat[i] * gH * 0.75 + cym[i] * gC * 1.2;      // 하이햇은 오른쪽, 심벌은 왼쪽으로 조금
        R[i] = mid + hat[i] * gH * 1.25 + cym[i] * gC * 0.8;
        room[i] = snare[i] * gS + rim[i] * gR + hat[i] * gH * 0.5;
    }
    // 작은 방 울림
    var w = D.reverb(room, 0.45, 0.5, 8), dry = D.rmsOf(room);
    var k = 0.2 * dry / (Math.sqrt((D.rmsOf(w[0]) * D.rmsOf(w[0]) + D.rmsOf(w[1]) * D.rmsOf(w[1])) / 2) || 1);
    for (i = 0; i < LEN; i++) { L[i] += w[0][i] * k; R[i] += w[1][i] * k; }
    return { left: L, right: R };
}

// ------------------------------------------------------------------
// 섞기
// ------------------------------------------------------------------
// 귀가 느끼는 크기에 가깝게: 아주 낮은 소리는 빼고 높은 소리를 조금 더 쳐서 잰다
function loudness(st) {
    var x = new Float32Array(st.left.length);
    for (var i = 0; i < x.length; i++) x[i] = 0.5 * (st.left[i] + st.right[i]);
    D.eq(x, [["hp", 38, 0.5], ["high", 1500, 0.7, 4]], FS);
    return D.rmsOf(x);
}

function main() {
    var t0 = Date.now();
    var g = T.render(GUITAR, { raw: true, seconds: LOOP + TAIL });
    var b = T.render(BASS, { raw: true, seconds: LOOP + TAIL });
    var d = drums();
    console.log("만들기 " + ((Date.now() - t0) / 1000).toFixed(1) + "초");

    // 기타를 기준으로 베이스는 4dB, 드럼은 5dB 작게
    var lg = loudness(g), kb = Math.pow(10, -4 / 20) * lg / loudness(b), kd = Math.pow(10, -5 / 20) * lg / loudness(d);
    var Lf = new Float32Array(LEN), Rf = new Float32Array(LEN), i;
    for (i = 0; i < LEN; i++) {
        Lf[i] = g.left[i] + b.left[i] * kb + d.left[i] * kd;
        Rf[i] = g.right[i] + b.right[i] * kb + d.right[i] * kd;
    }

    // 한 바퀴(90초) 뒤로 넘친 여운을 맨 앞에 겹친다 → 돌아와도 앞 바퀴의 울림이 이어진다
    var n = Math.round(LOOP * FS), L = Lf.slice(0, n), R = Rf.slice(0, n);
    for (i = n; i < LEN; i++) { L[i - n] += Lf[i]; R[i - n] += Rf[i]; }

    // 크기 맞춤과 리미터도 앞뒤가 이어진 상태로 계산한다 (2초씩 덧대고 가운데만 쓴다)
    var P2 = 2 * FS, PL = new Float32Array(n + 2 * P2), PR = new Float32Array(n + 2 * P2);
    for (i = 0; i < n + 2 * P2; i++) {
        var j = ((i - P2) % n + n) % n;
        PL[i] = L[j]; PR[i] = R[j];
    }
    D.master(PL, PR, true);
    L = PL.slice(P2, P2 + n); R = PR.slice(P2, P2 + n);

    // 파일: [끝 1초][한 바퀴][처음 1초]
    var pad = PAD * FS, total = n + 2 * pad, outL = new Float32Array(total), outR = new Float32Array(total);
    for (i = 0; i < total; i++) {
        var k = ((i - pad) % n + n) % n;
        outL[i] = L[k]; outR[i] = R[k];
    }

    // 확인용 숫자
    var bad = 0, pk = 0, sq = 0;
    for (i = 0; i < n; i++) {
        if (!isFinite(L[i]) || !isFinite(R[i])) bad++;
        pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
        sq += L[i] * L[i] + R[i] * R[i];
    }
    var jumps = [];
    for (i = 1; i < n; i++) jumps.push(Math.abs(L[i] - L[i - 1]));
    jumps.sort(function (a, b) { return a - b; });
    console.log("길이 " + LOOP.toFixed(2) + "초, 최고 " + pk.toFixed(3) + ", 평균(RMS) " + Math.sqrt(sq / (2 * n)).toFixed(3) +
        ", 잘못된 값 " + bad + "개");
    console.log("이음매 한 칸 변화 " + Math.abs(L[0] - L[n - 1]).toFixed(4) + " (곡 안 99.9% 는 " +
        jumps[Math.floor(jumps.length * 0.999)].toFixed(4) + " 이하)");
    console.log("섞은 비율: 베이스 x" + kb.toFixed(2) + ", 드럼 x" + kd.toFixed(2));

    var wav = path.join(os.tmpdir(), "guitar-gallery-bgm.wav");
    writeWav(wav, outL, outR);
    var out = path.join(__dirname, "..", "audio", "bgm.mp3");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    var ff = process.env.FFMPEG || "ffmpeg";
    var r = spawnSync(ff, ["-y", "-hide_banner", "-loglevel", "error", "-i", wav,
        "-c:a", "libmp3lame", "-b:a", "128k", "-metadata", "title=Guitar Gallery BGM", out]);
    if (r.error || r.status !== 0) {
        console.log("ffmpeg 를 찾지 못했거나 실패했습니다. WAV 는 여기 있습니다: " + wav);
        if (r.stderr) console.log(String(r.stderr));
        process.exit(1);
    }
    fs.unlinkSync(wav);
    console.log("저장: " + out + " (" + (fs.statSync(out).size / 1024 / 1024).toFixed(2) + "MB)");
}

// 16비트 WAV (작은 잡음을 섞어 조용한 부분이 거칠어지지 않게)
function writeWav(file, L, R) {
    var n = L.length, buf = Buffer.alloc(44 + n * 4), rnd = D.makeRandom(1);
    buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write("WAVE", 8);
    buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
    buf.writeUInt32LE(FS, 24); buf.writeUInt32LE(FS * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
    buf.write("data", 36); buf.writeUInt32LE(n * 4, 40);
    for (var i = 0; i < n; i++) {
        var l = Math.round(L[i] * 32767 + rnd() - rnd()), r = Math.round(R[i] * 32767 + rnd() - rnd());
        buf.writeInt16LE(Math.max(-32768, Math.min(32767, l)), 44 + i * 4);
        buf.writeInt16LE(Math.max(-32768, Math.min(32767, r)), 46 + i * 4);
    }
    fs.writeFileSync(file, buf);
}

// 다른 스크립트에서 악기별로 꺼내 들어 볼 수 있게 내보낸다
if (require.main === module) main();
else module.exports = { GUITAR: GUITAR, BASS: BASS, drums: drums, LOOP: LOOP, TAIL: TAIL };
