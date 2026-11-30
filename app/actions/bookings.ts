"use server";

import { placeBookingHoldOnAccept, releaseBookingHoldForReassign } from "@/lib/payments/booking-hold";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { refundAcrossIntents } from "@/lib/stripe/refund";
import { recordRefundClawback, recordRefundFromMechanicStripe } from "@/lib/mechanics/balance";
import { formatPrice, formatJobNumber, shortPersonName } from "@/lib/utils";
import { sendPushToCustomer } from "@/lib/push/send";
import { sendEmail } from "@/lib/email/send";
import { renderTemplateEmail } from "@/emails/resolve";
import { sendSms } from "@/lib/sms/send-sms";
import { renderSmsTemplate } from "@/lib/sms/render-template";
import { ALL_DAY_SLOT, formatBookingWhen, isFlexibleBooking } from "@/lib/slots";
import {
  CANCELLABLE,
  adminCancelBookingFor,
  adminCancellationQuoteFor,
  type CancellationQuote,
} from "@/lib/bookings/manage-booking";
import { dismissCancellationRequestFor } from "@/lib/bookings/cancellation-request";

export type BookingActionResult = { ok: true } | { ok: false; error: string };

// Shared admin guard. All booking mutations run under the admin's session so
// RLS ("Admins can update all bookings" / "Admins can insert booking events")
// applies; we also return the actor for the audit row.
type Supa = Awaited<ReturnType<typeof createClient>>;
type AdminGuard =
  | { ok: false; error: string }
  | { ok: true; supabase: Supa; actorId: string };

async function requireAdmin(): Promise<AdminGuard> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in." };
  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (profile?.role !== "admin") return { ok: false, error: "Admins only." };
  return { ok: true, supabase, actorId: user.id };
}

function revalidate(id: string) {
  revalidatePath(`/admin/jobs/${id}`);
  revalidatePath("/admin/jobs");
  revalidatePath("/admin");
}

export async function cancelBooking(
  id: string,
  reason: string,
  /**
   * Charge the cancellation fee the booking's time allows (the customer's own
   * tiers). Defaults to true; false waives it and releases the whole hold.
   * Only meaningful while the booking is still cancellable by the customer
   * rules (finding a mechanic, confirmed, on the way) — past that, this falls
   * back to closing the booking without touching the payment.
   */
  chargeFee = true,
): Promise<BookingActionResult> {
  const trimmed = reason.trim();
  if (!trimmed) return { ok: false, error: "A cancellation reason is required." };

  const guard = await requireAdmin();
  if (!guard.ok) return guard;
  const { supabase, actorId } = guard;

  const { data: booking } = await supabase
    .from("bookings")
    .select("status")
    .eq("id", id)
    .single();
  if (!booking) return { ok: false, error: "Booking not found." };
  if (booking.status === "cancelled")
    return { ok: false, error: "This booking is already cancelled." };

  // The customer-rules path: settles the card hold (fee or full release), pays
  // the mechanic their share of a fee, tells the customer and mechanic.
  if ((CANCELLABLE as readonly string[]).includes(booking.status)) {
    const res = await adminCancelBookingFor(id, actorId, trimmed, chargeFee);
    revalidate(id);
    return res.ok ? { ok: true } : res;
  }

  const { error } = await supabase
    .from("bookings")
    .update({ status: "cancelled" })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };

  // Append-only audit. A booking past the customer's cancel window (work
  // started, completed, disputed) has its money handled by refunds/disputes,
  // so this only closes it.
  await supabase.from("booking_events").insert({
    booking_id: id,
    event_type: "cancelled",
    actor_id: actorId,
    actor_role: "admin",
    reason: trimmed,
    payload: { status_from: booking.status, status_to: "cancelled" },
  });

  revalidate(id);
  return { ok: true };
}

/** The fee cancelling now would charge, for the admin's confirm. */
export async function adminCancellationQuote(id: string): Promise<CancellationQuote> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard;
  return adminCancellationQuoteFor(id);
}

/** Say no to a mechanic's request that we cancel (lib/bookings/cancellation-request.ts). */
export async function dismissCancellationRequest(
  id: string,
  note: string,
): Promise<BookingActionResult> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard;
  const res = await dismissCancellationRequestFor(id, guard.actorId, note);
  revalidate(id);
  return res;
}

export async function markDisputed(
  id: string,
  reason: string,
): Promise<BookingActionResult> {
  const trimmed = reason.trim();
  if (!trimmed) return { ok: false, error: "A reason is required to flag a dispute." };

  const guard = await requireAdmin();
  if (!guard.ok) return guard;
  const { supabase, actorId } = guard;

  const { data: booking } = await supabase
    .from("bookings")
    .select("status")
    .eq("id", id)
    .single();
  if (!booking) return { ok: false, error: "Booking not found." };

  const { error } = await supabase
    .from("bookings")
    .update({ status: "disputed" })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };

  await supabase.from("booking_events").insert({
    booking_id: id,
    event_type: "disputed",
    actor_id: actorId,
    actor_role: "admin",
    reason: trimmed,
    payload: { status_from: booking.status, status_to: "disputed" },
  });

  revalidate(id);
  return { ok: true };
}

