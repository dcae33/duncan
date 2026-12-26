import type { Device } from "../host/devices.js";
import { openClaim, openRemedy, type OpenFolder } from "../host/openness.js";
import { strangerAnswer, type StrangerAnswer } from "../host/who-asks.js";
import { STRANGER_SCRIPT, STRANGER_STYLE, DEVICES_SCRIPT_PATH } from "./devices-script.js";
import { esc, page, THEME } from "./templates.js";

/** The pages of pairing and of the person's devices, and what the top of every page says about them. Pure. */

/** What anybody not paired is shown, at every address. */
export function strangerPage(): StrangerAnswer {
  const content = `<main><h1>Pair this device</h1>
<p>A code is shown on a device that is already paired, under &quot;Your devices&quot;. For the very first one, ask the person who set this up.</p>
<form id="pair">
<label for="code">Code</label>
<input id="code" name="code" maxlength="14" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" required>
<label for="name">A name for this device, for example &quot;my phone&quot;</label>
<input id="name" name="name" maxlength="40" autocomplete="off" required>
<button type="submit" id="go">Pair</button>
<p id="said" role="alert"></p>
</form>
<noscript><p>Pairing needs scripts to be allowed for this page.</p></noscript></main>`;
  return strangerAnswer(content, STRANGER_STYLE, STRANGER_SCRIPT);
}

/** A moment as the person reads it, in the host's own time. */
export function whenWords(at: string): string {
  const moment = new Date(at);
  return Number.isNaN(moment.getTime()) ? "at an unknown time" : moment.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const tries = (count: number): string => (count === 1 ? "1 try to get in was refused" : `${count} tries to get in were refused`);

/** The notices of a page's top: a new device, refused tries since the devices were looked at, and a certificate near its end. */
export function noticesOf(said: { newDevices: readonly Device[]; refused: number; certificateEnds?: string; closure?: { from: string; until: string; why: string } }): string {
  const notice = (text: string): string => `<p class="card notice" role="status">${text}</p>`;
  return [
    ...said.newDevices.map((device) => notice(`A new device was paired: <b>${esc(device.name)}</b>, ${esc(whenWords(device.pairedAt))}. <a href="/devices">Your devices</a>`)),
    ...(said.refused === 0 ? [] : [notice(`${tries(said.refused)} since you last looked. <a href="/devices">See from where</a>`)]),
    ...(said.closure === undefined ? [] : [notice(`The way from the network was closed from ${esc(whenWords(said.closure.from))} to ${esc(whenWords(said.closure.until))}: ${esc(said.closure.why)}`)]),
    ...(said.certificateEnds === undefined ? [] : [notice(`The host's certificate ends on <b>${esc(whenWords(said.certificateEnds))}</b>. Renew it before then, or the devices will not reach the host.`)]),
  ].join("");
}

export const DEVICES_STYLE = `
.device-name { overflow-wrap: anywhere; }
.code-shown { font: 600 1.9rem/1.3 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.06em; margin: 12px 0 4px; }
.address { overflow-wrap: anywhere; }
`;

export interface DevicesPageView {
  devices: readonly Device[];
  /** Why the devices cannot be read, in place of the list. */
  problem?: string;
  currentId: string;
  refused: { count: number; addresses: readonly string[] };
  /** The folders of the install another account of the machine can read. */
  open?: readonly OpenFolder[];
}

export function devicesStyleElement(style: string): string {
  return THEME + style + DEVICES_STYLE;
}

function openCard(found: OpenFolder): string {
  const claim = openClaim(found, (folder) => `<code class="address">${esc(folder)}</code>`, esc);
  const remedy = openRemedy(found);
  return `<div class="card notice"><p>${claim}</p>${"line" in remedy ? `<p>To close it, type in a terminal:</p><p><code class="address">${esc(remedy.line)}</code></p>` : `<p>${esc(remedy.words)}</p>`}</div>`;
}

export function renderDevicesPage(view: DevicesPageView, style: string): string {
  const refused =
    view.refused.count === 0
      ? ""
      : `<p class="card notice">${tries(view.refused.count)} since you last looked, from ${view.refused.addresses.map(esc).join(", ")}. A refused try got nothing.</p>`;
  const open = (view.open ?? []).map(openCard).join("");
  const cards = view.devices
    .map((device) => {
      const isCurrent = device.id === view.currentId;
      return `<div class="card"><p class="line-head"><b class="device-name">${esc(device.name)}</b>${isCurrent ? ' <span class="pill done">This device</span>' : ""}</p>
<p class="muted">Paired ${esc(whenWords(device.pairedAt))}. Last used ${esc(whenWords(device.lastUsedAt))}.</p>
<div class="actions"><button type="button" data-remove="${esc(device.id)}" data-name="${esc(device.name)}"${isCurrent ? " data-current" : ""} disabled>Take ${isCurrent ? "this device " : ""}off</button></div></div>`;
    })
    .join("");
  const body = `
    <p class="muted"><a href="/">&larr; Console</a></p>
    <h1>Your devices</h1>
    ${refused}${open}
    <div class="card">
      <h2>Add a device</h2>
      <p>Show a code here, then type it on the new phone or computer.</p>
      <div class="actions"><button type="button" class="primary" id="code-button" disabled>Show a code</button></div>
      <div id="code-box" hidden>
        <p class="code-shown" id="code"></p>
        <p>On the new device, open <b class="address" id="address"></b> and type this code. It works for five minutes, for one device.</p>
      </div>
      <p class="refusal" id="devices-refusal" role="alert"></p>
    </div>
    <h2>Paired</h2>
    <p class="muted">A device that is taken off can do nothing more, at once.</p>
    ${view.problem === undefined ? cards : `<p class="card">${esc(view.problem)}</p>`}
    <script src="${DEVICES_SCRIPT_PATH}"></script>`;
  return page("Your devices", body, style + DEVICES_STYLE);
}
