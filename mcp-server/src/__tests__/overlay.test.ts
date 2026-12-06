/**
 * The overlay's isolation, tested by running it.
 *
 * The tempting shortcut is to assert that the source string contains "attachShadow". That passes for
 * a script that throws on line one, and the overlay's whole job is to survive contact with a page it
 * knows nothing about. So the script is executed here against a stub DOM small enough to read — one
 * that records what was created, where it was attached, which styles were pinned and which listeners
 * were registered in which phase. Running it also means a syntax error in the browser source fails
 * this suite rather than the operator's afternoon.
 *
 * The stub is deliberately not a DOM implementation. It is a recorder with just enough surface for
 * the overlay to run, and the assertions are about the overlay's decisions rather than about rendered
 * pixels. Where a real browser is the only honest arbiter — that a shadow boundary really does block
 * a stylesheet — the test asserts the mechanism was used, which is the thing under this file's
 * control.
 */

import { overlayScript, OVERLAY_SNIPPET, OVERLAY_ROUTE, MARK_ROUTE } from "../annotate/overlay";
import { MARK_CAPTURE_SOURCE } from "../annotate/mark";

/** A capture source with no opinions, so this file tests isolation and nothing else. */
const STUB_CAPTURE = `  function __annotateBuildMark(element, note) {
    return { tag: element.tagName, note: note };
  }`;

// ---------------------------------------------------------------------------
// The stub DOM
// ---------------------------------------------------------------------------

interface Registered {
  type: string;
  handler: (event: any) => void;
  capture: boolean;
}

class StubStyle {
  readonly set = new Map<string, { value: string; priority: string }>();
  setProperty(name: string, value: string, priority = ""): void {
    this.set.set(name, { value, priority });
  }
  getPropertyValue(name: string): string {
    return this.set.get(name)?.value ?? "";
  }
}

class StubNode {
  readonly children: StubNode[] = [];
  readonly attributes = new Map<string, string>();
  readonly style = new StubStyle();
  readonly listeners: Registered[] = [];
  parent: StubNode | null = null;
  shadow: StubNode | null = null;
  disabled = false;
  shadowMode: string | null = null;
  textContent = "";
  value = "";
  focused = false;
  rect = { top: 10, left: 20, width: 100, height: 40 };

  constructor(readonly tagName: string) {}

