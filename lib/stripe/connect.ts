import "server-only";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe/server";
import { siteUrl } from "@/lib/utils";

// Stripe Connect helpers (Task 08 Stage 3; reworked in Task 88). Since Task 88
// the MECHANIC is the merchant: every customer payment is a direct charge on
// their own connected account, and Book My Tech takes its commission as an
// application fee. These helpers create/refresh the account and the
// Stripe-hosted onboarding link.

/** Capability flags we mirror onto the mechanics row. */
export interface StripeAccountFlags {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  // We treat onboarding as "complete" once Stripe can pay the mechanic out.
  onboardingComplete: boolean;
}

export function accountFlags(account: Stripe.Account): StripeAccountFlags {
  const chargesEnabled = Boolean(account.charges_enabled);
  const payoutsEnabled = Boolean(account.payouts_enabled);
  return {
    chargesEnabled,
    payoutsEnabled,
    // Task 88: jobs are charged on the mechanic's own account, so setup is only
    // complete once it can take card payments as well as pay out.
    onboardingComplete: Boolean(account.details_submitted) && payoutsEnabled && chargesEnabled,
  };
}

/**
 * Create a GB Express connected account for a mechanic. Caller persists the
 * returned id onto mechanics.stripe_account_id.
 */
export async function createConnectedAccount(email?: string | null): Promise<string> {
  // Task 88, proved in Stripe test mode: an Express-dashboard account where
  // the MECHANIC pays Stripe's fees. Stripe only allows that with Stripe
  // carrying loss liability (`losses.payments = "stripe"`), so a mechanic's
  // negative balance is between them and Stripe, not Book My Tech.
  // `card_payments` is what direct charges need; `transfers` stays for the
  // occasional top-up (BMT-funded discount or credit beyond BMT's share).
  const account = await stripe.accounts.create({
    country: "GB",
    email: email ?? undefined,
    business_type: "individual",
    controller: {
      stripe_dashboard: { type: "express" },
      fees: { payer: "account" },
      losses: { payments: "stripe" },
      requirement_collection: "stripe",
    },
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
    business_profile: {
      // 7538: automotive service shops.
      mcc: "7538",
      product_description: "Mobile mechanic services, booked through Book My Tech",
    },
  });
  return account.id;
}

/**
 * A fresh Stripe-hosted onboarding link. These are single-use and short-lived,
 * so we mint a new one each time the mechanic starts/continues onboarding.
 * `refresh_url` is hit when the link expires; `return_url` when they finish.
 *
 * Both default to the web onboarding page. The mechanic app passes its own
 * (lib/mechanics/mobile-return.ts) — Stripe only accepts https here, so that is
 * a page of ours which bounces to the app's scheme.
 */
export async function createOnboardingLink(
  accountId: string,
  urls?: { returnUrl: string; refreshUrl: string },
): Promise<string> {
  const base = `${siteUrl()}/mechanic/onboarding/stripe`;
  const link = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: urls?.refreshUrl ?? `${base}?refresh=1`,
    return_url: urls?.returnUrl ?? `${base}?return=1`,
    type: "account_onboarding",
  });
  return link.url;
}

/** Fetch the live account so we can re-sync capability flags. */
export async function retrieveAccount(accountId: string): Promise<Stripe.Account> {
  return stripe.accounts.retrieve(accountId);
}

/**
 * A single-use link into the mechanic's Stripe Express dashboard, where the
 * bank account is changed and every transfer is itemised (Task 70).
 *
 * The mechanic app opens it in the in-app browser, the same as onboarding.
 * Stripe refuses this on an account that hasn't finished onboarding, so the
 * caller checks `stripe_payouts_enabled` first and says something readable.
 */
export async function createDashboardLink(accountId: string): Promise<string> {
  const link = await stripe.accounts.createLoginLink(accountId);
  return link.url;
}

/** Bank name and last four of the account Stripe pays out to. Nothing else. */
export interface ExternalBankAccount {
  bankName: string | null;
  last4: string | null;
}

/**
 * The connected account's default payout bank account, or null when they have
 * not added one yet. Deliberately narrow: the app shows "Barclays ••••4831" to
 * confirm where the money lands, and Stripe's own dashboard owns everything
 * else about it.
 */
export async function primaryExternalAccount(
  accountId: string,
): Promise<ExternalBankAccount | null> {
  const { data } = await stripe.accounts.listExternalAccounts(accountId, {
    object: "bank_account",
    limit: 10,
  });
  const accounts = data.filter(
    (a): a is Stripe.BankAccount => a.object === "bank_account",
  );
  const chosen = accounts.find((a) => a.default_for_currency) ?? accounts[0];
  if (!chosen) return null;
  return { bankName: chosen.bank_name ?? null, last4: chosen.last4 ?? null };
}

/**
 * One transfer by id. The mechanic app's payout list reads transfers by the ids
 * the ledger recorded rather than listing by destination, so a replaced Connect
 * account doesn't hide what was sent to the old one (Task 70).
 */
export async function retrieveTransfer(transferId: string): Promise<Stripe.Transfer> {
  return stripe.transfers.retrieve(transferId);
}
