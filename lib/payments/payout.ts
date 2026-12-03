import "server-only";

import { payoutTitle } from "@/lib/inbox/mechanic-events";
import { pushMechanicUpdate } from "@/lib/push/mechanic-updates";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { allocateTransfers, nettedPayout } from "@/lib/earnings";
import { mechanicBalancePence, recordEarning, recordPayout } from "@/lib/mechanics/balance";
import { formatPrice } from "@/lib/utils";

// Pay the mechanic their share of money captured on a booking (Task 37 —
// extracted from completeAndCharge, which now calls it, so the on-site fee
// and the customer-cancellation fee are paid out by the SAME code as a
// completed job).
//
// 1) Record the gross earning — their share regardless of whether cash moves.
// 2) Net it against any debt (a refund BMT fronted on an earlier job):
//    transfer only the surplus, withhold the rest.
// 3) One Stripe transfer per captured charge, each sourced from that charge
//    (`source_transaction`) so the payout releases as the funds settle and
//    can never exceed what that charge captured. With nothing captured (a
//    booking credit covered) one unsourced transfer draws on the platform
//    balance, which funded the credit.
// 4) A failed transfer is NON-fatal — the money is already captured — so it is
//    logged for reconciliation and the earning leaves the balance positive.

export interface CapturedCharge {
  id: string;
  capturedPence: number;
}

export interface PayoutArgs {
  admin: ReturnType<typeof createAdminClient>;
  stripe: Stripe | null;
  bookingId: string;
  mechanicId: string;
  /** The mechanic's gross share of what was charged. */
  grossPence: number;
  /** The charges the money came from; empty when nothing was captured. */
  charges: readonly CapturedCharge[];
  /** Ledger / timeline wording, e.g. "Job 00123 payout" or "Job 00123 on-site diagnostic fee". */
  description: string;
  actorId: string | null;
  actorRole: "mechanic" | "customer" | "admin" | "system";
}

