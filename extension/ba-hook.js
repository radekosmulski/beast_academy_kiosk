// Runs in Beast Academy's own page context (world: MAIN) so it can see the
// site's network traffic. It wraps fetch and XMLHttpRequest and forwards a
// copy of lesson-related responses to ba-bridge.js via postMessage.
// It never changes requests or responses.
(() => {
  const TAG = "__mathMinutes";
  const MAX = 500000; // truncate very large bodies
  // Only lesson and Lab traffic is forwarded; Beast Academy also loads ~1 MB
  // comic pages from /api/library that we have no use for.
  const FORWARD = /\/api\/(trainer|lab)\//i;

  const clip = s => (typeof s === "string" && s.length > MAX ? s.slice(0, MAX) : s);
  const post = evt => {
    try { window.postMessage({ [TAG]: true, ...evt }, location.origin); } catch (e) {}
  };
  const bodyText = b => (typeof b === "string" ? b : b instanceof URLSearchParams ? b.toString() : null);
  const urlOf = input =>
    typeof Request !== "undefined" && input instanceof Request ? input.url : String(input);

  // fetch
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const res = await origFetch.apply(this, arguments);
    try {
      const url = urlOf(input);
      if (FORWARD.test(url)) {
        const method = (init && init.method) || (input && input.method) || "GET";
        const reqBody = clip(bodyText(init && init.body));
        res.clone().text().then(text => post({
          kind: "http", via: "fetch", url, method, status: res.status,
          reqBody, body: clip(text), t: Date.now(),
        })).catch(() => {});
      }
    } catch (e) {}
    return res;
  };

  // XMLHttpRequest (Beast Academy's app uses this)
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mm = { method, url: String(url) };
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const info = this.__mm;
    if (info && FORWARD.test(info.url)) {
      info.reqBody = clip(bodyText(body));
      this.addEventListener("load", () => {
        try {
          const text = this.responseType === "" || this.responseType === "text"
            ? this.responseText
            : this.responseType === "json" ? JSON.stringify(this.response) : null;
          if (text == null) return;
          post({ kind: "http", via: "xhr", url: new URL(info.url, location.href).href,
                 method: info.method, status: this.status, reqBody: info.reqBody,
                 body: clip(text), t: Date.now() });
        } catch (e) {}
      });
    }
    return origSend.apply(this, arguments);
  };
})();
