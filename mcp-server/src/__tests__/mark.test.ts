/**
 * What a mark says, and whether it can be believed.
 *
 * The central claim — "a mark taken on an element resolves back to that element" — is only testable
 * against something that can both build a selector and evaluate one, so this file carries a stub page
 * and a resolver for exactly the selector grammar the capture emits: an id, a stable attribute, or a
 * `>`-joined path of `:nth-of-type` steps. The resolver is small because the grammar is small, and
 * the grammar is small on purpose: a selector this file cannot evaluate is a selector nobody can
 * reason about either.
 *
 * The other half of the file is the case the whole design expects to happen. The fix a mark asks for
 * is the thing most likely to break the mark's selector, so there are tests for a page that has moved
 * on — the selector stops resolving, and the mark has to survive that as a description a person can
 * still act on rather than as an orphaned string.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MARK_CAPTURE_SOURCE, parseMark, describeMark, MarkError, type Mark, type MarkPayload } from "../annotate/mark";
import { ProjectError, projectAliases, resolveProject } from "../annotate/projects";
import {
  LaunchError,
  findLaunchRegistry,
  planLaunch,
  resolveAliasStart,
  readLaunchRegistry,
  type LaunchPlan,
} from "../annotate/launch";
import { launchRegistryPath } from "../workspaces/launch-registry";

// ---------------------------------------------------------------------------
// A stub page, and a resolver for the grammar the capture emits
// ---------------------------------------------------------------------------

class El {
  readonly children: El[] = [];
  parentElement: El | null = null;
  readonly styles: Record<string, string> = {};
  rect = { left: 0, top: 0, width: 0, height: 0 };
  own = "";

  constructor(
    readonly tag: string,
    readonly attrs: Record<string, string> = {},
  ) {}

  get tagName(): string {
    return this.tag.toUpperCase();
  }
  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  get textContent(): string {
    return this.own + this.children.map((child) => child.textContent).join("");
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return this.rect;
  }
  append(...kids: El[]): El {
    for (const kid of kids) {
      kid.parentElement = this;
      this.children.push(kid);
    }
    return this;
  }
  text(value: string): El {
    this.own = value;
    return this;
  }
  styled(values: Record<string, string>): El {
    Object.assign(this.styles, values);
    return this;
  }
  sized(rect: { left: number; top: number; width: number; height: number }): El {
    this.rect = rect;
    return this;
  }

  /**
   * What the browser would report as running on this element. Shaped like the Web Animations objects
   * the capture reads: a CSS animation carries a name, a CSS transition carries the property it runs
   * on, and both carry a timing whose progress is how far through they are.
   */
  animating(running: unknown[]): El {
    this.running = running;
    return this;
  }
  getAnimations(): unknown[] {
    if (this.running === "throws") throw new Error("this browser will not say");
    return (this.running as unknown[]) ?? [];
  }
  running: unknown = null;
}

function cssAnimation(name: string, progress?: number): unknown {
  return { animationName: name, effect: { getComputedTiming: () => ({ progress }) } };
}

function cssTransition(property: string, progress?: number): unknown {
  return { transitionProperty: property, effect: { getComputedTiming: () => ({ progress }) } };
}

function nthOfType(node: El): number {
  if (!node.parentElement) return 1;
  let seen = 0;
  for (const sibling of node.parentElement.children) {
    if (sibling.tag === node.tag) {
      seen += 1;
      if (sibling === node) return seen;
    }
  }
  return 1;
}

function walk(node: El, visit: (node: El) => boolean): El | null {
  if (visit(node)) return node;
  for (const child of node.children) {
    const found = walk(child, visit);
    if (found) return found;
  }
  return null;
}

/** Evaluate one of the capture's selectors against a stub page. Returns null when it no longer resolves. */
function resolve(root: El, selector: string): El | null {
  const parts = selector.split(">").map((part) => part.trim()).filter((part) => part !== "");
  if (parts.length === 0) return null;

  const segment = (text: string): { tag: string; nth: number } => {
    const match = /^([a-z0-9-]+)(?::nth-of-type\((\d+)\))?$/i.exec(text);
    if (!match) throw new Error(`the capture emitted a selector segment this resolver cannot read: "${text}"`);
    return { tag: match[1], nth: match[2] ? Number(match[2]) : 1 };
  };

  let node: El | null;
  const first = parts[0];
  if (first.startsWith("#")) {
    node = walk(root, (candidate) => candidate.getAttribute("id") === first.slice(1));
  } else if (first.startsWith("[")) {
    const match = /^\[([\w-]+)="(.*)"\]$/.exec(first);
    if (!match) throw new Error(`unreadable attribute selector: "${first}"`);
    node = walk(root, (candidate) => candidate.getAttribute(match[1]) === match[2]);
  } else if (first.includes(".")) {
    node = walk(root, (candidate) => matches(candidate, first));
  } else {
    const { tag, nth } = segment(first);
    node = root.tag === tag && nthOfType(root) === nth ? root : null;
  }

  for (let index = 1; index < parts.length && node; index += 1) {
    const { tag, nth } = segment(parts[index]);
    let seen = 0;
    let next: El | null = null;
    for (const child of node.children) {
      if (child.tag !== tag) continue;
      seen += 1;
      if (seen === nth) {
        next = child;
        break;
      }
    }
    node = next;
  }

  return node;
}

