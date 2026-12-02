import "server-only";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { quoteRepairs } from "@/lib/haynespro/repair-booking";
import { bookingCarEquipment } from "@/lib/bookings/car-equipment";
import { searchRepairCatalogue } from "@/lib/haynespro/catalogue";
import { dedupeRepairIds, MAX_REPAIRS_PER_BOOKING } from "@/lib/bookings/repair-ids";
import { cancelFeeTiers } from "@/lib/bookings/manage-booking";
import { getOnSiteDiagnosticFeePence } from "@/lib/pricing/calculate";
import { loadQuotesForBooking, quoteMoney } from "@/lib/quotes/load";
import { splitCommission } from "@/lib/quotes/pricing";
import { chargeIdOf, directSplit, payoutToMechanic, settleDirectPayout } from "@/lib/payments/payout";
import { estimateCardFeePence } from "@/lib/earnings";
import { formatJobNumber } from "@/lib/utils";
import type { BookingRepairRow } from "@/lib/bookings/repair-lines";
import { loadRevision, loadRevisionsForBooking, revisionMoney, type RevisionView } from "./load";
import {
  diffRevision,
  FOLLOW_ON_TITLE,
  followOnLinesFromRevision,
  hasChanges,
  revisionSummary,
  type RevisionDiff,
  type RevisionDirection,
} from "./diff";
import {
  approvedExtras,
  partFromRow,
  snapshotFromBooking,
  snapshotFromQuote,
  type BookingPartRow,
  type RevisionPart,
  type RevisionSnapshot,
} from "./snapshot";
import { REVISABLE_STATUSES, REVISION_STATUS_LABEL, isRevisionExpired, revisionExpiry, type OnSiteCharge, type RevisionStatus } from "./status";
import { feePayout, onSiteFeeFor, onSiteFeeOptions, ON_SITE_FEE_LABEL, type OnSiteFeeOption } from "./fees";
import { chosenItemId, groupRepairLines } from "@/lib/bookings/repair-lines";
import type { QuoteLineInput } from "@/lib/quotes/pricing";
import { notifyCustomerJobEndedOnSite, notifyCustomerRevisionSent, type RevisionBookingContact } from "./notify";
import { refuse, type MechanicRefusal } from "@/lib/mechanics/refusal";
import type { QuoteView } from "@/lib/quotes/load";
import { releaseHold, stripeOrNull } from "@/lib/payments/mechanic-hold";

// The mechanic's side of a revision (Task 37). Called from the mechanic Server
// Actions (app/actions/job-revisions.ts), which resolve the mechanic from the
// cookie session, and from the mechanic app's route handlers
// (app/api/mobile/v1/mechanic/…/revision, Task 68), which resolve them from a
// bearer token. Either way the id is passed in. Every write is service-role
// after an ownership re-read, as with every other mechanic action.
//
// Refusals carry a `code` (lib/mechanics/refusal.ts) for the routes to turn
// into a status; the website ignores it.

export type RevisionResult = { ok: true } | MechanicRefusal;
export type EndOnSiteResult =
  | {
      ok: true;
      /** Always "cancelled" — ending on site adds no status for the apps to learn. */
      status: "cancelled";
      /** What the customer's card was charged: the fee, or 0. */
      chargedPence: number;
      /** The mechanic's share of it. */
      payoutPence: number;
    }
  | MechanicRefusal;

const BOOKING_COLUMNS =
  "id, job_number, status, mechanic_id, customer_id, customer_email, customer_name, customer_phone, vehicle_reg, repair_node_id, repair_description, service_duration_hours, vehicle_raw_duration_hours, combine_source, engine_oil_litres, engine_oil_price_per_litre_pence, engine_oil_source, hourly_rate_pence, commission_rate, base_price_pence, parts_price_pence, total_pence, platform_fee_pence, mechanic_payout_pence, stripe_payment_intent_id, stripe_account_id, payment_mode";

type RevisionBooking = RevisionBookingContact & {
  status: string;
  vehicle_reg: string;
  repair_node_id: string | null;
  repair_description: string | null;
  service_duration_hours: number | string | null;
  vehicle_raw_duration_hours: number | string | null;
  combine_source: string | null;
  engine_oil_litres: number | string | null;
  engine_oil_price_per_litre_pence: number | null;
  engine_oil_source: string | null;
  hourly_rate_pence: number | null;
  commission_rate: number | string | null;
  base_price_pence: number | null;
  parts_price_pence: number | null;
  total_pence: number | null;
  platform_fee_pence: number | null;
  mechanic_payout_pence: number | null;
  stripe_payment_intent_id: string | null;
  stripe_account_id: string | null;
  payment_mode: string | null;
};