  appendChild(child: StubNode): StubNode {
    this.children.push(child);
    child.parent = this;
    return child;
  }
  removeChild(child: StubNode): StubNode {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    child.parent = null;
    return child;
  }
  get firstChild(): StubNode | null {
    return this.children[0] ?? null;
  }
  get parentNode(): StubNode | null {
    return this.parent;
  }
  get parentElement(): StubNode | null {
    return this.parent;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  attachShadow(init: { mode: string }): StubNode {
    this.shadowMode = init.mode;
    this.shadow = new StubNode("#shadow-root");
    this.shadow.parent = this;
    return this.shadow;
  }
  addEventListener(type: string, handler: (event: any) => void, capture = false): void {
    this.listeners.push({ type, handler, capture: capture === true });
  }
  getBoundingClientRect(): { top: number; left: number; width: number; height: number } {
    return this.rect;
  }
  focus(): void {
    this.focused = true;
  }
  /** Every node in this subtree, shadow trees included. */
  descendants(): StubNode[] {
    const found: StubNode[] = [];
    const walk = (node: StubNode): void => {
      for (const child of node.children) {
        found.push(child);
        walk(child);
      }
      if (node.shadow) {
        found.push(node.shadow);
        walk(node.shadow);
      }
    };
    walk(this);
    return found;
  }
  find(tag: string, cls?: string): StubNode | undefined {
    return this.descendants().find(
      (node) => node.tagName === tag && (cls === undefined || node.getAttribute("class") === cls),
    );
  }
}

interface Harness {
  window: any;
  document: any;
  documentElement: StubNode;
  /** The app's outermost element — everything the app owns hangs off this. */
  appRoot: StubNode;
  card: StubNode;
  appElement: StubNode;
  host: StubNode;
  shadow: StubNode;
  windowListeners: Registered[];
  documentListeners: Registered[];
  posts: { url: string; init: any }[];
  fire(type: string, event?: Record<string, unknown>): { stopped: number; prevented: number };
  click(node: StubNode | undefined): void;
  /** The two ladder buttons, in the order they were built: up, then back down. */
  ladder(): { up: StubNode; down: StubNode };
  /** What the chooser is currently offering, if anything. */
  offered(): StubNode[];
  target(): string;
  /** The stylesheet that holds the app still, when one is installed. */
  freeze(): StubNode | undefined;
}

/**
 * Boot the overlay against a fresh stub page and hand back everything it touched.
 *
 * The page is a small nest rather than one element, because two of the things under test are about
 * relationships: which element the pointer is over when several overlap, and which one is meant when
 * the pointer is inside the thing meant. Neither is expressible against a flat page.
 */
function boot(capture: string = STUB_CAPTURE): Harness {
  const documentElement = new StubNode("html");

  const appRoot = new StubNode("main");
  appRoot.setAttribute("id", "page");
  const card = new StubNode("div");
  card.setAttribute("class", "card card--offer");
  card.setAttribute("data-testid", "offer-card");
  card.setAttribute("role", "group");
  const appElement = new StubNode("button");
  appElement.setAttribute("id", "buy");

  documentElement.appendChild(appRoot);
  appRoot.appendChild(card);
  card.appendChild(appElement);

  const windowListeners: Registered[] = [];
  const documentListeners: Registered[] = [];
  const posts: { url: string; init: any }[] = [];

  const documentStub: any = {
    documentElement,
    createElement: (tag: string) => new StubNode(tag),
    elementFromPoint: () => appElement,
    // Reassignable, the way `fetch` is: what is at the click point is a property of the page, and a
    // test that needs a stacked one says so.
    elementsFromPoint: () => [appElement],
    addEventListener: (type: string, handler: any, capture2 = false) =>
      documentListeners.push({ type, handler, capture: capture2 === true }),
  };

  const windowStub: any = {
    addEventListener: (type: string, handler: any, capture2 = false) =>
      windowListeners.push({ type, handler, capture: capture2 === true }),
    location: { href: "http://127.0.0.1:7318/checkout" },
    devicePixelRatio: 2,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    fetch: (url: string, init: any) => {
      posts.push({ url, init });
      return Promise.resolve({ ok: true });
    },
  };

  // Only `window` and `document` are free identifiers in the overlay source. Everything else it uses
  // it reaches through one of those two, which is what makes this harness possible at all.
  // eslint-disable-next-line no-new-func
  new Function("window", "document", overlayScript(capture))(windowStub, documentStub);

  const host = documentElement.children.find((child) => child.getAttribute("data-annotation-proxy") === "host")!;

  const fire = (type: string, event: Record<string, unknown> = {}): { stopped: number; prevented: number } => {
    let stopped = 0;
    let prevented = 0;
    const payload = {
      type,
      clientX: 30,
      clientY: 40,
      target: appElement,
      composedPath: () => [appElement, documentElement],
      stopPropagation: () => {
        stopped += 1;
      },
      stopImmediatePropagation: () => {
        stopped += 1;
      },
      preventDefault: () => {
        prevented += 1;
      },
      ...event,
    };
    for (const registered of windowListeners) {
      if (registered.type === type) registered.handler(payload);
    }
    return { stopped, prevented };
  };

  const click = (node: StubNode | undefined): void => {
    for (const registered of node!.listeners) {
      if (registered.type === "click") registered.handler({ stopPropagation: () => {} });
    }
  };

  const shadow = host.shadow!;

  return {
    window: windowStub,
    document: documentStub,
    documentElement,
    appRoot,
    card,
    appElement,
    host,
    shadow,
    windowListeners,
    documentListeners,
    posts,
    fire,
    click,
    ladder: () => {
      const row = shadow.find("div", "ladder")!;
      return { up: row.children[0], down: row.children[1] };
    },
    offered: () => shadow.descendants().filter((node) => node.getAttribute("class") === "choice"),
    target: () => shadow.find("div", "target")!.textContent,
    freeze: () =>
      documentElement.children.find((child) => child.getAttribute("data-annotation-proxy") === "freeze"),
  };
}

// ---------------------------------------------------------------------------

describe("the injected snippet", () => {
  it("points at a path on the origin that served the page", () => {
    expect(OVERLAY_SNIPPET).toContain(OVERLAY_ROUTE);
    expect(OVERLAY_SNIPPET).toContain("defer");
    // Relative, so the overlay is same-origin with the app whatever port the proxy landed on.
    expect(OVERLAY_ROUTE.startsWith("/")).toBe(true);
    expect(MARK_ROUTE.startsWith("/")).toBe(true);
  });
});

describe("the overlay runs and installs itself", () => {
  it("boots without throwing and attaches exactly one host to the document element", () => {
    const page = boot();
    const hosts = page.documentElement.children.filter(
      (child) => child.getAttribute("data-annotation-proxy") === "host",
    );
    expect(hosts).toHaveLength(1);
  });

  it("stands down rather than installing twice in one document", () => {
    const documentElement = new StubNode("html");
    const listeners: Registered[] = [];
    const windowStub: any = {
      addEventListener: (type: string, handler: any, capture = false) =>
        listeners.push({ type, handler, capture: capture === true }),
      location: { href: "http://x/" },
      fetch: () => Promise.resolve({ ok: true }),
    };
    const documentStub: any = {
      documentElement,
      createElement: (tag: string) => new StubNode(tag),
      elementFromPoint: () => null,
      addEventListener: () => {},
    };

    const source = overlayScript(STUB_CAPTURE);
    new Function("window", "document", source)(windowStub, documentStub);
    new Function("window", "document", source)(windowStub, documentStub);

    // Two overlays in one document is two competing selection layers.
    expect(documentElement.children).toHaveLength(1);
  });
});

describe("stacking that the app cannot bury", () => {
  it("pins the host's layout with !important, which outranks the app's own !important rules", () => {
    const { host } = boot();
    for (const property of ["position", "z-index", "pointer-events", "display", "transform", "filter"]) {
      expect(host.style.set.get(property)?.priority).toBe("important");
    }
    expect(host.style.getPropertyValue("position")).toBe("fixed");
    expect(host.style.getPropertyValue("z-index")).toBe("2147483647");
  });

  it("keeps the layer transparent to the pointer so the app stays usable and hit-testing works", () => {
    const { host } = boot();
    expect(host.style.getPropertyValue("pointer-events")).toBe("none");
  });

  it("neutralises transform and filter, which would otherwise trap its fixed positioning", () => {
    const { host } = boot();
    expect(host.style.getPropertyValue("transform")).toBe("none");
    expect(host.style.getPropertyValue("filter")).toBe("none");
  });
});

describe("styles that cannot cross in either direction", () => {
  it("renders everything inside a closed shadow root", () => {
    const { host, shadow } = boot();
    expect(host.shadowMode).toBe("closed");
    expect(shadow.children.length).toBeGreaterThan(0);
  });

  it("puts its stylesheet inside the shadow root and nowhere else", () => {
    const page = boot();
    const styles = page.documentElement.descendants().filter((node) => node.tagName === "style");
    expect(styles).toHaveLength(1);
    expect(styles[0].parent).toBe(page.shadow);
    expect(styles[0].textContent).toContain(".highlight");
  });

  it("adds nothing to the app's own tree beyond the single host element", () => {
    const page = boot();
    expect(page.documentElement.children).toEqual([page.appRoot, page.host]);
    expect(page.host.children).toHaveLength(0); // its content is in the shadow tree, not here
  });

  it("blocks inherited properties from crossing the boundary", () => {
    const page = boot();
    const style = page.documentElement.descendants().find((node) => node.tagName === "style")!;
    // Font, colour and direction inherit through a shadow boundary; `all: initial` is what stops them.
    expect(style.textContent).toContain(":host { all: initial; }");
  });
});

describe("events while the operator is selecting", () => {
  it("registers its listeners in the capture phase, upstream of the app's own", () => {
    const { windowListeners } = boot();
    expect(windowListeners.length).toBeGreaterThan(0);
    expect(windowListeners.every((registered) => registered.capture)).toBe(true);
    const types = windowListeners.map((registered) => registered.type);
    expect(types).toEqual(expect.arrayContaining(["mousemove", "mousedown", "click", "keydown"]));
  });

  it("lets the page have its own events while idle", () => {
    const page = boot();
    const { stopped, prevented } = page.fire("click");
    expect(stopped).toBe(0);
    expect(prevented).toBe(0);
  });

  it("stops a click from reaching the app's handlers once selecting", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));

    const { stopped, prevented } = page.fire("click");
    expect(stopped).toBeGreaterThan(0);
    expect(prevented).toBeGreaterThan(0);
  });

  it("stops pointer movement from reaching the app's handlers once selecting", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    expect(page.fire("mousemove").stopped).toBeGreaterThan(0);
  });

  it("lets events aimed at its own controls through, or its buttons would swallow their own clicks", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));

    const { stopped } = page.fire("click", { composedPath: () => [page.shadow, page.host] });
    expect(stopped).toBe(0);
  });

  it("highlights what is under the pointer and names it", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    page.fire("mousemove");

    const highlight = page.shadow.find("div", "highlight")!;
    expect(highlight.style.getPropertyValue("display")).toBe("block");
    expect(highlight.style.getPropertyValue("top")).toBe("10px");
    expect(highlight.style.getPropertyValue("width")).toBe("100px");
    expect(page.shadow.find("div", "badge")!.textContent).toBe("button#buy");
  });

  it("stands down on Escape and gives the page its events back", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    page.fire("keydown", { key: "Escape" });
    expect(page.fire("click").stopped).toBe(0);
  });
});

