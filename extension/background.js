// Math Minutes service worker: the only part of the extension that talks to
// the bank server. Content scripts send it messages; it answers and, when the
// bank is empty, sends the tab back to the home screen.
importScripts("config.js"); // defines MM_CONFIG = { server, token } at pack time

const HOME = MM_CONFIG.server + "/";

async function api(path, body) {
  const r = await fetch(MM_CONFIG.server + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Kiosk-Token": MM_CONFIG.token },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!r.ok) throw new Error("bank " + r.status);
  return r.json();
}

function goHome(tabId, msg) {
  chrome.tabs.update(tabId, { url: HOME + (msg ? "?msg=" + msg : "") });
}

async function handle(msg, sender) {
  const tabId = sender.tab && sender.tab.id;
  switch (msg.type) {
    case "yt-check": {
      // Fail closed: if the bank can't be reached, no YouTube.
      try {
        const s = await api("/api/status");
        if (s.balance_seconds < 1) goHome(tabId, "empty");
        return { balance: s.balance_seconds };
      } catch (e) {
        goHome(tabId, "offline");
        return { balance: 0 };
      }
    }
    case "yt-tick": {
      try {
        const s = await api("/api/spend", { seconds: msg.seconds });
        if (s.balance_seconds < 1) goHome(tabId, "timesup");
        return { balance: s.balance_seconds };
      } catch (e) {
        goHome(tabId, "offline");
        return { balance: 0 };
      }
    }
    case "ba-lesson-complete": {
      const r = await api("/api/earn", {
        lesson: msg.lesson, attempt: msg.attempt, correct: msg.correct, total: msg.total, note: msg.note,
      });
      return { earned: r.earned_seconds, balance: r.balance_seconds };
    }
    case "go-home":
      goHome(tabId);
      return {};
  }
  return { error: "unknown message" };
}

// Blocked or failed pages are dead ends in kiosk mode (no address bar, and
// the extension can't draw a Home button on Chrome's error page), so send the
// tab home instead and say which site it was.
chrome.webNavigation.onErrorOccurred.addListener(d => {
  if (d.frameId !== 0 || d.error === "net::ERR_ABORTED") return;
  if (d.url.startsWith(HOME)) return; // home itself failing: don't loop
  let site = "";
  try { site = new URL(d.url).hostname; } catch (e) {}
  const msg = /BLOCKED_BY_ADMINISTRATOR/.test(d.error) ? "blocked" : "neterror";
  console.warn("[MathMinutes]", d.error, d.url);
  chrome.tabs.update(d.tabId, { url: HOME + "?msg=" + msg + "&site=" + encodeURIComponent(site) });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, e => sendResponse({ error: String(e) }));
  return true; // keep the channel open for the async reply
});