/**
 * Refund a customer (in whole or part) on a captured booking, and recover the
 * value from the mechanic.
 *
 * Money model (owner decision 2026-07-01): BMT fronts the refund out of its own
 * Stripe balance (that's how a platform-charge refund works). The mechanic was
 * already paid instantly at completion, so we can't reverse that — instead the
 * full refunded amount is debited from their balance ledger, taking it NEGATIVE.
 * The debt is netted off their next job's payout (see completeAndCharge).
 *
 * Admin picks the amount; it's clamped to what's still refundable (charged minus
 * anything already refunded). Runs its money ops under the service-role client so
 * the ledger write (no browser INSERT policy) succeeds.
 */
export async function refundBooking(
  id: string,
  amountPence: number,
  reason: string,
): Promise<BookingActionResult> {
  const guard = await requireAdmin();
  if (!guard.ok) return guard;
  const { actorId } = guard;

  const trimmed = reason.trim();
  if (!trimmed) return { ok: false, error: "A refund reason is required." };
  const amount = Math.round(amountPence);
  if (!Number.isFinite(amount) || amount <= 0)
    return { ok: false, error: "Enter a refund amount greater than zero." };

  const admin = createAdminClient();
  const { data: booking } = await admin
    .from("bookings")
    .select(
      "id, job_number, status, mechanic_id, total_pence, credit_applied_pence, discount_pence, stripe_payment_intent_id, stripe_account_id",
    )
    .eq("id", id)
    .single();
  if (!booking) return { ok: false, error: "Booking not found." };
  if (!booking.stripe_payment_intent_id)
    return { ok: false, error: "This booking has no captured payment to refund." };

  // Refundable = what the customer actually paid, minus anything already refunded.
  const chargedPence = Math.max(
    0,
    (booking.total_pence ?? 0) - (booking.credit_applied_pence ?? 0) - (booking.discount_pence ?? 0),
  );
  const { data: priorRefunds } = await admin
    .from("booking_events")
    .select("payload")
    .eq("booking_id", id)
    .eq("event_type", "payment_refunded");
  const alreadyRefunded = (priorRefunds ?? []).reduce(
    (sum, e) => sum + ((e.payload as { amount_pence?: number } | null)?.amount_pence ?? 0),
    0,
  );
  const refundable = chargedPence - alreadyRefunded;
  if (refundable <= 0)
    return { ok: false, error: "This booking has already been fully refunded." };
  if (amount > refundable)
    return {
      ok: false,
      error: `Only ${formatPrice(refundable)} is left to refund on this booking.`,
    };

  // 1) Refund the customer's card from BMT's Stripe balance — base hold first,
  //    then any approved-quote holds (Task 33), each up to what it captured.
  const { data: quoteRows } = await admin
    .from("job_quotes")
    .select("stripe_payment_intent_id, stripe_account_id, total_pence")
    .eq("booking_id", id)
    .eq("kind", "now")
    .eq("status", "approved")
    .not("captured_at", "is", null);
  const quoteCaptured = (quoteRows ?? []).reduce((s, q) => s + (q.total_pence ?? 0), 0);
  const perIntentRefunded = new Map<string, number>();
  for (const e of priorRefunds ?? []) {
    const p = e.payload as { amount_pence?: number; payment_intent_id?: string } | null;
    const key = p?.payment_intent_id ?? booking.stripe_payment_intent_id;
    perIntentRefunded.set(key, (perIntentRefunded.get(key) ?? 0) + (p?.amount_pence ?? 0));
  }
  const intents = [
    {
      paymentIntentId: booking.stripe_payment_intent_id,
      capturedPence: Math.max(0, chargedPence - quoteCaptured),
      alreadyRefundedPence: perIntentRefunded.get(booking.stripe_payment_intent_id) ?? 0,
      account: booking.stripe_account_id,
    },
    ...(quoteRows ?? [])
      .filter((q) => q.stripe_payment_intent_id)
      .map((q) => ({
        paymentIntentId: q.stripe_payment_intent_id as string,
        capturedPence: q.total_pence ?? 0,
        alreadyRefundedPence: perIntentRefunded.get(q.stripe_payment_intent_id as string) ?? 0,
        account: (q.stripe_account_id as string | null) ?? null,
      })),
  ];
  const r = await refundAcrossIntents(intents, amount);
  // 2) Audit every refund that went through on the booking timeline (even on a
  //    partial failure — money that moved must be recorded).
  for (const done of r.refunds) {
    await admin.from("booking_events").insert({
      booking_id: id,
      event_type: "payment_refunded",
      actor_id: actorId,
      actor_role: "admin",
      reason: trimmed,
      payload: { amount_pence: done.amountPence, refund_id: done.refundId, payment_intent_id: done.paymentIntentId },
    });
  }
  if (!r.ok) {
    const moved = r.refunds.reduce((s, x) => s + x.amountPence, 0);
    return {
      ok: false,
      error: moved > 0
        ? `Refund failed part-way: ${formatPrice(moved)} was refunded before the error (${r.error}). Check the timeline before trying again.`
        : `Refund failed: ${r.error}. Nothing was changed. Try again.`,
    };
  }

  // 3) Recover it from the mechanic — their balance goes negative and is netted
  //    off their next payout. No mechanic (e.g. never assigned) → BMT absorbs it.
  if (booking.mechanic_id) {
    const bref = formatJobNumber(booking.job_number);
    // Task 88: a direct charge was refunded from the mechanic's own Stripe
    // balance already; otherwise BMT fronted it and recovers it from them.
    await (booking.stripe_account_id ? recordRefundFromMechanicStripe : recordRefundClawback)(
      admin,
      booking.mechanic_id,
      id,
      amount,
      r.refunds[0]?.refundId ?? null,
      actorId,
      `Refund on job ${bref}: ${trimmed}`,
    );
    revalidatePath(`/admin/mechanics/${booking.mechanic_id}`);
    revalidatePath("/mechanic/earnings");
  }

  revalidate(id);
  return { ok: true };
}

