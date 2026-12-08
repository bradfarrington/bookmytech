-- ---------------------------------------------------------------------------
-- 0098 — A repeat customer's chosen mechanic gets the job first (Task 90, 2026-12-08)
--
-- Brad, 2026-12-08: a repeat customer can offer a booking to one of their
-- previous mechanics. The offer goes to that mechanic ONLY. If they decline,
-- or don't answer within 2 hours, it goes to every eligible mechanic as usual.
--
-- `bookings.preferred_mechanic_id` (0023) already says who. Before this, the
-- job went to them alone only while they happened to be online, with no time
-- limit; a decline left it stuck until the admin noticed. These two columns
-- make the reservation a thing with an end:
--
--   preferred_offer_until — when the reservation ends: 2 hours from booking,
--     but never later than 2 hours before the slot (lib/dispatch/preferred-window.ts).
--     Null = no reservation was ever made.
--   preferred_released_at — when it ended without the mechanic accepting
--     (declined, no answer, couldn't take jobs). From then on the booking is
--     offered to everyone; the chosen mechanic's own offer stays live.
--
-- ⚠️ SCHEMA CHANGE: two nullable columns on `bookings`, which both apps read
-- directly. Additive. Both apps regenerate types (`npm run db:types`).
-- Idempotent: safe to re-run.
-- ---------------------------------------------------------------------------

begin;

alter table public.bookings
  add column if not exists preferred_offer_until timestamptz,
  add column if not exists preferred_released_at timestamptz;

comment on column public.bookings.preferred_offer_until is
  'Task 90: the job is offered to preferred_mechanic_id alone until this time. Null = never reserved.';
comment on column public.bookings.preferred_released_at is
  'Task 90: when the reservation ended without the preferred mechanic accepting; the job then went to every eligible mechanic.';

-- The 5-minute sweep looks for reservations that have run out.
create index if not exists bookings_preferred_reservation_idx
  on public.bookings (preferred_offer_until)
  where preferred_offer_until is not null and preferred_released_at is null;

commit;
