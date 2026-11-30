import "server-only";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { renderTemplateEmail } from "@/emails/resolve";
import { sendPushToCustomer } from "@/lib/push/send";
import { pushMechanicUpdate } from "@/lib/push/mechanic-updates";
import { sendSms } from "@/lib/sms/send-sms";
import { renderSmsTemplate } from "@/lib/sms/render-template";
import { savedCardBelongsTo } from "@/lib/payments/saved-cards";
import { placeMechanicHold, releaseHold, stripeOrNull, type HoldOutcome } from "@/lib/payments/mechanic-hold";
import { formatJobNumber, formatPrice, siteUrl } from "@/lib/utils";

// The booking's hold (Task 88): placed on the accepting mechanic's own Stripe
// account with the card saved at checkout.
//
// Owner decisions (Brad, 2026-11-30):
//   • The job stays with the mechanic who accepted, whatever happens to the
//     hold. No automatic cancellation: what to do about a card that won't
//     authorise is the mechanic's call (they can message the customer, or
//     cancel the job the usual way).
//   • The mechanic sees a warning on the job until the card is authorised;
//     the customer is asked to approve it (email, text, push, and a banner on
//     their booking).
//
// `payment_hold_status`: held | needs_customer | failed. Null until accepted.

type Admin = ReturnType<typeof createAdminClient>;

const BOOKING_HOLD_COLUMNS =
  "id, job_number, status, customer_id, customer_email, customer_name, customer_phone, mechanic_id, payment_mode, total_pence, credit_applied_pence, discount_pence, stripe_payment_intent_id, stripe_account_id, stripe_customer_id, stripe_payment_method_id, payment_hold_status";

interface HoldBooking {
  id: string;
  job_number: number | null;
  status: string;
  customer_id: string | null;
  customer_email: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  mechanic_id: string | null;
  payment_mode: string | null;
  total_pence: number | null;
  credit_applied_pence: number | null;
  discount_pence: number | null;
  stripe_payment_intent_id: string | null;
  stripe_account_id: string | null;
  stripe_customer_id: string | null;
  stripe_payment_method_id: string | null;
  payment_hold_status: string | null;
}

/** What the customer owes on the base booking: the total less BMT-funded discount and credit. */
export function bookingChargePence(b: Pick<HoldBooking, "total_pence" | "credit_applied_pence" | "discount_pence">): number {
  return Math.max(0, (b.total_pence ?? 0) - (b.credit_applied_pence ?? 0) - (b.discount_pence ?? 0));
}

async function mechanicAccount(admin: Admin, mechanicId: string): Promise<string | null> {
  const { data } = await admin.from("mechanics").select("stripe_account_id").eq("id", mechanicId).maybeSingle();
  return (data as { stripe_account_id: string | null } | null)?.stripe_account_id ?? null;
}

async function mechanicName(admin: Admin, mechanicId: string): Promise<string> {
  const { data } = await admin.from("profiles").select("full_name").eq("id", mechanicId).maybeSingle();
  return (data?.full_name as string | null) ?? "Your mechanic";
}

async function loadBooking(admin: Admin, bookingId: string): Promise<HoldBooking | null> {
  const { data } = await admin.from("bookings").select(BOOKING_HOLD_COLUMNS).eq("id", bookingId).maybeSingle();
  return (data as HoldBooking | null) ?? null;
}

async function recordOutcome(
  admin: Admin,
  booking: HoldBooking,
  account: string,
  outcome: HoldOutcome,
  actor: { id: string | null; role: "mechanic" | "customer" | "admin" | "system" },
): Promise<void> {
  const now = new Date().toISOString();
  const status = outcome.status;
  await admin
    .from("bookings")
    .update({
      stripe_account_id: account,
      // A needs_customer outcome from an off-session attempt has no intent;
      // the customer's approval places a fresh one.
      stripe_payment_intent_id: outcome.status === "failed" ? null : outcome.intentId,
      payment_hold_status: status,
      payment_hold_error: outcome.status === "failed" ? outcome.error : null,
      payment_hold_updated_at: now,
    })
    .eq("id", booking.id);
  await admin.from("booking_events").insert({
    booking_id: booking.id,
    event_type: "note",
    actor_id: actor.id,
    actor_role: actor.role,
    payload: {
      note:
        status === "held"
          ? "Card authorised in the mechanic's name."
          : status === "needs_customer"
            ? "The customer's bank wants them to approve the payment."
            : `The card wasn't authorised: ${outcome.status === "failed" ? outcome.error : ""}`,
      payment_hold_status: status,
      stripe_account_id: account,
      ...(outcome.status !== "failed" && outcome.intentId ? { payment_intent_id: outcome.intentId } : {}),
    },
  });
}