export async function reassignMechanic(
  id: string,
  mechanicId: string,
): Promise<BookingActionResult> {
  if (!mechanicId) return { ok: false, error: "Pick a mechanic to assign." };

  const guard = await requireAdmin();
  if (!guard.ok) return guard;
  const { supabase, actorId } = guard;

  const { data: booking } = await supabase
    .from("bookings")
    .select(
      "status, mechanic_id, customer_id, customer_email, customer_name, customer_phone, scheduled_at, slot_window, candidate_days, job_number, repair_description",
    )
    .eq("id", id)
    .single();
  if (!booking) return { ok: false, error: "Booking not found." };
  if (booking.mechanic_id === mechanicId)
    return { ok: false, error: "That mechanic is already assigned." };

  // Confirm assignment if it was still sourcing; otherwise leave the lifecycle
  // status untouched.
  const statusTo =
    booking.status === "sourcing_mechanic" ? "confirmed" : booking.status;

  // Task 88: the hold is in the mechanic's name, so a reassignment releases
  // the old one; the new mechanic's is placed below.
  const { data: ready } = await createAdminClient()
    .from("mechanics")
    .select("stripe_charges_enabled")
    .eq("id", mechanicId)
    .maybeSingle();
  if (!ready?.stripe_charges_enabled)
    return { ok: false, error: "That mechanic hasn't finished setting up card payments with Stripe yet." };
  if (booking.mechanic_id) await releaseBookingHoldForReassign(createAdminClient(), id);

  const { error } = await supabase
    .from("bookings")
    .update({ mechanic_id: mechanicId, status: statusTo })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  await placeBookingHoldOnAccept(id, mechanicId);

  await supabase.from("booking_events").insert({
    booking_id: id,
    event_type: booking.mechanic_id ? "mechanic_reassigned" : "mechanic_assigned",
    actor_id: actorId,
    actor_role: "admin",
    payload: {
      mechanic_id: mechanicId,
      previous_mechanic_id: booking.mechanic_id,
      status_from: booking.status,
      status_to: statusTo,
    },
  });

  // The same email, push and text the customer gets when a mechanic accepts an
  // offer (job-offers.ts) — an admin assignment is the same news to them. All
  // best-effort. A guest has no device, so without the email and text they
  // used to learn nothing here at all.
  const { data: profile } = await createAdminClient()
    .from("profiles")
    .select("full_name")
    .eq("id", mechanicId)
    .maybeSingle();
  const isReplacement = Boolean(booking.mechanic_id);
  const templateKey = isReplacement ? "replacement_confirmed" : "mechanic_confirmed";
  const mechanicName = profile?.full_name ?? "Your mechanic";
  const slotLabel = formatBookingWhen(booking);
  const isAllDay = booking.slot_window === ALL_DAY_SLOT.window;
  const isFlexible = isFlexibleBooking(booking);
  const ref = formatJobNumber(booking.job_number);

  if (booking.customer_email) {
    const to = booking.customer_email;
    renderTemplateEmail(templateKey, {
      name: booking.customer_name ?? "there",
      mechanic: mechanicName,
      service: booking.repair_description ?? "Vehicle repair",
      ref,
      when: slotLabel,
      optional_note: isFlexible
        ? "You offered a choice of days. Your mechanic will confirm which day and a 2-hour arrival window."
        : isAllDay
          ? "You booked an all-day slot. Your mechanic will confirm a 2-hour arrival window for the day."
          : "",
    })
      .then(({ subject, html }) => sendEmail({ to, subject, html }))
      .catch(console.error);
  }
  sendPushToCustomer(booking.customer_id, {
    title: isReplacement ? "Your replacement mechanic is confirmed" : "Your mechanic is confirmed",
    body: `${shortPersonName(profile?.full_name)} has taken your job.`,
    bookingId: id,
  }).catch(() => {});
  if (booking.customer_phone) {
    const phone = booking.customer_phone;
    renderSmsTemplate(templateKey, { mechanic: mechanicName, when: slotLabel, ref })
      .then((body) => sendSms({ to: phone, body }))
      .catch(() => {});
  }

  revalidate(id);
  return { ok: true };
}