async function ownedBooking(bookingId: string, mechanicId: string) {
  const admin = createAdminClient();
  const { data } = await admin.from("bookings").select(BOOKING_COLUMNS).eq("id", bookingId).single();
  const booking = data as RevisionBooking | null;
  if (!booking) return refuse("not_found", "That job no longer exists.");
  if (booking.mechanic_id !== mechanicId) return refuse("forbidden", "This isn't your job.");
  return { ok: true as const, booking, admin };
}

const MOVED_ON = "This job has already moved on. Refresh the page.";

function revalidate(bookingId: string) {
  revalidatePath(`/mechanic/jobs/${bookingId}`);
  revalidatePath("/mechanic/jobs");
  revalidatePath("/dashboard");
  revalidatePath(`/book/confirmed/${bookingId}`);
  revalidatePath(`/admin/jobs/${bookingId}`);
}

// --- Inputs -------------------------------------------------------------------

/** A part as the mechanic's panel sends it: one already on the booking, or typed. */
export interface RevisionPartInput {
  id?: string | null;
  name?: string | null;
  quantity?: number | null;
  unitPence?: number | null;
}

export interface RevisionInput {
  bookingId: string;
  repairIds: string[];
  parts: RevisionPartInput[];
}

export interface RevisionPreview {
  before: RevisionSnapshot;
  after: RevisionSnapshot;
  diff: RevisionDiff;
}

const MAX_PARTS = 20;

/**
 * The mechanic's own parts: ones already on the booking, and typed ones. Parts
 * for the repairs themselves are priced by the quote (Task 43), and the frozen
 * `parts` catalogue is no longer offered.
 */
function resolveParts(
  inputs: readonly RevisionPartInput[],
  existingRows: readonly BookingPartRow[],
): { ok: true; parts: RevisionPart[] } | MechanicRefusal {
  if (inputs.length > MAX_PARTS) return refuse("invalid", `A job can carry up to ${MAX_PARTS} parts.`);
  const existingById = new Map(existingRows.map((r) => [r.id, r]));
  const parts: RevisionPart[] = [];
  for (const input of inputs) {
    if (input.id) {
      // `existingRows` was loaded for this booking alone, so an unknown id is
      // a stale panel, not another job's part.
      const row = existingById.get(input.id);
      if (!row) return refuse("conflict", "One of those parts is no longer on this job. Refresh the page.");
      parts.push(partFromRow(row));
      continue;
    }
    const quantity = Math.round(Number(input.quantity ?? 1));
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 99) return refuse("invalid", "Enter a quantity between 1 and 99 for each part.");
    const name = (input.name ?? "").trim().replace(/\s+/g, " ");
    if (!name) return refuse("invalid", "Give each part a name.");
    if (name.length > 200) return refuse("invalid", "Keep each part's name under 200 characters.");
    const unitPence = Math.round(Number(input.unitPence));
    if (!Number.isFinite(unitPence) || unitPence < 0) return refuse("invalid", `Enter a price for "${name}".`);
    parts.push({ id: null, partId: null, name, quantity, unitPence, linePence: quantity * unitPence, sourcing: "self" });
  }
  return { ok: true, parts };
}

async function loadJobSheet(admin: ReturnType<typeof createAdminClient>, bookingId: string) {
  const [{ data: lineRows }, { data: partRows }, quotes, revisions] = await Promise.all([
    admin.from("booking_repairs").select("*").eq("booking_id", bookingId).order("position"),
    // "*": `source` arrives with migration 0070, and naming it before then
    // would fail the whole read.
    admin.from("booking_parts").select("*").eq("booking_id", bookingId).order("created_at"),
    loadQuotesForBooking(admin, bookingId),
    loadRevisionsForBooking(admin, bookingId),
  ]);
  return {
    lineRows: (lineRows ?? null) as BookingRepairRow[] | null,
    // The mechanic's own parts only. Supplier parts priced into the booking
    // (Task 43) belong to the jobs and are re-priced with them.
    partRows: ((partRows ?? []) as BookingPartRow[]).filter((row) => row.source !== "catalogue"),
    quotes,
    revisions,
  };
}

