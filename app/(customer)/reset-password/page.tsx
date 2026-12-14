import type { Metadata } from "next";
import { AuthShell } from "../_components/auth-shell";
import { AppResetPasswordForm, type ResetApp } from "./_components/app-reset-password-form";

export const metadata: Metadata = {
  title: "Choose a new password | Book My Tech",
  robots: { index: false, follow: false },
};

// Where the two apps' "forgot password" emails land (Supabase's Reset Password
// template, supabase/templates/reset-password.html). It used to send people
// straight into the app with bmtcustomer:// / bmtmechanic://, which only worked
// on the phone that had the app; opened on a laptop the link did nothing. Now the
// email links here, so the reset works on any device, and the person then signs
// in to the app with the new password.
//
// Public on purpose: the token in the link is the proof, redeemed in the form
// (not on page load, so an email scanner prefetching the link can't use it up).
// `app` is the RedirectTo the app asked for; it only picks which app to point
// back to, never where to redirect.

interface ResetPasswordPageProps {
  searchParams: Promise<{ token_hash?: string; app?: string }>;
}

function appFrom(redirectTo: string | undefined): ResetApp | null {
  if (!redirectTo) return null;
  if (redirectTo.startsWith("bmtmechanic:")) return "mechanic";
  if (redirectTo.startsWith("bmtcustomer:")) return "customer";
  return null;
}

export default async function ResetPasswordPage({ searchParams }: ResetPasswordPageProps) {
  const { token_hash: tokenHash, app } = await searchParams;
  return (
    <AuthShell title="Choose a new password" subtitle="Pick a new password for your Book My Tech account.">
      <AppResetPasswordForm tokenHash={tokenHash ?? null} app={appFrom(app)} />
    </AuthShell>
  );
}
