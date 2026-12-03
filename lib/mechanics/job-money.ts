// The money on a mechanic's job screen — one sum for the website's job page
// (app/(mechanic)/mechanic/(shell)/jobs/[id]/page.tsx) and the mechanic app
// (GET /api/mobile/v1/mechanic/bookings/[id]/job, Task 67), so neither has a
// copy of the commission or parts rules to drift.
//
// Commission is on what the customer actually pays: the total less any promo
// discount and account credit (Brad, 2026-12-02), so the mechanic shares in a
// discount. Sourcing never changes it. A part the platform sources ('bmt') is
// money the platform keeps, so it comes off the mechanic's take-home; a part
// the mechanic sources ('self') stays in it. See app/actions/booking-parts.ts
// for the owner decision.

export interface JobMoneyBooking {
  total_pence: number | null;
  commission_rate: number | null;
  platform_fee_pence?: number | null;
  credit_applied_pence?: number | null;
  discount_pence?: number | null;
  /** Stripe's real card fee, once charged (0095). */
  stripe_fee_pence?: number | null;
}

export interface JobMoneyPart {
  total_pence: number | null;
  sourcing: string | null;
}

export interface JobMoney {
  /**
   * What the customer pays: total − promo discount − account credit. The same
   * figure as `chargePence` (since 2026-12-02; it was the full total before,
   * which made the fee and take-home below look as if they didn't add up).
   */
  customerPaysPence: number;
  /** What "Complete job & charge" captures: total − account credit − promo discount. */
  chargePence: number;
  /** ADDITIVE (2026-12-02): the job's full price, before discount and credit. */
  totalPence: number;
  /** ADDITIVE (2026-12-02): the promo-code discount. */
  discountPence: number;
  /** ADDITIVE (2026-12-02): the account credit used. */
  creditPence: number;
  /** Σ of the parts Book My Tech is sourcing. */
  bmtPartsPence: number;
  /** Book My Tech's commission: commissionRate of what the customer pays. */
  platformFeePence: number;
  commissionRate: number;
  /** ADDITIVE (2026-12-02): the mechanic's share before Stripe's card fee: what the customer pays, less the fee and BMT-sourced parts. */
  sharePence: number;
  /**
   * ADDITIVE (2026-12-02): Stripe's real card fee, which comes off the
   * mechanic's side (Task 88 direct charges). 0 until the card is charged:
   * since 2026-12-03 there is no estimate (it was 1.5% + 20p before).
   */
  cardFeePence: number;
  /**
   * ADDITIVE (2026-12-02): true until the card is charged and the real fee is
   * known. The name is kept for the shipped app; since 2026-12-03 it means
   * "not charged yet", and `cardFeePence` is 0 while it is true.
   */
  cardFeeEstimated: boolean;
  /**
   * What reaches the mechanic's bank: `sharePence` less Stripe's real card fee
   * once the card is charged; until then, `sharePence` (before the card fee).
   */
  payoutPence: number;
}

export const DEFAULT_COMMISSION_RATE = 0.15;

export function jobMoney(booking: JobMoneyBooking, parts: readonly JobMoneyPart[]): JobMoney {
  const total = booking.total_pence ?? 0;
  const commissionRate = booking.commission_rate ?? DEFAULT_COMMISSION_RATE;
  const discountPence = Math.max(0, booking.discount_pence ?? 0);
  const creditPence = Math.max(0, booking.credit_applied_pence ?? 0);
  const chargePence = Math.max(0, total - discountPence - creditPence);
  const bmtPartsPence = parts
    .filter((p) => p.sourcing === "bmt")
    .reduce((sum, p) => sum + (p.total_pence ?? 0), 0);
  // The stored fee is already on the charge (create-booking, revisions); the
  // fallback works it out for a row written before it was stored.
  const platformFeePence = booking.platform_fee_pence ?? Math.round(chargePence * commissionRate);
  const sharePence = Math.max(0, chargePence - platformFeePence - bmtPartsPence);
  const realCardFee = booking.stripe_fee_pence ?? null;
  const cardFeePence = realCardFee ?? 0;
  return {
    customerPaysPence: chargePence,
    chargePence,
    totalPence: total,
    discountPence,
    creditPence,
    bmtPartsPence,
    platformFeePence,
    commissionRate,
    sharePence,
    cardFeePence,
    cardFeeEstimated: realCardFee == null,
    payoutPence: Math.max(0, sharePence - cardFeePence),
  };
}
