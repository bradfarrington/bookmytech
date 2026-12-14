// SMS credit top-up packages — the single source of truth for resale pricing
// (the agency billing the Book My Tech owner via GoCardless). The browser only
// names which package it wants; the price is read authoritatively from here in
// the createCheckout server action, and again from the GoCardless payment
// metadata in the webhook. Edit pricing here.
//
// 10p / credit.
export interface CreditPackage {
  credits: number;
  pricePence: number;
  /** Marks the visually-highlighted card in the panel. */
  popular?: boolean;
}

// Smallest top-up is 1,000 credits (£100): Brad, 2026-12-14.
export const CREDIT_PACKAGES: readonly CreditPackage[] = [
  { credits: 1000, pricePence: 10000, popular: true },
  { credits: 2500, pricePence: 25000 },
  { credits: 5000, pricePence: 50000 },
];

/**
 * The admin is emailed once when the balance drops to this or below, and the
 * SMS panel shows it as low. 100 gives a few days' notice at a 1,000-credit
 * top-up (Brad, 2026-12-14; was 10).
 */
export const LOW_CREDIT_THRESHOLD = 100;

export function findPackage(credits: number): CreditPackage | undefined {
  return CREDIT_PACKAGES.find((p) => p.credits === credits);
}

/**
 * Stamped on every GoCardless payment this site creates (`metadata.site`). The
 * GoCardless account is the agency's, shared with its other systems, and every
 * webhook endpoint receives every event, so the webhook credits only payments
 * carrying this.
 */
export const GOCARDLESS_SITE_TAG = "bookmytech";
