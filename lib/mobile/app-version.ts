// Minimum-version gate for the two apps (go-live board, row 42).
//
// A shipped build can't be force-updated, so each app asks on launch (and when
// it comes back to the foreground) whether its own version is still supported,
// and shows a blocking "Update the app" screen when it isn't. The decision is
// made HERE rather than in the app, so what counts as too old can change
// without a new build.
//
// The policy lives in platform_settings under MOBILE_APP_VERSIONS_KEY, set by
// hand (SQL) until an admin screen exists:
//
//   {
//     "customer": {
//       "ios":     { "minimum": "1.0.0", "latest": "1.1.0", "storeUrl": "https://apps.apple.com/…" },
//       "android": { "minimum": "1.0.0", "latest": "1.1.0", "storeUrl": "https://play.google.com/…" }
//     },
//     "mechanic": { … }
//   }
//
// Every part is optional. No row, no entry or no `minimum` means nothing is
// blocked, and a version string we can't read is let through: a gate that
// fails closed would lock real customers out over a typo.

export const MOBILE_APP_VERSIONS_KEY = "mobile_app_versions";

export const MOBILE_APPS = ["customer", "mechanic"] as const;
export type MobileApp = (typeof MOBILE_APPS)[number];

export const MOBILE_PLATFORMS = ["ios", "android"] as const;
export type MobilePlatform = (typeof MOBILE_PLATFORMS)[number];

export interface AppVersionPolicy {
  /** Builds below this are blocked until updated. */
  minimum: string | null;
  /** The newest version in the store; builds below it may be told an update exists. */
  latest: string | null;
  /** Where the update button sends the user. */
  storeUrl: string | null;
}

export type AppVersionStatus = "ok" | "update_available" | "update_required";

export interface AppVersionVerdict {
  status: AppVersionStatus;
  latestVersion: string | null;
  storeUrl: string | null;
}

const EMPTY_POLICY: AppVersionPolicy = { minimum: null, latest: null, storeUrl: null };

/** "1.2.10" → [1, 2, 10]. Null for anything that isn't dotted whole numbers. */
export function parseVersion(version: string | null | undefined): number[] | null {
  if (typeof version !== "string") return null;
  const trimmed = version.trim();
  if (!/^\d+(\.\d+){0,3}$/.test(trimmed)) return null;
  return trimmed.split(".").map(Number);
}

/** Negative if a < b, 0 if equal, positive if a > b. Missing parts count as 0 (1.2 = 1.2.0). */
export function compareVersions(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function appVersionVerdict(
  version: string | null | undefined,
  policy: AppVersionPolicy,
): AppVersionVerdict {
  const base = { latestVersion: policy.latest, storeUrl: policy.storeUrl };
  const current = parseVersion(version);
  if (!current) return { status: "ok", ...base };

  const minimum = parseVersion(policy.minimum);
  if (minimum && compareVersions(current, minimum) < 0) {
    return { status: "update_required", ...base };
  }
  const latest = parseVersion(policy.latest);
  if (latest && compareVersions(current, latest) < 0) {
    return { status: "update_available", ...base };
  }
  return { status: "ok", ...base };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Pull one app/platform's policy out of the stored setting, tolerating any shape. */
export function policyFromSetting(
  setting: unknown,
  app: MobileApp,
  platform: MobilePlatform,
): AppVersionPolicy {
  if (!setting || typeof setting !== "object") return EMPTY_POLICY;
  const forApp = (setting as Record<string, unknown>)[app];
  if (!forApp || typeof forApp !== "object") return EMPTY_POLICY;
  const entry = (forApp as Record<string, unknown>)[platform];
  if (!entry || typeof entry !== "object") return EMPTY_POLICY;
  const e = entry as Record<string, unknown>;
  return {
    minimum: stringOrNull(e.minimum),
    latest: stringOrNull(e.latest),
    storeUrl: stringOrNull(e.storeUrl),
  };
}
