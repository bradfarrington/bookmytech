-- ---------------------------------------------------------------------------
-- 0095 — The mechanic's take-home, after Stripe's card fee (2026-12-02)
--
-- Under Task 88 the payment is a direct charge on the mechanic's own Stripe
-- account, so Stripe's card fee comes off the mechanic's side. The screens
-- showed `mechanic_payout_pence` (their share before that fee), so what they
-- saw was more than reached their bank (Gareth, job 00139: shown £266.58,
-- received £257.49).
--
--   • stripe_fee_pence: Stripe's processing fee on every charge taken for the
--     booking, read from Stripe's balance transaction when the card is
--     charged (lib/payments/payout.ts → settleDirectPayout). Null until then.
--   • mechanic_take_home_pence: what reaches the mechanic. Their share less
--     the real fee once it is known, or less an ESTIMATE until then: a
--     standard UK card, 1.5% + 20p of what the customer pays (total less
--     discount and credit). Kept in step with `estimateCardFeePence` in
--     lib/earnings.ts; change both together.
--
-- A generated column, so every reader (website, API, the mechanic app's own
-- reads under RLS) gets one figure and none of them copies the sum.
--
-- WHO WRITES WHAT: the server only (service role) writes stripe_fee_pence;
-- Postgres maintains mechanic_take_home_pence.
--
-- ⚠️ SCHEMA CHANGE (additive): both apps regenerate their types
-- (`npm run db:types`). Idempotent: safe to re-run.
-- ---------------------------------------------------------------------------

alter table public.bookings
  add column if not exists stripe_fee_pence integer;

alter table public.bookings
  add column if not exists mechanic_take_home_pence integer generated always as (
    greatest(
      0,
      coalesce(mechanic_payout_pence, 0) - coalesce(
        stripe_fee_pence,
        case
          when coalesce(total_pence, 0) - coalesce(discount_pence, 0) - coalesce(credit_applied_pence, 0) > 0
            then round(
              (coalesce(total_pence, 0) - coalesce(discount_pence, 0) - coalesce(credit_applied_pence, 0)) * 0.015
            )::integer + 20
          else 0
        end
      )
    )
  ) stored;

comment on column public.bookings.stripe_fee_pence is
  'Stripe''s processing fee on the charges taken for this booking (direct charges: paid by the mechanic). Null until charged.';
comment on column public.bookings.mechanic_take_home_pence is
  'What reaches the mechanic: mechanic_payout_pence less stripe_fee_pence, or less an estimated 1.5% + 20p of the charge until it is known.';
