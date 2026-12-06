import {
  DESIGN_SYSTEM_PARTS,
  checkDesignSystemContract,
  describeContractGaps,
  resolveFundamentalFamilies,
} from "../design/contract";
import type { DesignSystemMetadata } from "../design/contract";

const COMPLETE_LISTING = ["design-system.yaml", "tokens.json", "axes.yaml", "rules.md", "brand"];
const VALID_METADATA: DesignSystemMetadata = {
  name: "acme",
  version: "0.1.0",
  seededFrom: "@acme/design-system",
  seededOn: "2026-08-10",
};

describe("design-system content contract", () => {
  describe("the declared parts", () => {
    it("gives every part a distinct id and filename", () => {
      const ids = DESIGN_SYSTEM_PARTS.map((part) => part.id);
      const filenames = DESIGN_SYSTEM_PARTS.map((part) => part.filename);
      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(filenames).size).toBe(filenames.length);
    });

    it("keeps tokens and binding product rules in separate files", () => {
      const tokens = DESIGN_SYSTEM_PARTS.find((part) => part.id === "tokens");
      const rules = DESIGN_SYSTEM_PARTS.find((part) => part.id === "rules");
      expect(tokens).toBeDefined();
      expect(rules).toBeDefined();
      expect(tokens!.filename).not.toBe(rules!.filename);
    });

    it("requires tokens, axes and rules, and leaves the brand source optional", () => {
      const requiredIds = DESIGN_SYSTEM_PARTS.filter((part) => part.required).map((part) => part.id);
      expect(requiredIds).toEqual(expect.arrayContaining(["tokens", "axes", "rules", "metadata"]));
      expect(requiredIds).not.toContain("brand");
    });

    it("states what consumes each part", () => {
      for (const part of DESIGN_SYSTEM_PARTS) {
        expect(part.purpose.length).toBeGreaterThan(0);
      }
    });
  });

  describe("a complete design system", () => {
    it("reports no gaps", () => {
      const report = checkDesignSystemContract(COMPLETE_LISTING, VALID_METADATA);
      expect(report.complete).toBe(true);
      expect(report.missingRequired).toEqual([]);
      expect(report.metadataProblems).toEqual([]);
      expect(describeContractGaps(report)).toBe("");
    });

    it("stays complete without the optional brand source", () => {
      const withoutBrand = COMPLETE_LISTING.filter((entry) => entry !== "brand");
      const report = checkDesignSystemContract(withoutBrand, VALID_METADATA);
      expect(report.complete).toBe(true);
      expect(report.absentOptional).toContain("brand");
      expect(report.missingRequired).toEqual([]);
    });

    it("ignores entries the contract does not describe", () => {
      const report = checkDesignSystemContract([...COMPLETE_LISTING, "README.md", "scratch"], VALID_METADATA);
      expect(report.complete).toBe(true);
    });
  });

  describe("an incomplete design system", () => {
    it("names each missing required part and why it matters", () => {
      const report = checkDesignSystemContract(["design-system.yaml"], VALID_METADATA);
      expect(report.complete).toBe(false);
      const missingFilenames = report.missingRequired.map((part) => part.filename);
      expect(missingFilenames).toEqual(
        expect.arrayContaining(["tokens.json", "axes.yaml", "rules.md"]),
      );
      for (const part of report.missingRequired) {
        expect(part.purpose.length).toBeGreaterThan(0);
      }
    });

    it("reports rather than throws when everything is absent", () => {
      expect(() => checkDesignSystemContract([], null)).not.toThrow();
      const report = checkDesignSystemContract([], null);
      expect(report.complete).toBe(false);
      expect(report.presentParts).toEqual([]);
    });

    it("renders the gaps as readable lines", () => {
      const report = checkDesignSystemContract(["design-system.yaml", "axes.yaml", "rules.md"], VALID_METADATA);
      const described = describeContractGaps(report);
      expect(described).toContain("tokens.json");
      expect(described.split("\n")).toHaveLength(1);
    });
  });

  describe("metadata problems are distinct from a missing metadata file", () => {
    it("treats an absent metadata file as a missing part, not a metadata problem", () => {
      const withoutMetadata = COMPLETE_LISTING.filter((entry) => entry !== "design-system.yaml");
      const report = checkDesignSystemContract(withoutMetadata, null);
      expect(report.missingRequired.map((part) => part.id)).toContain("metadata");
      expect(report.metadataProblems).toEqual([]);
    });

    it("flags a metadata file that is present but unreadable", () => {
      const report = checkDesignSystemContract(COMPLETE_LISTING, null);
      expect(report.complete).toBe(false);
      expect(report.metadataProblems.join(" ")).toContain("could not be read");
    });

    it("flags a metadata file that declares no version, since nothing could pin to it", () => {
      const report = checkDesignSystemContract(COMPLETE_LISTING, { name: "acme" });
      expect(report.complete).toBe(false);
      expect(report.metadataProblems.join(" ")).toContain("no version");
    });
  });

  describe("fundamental families", () => {
    const withFundamentals: DesignSystemMetadata = {
      ...VALID_METADATA,
      fundamentals: ["primary", "text"],
    };

    it("returns the families a design system declares", () => {
      expect(resolveFundamentalFamilies(withFundamentals).families).toEqual(["primary", "text"]);
    });

    it("reports a reason rather than a bare empty list when none are declared", () => {
      const resolved = resolveFundamentalFamilies(VALID_METADATA);
      expect(resolved.families).toEqual([]);
      expect(resolved.unpopulatedReason).toBeTruthy();
    });

    it("treats absent metadata the same as metadata declaring nothing", () => {
      expect(resolveFundamentalFamilies(null).unpopulatedReason).toBeTruthy();
    });

    it("leaves the declaration unvalidated when the caller has no tokens to check it against", () => {
      const resolved = resolveFundamentalFamilies({ ...VALID_METADATA, fundamentals: ["invented"] });
      expect(resolved.families).toEqual(["invented"]);
      expect(resolved.unknownFamilies).toBeUndefined();
    });

    it("reports a declared family that matches no token rather than dropping it silently", () => {
      const resolved = resolveFundamentalFamilies(
        { ...VALID_METADATA, fundamentals: ["primary", "invented"] },
        ["primary", "text", "spacing"],
      );
      expect(resolved.families).toEqual(["primary"]);
      expect(resolved.unknownFamilies).toEqual(["invented"]);
    });

    it("keeps an undeclared fundamentals set out of the completeness verdict", () => {
      const report = checkDesignSystemContract(COMPLETE_LISTING, VALID_METADATA);
      expect(report.complete).toBe(true);
      expect(report.fundamentals.unpopulatedReason).toBeTruthy();
    });

    it("surfaces declared families on the contract report", () => {
      const report = checkDesignSystemContract(COMPLETE_LISTING, withFundamentals);
      expect(report.fundamentals.families).toEqual(["primary", "text"]);
      expect(report.fundamentals.unpopulatedReason).toBeUndefined();
    });
  });
});
