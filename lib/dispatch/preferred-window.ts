// How long a repeat customer's chosen mechanic has the job to themselves
// (Task 90). Pure: no I/O, unit-tested, and importable by client screens.
//
// Brad, 2026-12-08: 2 hours, but never past 2 hours before the slot starts, so
// the rest of the network still has time to pick it up. A slot so close that
// fewer than 30 minutes would be left goes straight to everyone.

/** The most a reservation lasts. */
export const PREFERRED_HOLD_MINUTES = 120;
/** A reservation ends at least this long before the slot starts. */
export const PREFERRED_SLOT_BUFFER_MINUTES = 120;
/** Shorter than this and it isn't worth reserving: go to everyone now. */
export const PREFERRED_MIN_MINUTES = 30;

const MINUTE = 60_000;

/**
 * When a reservation starting at `now` would end, or null when the slot is too
 * close for one. `slotStart` is `bookings.scheduled_at` (the earliest day of a
 * flexible booking); null means no time to respect, so the full 2 hours.
 */
export function preferredOfferUntil(now: Date, slotStart: string | Date | null | undefined): Date | null {
  let end = now.getTime() + PREFERRED_HOLD_MINUTES * MINUTE;
  const start = slotStart ? new Date(slotStart).getTime() : NaN;
  if (Number.isFinite(start)) end = Math.min(end, start - PREFERRED_SLOT_BUFFER_MINUTES * MINUTE);
  return end - now.getTime() >= PREFERRED_MIN_MINUTES * MINUTE ? new Date(end) : null;
}

/** A reservation still running: set, not released, and not yet over. */
export function reservationActive(
  booking: { preferred_offer_until: string | null; preferred_released_at: string | null },
  now: Date,
): boolean {
  if (!booking.preferred_offer_until || booking.preferred_released_at) return false;
  return new Date(booking.preferred_offer_until).getTime() > now.getTime();
}

/**
 * A running reservation the sweep should end: its time is up, or the slot has
 * moved (a reschedule) so it now runs past 2 hours before the start.
 */
export function reservationDue(
  booking: { preferred_offer_until: string | null; preferred_released_at: string | null; scheduled_at: string | null },
  now: Date,
): boolean {
  if (!booking.preferred_offer_until || booking.preferred_released_at) return false;
  if (new Date(booking.preferred_offer_until).getTime() <= now.getTime()) return true;
  const start = booking.scheduled_at ? new Date(booking.scheduled_at).getTime() : NaN;
  return Number.isFinite(start) && now.getTime() >= start - PREFERRED_SLOT_BUFFER_MINUTES * MINUTE;
}

/** "4:40pm", UK time. */
export function reservationClock(untilIso: string): string {
  return new Date(untilIso)
    .toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Europe/London" })
    .replace(" ", "");
}

/** What the customer is told while their chosen mechanic has the job to themselves. */
export function reservationCopy(name: string, untilIso: string): { title: string; body: string } {
  return {
    title: `Offered to ${name} first`,
    body: `${name} has until ${reservationClock(untilIso)} to accept. If they can't take it, we'll offer it to other vetted mechanics near you. You'll get an email as soon as someone accepts.`,
  };
}