/**
 * Does this element match one of the compound selectors the capture proposes as an anchor?
 *
 * Only the anchor grammar — an id, an attribute, a tag, a set of classes, or a tag with classes.
 * The capture asks the page whether a candidate names exactly one element, and this is the page's
 * answer, so a candidate shape this cannot evaluate is a shape the capture must not be proposing.
 */
function matches(node: El, selector: string): boolean {
  if (selector.startsWith("#")) return node.getAttribute("id") === selector.slice(1);

  const attribute = /^\[([\w-]+)="(.*)"\]$/.exec(selector);
  if (attribute) return node.getAttribute(attribute[1]) === attribute[2];

  const compound = /^([a-z0-9-]*)((?:\.[^.\s]+)*)$/i.exec(selector);
  if (!compound) throw new Error(`the capture proposed an anchor this page cannot evaluate: "${selector}"`);

  const [, tag, classPart] = compound;
  if (tag !== "" && node.tag !== tag) return false;

  const wanted = classPart.split(".").filter((name) => name !== "");
  if (wanted.length === 0) return tag !== "";

  const held = (node.getAttribute("class") ?? "").split(/\s+/).filter((name) => name !== "");
  return wanted.every((name) => held.includes(name));
}

function queryAll(root: El, selector: string): El[] {
  const found: El[] = [];
  const visit = (node: El): void => {
    if (matches(node, selector)) found.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

// ---------------------------------------------------------------------------
// The capture, loaded as the browser would run it
// ---------------------------------------------------------------------------

type BuildMark = (element: unknown, note: string) => Record<string, any>;

function loadCapture(page: El): BuildMark {
  const windowStub = {
    location: { href: "http://127.0.0.1:7318/checkout" },
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 2,
    getComputedStyle: (element: El) => ({
      getPropertyValue: (property: string) => element.styles[property] ?? "",
    }),
  };
  // A real document, because the capture asks it whether a candidate selector names one element —
  // and a capture that could not ask would anchor on guesses.
  const documentStub = { querySelectorAll: (selector: string) => queryAll(page, selector) };
  // eslint-disable-next-line no-new-func
  return new Function("window", "document", `${MARK_CAPTURE_SOURCE}\n  return __annotateBuildMark;`)(
    windowStub,
    documentStub,
  );
}

/** The fixture page: a checkout with one hand-named button, one test-hooked one, and one anonymous one. */
function checkoutPage(): { root: El; named: El; hooked: El; anonymous: El } {
  const named = new El("button", { id: "buy", class: "cta cta--primary css-1a2b3c" })
    .text("Buy now")
    .sized({ left: 20, top: 10, width: 100, height: 40 })
    .styled({
      color: "rgb(255, 255, 255)",
      "background-color": "rgb(255, 45, 85)",
      "font-size": "16px",
      "border-radius": "4px",
    });

  const hooked = new El("a", { "data-testid": "terms-link", href: "/terms" }).text("Terms");

  const anonymous = new El("span", { class: "css-9z8y7x" })
    .text("Free shipping over $50")
    .sized({ left: 0, top: 60, width: 220, height: 18 });

  const root = new El("html").append(
    new El("body").append(
      new El("header", { id: "site-header-4821" }).append(new El("nav")),
      new El("main").append(
        new El("section", { class: "hero" }),
        new El("section", { class: "checkout" }).append(named, hooked, anonymous),
      ),
    ),
  );

  return { root, named, hooked, anonymous };
}

/** Turn a captured payload into a stored mark the way the store will. */
function stored(payload: MarkPayload, id = "abc123"): Mark {
  return { id, createdAt: "2026-08-19T09:00:00.000Z", ...payload };
}

// ---------------------------------------------------------------------------

describe("a mark resolves back to the element it came from", () => {
  it("uses an author-written id, the part most likely to survive an edit", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.named, "this red is not our red"));

    expect(mark.selector).toBe("#buy");
    expect(mark.selectorBasis).toBe("id");
    expect(resolve(page.root, mark.selector)).toBe(page.named);
  });

  it("uses an author-written test hook when there is no id", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.hooked, "wrong link colour"));

    expect(mark.selector).toBe('[data-testid="terms-link"]');
    expect(mark.selectorBasis).toBe("attribute");
    expect(resolve(page.root, mark.selector)).toBe(page.hooked);
  });

  it("falls back to a structural path when the element has no handle of its own", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.anonymous, "too small to read"));

    expect(mark.selectorBasis).toBe("structure");
    expect(mark.selector).toContain(":nth-of-type(");
    expect(resolve(page.root, mark.selector)).toBe(page.anonymous);
  });
});

