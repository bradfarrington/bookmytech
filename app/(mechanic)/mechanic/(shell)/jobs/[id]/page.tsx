import { notFound, redirect } from "next/navigation";
import { readFitOptions } from "@/lib/parts/fit-options";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadBookingChecklists, productIdsInLines } from "@/lib/checklists/load";
import { loadFaultsForBooking, loadQuotesForBooking } from "@/lib/quotes/load";
import { loadRevisionsForBooking, revisionMoney } from "@/lib/revisions/load";
import { diffRevision, followOnLinesFromRevision } from "@/lib/revisions/diff";
import { cancelFeeTiers } from "@/lib/bookings/manage-booking";
import { geocodePostcode, haversineMiles, type LatLng } from "@/lib/geo/postcodes";
import { jobMoney } from "@/lib/mechanics/job-money";
import { isHaynesProConfigured } from "@/lib/haynespro/client";
import {
  ALL_DAY_SLOT,
  formatBookingSlot,
  formatBookingWhen,
  isFlexibleBooking,
  londonDateKey,
} from "@/lib/slots";
import { formatJobNumber } from "@/lib/utils";
import { repairLinesFor, type BookingRepairRow } from "@/lib/bookings/repair-lines";
import {
  loadArrivalWindowOptionsForDays,
  type ArrivalWindowOptions,
} from "@/lib/mechanics/arrival-windows";
import { JobDetail, type JobDetailProps } from "./_components/job-detail";
import type { TimelineEvent } from "@/app/(admin)/admin/(shell)/jobs/[id]/_components/timeline";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

const REVEAL_PHONE_STATUSES = ["en_route", "in_progress"];

