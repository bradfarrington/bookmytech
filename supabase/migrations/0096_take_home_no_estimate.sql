-- ---------------------------------------------------------------------------
-- 0096 — No estimated card fee in the mechanic's take-home (2026-12-03)
--
-- 0095 took an ESTIMATED Stripe card fee (1.5% + 20p) off the mechanic's pay
-- until the card was charged, then the real one. Gareth didn't like the two
-- figures not matching (a premium, business or foreign card costs more than
-- the estimate; Stripe's test card is a US card at about 3.15% + 20p). Brad,
-- 2026-12-03: hide the estimate. Until the card is charged the take-home is
-- the share BEFORE the card fee, and the screens say the fee comes off when
-- the customer pays; once charged it is the share less Stripe's real fee.
--
-- Postgres can't change a generated column's expression in place on every
-- version we run, so the column is dropped and added again (same name and
-- type; nothing else depends on it).
--
-- ⚠️ SCHEMA CHANGE (semantics only, same column and type): no app types change.
-- Idempotent: safe to re-run.
-- ---------------------------------------------------------------------------

begin;

alter table public.bookings drop column if exists mechanic_take_home_pence;

alter table public.bookings
  add column mechanic_take_home_pence integer generated always as (
    greatest(0, coalesce(mechanic_payout_pence, 0) - coalesce(stripe_fee_pence, 0))
  ) stored;

comment on column public.bookings.mechanic_take_home_pence is
  'What reaches the mechanic: mechanic_payout_pence less stripe_fee_pence. Before the card is charged there is no fee yet, so it is the share before the card fee (no estimate, 0096).';

commit;