describe("selector parts are chosen for durability rather than for reading well", () => {
  it("declines a generated id and describes the element by position instead", () => {
    const page = checkoutPage();
    const generated = new El("div", { id: "ember1042" }).text("Cart");
    (page.root.children[0].children[1] as El).append(generated);

    const mark = parseMark(loadCapture(page.root)(generated, "misaligned"));
    expect(mark.selector).not.toContain("ember1042");
    expect(mark.selectorBasis).toBe("structure");
    expect(resolve(page.root, mark.selector)).toBe(generated);
  });

  it("declines a hashed test hook the same way", () => {
    const page = checkoutPage();
    const generated = new El("div", { "data-testid": "panel-a83f21" });
    (page.root.children[0].children[1] as El).append(generated);

    const mark = parseMark(loadCapture(page.root)(generated, "wrong padding"));
    expect(mark.selector).not.toContain("a83f21");
    expect(mark.selectorBasis).toBe("structure");
  });

  it("refuses a class that looks machine-made, however well it would anchor", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.anonymous, "x"));

    // "css-9z8y7x" names exactly this span and would resolve perfectly — until the next build gives
    // it a different name. Precision today is not the property a mark needs.
    expect(mark.selector).not.toContain("css-9z8y7x");
    expect(mark.selectorBasis).toBe("structure");
  });

  it("anchors on the nearest named ancestor rather than walking to the document root", () => {
    const page = checkoutPage();
    const anchored = new El("li");
    const list = new El("ul", { id: "order-lines" }).append(new El("li"), anchored);
    (page.root.children[0].children[1] as El).append(list);

    const mark = parseMark(loadCapture(page.root)(anchored, "spacing"));
    expect(mark.selector).toBe("#order-lines > li:nth-of-type(2)");
    expect(resolve(page.root, mark.selector)).toBe(anchored);
    expect(mark.selectorNote).toContain("nearest named ancestor");
  });

  it("says how far the selector can be trusted rather than leaving it to be assumed", () => {
    const page = checkoutPage();
    const build = loadCapture(page.root);
    expect(parseMark(build(page.named, "x")).selectorNote).toContain("id");
    expect(parseMark(build(page.anonymous, "x")).selectorNote).toContain("break");
  });
});

describe("what a mark carries besides its selector", () => {
  it("carries the note, the ancestor path, the computed styles and the geometry", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.named, "this red is not our red"));

    expect(mark.note).toBe("this red is not our red");
    expect(mark.url).toBe("http://127.0.0.1:7318/checkout");

    expect(mark.ancestorPath.map((step) => step.tag)).toEqual(["html", "body", "main", "section", "button"]);
    expect(mark.ancestorPath[3].classes).toEqual(["checkout"]);
    expect(mark.ancestorPath[3].nthOfType).toBe(2);

    // Only available from a live page, and what a deterministic token check compares against later.
    expect(mark.computedStyles["background-color"]).toBe("rgb(255, 45, 85)");
    expect(mark.computedStyles["font-size"]).toBe("16px");
    expect(mark.computedStyles["border-radius"]).toBe("4px");

    expect(mark.geometry).toEqual({
      x: 20,
      y: 10,
      width: 100,
      height: 40,
      viewportWidth: 1280,
      viewportHeight: 800,
      devicePixelRatio: 2,
    });
  });

  it("records the classes it refused to select on, so a person can still recognise the element", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.named, "x"));
    expect(mark.element.classes).toEqual(["cta", "cta--primary", "css-1a2b3c"]);
    expect(mark.element.text).toBe("Buy now");
    expect(mark.element.tag).toBe("button");
  });

  it("captures a curated set of styles rather than every property a browser reports", () => {
    const page = checkoutPage();
    const mark = parseMark(loadCapture(page.root)(page.named, "x"));
    // A mark carrying all ~340 computed properties is a mark nobody reads.
    expect(Object.keys(mark.computedStyles).length).toBeLessThan(30);
  });
});

