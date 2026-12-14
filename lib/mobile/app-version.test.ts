import { describe, expect, it } from "vitest";
import {
  appVersionVerdict,
  compareVersions,
  parseVersion,
  policyFromSetting,
  type AppVersionPolicy,
} from "./app-version";

const policy = (p: Partial<AppVersionPolicy>): AppVersionPolicy => ({
  minimum: null,
  latest: null,
  storeUrl: null,
  ...p,
});

describe("parseVersion / compareVersions", () => {
  it("reads dotted whole numbers and rejects anything else", () => {
    expect(parseVersion("1.2.10")).toEqual([1, 2, 10]);
    expect(parseVersion(" 2 ")).toEqual([2]);
    expect(parseVersion("1.0.0-beta")).toBeNull();
    expect(parseVersion("")).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
  });

  it("compares numerically, not as text, and pads missing parts", () => {
    expect(compareVersions([1, 10, 0], [1, 9, 0])).toBeGreaterThan(0);
    expect(compareVersions([1, 2], [1, 2, 0])).toBe(0);
    expect(compareVersions([1, 2, 0], [1, 2, 1])).toBeLessThan(0);
  });
});

describe("appVersionVerdict", () => {
  it("blocks a build below the minimum", () => {
    expect(appVersionVerdict("1.0.0", policy({ minimum: "1.1.0" })).status).toBe("update_required");
  });

  it("lets the minimum itself through", () => {
    expect(appVersionVerdict("1.1.0", policy({ minimum: "1.1.0" })).status).toBe("ok");
  });

  it("offers an update between the minimum and the latest", () => {
    const verdict = appVersionVerdict(
      "1.1.0",
      policy({ minimum: "1.0.0", latest: "1.2.0", storeUrl: "https://apps.apple.com/x" }),
    );
    expect(verdict).toEqual({
      status: "update_available",
      latestVersion: "1.2.0",
      storeUrl: "https://apps.apple.com/x",
    });
  });

  it("fails open: no policy, or a version it can't read, blocks nothing", () => {
    expect(appVersionVerdict("1.0.0", policy({})).status).toBe("ok");
    expect(appVersionVerdict("garbage", policy({ minimum: "9.0.0" })).status).toBe("ok");
    expect(appVersionVerdict("1.0.0", policy({ minimum: "not-a-version" })).status).toBe("ok");
  });
});

describe("policyFromSetting", () => {
  const setting = {
    customer: { ios: { minimum: "1.0.1", latest: "1.2.0", storeUrl: "https://apps.apple.com/x" } },
    mechanic: { android: { minimum: 3 } },
  };

  it("picks out one app and platform", () => {
    expect(policyFromSetting(setting, "customer", "ios")).toEqual({
      minimum: "1.0.1",
      latest: "1.2.0",
      storeUrl: "https://apps.apple.com/x",
    });
  });

  it("returns an empty policy for anything missing or malformed", () => {
    const empty = { minimum: null, latest: null, storeUrl: null };
    expect(policyFromSetting(setting, "customer", "android")).toEqual(empty);
    expect(policyFromSetting(setting, "mechanic", "android")).toEqual(empty);
    expect(policyFromSetting(null, "customer", "ios")).toEqual(empty);
    expect(policyFromSetting("nope", "customer", "ios")).toEqual(empty);
  });
});
