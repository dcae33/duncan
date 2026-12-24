/**
 * The scripts of pairing and of the devices, each a file or a page's own text the host serves. They are
 * written as the text a browser runs.
 */

import { PASS_HEADER, PASS_STORAGE } from "../host/pass.js";

export const DEVICES_SCRIPT_PATH = "/scripts/devices.js";

/** The style of the page a stranger gets, on the console's colours; the page needs nothing from any other address. */
export const STRANGER_STYLE = `
:root { --bg: #f7f7f8; --surface: #ffffff; --border: #e3e3e8; --text: #1a1a1f; --accent: #3b5bdb; --blocked: #e03131; }
@media (prefers-color-scheme: dark) { :root { --bg: #16161a; --surface: #1e1e24; --border: #2c2c34; --text: #ececf0; --accent: #748ffc; --blocked: #ff6b6b; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 17px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main { max-width: 440px; margin: 0 auto; padding: 32px 20px; }
h1 { font-size: 1.6rem; margin: 0 0 8px; }
form { display: flex; flex-direction: column; gap: 6px; }
label { margin-top: 10px; }
input { font: inherit; font-size: 1.25rem; width: 100%; min-height: 48px; padding: 8px 12px; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; }
button { font: inherit; min-height: 48px; margin-top: 16px; color: var(--surface); background: var(--accent); border: 1px solid var(--accent); border-radius: 8px; cursor: pointer; }
button:disabled { opacity: 0.6; }
input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
#said { color: var(--blocked); margin: 8px 0 0; }
`;

/** Sends the code and keeps the second value under the name the answer gives: the page itself names nothing. */
export const STRANGER_SCRIPT = `"use strict";
(function () {
  var said = document.getElementById("said");
  var button = document.getElementById("go");
  document.getElementById("pair").addEventListener("submit", function (event) {
    event.preventDefault();
    button.disabled = true;
    said.textContent = "";
    fetch("/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: document.getElementById("code").value, name: document.getElementById("name").value }) })
      .then(function (answer) {
        return answer.json().then(function (body) {
          if (!answer.ok) { said.textContent = body.error || "That did not work."; button.disabled = false; return; }
          // A browser that keeps nothing is still paired by its cookie, and the next page asks again.
          try { window.localStorage.setItem(body.keep, body.second); } catch (error) {}
          window.location.replace("/");
        });
      })
      .catch(function () { said.textContent = "The host could not be reached. Try again."; button.disabled = false; });
  });
})();
`;

/** The buttons of the devices page; the second value is put on the writes by the renewal script. */
export const DEVICES_SCRIPT = `"use strict";
(function () {
  var refusal = document.getElementById("devices-refusal");
  function send(address, body, done, button) {
    button.disabled = true;
    refusal.textContent = "";
    fetch(address, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (answer) {
        return answer.json().catch(function () { return {}; }).then(function (said) {
          button.disabled = false;
          if (!answer.ok) refusal.textContent = said.error || "The host answered " + answer.status + ": nothing was done.";
          else done(said);
        });
      })
      .catch(function () { button.disabled = false; refusal.textContent = "The host could not be reached. Nothing was done."; });
  }
  document.querySelectorAll("button[disabled]").forEach(function (button) { button.disabled = false; });
  document.addEventListener("click", function (event) {
    var button = event.target.closest("button");
    if (!button) return;
    if (button.id === "code-button") {
      send("/api/device-code", {}, function (said) {
        if (said.pausedUntil) { refusal.textContent = "Too many wrong codes. No code is taken for up to an hour."; return; }
        document.getElementById("code").textContent = said.code;
        document.getElementById("address").textContent = said.address;
        document.getElementById("code-box").hidden = false;
      }, button);
    } else if (button.hasAttribute("data-remove")) {
      if (button.hasAttribute("data-current") && !window.confirm("Take off this device? You will need a new code to use it again.")) return;
      send("/api/device-remove", { device: button.getAttribute("data-remove") }, function () { window.location.reload(); }, button);
    }
  });
})();
`;

export const PASS_RENEWAL_PATH = "/api/renew-pass";
export const PASS_RENEWAL_SCRIPT_PATH = "/scripts/pass-renewal.js";

/**
 * A browser may clear what a page stored while the cookie stays, which would take the buttons from a
 * phone that is still paired. So a page without the second value asks for a new one, and a write that
 * was refused is sent again with a fresh one: another tab may have replaced it in between.
 */
export const PASS_RENEWAL_SCRIPT = `"use strict";
(function () {
  var PASS = ${JSON.stringify({ header: PASS_HEADER, storage: PASS_STORAGE, path: PASS_RENEWAL_PATH })};
  var sent = window.fetch;
  var asking;
  function kept() {
    try { return window.localStorage.getItem(PASS.storage); } catch (error) { return null; }
  }
  function renewed(stale) {
    var held = kept();
    if (held && held !== stale) return Promise.resolve(held);
    if (!asking) {
      asking = sent(PASS.path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
        .then(function (answer) { return answer.ok ? answer.json() : {}; })
        .then(function (body) { if (body.second) window.localStorage.setItem(PASS.storage, body.second); return body.second || null; })
        .catch(function () { return null; })
        .then(function (value) { asking = undefined; return value; });
    }
    return asking;
  }
  window.fetch = function (address, options) {
    if (!options || options.method !== "POST" || String(address).indexOf("/api/") !== 0) return sent(address, options);
    function attempt(value, left) {
      var headers = {};
      Object.keys(options.headers || {}).forEach(function (name) { headers[name] = options.headers[name]; });
      if (value) headers[PASS.header] = value;
      return sent(address, { method: "POST", headers: headers, body: options.body }).then(function (answer) {
        if (answer.status !== 403 || left === 0) return answer;
        return renewed(value).then(function (next) { return next ? attempt(next, left - 1) : answer; });
      });
    }
    var held = kept();
    return held ? attempt(held, 3) : renewed(null).then(function (value) { return attempt(value, 3); });
  };
  if (!kept()) renewed(null);
})();
`;
