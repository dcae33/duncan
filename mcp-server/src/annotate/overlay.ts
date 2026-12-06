/**
 * The overlay: the script the proxy injects into someone else's page.
 *
 * It shares a document with an application it knows nothing about, so isolation is the requirement
 * rather than a nicety. Three things go wrong when an injected overlay is merely careful instead of
 * isolated, and each is addressed here on purpose:
 *
 *   Styles. Contained rather than prefixed. Everything the overlay renders lives inside a closed
 *   shadow root, so the app's stylesheets cannot reach in and the overlay's cannot leak out. A prefix
 *   convention is a promise; a shadow boundary is a mechanism. `all: initial` on the host stops the
 *   inherited properties — font, colour, direction — that cross a shadow boundary anyway.
 *
 *   Stacking. The host's geometry is pinned with `!important` inline properties, which outrank even
 *   an `!important` author rule, because the app is entitled to have a `div { display: none }` in its
 *   own stylesheet and the overlay is the guest.
 *
 *   Events. While the operator is selecting, the pointer must not reach the page — clicking to choose
 *   an element must not also submit the app's form. The handlers are registered on `window` in the
 *   capture phase and stop propagation there, which is upstream of anything the app has bound to a
 *   descendant. Events aimed at the overlay's own controls are recognised by their composed path and
 *   let through, or the overlay's buttons would swallow their own clicks.
 *
 * It is dependency-free, and that is a budget rather than a preference: every kilobyte and every
 * global is borrowed from a page that did not ask for them. It never assigns `innerHTML`, so a page
 * enforcing Trusted Types keeps enforcing it — the proxy relaxes what the overlay genuinely needs
 * (see headers.ts) and nothing more.
 *
 * Its own traffic is same-origin by construction: it was served by the proxy that served the page, so
 * it posts back to that same origin and none of the cross-origin problems that decided this transport
 * apply to it.
 *
 * The element description is NOT here. `overlayScript` takes the capture source as an argument, so
 * this module owns isolation and interaction and mark.ts owns what a mark says — and the isolation
 * can be tested against a stub capture that has no opinions.
 */

/** Reserved paths the proxy answers itself and never forwards upstream. */
export const OVERLAY_ROUTE = "/__annotate__/overlay.js";
export const MARK_ROUTE = "/__annotate__/mark";

/** Everything under here belongs to the proxy. Namespaced to be improbable in a real app's routes. */
export const RESERVED_PREFIX = "/__annotate__/";

/**
 * The tag injected into every document. Same-origin by construction: the src is a path this proxy
 * serves, on the origin the browser already trusts for this page.
 */
export const OVERLAY_SNIPPET = `<script src="${OVERLAY_ROUTE}" defer data-annotation-proxy></script>`;

/**
 * The overlay's stylesheet. Lives inside the shadow root, so these selectors cannot match anything in
 * the app's tree no matter how generic they look.
 */
