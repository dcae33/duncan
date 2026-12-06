import { BASE_AXES, resolveAxes, lookupAxisValue } from "../design/axes";
import type { Axis } from "../design/axes";

describe("axis registry", () => {
  describe("the base registry", () => {
    it("covers the axes the workflow names", () => {
      const ids = BASE_AXES.map((axis) => axis.id);
      expect(ids).toEqual(
        expect.arrayContaining(["viewport", "theme", "locale", "state", "engine"]),
      );
    });

    it("keeps orientation separate from viewport, so either can vary alone", () => {
      const viewport = BASE_AXES.find((axis) => axis.id === "viewport")!;
      const orientation = BASE_AXES.find((axis) => axis.id === "orientation")!;
      expect(orientation).toBeDefined();
      // No viewport value may smuggle an orientation into its name.
      for (const value of viewport.values) {
        expect(value.name).not.toMatch(/portrait|landscape/);
      }
    });

    it("resolves every populated value to a definition", () => {
      for (const axis of BASE_AXES) {
        for (const value of axis.values) {
          expect(value.definition.trim().length).toBeGreaterThan(0);
        }
      }
    });

    it("states why the locale axis is empty rather than leaving it bare", () => {
      const locale = BASE_AXES.find((axis) => axis.id === "locale")!;
      expect(locale.values).toEqual([]);
      expect(locale.unpopulatedReason).toBeDefined();
    });

    it("omits data fixtures, which arrive with the milestone that introduces them", () => {
      expect(BASE_AXES.map((axis) => axis.id)).not.toContain("fixture");
    });

    it("names viewports by the guide's width bands", () => {
      const viewport = BASE_AXES.find((axis) => axis.id === "viewport")!;
      expect(viewport.values.map((value) => value.name)).toEqual([
        "small",
        "medium",
        "large",
        "extra-large",
      ]);
      expect(viewport.values[0]?.definition).toContain("768");
    });
  });

  describe("inheritance and override", () => {
    const overrideOneViewport = [
      { id: "viewport" as const, values: [{ name: "medium", definition: "<900px" }] },
    ];

    it("inherits the base registry when nothing overrides", () => {
      expect(resolveAxes()).toEqual(BASE_AXES);
    });

    it("replaces a single value and keeps its siblings", () => {
      const resolved = resolveAxes(BASE_AXES, overrideOneViewport);
      const viewport = resolved.find((axis) => axis.id === "viewport")!;
      expect(viewport.values.find((value) => value.name === "medium")?.definition).toBe("<900px");
      expect(viewport.values.map((value) => value.name)).toEqual([
        "small",
        "medium",
        "large",
        "extra-large",
      ]);
    });

    it("leaves untouched axes exactly as inherited", () => {
      const resolved = resolveAxes(BASE_AXES, overrideOneViewport);
      const theme = resolved.find((axis) => axis.id === "theme")!;
      expect(theme).toEqual(BASE_AXES.find((axis) => axis.id === "theme"));
    });

    it("adds a value the base does not have", () => {
      const resolved = resolveAxes(BASE_AXES, [
        { id: "theme", values: [{ name: "high-contrast", definition: ".high-contrast" }] },
      ]);
      const theme = resolved.find((axis) => axis.id === "theme")!;
      expect(theme.values.map((value) => value.name)).toEqual(["dark", "light", "high-contrast"]);
    });

    it("removes an inherited value when asked", () => {
      const resolved = resolveAxes(BASE_AXES, [
        { id: "engine", values: [], remove: ["webkit"] },
      ]);
      const engine = resolved.find((axis) => axis.id === "engine")!;
      expect(engine.values.map((value) => value.name)).toEqual(["chromium", "firefox"]);
    });

    it("populates an axis that the base left empty", () => {
      const resolved = resolveAxes(BASE_AXES, [
        { id: "locale", values: [{ name: "en", definition: "lang=en, dir=ltr" }] },
      ]);
      const locale = resolved.find((axis) => axis.id === "locale")!;
      expect(locale.values.map((value) => value.name)).toEqual(["en"]);
      expect(locale.unpopulatedReason).toBeUndefined();
    });
  });

  describe("lookup", () => {
    const axes: readonly Axis[] = BASE_AXES;

    it("resolves a registered value to its definition", () => {
      const result = lookupAxisValue(axes, "viewport", "medium");
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.definition).toContain("992");
    });

    it("reports an unregistered value instead of falling back to a default", () => {
      const result = lookupAxisValue(axes, "viewport", "tablet");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.reason).toContain("not a registered value");
        expect(result.error.registered).toContain("medium");
      }
    });

    it("reports an unknown axis and lists the ones that exist", () => {
      const result = lookupAxisValue(axes, "fixture", "empty");
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.reason).toContain("Unknown axis");
        expect(result.error.registered).toContain("viewport");
      }
    });

    it("explains an empty axis rather than reporting a plain miss", () => {
      const result = lookupAxisValue(axes, "locale", "fr");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.reason).toContain("no locale mechanism");
    });

    it("resolves a value introduced by an override", () => {
      const resolved = resolveAxes(BASE_AXES, [
        { id: "viewport", values: [{ name: "kiosk", definition: ">=2560px" }] },
      ]);
      const result = lookupAxisValue(resolved, "viewport", "kiosk");
      expect(result.ok).toBe(true);
    });
  });
});
