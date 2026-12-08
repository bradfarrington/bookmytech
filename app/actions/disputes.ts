"use server";

import { createClient } from "@/lib/supabase/server";
import { sendEmail } from "@/lib/email/send";
import { renderTemplateEmail } from "@/emails/resolve";
import { formatPrice, formatJobNumber } from "@/lib/utils";
import { RESOLUTION_LABELS, RESOLUTION_OPTIONS, mechanicPayoutLine, type ResolutionKind } from "@/lib/disputes/constants";
import { grantCredit } from "@/lib/credits/credits";
import { refundPayment } from "@/lib/stripe/refund";
import { recordRefundClawback, recordRefundFromMechanicStripe } from "@/lib/mechanics/balance";
import { applySuspension } from "@/lib/mechanics/suspend";
import type { BookingCaller } from "@/lib/bookings/ownership";
import {
  escalateDisputeFor,
  notifyMechanicOfDispute,
  openDisputeFor,
  partyForDispute,
  revalidateDispute,
  sendDisputeMessageFor,
  serviceName,
  uploadDisputePhotoFor,
  withdrawDisputeFor,
  type OpenDisputeInput,
  type DisputeResult,
  type SimpleResult,
  type DisputeMessageAudience,
} from "@/lib/disputes/core";

// The WEBSITE's entry points into the dispute lifecycle. The party-facing four
// are thin wrappers whose only job is to answer "who is acting?" from the
// session COOKIE and hand that to lib/disputes/core.ts, which holds the logic
// and is shared with the mobile route handlers (app/api/mobile/v1/disputes/**,
// app/api/mobile/v1/bookings/[id]/disputes).
//
// The caller is deliberately NOT a parameter of these functions. Every export of
// a "use server" file is a public endpoint the browser can call with arguments
// of its choosing, so a `callerId` argument here would let anyone dispute,
// withdraw or post into anyone else's case in their name. Mobile threads its
// caller through explicitly because it resolves that caller from a verified
// Bearer token in a route handler, where nothing is client-supplied either.
//
// `resolveDispute` stays here whole: arbitration is admin-only, and ONLY Book My
// Tech decides a dispute (owner decision 2026-09-17) — neither app has, or may
// be given, a route that resolves one or moves money on one. Escalation ("ask
// Book My Tech to step in") hands the decision over without making it, so it
// lives in the core and the mechanic app has it too.

export type { OpenDisputeInput, DisputeResult, SimpleResult } from "@/lib/disputes/core";

export interface ResolveDisputeInput {
  resolution: ResolutionKind;
  /** Partial-refund amount (ignored for full/no refund). */
  refundPence?: number;
  /** Compensation credit to the customer (any resolution). */
  creditPence?: number;
  /** Customer-facing explanation (required). */
  note: string;
  /** Flag the mechanic's account (a dispute_loss performance flag). */
  flagMechanic?: boolean;
}

/**
 * `getUser()` rather than `getSession()`: it verifies the JWT with Supabase
 * instead of trusting the cookie's claims, which is what you want before
 * reversing a mechanic's payout.
 */
async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false as const, error: "Please sign in." };
  return { ok: true as const, userId: user.id, email: user.email ?? null };
}

/**
 * The guard as the shared `BookingCaller`. The email arm matters: a booking made
 * before accounts were required has no customer_id and is linked by email, so
 * dropping the email here would lock those customers out of their own disputes.
 */
function callerOf(guard: { userId: string; email: string | null }): BookingCaller {
  return { userId: guard.userId, email: guard.email };
}

// ---------------------------------------------------------------------------
// Party actions — thin wrappers over the shared core.
// ---------------------------------------------------------------------------

export async function uploadDisputePhoto(
  formData: FormData,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const guard = await requireUser();
  if (!guard.ok) return guard;

  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "No photo selected." };
  return uploadDisputePhotoFor(file, guard.userId);
}

export async function openDispute(
  bookingId: string,
  input: OpenDisputeInput,
): Promise<DisputeResult> {
  const guard = await requireUser();
  if (!guard.ok) return guard;
  return openDisputeFor(bookingId, input, callerOf(guard));
}

/**
 * `visibleTo` makes it a private note for one party. The core honours it only
 * from an admin, so it is safe as an argument: from anyone else it is ignored.
 */