const OVERLAY_CSS = `
:host { all: initial; }
.highlight {
  position: fixed; pointer-events: none; box-sizing: border-box;
  outline: 2px solid #ff2d55; background: rgba(255,45,85,0.10);
  display: none; border-radius: 2px;
}
.badge {
  position: fixed; pointer-events: none; display: none;
  font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  background: #ff2d55; color: #fff; padding: 2px 6px; border-radius: 3px;
  max-width: 60vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.launcher {
  position: fixed; right: 16px; bottom: 16px; pointer-events: auto;
  font: 12px/1 ui-sans-serif, system-ui, sans-serif;
  background: #111; color: #fff; border: 1px solid #444; border-radius: 999px;
  padding: 8px 14px; cursor: pointer;
}
.launcher[data-active="yes"] { background: #ff2d55; border-color: #ff2d55; }
.panel {
  position: fixed; right: 16px; bottom: 60px; width: 320px; display: none;
  pointer-events: auto; background: #111; color: #eee; border: 1px solid #444;
  border-radius: 6px; padding: 12px; font: 12px/1.5 ui-sans-serif, system-ui, sans-serif;
}
.panel[data-open="yes"] { display: block; }
.target {
  font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #ff9db4; word-break: break-all; margin-bottom: 8px;
}
.ladder { display: flex; gap: 8px; margin-bottom: 8px; }
.ladder button {
  flex: 1; cursor: pointer; border-radius: 4px; padding: 4px 8px;
  font: 11px/1.4 ui-sans-serif, system-ui, sans-serif;
  background: #2a2a2a; color: #eee; border: 1px solid #555;
}
.ladder button:disabled { opacity: 0.4; cursor: default; }
.chooser { display: none; margin-bottom: 8px; }
.chooser[data-plural="yes"] { display: block; }
.label { color: #9ad; margin-bottom: 4px; }
.choice {
  display: block; width: 100%; text-align: left; cursor: pointer; margin-top: 2px;
  font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  background: #1b1b1b; color: #ff9db4; border: 1px solid #444; border-radius: 3px; padding: 3px 6px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.note {
  width: 100%; box-sizing: border-box; min-height: 72px; resize: vertical;
  background: #1b1b1b; color: #eee; border: 1px solid #444; border-radius: 4px;
  padding: 6px; font: 12px/1.5 ui-sans-serif, system-ui, sans-serif;
}
.row { display: flex; gap: 8px; margin-top: 8px; }
.row button {
  flex: 1; cursor: pointer; border-radius: 4px; padding: 6px 10px;
  font: 12px/1 ui-sans-serif, system-ui, sans-serif;
  background: #2a2a2a; color: #eee; border: 1px solid #555;
}
.row button.primary { background: #ff2d55; border-color: #ff2d55; color: #fff; }
.status { margin-top: 8px; min-height: 14px; color: #9ad; }
`;

/**
 * Build the overlay script.
 *
 * Written as ES5-flavoured source on purpose: it runs in whatever browser the operator has pointed at
 * whatever dev server they are running, and it is not going through a build step. `captureSource` is
 * inlined into the closure and must define `__annotateBuildMark(element, note)`.
 */
