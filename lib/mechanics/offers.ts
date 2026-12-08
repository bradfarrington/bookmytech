import "server-only";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/send";
import { renderTemplateEmail } from "@/emails/resolve";
import { sendPushToCustomer } from "@/lib/push/send";
import { sendSms } from "@/lib/sms/send-sms";
import { renderSmsTemplate } from "@/lib/sms/render-template";
import { ALL_DAY_SLOT, formatBookingSlot, formatBookingWhen, isFlexibleBooking } from "@/lib/slots";
import { formatJobNumber, shortPersonName } from "@/lib/utils";
import { placeBookingHoldOnAccept } from "@/lib/payments/booking-hold";
import { dispatchBooking, releaseReservation } from "@/lib/dispatch/dispatch";

// Accepting and declining a job offer, shared by the website's server actions
// (app/actions/job-offers.ts) and the mechanic app's route handlers
// (app/api/mobile/v1/mechanic/offers/[id]/*).
//
// Neither function resolves WHO the mechanic is — the caller does that, from a
// cookie session or a bearer token, and passes the id in.

/**
 * Why a refusal was refused. The website shows `error` and ignores this; the
 * mobile routes turn it into a status code, because the app tells "someone else
 * got it" (409) apart from every other failure.
 */
export type OfferRefusalCode = "not_found" | "forbidden" | "conflict" | "failed";

export type OfferResult =
  | {
      ok: true;
      bookingId?: string;
      /**
       * The accepted booking is an ALL-DAY one (which includes every flexible
       * booking), so the mechanic should be taken straight to picking a 2-hour
       * arrival window (Task 21).
       */
      needsArrivalWindow?: boolean;
    }
  | { ok: false; code: OfferRefusalCode; error: string };

