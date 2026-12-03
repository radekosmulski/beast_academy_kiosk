// Runs on YouTube Kids. Checks there is time in the bank, shows a countdown,
// and reports watched time to the service worker every few seconds. The
// server is the source of truth; the local countdown is only for display.
(() => {
  if (window.top !== window) return;
  const TICK = 5; // seconds between reports
  const overlay = window.MathMinutesOverlay;
  let balance = null;
  let lastTick = Date.now();

  function send(msg) {
    return new Promise(resolve => {
      try { chrome.runtime.sendMessage(msg, r => resolve(r || {})); }
      catch (e) { resolve({}); }
    });
  }

  send({ type: "yt-check" }).then(r => {
    balance = r.balance ?? 0;
    overlay.setTime(balance);
  });

  let paused = false; // set when the service worker says we're not on screen

  // Smooth one-second countdown for display while the page is visible.
  setInterval(() => {
    if (balance == null || paused || document.visibilityState !== "visible") return;
    balance = Math.max(0, balance - 1);
    overlay.setTime(balance);
  }, 1000);

  // Report elapsed time; the service worker redirects home when it runs out.
  setInterval(async () => {
    const now = Date.now();
    const elapsed = (now - lastTick) / 1000;
    lastTick = now;
    if (document.visibilityState !== "visible") return;
    const r = await send({ type: "yt-tick", seconds: Math.min(elapsed, 30) });
    paused = !!r.paused;
    if (typeof r.balance === "number") {
      balance = r.balance;
      overlay.setTime(balance);
    }
  }, TICK * 1000);
})();