export async function payoutToMechanic(args: PayoutArgs): Promise<{ transferredPence: number }> {
  const { admin, stripe, bookingId, mechanicId, grossPence, charges, description, actorId, actorRole } = args;
  if (grossPence <= 0) return { transferredPence: 0 };

  const { data: mechanicRow } = await admin.from("mechanics").select("stripe_account_id").eq("id", mechanicId).maybeSingle();
  const account = (mechanicRow as { stripe_account_id: string | null } | null)?.stripe_account_id ?? null;

  const priorBalance = await mechanicBalancePence(admin, mechanicId);
  await recordEarning(admin, mechanicId, bookingId, grossPence, description);
  const { transferPence, recoveredPence } = nettedPayout(priorBalance, grossPence);

  let transferred = 0;
  if (transferPence > 0 && stripe && account) {
    try {
      const plan =
        charges.length > 0
          ? allocateTransfers(charges, transferPence).allocations.map((a) => ({ pence: a.pence, chargeId: a.id as string | null }))
          : [{ pence: transferPence, chargeId: null as string | null }];
      for (const leg of plan) {
        if (leg.pence <= 0) continue;
        const transfer = await stripe.transfers.create({
          amount: leg.pence,
          currency: "gbp",
          destination: account,
          ...(leg.chargeId ? { source_transaction: leg.chargeId } : {}),
          transfer_group: bookingId,
          metadata: { booking_id: bookingId, mechanic_id: mechanicId },
        });
        transferred += leg.pence;
        await recordPayout(admin, mechanicId, bookingId, leg.pence, transfer.id, description);
        await admin.from("booking_events").insert({
          booking_id: bookingId,
          event_type: "payout_transferred",
          actor_id: actorId,
          actor_role: actorRole,
          payload: {
            amount_pence: leg.pence,
            gross_payout_pence: grossPence,
            recovered_pence: recoveredPence,
            transfer_id: transfer.id,
            source_charge: leg.chargeId,
            description,
          },
        });
      }
      if (transferred < transferPence) {
        await admin.from("booking_events").insert({
          booking_id: bookingId,
          event_type: "note",
          actor_role: "system",
          payload: {
            note: `Payout short by ${formatPrice(transferPence - transferred)}: less was captured than the payout needs.`,
            amount_pence: transferPence - transferred,
          },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "transfer failed";
      console.error("Mechanic payout transfer failed for booking", bookingId, message);
      await admin.from("booking_events").insert({
        booking_id: bookingId,
        event_type: "note",
        actor_id: actorId,
        actor_role: actorRole,
        payload: { note: `Payout transfer failed: ${message}`, amount_pence: transferPence },
      });
    }
  }

  if (recoveredPence > 0 && (transferPence === 0 || (stripe && account))) {
    await admin.from("booking_events").insert({
      booking_id: bookingId,
      event_type: "note",
      actor_role: "system",
      reason: `Withheld ${formatPrice(recoveredPence)} from this payout to recover the mechanic's outstanding balance.`,
      payload: { recovered_pence: recoveredPence, gross_payout_pence: grossPence, transferred_pence: transferPence },
    });
  }
  // One push per payout, for what actually reached them (Task 69) — the same
  // words their Inbox shows for the ledger row.
  if (transferred > 0) {
    pushMechanicUpdate(mechanicId, { title: payoutTitle(transferred), body: description }, { type: "earnings" });
  }

  return { transferredPence: transferred };
}

export interface DirectPayoutArgs {
  admin: ReturnType<typeof createAdminClient>;
  stripe: Stripe | null;
  bookingId: string;
  mechanicId: string;
  /** The mechanic's connected account the charge was made on. */
  account: string;
  /** The mechanic's gross share of the job. */
  grossPence: number;
  /** What actually reached them: gross less any debt recovered through the fee. */
  mechanicNetPence: number;
  recoveredPence: number;
  /** BMT-funded discount/credit beyond BMT's share, transferred to them. */
  topUpPence: number;
  /** The charges just taken on the mechanic's account, to read Stripe's card fee from. */
  chargeIds: string[];
  description: string;
  actorId: string | null;
  actorRole: "mechanic" | "customer" | "admin" | "system";
}

/**
 * Record a job paid by a DIRECT CHARGE (Task 88). The money is already in the
 * mechanic's own Stripe account (captured there, Book My Tech's share taken
 * as the application fee), so nothing is transferred except a top-up when
 * BMT-funded discount or credit exceeded BMT's share. The ledger reads as
 * before: the gross earned, and what was paid (directly, plus any top-up).
 */
export async function settleDirectPayout(args: DirectPayoutArgs): Promise<{ cardFeePence: number | null }> {
  const { admin, stripe, bookingId, mechanicId, account, grossPence, mechanicNetPence, recoveredPence, topUpPence, chargeIds, description, actorId, actorRole } = args;
  if (grossPence <= 0) return { cardFeePence: null };

  // Stripe's card fee comes off the mechanic's side (direct charges). Read the
  // real figure and keep it on the booking, so every screen's take-home
  // (bookings.mechanic_take_home_pence, 0095) matches what reaches their bank.
  // Unreadable (Stripe down, balance not settled yet) → left null and the
  // screens show pay before the card fee; scripts/backfill-stripe-fees.mjs
  // fills it later.
  const cardFeePence = stripe ? await stripeCardFeesPence(stripe, account, chargeIds) : null;
  const fee = cardFeePence ?? 0;
  if (cardFeePence != null) {
    const { data: row } = await admin.from("bookings").select("stripe_fee_pence").eq("id", bookingId).maybeSingle();
    const { error } = await admin
      .from("bookings")
      .update({ stripe_fee_pence: (row?.stripe_fee_pence ?? 0) + cardFeePence })
      .eq("id", bookingId);
    if (error) console.error("Couldn't record the Stripe fee for booking", bookingId, error.message);
  }
  const feeNote = fee > 0 ? ` (after ${formatPrice(fee)} Stripe card fee)` : "";

  // The ledger records what reached them: the share less the card fee.
  await recordEarning(admin, mechanicId, bookingId, grossPence - fee, `${description}${feeNote}`);

  let topUpTransfer: string | null = null;
  if (topUpPence > 0 && stripe) {
    try {
      const transfer = await stripe.transfers.create({
        amount: topUpPence,
        currency: "gbp",
        destination: account,
        transfer_group: bookingId,
        description: "Book My Tech-funded discount or credit on this job",
        metadata: { booking_id: bookingId, mechanic_id: mechanicId, kind: "top_up" },
      });
      topUpTransfer = transfer.id;
    } catch (err) {
      console.error("Top-up transfer failed for booking", bookingId, err);
      await admin.from("booking_events").insert({
        booking_id: bookingId,
        event_type: "note",
        actor_role: "system",
        payload: { note: `Top-up transfer of ${formatPrice(topUpPence)} failed: retry from Stripe.`, amount_pence: topUpPence },
      });
    }
  }
  const paidDirect = Math.max(0, mechanicNetPence - topUpPence - fee);
  if (paidDirect > 0) await recordPayout(admin, mechanicId, bookingId, paidDirect, null, `${description} (paid into your Stripe account)`);
  if (topUpTransfer) await recordPayout(admin, mechanicId, bookingId, topUpPence, topUpTransfer, `${description} (top-up from Book My Tech)`);

  await admin.from("booking_events").insert({
    booking_id: bookingId,
    event_type: "payout_transferred",
    actor_id: actorId,
    actor_role: actorRole,
    payload: {
      amount_pence: mechanicNetPence,
      gross_payout_pence: grossPence,
      recovered_pence: recoveredPence,
      direct_charge: true,
      stripe_account_id: account,
      ...(cardFeePence != null ? { stripe_fee_pence: cardFeePence } : {}),
      ...(topUpTransfer ? { top_up_pence: topUpPence, transfer_id: topUpTransfer } : {}),
      description,
    },
  });
  if (recoveredPence > 0) {
    await admin.from("booking_events").insert({
      booking_id: bookingId,
      event_type: "note",
      actor_role: "system",
      reason: `Took ${formatPrice(recoveredPence)} extra in Book My Tech's fee on this job to recover the mechanic's outstanding balance.`,
      payload: { recovered_pence: recoveredPence, gross_payout_pence: grossPence },
    });
  }
  if (mechanicNetPence - fee > 0) {
    pushMechanicUpdate(mechanicId, { title: payoutTitle(mechanicNetPence - fee), body: description }, { type: "earnings" });
  }
  return { cardFeePence };
}

/**
 * Stripe's processing fee across charges on a mechanic's account, from each
 * charge's balance transaction (its `stripe_fee` line; the application fee is
 * a separate line and not counted). Null if any of them can't be read, so a
 * partial figure never understates it.
 */
export async function stripeCardFeesPence(stripe: Stripe, account: string, chargeIds: string[]): Promise<number | null> {
  if (!chargeIds.length) return null;
  let total = 0;
  for (const id of chargeIds) {
    try {
      const charge = await stripe.charges.retrieve(id, { expand: ["balance_transaction"] }, { stripeAccount: account });
      const bt = charge.balance_transaction;
      if (!bt || typeof bt === "string") return null;
      total += bt.fee_details.filter((f) => f.type === "stripe_fee").reduce((sum, f) => sum + f.amount, 0);
    } catch (err) {
      console.error("Couldn't read the Stripe fee for charge", id, err);
      return null;
    }
  }
  return total;
}

/** Read the charge id a PaymentIntent produced, whichever shape Stripe returned it in. */
export function chargeIdOf(intent: Stripe.PaymentIntent): string | null {
  return typeof intent.latest_charge === "string" ? intent.latest_charge : (intent.latest_charge?.id ?? null);
}

/**
 * How a charge on the mechanic's own account splits (Task 88): what reaches
 * the mechanic (their gross share, less any debt they owe BMT), BMT's
 * application fee (the rest), and a top-up when BMT-funded money means the
 * charge is smaller than the mechanic's share.
 */
export async function directSplit(
  admin: ReturnType<typeof createAdminClient>,
  mechanicId: string,
  chargedPence: number,
  grossPence: number,
): Promise<{ applicationFeePence: number; mechanicNetPence: number; recoveredPence: number; topUpPence: number }> {
  const prior = await mechanicBalancePence(admin, mechanicId);
  const { transferPence, recoveredPence } = nettedPayout(prior, grossPence);
  const bmtShare = chargedPence - transferPence;
  return {
    applicationFeePence: Math.max(0, bmtShare),
    mechanicNetPence: transferPence,
    recoveredPence,
    topUpPence: Math.max(0, -bmtShare),
  };
}