async function buildPreview(
  admin: ReturnType<typeof createAdminClient>,
  booking: RevisionBooking,
  input: RevisionInput,
): Promise<{ ok: true; preview: RevisionPreview; sheet: Awaited<ReturnType<typeof loadJobSheet>> } | MechanicRefusal> {
  const repairIds = dedupeRepairIds(Array.isArray(input.repairIds) ? input.repairIds.filter((id) => typeof id === "string") : []);
  if (repairIds.length === 0) return refuse("invalid", "Keep or add at least one repair. A job can't be empty. To end the job instead, use the options below once the customer has declined.");
  if (repairIds.length > MAX_REPAIRS_PER_BOOKING) return refuse("invalid", `A job can carry up to ${MAX_REPAIRS_PER_BOOKING} repairs.`);

  const sheet = await loadJobSheet(admin, booking.id);
  const parts = resolveParts(Array.isArray(input.parts) ? input.parts : [], sheet.partRows);
  if (!parts.ok) return parts;

  // Priced exactly as the checkout prices a basket for this car — at the
  // booking's snapshotted rate and commission, so a Pro-tier mechanic keeps
  // theirs and a platform rate change since booking doesn't reprice the job.
  // With the customer's air-con / stop-start answers from booking (Task 87).
  const quote = await quoteRepairs(
    booking.vehicle_reg,
    repairIds,
    admin,
    {
      hourlyRatePence: booking.hourly_rate_pence ?? undefined,
      commissionRate: booking.commission_rate == null ? undefined : Number(booking.commission_rate),
    },
    await bookingCarEquipment(admin, booking.id),
  );
  if (!quote)
    return refuse(
      "invalid",
      "One of those repairs can't be priced for this car, or its parts can't be priced right now. Remove it or try again shortly.",
    );

  const money = revisionMoney(sheet.revisions);
  const before = snapshotFromBooking(booking, sheet.lineRows, sheet.partRows, approvedExtras(sheet.quotes, money.holdQuoteIds));
  const after = snapshotFromQuote(quote, parts.parts);
  return { ok: true, preview: { before, after, diff: diffRevision(before, after) }, sheet };
}

function revisableRefusal(status: string): string | null {
  return REVISABLE_STATUSES.includes(status) ? null : "The job can only be revised once you've arrived and started it.";
}

/**
 * Why a revision can't be SENT right now, or null when it can: the job's
 * status, then the three "one thing at a time" rules. One function so
 * `sendRevision` and the mechanic app's panel (`reviseBlocker` on
 * GET …/revision) give the same sentence.
 *
 * One open ask per booking, and one approved revision per booking: a second
 * rewrite on top of an authorised difference has no safe capture arithmetic,
 * and in practice means "complete it and quote the rest".
 */
export function reviseBlocker(status: string, revisions: readonly RevisionView[], quotes: readonly QuoteView[]): string | null {
  const refusal = revisableRefusal(status);
  if (refusal) return refusal;
  const money = revisionMoney(revisions);
  if (money.pending) return "A revised job is already waiting on the customer. Withdraw it before sending another.";
  if (money.approved)
    return "This job has already been revised once and approved. Complete it, then send a follow-on quote for anything else.";
  if (quoteMoney(quotes).pendingNow)
    return "A quote for extra work is still waiting on the customer. Withdraw it before revising the job.";
  return null;
}

// --- Preview ------------------------------------------------------------------

export async function previewRevision(
  mechanicId: string,
  input: RevisionInput,
): Promise<{ ok: true; preview: RevisionPreview } | MechanicRefusal> {
  const owned = await ownedBooking(input.bookingId, mechanicId);
  if (!owned.ok) return owned;
  const refusal = revisableRefusal(owned.booking.status);
  if (refusal) return refuse("conflict", refusal);
  const built = await buildPreview(owned.admin, owned.booking, input);
  if (!built.ok) return built;
  return { ok: true, preview: built.preview };
}

// --- Send ---------------------------------------------------------------------