export default async function MechanicJobDetailPage({ params }: PageProps) {
  const { id } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/mechanic/login");

  // RLS scopes this to bookings the mechanic is assigned to OR holds an offer
  // for (policies in 0008). Anything else returns no row → notFound.
  const { data: booking } = await supabase
    .from("bookings")
    .select(
      `id, job_number, status, mechanic_id, scheduled_at, slot_window, candidate_days, created_at, total_pence, commission_rate,
       platform_fee_pence, mechanic_payout_pence,
       vehicle_reg, vehicle_make, vehicle_model, postcode, area,
       address_line_1, address_line_2,
       customer_name, customer_phone, special_instructions,
       cancellation_reason, reschedule_status, reschedule_proposed_at,
       reschedule_proposed_by, reschedule_proposed_window, reschedule_note,
       repair_node_id, repair_description, vehicle_raw_duration_hours, service_duration_hours, mileage, hourly_rate_pence,
       credit_applied_pence, discount_pence, stripe_fee_pence, payment_hold_status`,
    )
    .eq("id", id)
    .maybeSingle();

  if (!booking) notFound();

  // Every job of a multi-job booking (Task 24), under the mechanic's own RLS
  // ("Mechanics read assigned booking repairs", 0055). A separate query so the
  // page still renders before that migration exists — an error just means
  // "one job", which repairLinesFor synthesises from the booking row.
  const { data: lineRows } = await supabase
    .from("booking_repairs")
    .select("*")
    .eq("booking_id", id)
    .order("position");
  const repairLines = repairLinesFor(booking, (lineRows ?? null) as BookingRepairRow[] | null);

  // The checklists a service / inspection carries (Task 32). The products
  // table is admin-only under RLS, so this reads through the service-role
  // client — safe, the booking itself was just proved visible to this
  // mechanic by the RLS read above.
  const checklists = await loadBookingChecklists(createAdminClient(), id, productIdsInLines(repairLines));
  // Faults noted and quotes sent (Task 33), revised jobs (Task 37) — under the
  // mechanic's own RLS — and the fees they may charge if a revision is declined.
  const [faults, quotes, revisions, feeTiers] = await Promise.all([
    loadFaultsForBooking(supabase, id),
    loadQuotesForBooking(supabase, id),
    loadRevisionsForBooking(supabase, id),
    cancelFeeTiers(createAdminClient()),
  ]);
  // Task 38: once the job is complete, what an approved revision took off is
  // offered as a follow-on quote for a return visit.
  const approvedRevision = revisionMoney(revisions).approved;
  const followOnPrefill =
    booking.status === "completed" && approvedRevision
      ? followOnLinesFromRevision(diffRevision(approvedRevision.before, approvedRevision.after))
      : [];
  // …and while it's in progress, how many later jobs "Running late?" could move today.
  let laterJobsToday = 0;
  if (booking.status === "in_progress" && booking.scheduled_at) {
    const dayKey = londonDateKey(new Date(booking.scheduled_at));
    const { data: later } = await supabase
      .from("bookings")
      .select("id, scheduled_at")
      .eq("mechanic_id", user.id)
      .eq("status", "confirmed")
      .neq("id", id);
    laterJobsToday = (later ?? []).filter((b) => b.scheduled_at && londonDateKey(new Date(b.scheduled_at)) === dayKey).length;
  }

  const { data: mechanic } = await supabase
    .from("mechanics")
    .select("base_postcode, service_radius_miles, specialisms, rating")
    .eq("id", user.id)
    .single();

  // --- Distance (mechanic base → job) --------------------------------------
  const radiusMiles = mechanic?.service_radius_miles ?? 10;
  let distanceMiles: number | null = null;
  if (mechanic?.base_postcode && booking.postcode) {
    const base: LatLng | null = await geocodePostcode(mechanic.base_postcode);
    const job: LatLng | null = await geocodePostcode(booking.postcode);
    if (base && job) distanceMiles = haversineMiles(base, job);
  }
  const distanceLabel = distanceMiles != null ? `${distanceMiles.toFixed(1)} mi` : "Unknown";

  // --- Timeline (assigned jobs only; offered-but-unassigned have no access) -
  const { data: eventRows } = await supabase
    .from("booking_events")
    .select("id, event_type, actor_role, reason, payload, created_at")
    .eq("booking_id", id)
    .order("created_at", { ascending: true });

  const events: TimelineEvent[] = (eventRows ?? []).map((e) => ({
    id: e.id,
    eventType: e.event_type,
    actorRole: e.actor_role,
    reason: e.reason,
    createdAt: e.created_at,
    noteKind: (e.payload as { kind?: string } | null)?.kind ?? null,
    payloadBy: (e.payload as { by?: string } | null)?.by ?? null,
  }));

  // --- Job evidence (mechanic photos) --------------------------------------
  const { data: mediaRows } = await supabase
    .from("booking_media")
    .select("id, kind, storage_path, created_at")
    .eq("booking_id", id)
    .order("created_at", { ascending: true });

  const publicUrl = (path: string) =>
    supabase.storage.from("job-media").getPublicUrl(path).data.publicUrl;

  const photos = (mediaRows ?? [])
    .filter((m) => m.kind === "photo")
    .map((m) => ({ id: m.id, url: publicUrl(m.storage_path) }));

  // --- Parts on this job (mechanic reads via RLS) ----------------------------
  // "*": the supplier columns arrive with migration 0070 (Task 43), and naming
  // them before then would fail the whole read.
  const { data: partRows } = await supabase
    .from("booking_parts")
    .select("*")
    .eq("booking_id", id)
    .order("created_at", { ascending: true });

  const jobParts = (partRows ?? []).map((p) => ({
    id: p.id,
    name: p.part_name,
    quantity: p.quantity,
    unitPricePence: p.unit_price_pence,
    totalPence: p.total_pence,
    sourcing: (p.sourcing === "bmt" ? "bmt" : "self") as "self" | "bmt",
    status: p.status,
    source: (p.source === "catalogue" ? "catalogue" : "manual") as "manual" | "catalogue",
    supplierPartNumber: (p.supplier_part_number as string | null | undefined) ?? null,
    brand: (p.brand as string | null | undefined) ?? null,
    // Migration 0087 (Task 72); absent until it's applied.
    estimated: p.price_estimated === true,
    // Migration 0093 (Task 87): versions for cars with / without air-con or stop-start.
    fitOptions: readFitOptions(p.fit_options),
  }));
  const partsPence = jobParts.reduce((s, p) => s + p.totalPence, 0);
  // The same sum the mechanic app is served (lib/mechanics/job-money.ts).
  const money = jobMoney(
    booking,
    jobParts.map((p) => ({ total_pence: p.totalPence, sourcing: p.sourcing })),
  );
  const bmtPartsPence = money.bmtPartsPence;

  // --- Match reasons --------------------------------------------------------
  const specialisms: string[] = Array.isArray(mechanic?.specialisms) ? mechanic.specialisms : [];
  const rating = mechanic?.rating ?? 0;

  const matchReasons: Array<{ label: string; detail: string }> = [];
  if (distanceMiles != null) {
    matchReasons.push({
      label: "Close to you",
      detail: `${distanceMiles.toFixed(1)} mi from your base, inside your ${radiusMiles}-mile area`,
    });
  } else {
    matchReasons.push({
      label: "In your service area",
      detail: `Within your ${radiusMiles}-mile coverage`,
    });
  }
  if (specialisms.length === 0) {
    matchReasons.push({
      label: "Open to all services",
      detail: "You haven't restricted to specific specialisms",
    });
  }
  matchReasons.push(
    rating > 0
      ? { label: "Strong rating", detail: `Your ${rating.toFixed(1)}★ customer rating` }
      : { label: "Building your rating", detail: "New mechanics are matched on proximity + availability" },
  );

  // --- Dispute on this job (if any) — mechanic reads via RLS ---------------
  const { data: disputeRow } = await supabase
    .from("disputes")
    .select("id")
    .eq("booking_id", id)
    .maybeSingle();

  const whenLabel = booking.scheduled_at
    ? formatBookingWhen(booking, { relative: true })
    : "To be confirmed";

  // --- Arrival window (Task 21 / 28) ---------------------------------------
  // Only an ALL-DAY job this mechanic holds, still confirmed, gets the picker:
  // one day, or every day the customer offered. Read under the mechanic's own
  // RLS client: their availability rows and their other bookings are both
  // own-row readable.
  const arrivalWindows: ArrivalWindowOptions[] | null =
    booking.status === "confirmed" &&
    booking.mechanic_id === user.id &&
    booking.slot_window === ALL_DAY_SLOT.window &&
    booking.scheduled_at
      ? await loadArrivalWindowOptionsForDays(
          supabase,
          user.id,
          { id: booking.id },
          isFlexibleBooking(booking)
            ? (booking.candidate_days as string[])
            : [londonDateKey(new Date(booking.scheduled_at))],
        )
      : null;

  // --- A new time the customer asked for (0092) ------------------------------
  // The request is this mechanic's to answer only while the job is confirmed
  // and theirs; setting off closes it server-side.
  const ownConfirmed = booking.status === "confirmed" && booking.mechanic_id === user.id;
  const customerRequestLabel =
    ownConfirmed &&
    booking.reschedule_status === "proposed" &&
    booking.reschedule_proposed_by === "customer" &&
    booking.reschedule_proposed_at
      ? formatBookingSlot(booking.reschedule_proposed_at, booking.reschedule_proposed_window, { relative: true })
      : null;

  const address =
    [booking.address_line_1, booking.address_line_2, booking.postcode].filter(Boolean).join(", ") || "Not given";

  const detail: JobDetailProps = {
    bookingId: booking.id,
    status: booking.status,
    shortRef: formatJobNumber(booking.job_number),
    createdAt: booking.created_at,
    serviceName: booking.repair_description ?? "Vehicle repair",
    serviceLines:
      repairLines.length > 1
        ? repairLines.map((line) => ({
            // The real job first; the combined repair it came from after it.
            description: line.itemLabel ? `${line.description} · ${line.itemLabel}` : line.description,
            chargedHours: line.chargedHours,
            product: line.product,
          }))
        : undefined,
    vehicle: [booking.vehicle_make, booking.vehicle_model].filter(Boolean).join(" ") || "Vehicle",
    reg: booking.vehicle_reg,
    mileage: booking.mileage ?? null,
    // Every job, since the reading at sign-off covers us on later part claims.
    mileageRequired: true,
    checklists,
    faults,
    quotes,
    revisions,
    revisionLines: repairLines.map((line) => ({
      nodeId: line.nodeId,
      description: line.description,
      chargedHours: line.chargedHours ?? (line.synthetic ? Number(booking.service_duration_hours ?? 1) : null),
      linePence: line.linePence,
      itemId: line.itemId,
      itemLabel: line.itemLabel,
      product: line.product,
    })),
    onSiteFees: { diagnosticPence: feeTiers.diagnostic, enRoutePence: feeTiers.enRoute },
    followOnPrefill,
    laterJobsToday,
    hourlyRatePence: booking.hourly_rate_pence ?? undefined,
    whenLabel,
    distanceLabel,
    // Every booking carries its exact billed duration (book time).
    durationLabel: `~${Number(booking.service_duration_hours ?? 1)}h`,
    earningsPence: money.payoutPence,
    customerName: booking.customer_name ?? "",
    customerPhone: booking.customer_phone,
    phoneRevealed: REVEAL_PHONE_STATUSES.includes(booking.status),
    specialInstructions: booking.special_instructions,
    address,
    totalPence: money.totalPence,
    discountPence: money.discountPence,
    creditPence: money.creditPence,
    platformFeePence: money.platformFeePence,
    cardFeePence: money.cardFeePence,
    // Not charged yet, so the card fee is still to come off. A finished job
    // whose fee Stripe couldn't give (or one BMT charged before Task 88)
    // just shows no fee row.
    cardFeePending: money.cardFeeEstimated && !["completed", "cancelled"].includes(booking.status),
    commissionRate: money.commissionRate,
    parts: jobParts,
    partsPence,
    bmtPartsPence,
    matchReasons,
    cancellationReason: booking.cancellation_reason,
    rescheduleStatus: booking.reschedule_status,
    rescheduleProposedAt: booking.reschedule_proposed_at,
    rescheduleProposedBy: booking.reschedule_proposed_by ?? null,
    rescheduleNote: booking.reschedule_note ?? null,
    customerRequestLabel,
    scheduledAt: booking.scheduled_at,
    slotWindow: booking.slot_window ?? null,
    arrivalWindows,
    events,
    photos,
    // What "Complete job & charge" will take: the same figure completeAndCharge
    // captures (total − credit − discount).
    chargePence: money.chargePence,
    disputeId: disputeRow?.id ?? null,
    // In-app manuals + technical data (Task 27) need the Data Exchange
    // credentials, not the SSO ones.
    technicalDataEnabled: isHaynesProConfigured(),
    paymentHoldStatus: (booking.payment_hold_status ?? null) as JobDetailProps["paymentHoldStatus"],
  };

  return <JobDetail {...detail} />;
}
