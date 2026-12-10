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

// Going home also closes every other tab and window, so nothing (like a
// YouTube Kids tab left open behind the home screen) keeps running unseen.
async function goHome(tabId, msg, site) {
  const q = new URLSearchParams();
  if (msg) q.set("msg", msg);
  if (site) q.set("site", site);
  await chrome.tabs.update(tabId, { url: HOME + (q.toString() ? "?" + q : "") });
  const others = (await chrome.tabs.query({})).filter(t => t.id !== tabId).map(t => t.id);
  if (others.length) chrome.tabs.remove(others).catch(() => {});
}

// Only the tab she is actually looking at may spend time: the active tab of
// the most recently focused window. A YouTube Kids page hidden behind other
// tabs or windows still reports itself "visible" under the kiosk compositor.
async function isOnScreen(tabId) {
  try {
    const [tab, win] = await Promise.all([chrome.tabs.get(tabId), chrome.windows.getLastFocused()]);
    return tab.active && tab.windowId === win.id;
  } catch (e) {
    return false;
  }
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
        if (!(await isOnScreen(tabId))) {
          const s = await api("/api/status");
          return { balance: s.balance_seconds, paused: true };
        }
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
        lesson: msg.lesson, attempt: msg.attempt, correct: msg.correct, total: msg.total,
        note: msg.note, repeat: !!msg.repeat,
      });
      return { earned: r.earned_seconds, balance: r.balance_seconds, repeat: r.repeat };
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
  goHome(d.tabId, msg, site);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, e => sendResponse({ error: String(e) }));
  return true; // keep the channel open for the async reply
});
