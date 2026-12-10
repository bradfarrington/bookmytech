import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { geocodePostcode, outwardCode } from "@/lib/geo/postcodes";
import { coversJob, isSuspendedNow, type JobLocation } from "@/lib/dispatch/eligibility";
import { ANDROID_OFFERS_CHANNEL } from "@/lib/push/format";
import { sendPushToMechanic } from "@/lib/push/send";
import { formatBookingWhen } from "@/lib/slots";
import { preferredOfferUntil, reservationActive, reservationDue } from "@/lib/dispatch/preferred-window";

// Broadcast dispatch (Task 05 Stage 2). Offers a booking to EVERY eligible
// online mechanic at once — first to accept wins (see app/actions/job-offers.ts).
//
// Eligibility for a mechanic:
//   1. status = 'online' and approved (approved_at is set)
//   2. the job address falls inside their service radius. We geocode both
//      postcodes via postcodes.io and compare straight-line distance against
//      service_radius_miles. A bare district ("NG12") geocodes to its centroid
//      (lib/geo/postcodes.ts), so admin-set outward-only bases work too. Only
//      if a postcode can't be geocoded at all (API down, nonsense input) do we
//      fall back to a coarse same-outward-code (district) match — which is
//      strict by nature: NG10 ≠ NG12 even though they're 9 miles apart.
//
// There is no specialism filter: every booking is a granular HaynesPro repair
// (Task 17), which maps to no catalogue specialism — jobs broadcast to every
// mechanic in range. mechanics.specialisms remains as vetting/profile info.
//
// Writes use the service-role client: the caller is usually a guest customer
// with no session, and we're inserting offer rows for many other users.

interface MechanicRow {
  id: string;
  base_postcode: string | null;
  service_radius_miles: number | null;
  is_suspended: boolean | null;
  suspended_until: string | null;
}

export interface DispatchResult {
  offered: number;
  /** True when we couldn't geocode the job and fell back to district matching. */
  usedFallback: boolean;
}

// One "nobody matched" note per booking. dispatchBooking re-runs every time a
// mechanic comes online (redispatchPending), so without the check a stranded
// booking would collect a duplicate note per toggle.
async function noteNoMatch(
  admin: ReturnType<typeof createAdminClient>,
  bookingId: string,
  reason: string,
): Promise<void> {
  const { data: existing } = await admin
    .from("booking_events")
    .select("id, payload")
    .eq("booking_id", bookingId)
    .eq("event_type", "note")
    .limit(50);
  const already = (existing ?? []).some(
    (e) => (e.payload as { kind?: string } | null)?.kind === "dispatch_no_match",
  );
  if (already) return;
  await admin.from("booking_events").insert({
    booking_id: bookingId,
    event_type: "note",
    actor_role: "system",
    reason,
    payload: { kind: "dispatch_no_match" },
  });
}

interface NewOffer {
  id: string;
  mechanic_id: string;
}

// Push each newly offered mechanic (the mechanic app; the website's feed polls).
// First-to-accept makes this time-critical, and it is the only way a mechanic
// hears about a job with the app closed. Awaited, so a serverless function
// can't be frozen mid-send, but best-effort: sendPushToMechanic never throws and
// a mechanic with no registered device is a no-op.
//
// The lock screen gets the repair, the district and the day — never the
// customer's name, street or phone.
async function notifyNewOffers(
  admin: ReturnType<typeof createAdminClient>,
  bookingId: string,
  offers: NewOffer[],
  title = "New job offer",
): Promise<void> {
  if (offers.length === 0) return;
  try {
    const { data: job } = await admin
      .from("bookings")
      .select("repair_description, postcode, area, scheduled_at, slot_window, candidate_days")
      .eq("id", bookingId)
      .maybeSingle();
    const where = outwardCode(job?.postcode ?? "") || job?.area || "";
    const body = [
      job?.repair_description ?? "Vehicle repair",
      where,
      job ? formatBookingWhen(job) : "",
    ]
      .filter(Boolean)
      .join(" · ");

    await Promise.all(
      offers.map((offer) =>
        sendPushToMechanic(offer.mechanic_id, {
          title,
          body,
          channelId: ANDROID_OFFERS_CHANNEL,
          // `offerId` is what the app deep-links on: bmtmechanic://offer/<offerId>.
          data: { type: "offer", offerId: offer.id },
        }),
      ),
    );
  } catch (err) {
    console.error("[dispatch] offer push failed", err);
  }
}

