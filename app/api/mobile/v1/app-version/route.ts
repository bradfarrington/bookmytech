import { createAdminClient } from "@/lib/supabase/admin";
import { apiError, apiOk } from "@/lib/mobile/respond";
import {
  appVersionVerdict,
  MOBILE_APP_VERSIONS_KEY,
  MOBILE_APPS,
  MOBILE_PLATFORMS,
  policyFromSetting,
  type MobileApp,
  type MobilePlatform,
} from "@/lib/mobile/app-version";

// GET /api/mobile/v1/app-version?app=customer|mechanic&platform=ios|android&version=1.0.0
//
// PUBLIC (no token): asked before sign-in, on every launch and foreground.
//
// 200: { status: "ok" | "update_available" | "update_required",
//        latestVersion: string | null, storeUrl: string | null }
// 400: { error } — app or platform missing or unknown.
//
// The app blocks only on "update_required", and carries on as normal if this
// call fails for any reason: see lib/mobile/app-version.ts.

export const dynamic = "force-dynamic";

// The policy changes rarely and this is called on every launch of every app,
// so each server instance re-reads it at most once a minute.
const CACHE_MS = 60_000;
let cached: { at: number; setting: unknown } | null = null;

async function readSetting(): Promise<unknown> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.setting;
  const { data, error } = await createAdminClient()
    .from("platform_settings")
    .select("value")
    .eq("key", MOBILE_APP_VERSIONS_KEY)
    .maybeSingle();
  if (error) throw error;
  cached = { at: Date.now(), setting: data?.value ?? null };
  return cached.setting;
}

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const app = params.get("app");
  const platform = params.get("platform");

  if (!MOBILE_APPS.includes(app as MobileApp) || !MOBILE_PLATFORMS.includes(platform as MobilePlatform)) {
    return apiError("Something went wrong. Please try again.", 400);
  }

  let setting: unknown;
  try {
    setting = await readSetting();
  } catch (err) {
    console.error("[app-version] couldn't read the version policy", err);
    return apiError("Something went wrong. Please try again.", 503);
  }

  const verdict = appVersionVerdict(
    params.get("version"),
    policyFromSetting(setting, app as MobileApp, platform as MobilePlatform),
  );
  return apiOk(verdict, 200);
}