describe("a click that becomes a mark", () => {
  it("opens the note box on the selected element and posts what the capture source built", async () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    page.fire("click");

    const panel = page.shadow.find("div", "panel")!;
    expect(panel.getAttribute("data-open")).toBe("yes");
    expect(page.shadow.find("div", "target")!.textContent).toBe("button#buy");

    const note = page.shadow.find("textarea", "note")!;
    note.value = "this button is the wrong red";
    page.click(page.shadow.find("button", "primary"));

    expect(page.posts).toHaveLength(1);
    expect(page.posts[0].url).toBe(MARK_ROUTE);
    expect(page.posts[0].init.method).toBe("POST");
    expect(JSON.parse(page.posts[0].init.body)).toEqual({ tag: "button", note: "this button is the wrong red" });

    await Promise.resolve();
    await Promise.resolve();
    expect(page.shadow.find("div", "status")!.textContent).toBe("mark saved");
  });

  it("says plainly when the proxy refused, rather than looking saved", async () => {
    const page = boot();
    page.window.fetch = () => Promise.resolve({ ok: false });
    page.click(page.shadow.find("button", "launcher"));
    page.fire("click");
    page.click(page.shadow.find("button", "primary"));

    await Promise.resolve();
    await Promise.resolve();
    expect(page.shadow.find("div", "status")!.textContent).toContain("REJECTED");
  });

  it("says plainly when the proxy did not answer at all", async () => {
    const page = boot();
    page.window.fetch = () => Promise.reject(new Error("connection refused"));
    page.click(page.shadow.find("button", "launcher"));
    page.fire("click");
    page.click(page.shadow.find("button", "primary"));

    await Promise.resolve();
    await Promise.resolve();
    expect(page.shadow.find("div", "status")!.textContent).toContain("NOT saved");
  });
});