describe("a mark whose selector has stopped resolving", () => {
  /** The page after someone acted on the mark: the id renamed, the section restructured. */
  function pageAfterTheFix(): El {
    return new El("html").append(
      new El("body").append(
        new El("main").append(
          new El("section", { class: "checkout" }).append(
            new El("div", { class: "actions" }).append(new El("button", { id: "checkout-primary" }).text("Buy now")),
          ),
        ),
      ),
    );
  }

  it("no longer finds its element, which is the expected outcome rather than a bug", () => {
    const page = checkoutPage();
    const mark = stored(parseMark(loadCapture(page.root)(page.named, "this red is not our red")));

    // The fix a mark asks for is the single most likely thing to invalidate the mark's own selector.
    expect(resolve(pageAfterTheFix(), mark.selector)).toBeNull();
  });

  it("is still legible as a description a person can act on", () => {
    const page = checkoutPage();
    const mark = stored(parseMark(loadCapture(page.root)(page.named, "this red is not our red")));
    const description = describeMark(mark);

    expect(description).toContain("this red is not our red");
    expect(description).toContain("<button id=\"buy\" class=\"cta cta--primary css-1a2b3c\">");
    expect(description).toContain("Buy now");
    expect(description).toContain("100x40 at (20, 10)");
    expect(description).toContain("background-color: rgb(255, 45, 85)");
    expect(description).toContain("http://127.0.0.1:7318/checkout");
    // The path is what lets a reader walk back to it by eye when the selector will not.
    expect(description).toContain("html > body > main > section > button#buy");
  });

  it("says so plainly when the operator left no note", () => {
    const page = checkoutPage();
    const mark = stored(parseMark(loadCapture(page.root)(page.anonymous, "")));
    expect(describeMark(mark)).toContain("pointed without typing");
  });
});

describe("parseMark, against a request body from a page", () => {
  const minimal = {
    selector: "#buy",
    selectorBasis: "id",
    element: { tag: "BUTTON", classes: [], attributes: {} },
  };

  it("accepts a mark with no note rather than discarding what the operator pointed at", () => {
    expect(parseMark(minimal).note).toBe("");
  });

  it("normalises the tag it was handed", () => {
    expect(parseMark(minimal).element.tag).toBe("button");
  });

  it("refuses anything that is not a mark", () => {
    expect(() => parseMark("nope")).toThrow(MarkError);
    expect(() => parseMark([1, 2])).toThrow(MarkError);
    expect(() => parseMark(null)).toThrow(MarkError);
    expect(() => parseMark({ ...minimal, selectorBasis: "vibes" })).toThrow(/selectorBasis/);
    expect(() => parseMark({ ...minimal, selector: 42 })).toThrow(/selector/);
    expect(() => parseMark({ selector: "#x", selectorBasis: "id" })).toThrow(/element/);
  });

  it("bounds what a runaway page can write to disk", () => {
    const parsed = parseMark({
      ...minimal,
      note: "x".repeat(10_000),
      ancestorPath: new Array(200).fill({ tag: "div", nthOfType: 1 }),
      computedStyles: Object.fromEntries(new Array(400).fill(0).map((_, index) => [`p${index}`, "v"])),
    });
    expect(parsed.note.length).toBe(4000);
    expect(parsed.ancestorPath.length).toBe(40);
    expect(Object.keys(parsed.computedStyles).length).toBe(120);
  });

  it("refuses a geometry that is not numbers rather than storing NaN", () => {
    expect(() => parseMark({ ...minimal, geometry: { width: "wide" } })).toThrow(/geometry.width/);
  });
});

// ---------------------------------------------------------------------------
// Which project a mark belongs to
// ---------------------------------------------------------------------------

