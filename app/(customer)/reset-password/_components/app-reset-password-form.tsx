"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";

export type ResetApp = "customer" | "mechanic";

// Same rule as both apps' own reset screens and the website's set-password form.
const MIN_LENGTH = 8;

const APP_LINK: Record<ResetApp, string> = {
  customer: "bmtcustomer://",
  mechanic: "bmtmechanic://",
};

const EXPIRED =
  "This link has expired or has already been used. Request a new one from the app's sign-in screen and we'll email it straight over.";

export function AppResetPasswordForm({
  tokenHash,
  app,
}: {
  tokenHash: string | null;
  app: ResetApp | null;
}) {
  const supabase = createClient();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  // The token is single-use. Once it has been redeemed, a retry (say Supabase
  // refused the password) must reuse the session rather than redeem it again.
  const verified = useRef(false);

  if (!tokenHash) {
    return <Notice>{EXPIRED}</Notice>;
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <div className="rounded-button border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          Your password has been changed. Open the Book My Tech app and sign in with your new
          password.
        </div>
        {app && (
          <a href={APP_LINK[app]}>
            <Button variant="primary" size="lg" fullWidth>
              Open the app
            </Button>
          </a>
        )}
      </div>
    );
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_LENGTH) {
      setError(`Use at least ${MIN_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    startTransition(async () => {
      if (!verified.current) {
        const { error: verifyErr } = await supabase.auth.verifyOtp({
          token_hash: tokenHash!,
          type: "recovery",
        });
        if (verifyErr) {
          setError(EXPIRED);
          return;
        }
        verified.current = true;
      }

      const { error: updateErr } = await supabase.auth.updateUser({ password });
      if (updateErr) {
        setError(updateErr.message);
        return;
      }

      // They sign in to the app, not here: don't leave a website session behind
      // on what may be a shared computer.
      await supabase.auth.signOut({ scope: "local" });
      setDone(true);
    });
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-text-primary">New password</span>
        <input
          type="password"
          name="password"
          autoComplete="new-password"
          required
          minLength={MIN_LENGTH}
          disabled={pending}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={`At least ${MIN_LENGTH} characters`}
          className="h-11 rounded-button border border-border bg-surface-card px-3.5 text-sm text-text-primary placeholder:text-text-disabled focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-brand-blue/20 disabled:opacity-50"
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-text-primary">Confirm password</span>
        <input
          type="password"
          name="confirm"
          autoComplete="new-password"
          required
          disabled={pending}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          className="h-11 rounded-button border border-border bg-surface-card px-3.5 text-sm text-text-primary focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-brand-blue/20 disabled:opacity-50"
        />
      </label>

      {error && (
        <p
          role="alert"
          className="rounded-button border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      <Button type="submit" variant="primary" size="lg" fullWidth disabled={pending} className="mt-2">
        {pending ? "Saving…" : "Save new password"}
      </Button>
    </form>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-button border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
      {children}
    </div>
  );
}