export async function dispatchBooking(bookingId: string): Promise<DispatchResult> {
  const admin = createAdminClient();

  const { data: booking } = await admin
    .from("bookings")
    .select("id, postcode, area, status, mechanic_id, preferred_mechanic_id, preferred_offer_until, preferred_released_at, scheduled_at")
    .eq("id", bookingId)
    .single<DispatchBooking>();

  // Only dispatch a fresh, unassigned booking.
  if (!booking || booking.mechanic_id || booking.status !== "sourcing_mechanic") {
    return { offered: 0, usedFallback: false };
  }

  const jobCoords = await geocodePostcode(booking.postcode);
  // Derive the district ourselves rather than trusting bookings.area: the SQL
  // trigger splits on a space, so a postcode typed without one ("NG127GG")
  // lands in `area` whole and could never equal a mechanic's district.
  const jobArea = outwardCode(booking.postcode ?? "") || booking.area || "";

  // A repeat customer's chosen mechanic has it to themselves first (Task 90).
  const reserved = await reserveForPreferred(admin, booking, { coords: jobCoords, area: jobArea });
  if (reserved) return reserved;

  const { data: mechanics } = await admin
    .from("mechanics")
    .select("id, base_postcode, service_radius_miles, is_suspended, suspended_until")
    .eq("status", "online")
    // Task 88: the job is paid on the mechanic's own Stripe account, so only a
    // mechanic whose account can take card payments is offered it.
    .eq("stripe_charges_enabled", true)
    .not("approved_at", "is", null);

  if (!mechanics?.length) return { offered: 0, usedFallback: false };

  const now = Date.now();
  let usedFallback = !jobCoords;

  const eligible: string[] = [];
  for (const m of mechanics as MechanicRow[]) {
    // Suspended mechanics never get offers. An expired time-boxed suspension
    // auto-lifts (the daily cron clears the flag; here we just stop excluding).
    if (isSuspendedNow(m, now)) continue;

    // The radius check lives in lib/dispatch/eligibility.ts, shared with the
    // per-window availability count (Task 54).
    const coverage = await coversJob(m, { coords: jobCoords, area: jobArea });
    if (coverage.usedFallback) usedFallback = true;
    if (coverage.inRange) eligible.push(m.id);
  }

  if (!eligible.length) {
    // Leave the admin a reason on the timeline. Before this, a booking that
    // matched nobody sat silent until the 5-minute stall sweep, with no clue
    // whether the postcode was bad or nobody was in range (Gareth's NG12 test).
    await noteNoMatch(
      admin,
      bookingId,
      jobCoords
        ? `No online mechanic has ${booking.postcode} inside their service radius (${mechanics.length} online checked).`
        : `Couldn't place postcode "${booking.postcode}" on the map; it may be mistyped. Only mechanics based in district ${jobArea || "?"} could be matched, and none were online.`,
    );
    return { offered: 0, usedFallback };
  }

  // Upsert so a re-dispatch (or a race) can't create duplicate offers — the
  // unique (booking_id, mechanic_id) constraint backs this.
  const rows = eligible.map((mechanic_id) => ({
    booking_id: bookingId,
    mechanic_id,
  }));
  //
  // `ignoreDuplicates` + `select` hands back ONLY the rows this call created.
  // That is who gets a push: redispatchPending re-runs this for every waiting
  // booking each time any mechanic comes online, and a mechanic who already
  // holds the offer must not be buzzed again for it. It is also why the
  // preferred mechanic, whose offer was made during the reservation, isn't
  // pushed twice, and why one who DECLINED is never offered it again.
  const { data: created } = await admin
    .from("job_offers")
    .upsert(rows, { onConflict: "booking_id,mechanic_id", ignoreDuplicates: true })
    .select("id, mechanic_id");

  await notifyNewOffers(admin, booking.id, (created ?? []) as NewOffer[]);

  return { offered: eligible.length, usedFallback };
}

