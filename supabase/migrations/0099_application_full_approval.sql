-- ---------------------------------------------------------------------------
-- 0099 — Who fully approved a mechanic after a grace approval (Task 07, 2027-01-01)
--
-- An admin can now turn "approved with 28-day grace" into a full approval. That
-- is a second decision, so it gets its own columns: reviewed_at / reviewed_by
-- keep saying who gave the grace approval.
--
-- Both null = never fully approved by hand (a plain approval, still on grace,
-- or the daily cron cleared the grace once every document was on file).
--
-- SCHEMA CHANGE: two nullable columns on `mechanic_applications`. Additive.
-- Neither app reads them. Idempotent: safe to re-run.
-- ---------------------------------------------------------------------------

begin;

alter table public.mechanic_applications
  add column if not exists fully_approved_at timestamptz,
  add column if not exists fully_approved_by uuid references public.profiles(id);

comment on column public.mechanic_applications.fully_approved_at is
  'Task 07: when an admin turned a grace approval into a full one. reviewed_at keeps the grace decision.';
comment on column public.mechanic_applications.fully_approved_by is
  'Task 07: the admin who did it. reviewed_by keeps who gave the grace approval.';

commit;
