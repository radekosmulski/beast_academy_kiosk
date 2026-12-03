// Runs in Beast Academy's own page context (world: MAIN) so it can see the
// site's network traffic. It wraps fetch, XMLHttpRequest and WebSocket and
// forwards a copy of each JSON-ish message to ba-bridge.js via postMessage.
// It never changes requests or responses.
(() => {
  const TAG = "__mathMinutes";
  const MAX = 200000; // truncate very large bodies

  const clip = s => (typeof s === "string" && s.length > MAX ? s.slice(0, MAX) : s);
  const post = evt => {
    try { window.postMessage({ [TAG]: true, ...evt }, location.origin); } catch (e) {}
  };
  const bodyText = b => (typeof b === "string" ? b : b instanceof URLSearchParams ? b.toString() : null);
  const interesting = ct => !ct || /json|text|graphql/i.test(ct);

  // fetch
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const res = await origFetch.apply(this, arguments);
    try {
      const url = typeof input === "string" ? input : input && input.url;
      const method = (init && init.method) || (input && input.method) || "GET";
      const reqBody = clip(bodyText(init && init.body));
      if (interesting(res.headers.get("content-type"))) {
        res.clone().text().then(text => post({
          kind: "http", via: "fetch", url: String(url), method, status: res.status,
          reqBody, body: clip(text), t: Date.now(),
        })).catch(() => {});
      }
    } catch (e) {}
    return res;
  };

  // XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mm = { method, url: String(url) };
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const info = this.__mm || {};
    info.reqBody = clip(bodyText(body));
    this.addEventListener("load", () => {
      try {
        if (!interesting(this.getResponseHeader("content-type"))) return;
        const text = this.responseType === "" || this.responseType === "text"
          ? this.responseText
          : this.responseType === "json" ? JSON.stringify(this.response) : null;
        if (text == null) return;
        post({ kind: "http", via: "xhr", url: info.url, method: info.method,
               status: this.status, reqBody: info.reqBody, body: clip(text), t: Date.now() });
      } catch (e) {}
    });
    return origSend.apply(this, arguments);
  };

  // WebSocket
  const OrigWS = window.WebSocket;
  if (OrigWS) {
    window.WebSocket = function (url, protocols) {
      const ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
      ws.addEventListener("message", ev => {
        if (typeof ev.data === "string") {
          post({ kind: "ws-in", url: String(url), body: clip(ev.data), t: Date.now() });
        }
      });
      const origWsSend = ws.send;
      ws.send = function (data) {
        if (typeof data === "string") {
          post({ kind: "ws-out", url: String(url), body: clip(data), t: Date.now() });
        }
        return origWsSend.apply(this, arguments);
      };
      return ws;
    };
    window.WebSocket.prototype = OrigWS.prototype;
    Object.assign(window.WebSocket, {
      CONNECTING: OrigWS.CONNECTING, OPEN: OrigWS.OPEN,
      CLOSING: OrigWS.CLOSING, CLOSED: OrigWS.CLOSED,
    });
  }
})();