describe("correcting a pick before it becomes a mark", () => {
  const arm = (page: Harness): void => {
    page.click(page.shadow.find("button", "launcher"));
  };

  it("offers nothing to choose from when only one element is under the pointer", () => {
    const page = boot();
    arm(page);
    page.fire("click");

    // The ordinary layout, and it has to go on behaving exactly as it did.
    expect(page.offered()).toHaveLength(0);
    expect(page.shadow.find("div", "chooser")!.getAttribute("data-plural")).toBe("no");
    expect(page.target()).toBe("button#buy");
  });

  it("offers the whole stack when more than one element is under the pointer", () => {
    const page = boot();
    page.document.elementsFromPoint = () => [page.appElement, page.card, page.appRoot];
    arm(page);
    page.fire("click");

    expect(page.shadow.find("div", "chooser")!.getAttribute("data-plural")).toBe("yes");
    expect(page.offered().map((choice) => choice.textContent)).toEqual([
      "button#buy",
      "div.card.card--offer[offer-card](group)",
      "main#page",
    ]);
    // The topmost is still the default; it is no longer the only answer.
    expect(page.target()).toBe("button#buy");
  });

  it("labels each choice with the fields the stored mark records for an ancestor", () => {
    const page = boot();
    page.document.elementsFromPoint = () => [page.card, page.appRoot];
    arm(page);
    page.fire("click");

    // Tag, id, classes, test id, role — the same vocabulary in the chooser and in the saved path.
    expect(page.offered()[0].textContent).toBe("div.card.card--offer[offer-card](group)");
  });

  it("marks what was chosen from the stack rather than what was on top", () => {
    const page = boot();
    page.document.elementsFromPoint = () => [page.appElement, page.card];
    arm(page);
    page.fire("click");

    page.click(page.offered()[1]);
    expect(page.target()).toBe("div.card.card--offer[offer-card](group)");

    page.click(page.shadow.find("button", "primary"));
    expect(JSON.parse(page.posts[0].init.body).tag).toBe("div");
  });

  it("never offers the overlay's own host as something to mark", () => {
    const page = boot();
    page.document.elementsFromPoint = () => [page.host, page.appElement, page.card];
    arm(page);
    page.fire("click");

    expect(page.offered().map((choice) => choice.textContent)).toEqual([
      "button#buy",
      "div.card.card--offer[offer-card](group)",
    ]);
    expect(page.target()).toBe("button#buy");
  });

  it("steps up the ancestor ladder without re-clicking, and back down again", () => {
    const page = boot();
    arm(page);
    page.fire("click");
    expect(page.target()).toBe("button#buy");

    page.click(page.ladder().up);
    expect(page.target()).toBe("div.card.card--offer[offer-card](group)");
    page.click(page.ladder().up);
    expect(page.target()).toBe("main#page");

    // Back down lands on what was actually picked, not on a guess about which child was meant.
    page.click(page.ladder().down);
    expect(page.target()).toBe("div.card.card--offer[offer-card](group)");
    page.click(page.ladder().down);
    expect(page.target()).toBe("button#buy");
  });

  it("marks the corrected element, which is the point of correcting it", () => {
    const page = boot();
    arm(page);
    page.fire("click");
    page.click(page.ladder().up);

    page.click(page.shadow.find("button", "primary"));
    expect(JSON.parse(page.posts[0].init.body).tag).toBe("div");
  });

  it("moves the highlight to whatever the target is now", () => {
    const page = boot();
    page.card.rect = { top: 5, left: 6, width: 300, height: 200 };
    arm(page);
    page.fire("click");
    page.click(page.ladder().up);

    const highlight = page.shadow.find("div", "highlight")!;
    expect(highlight.style.getPropertyValue("top")).toBe("5px");
    expect(highlight.style.getPropertyValue("width")).toBe("300px");
  });

  it("offers no step it cannot take", () => {
    const page = boot();
    arm(page);
    page.fire("click");

    // Nothing has been stepped over yet, so there is nowhere to go back to.
    expect(page.ladder().down.disabled).toBe(true);
    expect(page.ladder().up.disabled).toBe(false);

    page.click(page.ladder().up);
    expect(page.ladder().down.disabled).toBe(false);

    page.click(page.ladder().up);
    page.click(page.ladder().up);
    // At the document element there is no parent left to step to.
    expect(page.target()).toBe("html");
    expect(page.ladder().up.disabled).toBe(true);
  });

  it("starts a fresh ladder for each pick rather than remembering the last one", () => {
    const page = boot();
    arm(page);
    page.fire("click");
    page.click(page.ladder().up);

    // The launcher cancels while it is active, which is how the operator gets back to idle.
    page.click(page.shadow.find("button", "launcher"));
    arm(page);
    page.fire("click");

    expect(page.target()).toBe("button#buy");
    expect(page.ladder().down.disabled).toBe(true);
  });

  it("clears the previous pick's choices rather than piling them up", () => {
    const page = boot();
    page.document.elementsFromPoint = () => [page.appElement, page.card, page.appRoot];
    arm(page);
    page.fire("click");
    expect(page.offered()).toHaveLength(3);

    page.document.elementsFromPoint = () => [page.appElement];
    page.click(page.shadow.find("button", "launcher"));
    arm(page);
    page.fire("click");

    expect(page.offered()).toHaveLength(0);
  });
});

