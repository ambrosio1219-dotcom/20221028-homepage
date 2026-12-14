// 전시관 화면(바깥 창)이 밝은 모드인지 어두운 모드인지 읽어서, 액자 속 앱에도 똑같이 적용한다.
// 바깥 창에서 모드 버튼을 누르면 앱도 바로 따라 바뀐다.
(function () {
    var root = document.documentElement;
    var outer = null;
    try {
        if (window.parent && window.parent !== window) outer = window.parent.document.documentElement;
    } catch (e) {}

    function currentTheme() {
        var t = outer && outer.getAttribute("data-theme");
        if (t) return t;
        try {
            t = localStorage.getItem("theme");
            if (t) return t;
        } catch (e) {}
        return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }

    function apply() {
        root.setAttribute("data-theme", currentTheme());
    }

    apply();
    if (outer && window.MutationObserver) {
        new MutationObserver(apply).observe(outer, { attributes: true, attributeFilter: ["data-theme"] });
    }
    if (window.matchMedia) {
        var mq = window.matchMedia("(prefers-color-scheme: dark)");
        if (mq.addEventListener) mq.addEventListener("change", apply);
    }
})();