export function overlayScript(captureSource: string): string {
  return `(function () {
  "use strict";

  // A dev server can serve the same document to a page that then fetches itself. Two overlays in one
  // document is two competing selection layers, so the second one stands down.
  if (window.__annotationProxyOverlay) { return; }
  window.__annotationProxyOverlay = true;

  var MARK_ROUTE = ${JSON.stringify(MARK_ROUTE)};
  var doc = document;

${captureSource}

  // ---------------------------------------------------------------------------
  // The host: the app's only view of the overlay, and pinned so the app cannot bury it.
  // ---------------------------------------------------------------------------
  var host = doc.createElement("div");
  host.setAttribute("data-annotation-proxy", "host");

  function pin(name, value) { host.style.setProperty(name, value, "important"); }
  pin("position", "fixed");
  pin("top", "0"); pin("left", "0"); pin("right", "0"); pin("bottom", "0");
  pin("width", "100%"); pin("height", "100%");
  pin("margin", "0"); pin("padding", "0"); pin("border", "0");
  pin("display", "block"); pin("visibility", "visible"); pin("opacity", "1");
  // The maximum a browser will honour. An app that wants to be above this has to try harder than any
  // app tries by accident.
  pin("z-index", "2147483647");
  // Transform and filter both create a containing block that would trap a fixed-position child, and
  // an app-wide "filter: none" is not something one can rely on.
  pin("transform", "none"); pin("filter", "none");
  // The whole layer is transparent to the pointer; only the controls below opt back in.
  pin("pointer-events", "none");

  // Closed: the app cannot reach in through .shadowRoot, so it cannot restyle or read the overlay
  // even by accident.
  var root = host.attachShadow({ mode: "closed" });

  var style = doc.createElement("style");
  style.textContent = ${JSON.stringify(OVERLAY_CSS)};
  root.appendChild(style);

  function make(tag, cls) {
    var el = doc.createElement(tag);
    if (cls) { el.setAttribute("class", cls); }
    root.appendChild(el);
    return el;
  }

  var highlight = make("div", "highlight");
  var badge = make("div", "badge");
  var launcher = make("button", "launcher");
  launcher.textContent = "Mark";

  var panel = make("div", "panel");
  var target = doc.createElement("div"); target.setAttribute("class", "target"); panel.appendChild(target);

  var ladder = doc.createElement("div"); ladder.setAttribute("class", "ladder"); panel.appendChild(ladder);
  var stepUp = doc.createElement("button"); stepUp.textContent = "\\u2191 parent";
  var stepDown = doc.createElement("button"); stepDown.textContent = "\\u2193 back";
  ladder.appendChild(stepUp); ladder.appendChild(stepDown);

  var chooser = doc.createElement("div"); chooser.setAttribute("class", "chooser"); panel.appendChild(chooser);
  var chooserLabel = doc.createElement("div"); chooserLabel.setAttribute("class", "label");
  chooserLabel.textContent = "also under the pointer:"; chooser.appendChild(chooserLabel);
  var choices = doc.createElement("div"); chooser.appendChild(choices);

  var note = doc.createElement("textarea"); note.setAttribute("class", "note");
  note.setAttribute("placeholder", "What is wrong with this?"); panel.appendChild(note);
  var row = doc.createElement("div"); row.setAttribute("class", "row"); panel.appendChild(row);
  var save = doc.createElement("button"); save.setAttribute("class", "primary"); save.textContent = "Save mark";
  var cancel = doc.createElement("button"); cancel.textContent = "Cancel";
  row.appendChild(save); row.appendChild(cancel);
  var status = doc.createElement("div"); status.setAttribute("class", "status"); panel.appendChild(status);

  doc.documentElement.appendChild(host);

  // ---------------------------------------------------------------------------
  // State: idle -> selecting -> noting -> idle
  // ---------------------------------------------------------------------------
  var mode = "idle";
  var current = null;
  // Where stepping up came from, so stepping back down lands on the element that was actually
  // picked rather than on a guess about which child was meant.
  var trail = [];

  function show(el, visible) { el.style.setProperty("display", visible ? "block" : "none"); }

  // ---------------------------------------------------------------------------
  // Holding the page still while the picker is armed.
  //
  // A frozen frame is pickable and a moving one is luck: the element under the pointer at mousedown
  // is not always the one under it at mouseup, and what the mark records about how something looked
  // is whatever frame it happened to catch. So the page stops moving from the moment the picker is
  // armed until the mark is saved or abandoned, and then it resumes — the app is a guest's to
  // borrow, not to change.
  //
  // Animations pause where they are. Transitions have no pause in CSS at all, so declaring none ends
  // any in flight at their final value; both leave a page that is still, which is what picking
  // needs. An app's own !important rule on a more specific selector outranks this one, which is the
  // honest limit of doing it with a stylesheet rather than by reaching into the app's animations.
  // ---------------------------------------------------------------------------
  var FREEZE_CSS = "*, *::before, *::after { animation-play-state: paused !important; transition: none !important; }";
  var freeze = null;

  function holdStill(still) {
    if (still && !freeze) {
      freeze = doc.createElement("style");
      freeze.setAttribute("data-annotation-proxy", "freeze");
      freeze.textContent = FREEZE_CSS;
      doc.documentElement.appendChild(freeze);
      return;
    }
    if (!still && freeze) {
      if (freeze.parentNode && freeze.parentNode.removeChild) { freeze.parentNode.removeChild(freeze); }
      freeze = null;
    }
  }

  function setMode(next) {
    mode = next;
    launcher.setAttribute("data-active", next === "idle" ? "no" : "yes");
    launcher.textContent = next === "idle" ? "Mark" : "Cancel marking";
    if (next !== "noting") { panel.setAttribute("data-open", "no"); show(panel, false); }
    if (next === "idle") { show(highlight, false); show(badge, false); current = null; trail.length = 0; }
    holdStill(next !== "idle");
  }

  setMode("idle");

  function attr(el, name) { return el && el.getAttribute ? el.getAttribute(name) : null; }

  /**
   * An element in one line, using the fields the saved mark already records for an ancestor — tag,
   * id, classes, test id, role. Deliberately the same vocabulary in both places: a step read here
   * and the same step read back in a stored mark have to be recognisable as the same thing.
   */
  function describe(el) {
    if (!el || !el.tagName) { return "?"; }
    var text = String(el.tagName).toLowerCase();
    var id = attr(el, "id");
    if (id) { text += "#" + id; }
    var classes = attr(el, "class");
    if (classes) {
      var names = String(classes).split(/\\s+/);
      // Three is enough to recognise something; a utility-class stack of thirty is not a label.
      for (var c = 0; c < names.length && c < 3; c++) { if (names[c]) { text += "." + names[c]; } }
    }
    var testId = attr(el, "data-testid");
    if (testId) { text += "[" + testId + "]"; }
    var role = attr(el, "role");
    if (role) { text += "(" + role + ")"; }
    return text;
  }

  // ---------------------------------------------------------------------------
  // Correcting a pick, which is the difference between a mark on the right element and a mark on
  // whatever happened to be on top. Two ways, because there are two ways to be wrong: the click
  // landed on a sibling painted over the thing meant, or it landed inside the thing meant.
  // ---------------------------------------------------------------------------
  function pick(el, fromClick) {
    current = el;
    if (fromClick) { trail.length = 0; }
    target.textContent = describe(el);
    drawHighlight(el);
    stepUp.disabled = !(el && el.parentElement);
    stepDown.disabled = trail.length === 0;
  }

  function offer(elements) {
    while (choices.firstChild) { choices.removeChild(choices.firstChild); }
    // One element under the pointer is the ordinary case, and it needs no chooser.
    chooser.setAttribute("data-plural", elements.length > 1 ? "yes" : "no");
    if (elements.length < 2) { return; }
    for (var i = 0; i < elements.length; i++) { choices.appendChild(choiceFor(elements[i])); }
  }

  function choiceFor(el) {
    var button = doc.createElement("button");
    button.setAttribute("class", "choice");
    button.textContent = describe(el);
    button.addEventListener("click", function (event) {
      if (event.stopPropagation) { event.stopPropagation(); }
      pick(el, true);
    });
    return button;
  }

  stepUp.addEventListener("click", function (event) {
    if (event.stopPropagation) { event.stopPropagation(); }
    if (!current || !current.parentElement) { return; }
    trail.push(current);
    pick(current.parentElement, false);
  });

  stepDown.addEventListener("click", function (event) {
    if (event.stopPropagation) { event.stopPropagation(); }
    if (trail.length === 0) { return; }
    pick(trail.pop(), false);
  });

  function drawHighlight(el) {
    if (!el.getBoundingClientRect) { return; }
    var box = el.getBoundingClientRect();
    highlight.style.setProperty("top", box.top + "px");
    highlight.style.setProperty("left", box.left + "px");
    highlight.style.setProperty("width", box.width + "px");
    highlight.style.setProperty("height", box.height + "px");
    show(highlight, true);
    badge.style.setProperty("top", Math.max(0, box.top - 18) + "px");
    badge.style.setProperty("left", box.left + "px");
    badge.textContent = describe(el);
    show(badge, true);
  }

  // ---------------------------------------------------------------------------
  // Events: taken in the capture phase on window, which is upstream of anything the app bound to a
  // descendant. Anything aimed at the overlay's own controls is recognised and let through.
  // ---------------------------------------------------------------------------
  function insideOverlay(event) {
    if (event.composedPath) {
      var path = event.composedPath();
      for (var i = 0; i < path.length; i++) { if (path[i] === host) { return true; } }
    }
    return event.target === host;
  }

  function swallow(event) {
    if (event.preventDefault) { event.preventDefault(); }
    if (event.stopPropagation) { event.stopPropagation(); }
    if (event.stopImmediatePropagation) { event.stopImmediatePropagation(); }
  }

  function elementAt(event) {
    if (!doc.elementFromPoint) { return null; }
    // The host is pointer-events:none, so this returns the app's element rather than the overlay's.
    return doc.elementFromPoint(event.clientX, event.clientY);
  }

  /**
   * Everything at the point, not just what is on top.
   *
   * The topmost element is only sometimes the one meant. A card behind a full-bleed link, a label
   * under its own input, a tooltip painted over the control it describes — in all of them the thing
   * worth marking is behind something, and a picker that silently takes the top one is a picker the
   * operator has to fight. So the whole stack is offered and the top one is merely the default.
   */
  function stackAt(event) {
    if (!doc.elementsFromPoint) {
      var only = elementAt(event);
      return only ? [only] : [];
    }
    var found = doc.elementsFromPoint(event.clientX, event.clientY) || [];
    var app = [];
    for (var i = 0; i < found.length; i++) {
      // The host is pointer-events:none and should not be here at all; a mark on the overlay itself
      // would be nonsense, so it is dropped rather than trusted to be absent.
      if (found[i] !== host) { app.push(found[i]); }
    }
    return app;
  }

  function onPointer(event) {
    if (mode === "idle" || insideOverlay(event)) { return; }
    swallow(event);
    if (mode !== "selecting") { return; }
    var found = elementAt(event);
    if (found) { current = found; drawHighlight(found); }
  }

  function onClick(event) {
    if (mode === "idle" || insideOverlay(event)) { return; }
    swallow(event);
    if (mode !== "selecting") { return; }
    var stack = stackAt(event);
    var found = stack.length > 0 ? stack[0] : elementAt(event) || current;
    if (!found) { return; }
    offer(stack);
    pick(found, true);
    note.value = "";
    status.textContent = "";
    setMode("noting");
    panel.setAttribute("data-open", "yes");
    show(panel, true);
    if (note.focus) { note.focus(); }
  }

  function onKey(event) {
    if (mode !== "idle" && event.key === "Escape") { swallow(event); setMode("idle"); }
  }

  var POINTER_EVENTS = ["mousemove", "mouseover", "mouseout", "mousedown", "mouseup", "pointerdown", "pointerup"];
  for (var e = 0; e < POINTER_EVENTS.length; e++) {
    window.addEventListener(POINTER_EVENTS[e], onPointer, true);
  }
  window.addEventListener("click", onClick, true);
  window.addEventListener("dblclick", onClick, true);
  window.addEventListener("contextmenu", onClick, true);
  window.addEventListener("keydown", onKey, true);

  // The overlay's own controls must be invisible to the page. A click on Mark used to close the
  // very menus and popovers worth marking: the click was stopped, but the mousedown before it was
  // not, and a button takes focus on mousedown — so the app's click-outside listener fired and the
  // focused element blurred before picking could begin. Everything a pointer does to a control
  // stops here; the down events also keep focus where it is, except in the note, which needs it.
  var ISOLATED_EVENTS = ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "click", "dblclick", "contextmenu"];
  var DOWN_EVENTS = { pointerdown: true, mousedown: true, touchstart: true };
  function isolate(control, keepsFocus) {
    for (var i = 0; i < ISOLATED_EVENTS.length; i++) {
      (function (type) {
        control.addEventListener(type, function (event) {
          if (event.stopPropagation) { event.stopPropagation(); }
          if (DOWN_EVENTS[type] && !keepsFocus && event.preventDefault) { event.preventDefault(); }
        });
      })(ISOLATED_EVENTS[i]);
    }
  }
  isolate(launcher, false);
  isolate(panel, true);

  launcher.addEventListener("click", function (event) {
    if (event.stopPropagation) { event.stopPropagation(); }
    setMode(mode === "idle" ? "selecting" : "idle");
  });

  cancel.addEventListener("click", function (event) {
    if (event.stopPropagation) { event.stopPropagation(); }
    setMode("idle");
  });

  save.addEventListener("click", function (event) {
    if (event.stopPropagation) { event.stopPropagation(); }
    if (!current) { return; }
    var mark = __annotateBuildMark(current, note.value);
    status.textContent = "saving...";
    window.fetch(MARK_ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(mark)
    }).then(function (response) {
      // Said plainly either way. A mark the operator believes was saved and was not is worse than no
      // mark at all: they stop describing the problem and start waiting for a fix.
      status.textContent = response && response.ok ? "mark saved" : "mark REJECTED by the proxy";
      if (response && response.ok) { setMode("idle"); }
    })["catch"](function () {
      status.textContent = "mark NOT saved — the proxy did not answer";
    });
  });
})();
`;
}
