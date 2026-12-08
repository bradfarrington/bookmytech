-- ---------------------------------------------------------------------------
-- 0097 — Warranty claims (Task 89, 2026-12-08)
--
-- Gareth: a customer can't raise anything in the app once the 48-hour dispute
-- window has closed, though every page promises a 12-month / 12,000-mile
-- warranty. Brad, 2026-12-08: keep the 48-hour dispute as it is, and add a
-- WARRANTY CLAIM the customer can make for 12 months after the job. It rides
-- the same machinery as a dispute (the `disputes` row, the three-party thread,
-- photos, the 48-hour escalation to Book My Tech, admin decides), so it is a
-- dispute with a `kind`, not a new table.
--
--   1. disputes.kind — 'dispute' (every existing row) or 'warranty'.
--   2. disputes.mileage / fault_noticed_on — what the terms ask a claim for
--      ("date the issue occurred"), and the reading the 12,000 miles are
--      checked against bookings.mileage (0059) with.
--   3. One of EACH kind per booking, instead of one row per booking. A job
--      disputed in its first 48 hours can still have a warranty claim later.
--   4. Two outcomes that fit a warranty claim better than "No refund":
--      repair_arranged ("Put right under warranty") and not_covered.
--
-- A warranty claim does NOT move the booking's status. A dispute flips the job
-- to `disputed`; a claim months later leaves it `completed`.
--
-- ⚠️ SCHEMA CHANGE: three new columns on `disputes`, which the customer and
-- mechanic apps read directly. Both apps regenerate types (`npm run db:types`).
-- A booking can now have TWO `disputes` rows, so `.eq('booking_id').maybeSingle()`
-- in an app finds none once it has both: the apps filter on `kind`.
--
-- Apply BEFORE deploying the website: the code writes `kind`.
-- Idempotent: safe to re-run.
-- ---------------------------------------------------------------------------

begin;

alter table public.disputes
  add column if not exists kind text not null default 'dispute',
  add column if not exists mileage integer,
  add column if not exists fault_noticed_on date;

alter table public.disputes drop constraint if exists disputes_kind_check;
alter table public.disputes
  add constraint disputes_kind_check check (kind in ('dispute', 'warranty'));

alter table public.disputes drop constraint if exists disputes_mileage_range;
alter table public.disputes
  add constraint disputes_mileage_range
  check (mileage is null or (mileage >= 0 and mileage <= 1500000));

comment on column public.disputes.kind is
  'dispute: raised within 48 hours of completion (customer) or on an active job (mechanic). warranty: a customer''s claim under the 12-month / 12,000-mile warranty (0097).';
comment on column public.disputes.mileage is
  'Warranty claims: the vehicle''s mileage when the claim was made, as the customer gave it. Compared with bookings.mileage for the 12,000-mile limit.';
comment on column public.disputes.fault_noticed_on is
  'Warranty claims: the day the customer noticed the fault.';

-- One of each kind per booking (was one per booking).
drop index if exists public.disputes_booking_key;
create unique index if not exists disputes_booking_kind_key on public.disputes (booking_id, kind);

-- 0025 declared the resolution check inline, so Postgres named it. Drop
-- whichever check constrains `resolution` rather than trusting the name.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.disputes'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%resolution%in_mechanic_favour%'
  loop
    execute format('alter table public.disputes drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.disputes
  add constraint disputes_resolution_check
  check (resolution in (
    'full_refund', 'partial_refund', 'no_refund',
    'credit', 'in_mechanic_favour', 'withdrawn',
    'repair_arranged', 'not_covered'
  ));

commit;