export async function sendDisputeMessage(
  disputeId: string,
  body: string,
  visibleTo: DisputeMessageAudience = null,
): Promise<SimpleResult> {
  const guard = await requireUser();
  if (!guard.ok) return guard;
  const result = await sendDisputeMessageFor(disputeId, body, callerOf(guard), { visibleTo });
  return result.ok ? { ok: true } : result;
}

export async function withdrawDispute(disputeId: string): Promise<SimpleResult> {
  const guard = await requireUser();
  if (!guard.ok) return guard;
  return withdrawDisputeFor(disputeId, callerOf(guard));
}

// ---------------------------------------------------------------------------
// Escalate to the admin mediator (manual; the cron does it automatically at 48h).
// ---------------------------------------------------------------------------

export async function escalateDispute(disputeId: string): Promise<SimpleResult> {
  const guard = await requireUser();
  if (!guard.ok) return guard;
  return escalateDisputeFor(disputeId, callerOf(guard));
}

// ---------------------------------------------------------------------------
// Admin arbitration — the binding decision (Step 4).
// ---------------------------------------------------------------------------

export async function resolveDispute(
  disputeId: string,
  input: ResolveDisputeInput,
): Promise<SimpleResult> {
  const guard = await requireUser();
  if (!guard.ok) return guard;

  const party = await partyForDispute(disputeId, callerOf(guard));
  if (!party.ok) return party;
  const { admin, dispute, booking, userId, role } = party;
  if (role !== "admin") return { ok: false, error: "Only an admin can arbitrate a dispute." };
  if (["resolved", "withdrawn"].includes(dispute.status))
    return { ok: false, error: "This dispute is already closed." };
  const note = input.note.trim();
  if (!note) return { ok: false, error: "Add a customer-facing explanation for the decision." };
  if (!RESOLUTION_OPTIONS[dispute.kind].includes(input.resolution))
    return { ok: false, error: "Pick an outcome from the list." };

  // Money model (owner decision 2026-08-27, replacing the reverse-on-open hold):
  // the mechanic was paid at completion and KEEPS that transfer whatever the
  // outcome. "No refund" / "resolved" moves no money at all. A full or partial
  // refund is fronted by BMT from its Stripe balance and clawed back from the
  // mechanic through the ledger — their balance goes negative by the refunded
  // amount and is netted off their next payout (lib/mechanics/balance.ts,
  // completeAndCharge). Identical to the admin refund in app/actions/bookings.ts.

  // Money facts for this booking.
  const { data: money } = await admin
    .from("bookings")
    .select("total_pence, credit_applied_pence, stripe_payment_intent_id, stripe_account_id, customer_id")
    .eq("id", dispute.booking_id)
    .single();
  const chargedPence = Math.max(0, (money?.total_pence ?? 0) - (money?.credit_applied_pence ?? 0));

  // Resolve the amounts from the chosen outcome.
  let refundPence = 0;
  if (input.resolution === "full_refund") refundPence = chargedPence;
  else if (input.resolution === "partial_refund")
    refundPence = Math.min(Math.max(0, Math.round(input.refundPence ?? 0)), chargedPence);
  const creditPence = Math.max(0, Math.round(input.creditPence ?? 0));
  const ref = formatJobNumber(booking.job_number);

  // 1) Refund the customer's card (if there's a captured charge). Retry-safe:
  //    a refund this dispute already issued (an earlier attempt that failed
  //    further down, or a double click) is not issued again.
  if (refundPence > 0 && money?.stripe_payment_intent_id) {
    const { data: prior } = await admin
      .from("booking_events")
      .select("id")
      .eq("booking_id", dispute.booking_id)
      .eq("event_type", "payment_refunded")
      .eq("payload->>dispute_id", disputeId)
      .limit(1);
    if (!prior?.length) {
      const r = await refundPayment(money.stripe_payment_intent_id, refundPence, money.stripe_account_id ?? null);
      if (!r.ok) return { ok: false, error: `Refund failed: ${r.error}. Nothing was changed. Try again.` };
      await admin.from("booking_events").insert({
        booking_id: dispute.booking_id,
        event_type: "payment_refunded",
        actor_id: userId,
        actor_role: "admin",
        reason: RESOLUTION_LABELS[input.resolution],
        payload: { amount_pence: refundPence, refund_id: r.refundId, dispute_id: disputeId },
      });

      // 2) Recover it from the mechanic — balance goes negative, netted off
      //    their next payout. No mechanic → BMT absorbs it.
      if (booking.mechanic_id) {
        // Task 88: a direct charge's refund came out of the mechanic's Stripe balance.
        await (money.stripe_account_id ? recordRefundFromMechanicStripe : recordRefundClawback)(
          admin,
          booking.mechanic_id,
          dispute.booking_id,
          refundPence,
          r.refundId,
          userId,
          `Dispute refund on job ${ref}: ${RESOLUTION_LABELS[input.resolution]}`,
        );
      }
    }
  }

  // 3) Compensation credit.
  if (creditPence > 0 && money?.customer_id) {
    await grantCredit(admin, money.customer_id, creditPence, "compensation", `Dispute resolution: booking ${ref}`);
  }

  // 4) Flag the mechanic on a loss.
  const lostByMechanic = input.flagMechanic || refundPence > 0;
  if (lostByMechanic && booking.mechanic_id) {
    await admin.from("mechanic_flags").insert({
      mechanic_id: booking.mechanic_id,
      flag_type: "dispute_loss",
      severity: input.resolution === "full_refund" ? "high" : "medium",
      related_dispute_id: disputeId,
      notes: `Dispute resolved: ${RESOLUTION_LABELS[input.resolution]}.`,
    });

    // 3+ dispute losses in 30 days → auto-suspend pending review.
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { count } = await admin
      .from("mechanic_flags")
      .select("id", { count: "exact", head: true })
      .eq("mechanic_id", booking.mechanic_id)
      .eq("flag_type", "dispute_loss")
      .gte("created_at", since);
    if ((count ?? 0) >= 3) {
      await applySuspension(
        admin,
        booking.mechanic_id,
        "3 or more disputes lost in 30 days. Suspended pending review.",
        null,
        userId,
      );
    }
  }

  // 5) Close the dispute + restore the booking.
  await admin
    .from("disputes")
    .update({
      status: "resolved",
      resolution: input.resolution,
      resolution_refund_pence: refundPence,
      resolution_credit_pence: creditPence,
      resolution_note: note,
      resolved_at: new Date().toISOString(),
      resolved_by: userId,
      resolved_by_role: "admin",
    })
    .eq("id", disputeId);
  // A warranty claim never moved the booking (and a dispute opened beside it
  // may still be open), so only a dispute puts it back to `completed`.
  if (dispute.kind !== "warranty")
    await admin.from("bookings").update({ status: "completed" }).eq("id", dispute.booking_id);
  await admin.from("booking_events").insert({
    booking_id: dispute.booking_id,
    event_type: "dispute_resolved",
    actor_id: userId,
    actor_role: "admin",
    reason: RESOLUTION_LABELS[input.resolution],
    payload: {
      dispute_id: disputeId,
      resolution: input.resolution,
      refund_pence: refundPence,
      credit_pence: creditPence,
      kind: dispute.kind,
    },
  });

  // 6) Tell both parties.
  if (booking.customer_email) {
    const to = booking.customer_email;
    renderTemplateEmail("dispute_resolved_customer", {
      ref,
      note,
      refund_line: refundPence > 0 ? `A refund of ${formatPrice(refundPence)} has been issued to your card.` : "",
      credit_line: creditPence > 0 ? `We've added ${formatPrice(creditPence)} credit to your account.` : "",
    })
      .then(({ subject, html }) => sendEmail({ to, subject, html }))
      .catch(() => {});
  }
  const payoutLine = mechanicPayoutLine(refundPence);
  await notifyMechanicOfDispute(
    admin,
    booking,
    disputeId,
    "dispute_resolved_mechanic",
    { ref, service: serviceName(booking), decision: RESOLUTION_LABELS[input.resolution], payout_line: payoutLine },
    `${RESOLUTION_LABELS[input.resolution]}. ${payoutLine}`,
  );

  revalidateDispute(disputeId, dispute.booking_id);
  return { ok: true };
}
