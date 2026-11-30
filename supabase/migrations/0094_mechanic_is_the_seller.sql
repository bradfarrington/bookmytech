-- ---------------------------------------------------------------------------
-- 0094 — The mechanic is the seller (Task 88)
--
-- Payments move from "Book My Tech takes the money and pays the mechanic" to
-- Stripe DIRECT CHARGES on the mechanic's own connected account: the mechanic
-- is the merchant, the customer's statement shows their business name, and
-- Book My Tech takes its commission as an application fee.
--
--   • At booking the card is checked and SAVED (a SetupIntent on the
--     platform), nothing is held: bookings.payment_mode = 'deferred'.
--   • When a mechanic accepts, the hold is placed on THEIR account with the
--     saved card. Where it lives is bookings.stripe_account_id; how it went is
--     bookings.payment_hold_status. The job stays with the mechanic whatever
--     that status is (Brad, 2026-11-30); a status other than 'held' shows the
--     mechanic a warning and asks the customer to approve the payment.
--   • Extra-work quotes and revisions hold on the same account:
--     job_quotes.stripe_account_id.
--
-- payment_hold_status, NOT a new booking status: the status lifecycle is
-- unchanged, so every label both apps render keeps working.
--
-- All new columns are nullable; null on every existing row means "the old
-- model" (a hold on the platform account), which the code still reads.
--
-- WHO WRITES WHAT: the server only (service role). Customers and mechanics
-- read these columns through the existing row policies.
--
-- ⚠️ SCHEMA CHANGE: both apps regenerate their types (`npm run db:types`).
-- Idempotent: safe to re-run.
-- ---------------------------------------------------------------------------

alter table public.bookings
  drop constraint if exists bookings_payment_mode_check;
alter table public.bookings
  add constraint bookings_payment_mode_check
  check (payment_mode in ('preauth', 'free', 'deferred'));

alter table public.bookings
  add column if not exists stripe_setup_intent_id   text,
  add column if not exists stripe_customer_id       text,
  add column if not exists stripe_payment_method_id text,
  add column if not exists stripe_account_id        text,
  add column if not exists payment_hold_status      text,
  add column if not exists payment_hold_error       text,
  add column if not exists payment_hold_updated_at  timestamptz;

alter table public.bookings
  drop constraint if exists bookings_payment_hold_status_check;
alter table public.bookings
  add constraint bookings_payment_hold_status_check
  check (payment_hold_status is null or payment_hold_status in ('held', 'needs_customer', 'failed'));

comment on column public.bookings.stripe_account_id is
  'Task 88: the mechanic''s connected account the hold (stripe_payment_intent_id) lives on. Null = a platform hold (the pre-Task-88 model).';
comment on column public.bookings.payment_hold_status is
  'Task 88: held = the card is authorised on the mechanic''s account; needs_customer = the bank wants the customer to approve it; failed = declined. Null until a mechanic accepts.';

alter table public.job_quotes
  add column if not exists stripe_account_id text;

comment on column public.job_quotes.stripe_account_id is
  'Task 88: the connected account this quote''s hold lives on. Null = a platform hold.';