export async function sendRevision(
  mechanicId: string,
  input: RevisionInput & { reason: string; note?: string | null },
): Promise<{ ok: true; id: string } | MechanicRefusal> {
  const reason = (input.reason ?? "").trim().replace(/\s+/g, " ");
  if (!reason) return refuse("invalid", "Tell the customer why the booked repair isn't right. They read it before approving.");
  if (reason.length > 500) return refuse("invalid", "Keep the reason under 500 characters.");
  const note = (input.note ?? "").trim().slice(0, 1000) || null;

  const owned = await ownedBooking(input.bookingId, mechanicId);
  if (!owned.ok) return owned;
  const { booking, admin } = owned;
  const refusal = revisableRefusal(booking.status);
  if (refusal) return refuse("conflict", refusal);

  const built = await buildPreview(admin, booking, input);
  if (!built.ok) return built;
  const { preview, sheet } = built;
  if (!hasChanges(preview.diff)) return refuse("invalid", "Nothing has changed. Remove or add a repair or part first.");

  const blocker = reviseBlocker(booking.status, sheet.revisions, sheet.quotes);
  if (blocker) return refuse("conflict", blocker);

  const difference = preview.diff.differencePence;
  const now = new Date();
  const commissionRate = preview.after.commissionRate;

  // A positive difference is carried by a job_quotes row — born draft, so it
  // neither blocks completion nor counts as approved until the card is in.
  let holdQuoteId: string | null = null;
  if (difference > 0) {
    const split = splitCommission(difference, commissionRate);
    const { data: hold, error: holdError } = await admin
      .from("job_quotes")
      .insert({
        booking_id: booking.id,
        mechanic_id: mechanicId,
        kind: "now",
        status: "draft",
        title: "Revised job: difference",
        note: null,
        hourly_rate_pence: preview.after.hourlyRatePence,
        commission_rate: commissionRate,
        labour_pence: difference,
        parts_pence: 0,
        total_pence: difference,
        platform_fee_pence: split.platformFeePence,
        mechanic_payout_pence: split.mechanicPayoutPence,
      })
      .select("id")
      .single();
    if (holdError || !hold) return refuse("failed", holdError?.message ?? "Couldn't prepare the payment for the difference.");
    holdQuoteId = hold.id;
    await admin.from("job_quote_lines").insert({
      quote_id: hold.id,
      position: 0,
      kind: "other",
      description: "Difference for the revised job",
      quantity: 1,
      unit_pence: difference,
      line_pence: difference,
    });
  }

  const { data: revision, error } = await admin
    .from("job_revisions")
    .insert({
      booking_id: booking.id,
      mechanic_id: mechanicId,
      status: "sent",
      reason,
      note,
      before: preview.before,
      after: preview.after,
      after_repair_ids: preview.after.repairIds,
      before_total_pence: preview.before.totalPence,
      after_total_pence: preview.after.totalPence,
      difference_pence: difference,
      hold_quote_id: holdQuoteId,
      sent_at: now.toISOString(),
      expires_at: revisionExpiry(now).toISOString(),
    })
    .select("id")
    .single();
  if (error || !revision) {
    if (holdQuoteId) await admin.from("job_quotes").delete().eq("id", holdQuoteId);
    return refuse("failed", error?.message ?? "Couldn't save the revised job.");
  }

  await admin.from("booking_events").insert({
    booking_id: booking.id,
    event_type: "revision_sent",
    actor_id: mechanicId,
    actor_role: "mechanic",
    reason,
    payload: {
      revision_id: revision.id,
      before_total: preview.before.totalPence,
      after_total: preview.after.totalPence,
      difference_pence: difference,
      removed: preview.diff.lines.removed.map((l) => l.description).concat(preview.diff.parts.removed.map((p) => p.name)),
      added: preview.diff.lines.added.map((l) => l.description).concat(preview.diff.parts.added.map((p) => p.name)),
    },
  });

  const view = await loadRevision(admin, revision.id);
  if (view) void notifyCustomerRevisionSent(booking, view);
  revalidate(booking.id);
  return { ok: true, id: revision.id };
}

// --- Withdraw -----------------------------------------------------------------

