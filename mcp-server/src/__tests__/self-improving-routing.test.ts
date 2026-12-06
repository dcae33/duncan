import { routeLayer, isLayerConsistent } from "../self-improving/routing";
import { PROPOSAL_TYPES } from "../self-improving/proposal";

describe("layer routing", () => {
  it("routes skills, patches, and conventions to product", () => {
    expect(routeLayer("skill-create")).toBe("product");
    expect(routeLayer("skill-patch")).toBe("product");
    expect(routeLayer("convention-rule")).toBe("product");
  });

  it("routes memory and profile facts to personal", () => {
    expect(routeLayer("memory-fact")).toBe("personal");
    expect(routeLayer("profile-fact")).toBe("personal");
  });

  it("routes decay to the target item's existing layer", () => {
    expect(routeLayer("decay", "personal")).toBe("personal");
    expect(routeLayer("decay", "product")).toBe("product");
  });

  it("refuses to guess a layer for decay without the target's layer", () => {
    expect(() => routeLayer("decay")).toThrow(/decay/);
  });

  it("never resolves a personal-typed proposal to product", () => {
    // Exhaustive over the closed type set: personal types are immovable.
    for (const type of PROPOSAL_TYPES) {
      if (type === "memory-fact" || type === "profile-fact") {
        expect(routeLayer(type)).toBe("personal");
        expect(routeLayer(type)).not.toBe("product");
      }
    }
  });

  it("flags a personal-typed proposal that hand-declares product", () => {
    expect(isLayerConsistent("memory-fact", "product")).toBe(false);
    expect(isLayerConsistent("memory-fact", "personal")).toBe(true);
    expect(isLayerConsistent("skill-create", "product")).toBe(true);
    expect(isLayerConsistent("skill-create", "personal")).toBe(false);
  });
});