// ---------------------------------------------------------------------------
// The chosen mechanic's reservation (Task 90)
// ---------------------------------------------------------------------------
//
// Brad, 2026-12-08: a repeat customer can offer the job to one of their
// previous mechanics. It goes to that mechanic ONLY. If they decline, or don't
// answer within 2 hours (less when the slot is soon: preferred-window.ts), it
// is offered to every eligible mechanic as usual, and the chosen mechanic's
// own offer stays live alongside the rest.
//
// The chosen mechanic is reserved for even when OFFLINE: the offer and its
// push reach them, and they can accept from the app. They are skipped (straight
// to everyone) when they couldn't accept anyway: not approved, suspended, no
// card payments on their Stripe account, or the address is outside their area.
//
// Replaces Task 11's rule (offered alone only while online, no time limit,
// and a decline left the job stuck until the admin's stall alert).

interface DispatchBooking {
  id: string;
  postcode: string | null;
  area: string | null;
  status: string;
  mechanic_id: string | null;
  preferred_mechanic_id: string | null;
  preferred_offer_until: string | null;
  preferred_released_at: string | null;
  scheduled_at: string | null;
}

/**
 * Start or keep the reservation, returning the dispatch result while it holds;
 * null means "go on and offer it to everyone" (no reservation, or it has just
 * been released).
 */
async function reserveForPreferred(
  admin: ReturnType<typeof createAdminClient>,
  booking: DispatchBooking,
  job: JobLocation,
): Promise<DispatchResult | null> {
  const preferredId = booking.preferred_mechanic_id;
  if (!preferredId || booking.preferred_released_at) return null;

  const now = new Date();

  // Already running: nothing to do (the offer and its push went out when it
  // started) — unless the chosen mechanic has already answered their offer.
  // That happens when they accepted and then dropped the job, or the customer
  // asked for someone else: the booking is back here, and holding it for them
  // again would leave it with nobody.
  if (booking.preferred_offer_until) {
    if (reservationDue(booking, now)) {
      await releaseReservation(admin, booking.id, "no_answer");
      return null;
    }
    const { data: theirs } = await admin
      .from("job_offers")
      .select("response")
      .eq("booking_id", booking.id)
      .eq("mechanic_id", preferredId)
      .maybeSingle();
    if (theirs?.response) {
      await releaseReservation(admin, booking.id, theirs.response === "declined" ? "declined" : "ended");
      return null;
    }
    return { offered: 1, usedFallback: false };
  }

  // Starting one. Can the chosen mechanic take it at all?
  const { data: m } = await admin
    .from("mechanics")
    .select("id, base_postcode, service_radius_miles, is_suspended, suspended_until, approved_at, stripe_charges_enabled")
    .eq("id", preferredId)
    .maybeSingle();
  const coverage = m ? await coversJob(m as MechanicRow, job) : { inRange: false, usedFallback: false };
  const able = !!m?.approved_at && !!m.stripe_charges_enabled && !isSuspendedNow(m as MechanicRow, now.getTime()) && coverage.inRange;
  const until = preferredOfferUntil(now, booking.scheduled_at);

  if (!able || !until) {
    await releaseReservation(admin, booking.id, !until ? "slot_too_soon" : "unavailable");
    return null;
  }

  // Claim it atomically: only the first dispatch of this booking starts it, so
  // a race with redispatchPending can't push the mechanic twice.
  const { data: started } = await admin
    .from("bookings")
    .update({ preferred_offer_until: until.toISOString() })
    .eq("id", booking.id)
    .is("preferred_offer_until", null)
    .is("preferred_released_at", null)
    .select("id")
    .maybeSingle();
  if (!started) return { offered: 1, usedFallback: false };

  const { data: created } = await admin
    .from("job_offers")
    .upsert([{ booking_id: booking.id, mechanic_id: preferredId }], {
      onConflict: "booking_id,mechanic_id",
      ignoreDuplicates: true,
    })
    .select("id, mechanic_id");

  await admin.from("booking_events").insert({
    booking_id: booking.id,
    event_type: "note",
    actor_role: "system",
    reason: `Offered only to the customer's chosen mechanic until ${formatClock(until)}. Then it goes to every eligible mechanic.`,
    payload: { kind: "preferred_exclusive_offer", mechanic_id: preferredId, until: until.toISOString() },
  });

  await notifyNewOffers(admin, booking.id, (created ?? []) as NewOffer[], "A previous customer asked for you");
  return { offered: 1, usedFallback: coverage.usedFallback };
}

