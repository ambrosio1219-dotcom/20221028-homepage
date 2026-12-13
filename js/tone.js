// 기타 소리: 녹음 파일 없이 브라우저가 직접 계산해서 만든다.
// 줄의 떨림 → 픽업 → 앰프 → 스피커 통 → 이펙터(리버브·딜레이) 순서로 실제 기타가 소리 나는 길을 따라간다.
// 기타마다 다른 것: 픽업의 위치와 종류, 줄이 울리는 시간, 줄을 치는 자리, 앰프와 이펙터, 연주하는 가락.
(function (root) {
    "use strict";

    var FS = 44100;                          // 1초에 계산하는 점의 수
    var OPEN = [40, 45, 50, 55, 59, 64];     // 6번 줄(가장 굵은 미)부터 1번 줄(가장 가는 미)까지 개방현 음 (MIDI 번호)
    var BASS_OPEN = [23, 28, 33, 38, 43, 48];  // 베이스: 낮은 B, E, A, D, G, (높은 C) — 기타보다 한 옥타브 낮다

    function hz(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

    // 매번 같은 소리가 나도록 정해진 순서로 나오는 난수
    function makeRandom(seed) {
        var s = seed >>> 0;
        return function () {
            s = (s + 0x6D2B79F5) >>> 0;
            var t = s;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // ------------------------------------------------------------------
    // 필터 (음역별로 소리를 키우거나 깎는다)
    // ------------------------------------------------------------------
    // 종류: lp 높은 소리 깎기, hp 낮은 소리 깎기, bp 한 음역만 남기기, peak 한 음역 올리기/내리기,
    //       low 낮은 쪽 통째로 올리기/내리기, high 높은 쪽 통째로 올리기/내리기
    function Biquad(type, freq, q, gainDb, fs) {
        var w = 2 * Math.PI * freq / fs, cs = Math.cos(w), sn = Math.sin(w);
        var A = Math.pow(10, (gainDb || 0) / 40), al = sn / (2 * q), sq = 2 * Math.sqrt(A) * al;
        var b0, b1, b2, a0, a1, a2;
        if (type === "lp") {
            b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al;
        } else if (type === "hp") {
            b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al;
        } else if (type === "bp") {
            b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al;
        } else if (type === "peak") {
            b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A;
        } else if (type === "low") {
            b0 = A * ((A + 1) - (A - 1) * cs + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cs);
            b2 = A * ((A + 1) - (A - 1) * cs - sq); a0 = (A + 1) + (A - 1) * cs + sq;
            a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sq;
        } else {    // high
            b0 = A * ((A + 1) + (A - 1) * cs + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cs);
            b2 = A * ((A + 1) + (A - 1) * cs - sq); a0 = (A + 1) - (A - 1) * cs + sq;
            a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sq;
        }
        this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
        this.z1 = 0; this.z2 = 0;
    }

    Biquad.prototype.run = function (buf) {
        var b0 = this.b0, b1 = this.b1, b2 = this.b2, a1 = this.a1, a2 = this.a2, z1 = this.z1, z2 = this.z2;
        for (var i = 0; i < buf.length; i++) {
            var x = buf[i], y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            buf[i] = y;
        }
        this.z1 = z1; this.z2 = z2;
    };

    // ["peak", 500, 0.8, -6] 같은 목록을 차례로 건다
    function eq(buf, list, fs) {
        for (var i = 0; i < list.length; i++) {
            var f = list[i];
            new Biquad(f[0], f[1], f[2], f[3], fs).run(buf);
        }
    }

    function onePoleLP(buf, freq, fs) {
        var a = 1 - Math.exp(-2 * Math.PI * freq / fs), y = 0;
        for (var i = 0; i < buf.length; i++) { y += a * (buf[i] - y); buf[i] = y; }
    }

    function onePoleHP(buf, freq, fs) {
        var a = 1 - Math.exp(-2 * Math.PI * freq / fs), y = 0;
        for (var i = 0; i < buf.length; i++) { y += a * (buf[i] - y); buf[i] -= y; }
    }

    function peakOf(buf) {
        var p = 0;
        for (var i = 0; i < buf.length; i++) { var a = Math.abs(buf[i]); if (a > p) p = a; }
        return p;
    }

    function rmsOf(buf) {
        var s = 0;
        for (var i = 0; i < buf.length; i++) s += buf[i] * buf[i];
        return Math.sqrt(s / buf.length);
    }

    function normalize(buf, to) {
        var p = peakOf(buf);
        if (p > 0) { var k = to / p; for (var i = 0; i < buf.length; i++) buf[i] *= k; }
    }

    // ------------------------------------------------------------------
    // 1. 줄의 떨림 (카플러스-스트롱 방식)
    //    한 주기 길이만큼의 기억 칸을 빙글빙글 돌리면서, 돌 때마다 조금씩 작아지고(울림이 줄고)
    //    높은 소리부터 먼저 사라지게(줄이 둔해지게) 하면 튕긴 줄 소리가 된다.
    // ------------------------------------------------------------------

    // 낮은 소리와 높은 소리(3kHz)가 1/1000로 줄어드는 시간(T60)을 주면,
    // 한 바퀴마다 곱할 값(g)과 높은 소리를 깎는 정도(b)를 구한다.
    function lossFor(f0, t60lo, t60hi) {
        var glo = Math.pow(0.001, 1 / (f0 * t60lo));
        var ghi = Math.pow(0.001, 1 / (f0 * t60hi));
        var r = Math.min(ghi / glo, 0.99999);
        var c = Math.cos(2 * Math.PI * 3000 / FS);
        var A = 1 - r * r, B = 1 - r * r * c;
        var b = (B - Math.sqrt(Math.max(B * B - A * A, 0))) / A;
        return { g: glo, b: Math.min(Math.max(b, 0), 0.95) };
    }

    // 높은 소리를 깎는 필터가 늦추는 만큼 줄 길이에서 빼야 음이 정확히 맞는다
    function filterDelay(b, f) {
        var w = 2 * Math.PI * f / FS;
        return Math.atan2(b * Math.sin(w), 1 - b * Math.cos(w)) / w;
    }

    // 피크가 줄을 칠 때 줄에 들어가는 모양: 거친 떨림(잡음)을 피크의 단단함만큼 다듬고,
    // 친 자리의 배수가 되는 성분은 지운다 (줄 가운데를 치면 짝수 배음이 사라지는 것과 같은 원리)
    function excitation(n, pickDelay, bright, rnd) {
        var e = new Float32Array(n), i, pass;
        for (i = 0; i < n; i++) e[i] = rnd() * 2 - 1;
        var a = 1 - Math.exp(-2 * Math.PI * bright / FS);
        for (pass = 0; pass < 2; pass++) {
            var y = e[n - 1];
            for (i = 0; i < n; i++) { y += a * (e[i] - y); e[i] = y; }
        }
        var d = Math.max(1, Math.min(n - 1, Math.round(pickDelay)));
        var out = new Float32Array(n), mean = 0;
        for (i = 0; i < n; i++) { out[i] = e[i] - e[(i - d + n) % n]; mean += out[i]; }
        mean /= n;
        // 피크가 줄을 밀었다 놓는 짧은 시간(약 0.6ms)만큼 시작과 끝을 부드럽게 해 '틱' 하고 튀지 않게 한다
        var taper = Math.max(2, Math.min(Math.round(0.0006 * FS), Math.floor(n / 8)));
        for (i = 0; i < taper; i++) {
            var wgt = 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / taper);
            out[i] = (out[i] - mean) * wgt;
            out[n - 1 - i] = (out[n - 1 - i] - mean) * wgt;
        }
        for (i = taper; i < n - taper; i++) out[i] -= mean;
        var p = 0;
        for (i = 0; i < n; i++) if (Math.abs(out[i]) > p) p = Math.abs(out[i]);
        for (i = 0; i < n; i++) out[i] /= p;
        return out;
    }

    // 한 음의 높이(반음 단위)가 시간에 따라 어떻게 바뀌는지: 벤딩, 비브라토, 피크로 칠 때 잠깐 높아지는 음
    function pitchOffset(note, t) {
        var dt = t - note.t, off = 0, i;
        if (note.bend) {
            var cur = 0;
            for (i = 0; i < note.bend.length; i++) {
                var bd = note.bend[i];
                if (dt <= bd[0]) break;
                var u = Math.min(1, (dt - bd[0]) / bd[1]);
                u = u * u * (3 - 2 * u);
                cur = cur + (bd[2] - cur) * u;
                if (u < 1) break;
            }
            off += cur;
        }
        if (note.vib && dt > note.vib[0]) {
            var vt = dt - note.vib[0];
            var depth = note.vib[2] * Math.min(1, vt / 0.45);
            // 밀어 올린 음은 아래로, 그냥 누른 음은 위로 흔든다 (손가락이 줄을 미는 방향)
            var sign = note.bend ? -1 : 1;
            off += sign * depth * (0.5 - 0.5 * Math.cos(2 * Math.PI * note.vib[1] * vt));
        }
        if (note.glide) off += note.glide * Math.exp(-dt / 0.05);
        return off;
    }

    // 트레몰로 암: 모든 줄의 음이 함께 출렁인다
    function whammyOffset(w, t) {
        if (!w || t < w[0]) return 0;
        var dt = t - w[0];
        if (dt > w[1]) return 0;
        var env = Math.min(1, dt / 0.3, (w[1] - dt) / 0.5);
        return -w[2] * env * (0.5 - 0.5 * Math.cos(2 * Math.PI * w[3] * dt));
    }

    // 줄 하나를 처음부터 끝까지 계산해서 픽업 신호(out)에 더한다
    function renderString(si, events, V, out, rnd) {
        var f0 = hz((V.open || OPEN)[si]);      // open: 베이스처럼 줄 음이 다른 악기
        var SIZE = 4096, mask = SIZE - 1, buf = new Float32Array(SIZE), w = 0;
        var nCoil = V.coils.length, cd = [], cw = [], c;
        // 픽업은 브리지에서 일정한 거리에 붙어 있으므로, 브리지에 부딪혀 되돌아오는 시간은 어느 프렛을 눌러도 같다
        for (c = 0; c < nCoil; c++) { cd.push(V.coils[c][0] * FS / f0); cw.push(V.coils[c][1]); }
        var pickDelay = V.pick.at * FS / f0;

        var note = null, D = FS / f0, g = 0, b = 0, lp = 0, quiet = 0, ev = 0;
        var total = out.length, BLK = 32;

        function setLoss(f, kind) {
            var t60lo = V.t60[0] * Math.pow(82.4 / f, 0.45), t60hi = V.t60[1];
            if (kind === "pm") { t60lo = 0.12; t60hi = 0.03; }        // 팜 뮤트: 손날로 눌러 금방 멎는다
            if (kind === "x") { t60lo = 0.03; t60hi = 0.012; }        // 죽은 음: 음 없이 '칙' 소리만
            if (kind === "stop") { t60lo = 0.05; t60hi = 0.02; }      // 손으로 줄을 막았을 때
            var L = lossFor(f, t60lo, t60hi);
            g = L.g; b = L.b;
        }

        function start(e) {
            var f = f0 * Math.pow(2, e.f / 12);
            if (e.h && note) {
                // 해머링·풀링: 새로 치지 않고 누르는 자리만 바꾼다. 손가락이 부딪히는 작은 소리만 더한다.
                note = e;
                setLoss(f, "");
                var nh = Math.ceil(FS / f) + 3, eh = excitation(nh, pickDelay, V.pick.bright * 0.6, rnd);
                for (var j = 0; j < nh; j++) buf[(w - nh + j) & mask] += eh[j] * e.v * 0.22;
                return;
            }
            note = e;
            setLoss(f, e.pm ? "pm" : (e.x ? "x" : ""));
            D = FS / f - filterDelay(b, f);
            var bright = V.pick.bright * (0.55 + 0.6 * e.v) * (e.pm ? 0.45 : 1) * (e.snap ? 1.7 : 1) * (e.x ? 1.8 : 1);
            var n = Math.ceil(D) + 3, ex = excitation(n, pickDelay, bright, rnd);
            var amp = e.v * (e.x ? 0.35 : 1);
            // 피크가 다시 닿으면 앞의 떨림은 대부분 멎는다
            for (var k = 0; k < n; k++) {
                var idx = (w - n + k) & mask;
                buf[idx] = buf[idx] * 0.12 + ex[k] * amp;
            }
            // 피크가 줄을 긁는 짧은 '틱' 소리
            var clickLen = Math.round(0.003 * FS), prev = 0, s0 = e.n;
            var clickAmp = V.pick.click * e.v * (e.snap ? 2 : 1) * (e.x ? 2 : 1);
            for (var q = 0; q < clickLen && s0 + q < total; q++) {
                var nz = (rnd() * 2 - 1) * Math.exp(-q / (0.0006 * FS));
                out[s0 + q] += (nz - prev) * clickAmp;
                prev = nz;
            }
            quiet = 0;
        }

        for (var blk = 0; blk < total; blk += BLK) {
            while (ev < events.length && events[ev].n < blk + BLK) {
                var e = events[ev++];
                if (e.stop) {
                    if (note === e.of) setLoss(f0 * Math.pow(2, note.f / 12), "stop");
                } else {
                    start(e);
                }
            }
            if (!note) continue;

            // 이 구간 끝에서의 음높이로 줄 길이를 정하고, 구간 안에서는 부드럽게 이어 준다
            var tEnd = (blk + BLK) / FS;
            var semis = note.f + pitchOffset(note, tEnd) + whammyOffset(V.whammyS, tEnd);
            var f = f0 * Math.pow(2, semis / 12);
            var dD = (FS / f - filterDelay(b, f) - D) / BLK;
            var end = Math.min(blk + BLK, total), peak = 0;

            for (var i = blk; i < end; i++) {
                D += dD;
                var pos = w - D, ip = Math.floor(pos), d = pos - ip;
                var xm1 = buf[(ip - 1) & mask], x0 = buf[ip & mask], x1 = buf[(ip + 1) & mask], x2 = buf[(ip + 2) & mask];
                // 칸과 칸 사이 값을 3차 곡선으로 읽어서 음을 반음보다 훨씬 잘게 맞춘다
                var dm1 = d - 1, dm2 = d - 2, dp1 = d + 1;
                var r = -d * dm1 * dm2 / 6 * xm1 + dp1 * dm1 * dm2 / 2 * x0
                        - dp1 * d * dm2 / 2 * x1 + dp1 * d * dm1 / 6 * x2;
                lp = (1 - b) * r + b * lp;
                var y = g * lp;
                buf[w & mask] = y;

                // 2. 픽업: 픽업 자리의 떨림 = 지금 오는 파 - 브리지에 부딪혀 뒤집혀 돌아온 파
                //    픽업이 브리지에 가까울수록 낮은 소리가 약하고 쨍하다. 험버커는 코일 두 개의 평균이라 더 둥글다.
                var pk = 0;
                for (c = 0; c < nCoil; c++) {
                    var p2 = w - cd[c], i2 = Math.floor(p2), f2 = p2 - i2;
                    pk += cw[c] * (y - (buf[i2 & mask] * (1 - f2) + buf[(i2 + 1) & mask] * f2));
                }
                out[i] += pk;
                w++;
                if (y > peak) peak = y; else if (-y > peak) peak = -y;
            }

            // 다 멎은 줄은 다음 음이 올 때까지 계산을 쉰다
            if (peak < 2e-5) {
                quiet += BLK;
                if (quiet > D * 2) { note = null; buf.fill(0); lp = 0; }
            } else {
                quiet = 0;
            }
        }
    }

    // ------------------------------------------------------------------
    // 3. 앰프 (찌그러짐과 음색)
    // ------------------------------------------------------------------

    // 두 배로 촘촘하게 늘렸다 줄이는 필터. 찌그러뜨릴 때 생기는 '지글거리는 잡음'을 줄인다.
    var HB = (function () {
        var K = 15, h = [];
        for (var t = -K; t <= K; t++) {
            var x = t / 2, s = t === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
            var win = 0.42 + 0.5 * Math.cos(Math.PI * t / (K + 1)) + 0.08 * Math.cos(2 * Math.PI * t / (K + 1));
            h.push(0.5 * s * win);
        }
        return { K: K, h: h };
    })();

    function up2(x) {
        var n = x.length, y = new Float32Array(n * 2), K = HB.K, h = HB.h;
        for (var i = 0; i < n; i++) {
            y[2 * i] = x[i];
            var s = 0;
            for (var m = -(K - 1) / 2; m <= (K + 1) / 2; m++) {
                var tap = 2 * m - 1, j = i - m + 1;
                if (j >= 0 && j < n) s += 2 * h[K + tap] * x[j];
            }
            y[2 * i + 1] = s;
        }
        return y;
    }

    function down2(y) {
        var n = y.length >> 1, x = new Float32Array(n), K = HB.K, h = HB.h, L = y.length;
        for (var i = 0; i < n; i++) {
            var s = h[K] * y[2 * i];
            for (var t = 1; t <= K; t += 2) {
                var a = 2 * i - t, c = 2 * i + t;
                if (a >= 0) s += h[K + t] * y[a];
                if (c < L) s += h[K - t] * y[c];
            }
            x[i] = s;
        }
        return x;
    }

    // 진공관처럼 부드럽게 눌러 찌그러뜨린다. bias 가 있으면 위아래가 달라져 따뜻한 짝수 배음이 생긴다.
    // (앞뒤 두 점 사이를 적분한 평균으로 계산해 날카로운 잡음을 한 번 더 줄인다)
    function logcosh(u) { var a = Math.abs(u); return a + Math.log1p(Math.exp(-2 * a)) - Math.LN2; }

    function clip(buf, gain, bias) {
        var c = Math.tanh(bias), pu = bias, pF = logcosh(bias);
        for (var i = 0; i < buf.length; i++) {
            var u = gain * buf[i] + bias, du = u - pu, F = logcosh(u);
            var y = Math.abs(du) < 1e-6 ? Math.tanh(0.5 * (u + pu)) : (F - pF) / du;
            buf[i] = y - c;
            pu = u; pF = F;
        }
    }

    // stages: [[세기, 비대칭, 앞 저역 깎기(Hz), 뒤 고역 깎기(Hz)], ...] 진공관 단을 차례로 지난다
    function drive(x, stages) {
        var y = up2(x), fs2 = FS * 2;
        for (var i = 0; i < stages.length; i++) {
            var s = stages[i];
            if (s[2]) onePoleHP(y, s[2], fs2);
            clip(y, s[0], s[1]);
            if (s[3]) new Biquad("lp", s[3], 0.7, 0, fs2).run(y);
        }
        return down2(y);
    }

    // 컴프레서: 큰 소리를 눌러 작은 소리와 고르게 만든다 (끝에 다시 키운다)
    function compress(x, thrDb, ratio, attMs, relMs) {
        var aA = Math.exp(-1 / (attMs * 0.001 * FS)), aR = Math.exp(-1 / (relMs * 0.001 * FS)), env = 0;
        for (var i = 0; i < x.length; i++) {
            var a = Math.abs(x[i]);
            env = a > env ? aA * env + (1 - aA) * a : aR * env + (1 - aR) * a;
            var over = 20 * Math.log10(env + 1e-9) - thrDb;
            if (over > 0) x[i] *= Math.pow(10, over * (1 / ratio - 1) / 20);
        }
        normalize(x, 1);
    }

    // 게이트: 연주하지 않는 틈의 작은 소리를 닫아 '둥둥' 끊어 치는 소리를 또렷하게 한다
    function gate(x, thrDb) {
        var thr = Math.pow(10, thrDb / 20), env = 0, gn = 0;
        var aA = Math.exp(-1 / (0.0005 * FS)), aR = Math.exp(-1 / (0.03 * FS));
        var gO = Math.exp(-1 / (0.001 * FS)), gC = Math.exp(-1 / (0.04 * FS));
        for (var i = 0; i < x.length; i++) {
            var a = Math.abs(x[i]);
            env = a > env ? aA * env + (1 - aA) * a : aR * env + (1 - aR) * a;
            var target = env > thr ? 1 : 0;
            gn = target > gn ? gO * gn + (1 - gO) * target : gC * gn + (1 - gC) * target;
            x[i] *= gn;
        }
    }

    // 세미할로우 몸통: 비어 있는 양옆의 공기와 얇은 윗판이 몇몇 음역에서 함께 울린다
    function body(x, modes) {
        var src = Float32Array.from(x);
        for (var i = 0; i < modes.length; i++) {
            var m = modes[i], part = Float32Array.from(src);
            new Biquad("bp", m[0], m[1], 0, FS).run(part);
            for (var j = 0; j < x.length; j++) x[j] += part[j] * m[2];
        }
    }

    // ------------------------------------------------------------------
    // 5. 이펙터 (왼쪽·오른쪽 소리를 따로 만든다)
    // ------------------------------------------------------------------

    // 스프링 리버브: 펜더 앰프 안에 든 용수철. 높은 소리와 낮은 소리가 용수철을 지나는 빠르기가 달라
    // 메아리마다 '쀼웅' 하고 미끄러지는 특유의 울림이 생긴다.
    function spring(x) {
        var outs = [];
        var tanks = [[0.58, 6, 52, 0.041, 0.83], [0.62, 6, 48, 0.047, 0.81]];   // 계수, 늘임, 단 수, 되먹임 시간, 되먹임 양
        for (var s = 0; s < 2; s++) {
            var a = tanks[s][0], K = tanks[s][1], M = tanks[s][2], fb = tanks[s][4];
            var st = new Float32Array(M * K), idx = 0;
            var LD = Math.round(tanks[s][3] * FS), loop = new Float32Array(LD), li = 0, llp = 0;
            var la = 1 - Math.exp(-2 * Math.PI * 3800 / FS);
            var y = new Float32Array(x.length);
            for (var i = 0; i < x.length; i++) {
                var v = x[i] * 0.5 + fb * llp;
                for (var m = 0, base = 0; m < M; m++, base += K) {
                    var old = st[base + idx], nv = v - a * old;
                    st[base + idx] = nv;
                    v = a * nv + old;
                }
                idx = idx + 1 === K ? 0 : idx + 1;
                var dl = loop[li];
                loop[li] = v;
                li = li + 1 === LD ? 0 : li + 1;
                llp += la * (dl - llp);
                y[i] = v;
            }
            eq(y, [["hp", 180, 0.7], ["lp", 3800, 0.8]], FS);
            outs.push(y);
        }
        return outs;
    }

    // 프리버브: 방이나 홀의 울림
    function reverb(x, room, damp, preMs) {
        var scale = FS / 44100, pre = Math.round(preMs * 0.001 * FS);
        var inp = new Float32Array(x.length);
        for (var i = pre; i < x.length; i++) inp[i] = x[i - pre];
        eq(inp, [["hp", 160, 0.7], ["lp", 6000, 0.7]], FS);
        var CT = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], AT = [556, 441, 341, 225];
        var fb = room * 0.28 + 0.7, d1 = damp * 0.4, d2 = 1 - d1;
        var res = [];
        for (var ch = 0; ch < 2; ch++) {
            var spread = ch * 23, out = new Float32Array(x.length), k, n;
            var combs = CT.map(function (c) { return { b: new Float32Array(Math.round((c + spread) * scale)), i: 0, s: 0 }; });
            var alls = AT.map(function (c) { return { b: new Float32Array(Math.round((c + spread) * scale)), i: 0 }; });
            for (n = 0; n < x.length; n++) {
                var v = inp[n] * 0.03, sum = 0;
                for (k = 0; k < 8; k++) {
                    var cb = combs[k], o = cb.b[cb.i];
                    cb.s = o * d2 + cb.s * d1;
                    cb.b[cb.i] = v + cb.s * fb;
                    if (++cb.i === cb.b.length) cb.i = 0;
                    sum += o;
                }
                for (k = 0; k < 4; k++) {
                    var ab = alls[k], bo = ab.b[ab.i];
                    ab.b[ab.i] = sum + bo * 0.5;
                    if (++ab.i === ab.b.length) ab.i = 0;
                    sum = bo - sum;
                }
                out[n] = sum;
            }
            res.push(out);
        }
        return res;
    }

    // 짧은 메아리 (슬랩백) 또는 왼쪽·오른쪽을 오가는 메아리 (핑퐁 딜레이)
    function echo(x, msL, msR, fb, lpHz, cross, duck) {
        var nL = Math.round(msL * 0.001 * FS), nR = Math.round(msR * 0.001 * FS);
        var bL = new Float32Array(nL), bR = new Float32Array(nR), iL = 0, iR = 0;
        var la = 1 - Math.exp(-2 * Math.PI * lpHz / FS), sL = 0, sR = 0, hL = 0, hR = 0;
        var ha = 1 - Math.exp(-2 * Math.PI * 250 / FS);
        var L = new Float32Array(x.length), R = new Float32Array(x.length);
        var env = 0, aA = Math.exp(-1 / (0.005 * FS)), aR = Math.exp(-1 / (0.3 * FS));
        for (var i = 0; i < x.length; i++) {
            var dL = bL[iL], dR = bR[iR];
            var inL = cross ? x[i] + fb * dR : x[i] + fb * dL;
            var inR = cross ? fb * dL : x[i] + fb * dR;
            // 메아리는 갈수록 어둡고 얇아진다 (테이프·아날로그 딜레이처럼)
            sL += la * (inL - sL); hL += ha * (sL - hL);
            sR += la * (inR - sR); hR += ha * (sR - hR);
            bL[iL] = sL - hL; bR[iR] = sR - hR;
            if (++iL === nL) iL = 0;
            if (++iR === nR) iR = 0;
            var k = 1;
            if (duck) {     // 연주하는 동안은 메아리를 줄였다가, 음이 끝나면 살린다
                var a = Math.abs(x[i]);
                env = a > env ? aA * env + (1 - aA) * a : aR * env + (1 - aR) * a;
                k = 1 / (1 + duck * env);
            }
            L[i] = dL * k; R[i] = dR * k;
        }
        return [L, R];
    }

    // 마지막 단: 기타끼리 소리 크기를 맞추고, 튀는 순간만 살짝 눌러 찢어지지 않게 한다
    function master(L, R, loop) {
        var n = L.length, blk = 2048, rmsList = [], i, j;
        for (i = 0; i + blk <= n; i += blk) {
            var s = 0;
            for (j = i; j < i + blk; j++) s += L[j] * L[j] + R[j] * R[j];
            rmsList.push(Math.sqrt(s / (2 * blk)));
        }
        var top = Math.max.apply(null, rmsList), acc = 0, cnt = 0;
        rmsList.forEach(function (r) { if (r > top * 0.1) { acc += r * r; cnt++; } });
        var rms = Math.sqrt(acc / Math.max(cnt, 1)), k = 0.12 / (rms || 1);
        var ceil = 0.89, need = new Float32Array(n);
        for (i = 0; i < n; i++) {
            L[i] *= k; R[i] *= k;
            var p = Math.max(Math.abs(L[i]), Math.abs(R[i]));
            need[i] = p > ceil ? ceil / p : 1;
        }
        // 미리 보고 천천히 줄였다가(5ms) 천천히 되돌린다(150ms)
        var down = 1 / (0.005 * FS), upStep = 1 / (0.15 * FS);
        for (i = n - 2; i >= 0; i--) need[i] = Math.min(need[i], need[i + 1] + down);
        var gcur = 1;
        for (i = 0; i < n; i++) {
            gcur = Math.min(need[i], gcur + upStep);
            L[i] *= gcur; R[i] *= gcur;
        }
        // 끝을 살짝 줄여 뚝 끊기지 않게 (되풀이하는 배경 음악은 끝이 처음과 이어지므로 줄이지 않는다)
        if (loop) return;
        var fade = Math.round(0.25 * FS);
        for (i = 0; i < fade; i++) { var f = i / fade; L[n - 1 - i] *= f; R[n - 1 - i] *= f; }
    }

    // ------------------------------------------------------------------
    // 기타별 설정과 연주할 가락
    // ------------------------------------------------------------------
    // 악보 한 칸: [박, 줄 번호(6=가장 굵은 줄 … 1=가장 가는 줄), 프렛, 세기(0~1), 꾸밈]
    // 꾸밈: h 해머링·풀링(새로 치지 않고 음만 바꿈), pm 팜 뮤트, x 죽은 음, snap 손가락으로 튕기기,
    //       st 몇 박 뒤에 손으로 막기, b [[시작 박, 걸리는 박, 반음]] 벤딩, vib [시작 박, 빠르기(Hz), 깊이(반음)] 비브라토,
    //       dt 몇 초 늦게 (화음을 긁을 때 줄마다 조금씩 늦는다)
    function N(beat, str, fret, vel, opt) {
        var e = { beat: beat, s: 6 - str, f: fret, v: vel };
        if (opt) for (var k in opt) e[k] = opt[k];
        return e;
    }

    // 화음: frets 는 6번 줄부터 1번 줄 순서 (null 은 치지 않는 줄). spread 초 간격으로 위에서 아래로 긁는다.
    function chord(beat, frets, vel, spread, opt) {
        var list = [], k = 0;
        for (var i = 0; i < frets.length; i++) {
            if (frets[i] === null || frets[i] === undefined) continue;
            var o = { dt: k * spread };
            if (opt) for (var key in opt) o[key] = opt[key];
            list.push(N(beat, 6 - i, frets[i], vel * (1 - k * 0.03), o));
            k++;
        }
        return list;
    }

    var VOICES = {
        // 스트라토캐스터: 브리지+미들 픽업(4번 자리)의 '꽥' 하는 속 빈 소리, 펜더 클린 앰프, 스프링 리버브, 트레몰로 암
        strat: {
            tempo: 100, tail: 3.4, seed: 11,
            t60: [4.6, 0.8],
            pick: { at: 0.16, bright: 4600, click: 0.04 },
            coils: [[0.063, 0.5], [0.16, 0.5]],          // 브리지 코일 + 미들 코일을 나란히 연결
            res: [6200, 1.0], aperture: 11000,           // 두 코일을 나란히 이으면 공진이 높아져 유리처럼 맑다
            amp: [
                ["comp", -20, 3, 6, 150],
                ["drive", [[1.15, 0.06, 30, 0]]],
                ["eq", [["low", 110, 0.7, 2], ["peak", 500, 0.7, -5], ["high", 3200, 0.7, 3]]],
                ["eq", [["hp", 75, 0.7], ["peak", 120, 1.1, 1.5], ["peak", 2400, 1.2, 2], ["lp", 7200, 0.7], ["lp", 9500, 0.6]]]
            ],
            fx: { spring: 0.28 },
            whammy: [11, 2.6, 0.28, 5.6],
            score: [].concat(
                // E 화음을 한 줄씩
                N(0, 6, 0, 0.8), N(0.5, 4, 2, 0.6), N(1, 3, 1, 0.6), N(1.5, 2, 0, 0.62),
                N(2, 1, 0, 0.66), N(2.5, 2, 0, 0.55), N(3, 3, 1, 0.56), N(3.5, 2, 2, 0.58),
                // A add9, 중간에 해머링
                N(4, 5, 0, 0.8), N(4.5, 4, 2, 0.6), N(5, 3, 2, 0.6), N(5.25, 3, 4, 0.6, { h: 1 }),
                N(5.5, 2, 2, 0.62), N(6, 1, 0, 0.66), N(6.5, 2, 2, 0.55), N(7, 3, 4, 0.55), N(7.5, 1, 2, 0.56),
                // B 위에서 두 줄을 겹쳐 꾸민다
                N(8, 5, 2, 0.75), N(8, 3, 4, 0.6, { dt: 0.012 }), N(8, 2, 4, 0.6, { dt: 0.02 }),
                N(8.5, 2, 5, 0.6, { h: 1 }), N(9, 2, 4, 0.55, { h: 1 }), N(9.5, 1, 2, 0.6),
                // 마지막 E 화음을 긁고 트레몰로 암으로 출렁이게
                chord(10, [0, 2, 2, 1, 0, 0], 0.82, 0.014)
            )
        },

        // 텔레캐스터: 브리지 바로 옆 픽업의 '깡' 하는 트왱, 컴프레서, 살짝 찌그러지는 펜더 앰프, 슬랩백 에코
        tele: {
            tempo: 104, tail: 2.8, seed: 23,
            t60: [3.8, 0.7],
            pick: { at: 0.11, bright: 6200, click: 0.05 },
            coils: [[0.058, 1]],                           // 비스듬히 누운 브리지 싱글코일
            res: [3600, 2.6], aperture: 9000,             // 쇠판 위에 얹혀 공진이 낮고 뾰족하다 → 콧소리 섞인 쨍함
            amp: [
                ["comp", -26, 4, 4, 120],
                ["eq", [["hp", 110, 0.7], ["peak", 1100, 0.9, 2.5]]],
                ["drive", [[2.3, 0.12, 60, 9000]]],
                ["eq", [["peak", 550, 0.8, -3], ["high", 2600, 0.7, 2]]],
                ["eq", [["hp", 90, 0.7], ["peak", 3000, 1.3, 3], ["lp", 6200, 0.7], ["lp", 9000, 0.6]]]
            ],
            fx: { slap: [112, 121, 0.12, 0.34], spring: 0.1 },
            score: [].concat(
                // 페달 스틸 기타처럼: 두 줄을 같이 치고 아래 줄만 한 음 밀어 올렸다가 내린다
                N(0, 2, 10, 0.85, { st: 1.4 }),
                N(0, 3, 7, 0.85, { dt: 0.008, b: [[0.08, 0.3, 2], [1.0, 0.25, 0]] }),
                N(1.5, 3, 6, 0.7, { h: 1 }),
                // 치킨 피킹: 손가락으로 튕기고 곧바로 막아 '칙칙' 끊는다
                N(1.75, 4, 7, 0.75, { st: 0.2 }),
                N(2, 3, 6, 1, { st: 0.15, snap: 1 }),
                N(2.25, 3, 6, 0.55, { x: 1 }),
                N(2.5, 3, 4, 0.8, { st: 0.2 }),
                N(2.75, 4, 7, 0.78, { st: 0.2 }),
                N(3, 4, 5, 0.85, { st: 0.2, snap: 1 }),
                N(3.25, 4, 5, 0.55, { x: 1 }),
                N(3.5, 4, 4, 0.8, { st: 0.2 }),
                N(3.75, 5, 3, 0.8), N(4, 5, 4, 0.85, { h: 1 }),
                N(4.5, 5, 0, 0.95),
                // A6 화음으로 마무리
                chord(5.5, [null, 0, 2, 2, 2, 2], 0.8, 0.012)
            )
        },

        // 레스폴: 험버커의 두툼한 가운데 음역, 마샬 크런치, 마호가니의 긴 서스테인
        lespaul: {
            tempo: 96, tail: 1.8, seed: 37,
            t60: [7.0, 0.5],
            pick: { at: 0.14, bright: 3800, click: 0.03 },
            coils: [[0.07, 0.5], [0.098, 0.5]],          // 브리지 험버커: 나란한 코일 두 개
            res: [2700, 2.0], aperture: 7500,
            gate: -44,
            amp: [
                ["eq", [["hp", 70, 0.7]]],
                ["drive", [[4.5, 0.18, 120, 9000], [2.4, -0.1, 80, 7000]]],
                ["eq", [["low", 150, 0.7, 1.5], ["peak", 650, 0.7, -2], ["peak", 1800, 0.9, 2.5], ["high", 4200, 0.7, 1]]],
                ["drive", [[1.6, 0.05, 0, 0]]],
                ["eq", [["hp", 80, 1.0], ["peak", 105, 1.3, 3], ["peak", 1600, 1.0, 3], ["peak", 3200, 2, -2.5], ["lp", 4800, 0.9], ["lp", 4800, 0.7]]]
            ],
            fx: { verb: [0.14, 0.55, 0.5, 12] },
            score: [].concat(
                chord(0, [5, 7, 7], 0.95, 0.006, { st: 0.9 }),            // A5
                N(1, 6, 5, 0.8, { pm: 1 }), N(1.5, 6, 5, 0.8, { pm: 1 }),
                chord(2, [3, 5, 5], 0.95, 0.006, { st: 0.7 }),            // G5
                N(2.75, 6, 5, 0.75, { pm: 1 }),
                chord(3, [null, 5, 7, 7], 0.95, 0.006, { st: 0.45 }),     // D5
                N(3.5, 6, 5, 0.8, { pm: 1 }), N(3.75, 6, 5, 0.8, { pm: 1 }),
                chord(4, [5, 7, 7], 0.95, 0.006, { st: 1.6 }),            // A5
                // 펜타토닉으로 올라가 한 음을 길게 밀어 올리고 흔든다
                N(6, 3, 7, 0.85), N(6.25, 3, 9, 0.8, { h: 1 }),
                N(6.5, 2, 8, 0.9, { b: [[0.05, 0.3, 2]], vib: [0.7, 5.2, 0.32], st: 3.6 })
            )
        },

        // 세미할로우(ES-335): 넥 험버커에 톤을 내린 둥근 소리, 비어 있는 몸통의 공기 울림, 깨끗한 재즈 앰프
        semi: {
            tempo: 84, tail: 3.2, seed: 53,
            t60: [4.2, 0.32],
            pick: { at: 0.26, bright: 2400, click: 0.01 },   // 넥 가까이를 손가락으로 부드럽게
            coils: [[0.235, 0.5], [0.262, 0.5]],          // 넥 험버커
            res: [2000, 0.8], aperture: 7000,             // 톤 노브를 조금 내려 공진을 낮추고 둥글게
            body: [[105, 8, 0.5], [215, 10, 0.35], [380, 9, 0.25], [620, 7, 0.14]],
            amp: [
                ["comp", -20, 2, 10, 200],
                ["drive", [[1.9, 0.2, 40, 0]]],
                ["eq", [["low", 180, 0.7, 2], ["peak", 2400, 0.8, -1.5], ["high", 3800, 0.7, -2.5]]],
                ["eq", [["hp", 70, 0.7], ["peak", 140, 1, 1.5], ["lp", 5200, 0.7], ["lp", 8000, 0.6]]]
            ],
            fx: { verb: [0.22, 0.7, 0.55, 18] },
            score: [].concat(
                chord(0, [null, 5, 4, 5, 5, 5], 0.62, 0.03, { st: 1.45 }),   // D9
                chord(1.5, [3, null, 3, 4, 5], 0.58, 0.03, { st: 1.4 }),     // G13
                // 블루스 가락 (셋잇단 느낌으로 살짝 튀게)
                N(3, 2, 6, 0.65), N(3.17, 2, 7, 0.6, { h: 1 }),
                N(3.67, 1, 5, 0.66), N(4, 2, 7, 0.62), N(4.67, 2, 3, 0.62),
                N(5, 3, 5, 0.62), N(5.67, 3, 2, 0.58),
                N(6, 3, 7, 0.7, { vib: [0.35, 4.8, 0.22], st: 1.9 }),
                chord(8, [null, 5, 4, 4, 5, 5], 0.66, 0.035)                // D6/9
            )
        },

        // PRS 커스텀 24: 하이게인에서도 뭉개지지 않는 단단한 저음, 24프렛 끝까지 올라가는 매끄러운 리드, 스테레오 딜레이
        prs: {
            tempo: 120, tail: 2.6, seed: 71,
            t60: [6.5, 0.6],
            pick: { at: 0.13, bright: 4300, click: 0.03 },
            coils: [[0.066, 0.5], [0.094, 0.5]],          // 브리지 험버커 (깁슨보다 줄이 길어 더 팽팽하다)
            res: [3300, 1.6], aperture: 8500,             // 공진이 높고 완만해 험버커인데도 또렷하다
            gate: -38,
            amp: [
                ["eq", [["hp", 300, 0.6], ["peak", 800, 0.8, 4]]],      // 앰프 앞에서 저음을 덜어 내 단단하게
                ["drive", [[12, 0.12, 200, 7000], [9, -0.15, 120, 5500], [4, 0.05, 80, 5000]]],
                ["eq", [["low", 110, 0.8, 5], ["peak", 750, 0.9, -4], ["peak", 2200, 1, 2], ["high", 4500, 0.7, 1]]],
                ["drive", [[1.5, 0, 0, 0]]],
                ["eq", [["hp", 75, 1.1], ["peak", 95, 1.4, 3.5], ["peak", 1200, 1.2, -2], ["peak", 2500, 1.4, 4], ["lp", 5200, 0.9], ["lp", 5200, 0.7]]]
            ],
            fx: { delay: [375, 375, 0.38, 0.3, 3], verb: [0.16, 0.8, 0.5, 20] },
            score: [].concat(
                chord(0, [0, 2], 0.95, 0.004, { st: 0.45 }),                 // E5
                N(0.5, 6, 0, 0.85, { pm: 1 }), N(0.75, 6, 0, 0.8, { pm: 1 }),
                N(1, 6, 0, 0.85, { pm: 1 }), N(1.25, 6, 0, 0.8, { pm: 1 }),
                chord(1.5, [3, 5], 0.95, 0.004, { st: 0.45 }),               // G5
                N(2, 6, 0, 0.85, { pm: 1 }), N(2.25, 6, 0, 0.8, { pm: 1 }),
                chord(2.5, [5, 7], 0.95, 0.004, { st: 0.45 }),               // A5
                N(3, 6, 0, 0.85, { pm: 1 }), N(3.25, 6, 0, 0.8, { pm: 1 }),
                N(3.5, 6, 0, 0.85, { pm: 1 }), N(3.75, 6, 0, 0.8, { pm: 1 }),
                // 1번 줄 12프렛에서 22프렛까지 해머링으로 올라가 24프렛 음(E)까지 밀어 올린다
                N(4, 1, 12, 0.85), N(4.25, 1, 14, 0.7, { h: 1 }), N(4.5, 1, 15, 0.7, { h: 1 }),
                N(4.75, 1, 17, 0.8), N(5, 1, 19, 0.7, { h: 1 }), N(5.25, 1, 20, 0.7, { h: 1 }),
                N(5.5, 1, 22, 0.9, { b: [[0.1, 0.35, 2]], vib: [0.8, 6, 0.35], st: 3.6 })
            )
        },

        // ---------------- 베이스 ----------------
        // 줄 번호: 6=낮은 B(5현의 가장 낮은 줄), 5=E, 4=A, 3=D, 2=G. 4현 베이스는 5~2번 줄만 쓴다.

        // 프레시전 베이스: 스플릿 코일 하나, 손가락 연주, 높은 소리가 적고 금방 사그라지는 '둥' 소리, 진공관 베이스 앰프
        pbass: {
            tempo: 96, tail: 1.6, seed: 83,
            open: BASS_OPEN,
            t60: [1.8, 0.1],                                // 표면이 매끈한 줄 + 브리지 덮개 속 스펀지 → 짧게 끊긴다
            pick: { at: 0.24, bright: 750, click: 0.003 },   // 손가락 살로 부드럽게
            coils: [[0.19, 1]],
            res: [2200, 1.2], aperture: 4000,
            amp: [
                ["comp", -20, 3, 10, 150],
                ["drive", [[1.7, 0.12, 30, 4500]]],          // 진공관이 살짝 데워 주는 정도
                ["eq", [["hp", 35, 0.7], ["low", 90, 0.7, 3], ["peak", 700, 0.9, 2.5], ["lp", 3200, 0.7]]]
            ],
            fx: { verb: [0.05, 0.35, 0.5, 8] },
            score: [].concat(
                // G: 근음에서 화음 음을 밟아 올라갔다가 반음으로 C 에 다가간다
                N(0, 5, 3, 0.95, { st: 0.7 }), N(0.75, 5, 3, 0.5, { x: 1 }),
                N(1, 4, 2, 0.8, { st: 0.45 }), N(1.5, 4, 5, 0.85, { st: 0.45 }),
                N(2, 3, 5, 0.9, { st: 0.3 }), N(2.5, 3, 3, 0.75, { st: 0.4 }),
                N(3, 3, 2, 0.8, { st: 0.4 }), N(3.5, 3, 0, 0.75, { st: 0.4 }), N(3.75, 4, 4, 0.7, { st: 0.25 }),
                // C
                N(4, 4, 3, 0.95, { st: 0.7 }), N(4.75, 4, 3, 0.5, { x: 1 }),
                N(5, 3, 2, 0.8, { st: 0.45 }), N(5.5, 3, 5, 0.85, { st: 0.4 }),
                N(6, 2, 2, 0.85, { st: 0.3 }), N(6.25, 2, 3, 0.7, { st: 0.2 }), N(6.5, 2, 4, 0.8, { st: 0.4 }),
                N(7, 2, 5, 0.85, { st: 0.4 }), N(7.5, 2, 2, 0.7, { st: 0.3 }), N(7.75, 4, 4, 0.75, { st: 0.25 }),
                // D7
                N(8, 4, 5, 0.95, { st: 0.6 }), N(8.75, 4, 5, 0.5, { x: 1 }),
                N(9, 3, 4, 0.8, { st: 0.4 }), N(9.5, 3, 7, 0.85, { st: 0.4 }),
                N(10, 2, 5, 0.85, { st: 0.4 }), N(10.5, 3, 7, 0.75, { st: 0.3 }), N(10.75, 3, 4, 0.7, { st: 0.25 }),
                N(11, 4, 5, 0.8, { st: 0.35 }), N(11.5, 4, 0, 0.8, { st: 0.35 }), N(11.75, 5, 2, 0.75, { st: 0.25 }),
                // G 로 돌아와 길게
                N(12, 5, 3, 1, { vib: [0.8, 5, 0.12], st: 2.4 })
            )
        },

        // 재즈 베이스 모양(레이클랜드): 싱글코일 두 개를 함께 켠 소리, 엄지로 때리고(슬랩) 검지로 잡아채는(팝) 펑크
        jbass: {
            tempo: 100, tail: 1.4, seed: 89,
            open: BASS_OPEN,
            t60: [3.2, 0.45],                               // 새 줄의 쇳소리 섞인 긴 울림
            pick: { at: 0.29, bright: 2100, click: 0.025 },  // 지판 끝자락을 때린다
            coils: [[0.055, 0.5], [0.15, 0.5]],             // 브리지 + 넥 싱글코일을 함께 → 가운데가 살짝 비는 소리
            res: [4800, 1.0], aperture: 9000,
            amp: [
                ["comp", -26, 4, 2, 120],
                ["eq", [["hp", 32, 0.7], ["low", 80, 0.7, 6], ["peak", 500, 0.8, -4], ["high", 2500, 0.7, 2], ["lp", 6000, 0.7]]]
            ],
            fx: { verb: [0.04, 0.3, 0.5, 6] },
            score: [].concat(
                // E 를 엄지로 때리고(snap), 한 옥타브 위를 검지로 잡아채고, 사이사이 음 없이 '칙'(x)
                N(0, 5, 0, 0.95, { snap: 1, st: 0.4 }), N(0.25, 5, 0, 0.5, { x: 1 }),
                N(0.5, 3, 2, 0.9, { snap: 1, st: 0.2 }), N(0.75, 4, 0, 0.45, { x: 1 }),
                N(1, 5, 3, 0.9, { snap: 1, st: 0.3 }), N(1.25, 5, 5, 0.7, { h: 1, st: 0.2 }),
                N(1.5, 3, 7, 0.9, { snap: 1, st: 0.2 }), N(1.75, 5, 5, 0.45, { x: 1 }),
                N(2, 4, 0, 0.9, { snap: 1, st: 0.3 }), N(2.25, 4, 0, 0.45, { x: 1 }),
                N(2.5, 3, 7, 0.9, { snap: 1, st: 0.15 }), N(2.75, 4, 2, 0.8, { snap: 1, st: 0.2 }),
                N(3, 4, 5, 0.9, { snap: 1, st: 0.2 }), N(3.25, 2, 7, 0.9, { snap: 1, st: 0.15 }),
                N(3.5, 4, 5, 0.7, { snap: 1, st: 0.2 }), N(3.75, 4, 5, 0.45, { x: 1 }),
                N(4, 5, 0, 0.95, { snap: 1, st: 0.35 }), N(4.25, 5, 0, 0.5, { x: 1 }),
                N(4.5, 3, 2, 0.9, { snap: 1, st: 0.15 }), N(4.75, 2, 0, 0.85, { snap: 1, st: 0.15 }),
                N(5, 5, 0, 0.8, { snap: 1, st: 0.2 }), N(5.25, 5, 3, 0.7, { h: 1, st: 0.2 }),
                N(5.5, 5, 5, 0.85, { snap: 1, st: 0.2 }), N(5.75, 5, 5, 0.45, { x: 1 }),
                N(6, 4, 2, 0.9, { snap: 1, st: 0.2 }), N(6.25, 2, 4, 0.9, { snap: 1, st: 0.15 }),
                N(6.5, 4, 5, 0.9, { snap: 1, st: 0.2 }), N(6.75, 2, 7, 0.9, { snap: 1, st: 0.15 }),
                // 낮은 E 와 두 옥타브 위 E 를 함께 울리고 끝
                N(7, 5, 0, 1, { snap: 1, st: 1.8 }), N(7, 2, 9, 0.9, { snap: 1, dt: 0.012, vib: [0.5, 5.5, 0.18], st: 1.8 })
            )
        },

        // 액티브 5현 (포데라 · 레이클랜드 5현): 험버커 두 개와 건전지 회로, 낮은 B줄까지 넓고 매끈한 소리
        modern: {
            tempo: 76, tail: 2.0, seed: 97,
            open: BASS_OPEN,
            t60: [6.0, 0.9],                                // 오래 이어지고 높은 소리도 맑게 남는다
            pick: { at: 0.15, bright: 1700, click: 0.006 },
            coils: [[0.065, 0.25], [0.09, 0.25], [0.13, 0.25], [0.155, 0.25]],   // 험버커 두 개 = 코일 네 개
            res: [6000, 0.7], aperture: 10000,              // 액티브 회로라 픽업의 공진이 거의 드러나지 않는다
            amp: [
                ["comp", -22, 3, 8, 200],
                ["eq", [["hp", 25, 0.7], ["low", 50, 0.7, 4], ["peak", 350, 0.8, -2.5], ["high", 3500, 0.7, 3], ["lp", 9000, 0.7]]]
            ],
            fx: { verb: [0.09, 0.55, 0.5, 14] },
            score: [].concat(
                // 낮은 근음과 두 옥타브 가까이 위의 3도를 함께 (10도 겹음): E → F#
                N(0, 5, 0, 0.85, { st: 1.9 }), N(0, 2, 1, 0.7, { dt: 0.025, st: 1.9 }),
                N(2, 5, 2, 0.85, { st: 1.9 }), N(2, 2, 3, 0.7, { dt: 0.025, st: 1.9 }),
                // G 줄 높은 곳에서 노래하듯: 해머링으로 올라가 미끄러져 F# 에서 흔든다
                N(4, 2, 4, 0.75), N(4.5, 2, 6, 0.65, { h: 1 }), N(4.75, 2, 8, 0.65, { h: 1 }),
                N(5, 2, 9, 0.85, { b: [[0, 0.15, 2]], vib: [0.5, 5, 0.18], st: 1.4 }),
                N(6.5, 2, 9, 0.7), N(6.75, 2, 8, 0.65, { h: 1 }), N(7, 2, 6, 0.7), N(7.25, 2, 4, 0.65, { h: 1 }),
                N(7.5, 3, 4, 0.75, { st: 0.45 }),
                // 가장 낮은 B줄을 열어 울리고, 위에 5도와 3도를 얹어 B 장화음으로 끝
                N(8, 6, 0, 0.95, { st: 3.2 }),
                N(8, 3, 4, 0.6, { dt: 0.03, st: 3.2 }),
                N(8, 2, 8, 0.62, { dt: 0.06, vib: [1.0, 4.5, 0.12], st: 3.2 })
            )
        }
    };

    // P-90을 단 레스폴: 같은 몸통과 앰프에, 코일 하나짜리 넓적한 픽업을 단다 → 더 밝고 거칠다
    VOICES["lespaul-p90"] = (function () {
        var v = {}, k;
        for (k in VOICES.lespaul) v[k] = VOICES.lespaul[k];
        v.seed = 41;
        v.coils = [[0.085, 1]];
        v.res = [3500, 2.3];
        v.aperture = 7000;
        v.hot = 1.5;           // P-90은 험버커(PAF)보다 출력이 세다
        return v;
    })();

    // ------------------------------------------------------------------
    // 전체 순서
    // ------------------------------------------------------------------
    // opts.raw: 마지막 크기 맞춤·끝 줄임을 하지 않는다 (배경 음악처럼 여러 악기를 섞어 이어 붙일 때)
    // opts.seconds: 길이를 정해서 만든다 (악기끼리 길이를 맞출 때)
    function render(id, opts) {
        var V = typeof id === "string" ? VOICES[id] : id;
        if (!V) return null;
        opts = opts || {};
        var spb = 60 / V.tempo, rnd = makeRandom(V.seed), i;
        V.whammyS = V.whammy ? [V.whammy[0] * spb, V.whammy[1] * spb, V.whammy[2], V.whammy[3]] : null;

        // 악보를 줄마다 시간순으로 나눈다 (막는 시점도 따로 넣는다)
        var perString = [[], [], [], [], [], []], last = 0;
        V.score.forEach(function (e) {
            var t = e.beat * spb + (e.dt || 0);
            var note = {
                t: t, n: Math.round(t * FS), f: e.f, v: e.v, h: e.h, pm: e.pm, x: e.x, snap: e.snap,
                glide: (e.h || e.x) ? 0 : 0.07 * e.v,
                bend: e.b ? e.b.map(function (b) { return [b[0] * spb, b[1] * spb, b[2]]; }) : null,
                vib: null
            };
            if (e.vib) note.vib = [e.vib[0] * spb, e.vib[1], e.vib[2]];
            perString[e.s].push(note);
            if (e.st) perString[e.s].push({ stop: true, of: note, n: Math.round((t + e.st * spb) * FS) });
            last = Math.max(last, t + (e.st ? e.st * spb : 0));
        });
        perString.forEach(function (l) { l.sort(function (a, b) { return a.n - b.n; }); });

        var len = opts.seconds ? Math.round(opts.seconds * FS) : Math.ceil((last + V.tail + 0.5) * FS);
        var di = new Float32Array(len);
        for (i = 0; i < 6; i++) renderString(i, perString[i], V, di, rnd);

        // 픽업 코일의 전기적 성질: 공진 봉우리와 자석이 보는 폭
        new Biquad("lp", V.res[0], V.res[1], 0, FS).run(di);
        onePoleLP(di, V.aperture, FS);
        onePoleHP(di, 30, FS);
        if (V.body) body(di, V.body);
        normalize(di, V.hot || 1);       // hot: 픽업 출력이 센 만큼 앰프를 더 세게 때린다
        if (V.gate) gate(di, V.gate);

        var x = di;
        V.amp.forEach(function (st) {
            if (st[0] === "comp") compress(x, st[1], st[2], st[3], st[4]);
            else if (st[0] === "eq") eq(x, st[1], FS);
            else if (st[0] === "drive") x = drive(x, st[1]);
        });
        normalize(x, 0.5);

        var L = Float32Array.from(x), R = Float32Array.from(x), fx = V.fx, w, j;
        var dryRms = rmsOf(x);
        // mix 는 '원래 소리 크기에 견준 울림의 크기' (0.2 면 원래 소리의 20%)
        function add(pair, mix) {
            var k = mix * dryRms / (Math.sqrt((rmsOf(pair[0]) * rmsOf(pair[0]) + rmsOf(pair[1]) * rmsOf(pair[1])) / 2) || 1);
            for (j = 0; j < len; j++) { L[j] += pair[0][j] * k; R[j] += pair[1][j] * k; }
        }
        if (fx.spring) add(spring(x), fx.spring);
        if (fx.slap) add(echo(x, fx.slap[0], fx.slap[1], fx.slap[2], 3200, false, 0), fx.slap[3]);
        if (fx.delay) add(echo(x, fx.delay[0], fx.delay[1], fx.delay[2], 3500, true, fx.delay[4]), fx.delay[3]);
        if (fx.verb) {
            w = reverb(x, fx.verb[1], fx.verb[2], fx.verb[3]);
            add(w, fx.verb[0]);
        }
        if (!opts.raw) master(L, R);
        return { sampleRate: FS, left: L, right: R };
    }

    // _voices 는 시험용 (설정을 바꿔 가며 들어 볼 때)
    // _dsp, _score 는 배경 음악을 만드는 도구(tools/make_bgm.js)가 같은 부품을 쓰려고 꺼내 둔 것
    var api = {
        render: render, voices: Object.keys(VOICES), sampleRate: FS, _voices: VOICES,
        _dsp: { Biquad: Biquad, eq: eq, reverb: reverb, compress: compress, master: master,
                onePoleLP: onePoleLP, onePoleHP: onePoleHP, makeRandom: makeRandom, rmsOf: rmsOf },
        _score: { N: N, chord: chord }
    };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.GuitarTone = api;
    if (typeof document === "undefined") return;

    // ------------------------------------------------------------------
    // 화면: .tone 상자마다 재생 버튼, 파형 그림, 재생 시간을 붙인다
    // ------------------------------------------------------------------
    var ctx = null, playing = null, cache = {};

    function fmt(sec) {
        var s = Math.floor(sec);
        return Math.floor(s / 60) + ":" + (s % 60 < 10 ? "0" : "") + (s % 60);
    }

    // 파형: 막대 하나에 그 구간에서 가장 큰 소리
    function peaksOf(data, bars) {
        var L = data.left, R = data.right, step = Math.floor(L.length / bars), out = [], max = 0;
        for (var b = 0; b < bars; b++) {
            var p = 0;
            for (var i = b * step; i < (b + 1) * step; i += 4) {
                var a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
                if (a > p) p = a;
            }
            out.push(p);
            if (p > max) max = p;
        }
        return out.map(function (p) { return Math.sqrt(p / (max || 1)); });
    }

    // 지나간 부분은 진하게, 남은 부분은 옅게 그린다. 색은 CSS 변수를 따라 다크 모드에서도 맞는다.
    function draw(box, progress) {
        var cv = box.querySelector(".tone-wave");
        if (!cv) return;
        var w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
        if (!w || !h) return;
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
            cv.width = Math.round(w * dpr);
            cv.height = Math.round(h * dpr);
        }
        var g = cv.getContext("2d"), css = getComputedStyle(box);
        // 지나간 부분은 그 회사의 포인트 색(--accent)으로 칠한다
        var on = (css.getPropertyValue("--accent") || css.getPropertyValue("--point")).trim() || "#111";
        var off = css.getPropertyValue("--line-mid").trim() || "#bbb";
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        var data = cache[box.getAttribute("data-voice")];
        if (!data) {     // 아직 소리를 만들기 전에는 가는 선만
            g.fillStyle = off;
            g.fillRect(0, Math.round(h / 2) - 0.5, w, 1);
            return;
        }
        var bw = 2, gap = 2, bars = Math.max(12, Math.floor((w + gap) / (bw + gap)));
        if (!data.peaks || data.peaks.length !== bars) data.peaks = peaksOf(data, bars);
        for (var i = 0; i < bars; i++) {
            var bh = Math.max(1, data.peaks[i] * (h - 2));
            g.fillStyle = (i + 0.5) / bars <= progress ? on : off;
            g.fillRect(i * (bw + gap), (h - bh) / 2, bw, bh);
        }
    }

    function setState(box, state, text) {
        box.classList.toggle("is-playing", state === "playing");
        box.classList.toggle("is-loading", state === "loading");
        var btn = box.querySelector(".tone-play");
        btn.setAttribute("aria-pressed", state === "playing" ? "true" : "false");
        box.querySelector(".tone-label").textContent = text ||
            (state === "playing" ? "멈추기" : state === "loading" ? "소리 만드는 중…" : "소리 들어 보기");
    }

    function stop() {
        if (!playing) return;
        var p = playing;
        playing = null;
        try {
            p.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.03);   // 뚝 끊기지 않게 살짝 줄이며 멈춘다
            p.src.stop(ctx.currentTime + 0.2);
        } catch (e) {}
        setState(p.box, "idle");
        p.box.querySelector(".tone-time").textContent = fmt(0) + " / " + fmt(p.dur);
        draw(p.box, 0);
        if (window.SiteBGM) window.SiteBGM.duck(false);     // 배경 음악을 다시 키운다
    }

    function tick() {
        if (!playing) return;
        var p = playing, t = Math.min(ctx.currentTime - p.t0, p.dur);
        draw(p.box, t / p.dur);
        p.box.querySelector(".tone-time").textContent = fmt(t) + " / " + fmt(p.dur);
        requestAnimationFrame(tick);
    }

    function play(box) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) { setState(box, "idle", "이 브라우저에서는 소리를 낼 수 없습니다"); return; }
        // 소리 장치는 사용자가 누른 그 순간에 켜야 휴대폰에서도 막히지 않는다
        if (!ctx) ctx = new AC();
        if (ctx.state === "suspended" && ctx.resume) ctx.resume();
        var id = box.getAttribute("data-voice");
        setState(box, "loading");
        // '만드는 중'이 화면에 먼저 그려지도록 잠깐 기다렸다가 계산한다 (처음 한 번만 0.5초쯤 걸린다)
        setTimeout(function () {
            if (!box.classList.contains("is-loading")) return;
            var data = cache[id] || (cache[id] = render(id));
            stop();
            var buf = ctx.createBuffer(2, data.left.length, data.sampleRate);
            buf.getChannelData(0).set(data.left);
            buf.getChannelData(1).set(data.right);
            var src = ctx.createBufferSource(), gain = ctx.createGain();
            src.buffer = buf;
            src.connect(gain);
            gain.connect(ctx.destination);
            src.start();
            playing = { box: box, src: src, gain: gain, t0: ctx.currentTime, dur: buf.duration };
            if (window.SiteBGM) window.SiteBGM.duck(true);      // 견본을 듣는 동안 배경 음악은 거의 안 들리게
            src.onended = function () { if (playing && playing.src === src) stop(); };
            setState(box, "playing");
            tick();
        }, 40);
    }

    function setup() {
        var boxes = document.querySelectorAll(".tone[data-voice]");
        if (!boxes.length) return;
        Array.prototype.forEach.call(boxes, function (box) {
            draw(box, 0);
            box.querySelector(".tone-play").addEventListener("click", function () {
                if (box.classList.contains("is-loading")) return;
                if (playing && playing.box === box) { stop(); return; }
                // 다른 상자가 '만드는 중'이면 그쪽은 취소한다 (한 번에 한 소리만)
                Array.prototype.forEach.call(boxes, function (b) {
                    if (b !== box && b.classList.contains("is-loading")) setState(b, "idle");
                });
                play(box);
            });
        });
        function redrawAll() {
            Array.prototype.forEach.call(boxes, function (b) {
                if (!playing || playing.box !== b) draw(b, 0);
            });
        }
        window.addEventListener("resize", redrawAll);
        // 다크 모드를 바꾸면 파형 색도 다시 칠한다
        if (window.MutationObserver) {
            new MutationObserver(redrawAll).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
        }
        if (window.matchMedia) {
            var mq = window.matchMedia("(prefers-color-scheme: dark)");
            if (mq.addEventListener) mq.addEventListener("change", redrawAll);
        }
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setup);
    else setup();
})(this);