describe("the projects directory decides which aliases exist", () => {
  let projectsDir: string;

  beforeEach(async () => {
    projectsDir = await mkdtemp(join(tmpdir(), "annotate-projects-"));
    for (const name of ["blog", "shop"]) {
      await mkdir(join(projectsDir, name), { recursive: true });
      await writeFile(join(projectsDir, name, "project.md"), `# ${name}\n`, "utf-8");
    }
    // A directory that is not a project: no project.md, so nothing claims it.
    await mkdir(join(projectsDir, "scratch"), { recursive: true });
  });
  afterEach(async () => {
    await rm(projectsDir, { recursive: true, force: true });
  });

  it("counts a directory as a project only when it carries a project.md", async () => {
    expect(await projectAliases(projectsDir)).toEqual(["blog", "shop"]);
  });

  it("accepts an alias the repo has", async () => {
    expect(await resolveProject(projectsDir, "shop")).toBe("shop");
    expect(await resolveProject(projectsDir, "  shop  ")).toBe("shop");
  });

  it("refuses an alias the repo does not have, naming every one it does", async () => {
    const refusal = resolveProject(projectsDir, "blogg");
    await expect(refusal).rejects.toThrow(ProjectError);
    // The list is the useful half: an operator who mistyped is one keystroke from the right alias.
    await expect(refusal).rejects.toThrow(/blog, shop/);
    await expect(refusal).rejects.toThrow(/"blogg"/);
  });

  it("refuses a proxy started without a project rather than guessing one", async () => {
    await expect(resolveProject(projectsDir, undefined)).rejects.toThrow(/Missing required: project/);
    await expect(resolveProject(projectsDir, "")).rejects.toThrow(/Missing required: project/);
    // Still names the list, which is what the operator needs next.
    await expect(resolveProject(projectsDir, undefined)).rejects.toThrow(/blog, shop/);
  });

  it("says so plainly when there are no projects at all", async () => {
    const empty = await mkdtemp(join(tmpdir(), "annotate-empty-"));
    try {
      expect(await projectAliases(empty)).toEqual([]);
      await expect(resolveProject(empty, "blog")).rejects.toThrow(/no projects at all/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it("reads a projects directory that is not there as no projects rather than as an error", async () => {
    expect(await projectAliases(join(projectsDir, "nowhere"))).toEqual([]);
  });
});

describe("a mark says which project it belongs to", () => {
  it("carries the project it was stamped with", () => {
    const fixture = checkoutPage();
    const captured = loadCapture(fixture.root)(fixture.named, "this red is not our red");
    const mark = stored({ ...parseMark(captured), project: "blog" });

    expect(mark.project).toBe("blog");
    expect(describeMark(mark)).toContain("project:  blog");
  });

  it("still renders a mark taken before the proxy required a project", () => {
    const fixture = checkoutPage();
    const mark = stored(parseMark(loadCapture(fixture.root)(fixture.named, "x")));

    expect(mark.project).toBeUndefined();
    // Legible rather than blank: an old mark is still a mark somebody has to act on.
    expect(describeMark(mark)).toContain("(none — taken before the proxy required a project)");
    expect(describeMark(mark)).toContain("Buy now");
  });

  it("parses a stored project back off disk, and tolerates its absence", () => {
    const minimal = { selector: "#buy", selectorBasis: "id", element: { tag: "button", classes: [], attributes: {} } };
    expect(parseMark({ ...minimal, project: "shop" }).project).toBe("shop");
    expect(parseMark(minimal).project).toBeUndefined();
    expect(() => parseMark({ ...minimal, project: 7 })).toThrow(/project/);
  });
});

// ---------------------------------------------------------------------------
// Starting the frontend the marks will come from
// ---------------------------------------------------------------------------

describe("the launch registry turns an alias into commands to run", () => {
  let rootDir: string;
  let registry: string;

  const write = async (yaml: string): Promise<void> => {
    await mkdir(join(rootDir, "domains", "it", ".personal"), { recursive: true });
    await writeFile(registry, yaml, "utf-8");
  };

  const plan = async (alias: unknown, proxyPort = 7318): Promise<LaunchPlan> =>
    planLaunch(await readLaunchRegistry(registry), alias, { rootDir, registry, proxyPort });

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "annotate-launch-"));
    registry = launchRegistryPath(rootDir, "it");
  });
  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("stamps a declared project while the alias stays the lookup key", async () => {
    // One project, two frontends: only one block can carry the project's own name, so the second
    // takes a free alias and says which project its marks belong to.
    await write(
      "shop-app:\n  command: npm start\n  cwd: codebases/shop/shop-frontend\n  port: 4200\n" +
        "shop-admin:\n  command: npm run start:admin\n  cwd: codebases/shop/shop-frontend\n  port: 4300\n  project: shop\n",
    );

    const admin = await plan("shop-admin");
    expect(admin.commands[1].run).toContain('"project":"shop"');
    expect(admin.alias).toBe("shop-admin");

    // Absent, the alias is the project — every registry written before the field existed.
    const app = await plan("shop-app");
    expect(app.commands[1].run).toContain('"project":"shop-app"');
  });

  it("refuses a project that is not a name, saying what leaving it out means", async () => {
    await write("x:\n  command: npm start\n  cwd: codebases/x\n  port: 4200\n  project: ''\n");
    await expect(plan("x")).rejects.toThrow("Leave it out to stamp the alias itself");
  });

  it("resolves an alias into the proxy's target and stamp", async () => {
    await write(
      "shop:\n  command: npm start\n  cwd: codebases/shop\n  port: 4200\n" +
        "shop-admin:\n  command: npm run admin\n  cwd: codebases/shop\n  port: 4300\n  project: shop\n",
    );
    const entries = await readLaunchRegistry(registry);
    expect(resolveAliasStart(entries, "shop")).toEqual({ target: "http://127.0.0.1:4200", project: "shop" });
    expect(resolveAliasStart(entries, "shop-admin")).toEqual({ target: "http://127.0.0.1:4300", project: "shop" });
    expect(() => resolveAliasStart(entries, "nope")).toThrow("The registry has: shop, shop-admin");
  });

  it("reads the registry from assistant/, the old file while only it exists, and the new one when both do", async () => {
    expect(findLaunchRegistry(rootDir, "it")).toBe(join(rootDir, "assistant", "launch-registry.yaml"));
    await write("blog:\n  command: npm start\n  cwd: codebases/blog\n  port: 4200\n");
    expect(findLaunchRegistry(rootDir, "it")).toBe(registry);
    await mkdir(join(rootDir, "assistant"), { recursive: true });
    await writeFile(join(rootDir, "assistant", "launch-registry.yaml"), "shop:\n  command: npm start\n  cwd: codebases/shop\n  port: 5000\n", "utf-8");
    const found = findLaunchRegistry(rootDir, "it");
    expect(found).toBe(join(rootDir, "assistant", "launch-registry.yaml"));
    expect((await readLaunchRegistry(found)).map((entry) => entry.alias)).toEqual(["shop"]);
  });

  it("names the new home in the missing registry message", async () => {
    await expect(readLaunchRegistry(findLaunchRegistry(rootDir, "it"))).rejects.toThrow(`No launch registry at ${join(rootDir, "assistant", "launch-registry.yaml")}`);
  });

  it("keeps the operator's registry somewhere this repo already refuses to commit", () => {
    // The paths and ports in it are this machine's. A `.personal/` directory is ignored everywhere,
    // so a registry cannot reach a commit by being forgotten about.
    expect(launchRegistryPath("/repo", "it")).toBe("/repo/domains/it/.personal/launch-registry.yaml");
  });

  it("prints the dev server and the proxy, each with the directory it runs in", async () => {
    await write("blog:\n  command: npm start\n  cwd: codebases/blog/projects/company\n  port: 4200\n");

    const printed = await plan("blog");
    expect(printed.alias).toBe("blog");
    expect(printed.commands[0]).toEqual({
      step: "start the dev server",
      in: join(rootDir, "codebases", "blog", "projects", "company"),
      run: "npm start",
    });
    expect(printed.commands[1].run).toContain("annotate-proxy");
    expect(printed.commands[1].run).toContain('"target":"http://127.0.0.1:4200"');
    // The alias is the project alias, so the marks land stamped without a second decision.
    expect(printed.commands[1].run).toContain('"project":"blog"');
    expect(printed.open).toBe("http://127.0.0.1:7318");
  });

  it("points the operator at the proxy rather than at the dev server, which takes no marks", async () => {
    await write("blog:\n  command: npm start\n  cwd: codebases/blog\n  port: 4200\n");
    const printed = await plan("blog", 7400);

    expect(printed.open).toBe("http://127.0.0.1:7400");
    expect(printed.commands[1].run).toContain('"port":7400');
    expect(printed.note).toContain("Printed, not run");
  });

  it("refuses an alias the registry does not have, naming every one it does", async () => {
    await write("blog:\n  command: npm start\n  cwd: codebases/blog\n  port: 4200\nshop:\n  command: npm run dev\n  cwd: codebases/shop\n  port: 5173\n");

    await expect(plan("blogg")).rejects.toThrow(LaunchError);
    await expect(plan("blogg")).rejects.toThrow(/blog, shop/);
    await expect(plan(undefined)).rejects.toThrow(/Missing required: alias/);
    await expect(plan(undefined)).rejects.toThrow(/blog, shop/);
  });

  it("tells the operator where to make a registry rather than reporting a missing file", async () => {
    const refusal = readLaunchRegistry(registry);
    await expect(refusal).rejects.toThrow(LaunchError);
    await expect(refusal).rejects.toThrow(/No launch registry at/);
    // The refusal is the setup instruction: the path, and the shape of one entry.
    await expect(refusal).rejects.toThrow(/launch-registry\.yaml/);
    await expect(refusal).rejects.toThrow(/command: npm start/);
    await expect(refusal).rejects.toThrow(/gitignored/);
  });

  it("names the entry that is incomplete rather than printing a command with a hole in it", async () => {
    await write("blog:\n  command: npm start\n  port: 4200\n");
    await expect(readLaunchRegistry(registry)).rejects.toThrow(/"blog".*needs a cwd/s);

    await write("blog:\n  command: npm start\n  cwd: codebases/blog\n");
    await expect(readLaunchRegistry(registry)).rejects.toThrow(/"blog".*needs a port/s);

    await write("blog: npm start\n");
    await expect(readLaunchRegistry(registry)).rejects.toThrow(/"blog" a string instead of a block/);
  });

  it("reads a registry that is not YAML as a registry to fix, not as a crash", async () => {
    await write("blog:\n  command: [unclosed\n");
    await expect(readLaunchRegistry(registry)).rejects.toThrow(LaunchError);
  });

  it("leaves an absolute working directory absolute", async () => {
    await write("blog:\n  command: npm start\n  cwd: /elsewhere/blog\n  port: 4200\n");
    expect((await plan("blog")).commands[0].in).toBe("/elsewhere/blog");
  });
});