/** Tell the customer their mechanic is waiting on their card. Best-effort. */
async function askCustomerToApprove(admin: Admin, booking: HoldBooking): Promise<void> {
  if (!booking.mechanic_id) return;
  const name = await mechanicName(admin, booking.mechanic_id);
  const url = `${siteUrl()}/dashboard/bookings/${booking.id}`;
  const ref = formatJobNumber(booking.job_number);
  if (booking.customer_email) {
    const to = booking.customer_email;
    renderTemplateEmail("payment_approval_needed", {
      name: booking.customer_name ?? "there",
      mechanic: name,
      ref,
      amount: formatPrice(bookingChargePence(booking)),
      url,
    })
      .then(({ subject, html }) => sendEmail({ to, subject, html }))
      .catch(console.error);
  }
  if (booking.customer_phone) {
    const phone = booking.customer_phone;
    renderSmsTemplate("payment_approval_needed", { mechanic: name, ref, url })
      .then((body) => sendSms({ to: phone, body }))
      .catch(() => {});
  }
  sendPushToCustomer(booking.customer_id, {
    title: "Please approve your payment",
    body: `${name} has accepted your job. Your bank needs you to approve the payment.`,
    bookingId: booking.id,
  }).catch(() => {});
}

/**
 * Place the hold when a mechanic accepts. Off-session: the customer isn't
 * here. Never refuses the accept; the outcome is recorded on the booking.
 */
export async function placeBookingHoldOnAccept(bookingId: string, mechanicId: string): Promise<void> {
  const admin = createAdminClient();
  const booking = await loadBooking(admin, bookingId);
  if (!booking || booking.payment_mode !== "deferred") return;
  const charge = bookingChargePence(booking);
  if (charge <= 0) return;

  const stripe = await stripeOrNull();
  const account = await mechanicAccount(admin, mechanicId);
  if (!stripe || !account || !booking.stripe_customer_id || !booking.stripe_payment_method_id) {
    // Eligibility requires a card-ready account, so this is a misconfiguration.
    console.error("[booking hold] can't place the hold", bookingId, { account: !!account, stripe: !!stripe });
    await recordOutcome(admin, booking, account ?? "", { status: "failed", error: "We couldn't authorise your card just now." }, { id: null, role: "system" });
    return;
  }

  const outcome = await placeMechanicHold(stripe, {
    account,
    stripeCustomerId: booking.stripe_customer_id,
    paymentMethodId: booking.stripe_payment_method_id,
    amountPence: charge,
    description: `Job ${formatJobNumber(booking.job_number)}, booked through Book My Tech`,
    metadata: { booking_id: booking.id, customer_id: booking.customer_id ?? "", kind: "booking" },
  });
  await recordOutcome(admin, booking, account, outcome, { id: mechanicId, role: "mechanic" });
  if (outcome.status !== "held") await askCustomerToApprove(admin, booking);
}

export type ApproveHoldResult =
  | { ok: true; status: "held" }
  | {
      ok: true;
      status: "authenticate";
      /** Finish with handleNextAction against `stripeAccountId`, then confirm. */
      clientSecret: string;
      paymentIntentId: string;
      stripeAccountId: string;
    }
  | { ok: false; error: string };

/**
 * The customer approves the hold (they're here). Optionally with another of
 * their saved cards. Returns `authenticate` when their bank wants to check.
 */