// Both mutations check the offer belongs to `mechanicId`, then perform
// privileged writes via the service-role client:
//   - accept assigns the booking + supersedes every sibling offer, and must be
//     atomic across rows — not expressible as a row policy.
//   - decline / supersede touch the offer row only.
export async function acceptOfferFor(mechanicId: string, offerId: string): Promise<OfferResult> {
  const admin = createAdminClient();

  const { data: offer } = await admin
    .from("job_offers")
    .select("id, booking_id, mechanic_id, response")
    .eq("id", offerId)
    .maybeSingle();

  if (!offer) return { ok: false, code: "not_found", error: "That offer no longer exists." };
  if (offer.mechanic_id !== mechanicId)
    return { ok: false, code: "forbidden", error: "This isn't your offer." };
  if (offer.response)
    return { ok: false, code: "conflict", error: "You've already responded to this offer." };

  const now = new Date().toISOString();

  // Atomic first-to-accept: only succeeds if the booking is still unassigned
  // and sourcing. If another mechanic won the race, 0 rows update.
  const { data: claimed, error: claimErr } = await admin
    .from("bookings")
    .update({ mechanic_id: mechanicId, status: "confirmed" })
    .eq("id", offer.booking_id)
    .eq("status", "sourcing_mechanic")
    .is("mechanic_id", null)
    .select("id")
    .maybeSingle();

  if (claimErr) return { ok: false, code: "failed", error: claimErr.message };

  if (!claimed) {
    // Lost the race — mark our offer superseded so it drops off our feed.
    await admin
      .from("job_offers")
      .update({ response: "superseded", responded_at: now })
      .eq("id", offerId)
      .is("response", null);
    revalidatePath("/mechanic/jobs");
    return { ok: false, code: "conflict", error: "Another mechanic just accepted this job." };
  }

  // Mark our offer accepted.
  await admin
    .from("job_offers")
    .update({ response: "accepted", responded_at: now })
    .eq("id", offerId);

  // Supersede every other still-live offer for this booking.
  await admin
    .from("job_offers")
    .update({ response: "superseded", responded_at: now })
    .eq("booking_id", offer.booking_id)
    .neq("id", offerId)
    .is("response", null);

  // Task 88: the hold goes on now, in this mechanic's name, with the card the
  // customer saved at checkout. The job is theirs whatever the outcome (Brad,
  // 2026-11-30); a card that needs approval or was declined shows them a
  // warning and asks the customer to approve it. Never refuses the accept.
  try {
    await placeBookingHoldOnAccept(offer.booking_id, mechanicId);
  } catch (err) {
    console.error("[offers] placing the hold threw", offer.booking_id, err);
  }

  // Was this booking previously assigned-then-cancelled? A prior 'cancelled'
  // event means a mechanic dropped it and it was re-dispatched — so this accept
  // is a *replacement*, and the customer gets the "we found you a replacement"
  // email (the second half of the pair started in mechanic-jobs.ts → cancelOwnJob).
  const { count: priorCancellations } = await admin
    .from("booking_events")
    .select("id", { count: "exact", head: true })
    .eq("booking_id", offer.booking_id)
    .eq("event_type", "cancelled");
  const isReplacement = (priorCancellations ?? 0) > 0;

  // Append-only audit.
  await admin.from("booking_events").insert({
    booking_id: offer.booking_id,
    event_type: isReplacement ? "mechanic_reassigned" : "mechanic_assigned",
    actor_id: mechanicId,
    actor_role: "mechanic",
    payload: {
      mechanic_id: mechanicId,
      via: "offer_accept",
      status_from: "sourcing_mechanic",
      status_to: "confirmed",
      replacement: isReplacement,
    },
  });

  // Confirmation email to the customer. On a first assignment this is the
  // "your mechanic is confirmed" note; on a replacement it reassures them their
  // replacement has accepted and nothing else changes.
  const { data: booking } = await admin
    .from("bookings")
    .select(
      "customer_id, customer_email, customer_name, customer_phone, scheduled_at, slot_window, candidate_days, job_number, repair_description",
    )
    .eq("id", offer.booking_id)
    .single();
  const { data: profile } = await admin
    .from("profiles")
    .select("full_name")
    .eq("id", mechanicId)
    .single();
  const mechanicName = profile?.full_name ?? "Your mechanic";
  // "Wed 3 Sep · 8am–10am" in UK time — the window the customer picked, not a
  // bare 08:00 (which is what an all-day booking used to be emailed as). A
  // flexible booking (Task 28) reads "Any of … · All day".
  const slotLabel = booking
    ? formatBookingWhen(booking)
    : formatBookingSlot(null);
  const isAllDay = booking?.slot_window === ALL_DAY_SLOT.window;
  const isFlexible = booking ? isFlexibleBooking(booking) : false;
  const ref = formatJobNumber(booking?.job_number);
  const templateKey = isReplacement ? "replacement_confirmed" : "mechanic_confirmed";
  if (booking?.customer_email) {
    const serviceName = booking.repair_description ?? "Vehicle repair";
    const to = booking.customer_email;
    renderTemplateEmail(templateKey, {
      name: booking.customer_name ?? "there",
      mechanic: mechanicName,
      service: serviceName,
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

  // Push to the customer's phone alongside the email (push runs alongside
  // SMS/email, never instead). Best-effort; `bookingId` is what the app opens.
  sendPushToCustomer(booking?.customer_id, {
    title: isReplacement ? "Your replacement mechanic is confirmed" : "Your mechanic is confirmed",
    body: `${shortPersonName(profile?.full_name)} has taken your job.`,
    bookingId: offer.booking_id,
  }).catch(() => {});

  // And a text (Task 22) — the same news on the same channels as en-route.
  if (booking?.customer_phone) {
    const phone = booking.customer_phone;
    renderSmsTemplate(templateKey, { mechanic: mechanicName, when: slotLabel, ref })
      .then((body) => sendSms({ to: phone, body }))
      .catch(() => {});
  }

  revalidatePath("/mechanic/jobs");
  // The customer's tracker + dashboard reflect the new assignment.
  revalidatePath(`/book/confirmed/${offer.booking_id}`);
  revalidatePath("/dashboard");
  return { ok: true, bookingId: offer.booking_id, needsArrivalWindow: isAllDay };
}

export async function declineOfferFor(mechanicId: string, offerId: string): Promise<OfferResult> {
  const admin = createAdminClient();

  const { data: offer } = await admin
    .from("job_offers")
    .select("id, booking_id, mechanic_id, response")
    .eq("id", offerId)
    .maybeSingle();

  if (!offer) return { ok: false, code: "not_found", error: "That offer no longer exists." };
  if (offer.mechanic_id !== mechanicId)
    return { ok: false, code: "forbidden", error: "This isn't your offer." };
  if (offer.response)
    return { ok: false, code: "conflict", error: "You've already responded to this offer." };

  // Decline only removes it from THIS mechanic's feed — every other eligible
  // mechanic still holds their live offer (broadcast model).
  await admin
    .from("job_offers")
    .update({ response: "declined", responded_at: new Date().toISOString() })
    .eq("id", offerId)
    .is("response", null);

  // Task 90: the customer's chosen mechanic saying no ends their reservation
  // there and then — the job goes to everyone now, not when the 2 hours are up.
  const { data: booking } = await admin
    .from("bookings")
    .select("id, status, mechanic_id, preferred_mechanic_id, preferred_offer_until, preferred_released_at")
    .eq("id", offer.booking_id)
    .maybeSingle();
  if (
    booking &&
    booking.status === "sourcing_mechanic" &&
    !booking.mechanic_id &&
    booking.preferred_mechanic_id === mechanicId &&
    booking.preferred_offer_until &&
    !booking.preferred_released_at &&
    (await releaseReservation(admin, booking.id, "declined"))
  ) {
    await dispatchBooking(booking.id);
  }

  revalidatePath("/mechanic/jobs");
  return { ok: true };
}