// ---------------------------------------------------------------------------
// What was moving when the operator pointed
// ---------------------------------------------------------------------------

describe("a mark records what was animating on the element", () => {
  it("names each animation and how far through it was", () => {
    const fixture = checkoutPage();
    fixture.named.animating([cssAnimation("pulse", 0.42), cssTransition("opacity", 0.8)]);

    const mark = stored(parseMark(loadCapture(fixture.root)(fixture.named, "it flickers mid-fade")));

    expect(mark.motion).toEqual([
      { kind: "animation", name: "pulse", progress: 0.42 },
      { kind: "transition", name: "opacity", progress: 0.8 },
    ]);

    const description = describeMark(mark);
    expect(description).toContain("pulse (animation, 42% through)");
    expect(description).toContain("opacity (transition, 80% through)");
  });

  it("records none on a static element, and says that is what it means", () => {
    const fixture = checkoutPage();
    const mark = stored(parseMark(loadCapture(fixture.root)(fixture.named, "x")));

    expect(mark.motion).toEqual([]);
    expect(describeMark(mark)).toContain("nothing was animating on this element when it was picked");
  });

  it("states what it cannot see rather than letting the absence read as stillness", () => {
    const fixture = checkoutPage();
    fixture.anonymous.animating([cssAnimation("slide-in", 0.1)]);

    // A script writing style every frame is invisible from the page, and a mark that stayed quiet
    // about that would read as "nothing was moving".
    for (const element of [fixture.named, fixture.anonymous]) {
      const mark = stored(parseMark(loadCapture(fixture.root)(element, "x")));
      expect(describeMark(mark)).toContain("CSS only — motion driven by JavaScript cannot be seen");
    }
  });

  it("says nothing at all about motion on a mark taken before any of this was captured", () => {
    const fixture = checkoutPage();
    const { motion, ...older } = parseMark(loadCapture(fixture.root)(fixture.named, "x"));
    void motion;

    const mark = stored(older as MarkPayload);
    expect(mark.motion).toBeUndefined();
    // Unchanged rendering: an old mark is not making a claim about motion either way.
    expect(describeMark(mark)).not.toContain("motion:");
    expect(describeMark(mark)).toContain("Buy now");
  });

  it("keeps the mark when the browser refuses to say what is running", () => {
    const fixture = checkoutPage();
    fixture.named.animating("throws" as unknown as unknown[]);

    const mark = parseMark(loadCapture(fixture.root)(fixture.named, "x"));
    expect(mark.motion).toEqual([]);
    expect(mark.selector).toBe("#buy");
  });

  it("carries an animation the browser gives no progress for", () => {
    const fixture = checkoutPage();
    fixture.named.animating([cssAnimation("spin")]);

    const mark = stored(parseMark(loadCapture(fixture.root)(fixture.named, "x")));
    expect(mark.motion).toEqual([{ kind: "animation", name: "spin", progress: undefined }]);
    expect(describeMark(mark)).toContain("spin (animation)");
  });

  it("bounds what a runaway page can claim was moving", () => {
    const minimal = { selector: "#buy", selectorBasis: "id", element: { tag: "button", classes: [], attributes: {} } };
    const parsed = parseMark({
      ...minimal,
      motion: new Array(50).fill({ kind: "animation", name: "x", progress: 0.5 }),
    });

    expect(parsed.motion).toHaveLength(12);
    expect(() => parseMark({ ...minimal, motion: "moving" })).toThrow(/motion/);
  });
});