export type ReleaseReason = "declined" | "no_answer" | "unavailable" | "slot_too_soon" | "ended";

const RELEASE_WORDING: Record<ReleaseReason, string> = {
  declined: "The customer's chosen mechanic declined.",
  no_answer: "The customer's chosen mechanic didn't answer in time.",
  unavailable: "The customer's chosen mechanic can't take jobs right now (suspended, no card payments, or out of area).",
  slot_too_soon: "The slot is too soon to hold it for the customer's chosen mechanic.",
  ended: "The customer's chosen mechanic is no longer on this job.",
};

/**
 * End the reservation without an acceptance. Returns false when there was none
 * to end (already released, or never made), so callers re-dispatch only once.
 */
export async function releaseReservation(
  admin: ReturnType<typeof createAdminClient>,
  bookingId: string,
  reason: ReleaseReason,
): Promise<boolean> {
  const { data: released } = await admin
    .from("bookings")
    .update({ preferred_released_at: new Date().toISOString() })
    .eq("id", bookingId)
    .is("preferred_released_at", null)
    .select("id")
    .maybeSingle();
  if (!released) return false;
  await admin.from("booking_events").insert({
    booking_id: bookingId,
    event_type: "note",
    actor_role: "system",
    reason: `${RELEASE_WORDING[reason]} Offered to every eligible mechanic.`,
    payload: { kind: "preferred_released", reason },
  });
  return true;
}

/** "4:40pm", UK time. */
function formatClock(at: Date): string {
  return at
    .toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Europe/London" })
    .replace(" ", "");
}

/**
 * Re-broadcast every still-unassigned booking. Called when a mechanic comes
 * online (manual toggle or auto-online after connecting their bank) so a job
 * booked while nobody was available isn't stranded — dispatchBooking is
 * idempotent (offer rows upsert on the unique booking/mechanic pair), so
 * re-offering to mechanics who already have the offer is a no-op. Returns the
 * number of bookings that reached at least one mechanic.
 */
export async function redispatchPending(): Promise<number> {
  const admin = createAdminClient();
  const { data: pending } = await admin
    .from("bookings")
    .select("id")
    .eq("status", "sourcing_mechanic")
    .is("mechanic_id", null);

  if (!pending?.length) return 0;

  let reached = 0;
  for (const b of pending) {
    const { offered } = await dispatchBooking(b.id);
    if (offered > 0) reached += 1;
  }
  return reached;
}

/**
 * The customer changed the time of a booking nobody has accepted yet. Offers
 * read the booking's time live, so every open offer card and the CRM's jobs
 * list already show the new one; this tells the mechanics HOLDING an offer, so
 * nobody accepts on the strength of the old time. Deliberately nothing more:
 * no re-offer to mechanics who declined and no new dispatch (owner's call,
 * 2026-11-25). Never fails the reschedule.
 */
