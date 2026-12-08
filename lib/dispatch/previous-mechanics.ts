import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { shortPersonName } from "@/lib/utils";
import { reservationActive } from "@/lib/dispatch/preferred-window";

// The mechanics a customer can offer a new booking to first (Task 90): the
// ones who have FINISHED a job for them. Brad, 2026-12-08: "one of their
// previous mechanics".
//
// This is also the check on what the server accepts: create-booking drops a
// `preferredMechanicId` that isn't on this list, so a customer can't reserve a
// job for a mechanic they've never used by sending someone else's id.
//
// A mechanic who has deleted their account, or is no longer approved, is left
// out. Being offline or suspended is NOT a reason to leave them out here: the
// customer still sees them, and dispatch decides at booking time (an offline
// mechanic is still reserved for; a suspended one is skipped).

type Admin = ReturnType<typeof createAdminClient>;

export interface PreviousMechanic {
  id: string;
  /** "Alex T". */
  name: string;
  rating: number | null;
  /** The most recent job they finished for this customer. */
  lastJob: string;
  lastJobAt: string | null;
}

/** Most recent first; at most `limit`. */
export async function previousMechanicsFor(admin: Admin, customerId: string, limit = 5): Promise<PreviousMechanic[]> {
  const { data: jobs } = await admin
    .from("bookings")
    .select("mechanic_id, repair_description, completed_at")
    .eq("customer_id", customerId)
    // `disputed` only ever follows `completed`: the work was done.
    .in("status", ["completed", "disputed"])
    .not("mechanic_id", "is", null)
    .order("completed_at", { ascending: false, nullsFirst: false })
    .limit(100);

  const latest = new Map<string, { lastJob: string; lastJobAt: string | null }>();
  for (const job of jobs ?? []) {
    const id = job.mechanic_id as string;
    if (!latest.has(id))
      latest.set(id, { lastJob: (job.repair_description as string | null) ?? "Vehicle repair", lastJobAt: job.completed_at as string | null });
  }
  const ids = [...latest.keys()];
  if (!ids.length) return [];

  const [{ data: profiles }, { data: mechanics }] = await Promise.all([
    admin.from("profiles").select("id, full_name, deleted_at").in("id", ids),
    admin.from("mechanics").select("id, rating, approved_at").in("id", ids),
  ]);
  const profileById = new Map((profiles ?? []).map((p) => [p.id as string, p]));
  const mechanicById = new Map((mechanics ?? []).map((m) => [m.id as string, m]));

  const out: PreviousMechanic[] = [];
  for (const id of ids) {
    const profile = profileById.get(id);
    const mechanic = mechanicById.get(id);
    if (!profile || profile.deleted_at || !mechanic?.approved_at) continue;
    out.push({
      id,
      name: shortPersonName(profile.full_name as string | null),
      rating: mechanic.rating != null ? Number(mechanic.rating) : null,
      ...latest.get(id)!,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The running reservation on a booking, as the customer sees it: who has it
 * and until when. Null when there isn't one (never made, released, or over).
 */
export async function customerReservation(
  admin: Admin,
  booking: {
    status: string;
    preferred_mechanic_id: string | null;
    preferred_offer_until: string | null;
    preferred_released_at: string | null;
  },
): Promise<{ name: string; until: string } | null> {
  if (booking.status !== "sourcing_mechanic" || !booking.preferred_mechanic_id) return null;
  if (!reservationActive(booking, new Date()) || !booking.preferred_offer_until) return null;
  const { data: profile } = await admin
    .from("profiles")
    .select("full_name")
    .eq("id", booking.preferred_mechanic_id)
    .maybeSingle();
  return { name: shortPersonName(profile?.full_name as string | null), until: booking.preferred_offer_until };
}

/** Whether `mechanicId` may be chosen by this customer. */
export async function isPreviousMechanic(admin: Admin, customerId: string, mechanicId: string): Promise<boolean> {
  return (await previousMechanicsFor(admin, customerId, 100)).some((m) => m.id === mechanicId);
}