// ---------------------------------------------------------------------------
// Choosing the sturdiest handle the page offers
// ---------------------------------------------------------------------------

describe("a selector anchors on the strongest handle the element actually has", () => {
  /** A page whose interesting elements each have exactly one kind of handle. */
  function handlePage(): { root: El; roled: El; classed: El; shared: El[]; twinned: El } {
    const roled = new El("nav", { role: "navigation" }).text("Main");
    const classed = new El("div", { class: "order-summary" }).text("Order summary");
    const shared = [
      new El("li", { class: "row" }).text("one"),
      new El("li", { class: "row" }).text("two"),
    ];
    // Two elements wearing the same id, which happens and which no selector can tell apart.
    const twinned = new El("p", { id: "notice" }).text("second notice");

    const root = new El("html").append(
      new El("body").append(
        roled,
        new El("main").append(
          classed,
          new El("ul").append(...shared),
          new El("p", { id: "notice" }).text("first notice"),
          twinned,
        ),
      ),
    );
    return { root, roled, classed, shared, twinned };
  }

  it("uses an author-declared role when that is the only handle there is", () => {
    const page = handlePage();
    const mark = parseMark(loadCapture(page.root)(page.roled, "nav is too tight"));

    expect(mark.selector).toBe('[role="navigation"]');
    expect(mark.selectorBasis).toBe("attribute");
    expect(mark.selectorNote).toContain("role");
    expect(resolve(page.root, mark.selector)).toBe(page.roled);
  });

  it("uses an author-written class over a position in the tree", () => {
    const page = handlePage();
    const mark = parseMark(loadCapture(page.root)(page.classed, "wrong padding"));

    // The handle the operator's first real mark did not have: shorter, and unaffected by any edit
    // to the wrappers above it.
    expect(mark.selector).toBe(".order-summary");
    expect(mark.selectorBasis).toBe("class");
    expect(mark.selector).not.toContain(":nth-of-type(");
    expect(resolve(page.root, mark.selector)).toBe(page.classed);
  });

  it("refuses a class that names more than one element, however author-written it looks", () => {
    const page = handlePage();
    const mark = parseMark(loadCapture(page.root)(page.shared[1], "misaligned"));

    // "row" is hand-written and meaningful and identifies nothing.
    expect(mark.selector).not.toContain(".row");
    expect(mark.selectorBasis).toBe("structure");
    expect(resolve(page.root, mark.selector)).toBe(page.shared[1]);
  });

  it("refuses an id that the page turns out to have twice", () => {
    const page = handlePage();
    const mark = parseMark(loadCapture(page.root)(page.twinned, "the second one is wrong"));

    // A selector that resolves to somebody else's element is worse than an honest structural one.
    expect(mark.selector).not.toBe("#notice");
    expect(mark.selectorBasis).toBe("structure");
    expect(resolve(page.root, mark.selector)).toBe(page.twinned);
  });

  it("takes the combination when no single class identifies the element", () => {
    // Every class here is shared; only the pairing is not.
    const root = new El("html").append(
      new El("body").append(
        new El("div", { class: "panel wide" }),
        new El("div", { class: "panel tall" }),
        new El("div", { class: "card wide" }),
        new El("div", { class: "card tall" }),
      ),
    );
    const wanted = root.children[0].children[1];

    const mark = parseMark(loadCapture(root)(wanted, "x"));
    expect(mark.selector).toBe("div.panel.tall");
    expect(mark.selectorBasis).toBe("class");
    expect(resolve(root, mark.selector)).toBe(wanted);
  });

  it("keeps preferring an id over a class when the element has both", () => {
    const root = new El("html").append(
      new El("body").append(new El("div", { id: "summary", class: "order-summary" })),
    );
    const wanted = root.children[0].children[0];

    expect(parseMark(loadCapture(root)(wanted, "x")).selector).toBe("#summary");
    expect(parseMark(loadCapture(root)(wanted, "x")).selectorBasis).toBe("id");
  });

  it("keeps preferring a test hook over a class when the element has both", () => {
    const root = new El("html").append(
      new El("body").append(new El("div", { "data-testid": "summary", class: "order-summary" })),
    );
    const wanted = root.children[0].children[0];

    expect(parseMark(loadCapture(root)(wanted, "x")).selector).toBe('[data-testid="summary"]');
    expect(parseMark(loadCapture(root)(wanted, "x")).selectorBasis).toBe("attribute");
  });

  it("keeps walking the attribute list past one that identifies nothing", () => {
    const root = new El("html").append(
      new El("body").append(
        new El("input", { name: "delivery" }),
        new El("input", { name: "delivery", "aria-label": "Collect in store" }),
      ),
    );
    const wanted = root.children[0].children[1];

    // A name shared by a radio group identifies nothing; the label below it does.
    expect(parseMark(loadCapture(root)(wanted, "x")).selector).toBe('[aria-label="Collect in store"]');
  });

  it("still says how far a structural selector can be trusted", () => {
    const page = handlePage();
    const mark = parseMark(loadCapture(page.root)(page.shared[0], "x"));

    expect(mark.selectorBasis).toBe("structure");
    expect(mark.selectorNote).toContain("break");
  });

  it("parses every basis a stored mark can carry, old ones included", () => {
    const minimal = { selector: "x", element: { tag: "div", classes: [], attributes: {} } };
    for (const basis of ["id", "attribute", "class", "structure"]) {
      expect(parseMark({ ...minimal, selectorBasis: basis }).selectorBasis).toBe(basis);
    }
    expect(() => parseMark({ ...minimal, selectorBasis: "vibes" })).toThrow(/selectorBasis/);
  });
});
