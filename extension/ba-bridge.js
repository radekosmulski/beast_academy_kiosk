// Runs on Beast Academy in the extension's isolated world. Receives network
// events from ba-hook.js, asks the detector whether a lesson just finished,
// and if so tells the service worker to credit it. Also shows the Home pill.
(() => {
  if (window.top !== window) return;
  const TAG = "__mathMinutes";
  const overlay = window.MathMinutesOverlay;
  const detector = window.MathMinutesDetector;
  const recent = []; // last events, for debugging from the console

  overlay.show();
  overlay.setTime(null);

  window.addEventListener("message", ev => {
    if (ev.source !== window || !ev.data || ev.data[TAG] !== true) return;
    const evt = ev.data;
    recent.push(evt);
    if (recent.length > 300) recent.shift();

    let result = null;
    try { result = detector.feed(evt); } catch (e) { console.warn("[MathMinutes] detector", e); }
    if (!result) return;

    chrome.runtime.sendMessage({ type: "ba-lesson-complete", ...result }, r => {
      if (!r || r.error) { console.warn("[MathMinutes] earn failed", r); return; }
      const min = Math.round((r.earned || 0) / 30) / 2; // nearest half minute
      const label = `+${min} minute${min === 1 ? "" : "s"} of YouTube`;
      overlay.toast(min > 0
        ? (r.repeat ? `🔁 Retake: ${label}. New lessons earn more!` : `🎉 ${label}!`)
        : "Lesson done! Beat your best score to earn more.");
    });
  });
})();
