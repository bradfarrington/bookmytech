import { apiError } from "@/lib/mobile/respond";

// GET /api/mobile/v1/config — runtime settings the apps would otherwise have to
// bake in at build time. PUBLIC (no token): everything here already ships in
// the website's browser bundle.
//
// 200: { stripePublishableKey: "pk_test_…" | "pk_live_…" }
// 503: { error } — the key isn't configured on this deployment.
//
// Why it exists: a publishable key must belong to the same Stripe account as
// STRIPE_SECRET_KEY, or the app can't confirm the PaymentIntents this server
// creates. Baked into the app binary, every sandbox switch (and the move to
// live) meant rebuilding and resubmitting the customer app. Served from here,
// Vercel's NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is the only copy — change it
// alongside STRIPE_SECRET_KEY, redeploy, and the installed apps follow. The app
// fetches this before every payment sheet, so it never caches a stale key.

export const dynamic = "force-dynamic";

export function GET(): Response {
  const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

  // Only ever a publishable key. If someone pastes an sk_/rk_ into this var by
  // mistake, refuse rather than hand a secret to every caller.
  if (!key || !key.startsWith("pk_")) {
    console.error("[config] NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY missing or not a pk_ key");
    return apiError("Payments aren't available right now. Please try again later.", 503);
  }

  return Response.json(
    { stripePublishableKey: key },
    { headers: { "Cache-Control": "no-store" } },
  );
}
