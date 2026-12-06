import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_HEAVY_HEADROOM_MB,
  DEFAULT_HEAVY_JOB_ESTIMATES,
  HEAVY_HEADROOM_ENV,
  HEAVY_JOBS_DIR_ENV,
  resolveHeavyHeadroomMb,
  resolveHeavyJobEstimates,
  resolveHeavyJobsDir,
} from "../heavy/settings";

describe("the heavy-job registry directory", () => {
  it("defaults to duncan/heavy-jobs under the user cache", () => {
    expect(resolveHeavyJobsDir(undefined, undefined, "/home/someone/.cache")).toBe(
      join("/home/someone/.cache", "duncan", "heavy-jobs"),
    );
  });

  it("takes the file's value over the default", () => {
    expect(resolveHeavyJobsDir("/srv/heavy", undefined, "/cache")).toBe("/srv/heavy");
  });

  it("takes the environment override over the file's value", () => {
    expect(HEAVY_JOBS_DIR_ENV).toBe("AI_HEAVY_JOBS_DIR");
    expect(resolveHeavyJobsDir("/srv/heavy", " /tmp/registry ", "/cache")).toBe("/tmp/registry");
  });

  it("skips an empty value at either layer and resolves a relative one", () => {
    expect(resolveHeavyJobsDir("", "  ", "/cache")).toBe(join("/cache", "duncan", "heavy-jobs"));
    expect(resolveHeavyJobsDir("relative/dir", undefined, "/cache")).toBe(resolve("relative/dir"));
  });
});

describe("the headroom", () => {
  it("defaults to 4 GB", () => {
    expect(DEFAULT_HEAVY_HEADROOM_MB).toBe(4096);
    expect(resolveHeavyHeadroomMb(undefined, undefined)).toBe(4096);
  });

  it("takes the file's value, then the environment override over it", () => {
    expect(HEAVY_HEADROOM_ENV).toBe("AI_HEAVY_HEADROOM_MB");
    expect(resolveHeavyHeadroomMb(2048, undefined)).toBe(2048);
    expect(resolveHeavyHeadroomMb(2048, "1024")).toBe(1024);
    expect(resolveHeavyHeadroomMb(2048, "0")).toBe(0);
  });

  it("ignores a value that is not a whole number of megabytes", () => {
    expect(resolveHeavyHeadroomMb("lots", "-5")).toBe(4096);
    expect(resolveHeavyHeadroomMb(1.5, "abc")).toBe(4096);
  });
});

describe("the peak estimates", () => {
  it("default to the figures from the incidents", () => {
    expect(resolveHeavyJobEstimates(undefined)).toEqual({
      testInBandMb: 2048,
      testWorkerMb: 1024,
      typecheckMb: 1536,
      buildMb: 4096,
      lintMb: 1536,
      otherMb: 2048,
    });
  });

  it("take the file's values key by key and keep the default for the rest", () => {
    const estimates = resolveHeavyJobEstimates({ testWorkerMb: 768, buildMb: "6144" });
    expect(estimates).toEqual({ ...DEFAULT_HEAVY_JOB_ESTIMATES, testWorkerMb: 768, buildMb: 6144 });
  });

  it("ignore unusable values and unknown keys", () => {
    const estimates = resolveHeavyJobEstimates({ lintMb: 0, typecheckMb: "big", unknownMb: 1 });
    expect(estimates).toEqual(DEFAULT_HEAVY_JOB_ESTIMATES);
    expect(resolveHeavyJobEstimates("not an object")).toEqual(DEFAULT_HEAVY_JOB_ESTIMATES);
  });

  it("are not shared with the defaults object", () => {
    resolveHeavyJobEstimates(undefined).buildMb = 1;
    expect(DEFAULT_HEAVY_JOB_ESTIMATES.buildMb).toBe(4096);
  });
});

// config.ts reads import.meta, which ts-jest cannot load, so its wiring is checked in the source.
describe("config.ts", () => {
  const source = readFileSync(join(__dirname, "..", "config.ts"), "utf-8");

  it("resolves the three heavy-job keys from config.json and the environment", () => {
    expect(source).toMatch(/heavyJobsDir: resolveHeavyJobsDir\(\s*overrides\.heavyJobsDir,\s*process\.env\[HEAVY_JOBS_DIR_ENV\]/);
    expect(source).toMatch(/heavyHeadroomMb: resolveHeavyHeadroomMb\(overrides\.heavyHeadroomMb, process\.env\[HEAVY_HEADROOM_ENV\]\)/);
    expect(source).toContain("heavyJobEstimates: resolveHeavyJobEstimates(overrides.heavyJobEstimates)");
  });
});
