import "server-only";

import type Stripe from "stripe";

// Holds on the MECHANIC'S Stripe account (Task 88).
//
// Book My Tech is a platform; the mechanic is the seller. So every customer
// payment is a Stripe DIRECT CHARGE: a manual-capture PaymentIntent created on
// the mechanic's connected account (`stripeAccount`), with Book My Tech's
// commission taken as `application_fee_amount` when it is captured. The
// customer's statement shows the mechanic's business name, the mechanic pays
// Stripe's card fee, and Book My Tech's balance only ever holds its own fee.
//
// The card lives on the PLATFORM (a Stripe Customer, saved at checkout by a
// SetupIntent). A direct charge needs a PaymentMethod on the connected
// account, so each hold COPIES the saved card across first. Proved in Stripe
// test mode (Task 88 Stage 0): a copy is single-use, so every hold makes a
// fresh one; the platform card itself is reusable.
//
// Three outcomes, and the caller decides what each means for its booking:
//   held            — `requires_capture`: the money is reserved.
//   needs_customer  — the bank wants the customer to approve it (3-D Secure).
//                     Off-session this comes back as `authentication_required`
//                     and the attempt is dropped; on-session (the customer is
//                     in front of us) it comes back `requires_action` with a
//                     client secret their device finishes with handleNextAction.
//   failed          — declined. `error` is written for the customer.

export type HoldOutcome =
  | { status: "held"; intentId: string }
  | { status: "needs_customer"; intentId: string | null; clientSecret: string | null }
  | { status: "failed"; error: string };

export interface PlaceHoldArgs {
  /** The mechanic's connected account (acct_…). */
  account: string;
  /** The platform Stripe Customer the card belongs to. */
  stripeCustomerId: string;
  /** The platform PaymentMethod (pm_…) to copy. */
  paymentMethodId: string;
  amountPence: number;
  description: string;
  metadata: Record<string, string>;
  /**
   * The customer is here, approving it. The hold is confirmed without
   * `off_session` and with `use_stripe_sdk`, so a bank that wants to check
   * comes back as `requires_action` for their device to finish.
   */
  onSession?: boolean;
}

export const CARD_DECLINED =
  "Your bank declined the card. Please try a different card, or contact your bank.";
const HOLD_FAILED = "We couldn't authorise your card just now. Please try again in a moment.";

export async function stripeOrNull(): Promise<Stripe | null> {
  try {
    return (await import("@/lib/stripe/server")).stripe;
  } catch {
    return null;
  }
}

/** Options for a call on the mechanic's account, or the platform when `account` is null. */
export function on(account: string | null | undefined): Stripe.RequestOptions | undefined {
  return account ? { stripeAccount: account } : undefined;
}

export async function placeMechanicHold(stripe: Stripe, args: PlaceHoldArgs): Promise<HoldOutcome> {
  const opts = { stripeAccount: args.account };
  let copy: Stripe.PaymentMethod;
  try {
    copy = await stripe.paymentMethods.create(
      { customer: args.stripeCustomerId, payment_method: args.paymentMethodId },
      opts,
    );
  } catch (err) {
    console.error("[hold] copying the card to the mechanic's account failed", args.account, err);
    return { status: "failed", error: HOLD_FAILED };
  }

  try {
    const intent = await stripe.paymentIntents.create(
      {
        amount: args.amountPence,
        currency: "gbp",
        capture_method: "manual",
        payment_method: copy.id,
        // Card only, as at checkout: a redirect-only method has no business on
        // a hold captured days later.
        payment_method_types: ["card"],
        confirm: true,
        description: args.description,
        metadata: args.metadata,
        ...(args.onSession ? { use_stripe_sdk: true } : { off_session: true }),
      },
      opts,
    );
    if (intent.status === "requires_capture") return { status: "held", intentId: intent.id };
    if (intent.status === "requires_action")
      return { status: "needs_customer", intentId: intent.id, clientSecret: intent.client_secret };
    // Anything else holds nothing: drop it rather than leave it dangling.
    await stripe.paymentIntents.cancel(intent.id, {}, opts).catch(() => {});
    return { status: "failed", error: HOLD_FAILED };
  } catch (err) {
    const e = err as { code?: string; type?: string; raw?: { payment_intent?: { id?: string } } };
    const failedIntent = e.raw?.payment_intent?.id ?? null;
    if (failedIntent) await stripe.paymentIntents.cancel(failedIntent, {}, opts).catch(() => {});
    if (e.code === "authentication_required") return { status: "needs_customer", intentId: null, clientSecret: null };
    if (e.type === "StripeCardError") return { status: "failed", error: CARD_DECLINED };
    console.error("[hold] placing the hold failed", args.account, err);
    return { status: "failed", error: HOLD_FAILED };
  }
}

/**
 * Capture a hold, idempotently: one already captured is read back, and a
 * zero amount releases it. `applicationFeePence` is Book My Tech's share of
 * THIS capture; it only applies on a mechanic's account (`account` set).
 */
export async function captureHold(
  stripe: Stripe,
  intentId: string,
  account: string | null,
  amountToCapture: number,
  applicationFeePence = 0,
): Promise<{ ok: true; chargeId: string | null; amount: number } | { ok: false; error: string }> {
  const opts = on(account);
  try {
    const current = await stripe.paymentIntents.retrieve(intentId, {}, opts);
    const chargeOf = (pi: Stripe.PaymentIntent) =>
      typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null);
    if (current.status === "succeeded") return { ok: true, chargeId: chargeOf(current), amount: current.amount_received };
    if (amountToCapture <= 0) {
      await stripe.paymentIntents.cancel(intentId, {}, opts);
      return { ok: true, chargeId: null, amount: 0 };
    }
    const amount = Math.min(amountToCapture, current.amount);
    const fee = account ? Math.max(0, Math.min(Math.round(applicationFeePence), amount)) : 0;
    const intent = await stripe.paymentIntents.capture(
      intentId,
      { amount_to_capture: amount, ...(fee > 0 ? { application_fee_amount: fee } : {}) },
      opts,
    );
    return { ok: true, chargeId: chargeOf(intent), amount: intent.amount_received };
  } catch (err) {
    console.error("[hold] capture failed", intentId, err);
    return { ok: false, error: "the card payment couldn't be taken" };
  }
}

/** Release a hold that isn't needed. Never throws; a hold already gone is fine. */
export async function releaseHold(stripe: Stripe | null, intentId: string | null, account: string | null): Promise<void> {
  if (!stripe || !intentId) return;
  try {
    const intent = await stripe.paymentIntents.retrieve(intentId, {}, on(account));
    if (intent.status !== "canceled" && intent.status !== "succeeded") {
      await stripe.paymentIntents.cancel(intentId, {}, on(account));
    }
  } catch (err) {
    console.error("[hold] release failed", intentId, err);
  }
}

/**
 * Split Book My Tech's share of a job across the charges it was paid with.
 * Each capture can carry at most its own amount as a fee; greedy in order.
 */
export function allocateFees(
  captures: ReadonlyArray<{ key: string; amountPence: number }>,
  totalFeePence: number,
): Map<string, number> {
  let remaining = Math.max(0, Math.round(totalFeePence || 0));
  const out = new Map<string, number>();
  for (const c of captures) {
    const fee = Math.min(Math.max(0, Math.round(c.amountPence)), remaining);
    out.set(c.key, fee);
    remaining -= fee;
  }
  return out;
}
