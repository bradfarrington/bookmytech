import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { ownsBooking, type BookingCaller } from "@/lib/bookings/ownership";
import type { DisputeDetailData } from "@/components/disputes/dispute-detail";
import { disputeKindOf, type DisputeStatus, type ResolutionKind } from "@/lib/disputes/constants";
import { formatJobNumber } from "@/lib/utils";

export interface LoadedDispute {
  data: DisputeDetailData;
  viewerRole: "customer" | "mechanic" | "admin";
  isOpener: boolean;
  bookingId: string;
}

// Load a dispute for whoever's viewing it, resolving their role from the booking
// (admin / customer / mechanic). Returns null if the dispute doesn't exist or
// the viewer isn't a party — callers redirect on null.
export async function loadDispute(
  disputeId: string,
  caller: BookingCaller,
): Promise<LoadedDispute | null> {
  const userId = caller.userId;
  const admin = createAdminClient();
  const { data: d } = await admin
    .from("disputes")
    .select(
      `id, booking_id, kind, mileage, fault_noticed_on, opened_by, opened_by_role, reason_category,
       description, photos, refund_requested_pence, status, created_at, resolution, resolution_note,
       resolution_refund_pence, resolution_credit_pence`,
    )
    .eq("id", disputeId)
    .maybeSingle();
  if (!d) return null;

  const { data: b } = await admin
    .from("bookings")
    .select("id, job_number, customer_id, customer_email, mechanic_id, repair_description")
    .eq("id", d.booking_id)
    .single();
  if (!b) return null;

  // Booking relationship wins over profile role: an admin who is this
  // booking's mechanic views the dispute as its mechanic, not as an admin.
  const { data: profile } = await admin.from("profiles").select("role").eq("id", userId).single();
  // `ownsBooking` for the customer arm, so a guest-era booking (no customer_id,
  // linked by email) can still have its dispute opened and read.
  const viewerRole: "customer" | "mechanic" | "admin" | null =
    ownsBooking(b, caller)
      ? "customer"
      : b.mechanic_id === userId
        ? "mechanic"
        : profile?.role === "admin"
          ? "admin"
          : null;
  if (!viewerRole) return null;

  const serviceName =
    (b as { repair_description: string | null }).repair_description ?? "Vehicle repair";

  const data: DisputeDetailData = {
    disputeId: d.id,
    kind: disputeKindOf(d.kind),
    mileage: d.mileage ?? null,
    faultNoticedOn: d.fault_noticed_on ?? null,
    status: d.status as DisputeStatus,
    serviceName,
    ref: formatJobNumber((b as { job_number: number | null }).job_number),
    reasonCategory: d.reason_category,
    description: d.description,
    photos: d.photos ?? [],
    refundRequestedPence: d.refund_requested_pence,
    openedByRole: d.opened_by_role as "customer" | "mechanic",
    createdAt: d.created_at,
    resolution: (d.resolution as ResolutionKind | null) ?? null,
    resolutionNote: d.resolution_note,
    resolutionRefundPence: d.resolution_refund_pence,
    resolutionCreditPence: d.resolution_credit_pence,
  };

  return { data, viewerRole, isOpener: d.opened_by === userId, bookingId: d.booking_id };
}