export async function withdrawRevision(mechanicId: string, revisionId: string): Promise<RevisionResult> {
  const admin = createAdminClient();
  const revision = await loadRevision(admin, revisionId);
  if (!revision) return refuse("not_found", "That revised job no longer exists.");
  if (revision.mechanicId !== mechanicId) return refuse("forbidden", "This isn't your job.");
  if (revision.status !== "sent") return refuse("conflict", "Only a revised job that's waiting on the customer can be withdrawn.");
  const now = new Date().toISOString();
  const { error } = await admin
    .from("job_revisions")
    .update({ status: "withdrawn", responded_at: now, updated_at: now })
    .eq("id", revisionId)
    .eq("status", "sent");
  if (error) return refuse("failed", error.message);
  await withdrawHoldQuote(admin, revision);
  await admin.from("booking_events").insert({
    booking_id: revision.bookingId,
    event_type: "revision_withdrawn",
    actor_id: mechanicId,
    actor_role: "mechanic",
    payload: { revision_id: revisionId, difference_pence: revision.differencePence },
  });
  revalidate(revision.bookingId);
  return { ok: true };
}

/** Release the difference hold (draft or started) when a revision stops being open. */
export async function withdrawHoldQuote(admin: ReturnType<typeof createAdminClient>, revision: Pick<RevisionView, "holdQuoteId">): Promise<void> {
  if (!revision.holdQuoteId) return;
  const { data: quote } = await admin.from("job_quotes").select("id, status, stripe_payment_intent_id, stripe_account_id").eq("id", revision.holdQuoteId).maybeSingle();
  if (!quote || quote.status === "approved" || quote.status === "withdrawn") return;
  if (quote.stripe_payment_intent_id) await cancelIntentQuietly(quote.stripe_payment_intent_id, quote.stripe_account_id);
  await admin
    .from("job_quotes")
    .update({ status: "withdrawn", responded_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", quote.id)
    .in("status", ["draft", "sent"]);
}

// --- End the job on site ------------------------------------------------------

/**
 * The customer declined the revised job (or let it lapse) and the booked
 * work can't go ahead: end the job, charging the on-site diagnostic fee,
 * the en-route cancellation fee, or nothing. The fee is captured from the
 * base hold (the rest released) and paid out to the mechanic minus
 * commission, like any other charge. The booking becomes `cancelled` — no
 * new status for the app to learn — and the `cancelled` event says why.
 */
export async function endJobOnSite(
  mechanicId: string,
  input: { bookingId: string; charge: OnSiteCharge; note?: string | null },
): Promise<EndOnSiteResult> {
  if (!["diagnostic", "cancellation", "none"].includes(input.charge)) return refuse("invalid", "Choose how to end the job.");
  const owned = await ownedBooking(input.bookingId, mechanicId);
  if (!owned.ok) return owned;
  const { booking, admin } = owned;
  if (booking.status !== "in_progress") return refuse("conflict", MOVED_ON);

  const revisions = await loadRevisionsForBooking(admin, booking.id);
  const money = revisionMoney(revisions);
  if (money.pending) return refuse("conflict", "The revised job is still waiting on the customer. Wait for their answer or withdraw it.");
  if (!money.declined) return refuse("conflict", "The job can only be ended this way after the customer has declined a revised job.");
  const declined = money.declined;

  const [tiers, diagnosticPence] = await Promise.all([cancelFeeTiers(admin), getOnSiteDiagnosticFeePence(admin)]);
  const feePence = onSiteFeeFor(input.charge, { diagnosticPence, enRoutePence: tiers.enRoute });
  const feeLabel = ON_SITE_FEE_LABEL[input.charge];
  const note = (input.note ?? "").trim().slice(0, 500);
  const reason = note ? `${declined.reason}; ${note}` : declined.reason;

  // --- Settle the base hold: capture the fee, release the rest.
  let stripe: typeof import("@/lib/stripe/server").stripe | null = null;
  try {
    stripe = (await import("@/lib/stripe/server")).stripe;
  } catch {
    stripe = null;
  }
  let charged = 0;
  let chargeId: string | null = null;
  // Task 88: a hold on the mechanic's own account takes BMT's commission as
  // the application fee in the same capture.
  const account = booking.stripe_account_id ?? null;
  let split: Awaited<ReturnType<typeof directSplit>> | null = null;
  if (booking.stripe_payment_intent_id && stripe) {
    try {
      const opts = account ? { stripeAccount: account } : undefined;
      const current = await stripe.paymentIntents.retrieve(booking.stripe_payment_intent_id, {}, opts);
      if (current.status === "succeeded") {
        charged = current.amount_received;
        chargeId = chargeIdOf(current);
      } else if (current.status === "canceled") {
        charged = 0;
      } else if (feePence > 0) {
        const toCapture = Math.min(feePence, current.amount);
        if (account) {
          split = await directSplit(admin, mechanicId, toCapture, feePayout(toCapture, Number(booking.commission_rate ?? 0.15)).mechanicPayoutPence);
        }
        const intent = await stripe.paymentIntents.capture(
          booking.stripe_payment_intent_id,
          { amount_to_capture: toCapture, ...(split && split.applicationFeePence > 0 ? { application_fee_amount: split.applicationFeePence } : {}) },
          opts,
        );
        charged = intent.amount_received;
        chargeId = chargeIdOf(intent);
      } else {
        await stripe.paymentIntents.cancel(booking.stripe_payment_intent_id, {}, opts);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Payment error";
      return refuse("conflict", `Couldn't settle the customer's payment hold: ${message}. Nothing was changed. Try again.`);
    }
  }

  // Any draft difference hold on the declined revision is released too.
  for (const r of revisions) await withdrawHoldQuote(admin, r);

  // The flip is also the CLAIM, as in completeAndChargeFor. Two overlapping
  // calls — a double tap, or the app retrying after a timeout while the first
  // is still running — both get this far, because settling the hold above reads
  // an already-captured intent back rather than capturing twice. Only the one
  // whose update actually changes the row goes on to pay the mechanic.
  const { data: flipped, error } = await admin
    .from("bookings")
    .update({
      status: "cancelled",
      cancellation_reason: reason,
      reschedule_proposed_at: null,
      reschedule_note: null,
      reschedule_status: null,
      reschedule_proposed_by: null,
      reschedule_proposed_window: null,
    })
    .eq("id", booking.id)
    .eq("mechanic_id", mechanicId)
    .eq("status", "in_progress")
    .select("id");
  if (error) return refuse("failed", error.message);
  if (!flipped?.length) return refuse("conflict", MOVED_ON);
  let payoutPence = 0;

  await admin.from("booking_events").insert({
    booking_id: booking.id,
    event_type: "cancelled",
    actor_id: mechanicId,
    actor_role: "mechanic",
    reason,
    payload: {
      status_from: "in_progress",
      status_to: "cancelled",
      cancelled_by: "mechanic",
      outcome: "customer_declined_revision",
      revision_id: declined.id,
      fee_kind: input.charge,
      fee_pence: charged,
    },
  });
  if (charged > 0) {
    await admin.from("booking_events").insert({
      booking_id: booking.id,
      event_type: "payment_captured",
      actor_id: mechanicId,
      actor_role: "mechanic",
      payload: {
        amount_pence: charged,
        kind: input.charge === "diagnostic" ? "on_site_diagnostic" : "on_site_cancellation",
        revision_id: declined.id,
      },
    });
    // Paid out like any job: the fee minus the booking's commission.
    const gross = feePayout(charged, Number(booking.commission_rate ?? 0.15)).mechanicPayoutPence;
    payoutPence = gross;
    if (account) {
      const settled = split ?? (await directSplit(admin, mechanicId, charged, gross));
      const { cardFeePence } = await settleDirectPayout({
        admin,
        stripe,
        bookingId: booking.id,
        mechanicId,
        account,
        grossPence: gross,
        mechanicNetPence: settled.mechanicNetPence,
        recoveredPence: settled.recoveredPence,
        topUpPence: settled.topUpPence,
        chargeIds: chargeId ? [chargeId] : [],
        description: `Job ${formatJobNumber(booking.job_number)} ${feeLabel.toLowerCase()}`,
        actorId: mechanicId,
        actorRole: "mechanic",
      });
      payoutPence = Math.max(0, gross - (cardFeePence ?? estimateCardFeePence(charged)));
    } else await payoutToMechanic({
      admin,
      stripe,
      bookingId: booking.id,
      mechanicId,
      grossPence: gross,
      charges: chargeId ? [{ id: chargeId, capturedPence: charged }] : [],
      description: `Job ${formatJobNumber(booking.job_number)} ${feeLabel.toLowerCase()}`,
      actorId: mechanicId,
      actorRole: "mechanic",
    });
  } else if (feePence > 0) {
    await admin.from("booking_events").insert({
      booking_id: booking.id,
      event_type: "note",
      actor_role: "system",
      payload: { note: `${feeLabel} of ${feePence}p could not be taken: there was no card hold to capture it from.`, amount_pence: feePence },
    });
  }

  void notifyCustomerJobEndedOnSite(booking, { feePence: charged, feeLabel, reason: declined.reason });
  revalidate(booking.id);
  return { ok: true, status: "cancelled", chargedPence: charged, payoutPence };
}

// --- The panel, for the mechanic app ------------------------------------------
//
// The website's panel is handed whole snapshots and revision rows and works
// the rest out in the browser. The app is handed the answer instead
// (GET …/mechanic/bookings/[id]/revision): a snapshot is a lot of shape to
// mirror, and none of the rules are the app's to own.

export interface RevisionPanelView {
  /** What is on the job now — the `before` a revision sent this minute would carry. */
  current: {
    /** One per CHOSEN catalogue item; `id` is what `repairIds` takes. */
    repairs: Array<{ id: string; description: string; linePence: number }>;
    /** The mechanic's own parts; `id` is what a `RevisionPartInput` keeps one by. */
    parts: Array<{ id: string | null; name: string; quantity: number; unitPence: number; linePence: number; sourcing: "self" | "bmt" }>;
    totalPence: number;
    mechanicPayoutPence: number;
  };
  /** Newest first. */
  revisions: Array<{
    id: string;
    /** "expired" once a `sent` one has lapsed, even before the cron has said so. */
    status: RevisionStatus;
    statusLabel: string;
    reason: string;
    note: string | null;
    summary: string;
    differencePence: number;
    sentAt: string | null;
    expiresAt: string | null;
    respondedAt: string | null;
  }>;
  canRevise: boolean;
  /** The sentence `sendRevision` would refuse with right now, or null. */
  reviseBlocker: string | null;
  /** Only when `endJobOnSite` would be allowed: the customer declined, or never answered. */
  onSiteOptions?: OnSiteFeeOption[];
}

export async function revisionPanelFor(
  mechanicId: string,
  bookingId: string,
): Promise<({ ok: true } & RevisionPanelView) | MechanicRefusal> {
  const owned = await ownedBooking(bookingId, mechanicId);
  if (!owned.ok) return owned;
  const { booking, admin } = owned;

  const sheet = await loadJobSheet(admin, booking.id);
  const money = revisionMoney(sheet.revisions);
  const before = snapshotFromBooking(booking, sheet.lineRows, sheet.partRows, approvedExtras(sheet.quotes, money.holdQuoteIds));
  const blocker = reviseBlocker(booking.status, sheet.revisions, sheet.quotes);

  // The same gate as endJobOnSite: in progress, nothing pending, one declined.
  const canEndOnSite = booking.status === "in_progress" && !money.pending && Boolean(money.declined);
  let onSiteOptions: OnSiteFeeOption[] | undefined;
  if (canEndOnSite) {
    const [tiers, diagnosticPence] = await Promise.all([cancelFeeTiers(admin), getOnSiteDiagnosticFeePence(admin)]);
    onSiteOptions = onSiteFeeOptions({ diagnosticPence, enRoutePence: tiers.enRoute });
  }

  return {
    ok: true,
    current: {
      repairs: groupRepairLines(before.lines).map((g) => ({
        id: chosenItemId(g),
        description: g.label ?? g.lines[0].description,
        linePence: g.lines.reduce((sum, l) => sum + l.linePence, 0),
      })),
      parts: before.parts.map((p) => ({
        id: p.id,
        name: p.name,
        quantity: p.quantity,
        unitPence: p.unitPence,
        linePence: p.linePence,
        sourcing: p.sourcing,
      })),
      totalPence: before.totalPence,
      mechanicPayoutPence: before.mechanicPayoutPence,
    },
    revisions: sheet.revisions.map((r) => {
      const status: RevisionStatus = isRevisionExpired(r) ? "expired" : r.status;
      return {
        id: r.id,
        status,
        statusLabel: REVISION_STATUS_LABEL[status] ?? status,
        reason: r.reason,
        note: r.note,
        summary: revisionSummary(diffRevision(r.before, r.after)),
        differencePence: r.differencePence,
        sentAt: r.sentAt,
        expiresAt: r.expiresAt,
        respondedAt: r.respondedAt,
      };
    }),
    canRevise: blocker === null,
    reviseBlocker: blocker,
    ...(onSiteOptions ? { onSiteOptions } : {}),
  };
}

/** `RevisionPreview`, trimmed to what the app's preview shows. */
export interface RevisionPreviewView {
  before: { totalPence: number; mechanicPayoutPence: number; serviceDurationHours: number };
  after: { totalPence: number; mechanicPayoutPence: number; serviceDurationHours: number };
  diff: {
    differencePence: number;
    direction: RevisionDirection;
    durationChange: number;
    lines: Record<"added" | "removed" | "kept", Array<{ description: string; linePence: number }>>;
    parts: Record<"added" | "removed" | "kept", Array<{ name: string; quantity: number; linePence: number }>>;
  };
}

export function previewView(preview: RevisionPreview): RevisionPreviewView {
  const figures = (s: RevisionSnapshot) => ({
    totalPence: s.totalPence,
    mechanicPayoutPence: s.mechanicPayoutPence,
    serviceDurationHours: s.serviceDurationHours,
  });
  const lines = (list: RevisionDiff["lines"]["added"]) =>
    list.map((l) => ({ description: l.itemLabel ? `${l.description} · ${l.itemLabel}` : l.description, linePence: l.linePence }));
  const parts = (list: readonly RevisionPart[]) => list.map((p) => ({ name: p.name, quantity: p.quantity, linePence: p.linePence }));
  const { diff } = preview;
  return {
    before: figures(preview.before),
    after: figures(preview.after),
    diff: {
      differencePence: diff.differencePence,
      direction: diff.direction,
      durationChange: diff.durationChange,
      lines: { added: lines(diff.lines.added), removed: lines(diff.lines.removed), kept: lines(diff.lines.kept) },
      parts: { added: parts(diff.parts.added), removed: parts(diff.parts.removed), kept: parts(diff.parts.kept) },
    },
  };
}

/**
 * Task 38, for the app: the work an APPROVED revision took off, ready to send
 * as a `follow_on` quote once the job is complete. The website's job page
 * works this out itself and hands it to its panel; this is the same
 * `followOnLinesFromRevision`, so both offer the same lines. `lines` is empty
 * when there is nothing to offer — the job isn't complete, or wasn't revised.
 */
export async function followOnDraftFor(
  mechanicId: string,
  bookingId: string,
): Promise<{ ok: true; title: string; note: string | null; lines: QuoteLineInput[] } | MechanicRefusal> {
  const owned = await ownedBooking(bookingId, mechanicId);
  if (!owned.ok) return owned;
  const approved = revisionMoney(await loadRevisionsForBooking(owned.admin, bookingId)).approved;
  const lines: QuoteLineInput[] =
    owned.booking.status === "completed" && approved
      ? followOnLinesFromRevision(diffRevision(approved.before, approved.after)).map((l) => ({
          kind: l.kind,
          description: l.description.slice(0, 200),
          hours: l.hours,
          quantity: l.quantity,
          unitPence: l.unitPence,
          nodeId: l.nodeId,
        }))
      : [];
  return { ok: true, title: FOLLOW_ON_TITLE, note: null, lines };
}

// --- Catalogue search for the panel ------------------------------------------

export interface CatalogueHit {
  id: string;
  description: string;
  billedHours: number | null;
  pricePence: number | null;
  bundleName?: string;
  optionLabel?: string | null;
  fixedPrice?: boolean;
}

/** Search this job's car for anything bookable — plain jobs, combined-repair options and products alike. */
export async function searchJobCatalogue(
  mechanicId: string,
  bookingId: string,
  query: string,
): Promise<{ ok: true; hits: CatalogueHit[]; truncated: boolean } | MechanicRefusal> {
  const owned = await ownedBooking(bookingId, mechanicId);
  if (!owned.ok) return owned;
  const q = query.trim();
  if (q.length < 3) return { ok: true, hits: [], truncated: false };
  const result = await searchRepairCatalogue(owned.booking.vehicle_reg, q, owned.admin);
  if (!result.ok) return refuse("conflict", result.message);
  return {
    ok: true,
    hits: result.hits
      .filter((h) => h.kind === "repair")
      .map((h) => ({
        id: h.id,
        description: h.description,
        billedHours: h.billedHours,
        pricePence: h.pricePence,
        bundleName: h.bundleName,
        optionLabel: h.optionLabel,
        fixedPrice: (h as { fixedPrice?: true }).fixedPrice === true,
      })),
    truncated: result.truncated,
  };
}

async function cancelIntentQuietly(paymentIntentId: string, account: string | null = null): Promise<void> {
  // Task 88: a hold on the mechanic's account is released there.
  await releaseHold(await stripeOrNull(), paymentIntentId, account);
}
