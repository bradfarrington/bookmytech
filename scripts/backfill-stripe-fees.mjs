// Fill bookings.stripe_fee_pence (migration 0095) from Stripe for jobs already
// charged on a mechanic's own account whose fee wasn't recorded: jobs charged
// before 0095, or where Stripe couldn't give the fee at the time. Once it's
// filled, mechanic_take_home_pence takes the real fee off (before, it's the
// share before the card fee: there's no estimate since 0096).
// Only bookings.stripe_fee_pence is written; the mechanic's ledger is not touched.
// Reads Stripe only. Service-role; bypasses RLS.
//   node scripts/backfill-stripe-fees.mjs          → dry run (report only)
//   node scripts/backfill-stripe-fees.mjs --write  → write the fees
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

const WRITE = process.argv.includes("--write");
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

/** Stripe's processing fee on one PaymentIntent's charge, or null if it hasn't been charged. */
async function feeOf(intentId, account) {
  const intent = await stripe.paymentIntents.retrieve(
    intentId,
    { expand: ["latest_charge.balance_transaction"] },
    { stripeAccount: account },
  );
  const bt = intent.latest_charge?.balance_transaction;
  if (intent.status !== "succeeded" || !bt || typeof bt === "string") return null;
  return bt.fee_details.filter((f) => f.type === "stripe_fee").reduce((sum, f) => sum + f.amount, 0);
}

const { data: bookings, error } = await admin
  .from("bookings")
  .select("id, job_number, status, stripe_payment_intent_id, stripe_account_id")
  .in("status", ["completed", "cancelled"])
  .not("stripe_account_id", "is", null)
  .is("stripe_fee_pence", null);
if (error) throw error;

for (const b of bookings) {
  const { data: quotes } = await admin
    .from("job_quotes")
    .select("stripe_payment_intent_id, stripe_account_id, captured_at")
    .eq("booking_id", b.id)
    .not("captured_at", "is", null);
  const intents = [
    b.stripe_payment_intent_id,
    ...(quotes ?? []).filter((q) => q.stripe_account_id === b.stripe_account_id).map((q) => q.stripe_payment_intent_id),
  ].filter(Boolean);
  let total = 0;
  let charged = false;
  for (const id of intents) {
    const fee = await feeOf(id, b.stripe_account_id).catch((err) => {
      console.error(`  job ${b.job_number}: couldn't read ${id}: ${err.message}`);
      return null;
    });
    if (fee != null) {
      total += fee;
      charged = true;
    }
  }
  if (!charged) {
    console.log(`job ${b.job_number} (${b.status}): nothing charged, skipped`);
    continue;
  }
  console.log(`job ${b.job_number} (${b.status}): Stripe fee £${(total / 100).toFixed(2)}${WRITE ? "" : " (dry run)"}`);
  if (WRITE) {
    const { error: upd } = await admin.from("bookings").update({ stripe_fee_pence: total }).eq("id", b.id);
    if (upd) console.error(`  job ${b.job_number}: write failed: ${upd.message}`);
  }
}