export async function approveBookingHoldFor(
  bookingId: string,
  customerId: string,
  paymentMethodId?: string | null,
): Promise<ApproveHoldResult> {
  const admin = createAdminClient();
  const booking = await loadBooking(admin, bookingId);
  if (!booking || booking.customer_id !== customerId) return { ok: false, error: "That booking no longer exists." };
  if (booking.payment_hold_status === "held") return { ok: true, status: "held" };
  if (!booking.mechanic_id || !booking.payment_hold_status || ["completed", "cancelled"].includes(booking.status)) {
    return { ok: false, error: "There's nothing to approve on this booking." };
  }
  const stripe = await stripeOrNull();
  const account = booking.stripe_account_id || (await mechanicAccount(admin, booking.mechanic_id));
  if (!stripe || !account || !booking.stripe_customer_id) {
    return { ok: false, error: "Payments aren't available right now. Please try again shortly." };
  }

  // Another saved card, proved to be theirs; it becomes the booking's card.
  let card = booking.stripe_payment_method_id;
  if (paymentMethodId && paymentMethodId !== card) {
    const owner = await savedCardBelongsTo(customerId, paymentMethodId);
    if (!owner) return { ok: false, error: "We couldn't find that card. Please choose another." };
    card = paymentMethodId;
    await admin.from("bookings").update({ stripe_payment_method_id: card, stripe_customer_id: owner }).eq("id", booking.id);
  }
  if (!card) return { ok: false, error: "Please add a card in Payment methods, then try again." };

  // An attempt still waiting on the bank is reused, not doubled.
  await releaseHold(stripe, booking.stripe_payment_intent_id, account);

  const outcome = await placeMechanicHold(stripe, {
    account,
    stripeCustomerId: booking.stripe_customer_id,
    paymentMethodId: card,
    amountPence: bookingChargePence(booking),
    description: `Job ${formatJobNumber(booking.job_number)}, booked through Book My Tech`,
    metadata: { booking_id: booking.id, customer_id: customerId, kind: "booking" },
    onSession: true,
  });
  await recordOutcome(admin, booking, account, outcome, { id: customerId, role: "customer" });
  if (outcome.status === "held") {
    await onHoldAuthorised(admin, booking);
    return { ok: true, status: "held" };
  }
  if (outcome.status === "needs_customer" && outcome.intentId && outcome.clientSecret) {
    return {
      ok: true,
      status: "authenticate",
      clientSecret: outcome.clientSecret,
      paymentIntentId: outcome.intentId,
      stripeAccountId: account,
    };
  }
  return { ok: false, error: outcome.status === "failed" ? outcome.error : "We couldn't authorise your card. Please try again." };
}

/** After the customer's device finishes the bank's check: prove it, then mark the hold. */
export async function confirmBookingHoldFor(
  bookingId: string,
  customerId: string,
  paymentIntentId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const admin = createAdminClient();
  const booking = await loadBooking(admin, bookingId);
  if (!booking || booking.customer_id !== customerId) return { ok: false, error: "That booking no longer exists." };
  if (booking.payment_hold_status === "held" && booking.stripe_payment_intent_id === paymentIntentId) return { ok: true };
  if (booking.stripe_payment_intent_id !== paymentIntentId || !booking.stripe_account_id) {
    return { ok: false, error: "We couldn't find that payment. Please try approving it again." };
  }
  const stripe = await stripeOrNull();
  if (!stripe) return { ok: false, error: "Payments aren't available right now. Please try again shortly." };
  let intent;
  try {
    intent = await stripe.paymentIntents.retrieve(paymentIntentId, {}, { stripeAccount: booking.stripe_account_id });
  } catch {
    return { ok: false, error: "We couldn't find that payment. Please try approving it again." };
  }
  if (intent.metadata?.booking_id !== booking.id) return { ok: false, error: "We couldn't find that payment." };
  if (intent.status !== "requires_capture") {
    return { ok: false, error: "Your bank hasn't approved the payment yet. Please try again." };
  }
  await recordOutcome(admin, booking, booking.stripe_account_id, { status: "held", intentId: intent.id }, { id: customerId, role: "customer" });
  await onHoldAuthorised(admin, booking);
  return { ok: true };
}

async function onHoldAuthorised(admin: Admin, booking: HoldBooking): Promise<void> {
  if (booking.mechanic_id) {
    pushMechanicUpdate(
      booking.mechanic_id,
      { title: "Card authorised", body: `The customer's card for job ${formatJobNumber(booking.job_number)} is now authorised.` },
      { type: "job", bookingId: booking.id },
    );
  }
  revalidatePath(`/dashboard/bookings/${booking.id}`);
  revalidatePath(`/mechanic/jobs/${booking.id}`);
}

/**
 * The mechanic is leaving the job (they cancelled, the customer asked for
 * another, an admin reassigned it): the hold is in THEIR name, so it goes
 * with them. The next mechanic to accept places a new one.
 */
export async function releaseBookingHoldForReassign(admin: Admin, bookingId: string): Promise<void> {
  const booking = await loadBooking(admin, bookingId);
  if (!booking || booking.payment_mode !== "deferred" || !booking.stripe_account_id) return;
  await releaseHold(await stripeOrNull(), booking.stripe_payment_intent_id, booking.stripe_account_id);
  await admin
    .from("bookings")
    .update({
      stripe_payment_intent_id: null,
      stripe_account_id: null,
      payment_hold_status: null,
      payment_hold_error: null,
      payment_hold_updated_at: new Date().toISOString(),
    })
    .eq("id", bookingId);
}