describe("holding the page still while the picker is armed", () => {
  it("installs nothing while idle", () => {
    const page = boot();
    expect(page.freeze()).toBeUndefined();
    expect(page.documentElement.children).toEqual([page.appRoot, page.host]);
  });

  it("stops animations and transitions the moment the picker is armed", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));

    const freeze = page.freeze()!;
    expect(freeze.tagName).toBe("style");
    expect(freeze.textContent).toContain("animation-play-state: paused !important");
    expect(freeze.textContent).toContain("transition: none !important");
    // Reaching every element and its generated boxes, since either can be the thing that moves.
    expect(freeze.textContent).toContain("*, *::before, *::after");
  });

  it("gives the page back its motion when the mark is abandoned", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    expect(page.freeze()).toBeDefined();

    page.fire("keydown", { key: "Escape" });
    expect(page.freeze()).toBeUndefined();
    // Removed rather than emptied: the app is a guest's to borrow, not to leave changed.
    expect(page.documentElement.children).toEqual([page.appRoot, page.host]);
  });

  it("keeps holding still through the note, and lets go once the mark is saved", async () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    page.fire("click");

    // The capture runs at save, so the page has to be as still then as it was at the click.
    expect(page.freeze()).toBeDefined();

    page.click(page.shadow.find("button", "primary"));
    await Promise.resolve();
    await Promise.resolve();
    expect(page.freeze()).toBeUndefined();
  });

  it("installs one stylesheet however many times the picker is armed", () => {
    const page = boot();
    for (let round = 0; round < 3; round += 1) {
      page.click(page.shadow.find("button", "launcher"));
      page.click(page.shadow.find("button", "launcher"));
    }
    page.click(page.shadow.find("button", "launcher"));

    expect(page.documentElement.children.filter((child) => child.tagName === "style")).toHaveLength(1);
  });

  it("keeps its own controls out of the freeze by living behind a shadow boundary", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));

    // A document-level rule does not cross a shadow boundary, which is why the overlay can stop the
    // app's motion without stopping its own.
    expect(page.freeze()!.parent).toBe(page.documentElement);
    expect(page.shadow.descendants().some((node) => node.getAttribute("data-annotation-proxy") === "freeze")).toBe(false);
  });
});

