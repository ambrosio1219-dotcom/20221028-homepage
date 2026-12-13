// 사이트 배경 음악
// - 머리말의 음악 버튼으로 켜고 끈다. 처음에는 꺼져 있다 (들어오자마자 소리가 나면 놀라므로).
// - 한 번 켜 두면 다른 페이지로 옮겨도 듣던 자리부터 이어서 나온다.
// - audio/bgm.mp3 는 [곡 끝 1초][한 바퀴 90초][곡 처음 1초] 로 되어 있다 (tools/make_bgm.js 가 만든다).
//   가운데 90초를 끝없이 돌리면 이음매 없이 이어진다.
// - 기타 소리 견본을 들을 때는 tone.js 가 SiteBGM.duck(true) 를 불러 배경 음악을 거의 안 들리게 줄인다.
(function () {
    var script = document.currentScript;
    var SRC = script && script.getAttribute("data-src");
    var PAD = 1;            // 파일 앞에 덧붙인 길이(초)
    var LOOP = 90;          // 한 바퀴 길이(초)
    var VOLUME = 0.45;      // 배경이니까 기타 견본보다 작게
    var DUCK = 0.06;        // 견본을 듣는 동안은 이만큼만

    var btn = document.querySelector(".bgm-toggle");
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!btn || !SRC || !AC || !window.fetch) {
        if (btn) btn.hidden = true;
        return;
    }

    var ctx = null, gain = null, buffer = null, loading = null, src = null, dying = null;
    var startedAt = 0, startPos = 0, on = false, ducked = false, failed = false;

    function getItem(store, key) { try { return window[store].getItem(key); } catch (e) { return null; } }
    function setItem(store, key, value) {
        try {
            if (value === null) window[store].removeItem(key);
            else window[store].setItem(key, value);
        } catch (e) {}
    }

    function ensureContext() {
        if (ctx) return;
        ctx = new AC();
        gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(ctx.destination);
        ctx.onstatechange = paint;
    }

    function load() {
        if (!loading) {
            loading = fetch(SRC)
                .then(function (res) {
                    if (!res.ok) throw new Error("bgm " + res.status);
                    return res.arrayBuffer();
                })
                .then(function (data) {
                    // 옛 사파리는 약속(Promise)을 돌려주지 않아 콜백으로 받는다
                    return new Promise(function (resolve, reject) { ctx.decodeAudioData(data, resolve, reject); });
                })
                .then(function (b) { buffer = b; return b; });
            loading.catch(function () { loading = null; });
        }
        return loading;
    }

    // 지금 곡의 몇 초째를 틀고 있는지 (0 ~ 90)
    function position() {
        if (!src) return startPos;
        return ((startPos + ctx.currentTime - startedAt) % LOOP + LOOP) % LOOP;
    }

    function level() { return ducked ? VOLUME * DUCK : VOLUME; }

    function fade(to, sec) {
        var g = gain.gain, now = ctx.currentTime;
        g.cancelScheduledValues(now);
        g.setValueAtTime(g.value, now);
        g.linearRampToValueAtTime(to, now + sec);
    }

    function start(pos) {
        if (src || !buffer) return;
        // 방금 끄던 소리가 아직 줄어드는 중이면 바로 멈춘다 (두 소리가 겹치지 않게)
        if (dying) { try { dying.stop(); } catch (e) {} dying = null; }
        src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.loopStart = PAD;
        src.loopEnd = PAD + LOOP;
        src.connect(gain);
        startPos = pos;
        startedAt = ctx.currentTime;
        src.start(0, PAD + pos);
        fade(level(), 1.5);           // 천천히 커지며 들어온다
    }

    function halt(sec) {
        if (!src) return;
        startPos = position();
        dying = src;
        src = null;
        fade(0, sec);
        try { dying.stop(ctx.currentTime + sec + 0.05); } catch (e) {}
    }

    // 버튼 모양: 켜짐 / 실제로 소리가 나는 중 / 화면을 눌러 주기를 기다리는 중
    function paint() {
        var running = on && src && ctx && ctx.state === "running";
        var waiting = on && !running && !failed;
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.classList.toggle("is-playing", !!running);
        btn.classList.toggle("is-waiting", !!waiting);
        btn.title = failed ? "배경 음악을 불러오지 못했습니다" :
            !on ? "배경 음악 켜기" :
            running ? "배경 음악 끄기" :
            buffer ? "화면을 한 번 누르면 음악이 이어집니다" : "음악을 불러오는 중…";
    }

    // 브라우저는 사람이 화면을 누르기 전에는 소리를 막아 둘 수 있다.
    // 다른 페이지에서 넘어왔을 때 막혀 있으면, 처음 누르거나 키를 칠 때 이어서 튼다.
    var UNLOCK = ["pointerdown", "keydown", "touchend"];
    function unlock() {
        if (ctx && ctx.state !== "running") ctx.resume();
        UNLOCK.forEach(function (type) { document.removeEventListener(type, unlock, true); });
    }

    function turnOn(pos) {
        on = true;
        failed = false;
        setItem("localStorage", "bgm", "on");
        ensureContext();
        if (ctx.state !== "running") {
            ctx.resume();
            UNLOCK.forEach(function (type) { document.addEventListener(type, unlock, true); });
        }
        paint();
        load().then(function () {
            if (on) start(pos);
            paint();
        }, function () {
            on = false;
            failed = true;
            setItem("localStorage", "bgm", null);
            paint();
        });
    }

    function turnOff() {
        on = false;
        setItem("localStorage", "bgm", null);
        if (ctx) halt(0.4);
        paint();
    }

    // 페이지를 떠날 때 듣던 자리를 적어 둔다 (이 탭 안에서만)
    function remember() {
        if (!on) return;
        setItem("sessionStorage", "bgm-pos", JSON.stringify({ pos: position(), at: Date.now() }));
    }

    // 다음 페이지에서 이어 들을 자리: 페이지를 옮기는 데 걸린 시간만큼 앞으로 (오래 비웠으면 멈췄던 자리)
    function resumePosition() {
        var saved = null;
        try { saved = JSON.parse(getItem("sessionStorage", "bgm-pos")); } catch (e) {}
        if (!saved || typeof saved.pos !== "number") return 0;
        var gap = (Date.now() - saved.at) / 1000;
        return (saved.pos + (gap > 0 && gap < 3 ? gap : 0)) % LOOP;
    }

    btn.addEventListener("click", function () {
        if (on) turnOff();
        else turnOn(src ? position() : (startPos || resumePosition()));
    });

    window.addEventListener("pagehide", remember);
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") remember();
    });
    // 뒤로 가기로 되돌아온 페이지(브라우저가 통째로 보관해 둔 것)는 다른 페이지에서 듣던 자리로 맞춘다
    window.addEventListener("pageshow", function (e) {
        if (!e.persisted || !on || !ctx) return;
        if (src) { try { src.stop(); } catch (err) {} src = null; }
        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setValueAtTime(0, ctx.currentTime);
        turnOn(resumePosition());
    });

    window.SiteBGM = {
        duck: function (yes) {
            ducked = !!yes;
            if (ctx && src) fade(level(), yes ? 0.25 : 1.5);
        }
    };

    if (getItem("localStorage", "bgm") === "on") turnOn(resumePosition());
    else paint();
})();