export async function notifyOfferHoldersOfNewTime(bookingId: string): Promise<void> {
  const admin = createAdminClient();
  try {
    const { data: live } = await admin
      .from("job_offers")
      .select("id, mechanic_id")
      .eq("booking_id", bookingId)
      .is("response", null);
    await notifyNewOffers(admin, bookingId, (live ?? []) as NewOffer[], "Job offer: new time");
  } catch (err) {
    console.error("[dispatch] new-time notice failed", err);
  }
}

// ---------------------------------------------------------------------------
// Admin "re-send open jobs" (admin overview button)
// ---------------------------------------------------------------------------
//
// Brad, 2026-12-10: a button on the admin overview to push every job nobody
// has taken back out to the network. Two things per waiting booking:
//
//   1. dispatchBooking — offers it to any eligible mechanic who doesn't hold it
//      yet (came online, widened their radius, connected Stripe since), and
//      pushes them. It also ends a chosen-mechanic reservation that is due.
//   2. A reminder push to every mechanic ALREADY holding a live offer for it,
//      since a push they missed or swiped away is the usual reason a job sits.
//      Only to mechanics who are online, except the customer's chosen mechanic
//      during their reservation, who is reserved for even when offline.
//
// A mechanic who declined is never offered it again (unchanged rule), and the
// reminder is the only push a holder gets: step 1 skips them.

export interface RepushResult {
  /** Bookings still waiting for a mechanic. */
  jobs: number;
  /** Bookings that reached at least one mechanic. */
  reached: number;
  /** Mechanics reminded about an offer they already held. */
  reminded: number;
}

export async function repushOpenJobs(actorId: string): Promise<RepushResult> {
  const admin = createAdminClient();
  const { data: pending } = await admin
    .from("bookings")
    .select("id")
    .eq("status", "sourcing_mechanic")
    .is("mechanic_id", null);

  const result: RepushResult = { jobs: pending?.length ?? 0, reached: 0, reminded: 0 };
  if (!pending?.length) return result;

  for (const b of pending) {
    // Snapshot who already holds a live offer BEFORE dispatching, so the
    // mechanics dispatchBooking is about to offer it to aren't pushed twice.
    const { data: held } = await admin
      .from("job_offers")
      .select("id, mechanic_id")
      .eq("booking_id", b.id)
      .is("response", null);

    const { offered } = await dispatchBooking(b.id);

    // Re-read the booking: dispatch may have released a reservation.
    const { data: now } = await admin
      .from("bookings")
      .select("status, mechanic_id, preferred_mechanic_id, preferred_offer_until, preferred_released_at")
      .eq("id", b.id)
      .maybeSingle();
    if (!now || now.mechanic_id || now.status !== "sourcing_mechanic") continue;

    let toRemind = (held ?? []) as NewOffer[];
    if (toRemind.length) {
      const reservedFor =
        now.preferred_mechanic_id && reservationActive(now, new Date()) ? now.preferred_mechanic_id : null;
      const { data: online } = await admin
        .from("mechanics")
        .select("id")
        .in("id", toRemind.map((o) => o.mechanic_id))
        .eq("status", "online");
      const onlineIds = new Set((online ?? []).map((m) => m.id));
      toRemind = toRemind.filter((o) => onlineIds.has(o.mechanic_id) || o.mechanic_id === reservedFor);
    }

    await notifyNewOffers(admin, b.id, toRemind, "Job still available");
    result.reminded += toRemind.length;
    if (offered > 0 || toRemind.length > 0) result.reached += 1;

    await admin.from("booking_events").insert({
      booking_id: b.id,
      event_type: "note",
      actor_role: "admin",
      actor_id: actorId,
      reason: `Admin re-sent the job to the network (${toRemind.length} mechanic${toRemind.length === 1 ? "" : "s"} reminded).`,
      payload: { kind: "admin_repush", reminded: toRemind.length },
    });
  }

  return result;
}