describe("what the overlay borrows from the page", () => {
  const source = overlayScript(STUB_CAPTURE);

  it("pulls in no third-party code", () => {
    expect(source).not.toMatch(/https?:\/\//);
    expect(source).not.toMatch(/\bimport\s/);
    expect(source).not.toMatch(/\brequire\(/);
    expect(source).not.toMatch(/<script/);
  });

  it("assigns no innerHTML, so a page enforcing Trusted Types keeps enforcing it", () => {
    expect(source).not.toContain("innerHTML");
    expect(source).not.toContain("outerHTML");
    expect(source).not.toContain("insertAdjacentHTML");
  });

  it("takes one global from the page and no more", () => {
    const globals = [...source.matchAll(/window\.(__?[A-Za-z]\w*)\s*=/g)].map((match) => match[1]);
    expect(globals).toEqual(["__annotationProxyOverlay"]);
  });

  it("stays small enough to be a guest in someone else's document", () => {
    // A ceiling rather than a measurement, and deliberately close above the current size: every
    // kilobyte is borrowed from a page that did not ask for it, so a feature that needs more room
    // has to come here and say so rather than growing the overlay quietly. Raised once for the
    // event isolation on the overlay's own controls, which a page's menus cannot do without.
    expect(Buffer.byteLength(source, "utf-8")).toBeLessThan(19_000);
  });
});

describe("the script the browser is actually served", () => {
  it("parses with the real capture in it, not just with a stub", () => {
    // The two halves are written apart and only ever meet in the served bundle, so their seam is the
    // one place a syntax error can reach a browser without failing anything here first.
    const bundle = overlayScript(MARK_CAPTURE_SOURCE);
    expect(() => new Function("window", "document", bundle)).not.toThrow();
    expect(bundle).toContain("__annotateBuildMark");
  });
});

describe("the overlay's own controls leak nothing into the page", () => {
  const dispatch = (node: StubNode, type: string): { stopped: number; prevented: number } => {
    let stopped = 0;
    let prevented = 0;
    for (const registered of node.listeners) {
      if (registered.type === type) {
        registered.handler({ stopPropagation: () => { stopped += 1; }, preventDefault: () => { prevented += 1; } });
      }
    }
    return { stopped, prevented };
  };

  it("keeps the down events on Mark from reaching the page or moving focus", () => {
    // A menu that closes on click-outside or on blur closes on the mousedown that precedes the
    // click — and a button takes focus on that same mousedown. Both are stopped at the launcher.
    const page = boot();
    const launcher = page.shadow.find("button", "launcher")!;
    for (const type of ["pointerdown", "mousedown", "touchstart"]) {
      const result = dispatch(launcher, type);
      expect(result.stopped).toBeGreaterThanOrEqual(1);
      expect(result.prevented).toBeGreaterThanOrEqual(1);
    }
    for (const type of ["mouseup", "pointerup", "dblclick", "contextmenu"]) {
      expect(dispatch(launcher, type).stopped).toBeGreaterThanOrEqual(1);
    }
  });

  it("stops the panel's events at the panel but lets the note take focus", () => {
    const page = boot();
    const panel = page.shadow.find("div", "panel")!;
    const down = dispatch(panel, "mousedown");
    expect(down.stopped).toBeGreaterThanOrEqual(1);
    expect(down.prevented).toBe(0);
  });

  it("still opens the picker on a click of Mark", () => {
    const page = boot();
    page.click(page.shadow.find("button", "launcher"));
    expect(page.fire("click").stopped).toBeGreaterThanOrEqual(1);
  });
});
