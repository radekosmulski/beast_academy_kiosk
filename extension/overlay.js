// A small floating pill with a Home button, shown on Beast Academy and
// YouTube Kids. The kiosk has no address bar, so this is the way back.
// Uses a closed shadow root so the page's CSS can't touch it.
window.MathMinutesOverlay = (() => {
  let root, timeEl, pill;

  function mount() {
    if (root) return;
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <style>
        .pill { display:flex; align-items:center; gap:10px; padding:6px 6px 6px 14px;
          background:rgba(43,33,64,.92); color:#fff; border-radius:999px;
          font:700 18px/1 "Noto Sans",system-ui,sans-serif; box-shadow:0 4px 14px rgba(0,0,0,.25);
          font-variant-numeric:tabular-nums; user-select:none; }
        .pill.low { background:#e8590c; animation:pulse 1s ease-in-out infinite alternate; }
        @keyframes pulse { to { transform:scale(1.06); } }
        .time:empty { display:none; }
        .pill:has(.time:empty) { padding-left:6px; }
        button { border:0; border-radius:999px; background:#fff; color:#2b2140;
          font:700 16px/1 "Noto Sans",system-ui,sans-serif; padding:8px 14px; cursor:pointer; }
      </style>
      <div class="pill"><span class="time"></span><button>🏠 Home</button></div>`;
    pill = shadow.querySelector(".pill");
    timeEl = shadow.querySelector(".time");
    shadow.querySelector("button").addEventListener("click", () =>
      chrome.runtime.sendMessage({ type: "go-home" }));
    root = host;
    (document.body || document.documentElement).appendChild(host);
  }

  function whenReady(fn) {
    if (document.body) fn();
    else document.addEventListener("DOMContentLoaded", fn, { once: true });
  }

  return {
    show() { whenReady(mount); },
    setTime(seconds) {
      whenReady(() => {
        mount();
        if (seconds == null) { timeEl.textContent = ""; return; }
        const s = Math.max(0, Math.floor(seconds));
        timeEl.textContent = "⏱ " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
        pill.classList.toggle("low", s <= 60);
      });
    },
    toast(text) {
      whenReady(() => {
        const t = document.createElement("div");
        t.textContent = text;
        t.style.cssText = "position:fixed;left:50%;top:24px;transform:translateX(-50%);" +
          "z-index:2147483647;background:#2f9e44;color:#fff;padding:14px 26px;border-radius:28px;" +
          "max-width:90vw;width:max-content;text-align:center;line-height:1.25;" +
          "font:800 22px/1 'Noto Sans',system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25);";
        document.documentElement.appendChild(t);
        setTimeout(() => t.remove(), 5000);
      });
    },
  };
})();
