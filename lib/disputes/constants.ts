// Dispute domain constants — plain module (no I/O), importable by client + server.

import { formatPrice } from "@/lib/utils";

export type DisputeStatus = "opened" | "responded" | "escalated" | "resolved" | "withdrawn";
export type DisputeRole = "customer" | "mechanic" | "admin";

/**
 * `disputes.kind` (0097). A `dispute` is the 48-hour "something's wrong with
 * the job" case (or a mechanic's issue on an active job). A `warranty` claim is
 * the customer's claim under the 12-month / 12,000-mile warranty (Task 89): the
 * same thread, evidence and escalation, but no refund ask, and the booking's
 * status is left alone.
 */
export type DisputeKind = "dispute" | "warranty";

export function disputeKindOf(value: unknown): DisputeKind {
  return value === "warranty" ? "warranty" : "dispute";
}

/** "Dispute" / "Warranty claim", for headings and list rows. */
export const DISPUTE_KIND_LABELS: Record<DisputeKind, string> = {
  dispute: "Dispute",
  warranty: "Warranty claim",
};

// Reason categories the opener picks from, by who's opening.
export const CUSTOMER_REASONS = [
  { value: "workmanship", label: "Workmanship" },
  { value: "parts_cost", label: "Parts cost" },
  { value: "price", label: "Price" },
  { value: "conduct", label: "Mechanic conduct" },
  { value: "damage", label: "Damage" },
  { value: "other", label: "Other" },
] as const;

export const MECHANIC_REASONS = [
  // Value kept (it is stored on existing rows); relabelled when the customer
  // signature was removed in Task 36.
  { value: "refused_signoff", label: "Customer disputes that the work was done" },
  { value: "abusive", label: "Customer abusive" },
  { value: "scope", label: "Disputed scope of work" },
  { value: "other", label: "Other" },
] as const;

/** What a customer picks from on a warranty claim (Task 89). */
export const WARRANTY_REASONS = [
  { value: "part_failed", label: "A part has failed" },
  { value: "fault_returned", label: "The original fault has come back" },
  { value: "workmanship", label: "Workmanship" },
  { value: "other", label: "Other" },
] as const;

export const REASON_LABELS: Record<string, string> = Object.fromEntries(
  [...CUSTOMER_REASONS, ...MECHANIC_REASONS, ...WARRANTY_REASONS].map((r) => [r.value, r.label]),
);

export function reasonsFor(role: "customer" | "mechanic", kind: DisputeKind = "dispute") {
  if (kind === "warranty") return WARRANTY_REASONS;
  return role === "customer" ? CUSTOMER_REASONS : MECHANIC_REASONS;
}

export function isValidReason(role: "customer" | "mechanic", value: string, kind: DisputeKind = "dispute"): boolean {
  return reasonsFor(role, kind).some((r) => r.value === value);
}

// ---------------------------------------------------------------------------
// Windows: 48 hours for a dispute, 12 months / 12,000 miles for the warranty.
// ---------------------------------------------------------------------------

/** A customer can raise a dispute for this long after completion. */
export const CUSTOMER_DISPUTE_WINDOW_MS = 48 * 60 * 60 * 1000;

export const WARRANTY_MONTHS = 12;
export const WARRANTY_MILES = 12_000;

/** When the warranty on a job completed at `completedAt` runs out: 12 calendar months on. */
export function warrantyEndsAt(completedAt: string | null | undefined): Date | null {
  const at = completedAt ? new Date(completedAt) : null;
  if (!at || Number.isNaN(at.getTime()) || at.getTime() <= 0) return null;
  const end = new Date(at);
  end.setUTCMonth(end.getUTCMonth() + WARRANTY_MONTHS);
  // 29 Feb + 12 months rolls to 1 Mar; that's the generous reading, and fine.
  return end;
}

/** Inside the 48-hour dispute window. */
export function inDisputeWindow(completedAt: string | null | undefined, now: Date): boolean {
  const ms = completedAt ? new Date(completedAt).getTime() : 0;
  return Number.isFinite(ms) && ms > 0 && now.getTime() - ms <= CUSTOMER_DISPUTE_WINDOW_MS;
}

/** Inside the 12-month warranty window. */
export function inWarrantyWindow(completedAt: string | null | undefined, now: Date): boolean {
  const end = warrantyEndsAt(completedAt);
  return !!end && now.getTime() <= end.getTime();
}

/**
 * Miles the car has done since the repair, when both readings are known. Null
 * when the mechanic didn't record one on the job (bookings.mileage, 0059).
 */
export function milesSinceRepair(atRepair: number | null | undefined, atClaim: number | null | undefined): number | null {
  if (atRepair == null || atClaim == null) return null;
  return atClaim - atRepair;
}

// Customer's refund ask at open time.
export type RefundRequestKind = "full" | "partial" | "none";

export const DISPUTE_STATUS_LABELS: Record<DisputeStatus, string> = {
  opened: "Opened",
  responded: "Responded",
  escalated: "Escalated to BMT",
  resolved: "Resolved",
  withdrawn: "Withdrawn",
};

// Tailwind pill tones per status (matches the app's amber/green/grey palette).
export const DISPUTE_STATUS_TONES: Record<DisputeStatus, string> = {
  opened: "bg-amber-50 text-amber-800",
  responded: "bg-blue-50 text-brand-blue",
  escalated: "bg-red-50 text-red-600",
  resolved: "bg-green-50 text-success",
  withdrawn: "bg-surface text-text-muted",
};

export type ResolutionKind =
  | "full_refund"
  | "partial_refund"
  | "no_refund"
  | "credit"
  | "in_mechanic_favour"
  | "withdrawn"
  // Warranty claims (0097).
  | "repair_arranged"
  | "not_covered";

export const RESOLUTION_LABELS: Record<ResolutionKind, string> = {
  full_refund: "Full refund",
  partial_refund: "Partial refund",
  no_refund: "No refund",
  credit: "Compensation credit",
  in_mechanic_favour: "Found in mechanic's favour",
  withdrawn: "Withdrawn by opener",
  repair_arranged: "Put right under warranty",
  not_covered: "Not covered by the warranty",
};

/** The outcomes the admin can pick, by kind. Refunds stay possible on a claim. */
export const RESOLUTION_OPTIONS: Record<DisputeKind, readonly ResolutionKind[]> = {
  dispute: ["full_refund", "partial_refund", "no_refund", "in_mechanic_favour"],
  warranty: ["repair_arranged", "not_covered", "partial_refund", "full_refund"],
};

export const MIN_DESCRIPTION_CHARS = 30;
export const MAX_DISPUTE_PHOTOS = 6;

// Hours after the other party responds before the dispute auto-escalates to admin.
export const ESCALATION_HOURS = 48;

/**
 * What a resolved dispute means for the mechanic's money, in one sentence — the
 * line in their "dispute resolved" email, and `payoutLine` on the mechanic app's
 * dispute screen, so the two can't disagree.
 */
export function mechanicPayoutLine(refundPence: number): string {
  return refundPence > 0
    ? `A refund of ${formatPrice(refundPence)} was issued to the customer. It's been deducted from your balance and will come off your next payout.`
    : "Your payout for this job is unaffected.";
}
