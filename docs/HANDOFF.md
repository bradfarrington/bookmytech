# HANDOFF — Claude, read this first

You are working on **Book My Tech**, a UK mobile-mechanic booking platform. This document tells you where the project stands right now and what to work on next.

## Read these in order before doing anything else

1. **`docs/00-working-brief.md`** — the full product spec. The source of truth for what we're building and why.
2. **`docs/01-architecture.md`** — codebase structure, conventions, and what NOT to do.
3. **`docs/02-data-model.md`** — current Supabase schema and patterns.
4. **`docs/03-design-system.md`** — brand tokens, Tailwind v4 setup, component patterns.
5. **The currently active task in `docs/tasks/`** — see "Current task" below.

## Project state

**Stack:** Next.js 16 (App Router, TypeScript, Turbopack) · React 19 · Tailwind v4 (CSS-first `@theme`) · Supabase · Vercel · `@/*` import alias

**What's done:**
- **Foundation complete** (`docs/tasks/00-foundation.md`)
  - Next.js project scaffolded with Tailwind v4, TypeScript, App Router
  - Supabase project provisioned in eu-west-2; three tables (`profiles`, `services`, `bookings`) with RLS
  - Supabase clients wired (`lib/supabase/client.ts`, `lib/supabase/server.ts`)
  - Auth middleware in place (`middleware.ts`) — no login screens yet, just the plumbing
  - Route groups created: `app/(customer)/`, `app/(mechanic)/`, `app/(admin)/`
  - Admin user exists in Supabase (manually promoted via SQL)
  - Repo on GitHub, deployed to Vercel
  - Proposal JSX mockups added to `/proposal/` for reference
- **Task 02 ✅ complete** (`docs/tasks/02-admin-services.md`) — admin auth, admin shell, services CRUD, and an added Stage 4 (settings sub-page + admin-managed categories) all shipped. Landing page's services preview now reads real DB rows. Two RLS gotchas documented in `docs/02-data-model.md`.
  - **Stage 3 — services CRUD + seed**
    - `app/(admin)/admin/(shell)/services/page.tsx` — list page, full-width, server-fetches services + active categories, renders `<ServicesTable />`. Header has "Settings" (gear) and "Add service" buttons.
    - `app/(admin)/admin/(shell)/services/new/page.tsx` + `[id]/edit/page.tsx` — create/edit pages, narrow (`max-w-3xl`), server-fetch categories and pass to the form. Edit page passes all categories (active or not) so the current selection is representable even if its category was later deactivated.
    - `app/(admin)/admin/(shell)/services/_components/service-form.tsx` — controlled client form. Slug field is **hidden**: auto-generated server-side from name on create, never updated on edit (stable references). Category select is the custom primitive driven by the prop.
    - `app/(admin)/admin/(shell)/services/_components/services-table.tsx` — client table. Filters (category, status) use the custom Select. Each row has up/down reorder, edit link, power-icon toggle. `is_active=false` rows render greyed out.
    - `app/actions/services.ts` — 4 actions: `createService`, `updateService` (slug excluded from payload — stable), `setServiceActive` (toggle), `reorderService` (swap display_order with neighbour). All run under the user's session and rely on admin RLS.
    - `lib/utils.ts` — added `parsePrice("£45.99") → 4599` and `slugify("Front Brake Pads") → "front-brake-pads"`. `formatPrice` was already there.
    - `supabase/migrations/0001_seed_services.sql` — idempotent (`on conflict (slug) do nothing`) seed of 10 services with slugs matching the landing-page `SERVICE_META` icon map. Top 6 by `display_order` render with proper icons; remaining 4 use the wrench fallback.
    - `app/(customer)/_components/services-preview.tsx` — `SERVICE_META` extended for the 10 new slugs; `SEED_SERVICES` fallback rewritten to match the top 6 of the seed so a DB read failure still renders sensibly.
    - **Toasts via `sonner`** (~3KB) — `<Toaster richColors position="top-right" closeButton />` mounted in the shell layout. `FlashToast` client component (in `_components/`) reads `?flash=...` after redirects, fires the toast, strips the param.
    - **Custom `Select` primitive** at `components/ui/select.tsx` — replaces native `<select>` everywhere in admin client UI. Generic over value type, click-outside + keyboard nav + basic ARIA. **Project memory saved** at `~/.claude/projects/-Users-bradfarrington-Downloads-bookmytech/memory/select-primitive.md` reminding future Claude sessions to use this primitive, never native `<select>`.
    - **List vs form layout pattern locked in**: list/dashboard pages drop `max-w-*` and fill the panel; form pages keep `max-w-3xl mx-auto`. `components/ui/kpi.tsx` exists as a primitive but isn't currently used (added during a KPI-strip experiment that was reverted by the user — kept for future pages with meaningful stats).
    - **RLS lessons** (now canonicalised in `docs/02-data-model.md` under "RLS patterns to follow"):
      - Pattern #1 — `public.is_admin()` `SECURITY DEFINER` function as the single role check. Use everywhere; never inline `EXISTS (SELECT FROM profiles ...)`.
      - Pattern #2 — any soft-delete (`is_active` toggle) table needs **two** SELECT policies: public sees active, admin sees all. Without the admin one, UPDATEs that flip `is_active = false` fail RLS because the new row state would be invisible to SELECT.
  - **Stage 4 — service settings sub-page + categories CRUD**
    - New table `service_categories` (id, name, slug, description, display_order, is_active, timestamps). Soft-FK from `services.category` to `service_categories.slug` (text column, no FK constraint — lighter migration, integrity enforced in admin UI).
    - `supabase/migrations/0002_service_categories.sql` — table + RLS (following pattern #2) + idempotent seed of the 8 categories matching the static enum slugs.
    - `app/actions/categories.ts` — 5 actions: `createCategory`, `updateCategory`, `setCategoryActive`, `reorderCategory`, `deleteCategory`. Delete is blocked when services reference the category (returns a count-aware friendly error).
    - Settings sub-page at `/admin/services/settings` with a categories panel. Reached via a new "Settings" (gear) button on the services list page. Designed to grow — more settings sections will live here.
    - Full CRUD on categories: list / create / edit / reorder / toggle active / delete. Slug field hidden on the category form same as services.
    - Service form's category dropdown is now DB-driven. Empty state with a deep-link to "create a category first" if no active categories exist.
    - Top-bar breadcrumbs updated with pattern matching for `[id]/edit` routes so dynamic pages get sensible crumbs.
    - `FlashToast` extended with `service-created`, `service-updated`, `category-created`, `category-updated`, `category-deleted`.
    - `lib/services.ts` (Stage 3 home for the static category enum) was deleted entirely once categories went DB-driven.
  - **Stage 1 — auth**
    - `app/(admin)/admin/login/page.tsx` — 50/50 split layout: brand-gradient panel left (watermark favicon top-right at ~6% opacity, marketing tagline bottom), form panel right (centred BMT wordmark above the form). Collapses to a stacked layout below `md:` with a small centred favicon in the banner.
    - `app/(admin)/admin/login/_components/login-form.tsx` — client form using React 19's `useActionState` for inline error + pending state. No `react-hook-form` / `zod` — plain HTML + server-side checks.
    - `app/actions/sign-in.ts` — calls `supabase.auth.signInWithPassword`, double-checks `profiles.role === 'admin'` before completing (friendly "This account doesn't have admin access." error otherwise), then redirects to `/admin`.
    - `app/actions/sign-out.ts` — `signOut()` then redirect to `/admin/login`.
    - `middleware.ts` — extended with `/admin/*` role gate: redirects to `/admin/login` if no session, redirects to `/` if role ≠ admin. Bounces already-signed-in admins away from `/admin/login` to `/admin`. Uses a `redirectKeepingCookies` helper so session refresh + redirect in one request doesn't drop tokens.
    - Assets: `public/logo-no-bg.png` + `public/favicon.png` copied from `proposal/`.
  - **Stage 2 — admin shell**
    - `app/(admin)/admin/(shell)/layout.tsx` — admin shell: fetches user + profile, renders sidebar + top-bar + main. Wraps every admin route except `/admin/login` because login sits outside the `(shell)` route group (see below).
    - `app/(admin)/admin/(shell)/page.tsx` — overview welcome card: "Welcome back, {firstName}." + an "Open services" CTA. First name derives from `profiles.full_name` → falls back to email local-part → "there".
    - `app/(admin)/admin/(shell)/_components/placeholder-page.tsx` — shared "Coming soon" composite used by every placeholder page.
    - 10 placeholder pages under `(shell)/`: `jobs`, `live`, `disputes`, `mechanics`, `approvals`, `documents`, `pricing`, `areas`, `analytics`, `services` — each is a one-liner using `PlaceholderPage`.
    - `components/admin/sidebar.tsx` — dark sidebar (240px, `bg-text-primary`), three nav groups (Operations / Network / Commercial, 11 links total), active link highlighted brand-blue via `usePathname()`. BMT logo top (`h-24`, brightness-0 invert). User avatar + name + role at the bottom with a sign-out button (`<form action={signOut}>`).
    - `components/admin/top-bar.tsx` — breadcrumbs (from a static `CRUMBS` map keyed by pathname), `⌘K` search input (readOnly UI placeholder), notification bell with red-dot indicator.
    - **RLS gotcha resolved** — dropped `Admins can view all profiles` on `profiles` because its `EXISTS (SELECT … FROM profiles)` subquery caused infinite-recursion errors that broke the role check in `sign-in.ts`. Documented in `docs/02-data-model.md` with the `SECURITY DEFINER` pattern to use when an admin-read-all policy is needed back. SQL run during this stage:
      ```sql
      drop policy if exists "Admins can view all profiles" on profiles;
      ```
    - `next.config.ts` — `devIndicators: false` to hide the Next dev-mode "N" badge (cosmetic, no production effect).
  - Verified end-to-end: signed in as admin, hit every sidebar link, sign-out returns to `/admin/login`. Unauthenticated probes: every `/admin/*` returns 307 → `/admin/login`; `/admin/login` 200; `/` 200 (no regression).
- **Task 01 complete** (`docs/tasks/01-landing-and-dvla.md`) — including DVLA wiring (carve-out now closed)
  - Design tokens encoded in `app/globals.css` via Tailwind v4 `@theme` (brand colours, surfaces, borders, text scale, radii, shadows, gradient, max-width)
  - Inter wired via `next/font/google` in `app/layout.tsx`
  - 10 UI primitives extracted to `components/ui/`: `Button`, `Card`, `Pill`, `Icon`, `Avatar`, `Stars`, `Overline`, `TrustBadge`, `RegPlateInput`, `CustomerNav`
  - `cn()` helper + `normaliseReg()` + `formatPrice()` in `lib/utils.ts`
  - Full landing page at `/` — 9 sections: hero, trust strip, how-it-works, reviews, services preview, why BMT, FAQ, final CTA, footer
  - Page-specific composites in `app/(customer)/_components/`
  - **DVLA reg-plate lookup live end-to-end:**
    - `lib/dvla/{client,types}.ts` — POSTs to DVLA VES with `x-api-key`; stub mode for `LB21 XYZ` / `AB12 CDE` / `XY99 ZZZ` when `DVLA_API_KEY` is empty
    - `lib/dvla/mot-client.ts` — DVSA MOT History API (OAuth2 client-credentials, module-level token cache) supplies the `model` field that DVLA VES doesn't return
    - `app/actions/lookup-vehicle.ts` — server action validates plate regex, runs VES + MOT in parallel, merges `model` onto the response
    - `vehicle-lookup-modal.tsx` renders the real `VehicleDetails` (make/model/year, colour, fuel, engine, MOT + tax with tone-coded pills)
    - `reg-lookup-form.tsx` uses `useTransition` (not `useActionState`) so the modal can open immediately in `loading` state and update in place
  - Services preview pulls from the `services` Supabase table with a seeded fallback (table currently empty)
  - Production build passes; `/` serves as a dynamic SSR route due to the Supabase read

- **Task 03 ✅ complete** (`docs/tasks/03-booking-flow.md`) — guest customer can complete a booking end-to-end (reg → vehicle → service → price → slot → Stripe pre-auth → confirmation row). Verified manually on 2026-05-26 with the Stripe test card. Booking row inserts with `status = 'sourcing_mechanic'` (kept as a real lifecycle state — "pre-auth held, no mechanic assigned yet"; Task 04 extends the enum from this baseline).
  - **Stage 1 — shell + stepper** — [layout.tsx](../app/(customer)/book/layout.tsx) with minimal header, [progress-stepper.tsx](../components/customer/progress-stepper.tsx). Routes: `/book` (entry / redirect when `?reg=` present), `/book/vehicle`, `/book/service`, `/book/match`, `/book/slot`, `/book/confirmed/[id]`. State threaded via URL params (`reg`, `make`, `model`, `postcode`, `service`).
  - **Stage 2 — vehicle confirm** — DVLA + DVSA result rendered in [vehicle-confirm-card.tsx](../app/(customer)/book/vehicle/_components/vehicle-confirm-card.tsx) with green check, "Yes, this is my car" CTA, "Edit manually" fallback ([manual-vehicle-form.tsx](../app/(customer)/book/vehicle/_components/manual-vehicle-form.tsx)). Error state with "Try a different reg" branch. **DVLA lookup now cached in-memory for 5 minutes per reg** ([lookup-vehicle.ts](../app/actions/lookup-vehicle.ts)) so back-navigation between steps doesn't re-hit VES + MOT.
  - **Stage 3 — service selection** — [service-grid.tsx](../app/(customer)/book/service/_components/service-grid.tsx) reads active services from the DB. Search bar filters client-side. Six primary slugs (`full-service`, `diagnostic`, `brakes-tyres`, `battery`, `clutch-gears`, `mot-pre-check`) shown as the main grid with starting prices; `diagnostic` flagged "Most popular". "Not sure what's wrong?" card → diagnostic. Expandable "More services" section below for the other four.
  - **Stage 4 — price hero** — [price-hero.tsx](../app/(customer)/book/match/_components/price-hero.tsx). Big gradient card with fixed price, service name, what's-included list, pre-auth transparency note. Trust row (vetted / 12-month / no fix no fee). "What happens next?" copy explaining backend dispatch. **No mechanic shown** — per the resolved client decisions.
  - **Stage 5 — slot + Stripe pre-auth** — [slot-picker.tsx](../app/(customer)/book/slot/_components/slot-picker.tsx). 7-day horizontal date strip, three-slot time grid (Morning / Afternoon / Evening) with "Popular" badge on afternoon and "Last" badge on evening. Address field, **separate postcode field** (pre-filled from the hero when supplied), parking-type **using the custom `Select` primitive**, special-instructions textarea, sticky bottom CTA with the pre-auth amount. On confirm: `createPaymentIntentAction` creates a `manual`-capture PaymentIntent, Stripe Elements card form is rendered in-place, and the booking row is inserted via `createBookingAction` only after the pre-auth succeeds. Confirmation email fires (Resend; falls back to a console stub when `RESEND_API_KEY` is missing). Redirects to `/book/confirmed/[id]`.
  - **Confirmation screen** — [confirmed/[id]/page.tsx](../app/(customer)/book/confirmed/[id]/page.tsx). Reference, animated "Finding your mechanic" status, full booking summary, "no money has left your account" note, placeholder "Create an account to track" CTA. **Reads via the service-role client** (`lib/supabase/admin.ts`) — guests have no session, so the customer-scoped SELECT policy would otherwise block them seeing their own confirmation.
  - **Customer-facing copy avoids "deposit".** Right now the full service price is pre-authorised on the card (e.g. £45 for a diagnostic). The long-term model in the brief / resolved-decisions is a partial deposit; the copy was switched to "amount pre-authorised" / "your card is pre-authorised" so we don't promise something that isn't shipping. Revisit the wording when the partial-deposit model lands.
  - **Hero → /book wiring** — `reg-lookup-form.tsx` now pushes to `/book/vehicle?reg=<reg>&postcode=<postcode>` on "Continue to booking". Postcode is threaded all the way through to the slot step and pre-fills the postcode field.
  - **Schema** — `supabase/migrations/0003_booking_flow.sql` adds `stripe_payment_intent_id`, `customer_email`, `customer_name`, `address_line_1`, `address_line_2`, `parking_type`, `special_instructions` to `bookings`, enables RLS, and installs five policies (insert open, customer SELECT/UPDATE scoped, admin SELECT/UPDATE via `public.is_admin()`). **Verify this has been applied to the Supabase project before testing end-to-end.**
  - **Resolved client decisions consumed** — `memory/project_resolved_decisions.md` (kickoff Q&A on 2026-05-22): no surge pricing; pre-auth held until job complete; "vetted professionals" copy throughout; mechanic is hidden from the customer during booking — assigned by backend dispatch after the booking is placed.

- **Task 04 ✅ complete** (`docs/tasks/04-admin-live-monitor.md`) — re-ordered against the original three-stage spec to keep the dashboard from ever demoing with zero data. Six steps, all shipped. Last commit: `c8e98ea`.
  - **Step 1 ✅ Schema** (`c69e51b`) — migrations `0004_mechanics_and_booking_lifecycle.sql` and `0005_booking_events.sql` applied on 2026-05-26. Adds the `mechanics` extension table, lifecycle timestamps + `area` trigger + status CHECK on `bookings`, and the append-only `booking_events` audit table. All RLS uses `public.is_admin()` (pattern #1). Status enum kept as `'sourcing_mechanic' | 'confirmed' | 'en_route' | 'in_progress' | 'completed' | 'cancelled' | 'disputed'` (we kept `sourcing_mechanic` instead of the spec's `pending`).
  - **Step 2 ✅ MJML email infra** (`0c2a1e0`) — `mjml` installed, `emails/{render,_layout,mechanic-invite}.ts` in place. All system emails route through MJML → Resend wrapper; we never use Supabase's built-in mailer. The existing booking-confirmation email in `app/actions/create-booking.ts` is still inline HTML — converting it is a follow-up, intentionally left for later so this step stayed scoped.
  - **Step 3 ✅ Mechanic admin** (`0fddcfb`) — `/admin/mechanics` (list with status filter), `/admin/mechanics/new` (create form with email / name / phone / postcode / radius / specialism checkboxes / bio), `/admin/mechanics/[id]` (read-only detail). `app/actions/mechanics.ts → createMechanicAction` does the full service-role dance: createUser → flip profile to `role='mechanic'` → insert mechanics row (approved_at=now) → `auth.admin.generateLink` magic link → render MJML invite → Resend. Steps 4–5 in the action log failures rather than rolling back so a Resend hiccup doesn't kill the create. `app/auth/callback/route.ts` redeems the invite link server-side. `app/(mechanic)/mechanic/page.tsx` is the magic-link landing — "Welcome, {firstName}, dashboard coming soon" with sign-out. `signOut` action now accepts a whitelisted `redirectTo` via FormData so admin and mechanic share it. ✅ **Verified end-to-end on 2026-05-29** — but only after fixing a redemption bug (see below).
    - **Bug found + fixed during verification (2026-05-29):** the invite originally emailed Supabase's raw `action_link`, which hits `/auth/v1/verify` and returns tokens in the **URL fragment** (implicit flow). The callback is a server route reading `?code=` (PKCE), so it could never see those tokens — every invite click dead-ended at `/?auth_error=missing_code`. Fix: `createMechanicAction` now emails a `token_hash` link (`/auth/callback?token_hash=<hashed_token>&type=magiclink&next=/mechanic`) and the callback redeems it with `supabase.auth.verifyOtp({ token_hash, type })`, which works with no PKCE verifier in the recipient's browser (the `?code=`→`exchangeCodeForSession` path is kept as an OAuth fallback). `type` is whitelisted. Verified by driving a real generated token through the live callback: 307 → `/mechanic`, `sb-…-auth-token` cookie set, `/mechanic` renders "Welcome, Test." for the mechanic role; bad/forbidden tokens correctly bounce to `?auth_error=`. Also: `mjml` had to be `npm install`ed on this machine, and `NEXT_PUBLIC_SITE_URL=http://localhost:3000` was added to `.env.local`.
  - **Step 4 ✅ Overview dashboard at `/admin`** (`3d34c8a`) — replaced the welcome-card placeholder. Five KPI cards (live bookings, GMV today, take-rate fixed 15%, mechanics online, avg-time-to-accept placeholder), live monitor table, "needs your attention" panel, demand-by-area horizontal bar chart (`recharts`, already in deps). `lib/supabase/realtime.ts` subscribes to `bookings` changes and `router.refresh()`es the whole page. **Demand is aggregated in JS** (no view/RPC) — fine at this scale, revisit if volume grows. ⚠️ **Realtime needs replication enabled on `public.bookings` in Studio (Database → Replication)** for the live update to fire — until then the table renders on load + on navigation only.
  - **Step 5 ✅ Bookings admin** (`c8e98ea`) — built at **`/admin/jobs`** (the existing "All jobs" nav slot), not `/admin/bookings` as the spec said. List with lifecycle tabs + service/area filters + ref/customer/vehicle search + **CSV export** (admin-gated GET route handler at `/admin/jobs/export`, `Content-Disposition`, mirrors filters, PII assembled server-side only). Detail at `/admin/jobs/[id]` with full info, **timeline from `booking_events`**, **live Stripe status** (`stripe.paymentIntents.retrieve`, manual-capture states mapped), and actions (assign/reassign mechanic, mark disputed, cancel-with-reason) in `app/actions/bookings.ts` — each writes an append-only `booking_events` row (actor = admin). No capture/refund/fees (Task 12). ⚠️ **The three mutating actions were built + typecheck + RLS-proven but NOT live-fired** (they write un-deletable audit rows; didn't want to dirty the single real test booking) — exercise one in the UI to confirm.
  - **Step 6 ✅ Closeout** — Task 04 marked complete; current task set to Task 05.

**What's not done:**
- **Step 3 mechanic-invite flow — ✅ verified 2026-05-29** (was "pick this up first"). The server-side redemption is proven working (see the Step 3 sub-section for the bug that was fixed). The one thing NOT yet exercised is a real email round-trip through Resend — the server logic was tested by feeding a real generated token straight into the live callback. If you want belt-and-braces, create a mechanic with a real inbox you control and click the actual emailed link; the Resend send itself is fire-and-forget and logged, and domain `bookmytech.co.uk` was reported verified in Resend on 2026-05-26.
- **Partial-deposit model** — the brief / resolved-client-decisions describe a partial deposit pre-authorised at booking, with the remainder taken on completion. Current implementation pre-authorises the full service price. Customer-facing copy was switched to "amount pre-authorised" / "your card is pre-authorised" so we don't mislead. Revisit and reintroduce "deposit" wording when the partial-deposit split is built (likely alongside task 08 — Stripe Connect / mechanic payouts).
- ~~**`/signup` doesn't exist yet.**~~ **Stale — shipped in Task 09 (2026-06-04).** `/signup`, `/login` and the whole `/dashboard` exist. Since 2026-07-29 the booking funnel also *requires* an account before the pre-auth (`app/actions/booking-account.ts`).
- ~~**Booking-confirmation email is still inline HTML.**~~ **Stale — verified 2026-08-26.** It is MJML and has been for some time: the `booking_confirmed` template lives in `emails/registry.ts` and is rendered through `renderTemplateEmail()` from `lib/bookings/create-booking.ts`. Nothing to do.
- **Admins-can-read-all-profiles RLS policy** — ✅ reintroduced 2026-05-29 in migration `0006_admin_read_all_profiles.sql` (via `public.is_admin()`, SECURITY DEFINER, no recursion). It was needed because the mechanics list inner-joins `profiles` and admins couldn't see those rows, so every mechanic was silently dropped from the list. **Apply 0006 on any fresh environment.** Mechanics also now show an **Invited** state (amber pill) until they first sign in via the magic link (derived from the auth user's `last_sign_in_at`); the list status filter gained an "Invited" option. Email templates now render the logo from a public Supabase Storage bucket (`email-assets/logo-no-bg.png`) instead of text.
- ~~**Customer login**~~ **Stale — shipped in Task 09.** `/login` under the `(customer)` group, gated in `proxy.ts`.
- ~~**`middleware.ts` → `proxy.ts` rename**~~ **Done 2026-08-26.** File renamed and the export is now `proxy`; the build reports `ƒ Proxy (Middleware)` and request logs show `proxy.ts`. Every in-code comment referring to "middleware" was updated too, so grepping for the mechanism finds the file.
- **Tablet (768px) and mobile (375px) polish** — desktop (1280px) looks right; the 768/375 layouts were re-worked in commit `ac0afe7` but treat as a candidate for further design tweaks before going further on customer-facing pages.

## Current task

### 📌 2027-01-01: Fully approve a mechanic who is on 28-day grace (Task 07 follow-up). Pushed; migration 0099 applied 2027-01-01.

`/admin/approvals`: an application approved with grace gets a "Fully approve" button, with a list of what's missing and a confirm step. Ends the countdown; doesn't re-send the welcome email. Both decisions are kept and shown (who gave grace, who fully approved). Also an "On grace" filter and a "Lift suspension" button on the same screen. Migrations can be applied from this Mac with the logged-in Supabase CLI (`supabase link`, then `supabase db query --linked -f <file>`). No app code work; regenerate types in both apps when convenient. Not yet clicked through in a browser.

### 📌 2026-12-15: Stripe live, fresh database, both apps submitted to both stores. Pushed.

Go-live board third pass. What's open: Book My Tech onboarding the first real mechanic (proves live Stripe Connect, row 12), the live money test (row 33), unrun flow tests (row 47), store approvals, then swapping Play's production releases to build 28.

- **Stripe is live.** Live publishable and secret keys (full-access standard key, Sensitive) and a live Connected-accounts webhook (`account.updated`) secret in Vercel Production; `/api/mobile/v1/config` serves `pk_live_`. Payout schedule is left to each connected account (the apps' "usually 7 days" wording came from test accounts: check the first live account's schedule).
- **Fresh database.** Only the two admins are left from before. Deleted: all bookings and everything attached, custom quotes, test customers (incl. `e2e.admin@bookmytech.test`), both test mechanics, junk applications, leftover documents and dispute photos. A local backup of the deleted rows was made, then deleted by Brad on 15 Dec once the stores had what they needed.
- **Review accounts** (not hidden from the admin): `support+demo-customer@bookmytech.co.uk` and `support+demo-mechanic@bookmytech.co.uk` (approved, deliberately no Stripe so dispatch never offers it real jobs); passwords are in the store consoles' review notes, not the repo. Demo job **BMT-00151** (no card, B1 2JB) is assigned to the demo mechanic for reviewers; move its date forward if a review drags on. Google's pre-launch robots sign in with these and type junk into the profiles: harmless, reset when seen.
- **New public page `/delete-account`** (Play's Data safety deletion URL; matches `lib/account/delete-account.ts` and the mechanic deletion route). In the sitemap.
- **Storage bucket `store-review`** (public, video/mp4 only, not listable) holds the mechanic app's foreground-service video for Play. Keep it while the app is on sale. Link in `bmt-mechanic-app/docs/store-location-declarations.md`.
- **Apps.** iOS build 26 of both apps is with Apple (manual release after approval). Android 28 of both apps (code shrinking on; the customer app needs `-dontwarn com.stripe.android.pushProvisioning.**`) is tested on an emulator and should replace 26 in Play's production review. Customer home-screen name is now "Book My Tech"; the customer booking screen no longer prices individual parts. Build numbers stay in step across both apps (build both together). Store listing answers: `docs/store-listing.md` in each app repo.
- **Found, not fixed:** typos in service-area postcode lists (Birmingham `B35B`/`36`, Hereford `R3`/`RH4`/`RH7`–`RH9`), so those districts fall outside the area. An Android emulator (`~/.android/avd/bmtvideo`, SDK in `/opt/homebrew/share/android-commandlinetools`) is still installed for re-takes; remove once Play accepts the mechanic app.

**For the app repos:** no schema change, no mobile API change.

### 📌 2026-12-14: Go-live board, second pass (SMS buying, Xero, reset links, build 23). Pushed.

Still working through the go-live Sheet. What's open is mostly the BMT owner's: Stripe live (then live keys, webhook, redeploy), the live money test (row 33), unrun flow tests (row 47), pricing sign-off (row 49, the within-24h cancellation fee is £20 live, the board said £30), and the test-data wipe just before launch (row 50). Done this pass:

- **Build 23 of both apps** started 14 Dec, auto-submitted to TestFlight and Play: real domain, min-version check, notification prompt on open (`usePushRegistration(session, ready)` → `askForPushPermission` signed out, `registerForPush` signed in), iPhone only (`supportsTablet: false`). The Stripe key is fetched at launch, so Stripe going live needs no rebuild.
- **App password resets on any device.** The Supabase Reset Password template now links to `/reset-password?token_hash={{ .TokenHash }}&app={{ .RedirectTo }}` (website page, redeems the token with `verifyOtp` on submit, signs out, points back to the app). No app change. Template pasted into Supabase 14 Dec.
- **SMS buying works.** GoCardless webhook registered (live, Digital Craft account, which is shared with Brad's other systems). Checkout stamps `metadata.site = "bookmytech"` (`GOCARDLESS_SITE_TAG`) and the webhook credits only those; the purchase row is written before the balance moves. Packs 1,000 / 2,500 / 5,000 (smallest £100), low-credit warning at 100. 50 credits added by hand 14 Dec.
- **Xero** on the existing "Custom App Connections" custom connection (scopes: invoices, contacts, payments; no settings). Invoices to the existing "Book My Tech" contact, account 200, `NoTax`, marked paid into bank account `XERO_BANK_ACCOUNT_CODE=001` (the code no longer lists bank accounts; that 401s). Not yet fired by a real purchase.
- Admin alerts (`ADMIN_ALERT_EMAIL`, `ADMIN_NOTIFY_EMAIL`) go to support@ in Vercel Production. `e2e.admin@bookmytech.test` is no longer an admin on live (its password is in the repo).
- Mechanic store wording for location: `bmt-mechanic-app/docs/store-location-declarations.md`.

**For the app repos:** no schema change, no mobile API change this pass.

### 📌 2026-12-14: Go-live board, first pass (domain live on bookmytech.co.uk). Pushed.

Working through the go-live Sheet ("BookMyTech go-live board", a claude.ai artifact). Done that day with Brad: MX moved to `mail.bookmytech.co.uk` (it pointed at the apex), the apex and www moved to Vercel (www 308s to the apex), `NEXT_PUBLIC_SITE_URL=https://bookmytech.co.uk` (re-added as a Config variable), Supabase Site URL and redirect URLs, Supabase SMTP through Resend, and both apps' EAS production `EXPO_PUBLIC_API_BASE_URL` set to the real domain. Code:

- **Minimum-version gate.** `GET /api/mobile/v1/app-version?app=&platform=&version=` (public) answers `{ status: ok | update_available | update_required, latestVersion, storeUrl }` from `platform_settings.mobile_app_versions` (shape in `lib/mobile/app-version.ts`). No row means nothing is blocked; it fails open. Both apps check on launch and on foreground and show a full-screen "Time to update" only on `update_required`. Additive; set the setting by SQL when a minimum is needed.
- **Supabase reset template** for the apps' resets: `supabase/templates/reset-password.html` (pasted into the dashboard). No HTML comments in it: Supabase silently falls back to its default email if it can't parse the template.
- `sitemap.xml` (static public pages + recruiting area pages), named in robots.txt.
- Every email has reply-to `support@bookmytech.co.uk`.
- "Buy credits" refuses until `GOCARDLESS_WEBHOOK_SECRET` is set: credits are only added by the webhook, so a purchase would otherwise take real money and add nothing.

### 📌 2026-12-14: Cars with no repair times list every job as "Get a quote"; manual vehicle picks must match DVLA's engine. Pushed.

From DP24LDD (a 2024 Vauxhall Movano) showing as a "Vauxhall Adam 1.0" on step 2. Cause: a manual pick Gareth's admin account made on 3 Sep. The picker only checked the make, and a manual pick never expires, so every customer was priced for the Adam. That row was deleted on 2026-12-14. The reg now matches the right van, which HaynesPro has no repair times for.

- **No repair times → quote-only catalogue.** `loadContext` (`lib/haynespro/catalogue.ts`) used to return `no_repair_data`. It now lists the catalogue from the admin's reference vehicle and passes every bookable row through `asQuoteOnly`: `needsQuote: true`, no hours, no price, no parts. `vehicle.quoteOnly: true` is new on the tree and search responses. `quoteRepairsResult` answers such a car with `needsQuote` instead of `not_priceable`. The website banner and row captions say "priced by our team". Fixed-price products (diagnostics, inspection) are quote-only on these cars too, because the quote path can't book anything without repair times.
- **Set-price products still book on these cars** (same day, Brad). A product with a set price and no engine oil or NAPA parts (`isSelfPricedProduct`: diagnostics, inspections, regas, DPF) keeps its price and books as normal. `quoteRepairsResult` prices a basket of only those without repair times. Services and repairs stay quote-only, and so does a mixed basket. `vehicleFuelFamily` also falls back to DVLA's fuel when HaynesPro's type node has none, so the Movano no longer sees the petrol and EV services.
- **Engine guard on manual picks.** `applyManualVehicleSelection` refuses with `engine_mismatch` when the chosen type's engine size or fuel isn't DVLA's. It uses the same hard gates as the automatic matcher (`scoreCandidate`), and doesn't check the year. `POST /api/mobile/v1/vehicle/resolve` refusals now carry `message` as well as `error`. Shipped builds read `message`, so unknown codes used to render blank.
- **Customer app** (`bmt-customer-app`): quote-only intro and alert copy, a "Priced by our team for your vehicle" caption, and the new refusal codes. EAS build 21 of both apps (the mechanic app is a no-change build to keep build numbers level).
- **API contract:** additive only. Old builds show the rows with "Get a quote" (they've handled `needsQuote` since 2026-11-17). Before that version, a row has no price and the price step offers a quote.

### 📌 2026-12-10: "Re-send open jobs" button on the admin overview. Pushed.

Brad asked for a button to push jobs nobody has taken back out to the network. It sits top right of `/admin`, with the count of waiting jobs. Per waiting booking, `repushOpenJobs()` in `lib/dispatch/dispatch.ts`: (1) runs `dispatchBooking`, so newly eligible mechanics get a new offer and push; (2) sends a "Job still available" push to mechanics already holding a live offer, online ones only, plus the customer's chosen mechanic during a reservation; (3) writes an `admin_repush` note on the timeline. A mechanic who declined is never re-offered. Every click pushes again; there is no throttle.

**Apps:** nothing to do. The reminder is the existing `type: "offer"` push with a new title. No migration, no API change.

### 📌 2026-12-08: Offer the job to a previous mechanic first (Task 90). Pushed; migration 0098 applied 2026-12-08.

A repeat customer can pick one of their previous mechanics at checkout. The job goes to that mechanic only, even if they're offline, for 2 hours. It ends at least 2 hours before the slot, and there's no reservation at all if that leaves under 30 minutes. If they decline, it goes to everyone at once. If they don't answer, the 5-minute sweep sends it to everyone. "Everyone" uses the usual criteria. A mechanic who can't take jobs (suspended, no card payments, out of area) is skipped straight away. The server now refuses a mechanic the customer has never used. Full detail is in `docs/tasks/90-offer-to-a-previous-mechanic.md`.

**Order to release (Brad):**
1. ~~Apply `0098`~~ ✅ Brad, 2026-12-08.
2. ~~Push the website~~ ✅ 2026-12-08: it deploys from main.
3. **Both apps:** new builds (same builds as Task 89). Their `database.ts` already match the live schema (checked against `supabase gen types` on 2026-12-08). Both apps are pushed. Their `RELEASE_NOTES.md` have the store text.

**API, additive only:** the mechanic's `GET /offers` adds `askedForYou` and `reservedForYouUntil`. `preferredMechanicId` on booking creation is now checked against the customer's previous mechanics, and an unknown one is dropped rather than refused. Old app builds keep working. An old customer build still shows the "same mechanic" switch for a rebook, and dispatch now reserves the job properly for that mechanic.

### 📌 2026-12-08: Warranty claims (Task 89). Pushed; migration 0097 applied 2026-12-08.

Gareth: a customer couldn't raise anything once the 48-hour dispute window had closed, though we promise a 12-month / 12,000-mile warranty. Brad chose to keep the 48-hour dispute and add a **warranty claim**, open for 12 months after the job. Full detail is in `docs/tasks/89-warranty-claims.md`.
- A claim is a `disputes` row with `kind = 'warranty'`, plus the customer's `mileage` and `fault_noticed_on`. A booking can have one dispute and one claim. A claim never changes the booking status. It uses the same thread, 48-hour escalation and admin decision. New outcomes: "Put right under warranty" and "Not covered by the warranty".
- The 12,000 miles are **flagged to the admin, not enforced** (miles since the work, measured against `bookings.mileage`). A mileage below the job's reading is refused.

**Order to release (Brad):**
1. ~~Apply `0097`~~ ✅ Brad, 2026-12-08.
2. ~~Push the website~~ ✅ 2026-12-08.
3. **Both apps:** new builds. Their types match the live schema (checked 2026-12-08), and both are pushed.

**Mobile API, additive only:** `POST /bookings/:id/disputes` takes optional `kind: "warranty"`, `mileage` and `faultNoticedOn`. The mechanic's `GET /mechanic/disputes/:id` adds `kind`, `kindLabel`, `mileage` and `faultNoticedOn`. Old builds keep working, with one gap: a booking that has both a dispute and a claim shows neither card in an old build (`.maybeSingle()` on two rows). We're pre-launch, so this affects no real customer.

### 📌 2026-12-03: No estimated card fee. Pushed; migration 0096 applied (confirmed on the live database 2026-12-14).

Gareth didn't like the job showing an estimated Stripe card fee (1.5% + 20p) and then a different real fee. His test jobs used Stripe's 4242 card, a US card charged about 3.15% + 20p, but premium, business and foreign cards would also differ in live, and each approved extra is a separate charge with its own 20p. Brad chose to **hide the estimate** (not a fixed fee, not BMT paying card fees), and to say nothing about the fee until the job is charged:
- Until the card is charged, pay is the share before Stripe's card fee and **nothing about the fee is shown** (offer, job page, lists). Once charged, the completed job shows the real fee as its own line and takes it off, and the payouts ledger says "(after £X Stripe card fee)", as before.
- Migration `0096` redefines the generated `bookings.mechanic_take_home_pence` as `mechanic_payout_pence − coalesce(stripe_fee_pence, 0)`. `estimateCardFeePence` is gone from `lib/earnings.ts`.
- The offer screen on the website also said "Paid out 24h after"; it now says Stripe pays usually 7 days after the job.

**Order to release (Brad):**
1. ~~Apply `0096`~~ ✅ confirmed applied 2026-12-14. Either order is safe (nothing errors), but until it's applied the job lists, offers and earnings still take the estimate off while the job page doesn't.
2. **Push and deploy the website.**
3. **Mechanic app: build 16.** Committed and pushed in `bmt-mechanic-app` (up to `1a976cd`). Build 15 (2 Dec) was already built with the estimate, so this needs a new build; notes are in its `RELEASE_NOTES.md` and `docs/crm-commission-and-card-fee.md`. No `db:types` change (same column, same type).
4. **Customer app:** nothing.

**Mobile API (`/api/mobile/v1/mechanic/`), same shape, changed values:** `money.cardFeePence` is `0` until the card is charged (it was the estimate), and `money.payoutPence` and the offers' `payoutPence` are before the card fee until then. `money.cardFeeEstimated` keeps its name and now means "not charged yet". Old builds keep working. Builds 13/14 never showed a card fee. Build 15 hides its "(estimate)" row and caption when the fee is 0, but its offer still says "After fees, including an estimated card fee" until build 16.

### 📌 2026-12-02: Commission on what the customer pays, and the mechanic sees pay after Stripe's card fee. Committed, NOT pushed; migration 0095 NOT yet applied.

From Gareth's test jobs 00139/00140. Stripe's "Book My Tech fee" didn't look like 15% (BMT was absorbing the whole WELCOME10 discount), and the mechanic app showed more than reached the bank (Stripe's card fee was never shown). Decisions (Brad, 2026-12-02, in `docs/tasks/88-mechanic-is-the-seller.md` and `docs/02-data-model.md`):
- **Commission is 15% of what the customer actually pays**, after the discount AND account credit. The mechanic now bears their 85% share of a discount. This replaces Task 88's "BMT-funded" rule. `reduceSplit` in `lib/earnings.ts` is applied at booking and on every revision. Consequence: a booking fully covered by credit or a 100% code pays the mechanic £0. Job 00139 is now a £42.34 fee and £239.92 to the mechanic (was £15.68 / £266.58).
- **Mechanics see their pay after Stripe's card fee**: an estimate (1.5% + 20p, a standard UK card) until the card is charged, then the real fee read from Stripe at capture (`settleDirectPayout` → `stripeCardFeesPence`). Migration `0095` adds `bookings.stripe_fee_pence` and a generated `bookings.mechanic_take_home_pence`; every screen reads the take-home. `mechanic_payout_pence` stays the share BEFORE the card fee, because the Stripe split is worked from it. The ledger's earning and payout rows are now after the fee too, so the earnings totals match the bank.
- **Payout wording**: "paid 24 hours after" / "same day" is now "Stripe pays it into your bank, usually 7 days after the job" (the account's Stripe `delay_days` is 7).
- Admin Discounts page no longer says the mechanic is paid in full.

**Order to release (Brad):**
1. **Apply `supabase/migrations/0095_mechanic_take_home.sql`** in the Supabase SQL editor. Do this FIRST: the website's mechanic job, offer, jobs, schedule and earnings pages select the new columns and will error without them.
2. **Push and deploy the website** (`git push`).
3. **Backfill the fee on jobs already charged:** `node scripts/backfill-stripe-fees.mjs` (dry run), then `node scripts/backfill-stripe-fees.mjs --write`. Expect job 00139 at £9.09 and 00140 at £5.96. It reads Stripe only and writes `bookings.stripe_fee_pence`. Safe to re-run; it also retries any fee Stripe couldn't give at the time.
4. **Mechanic app (build 15; build 14 was a no-change build on 1 Dec):** pull, `npm run db:types`, `npx tsc --noEmit`, then the EAS build. The checklist is `bmt-mechanic-app/docs/crm-commission-and-card-fee.md`; release notes are in `RELEASE_NOTES.md`.
5. **Customer app:** run `npm run db:types` and commit the result (an additive schema change). No rebuild needed: nothing the customer sees changed.
6. **Test** with Stripe's UK test card `4000 0082 6000 0000`. With it the estimated and real card fees should match (4242 is a US card, charged about 3.15% + 20p).

**Mobile API changes (`/api/mobile/v1/mechanic/`):**
- `money.payoutPence` (job), the offers' `payoutPence`, and `payoutPence` from complete / end-on-site / parts sourcing are now **after** the card fee.
- `money.customerPaysPence` is now what the customer pays (after discount and credit), not the full total.
- New optional fields: `money.totalPence`, `discountPence`, `creditPence`, `sharePence`, `cardFeePence`, `cardFeeEstimated`.
- Old builds keep working and show the bank figure. Their breakdown just lacks the card fee line, so it won’t quite add up until build 15.

**Not done / to watch:** no end-to-end booking run yet. Run book (with WELCOME10) → accept → complete, then check that Stripe's application fee is 15% of the payment and the app's "You receive" equals Stripe's net. Pre-existing lint error on `app/(mechanic)/mechanic/(shell)/earnings/page.tsx` (`Date.now` in render) is untouched.

### 📌 2026-11-30: The mechanic is the seller: Stripe direct charges, hold on acceptance (Task 88). Built and pushed; migration 0094 applied 2026-11-30. Not yet run end to end.

Read `docs/tasks/88-mechanic-is-the-seller.md`. For HMRC, Book My Tech is the platform and the mechanic is the merchant.
- **Booking:** the card is saved (a SetupIntent) and nothing is held.
- **Mechanic accepts:** the hold is placed on the mechanic's own Stripe account with that card, so the statement shows their name.
- **Completion:** capture takes BMT's commission as the application fee. The mechanic pays Stripe's fee, and Stripe owns their negative balances.
- **Bank check or decline:** the job stays with the mechanic and they see a warning. The customer is asked (email, SMS, push, a banner) to approve the payment. No automatic cancellation; completing waits for the hold.
- **Refunds:** come out of the mechanic's Stripe balance, and BMT keeps its fee.

Stage 0 was proved in test mode (results in the task doc).

**Order to release:**
1. ✅ Apply `0094` (done 2026-11-30).
2. ✅ Deploy.
3. ✅ Clear the existing mechanics (done 2026-11-30: all mechanic and customer test accounts, their logins and all 3 bookings permanently deleted; only the 3 admins remain). Mechanics sign up and onboard afresh.
4. Run book → accept → complete → refund.

**Apps:** customer app (setup-mode sheet, `stripeSetupIntentId`, bank-check step for quotes and revisions, "Approve your payment" banner) and mechanic app (card-not-authorised warning, payout wording). Both have the new columns in their types. Build steps and a test checklist are in each app's `docs/crm-task-88.md` (customer `4674fc2`, mechanic `cc9bc3c`): pull, `npm run db:types`, then the EAS build (build 13). ✅ Done 2026-11-30: `db:types` no diff, typecheck clean, build 13 of both apps submitted to TestFlight and Play internal. Old app builds can't check out (they present a PaymentIntent sheet for a SetupIntent); fine while not live.

### 📌 2026-11-27: Parts that depend on the car: belts, air-con, stop-start (Task 87), pushed 2026-11-27 (`e458398`; customer app `5ee21bd`, mechanic app `1d65f0b`); migration 0093 applied

Read `docs/tasks/87-parts-that-depend-on-the-car.md`. From job 00133 (a drive belt charged twice). The same NAPA part on one job is now charged once, at the vehicle's quantity (`cf18ade`). Belts are matched to what they drive (NAPA's "Driven Unit"); chassis cut-offs are checked against the VIN. Parts NAPA lists for cars with / without air-con, stop-start or an electronic handbrake ask the customer on the price step (Yes / No / Not sure); other car details (tailgate, sport models, gearbox) go to the mechanic, remembered on the booking and the saved car; unanswered, the dearer version is charged and the mechanic is shown every version (`booking_parts.fit_options`). Migration `0093` applied 2026-11-27 and both apps' types match the live schema. **Apps:** customer app asks the questions and sends `equipment`; mechanic app shows the versions; both need an EAS build. Existing bookings were left as they are (Brad).

### 📌 2026-11-26: Repair manuals and technical data in the mechanic app (Task 86), pushed 2026-11-26 (`cb7e864`)

Read `docs/tasks/86-mechanic-app-technical-data.md`. Three read-only routes under `/api/mobile/v1/mechanic/bookings/[id]/technical/` (manuals list, one manual, data) over the same HaynesPro reads as the website's technical page, mapped to stable shapes of our own. No migration; additive API only. **Mechanic app:** new Technical data card and screens; needs this deployed, then an EAS build.

### 📌 2026-11-24: Choose how the default NAPA part is picked (Task 85), pushed 2026-11-24 (`649b661`)

Read `docs/tasks/85-part-pick-setting.md`. Gareth wants the cheapest parts that are in stock. Admin → Pricing → "Choosing parts" now has Stock (in stock / in stock or not), Rating (any / Best / Better / Good, nearest rating when none) and Price (cheapest / dearest), applied stock → rating → price, never leaving a part unpriced. Unset = today's "Best, dearest, stock ignored", so nothing changes until Gareth sets it. Fluids always buy the cheapest bottles that cover the need. Admin's per-variant choices still win. The vehicle Parts panel shows In stock / Out of stock. No migration; no API shape change, so nothing to do in the apps.

### 📌 2026-11-23: Multi-job checkout fix, EV service, air con regas, discount code on the payment page (Task 84), pushed 2026-11-23 (`78102fb`)

Read `docs/tasks/84-ev-service-regas-checkout-fixes.md`. **Live bug fixed:** a basket mixing a HaynesPro job with a service failed to save its lines (supabase-js fills a key a row lacks with NULL, not the default; `kind` is not-null), leaving an orphaned hold. Rule from now on: **every row of a bulk insert names the same keys.** "EV service" (electric, pollen filter from NAPA) and "Air con regas" (fixed price) created switched off at £0. Both switched on at £0 (Brad wants Gareth to see them live); Interim + Full are now petrol + diesel only. EV major service (pollen filter + brake fluid) added too. HaynesPro's regas job is hidden; other air-con repairs stay as Gareth left them. Open: Puma Gen-E brake fluid picks a £45.57 Febi bottle because NAPA gives no sizes. Discount code now on the payment step too. No migration; no API shape change, so nothing to do in the apps.

### 📌 2026-11-20: NAPA parts on services (Task 83), pushed (`215937b`; app `87de71a`); migration 0091 applied

Read `docs/tasks/83-service-napa-parts.md`. A service in `/admin/services` can tick NAPA part types (oil, air, pollen and fuel filters, spark plugs). They're priced for the exact car like a repair's parts, on top of the service's price, which becomes the labour. Oil stays £/litre × HaynesPro capacity. A part NAPA can't price → "Get a quote". **Migration `0091`** (apply it, then regenerate app types). Nothing changes until Brad ticks the parts and sets labour-only prices, in the same save, per service (list in the task md). Product nodes gain the same optional parts fields repair nodes have; the customer app's price display already handles them. Also tickable: glow plugs, brake fluid, coolant. Customer app: types regenerated, "Includes parts for your car" caption on services; needs an EAS build.

### 📌 2026-11-18 (night): Tasks 78–82 pushed to `main` (`e5dd5b4`)

All of today's work is live: part quantities (78), Gareth's screenshot fixes (79), no NAPA timeouts + warm-up + logo loader + fluids by the litre + standard suspension (80), not-fitted repairs and admin hides (81), the parts markup switch, off by default (82), estimates switched off, and DVLA lookup on the admin quote form. No migrations. A test custom quote (S28BSW, £395, to brad9629@icloud.com) is open under Admin → Quotes → Sent: withdraw it when done. **Customer app** (`bmt-customer-app` `317079b`, `dbbacde`): part lines name their side ("Shock absorber (front left)"), search sends `parts=1`, the repair list and search show the animated logo until priced, and a repair with unpriced parts asks for a quote instead of "+ parts". Needs an EAS build to reach phones. After deploy every stored NAPA answer is fetched again once (`OFFER_READ_VERSION` 2), so first visits are slower until warmed.

### 📌 2026-11-18 (late): Estimated part prices switched off, pushed 2026-11-18 (`e5dd5b4`)

Brad: no more estimates from other cars of the same model (Task 72). A part NAPA can't price for the exact car goes to "Get a quote". `PART_ESTIMATES_ENABLED = false` in `lib/parts/quote-parts.ts`; the code stays. Admin set prices for a part group still apply.

### 📌 2026-11-18 (late): Parts markup switch (Task 82), pushed 2026-11-18 (`e5dd5b4`)

Read `docs/tasks/82-parts-markup.md`. Pricing has "Mark up parts" (on/off) and a percentage. Off by default. Applied in `quoteJobParts` to NAPA-priced parts only (not estimates or set prices), so every customer price follows. The commission splits it like the rest of the total (Brad: keep the calculation as it is).

### 📌 2026-11-18 (late): Not-fitted repairs hidden; switched-off repairs hidden in the admin (Task 81), pushed 2026-11-18 (`e5dd5b4`)

Read `docs/tasks/81-not-fitted-repairs-and-admin-hides.md`. A car with rear drums (FN60KYP) no longer lists rear pads/discs repairs (`brake-layout.ts`, NAPA evidence both ways). The admin Repairs and model screens leave out repairs switched off for every vehicle, with a link to show them.

### 📌 2026-11-18 (evening): Wait for NAPA, warm it early, fluids by the litre (Task 80), pushed 2026-11-18 (`e5dd5b4`)

Read `docs/tasks/80-wait-for-napa.md`. Brad's rules: NAPA lookups never time out (60 s dead-connection ceiling only) and a timed-out answer is never saved. Buttons show a price or "Get a quote", never "Pricing" / "+ parts". A car's parts are priced in the background from the reg lookup (`warm-parts.ts`). Coolant and brake fluid are bought by HaynesPro's capacity (antifreeze assumed 50/50). The website shows an animated logo until a level is fully priced. Standard suspension parts unless a sports model. "Bolt, brake disc" (54) is no longer charged (live DB), so Pads and Discs price. Today's 22 false "no parts" answers were re-asked.

### 📌 2026-11-18 (later): Gareth's screenshot queries (Task 79), pushed 2026-11-18 (`e5dd5b4`)

Read `docs/tasks/79-gareth-fn60kyp-queries.md`. Search now prices parts. The website's repair list streams prices in (15 s wait) instead of "+ parts" on a cold car. Workshop drums of antifreeze (£611.69) are never charged; antifreeze takes up to 5 L, brake fluid 1 L. A timed-out NAPA lookup is no longer stored as "no parts" for 12 h (FN60KYP's coil springs). Injectors are counted or quoted. Windscreen wipers are the front only. Open for Brad/Gareth: charge "Bolt, brake disc" (54)? Standard vs sports springs. The app's tree still has the 4.5 s budget.

### 📌 2026-11-18: Part quantities (Task 78), pushed 2026-11-18 (`e5dd5b4`)

Read `docs/tasks/78-part-quantities.md`. Gareth's two points: repairs listing several parts charged one, and spark/glow plugs charged one plug. Jobs now buy one part per side when NAPA lists left and right, every plug when NAPA gives "No of Plugs" (the Leon: 3 ordinary + 1 pressure-sensor plug), and 2 of a part listed once on a "both" job. No migration. `side` is added (optional) to the mobile quote's part lines; the customer app could show it (optional). Brad has more of Gareth's queries as screenshots: next.

### 📌 2026-11-17 (evening): Closing NAPA's parts gaps (Task 77), pushed; Parts gaps screen local-only

Read `docs/tasks/77-parts-gaps.md`. Built on the agreed plan below, as Brad revised it: engine-code matches (automatic), code mappings (we propose, Gareth approves on `/admin/parts/gaps`), and **Gareth picks a NAPA part per model** (not a typed price) where NAPA lists nothing for the model. Hiding needs nothing new: global hides on Repairs already do it. Live check on S28BSW: part types 321, 323 and 1217 now price from the catalogue by engine code BF2X; 572 correctly stays unpriced.

**Manual quotes, and the pricing answers (later, 2026-11-17, see Task 77):** a repair whose part NAPA doesn't list for the car, or doesn't answer for, now offers **Get a quote** (pop-up → the Task 75 quote request, prefilled) on the website and in the customer app, instead of "+ parts" and a "try again" refusal. Gareth: no markup on parts, VAT as is, mechanics buy the parts. Renames now match variants by job like hides, and saving a hide or rename refuses rather than overwrite another car's job under the same number.

**Also fixed (live bugs, see Task 77):** oxygen sensor jobs asked NAPA for an exhaust gas temperature sensor; global hides matched HaynesPro's per-car variant numbers and hid the wrong repairs (418 on 11 cars, e.g. every Fiesta's manual-gearbox starter); a group opened from search stayed hidden behind the search results.

**Pushed 2026-11-17.** Both apps' types regenerated for `0090` and pushed (`bmt-customer-app` `fd8cfa8`, `bmt-mechanic-app` `0c66b1c`); additions only, no app code changes. The Parts gaps screen (`/admin/parts/gaps`) only shows on `next dev`: Brad hasn't decided how Gareth will use it (`lib/parts/parts-gaps-flag.ts` switches it on). Migration `0090` is applied (Brad); 12 models scanned; three code matches proposed, none approved, no model parts picked, so nothing it feeds changes a price yet.

**Where the thinking got to (for the next session):** measured on 12 scanned models, NAPA prices about 85% of everyday mobile-mechanic jobs on mainstream cars, but only 7–15 of 14–26 on new models (Ranger, Puma, Transit), where NAPA's own website shows the same gaps: NAPA hasn't listed them, so nothing of ours can price them correctly. Brad said no to "typical prices" from other models and no to "price on request". Open questions for Gareth: switch off unwanted repairs for every car (not per model), whether mechanics return exchange units (Bosch reman starters carry a £67.50 core charge we don't charge for), brake fluid bottle size, and whether exhaust mounting kits (part type 519, never priced) should be charged. Open: the default pick takes the 5 litre brake fluid when NAPA lists several bottle sizes.

### 📌 2026-11-17: AAG live, and NAPA's full catalogue as a fallback (Task 76)

**Live AAG works from Vercel** (no IP allowlist on live; the sandbox notes below are history). The account is Gareth's real trade account: **never send anything but the read-only lookups** (see `AGENTS.md`).

Read `docs/tasks/76-classic-quote-fallback.md`. Parts are now priced from the standard quote, then `/api/quote/classic` when it has nothing, but only from classic's exact matches: variants are dropped, never guessed (Fiesta: 23% → 30% of parts repairs fully priced). UI copy says "NAPA Auto Parts" everywhere it said Alliance Automotive or AAG. Env var names are unchanged.

**Task 73 built 2026-11-17** (`docs/tasks/73-charge-only-replaced-parts.md`): jobs that don't renew, replace, fit or repair something charge only their fluids, gaskets, seals and bolt sets. A part listed with its kit, or twice, is charged once. **Review `docs/tasks/73-job-changes.md` (178 jobs) before pushing.**

**All of the above is pushed and live (2026-11-17, `57f5efb`).**

**Where it stands (end of 2026-11-17).** Waiting on Gareth's answers to a message Brad is sending (draft in `docs/reviews/2026-11-17-ranger-parts/message-to-gareth.md`). Two review pages go with it, self-contained HTML for Brad to host on his own URL, in `docs/reviews/2026-11-17-ranger-parts/`:
- `labour-only-jobs.html`: the S28BSW jobs Task 73 makes labour only (Brad reviewed and approved these).
- `napa-gaps.html`: every S28BSW part type NAPA can't price exactly, with the repairs it blocks, NAPA's evidence and a suggested fix. 614 parts repairs; 75 priced; 539 blocked by 291 part types. NAPA prices 36 of HaynesPro's 384 part types for this Ranger.

**Rules Brad set today (follow them):**
- **Never ask AAG/NAPA to fix catalogue gaps** (link parts to a model, map codes). AAG won't do bespoke work for one customer. Every gap is closed by us or by Gareth.
- **Nothing Gareth sees may link to claude.ai or mention the AI tooling.** Pages for Gareth are delivered as self-contained files Brad hosts himself, with NAPA trade prices stripped.
- **Never match parts by similar wording.** Tried and rejected: it offered brake pads for "Brake pedal", tie rod ends for "Tie rod", a timing belt for "Tensioner, timing belt".
- **Never order from AAG** (see `AGENTS.md`).

**Agreed plan for the gaps (nothing below is built yet):**
1. **Engine-code match (us, automatic, small).** A full-catalogue part whose only vehicle condition is `TecDoc Engine Number: <code>` is priced when that code is the car's own engine code, as NAPA reports it in its exact-match answer (`ArticleProperties` "Engine Code", e.g. BF2X on S28BSW). Today `unambiguousClassic` drops these. On S28BSW: part types 321, 323, 1217; 572 also needs the job's crankshaft end.
2. **Code mapping (us, Gareth approves).** For part types NAPA answers "no parts" on every car (131 on S28BSW, e.g. brake fluid 71 vs 3357, wiper arms, tie rods), find the GenArt code NAPA stocks the same named part under, by read-only probing of a well-covered reg (FN60KYP). Map HaynesPro code → NAPA code for the same named part only, never similar wording. Gareth approves each mapping; it applies to every car.
3. **Model prices (Gareth).** Where NAPA sells a part type on other cars but has nothing listed for a model (87 part types on S28BSW: headlight bulbs, shocks, wheel bearings, glow plugs…), Gareth enters a price (optionally a part number) once per model and part type.
4. **Hide (Gareth).** Dealer/bodyshop part types (airbags, seat belts, speakers, seats, door panels: 65 on S28BSW). Either hide those repairs for every car, or switch to a curated list of offered repairs (question 1 to Gareth).
5. **Good/Better/Best per part type (Gareth).** Today the default is always Best, dearest within.
6. **A "Parts gaps" admin screen** bringing 2–5 together: worst gaps across the regs customers actually look up, with approve-mapping / set-model-price / hide-everywhere / switch-off buttons. Most controls already exist (hides, `part_group_settings` charged + set price, `repair_part_choices`). Model prices and code mappings need new tables.

**Analysis scripts** (read-only, in the session scratchpad, not committed) used `getFullTree` + `getRepairtimeNodesV4` (200 ids per call), which is about 12 HaynesPro calls per car instead of about 360 expansions. `scripts/probe-genart-coverage.mjs` still walks the tree the slow way; worth switching it.

### 📌 2026-11-13: Search, DPF services, fuel-specific products (Task 74); custom quotes (Task 75)

Read `docs/tasks/74-search-dpf-and-fuel-products.md` and `docs/tasks/75-custom-quotes.md`. Both built and deployed 2026-11-13; **migrations `0088` and `0089` are applied** to the live database; **not yet verified end to end** in a browser or on a phone.

- **Custom quotes (Task 75).** Customers "Ask us for a quote" from the repair list and search (`/book/quote/request`). Brad prices it as one total in **Operations → Quotes** (`/admin/quotes`), or starts one himself, and sends it. The customer books it from the emailed link (`/book/quote/<id>`) straight into the normal time / address / card steps, offered to every mechanic. No expiry; the customer declines or the admin withdraws. Customers see their quotes at `/dashboard/quotes` (and on the dashboard home while one is open), and a sent quote pushes "Your quote is ready" (`data.customQuoteId`) to their app. The quote's id rides in the existing `quoteId` field, so the funnel and the mobile checkout and booking endpoints work unchanged.

- **Repair search fixed.** "pads" on a BMW found no HaynesPro jobs because group *names* steered the walk ("Brake pad" ≠ "pads"). It now steers by a generated vocabulary of every word under each HaynesPro group (`lib/haynespro/search-vocabulary.json`, rebuilt by `scripts/build-search-vocabulary.mjs`), with stems, synonyms (dpf, water pump, cambelt…) and weak verbs (`lib/haynespro/search-terms.ts`). Typical search: 5–10 upstream calls instead of 40.
- **Products can be for one fuel** (`catalogue_products.fuel_types`). A hybrid counts as petrol, and an unknown fuel sees everything. A wrong-fuel product id is swapped for its same-named twin. **Major service** is split petrol (spark plugs) / diesel (none). **DPF chemical clean £139.99** and **DPF forced regeneration £89.99** are added, diesel only, under Servicing.
- **Info sheets** (`catalogue_products.info_sheet`): shown under the price before booking, in the confirmation email, and on the mobile quote. The DPF services carry Brad's document. The terms have a new §16 and a warranty exclusion.

**Outstanding**
1. **Check on the live site:** a diesel and a petrol reg under Servicing (Task 74), and a quote end to end: request, price, send, book, decline, withdraw (Task 75).
2. Visit lengths for the DPF services (2 h / 1 h) are placeholders. The diesel Major service is priced the same as petrol (£240). Adjust both in `/admin/services`.
3. **Apps (done 2026-11-13, pushed):** both apps' types regenerated after `0088`/`0089`. The customer app has Ask for a quote, Your quotes (list, home section, Account row), the quote screen (Book a time / Decline), the quote push link and the DPF info sheet on the price screen (`bmt-customer-app` `20e7de5`). It needs a new build to reach phones; the prompts it was built from are in `docs/app-prompts/2026-11-13-*`.
4. Add the DPF section to Brad's `customer-terms.odt` so the numbering matches again (`docs/legal/README.md`).

### 2026-10-09: AAG parts, estimates, the demo (Task 72)

**Pushed to `main` 2026-10-09.** Read `docs/tasks/72-estimated-part-prices.md`.

**Where AAG stands**
- We only have AAG's **sandbox (UAT)** account (customer ID `NAPATEST`).
  **Live credentials come only after we demo the integration to AAG.**
- The sandbox is **IP-allowlisted**: Brad's office connection (`80.6.218.98`)
  and Gareth's property. It refuses Vercel (HTTP 403), and that won't change:
  the call to AAG comes from our server, never the browser. So **the deployed
  site can't ask AAG for prices**, wherever the person browsing is. Only a dev
  server running on an allowlisted connection can.
- The deployed site still prices from the **shared price cache**
  (`aag_part_prices`): fresh for 12 h, then AAG's last answer for 7 days when
  AAG can't be reached. **FN60KYP was fully priced on 2026-10-09 ~10:20 UTC, so
  it prices on the live site until ~2026-10-16.** Looking FN60KYP up on an
  allowlisted dev server refreshes it.
- The sandbox catalogue is a sample. A 2024 Ranger (S28BSW) priced 21 of 306
  parts repairs; a 2010 Fiesta (**FN60KYP**) priced 157 of 396. **Use FN60KYP
  for testing and the demo.** Good repairs to show: Full Service, Interim
  Service, Oil and Filter, Front Brake Pads and Discs, clutch, timing belt kit,
  front shocks, battery. Avoid rear pads/discs/shoes (the Fiesta has rear
  drums), and battery check/charge jobs (they charge a whole battery).
- `/admin/parts/aag-check` keeps a status per environment (`aag_health:<env>`)
  and shows a banner only when AAG is failing there — on live that's expected
  until the live credentials arrive. It gives each check's real answer ("no parts for this vehicle" vs a failure).

**Estimated part prices (Task 72)**
- When AAG has no price for a part on a car, it's estimated from AAG's prices
  for the same part on **other cars of the same make and model, any year**,
  dearest plus 15%. **Never a different model** (owner rule). With no other
  car of that model priced, the repair still shows "+ parts".
- Customer wording says "estimated" / "our best price for your vehicle" and
  **never mentions AAG, a supplier, or a price not being found**.
- Mechanic keeps the difference if the part is cheaper; a dearer part goes
  through the existing extra-cost quote.
- **Next step proposed, not built:** seed the price pool with real
  registrations of the models customers book (several years each), priced on
  a schedule from an allowlisted machine (or anywhere once live).

**Also changed 2026-10-09**
- Every read of `repair_vehicle_exclusions` now reads all rows. It used to
  stop at 1,000 (there are 1,208), silently ignoring the rest of the admin's
  hides. ~200 hidden repairs now actually hide.
- A hidden job still counts inside a combined repair: brake discs are hidden on
  their own, and Front/Rear Pads and Discs stay.
- Data changes made directly (shared DB): part groups 2746 "Wear indicator,
  brake pad" and 3369 "High performance brake disc" not charged; duplicate
  "Brake disc" group `1M01800000GCJ` hidden for all vehicles.

**Outstanding**
1. **Apply migration `0087`** (`booking_parts.price_estimated`), then
   `npm run db:types` in **both** app repos.
2. **App prompts are ready to paste:** `docs/app-prompts/2026-10-09-customer-app-estimated-parts.md`
   (`bmt-customer-app`) and `docs/app-prompts/2026-10-09-mechanic-app-estimated-parts.md`
   (`bmt-mechanic-app`).
3. Gareth tests FN60KYP end to end; then the demo to AAG for live credentials.
   On live: set `AAG_BASE_URL=https://sales.allianceautomotiveapis.co.uk` and the
   live customer ID / key / verification ID in Vercel, redeploy, then re-run the
   parts check on a handful of typical customer cars.
4. **Local dev has no `TEST_OUTBOX_DIR` set, so test bookings send real
   emails and texts.** Use your own contact details, or set it while rehearsing.
5. **Task 73 (planned, to revisit): charge only the parts a job replaces.**
   HaynesPro tags each job with the parts it *involves*, and we charge them
   all, so "Check the battery" charges a new battery (£89.22 on FN60KYP), and
   CV-boot jobs charge both a bellow and a bellow kit. The proposed fix and
   open questions are in `docs/tasks/73-charge-only-replaced-parts.md`.

### 📌 2026-09-18 — Where the mechanic-app backend stands (Tasks 64–71)

All eight tasks are built and pushed to `main`, and **every migration is
applied** (Task 71 needed none): `0081`–`0085` by Brad on 2026-09-17, `0086` on 2026-09-18 (verified
against the live database — both new columns, the function, its guard raising
before any write, and `anon` refused with 42501). Nothing is waiting on the
database. **Never run `0032`** — see Task 69.

**Outstanding, and not in this repo: `npm run db:types` in BOTH app repos**, now
that `0086` is in. Nothing was renamed or dropped, so old builds keep working.

**What is left is verification, not building.** Tasks 66–71 have only been
checked by typecheck, lint, unit tests and a production build. Each task md
lists its unticked boxes; in short, with real tokens on a test job:

- Task 66 — the summary for a real mechanic; `daily_goal_pence` writable and
  `resume_online_at` not; a timed offline brought back by the cron; both pushes.
- Task 67 — a job confirmed → completed through the routes; a customer's token
  refused; a failed capture retried.
- Task 68 — faults, a revision previewed / sent / withdrawn, end-on-site with
  each charge (and two overlapping calls paying once), part status, two jobs
  moved in one call.
- Task 69 — the inbox with one of each source; a case and a dispute with a
  photo; a private note unreadable with the other party's token; each push.
- Task 70 — `/earnings` against a real connected account; the dashboard link;
  a document uploaded, opened and replaced (and the Inbox going quiet about the
  one it replaced); an avatar; a review reply edited; an email change end to
  end; each deletion blocker, then a clean deletion.
- Task 71 — an application from the app with no session: each document type,
  a submit landing in approvals with both emails; the IP limits; the web wizard
  unchanged; set-password's app line after approval.

And on a phone: a real push received, which needs the app build and its Expo
push credentials.

### 🟡 2026-09-18 — BUILT: applying to join from the mechanic app (Task 71)

**The web wizard, done natively.** Two anonymous routes over one shared core
(`lib/applications/`), which the website's actions now call too. The server
now enforces what only the wizard's pages used to — including that every
document path is the draft's own, so a submit can't point at someone else's
file. The upload route requires `X-BMT-Client: mechanic-app`; both are IP
limited. Set-password now tells an approved mechanic to sign in on the app.
No migration. `docs/tasks/71-mechanic-app-apply.md`.

### 🟡 2026-09-18 — BUILT, `0086` applied: the mechanic app's Account tab (Task 70)

**The last of the seven mechanic-app prompts.** Earnings and payouts read from
Stripe, a link into the Express dashboard, document upload and signed reads,
avatar upload, review replies, and the two account-level things Apple requires —
changing the sign-in email and deleting the account. Eight routes; spec,
blockers, migration and status:
`docs/tasks/70-mechanic-account-earnings.md`.

Worth knowing: deleting a mechanic is NOT `delete_customer_account()` — that one
is role-gated to customers and knows nothing about a ledger, offers, a private
bucket or the `mechanics` row dispatch reads. `0086` adds its twin. A mechanic
whose ledger isn't settled, or who also has admin access, is refused rather than
deleted — and no mechanic has actually been deleted yet, so that path is the one
to watch first.

Payouts on `/earnings` now come from the ledger's `stripe_transfer_id`s, read
from Stripe one by one, rather than listing by the current Connect account —
so a replaced account no longer hides earlier payouts (same shape). And the two
orphaned Job 00081 ledger rows were deleted on Brad's say-so; the task md says
how they came about.

It also carries one fix to Task 69's Inbox: it kept flagging a document the
mechanic had already replaced, because it read every finished row and the
replacement sits in `pending_review`. It now reads only the current row of each
type, which is how the Documents screen and the grace sweep already worked.

### 🟡 2026-09-17 — BUILT, `0085` applied: the mechanic app's Inbox, cases and disputes (Task 69)

**One feed, Get-help cases with evidence, and disputes a mechanic can answer
with photos — and nothing more than answer.** Fourteen routes; spec, tables and
status: `docs/tasks/69-mechanic-inbox-cases-disputes.md`.

**Only Book My Tech decides a dispute** (owner decision 2026-09-17). A mechanic
can open, reply with their own words and photos, ask BMT to step in, and
withdraw an issue they raised. No route resolves one or moves money on one, and
none may be added.

**`0085` applied by Brad 2026-09-17.** It creates the Resolution Center's
tables itself, because `0032` never reached production. ⚠️ **Never run `0032`**:
its `booking_events` CHECK is out of date. Brad did run it earlier that day; it
errored and rolled back. To confirm the live CHECK is intact (it should list
`revision_sent` and `quote_sent`):

    select pg_get_constraintdef(oid) from pg_constraint
     where conname = 'booking_events_event_type_check';

New cores: `lib/resolutions/core.ts` (out of the cookie-bound action),
`escalateDisputeFor`, `lib/inbox/mechanic-feed.ts` + `mechanic-events.ts`,
`lib/disputes/mechanic-view.ts`, `lib/push/mechanic-updates.ts`. BMT can now
write a private note to one party in a dispute thread, enforced by RLS.
Mechanics are pushed dispute, case, job, review, payout and document news.
Fixed: withdrawing a mechanic-raised dispute marked an unfinished job
`completed`.

**Not verified beyond typecheck, lint, unit tests and a build.**

### 🟡 2026-09-17 — BUILT, not run: the rest of the mechanic app's job page (Task 68)

**Faults, "change what's being done", ending a job on site, part status and
"Running late?" from the app.** Eleven routes on ten paths; spec, route table
and the answers the app asked for: `docs/tasks/68-mechanic-job-extras.md`.

The cores mostly existed (`lib/revisions/mechanic.ts`, `lib/quotes/mechanic.ts`)
and gained refusal codes. New server-side sources the website's panel shares:
`reviseBlocker()`, `revisionPanelFor()` (so the app never rebuilds a snapshot),
`chosenItemId()`, `followOnDraftFor()`. `markPartStatus` and the
`proposeReschedules` loop moved into `lib/`.

`endJobOnSite`'s status change is now a claim, closing the same double-payout
race Task 67 closed in `complete`. A `faultId` on a quote line must be a fault
on that job. No migration.

**Not verified beyond typecheck, lint, unit tests and a build** — like Task 67,
it needs a run-through with real tokens.

### 🟡 2026-09-17 — BUILT, not run: the mechanic app's active job (Task 67)

**Seventeen routes so a mechanic can work a whole job from the app.** Spec,
route table and status: `docs/tasks/67-mechanic-active-job.md`.

Every mechanic write that lived inside a `"use server"` file now lives in
`lib/` with the mechanic id as a parameter — `lib/mechanics/job-progress.ts`
(moved from `app/actions/`), `cancel-job.ts`, `job-media.ts`,
`part-sourcing.ts`, `lib/checklists/save-result.ts` — and the actions are a
guard plus one call. Cores refuse with a `code` (`lib/mechanics/refusal.ts`)
that the routes turn into 400/403/404/409.

Also: `completionGate()` is the one source of "why can't this complete";
`jobMoney()` is the one sum for the job screen's figures (web page included);
completion's status flip is now a claim, closing a double-payout race; a
customer's message pushes the mechanic; two new rate-limit families (`0084`,
settings rows only).

**Not verified beyond typecheck, lint, unit tests and a build.** Still to do: a
test job confirmed → completed through the routes with a mechanic's token, a
customer's token refused, and a failed capture retried.

### 🟡 2026-09-17 — BUILT, `0083` applied: the mechanic app's Today extras (Task 66)

**The data behind the app's Today, Tomorrow and End-of-day screens.** Spec and
status: `docs/tasks/66-mechanic-today-extras.md`.

- `GET …/mechanic/summary?day=` — per-job distances, a leave-by time, accept
  rate and the day's totals (`lib/mechanics/day-summary.ts`)
- `POST …/mechanic/status` takes `resume` (`{ minutes: 30 | 60 }` or
  `{ at: "next_shift" }`) and answers `{ status, resumeAt }`
- crons `resume-online` (5 min) and `tomorrow-at-a-glance` (hourly, acts at 8pm
  UK time); "Job well done" goes out from `completeAndCharge`
- pushes on a new quiet Android channel, `updates`

Leave-by = window start − straight-line miles from base at 20 mph − 10 min,
rounded down to 5. Accept rate = accepted / (accepted + declined), 30 days.

**Not verified beyond typecheck, lint and unit tests.** `0083` was applied by
Brad 2026-09-17. Still to check: the summary against a real mechanic, the goal/`resume_online_at`
RLS check, a timed offline through the cron, and both pushes. Safe to deploy
first — see the task md.

### ✅ 2026-09-17 — BUILT, `0082` applied: offers and push for the mechanic app (Task 65)

**A mechanic can now take a job from the app, and hears about it with the app
closed.** Seven more routes under `app/api/mobile/v1/mechanic/`:

- `GET  …/offers` — live offers as a summary, **without** the customer's details
- `POST …/offers/[id]/accept` → `{ bookingId, needsArrivalWindow }`
- `POST …/offers/[id]/decline` → `{}`
- `GET  …/bookings/[id]/arrival-windows` — the picker, per day, with clashes
- `POST …/bookings/[id]/arrival-window` `{ window, dayKey? }` → `{}`
- `POST …/devices`, `POST …/devices/remove`

`acceptOffer`, `declineOffer` and `setArrivalWindow` were hollowed out into
`lib/mechanics/offers.ts` and `lib/mechanics/set-arrival-window.ts`; the cores
return a refusal `code` that the routes map to 403/404/409 and the website
ignores. `sendPushToMechanic` sits beside `sendPushToCustomer` on a shared send
path, and `dispatchBooking` pushes every mechanic it creates a NEW offer for —
not the ones who already held it, so coming online doesn't re-buzz everybody.

Verified live with a temporary second mechanic (all cleaned up): two tokens
racing `accept` → one 200, one 409, booking assigned once, sibling superseded;
customer token 403 on all seven; offer push recorded with
`data: { type: "offer", offerId }` on the `offers` channel and not repeated on
re-dispatch; arrival window set, and refused the second time.

**`0082` applied by Brad 2026-09-17** (after `0081`), so `/mechanic/devices` and
mechanic push are live once deployed. Still to do: a real push received on a
phone. It also fixes a privacy leak: a mechanic who declined or lost an offer
kept a permanent read of that booking row, customer address and phone included.

See `docs/tasks/65-mechanic-offers-and-push.md`.

### ✅ 2026-09-17 — BUILT, `0081` applied: the mechanic app's first endpoints (Task 64)

**The mechanic app (`bmt-mechanic-app`, a second Expo repo) now has a backend.**
Three routes under `app/api/mobile/v1/mechanic/`, behind a new
`requireMobileMechanic` guard (has a `mechanics` row — not `role`):

- `POST …/mechanic/stripe/onboarding` `{ returnUrl }` → `{ url }`
- `POST …/mechanic/stripe/refresh` → `{ payoutsEnabled }`
- `POST …/mechanic/status` `{ status }` → `{ status }`, refusals are **409**

Each is a thin wrapper. The website's `startStripeOnboarding`,
`refreshStripeStatus` and `setOwnAvailability` were hollowed out into
`lib/mechanics/stripe-onboarding.ts` and `lib/mechanics/availability.ts`, and
both clients call those. Stripe returns the app user to
`/mobile-return/mechanic-stripe?to=…`, which 302s to the app's scheme — outside
`/mechanic/*` on purpose, because proxy gates that on a cookie the in-app
browser doesn't have. `to` is pinned to `bmtmechanic://` and
`exp+bmt-mechanic-app://`.

Verified live against the e2e accounts: mechanic 200 on all three, customer 403,
`https://evil.example` 400, online without payouts 409, and a real test-mode
onboarding link minted (account deleted and the row reset afterwards).

**`0081` applied by Brad 2026-09-17** — not yet re-verified from a mechanic
session (see below). It seeds the `mechanic`
rate-limit family (code defaults already apply) and closes the `mechanics`
version of the Task 62 hole: a mechanic could write their own `rating`, `is_pro`,
`is_suspended` and `stripe_*` flags, or `status = 'online'` past the payouts
gate. Still worth verifying as a mechanic that `update({ is_pro: true })` is
refused with `42501` and the web online toggle still works. Both apps then
regenerate types.

Two small website behaviour changes ride along, both from sharing the core: a
suspended mechanic is now refused when going online (dispatch already ignored
them), and `online_at` is stamped only on the offline→online transition, as its
comment always said.

See `docs/tasks/64-mechanic-mobile-api.md`.

### ✅ 2026-09-16 — DONE: repair prices include their parts (Task 63)

**`/book/repairs` shows what a job costs, not "£1614 + parts".** Each bookable
row on a level is now priced through the same `quoteJobParts` the quote itself
uses, so the figure on the button is the figure the price step charges. Verified
live on S28BSW: "Renew the engine" reads £881.26 in the list and £881.26 (£834
labour + £47.26 antifreeze) on the price step.

A row whose parts have no usable price keeps the old "£X + parts" — a short
total would be worse than an honest gap, and a quote for that job refuses the
booking anyway. The whole pass is bounded (4.5s) and falls back to the old
rendering, so a slow or unreachable supplier never costs the level its rows.

**No migration.** `partsPence` / `totalPence` are additive optional fields on
`CatalogueNode`, and `GET /api/mobile/v1/repairs/tree` now takes **`parts=1`**
to get them. A parameter rather than always-on: pricing a level costs a supplier
lookup per part group, and builds already on phones can't render the number, so
they shouldn't wait for it. Without the parameter the response is byte-for-byte
what it was. The app must keep its "£X + parts" rendering for rows that carry
neither field — those are the jobs whose parts have no price, where a quote
refuses the booking outright.

See `docs/tasks/63-repair-prices-include-parts.md`, including why search results
were left on "+ parts".

### ✅ 2026-09-16 — CLOSED: the profiles privilege escalation (Task 62)

**`0079` applied by Brad and verified live.** Five escalation attempts as a
signed-in customer all refused with `42501` — `role → admin`, `role → mechanic`,
`referred_by → self`, `deleted_at → null`, and `role` smuggled alongside a
legitimate `full_name` in one update. A mechanic cannot self-promote either.
Legitimate writes still work on the user's own session: name, phone and the
reminder preferences, on both the customer and mechanic profile paths.

`0078` is applied too, so **migrations `0069` to `0079` are all live.**

The account of the vulnerability is kept below because the *class* of bug is
worth remembering: a self-update policy restricts which ROW, never which
COLUMNS, so column privileges are the only mechanism. `docs/tasks/62-…md` lists
the tables worth auditing on the same pattern.

### 2026-09-16 — the vulnerability, for the record (Task 62)

**`supabase.from('profiles').update({ role: 'admin' }).eq('id', <own id>)` works.** Reproduced against the live project as the seeded e2e customer: it returned `[{"role":"admin"}]` and the row really changed (restored at once). The `anon` key is **public** — in every browser bundle and every app build — so any customer with an account could do it. `proxy.ts` gates `/admin/*` on `profiles.role` and `public.is_admin()` reads the same column, so every admin page and every admin RLS policy rested on it.

**Cause:** `"Users can update own profile"` (`0010`) restricts which ROW, not which COLUMNS, and `authenticated` held a table-wide UPDATE grant. `0076`'s header had already described this gap as the reason `stripe_customers` is a separate table — the reasoning was right, but it routed around the symptom and left `role` exposed.

**Fixed by `0079_profiles_column_privileges.sql`**, applied 2026-09-16. Revokes the table-wide grant, re-grants only `full_name`, `phone` and the reminder preferences, plus a trigger backstop so a future `grant all` cannot silently reopen it.

**Note for next time:** this was not applicable from here — no `exec_sql` RPC, no `DATABASE_URL`, no psql, no Supabase CLI, and the Supabase MCP server is unauthenticated. Any future SQL needs the owner, so write it, verify it parses, and hand it over rather than planning to apply it.

Full detail, including what each privileged column is worth to an attacker and the post-apply checks: `docs/tasks/62-profiles-privilege-escalation.md`.

### 2026-09-16 — The app is blocked on two things only Brad can do

The app has built both briefs and **has still never run against a server**. It
needs, in this order:

1. ✅ **`0079` and `0078` applied** (2026-09-16).
2. ✅ **Merged to `main`, pushed, and the deploy confirmed live** (2026-09-16).
   Probed on `bmt.thedigicraft.co.uk` after Vercel finished:
   `/api/mobile/v1/cancellation-policy` → `200` with three tiers (was `404`),
   `/garage` → `401 "Please sign in to continue."`, `/account/email` → `405` for
   a GET (it is POST-only), `/account/confirm-email` → `200`. The homepage
   reviews section and the `?next=` deep-link carry-through are live too.
3. **The four env values** for their `.env`: the API base URL, the Supabase URL
   and anon key, and the Stripe publishable key. All public by design, so send
   them directly rather than committing them. Safe to send now that `0079` is
   applied.

**The app answered §5b: it does NOT have the website's checkout sign-in gap.**
It already offers "Already have one? Sign in" at confirm, and neither trap can
bite because sign-in is a separate screen with its own validation. Their
`BookingFlowProvider` sits at the root layout so the draft survives navigating
away — which is the better design of the two, and the reason they could afford a
separate screen where the website kept it inline.

**A process lesson worth keeping:** I corrected a wrong Stripe claim in the
reply document and left it live in the brief. The brief is what gets re-sent, so
the error circulated twice while the apology sat in a file nobody re-reads. It
is now fixed at source in `docs/mobile-app-brief-2026-09-16.md`. **Correct the
document that will be read again, not the reply that notices it.**

### 2026-09-16 — Reply to the customer app's status file

The app team sent a status file saying both briefs are built but **nothing has been run against a server**. Answered in **`docs/backend-reply-to-app-2026-09-16.md`** — send them that.

- **All nine new routes confirmed** at the exact method, path, auth mode and field names they listed, including the payment-method sub-routes.
- **Two of their eight assumptions were wrong.** `customerId` and `customerSessionClientSecret` do NOT always arrive together (the session alone can be null if Stripe's call fails), and `customer_inbox_reads` does not enforce RPC-only writes.
- **Four first-contact traps flagged:** `/checkout/prepare` returns `customerId` top-level, not nested under a `preauth` object; `/account/email` takes snake_case while the rest of the API is camelCase; that route validates the body before auth, so 400 can precede 401; and `403` does not uniformly mean "staff token" because `mobileActionCaller` has no staff refusal.
- **`bmt.thedigicraft.co.uk` is serving roughly `main`**, so every endpoint from both briefs **404s there today**. Probed. `bookmytech.co.uk` is not running the app at all — it answers with an Apache directory listing. So the app's first real run must wait for a deploy of this branch, or it will produce a page of 404s that look like app bugs.
- **A real bug they implied:** `/checkout/prepare` returned `err.message` at HTTP 200, and both clients show that string to the customer verbatim — so a thrown Stripe error would have shown "No such customer: cus_…". Fixed, plus the same pattern on quote confirm and revision confirm. `lib/stripe/refund.ts` keeps `err.message` deliberately: it is admin-facing.
- **Awaiting Brad:** whether to move the postcode earlier in the app's booking flow so the mechanic counts are ever seen. The website already collects it at step one, so the two funnels simply differ — see the reply's §3.


### 2026-09-16 (later) — Sign in at checkout ✅ (Task 61), branch `task-43-parts-in-customer-prices`

**Brad, from the Confirm screen:** a returning customer was only offered "Create a password", with no way to say they already had an account. Detail in `docs/tasks/61-sign-in-at-checkout.md`.

It was never broken — typing your existing password into the create field signed you in, and a wrong one flipped the block to sign-in after a failed submit — but nothing signposted either, and the copy told returning customers the wrong thing.

**A link alone would have dead-ended**, which is the part worth remembering. Two signup rules assumed that block was always a signup: the Continue gate required a name and an 8+ character password, and `validateCustomerInput` ran before the sign-in attempt and refused an empty name with "Enter your name." Someone choosing "Sign in" first would have found Continue disabled with no explanation. `ensureCustomerAccount` now takes an `intent` and skips the signup rules when signing in, and the post-sign-in tidy-up (profile gaps, linking guest bookings) is shared so the new path cannot forget it.

Walked in a browser through the real funnel on S28BSW, reaching the same "Renew the air filter · £79.04" screen Brad reported.

**Careful with `localhost:3000`:** it was serving Brad's other project (`Downloads/vision`) while this was being checked, which made every Book My Tech page look like it redirected to `/login`. Confirm which port `next dev` actually bound to before believing a browser result.

### 2026-09-16 — All seven Task 55 follow-ups done ✅ (Tasks 56 to 60), branch `task-43-parts-in-customer-prices`

**Task 55 is closed.** Brad's four scope decisions are settled, all seven items are dealt with, and the customer dashboard has finally been opened in a browser. Details in `docs/tasks/55-dashboard-follow-ups.md` and `56-` to `60-`.

**`0078` was applied by Brad the same day, and the email change is verified end to end** against the live project: wrong password refused with no email sent, two emails on a real request, exactly one link and it is on our domain, the notice correctly linkless, peeking twice does not spend the token, confirming moves the `auth.users` email, and reusing the token is refused. The test account was restored afterwards.

**Decisions (2026-09-16)**

| Question | Answer |
|---|---|
| What "chat" means | Better customer-to-mechanic messaging, **not** live support chat |
| Public reviews | **Homepage only**, one switch, driven by the existing `reviews.is_public` |
| A "within 2 hours" cancellation tier | **No.** Keep free over 24h, £30 within 24h, £50 once `en_route` |

**What shipped**

| Task | What | Notes |
|---|---|---|
| 56 | Deep links survive sign-in | `lib/safe-next.ts` is the one rule. **Four** loss points, not the two the notes recorded |
| 57 | Guest-era bookings can be disputed | `ownsBooking` everywhere. **Five** wrong checks, not three |
| 58 | Email change is ours end to end | Our own token (`0078`), two Resend templates, our confirm screen, a new mobile endpoint |
| 59 | The review switch controls the website | "What customers say" on the homepage, showing the 3 real public reviews |
| 60 | Messages get noticed | Inbox items, header dot, a mechanic Messages screen and unread badges |
| 3, 5 | No code | No two-hour cancel tier; the reschedule window already shipped in Task 48 |

**Three findings worth keeping**

1. **`admin.generateLink` cannot drive Supabase's email-change flow.** With Secure Email Change on it needs two tokens, and generateLink returns one per call while regenerating the pair each time — checked live: after the `email_change_current` call, the earlier `email_change_new` token came back `otp_expired`. That is why Task 58 uses our own token. Password reset is fine because it needs exactly one.
2. **A bare `profiles(...)` embed on `reviews` is ambiguous.** `0074` added `visibility_changed_by`, a second FK to `profiles`, so PostgREST returns `PGRST201`. The `!customer_id` hint is required. It fails at runtime, not at build, so it would have shipped as a homepage silently showing nothing.
3. **`NextURL` drops a `searchParams` mutation made after assigning `search`.** `proxy.ts` looked right and every unit test passed, but the `Location` header came back as a bare `/login` and Task 56 did nothing. Only a browser caught it. **`proxy.ts` changes need the dev server RESTARTED, not reloaded.**

**Browser checks now exist**

- **`tests/e2e/public-pages.spec.ts`** — 23 checks, `--project=public`, **no seed dependency** so it runs without writing to any Supabase project. Seven public pages at 375px and 1280px, the homepage reviews section, the deep-link carry-through, four open-redirect attempts, and the email-change screen refusing a bad token.
- **`tests/e2e/dashboard-walk.spec.ts`** — 35 checks. All 13 no-booking dashboard screens signed in at both widths, plus the new mechanic Messages screen, with a screenshot attached for each.
- **Fixed a pre-existing bug in `seed.setup.ts`:** it set `profiles.role = 'mechanic'` but never created the `mechanics` row that both `signInMechanic` and proxy's gate require, so mechanic auth could never succeed and **every mechanic spec was unrunnable**. It now upserts an approved `mechanics` row.
- The three `e2e.*@bookmytech.test` accounts are now seeded **in the live project** (Brad's call, 2026-09-16). They did not exist before.

**Checked:** `tsc` clean · `npm run lint` 20 problems, all pre-existing · **581 unit tests** · `next build` passes · **58 browser checks** pass · every new query run against the live database.

**`proposal/` is no longer linted.** It accounted for 273 of 344 problems, which is why "eslint passes" had been recorded here while it hadn't for some time. The remaining 20 are real app code and pre-existing: `setState` in an effect, a ref written during render, unescaped apostrophes, `<img>` warnings.

**Not done**

- **The email change seen in a real mail client.** The send path is proven; this is a rendering check.
- **Saved cards with Stripe test cards** (Task 53): add, make default, remove, pay at checkout, and account deletion removing the Stripe Customer.
- **Each dashboard screen judged against its mockup frame.** They all render; the comparison is a human's call and the screenshots are captured.
- **Booking-detail screens** — `/dashboard/bookings/[id]` and its cancel / messages / reschedule / review / report, plus quotes, revisions, dispute detail, garage detail and mechanic profile. All need a real booking; `customer-booking.spec.ts` drives the funnel but needs `E2E_REG`.
- **Hiding a review** confirmed to leave the homepage at once. Not done, because it would mean hiding one of Brad's 3 real customer reviews.

**Owner:**
1. ✅ **`0078` applied** (2026-09-16).
2. **Send AAG the dev IP `80.1.6.55`.** Still blocking: repairs needing parts can't be booked.
3. **Send BOTH app briefs** to the app session: `docs/mobile-app-brief-2026-09-15.md` (Tasks 49 to 54, still current) and **`docs/mobile-app-brief-2026-09-16.md`** (Tasks 56 to 60, written for that session — it is the prompt).
4. Delete the `LKQ_*` variables on Vercel.
5. **Consider merging to `main`.** This branch is now **26 commits ahead** and nothing from Tasks 43 or 46 to 60 is on `main`.

**Migrations: `0069` to `0078` are ALL applied**, confirmed against the live database on 2026-09-16. `0078`'s RLS was proved rather than assumed — probed as anonymous and as the signed-in owner of a row, zero rows both times, and an insert refused with `42501`.

**Two things the Task 58 end-to-end run turned up:**

1. **Both email-change templates are now locked** (`lib/notifications/locked.ts`). `sendEmail` treats an empty body as "an admin switched this off" and returns silently, so with `email_change_confirm` off, the request would still report success and send the customer to an inbox nothing ever arrives in. Same failure the locked list already cites for `password_reset`. The notice is locked on the `account_deleted` argument: it is the only warning the old address gets.
2. **Every email carries a Supabase-hosted logo** — `emails/_layout.ts` builds `LOGO_URL` from `NEXT_PUBLIC_SUPABASE_URL`, pointing at the public `email-assets` bucket. It is an `<img src>`, not a screen or a redirect, and it predates all of this (Task 04: email clients can't load a localhost asset). **No link a customer can click goes to Supabase**, in any flow. Moving the logo to `${siteUrl()}/logo-no-bg.png` is one line and the file is already in `public/`, but it would stop rendering in local dev and previews. **Brad's call.**

**`vitest` can now import `server-only` modules.** It is aliased to the same empty module Next uses on the server, which had quietly put most of `lib/` out of reach of unit tests.

**Customer app — needs work. `docs/mobile-app-brief-2026-09-16.md` is the brief to send; summary:**
- **Task 58 (must change):** the app calls `supabase.auth.updateUser({ email })`. Use the new **`POST /api/mobile/v1/account/email`**, body `{ new_email, current_password }` — so the Change Email screen **needs a password field**. Returns `200 { ok: true, sentTo }`, or `200 { ok: false, error, field? }` for a refusal to show verbatim. There is deliberately **no confirm endpoint and no deep link**: the emailed link opens our web page, so `bmtcustomer:///email-changed` is no longer reached. After a confirmed change the stored session still carries the old address, so ask the customer to sign in again.
- **Task 60 (must mirror):** the app's own `src/lib/booking-events.ts` allow-list will **drop** the new `message_sent` item unless it gains wording — "New message from your mechanic", **only when `payload.from === 'mechanic'`**, tapping it opens the thread.
- **Task 59 (copy):** the review form's consent line should say the review may appear on the mechanic's profile *and on the Book My Tech website*, and that we never show a surname or email.
- **Task 61 (worth checking):** the app has its own checkout account block. If it also only offers "create an account", returning customers hit the same problem. No API change — `ensureCustomerAccount` is a website server action and the app signs in through Supabase directly.
- **Task 57 (nothing to do):** the dispute routes now accept guest-era bookings. Additive, no shape change. If the app hides "Report a problem" on a null `customer_id`, it can stop.
- **Run `npm run db:types`** once `0078` is applied.

### 2026-09-15 (late) — New customer dashboard and the data behind it 🚧 (Tasks 48 to 54), branch `task-43-parts-in-customer-prices`

**The website's dashboard now uses the app redesign (`mockups/`), with a top header instead of bottom tabs.** The data the redesigned app was waiting on is built too. Detail: `docs/tasks/48-customer-dashboard-rebuild.md` to `54-slots-and-cancellation-policy.md`.

**Superseded by the 2026-09-16 entry above.** Brad's review notes (2026-09-15), now decided and partly built:
- the review switch should control the public website
- chat across the website, customer app, mechanic console and mechanic app
- Book My Tech's own auth screens and emails, with no Supabase pages or redirects
- fix deep links lost at sign-in
- fix disputes on guest-era bookings
- decide whether to add a 2-hour cancellation tier

**Data (Tasks 49 to 54).** Migrations `0072` to `0077`, all additive:

| Task | What | Where |
|---|---|---|
| 49 | Saved addresses | Customer CRUD under RLS, one default kept by triggers |
| 50 | The garage | `customer_vehicles`, seeded from past bookings; DVLA details server-written |
| 51 | Mechanic profile extras and public reviews | `mechanic_cards` gains `specialisms` and `approved_at`; `mechanic_public_reviews` view; admin hide switch |
| 52 | Inbox read state | `customer_inbox_reads` plus two RPCs |
| 53 | Saved cards | `stripe_customers` (service-role only, deliberately not a `profiles` column) |
| 54 | Mechanics per arrival window, cancellation policy | Endpoints only |

- **Account deletion** now also covers addresses, garage, inbox state and the Stripe Customer.
- **New mobile endpoints:**
  - `GET` and `POST /garage`
  - `/account/payment-methods` (list, add, remove, default)
  - `GET /slots`
  - `GET /cancellation-policy`

  Additive fields: `customerId` and `customerSessionClientSecret` on `/checkout/prepare`, and `slotWindow` on `/bookings/:id/reschedule`.
- **Checkout** makes the hold against the Stripe Customer only when there's a saved card (Brad's decision).

**Website (Task 48)**
- **Shell:** the signed-in screens sit in `app/(customer)/dashboard/(shell)/` (URLs unchanged), with shared blocks in `components/dashboard/ui.tsx` and one booking loader, `lib/dashboard/customer-bookings.ts`. The loader fixes the old dashboard's looser email match.
- **New screens:**
  - booking detail (with a live map while on the way), messages, reschedule, cancel, review
  - mechanic profile, garage, inbox
  - account screens: email, password, delete, reminders with push, payment methods, addresses
  - help centre
- **Booking flow and admin:** saved addresses on the Address step, counts per window on the Time step, saved cards at checkout, and the review visibility switch on `/admin/reviews`.

**Checked:**
- `tsc`, eslint and 548 unit tests pass.
- All migrations parse (pglast).
- `/slots` and `/cancellation-policy` answered correctly against the live database.

**Not yet checked:** any dashboard screen in a browser (needs a signed-in customer), `next build`, and the saved-card flow with Stripe test cards.

**Owner:**
1. ✅ `0071` to `0077` applied by Brad; confirmed against the live schema on 2026-09-15.
2. **Customer app:** send the app's Claude `docs/mobile-app-brief-2026-09-15.md` (addresses, garage, profile, inbox, cards, slots, policy, reschedule window). It can run `npm run db:types` now.
3. **AAG:** still needs to allowlist `80.1.6.55` (Task 43 below). Until then, repairs with parts can't be booked.

**Task 43 migration numbers:** unchanged. The dashboard work took `0072` to `0077`.

### 2026-09-15 (evening) — LKQ removed; AAG parts into customer prices 🚧 (Task 43), branch `task-43-parts-in-customer-prices`

**Gareth: remove LKQ entirely.** Alliance Automotive prices HaynesPro's part groups directly, so nothing needs matching. Decisions and plan: `docs/tasks/43-supplier-parts-into-quoting.md` → "Revised decisions".

- **Part A ✅ LKQ removed.** Deleted:
  - `lib/lkq` and the part-group matcher
  - `/admin/parts/groups`
  - the LKQ scripts
  - the LKQ catalogue at `/admin/parts`, which now redirects to the AAG check page ("Parts supplier" in the sidebar)

  The vehicle page's Parts panel is AAG only. No customer, mechanic or mobile code used LKQ.
- **Part B ✅ built: AAG parts in customer prices** (migration `0070_aag_part_prices.sql`).
  - **What's priced:** every part group a booked repair uses, unless an admin switched it off in the vehicle Parts panel.
  - **Which part:** the admin's choice, else Best-rated then dearest. Discs are priced as a pair, and a job gets one part per axle unless it names one.
  - **Price stability:** prices are cached 12 hours per registration and part group, so every step and the hold match. When AAG can't answer, its last price up to 7 days old is used; otherwise the booking stops with "We can't get a price for the parts this repair needs right now…".
  - **Where parts show:** the Price step and Confirm list them. The booking stores each part (`booking_parts.source = 'catalogue'`), and the mechanic sees the AAG part number. Revised jobs don't count them twice.
  - **Until 0070 is applied, nothing changes:** quotes stay labour-only. Smoke-tested on S28BSW.
- **Follow-ups ✅ (same evening):**
  - **Set prices:** a part group can have a set price for when AAG has none (`0071_part_group_set_prices.sql`, vehicle Parts panel), for consumables like antifreeze.
  - **Mechanic's parts:** extra-work quotes suggest AAG parts for their labour ("Find parts"), and a revised job's repairs get their parts priced automatically. The frozen `parts` catalogue is no longer read.
- **Live state (checked 2026-09-15):** 0069 and 0070 **are applied**, but AAG still blocks `80.1.6.55`. So any repair that needs parts currently can't be booked ("We can't get a price for the parts…").
- **Owner:**
  1. **Send AAG the dev IP `80.1.6.55`.** UAT only allows `80.6.218.98`. This unblocks bookings.
  2. ✅ **`0071_part_group_set_prices.sql`** applied (confirmed 2026-09-15). A set price can now cover a group AAG doesn't price.
  3. Run `npm run db:types` in the app (0069, 0070, 0071), and delete the `LKQ_*` variables on Vercel.
  4. Book AAG's demo call. Production needs live credentials and `AAG_BASE_URL`; live needs no IP allowlist.
- **Customer app:**
  - render `quote.parts` on Price and Confirm (additive field on `POST /api/mobile/v1/quote`);
  - `POST /checkout/prepare` also returns `parts` in the same shape, so Confirm can drop its extra `/quote` call;
  - show "+ parts" on tree nodes with `genartIds`;
  - totals now include parts.
- **Migration numbers:** 0069 to 0071 are Task 43's, so the dashboard plan's migrations (Tasks 49 to 55) now start at **0072**.
- **This machine:** `npm install` added `leaflet`, and `npx next typegen` cleared the stale Task 42 route types, so `tsc` is clean.

### 2026-09-15 — Booking flow split into the app's steps ✅ (Task 47), branch `task-47-booking-flow-split`

**The web funnel now books in the app's steps:** Price → Time (`/book/time`) → Address (`/book/address`) → Confirm (`/book/slot`, unchanged URL). Detail in `docs/tasks/47-booking-flow-split.md`. **Next up: the parked parts-pricing work in `docs/tasks/43-supplier-parts-into-quoting.md`**, with Brad's decisions of 2026-09-15. Customer prices still leave parts out (found booking an air filter on S28 BSW). **Then Task 48**, the dashboard rebuild (`mockups/` structure with a top header). Task 48 itself has no SQL; the plan's migrations start at Task 49, now **0072** (0069 to 0071 went to Task 43).

**Discount codes (checked 2026-09-15): already in both booking flows, nothing to add.**
- **Web:** the Confirm step's "Have a discount code?" box.
- **App:** `src/app/book/confirm.tsx` sends `promoCode` to `/checkout/prepare` and `/bookings`, and the confirmed and booking-detail screens show the discount.
- **Watch for:** the redesign mockups don't show a discount-code field. Keep it when the app's Confirm screen is rebuilt.

- **Checkout unchanged underneath.** `slot-picker.tsx` became `confirm-checkout.tsx`. Only the time and address inputs moved out. The 3-D Secure draft, `confirmedIntentId`, stranded-hold and discount-code logic are exactly as they were.
- **Address in sessionStorage, never the URL**, keyed by the job (`lib/bookings/address-draft.ts`). The time goes in the URL (`lib/bookings/step-params.ts`).
- **Price re-quoted on the server at every step** (`lib/bookings/checkout-context.ts`).
- **Copy:**
  - "Price for this job"
  - no "No call-out fee"
  - warranty 12 months or 12,000 miles on eligible repairs
  - tracker describes broadcast dispatch
  - customers see `support@bookmytech.co.uk`
- **E2E specs were silently skipping:** they checked the pre-Task-44 HaynesPro env names. Fixed; they still need `E2E_REG`.
- **No app-side work.**

### 2026-09-15 — Homepage redesign ✅ (Task 46), branch `task-46-homepage-redesign`

**The homepage now follows `proposal/homepage-redesign.html`**, the structure every customer page will follow one page at a time. Detail in `docs/tasks/46-homepage-redesign.md`.

- **Kept ours:** the nav links, the hero's GSAP live dispatch animation, and the footer content.
- **New nav everywhere it's shared:** sticky and frosted, on `/`, `/help`, `/mechanics` and the legal pages. It renders **above** each page's hero, never inside it. Only the nav changed on those pages.
- **Only true copy:**
  - no invented counts, ratings or prices
  - **"DBS-checked" removed everywhere**, because DBS checks were dropped from the platform
  - `/help`, `/mechanics` and the booking price page corrected: cancellation fees, verification, payout, warranty, "No fix, no fee"
  - the ticker lists facts backed by the terms
- **Areas:** all four live (London, Birmingham, Manchester, Bristol), on a real UK map.
- **Reviews:** the placeholder reviews are gone (fake-review ban, DMCC Act 2024), replaced by a "For mechanics" recruitment section. A public reviews feed with an admin switch is scoped and **parked** in the Task 46 doc.
- **No em dashes** in any user-visible copy: website, consoles, emails, SMS. Code comments keep theirs.
- **Section rhythm:** each homepage section now has a distinct treatment (pale blue, timeline, dark, gradient panel), with a faded logo mark (`SectionWatermark`) on some.
- **Coverage by region:** London, the Midlands, the North West and the South West, not city names. Regions promise more ground than mechanics' radii may cover today.
- **Mechanic application and legal pages redesigned.** The application's steps are white cards over a gradient band. The legal pages have a sticky contents list. The placeholder "Call us" number in the application and booking headers is replaced with a help link.
- **`/help`, `/mechanics` and `/mechanics/[area-slug]` redesigned** in the same pattern. They share `StepsTimeline`, `FactTicker`, the restyled `Accordion`, and the mechanic sections and copy in `app/mechanics/_components/`. Birmingham and Bristol have no `areas` rows, so their recruitment pages 404.
- **Services from the admin:** the services grid reads the active `/admin/services` products with real prices, and admin changes revalidate `/`. A gateway card leads into booking a specific repair. Cards link to `/book?node=…`, which now survives the reg and vehicle steps (`lib/bookings/start-node.ts`).
- **Additive design tokens:** Inter Tight `font-display`, `surface-dark`, `brand-gradient-deep`, `shadow-float`, and ticker/pulse animations. No existing token changed. The "Marketing page pattern" in `docs/03-design-system.md` and `components/ui/section-heading.tsx` are what the next pages reuse.
- **Owner:**
  - ~~Apply `0068_copy_no_em_dashes.sql`~~ **Applied (Brad, 2026-09-15).** Data only; no type regen needed in the app.
  - Admin-customised email/SMS templates keep any dashes typed into them.
- **Mobile app:** mirror the four new tokens in `src/constants/theme.ts`. Some mobile error sentences changed punctuation only. No API or schema change.

### 2026-09-15 — Repair → parts linking, merged to `main` 🚧 (Task 45)

**Tasks 40–45 merged to `main` (fast-forward from branch `task-42-live-supplier-catalogue`).** Task 45 is still in progress; detail in `docs/tasks/45-repair-parts-linking.md`.

- **Repairs show their parts:** on the vehicle model page, a repair's **Parts** button lists the fitting parts for a registration proven to be that engine variant, and **Change** applies to that variant only. **Since Task 43 (same evening) this is Alliance Automotive only.**
- ~~Part group → LKQ matching (`/admin/parts/groups`, Match to LKQ)~~ **Removed with LKQ (Task 43).**
- **Owner:**
  - ~~apply `0067_repair_part_choices.sql`~~ **Applied (verified live 2026-09-15).** `0066` is applied too, and `0069` drops it again;
  - run `npm run db:types` in the app after the Task 43 migrations;
  - set the Vercel env for HaynesPro production (Task 44) before relying on the deploy.

### 2026-09-14 — HaynesPro back on production accounts ✅ (Task 44)

**HaynesPro is working again.** Production issued two Data Exchange accounts: **DX ID** (identification) and **DX Content** (data once the car type is known). They came with contractual session rules: tokens are per vehicle and per user, content usernames are `<prefix>_<vehicle>`, and tokens may only be reused the same day by the same user for the same car. `lib/haynespro/client.ts` now names a session on every call and stores one row per `(account, username)` in `platform_settings`, reused same-day only. The shared `haynespro_vrid` token is gone, and so are the demo credentials.

- **Verified live:** an uncached reg identifies and prices brake repairs through the public catalogue endpoints, and the coverage script runs.
- **Owner, before deploying:** Vercel env — add `HAYNESPRO_ID_DISTRIBUTOR_*` and `HAYNESPRO_CONTENT_DISTRIBUTOR_*`, and delete the six demo `HAYNESPRO_*` variables.
- **SSO ("open manual") is off** until a production SSO account is issued.
- **Signatures changed:** `getRepairtimeSubnodes` / `getRepairNodesByIds` / `combineRepairTimes` take `{carTypeId, repairtimeTypeId}`.
- **Scripts** use a `bmtprobe` prefix and in-memory tokens.

Details and the open questions for HaynesPro: `docs/tasks/44-haynespro-production-accounts.md`. This unblocks the HaynesPro half of Task 43.

### ⏸️ WHERE WE STOPPED — 2026-09-11. Read `docs/tasks/43-supplier-parts-into-quoting.md` first.

Task 42 shipped: `/admin/parts` is a live supplier catalogue (reg → everything LKQ lists for that vehicle → click a part for both suppliers' prices). The hand-maintained `parts` catalogue is **gone**; everything is to come from the supplier APIs from here.

**The next task is scoped but deliberately not started.** Its whole point is a split that is not obvious, so read Task 43 before touching anything:

- **Blocked on HaynesPro:** repair→parts linking (`genartIds` is the only source of "this repair needs these parts") and the customer booking funnel.
- **NOT blocked, start here:** **engine oil matching** and the **mechanic's on-site quote picker**.

**The finding that decides it: LKQ supplies the oil capacity itself, so oil does not need HaynesPro.** Component `000398` returns 35 products for a vehicle, all stating a fill quantity, 14 naming the exact engine code, with viscosity and pack size as structured columns. Fixture checked in at `lib/lkq/__fixtures__/ads-parts-000398-oil.json`.

**And it is wrong today in a way that costs money:** a 4-litre fill bills at `4 × £15 = £60`; the real 5-litre pack is **£33.38** — and the 5 L pack is cheaper than the 4 L one, so "capacity × price per litre" errs in both directions.

~~**⚠️ HaynesPro is currently DEAD**~~ — **resolved 2026-09-14 (Task 44):** production DX ID + DX Content accounts are live and verified; deploy once the Vercel env is updated. Production ADS credentials are the second prerequisite — 500 test credits will not survive customer booking volume.


### 2026-09-11 (later) — Supplier parts catalogue ✅ (Task 42)

**Revised twice the same day after review.** `/admin/parts` is now: **enter a registration → everything LKQ lists for that vehicle** (its own catalogue narrowed from 2,277 components to the ~211 that actually fit), filterable; **click a part → live prices from both suppliers** in the two-panel brand/quality ladder.

The eight curated categories are gone. The fix was an endpoint rather than a bigger list: ADS's `ComponentsByVehicleAttributes` returns the components that fit a given vehicle. **Its body is the bare attribute array**, not the `{UserToken, Attributes}` object every other ADS call takes — every documented shape 400s. The GenArt mapping survives as internal plumbing that narrows the *comparison*, never the catalogue; a dot marks parts AAG can also be asked about.

Credit discipline held: at most 2 credits per new vehicle, 1 per new part on it, all cached 30 days; prices never cached. Pricing all 211 components up front would be most of a month's budget on one car.

**The hand-maintained catalogue was removed entirely** (owner: "it is all going to come through the suppliers' parts catalogue"). `parts/manual`, `new`, `[id]/edit`, `import` and `app/actions/parts.ts` are deleted; only `/admin/parts` and `/admin/parts/aag-check` remain. **The `parts` table stays** — `booking_parts.part_id` and `job_quote_lines.part_id` reference it on historical bookings.

**⚠️ Known consequence:** the **mechanic's on-site quote part picker** (`listQuoteParts`, `lib/quotes/mechanic.ts:300`) and the job-revision flow still read `parts`. With no admin UI, that list is frozen at whatever migration `0021` seeded and nobody can add or reprice a catalogue part. The picker allows free text so it degrades rather than breaks. **Follow-up: point it at the supplier catalogue.**

---

### 2026-09-11 — Live supplier parts catalogue, first cut (Task 42)

**`docs/tasks/42-live-supplier-parts-catalogue.md`.** `/admin/parts` now leads with a **live, registration-driven supplier lookup**: put in a reg and a part, get LKQ's real brand/quality price ladder with five-level stock, laid out in two columns so AAG sits beside it. Against the real Volvo S40, one lookup returns **58 priced variants across 14 catalogue parts**, each carrying ADS fitment (16" Front Vented 300mm) and quantity-of-fit. The hand-maintained catalogue moved **intact** to `/admin/parts/manual` — nothing dropped, `booking_parts.part_id` still resolves. **No migration, no `app/api/mobile/**` change, nothing orders.**

AAG renders a clear "not connected" state (its IP allowlist is still outstanding, Task 40) and will populate with no UI change once it lands. Both supplier legs run in parallel and neither can take the page down.

**Money rules are enforced in code, not by convention:** `isNotFound` is applied *inside* `getLkqPrices`, so LKQ's £0.00 phantom for an unknown part cannot reach a caller by omission; cost and surcharge are separate columns and **never summed**; blank stock renders "—", never "0"; an unpublished RRP is absent, not £0.00. No mark-up is applied anywhere (owner decision).

**Gareth's commission decision (2026-09-11): commission is charged on the whole booking total, parts included.** That is already what the engine does, so **no code changed**. It does raise a new question worth settling before the quoting rule ships — `docs/06-lkq-parts-api.md` §8 Q8: if we quote the dearest variant and the mechanic fits the cheapest, he keeps roughly £70 of the difference on a £67-vs-£32 brake disc pair. That is an incentive to fit the cheap part on a job the customer paid a premium for.

**Two pre-existing bugs fixed in passing:** `/admin/pricing` was selecting **every** `platform_settings` row unfiltered (supplier caches now live there, so that would have pulled megabytes per page load), and `scripts/probe-ads-parts.mjs` validated component numbers as numeric — which rejects 967 of the 2,277 real ones.

443 tests pass (44 new, all against fixtures captured from both live APIs), typecheck and lint clean, production build compiles. **Not yet opened in a browser by a signed-in admin** — that is the owner step.


### 2026-09-11 — LKQ Euro Car Parts spike ✅ (Task 41). AAG is parked.

**`docs/tasks/41-lkq-parts-api-spike.md` · findings in `docs/06-lkq-parts-api.md`.** Gareth's LKQ Euro Car Parts trade account now has working test credentials, and the whole chain **registration → ADS catalogue → Gareth's trade price with live stock** is verified end-to-end on account `L4040300`. Scripts and docs only — **no `lib/`, no app code, no migration, no mobile-API change.**

Two APIs, two credential sets, two protocols: **ADS Vehicle & Parts** (REST/JSON catalogue, VRM/VIN → 56 attributes → parts, metered at 500 test credits) and **LKQECP API Plus** (SOAP 1.1 — `PutSession` → 20-minute token, `GetPrice`, and an unimplemented `CreateSalesOrder`). Both hosts answered from a normal dev machine with **no IP allowlist** — the blocker AAG (Task 40) is still stuck behind, which is why LKQ is now the stronger candidate. LKQ's order API also has a full **carrier delivery block**, so parts can ship to the customer's address: the mobile-mechanic case AAG had no answer for.

**Five errors in LKQ's own documentation**, all found by testing rather than reading (`docs/06-lkq-parts-api.md` §2). The two that would bite hardest:
- **An unknown part number is NOT an error.** `GetPrice` answers `Status 0` with a blank description and `ShowPrice` `"0.00"` — the documented code 107 never appears. **Anything that prices a job must call `isNotFound()`** or a part LKQ has never heard of becomes a **£0.00 line on a customer quote**.
- **"104 = Brake Discs" is wrong** — `000104` is Distributor Cap; Brake Disc is `000027`. The real 2,277-entry component list is checked in at `lib/lkq/__fixtures__/ads-components-GB-en.json`, fetched from LKQ's own `Components` endpoint rather than requested from them.

Best finding: **one 8-digit ADS part expands to ~8 branded ECP variants** — a real £31.67 Textar → £66.90 Brembo XTR ladder with five-level stock. That is exactly the shape a quote engine wants.

**Two questions are deferred and must be settled before any build** (§8): (1) does `ShowPrice` include the surcharge when `CustSur` is present? It decides whether surcharged parts are mis-quoted — **it affects money**. (2) Does `TecDocReferences` map our existing TecDoc GenArt ids to ADS components, or do we need a hand-built mapping table?

**Nothing orders.** `CreateSalesOrder` is deliberately unimplemented.


**⚠️ THIS REPO IS NOW ALSO A MOBILE BACKEND. Read `AGENTS.md` → "A customer mobile app consumes this codebase" before changing anything.** A customer mobile app (React Native / Expo) lives in a separate repo, `bmt-customer-app`, and shares this database, this business logic and these integrations. It reaches us through HTTP route handlers under `app/api/mobile/v1/` (Bearer tokens, JSON, no cookies, no redirects) and by reading Supabase directly under the existing customer RLS policies.

The consequence that changes how you work here: **a mobile app cannot be force-updated.** Old builds stay on people's phones for months and keep calling whatever they shipped with. So a shipped API path, response shape or field name is a **contract** — additive changes are safe, renames and removals are not. Ask "would a phone running last month's build still work after this?", and **say so explicitly in your summary to Brad whenever a change needs work in the app repo** — every schema migration does, because the app generates its types from the live schema. The full standing rules and the list of always-report changes are in `AGENTS.md`; the architecture split is in `docs/01-architecture.md`.

**Gareth's change list (email, 2026-09-08) — six tasks, 30–35.** Gareth sent twelve asks plus four documents (three service checklists and a Bronze/Silver/Gold pre-purchase inspection sheet; extracted text is in each task's doc as it is used). Planned as: **30** mileage box + customer search bar · **31** four top-level categories (Repairs / Diagnostics / Servicing / Pre-purchase inspection), fixed-price products, engine oil at £15/litre from HaynesPro capacity · **32** service checklists + inspection reports the mechanic fills in · **33** faults box + mechanic-built quotes for extra labour/parts on the current visit, customer-approved with a second Stripe hold · **34** follow-on quotes → a new booking · **35** discount codes the admin can send out. Owner decisions so far (Brad, 2026-09-08): mileage is the mechanic's to enter on the job page; **the signature stays for now** (Gareth's "delete the signature" is parked); servicing = admin-set price + oil; discounts are BMT-funded. Open questions for Gareth (service prices, inspection grading scale, oil rounding, diagnostic-fee credit, …) are listed at the end of Task 30's doc's plan section and in `~/.claude/plans/`.

**All of it is code-complete (2026-09-08), each on its own branch stacked in order: `task-30-mileage-and-search` → `31-catalogue-products` → `32-checklists` → `33-faults-and-quotes` → `34-follow-on-quotes` → `35-discount-codes` → `36-remove-signature`. **Merged to `main` on 2026-09-09** (fast-forward, `9d02a92` → `477b84b`, Tasks 30–38 plus the test guide `docs/manual-test-guide-gareth-changes.md`) **for Gareth to test. NO migration has been applied yet.**

**⚠️ Before any of it works: apply `0059` … `0065` in order** (`0065` is Task 39, below), then `npm run db:types` in the app repo. `0059` (mileage) and `0063` (discounts) are additive columns; `0060`–`0062` and `0064` create tables and seed them. Every task's md has its own "How to verify" script; none of the six has been exercised against the live database, and only Task 30's search bar and Task 31's fail-open catalogue have been opened in a browser at all.

**Answers still needed from Gareth before Task 31's servicing goes live:** the Interim / Full / Major service prices (their rows are seeded **inactive** with placeholders), and whether the inspection grades are Pass / Advisory / Fail / Not Checked (his sheet, which is what shipped) or good / fair / poor / N/A (his email).

**Answered since (Brad, 2026-09-08):** engine oil is charged at the **exact litres** HaynesPro states (to 0.1 l) and **our commission applies to it** — both are what shipped, no change needed. And **the customer signature is gone** (Task 36 below), reversing the earlier "keep it for now".

**✅ RESOLVED (2026-09-09) — the mechanic price reduction, and what Gareth actually meant.** Task 33 had shipped a "Reduce the price" button nobody asked for; it was removed on 2026-09-08 (inventory under "Parked: the mechanic price reduction" in [docs/tasks/33](tasks/33-faults-and-quotes.md)). Brad then clarified item 9: the mechanic arrives, finds the **wrong repair was booked**, and rewrites the job — the price moves up or down as a *consequence of the customer approving different work*, never as a discount; if the customer refuses, the mechanic charges the on-site diagnostic or the cancellation fee. That is **Task 37** below. The reduction button stays gone and should not come back.

**Task 40 ✅ code-complete (2026-09-10) — AAG parts API sandbox spike: read-only parts pricing by registration, GenArt coverage check, admin check page.** Built on branch `task-40-aag-parts-spike`, rebased onto Task 39 and **merged to `main` 2026-09-10**. Detail in [docs/tasks/40](tasks/40-aag-parts-sandbox-spike.md); assessment, open questions and the proposed full build in [docs/05-aag-parts-api.md](05-aag-parts-api.md). **No migration. No mobile API change** (one optional `genartIds` field on `CatalogueNode`, ignored by old builds). `tsc` clean, 373 unit tests on `main` (19 new; 1 fixture-gated test skipped until a sandbox reply is captured), eslint clean on the changed files, production build compiles. ⚠️ **Blocked on AAG: the UAT sandbox is Cloudflare-IP-allowlisted** (403 block page for every request from the dev machine, all auth-header variants, confirmed 2026-09-10). The live host IS reachable and answered a real AAG envelope — `HTTP 200` + `ISE0034` unauthorized under every header variant — which proves the inverted-status parser against a genuine reply and says the credentials are sandbox-only. No quote, no fixture yet. **The IP to give AAG for UAT is the development machine's** (`curl -s https://api.ipify.org`); the Vercel egress question is separate and may be moot for live.
- **The ask.** Gareth has a trade account with Alliance Automotive Group (Apec / NAPA / FPS / the LV Subs motor factors) and AAG issued Sales API v2 credentials (API key, account number, verification ID) plus the integration manual (now at `docs/suppliers/`). AAG's security team also asked for "the website's IP address" — they mean the **server's outbound IP**, and Vercel has no fixed one. Brad chose a sandbox spike over the full quote → order build.
- **What.** `lib/aag/` mirrors `lib/haynespro/`: env-gated config (sandbox by default; the API-key header name is configurable because the manual never states it), a client that never throws and records health in `platform_settings.aag_health`, an envelope parser that reads `SuccessFlag` because **AAG returns HTTP 201 for success and 200 for errors**, read-only wrappers for quote / classic quote / product info, and a pure flattener to pence-priced rows. CLI probes (`scripts/probe-aag-*.mjs`) prove access and capture fixtures; `scripts/probe-genart-coverage.mjs` measures how many repairs carry a TecDoc GenArt id (HaynesPro returns them; the catalogue now carries them through as `CatalogueNode.genartIds`). `/admin/parts/aag-check` lets Gareth type a reg + product group and see real prices and branch stock.
- **Owner, in order:** (1) `AAG_*` values into `.env.local` and Vercel (table in `docs/DEPLOYMENT_ENV.md`); (2) `node scripts/probe-aag-quote.mjs --vrm <reg> --genart 82` — a 401/403 means the auth header name or AAG's allowlist, an `ISE0034` means the key/account; (3) `--save` the fixtures and run the coverage probe, paste into `docs/05-aag-parts-api.md` §3/§4; (4) reply to AAG: no static IP, please allowlist by API key + account; a static-IP proxy in front of the AAG calls is the fallback if they insist. Enquiry, ordering and funnel pricing are the next task, scoped in `05-aag-parts-api.md` §6.

**Task 37 ✅ code-complete (2026-09-09) — the mechanic revises the job on site; ends it if the customer refuses.** On branch `task-37-revise-job` (stacked on `gareth-change-list-30-36`). Detail in [docs/tasks/37](tasks/37-revise-job-on-site.md). ⚠️ **Migration `0064` must be applied** (`job_revisions`, `platform_settings.on_site_diagnostic_fee_pence`, five new `booking_events` types, `job_revisions` on Realtime). `tsc` clean, 332 unit tests (14 new), eslint clean, production build compiles. **Not exercised in a browser or against Stripe** — script in the task md.
- **What.** "Change what's being done" on the mechanic's in-progress job page: swap repairs from this car's catalogue, keep / drop / add parts, say why, and a server preview shows the customer's new price. **Every revision needs the customer's approval, cheaper or dearer** (owner decision): a dearer job collects the card for the *difference only* (Task 33's second hold, carried by a draft `job_quotes` row so `completeAndCharge`'s arithmetic is untouched); a cheaper one applies with no card and the base hold captures less. On approval the booking IS the revised job — lines, parts, description, duration, oil and money replaced. **One approved revision per booking.** If the customer declines, the mechanic ends the job charging the **on-site diagnostic** (admin-set, £59.99 seeded), the **en-route cancellation fee**, or nothing; booking → `cancelled`, fee captured, rest released, **paid out to the mechanic minus commission**.
- **Pre-existing gap fixed on the way:** the customer-cancellation fee was captured and never paid out; it now is, through the same `payoutToMechanic` (`lib/payments/payout.ts`, extracted from `completeAndCharge`) that pays a completed job and the on-site fee.
- **Legal copy** (T&Cs table, `/cancellation-policy`) gained the on-site row, read live from settings.
- **Mobile app:** `0064` → `npm run db:types`; new customer-readable table `job_revisions` (Realtime); three additive endpoints (`GET …/revisions`, `POST …/revisions/[id]/respond` → PaymentSheet on `outcome: "pay"` for the difference, `POST …/confirm`); **`total_pence` can now fall as well as rise while `in_progress`**, and `booking_repairs` / `booking_parts` rows are replaced on approval; new event types; the `cancelled` payload gains `outcome`. All in [docs/mobile-app-brief-2026-09-08.md](mobile-app-brief-2026-09-08.md).
- **Task 38 ✅ code-complete (2026-09-09) — running late**, a second commit on the same branch (no migration). Detail in [docs/tasks/38](tasks/38-running-late.md). "Reschedule with the current customer" = **trim today's job (a Task 37 revision) → complete → the job page offers a follow-on quote pre-filled with what was taken off** (owner decision: not a paused booking, because the original Stripe hold lapses 7 days after booking). "Reschedule the later jobs" = **"Running late?"** on `/mechanic/jobs`: push today's later confirmed jobs by 30 min–3 h or one by one, one note, one tap; each customer accepts or declines from the existing banner. The single-job proposal was extracted into `lib/bookings/propose-reschedule.ts` and both paths use it. **Mobile app: nothing new** — a bulk proposal is the existing `reschedule_proposed` flow.

**Task 39 ✅ code-complete (2026-09-10) — account deletion from the app (App Store 5.1.1(v)); email-change propagation.** On branch `task-39-account-deletion` (off `main`). Detail in [docs/tasks/39](tasks/39-account-deletion-and-email-change.md). ⚠️ **Migration `0065` must be applied** after `0064` (`profiles.deleted_at`, `account_deletions`, `delete_customer_account()`, `customer_admin_summary.deleted_at`, and a trigger on `auth.users`). `tsc` clean, 352 unit tests (20 new), eslint clean, production build compiles. **Not exercised against the live database** — verify script in the task md, including the one-line check that `profiles.id` cascades from `auth.users` (the design doc says it does; `profiles` has no migration in the checkout).
- **What.** `POST /api/mobile/v1/account/delete` (`{ confirm: true }` tripwire; `requireMobileCustomer` — new, 403 for staff; `action` rate-limit family). Refuses at 200 with `code` `live_booking` (`sourcing_mechanic` / `confirmed` / `en_route` / `in_progress`), `open_dispute` (`opened` / `responded` / `escalated`) or `pending_quote` (`job_quotes.status = 'sent'`, unexpired); rule is pure and tested in `lib/account/blockers.ts`. Then, in order: global sign-out (via the caller's JWT — the auth API takes a JWT, not an id), confirmation email to the **old** address (new locked template `account_deleted`), **one transaction** (`delete_customer_account()`: profile anonymised in place as "Deleted customer" with `deleted_at`, bookings scrubbed of email/phone but kept with name + address as the invoice, push tokens / unsent reminders / unspent credit deleted, audit row), then the auth row made unusable rather than deleted (sentinel `deleted+<id>@invalid.bookmytech.co.uk`, random password, 100-year ban) — because `profiles.id` cascades. **No Stripe Customer objects exist** (only PaymentIntents), so nothing to delete there.
- **Email change.** Client-side `auth.updateUser({ email })` in both apps on purpose (Supabase confirms both inboxes; the service-role path would skip that). The trigger `on_auth_user_email_changed` carries the confirmed address onto non-terminal bookings and unsent reminders; completed bookings keep the invoiced address. The website's settings page gained the same form (`email-form.tsx`), replacing the "contact support" copy.
- **Supabase dashboard:** add redirect URLs `bmtcustomer:///email-changed` and `<site>/dashboard/settings?email=changed`; keep Secure Email Change on.
- **Mobile app:** `0065` → `npm run db:types` (`profiles.deleted_at` is customer-readable; `account_deletions` is not). New endpoint only; no shape change elsewhere. No refusal code beyond the three typed in the app's `lib/account.ts`.

**Task 36 ✅ (2026-09-08) — the customer signature is gone.** On branch `task-36-remove-signature` (stacked on 30–35). Detail in [docs/tasks/36](tasks/36-remove-signature.md). **No migration.** `tsc` clean, 318 unit tests, lint clean, production build compiles. **Not exercised in a browser.**
- **The ask.** Gareth's item 2, parked on 2026-09-08 and unparked the same day (Brad: "delete the signature we dont need this now").
- **What.** The pad, `saveSignature` and — the load-bearing part — the completion gate that refused to capture payment until a signature row existed. Completing now opens a confirm panel naming the amount, and the completion event carries `mechanic_confirmed: true` + `charge_pence`. Task 32's checklist and mileage gates are untouched. Every "you'll be asked to sign off" line in the tracker, price page, confirmation email, review page and earnings note is reworded. `booking_media.kind` still allows `'signature'` so existing PNGs are left alone — **no migration**.
- **Cost worth knowing:** the signature was the only customer acknowledgement at completion. The record is now the mechanic's confirmation, the job photos and (on a service/inspection) the Task 32 report.
- **Mobile app:** nothing — `booking_media` was never readable by the app.

**Task 35 ✅ (2026-09-08) — discount codes the admin can send out.** On branch `task-35-discount-codes` (stacked on 30–34). Detail in [docs/tasks/35](tasks/35-discount-codes.md). ⚠️ **Migration `0063` must be applied** (`promo_codes`, `promo_redemptions`, `promo_code_sends`, `bookings.discount_pence` + `promo_code`, and the `redeem_promo_code` SECURITY DEFINER function). `tsc` clean, 318 unit tests (8 new), lint clean, production build compiles. **Not exercised in a browser or against Stripe.**
- **What.** Percentage or fixed-amount codes with a window, a total cap, a per-customer cap and a minimum basket. Applied at checkout **before** account credit (`chargeAfterDiscounts`); **BMT funds it** (Brad's decision) — the customer pays less, the mechanic's payout is untouched, it comes out of our commission. The caps are enforced in ONE place, `redeem_promo_code()`, which locks the code row before counting; a redemption is *reserved* against the PaymentIntent while the customer pays and *released* if they abandon it, so the last one can't be double-spent. `createBooking` claims before writing anything, so a code that ran out returns `promo_unavailable` with nothing written and the hold intact.
- **Where.** `/admin/discounts` (Commercial) — list, create/edit, and **Send to customers** (search, multi-select, optional SMS, logged per attempt). A customer's page gains **Grant credit** (the ledger's unused `promo` source — no code to type) and **Send a discount code**. Customer sees "Have a discount code?" at the slot step and a Discount row in the summary. New `promo_code_offer` email + SMS.
- **Mobile app:** `0063` → `npm run db:types`. `promoCode` accepted on `/checkout/prepare` and `/bookings`; prepare's success arms gain `discountPence` / `promoCode`; `/bookings` may return `code: "promo_unavailable"` (release the hold, re-prepare). `bookings.discount_pence` is new — render it as its own line; `total_pence` stays the pre-discount figure.

**Task 34 ✅ (2026-09-08) — a follow-on quote becomes a return visit.** On branch `task-34-follow-on-quotes` (stacked on 30–33). Detail in [docs/tasks/34](tasks/34-follow-on-quotes.md). **No new migration** — uses `0062`'s `job_quotes.follow_on_booking_id` and `bookings.source_quote_id`. `tsc` clean, 310 unit tests (4 new), lint clean, production build compiles. **Not exercised in a browser.**
- **What.** Approving a `follow_on` quote sends the customer to `/book/slot?quote=<id>`: the ordinary funnel from the slot step on, but priced from the quote's own snapshot (the figures the customer approved, not today's rate). `resolveBookingQuote` in `lib/bookings/create-booking.ts` is the one branch — catalogue or quote — shared by prepare and create, so the hold and the row can't disagree. The vehicle and the quoting mechanic come from the job the quote was raised on (`preferred_mechanic_id` gives them first refusal); labour lines become `booking_repairs`, **part lines become `booking_parts`** (the first rows that table has had since Task 17, which makes the mechanic's Parts card live); the quote is consumed only when the booking is actually made.
- **Mobile app:** no migration. `POST /checkout/prepare` and `POST /bookings` accept optional `quoteId` — with it the vehicle and repair ids may be omitted. `repair_node_id` may be `q:<uuid>` (hide "Book again", as for `p:`).

**Task 33 ✅ (2026-09-08) — faults on the job; mechanic quotes for extra labour and parts, customer-approved with a second Stripe hold.** On branch `task-33-faults-and-quotes` (stacked on 30–32). Detail in [docs/tasks/33](tasks/33-faults-and-quotes.md). ⚠️ **Migration `0062` must be applied** (`booking_faults`, `job_quotes`, `job_quote_lines`, `bookings.source_quote_id`, six new `booking_events` types, `job_quotes` on Realtime). `tsc` clean, 306 unit tests (8 new), lint unchanged from baseline, production build compiles. **Not exercised in a browser or against Stripe** — script in the task md.
- **What.** The software behind the T&Cs' "additional work must be approved through Book My Tech". Mechanic: note faults; "Add labour or parts" builds a quote — labour hours auto-filled from HaynesPro book time by searching this car's tree (Gareth's "automatic"), parts from the catalogue at BMT price; Send → customer gets email/SMS/push → approval page shows every line, **Approve authorises a second manual-capture hold** (the base hold can't grow), `confirmQuotePaymentFor` proves it against Stripe and increments the booking's figures in place. Completion is refused while a quote is pending, captures base + each approved quote, and pays out one transfer per charge. **The mechanic price reduction that shipped with this task was removed the same day — see the parked note above.** Refunds span the intents. Hourly cron expires unanswered quotes.
- **Mobile app:** `0062` → `npm run db:types`; three additive endpoints (`GET …/quotes`, `POST …/quotes/[id]/respond` → PaymentSheet on `outcome: "pay"`, `POST …/confirm`); `total_pence` can now rise while `in_progress`; new event types. The whole batch is written up as a paste-ready prompt for the app repo in [docs/mobile-app-brief-2026-09-08.md](mobile-app-brief-2026-09-08.md).

**Task 32 ✅ (2026-09-08) — service checklists and pre-purchase inspection reports.** On branch `task-32-checklists` (stacked on 30–31). Detail in [docs/tasks/32](tasks/32-checklists-and-reports.md). ⚠️ **Migration `0061` must be applied after `0060`** (three new tables + the seed + two columns on `catalogue_products`). `tsc` clean, 298 unit tests (7 new), lint unchanged from baseline (one pre-existing `Date.now()` purity error in `past-jobs.tsx`), production build compiles. **Not exercised in a browser** — the tables don't exist until `0061` is applied; the manual script is in the task md.
- **What.** Gareth's four documents (now in `docs/checklists/`, generator in `scripts/generate-checklist-seed.mjs`) are seeded exactly to his counts — Interim 46 / Full 56 / Major 66; the inspection 173 items in 10 sections, Bronze 64 · Silver 116 · Gold 173. The mechanic answers each item on the job page (Checked / N/A + note on a service; Pass / Advisory / Fail / Not checked on an inspection — the sheet's scale, not the email's), saved a tap at a time (`saveChecklistResult`). **Completion is refused** until every item is answered and the mileage (Task 30) is recorded. The customer gets a report page (`/dashboard/bookings/[id]/report`, printable, with the mechanic's photos) linked from the receipt email and the past-jobs card; the admin sees the answers on the job and edits the lists at `/admin/services/checklists`; the product form links a product to a checklist + tier.
- **Mobile app:** `0061` → `npm run db:types`. Three new tables readable under RLS (results for own bookings; items/checklists for any signed-in user) — render the report in-app or link to the web page. No API shape change.

**Task 31 ✅ (2026-09-08) — four top-level categories; fixed-price diagnostics, servicing and inspections; engine oil from HaynesPro.** On branch `task-31-catalogue-products` (stacked on Task 30). Detail in [docs/tasks/31](tasks/31-catalogue-products-and-oil.md). ⚠️ **Migration `0060` must be applied** (new `catalogue_products` table + seed, `booking_repairs.kind`, `bookings.engine_oil_*`, two `platform_settings`). `tsc` clean, 291 unit tests (29 new), lint clean, production build compiles. **Not exercised in a browser with products** — the table doesn't exist until `0060` is applied; the manual script is in the task md.
- **What.** The catalogue's top level is now Repairs (HaynesPro's root, untouched underneath) / Diagnostics / Servicing / Pre-purchase inspection. Products are `p:<uuid>` ids priced by `buildRepairsQuote` alongside HaynesPro jobs: fixed price or admin-set hours, the 1-hour minimum only on hourly work, `visitHours` for clash detection, `overridePricePence` finally used. Seeded: three diagnostics at £59.99, Bronze/Silver/Gold at £72.99/£92.99/£139.99, and Interim/Full/Major **inactive** until Gareth gives prices. Admin CRUD at `/admin/services`.
- **Oil.** `getLubricantCapacitiesV4` probed live on six vehicles (`scripts/probe-oil-capacity.mjs`, fixtures in `lib/haynespro/__fixtures__/`): the engine-oil row is "Engine sump, including filter" in litres; EVs have none. `lib/haynespro/oil-capacity.ts` parses it (with-filter preferred, largest of several, EV → no oil line); price per litre and default litres on `/admin/pricing`. The oil money rides in `bookings.parts_price_pence`; the litres/price/source snapshot in three new columns.
- **Mobile app:** `0060` → `npm run db:types`. `GET /repairs/tree` with no `node` now returns four groups (old builds drill by opaque id and keep working — **check the app doesn't send `node=root` for its first screen**). `CatalogueNode` and `/quote` gain optional fields only; `partsPence` is non-zero on servicing; `repair_node_id` may be `p:…`; `booking_repairs.kind` may be `product`. Servicing prices now show an oil line (always-report).

**Task 30 ✅ (2026-09-08) — mileage box for mechanics; search bar on the customer's repair browser.** On branch `task-30-mileage-and-search`. Detail in [docs/tasks/30](tasks/30-mileage-and-search.md). ⚠️ **Migration `0059` (`bookings.mileage`, additive) must be applied before the code is deployed** — the mechanic and admin job pages name the column in their selects. `tsc` clean, 262 unit tests (3 new), lint clean on touched files, production build compiles. **Search verified in a real browser** against live HaynesPro; **the mileage field is not yet browser-tested** — the manual script is in the task md.
- **Mileage.** `setJobMileage` (`app/actions/job-progress.ts`) + a "Mileage" card on the mechanic's job page (`mileage-field.tsx`), editable while the job is active; shown on `/admin/jobs/[id]` and in the `job_complete` receipt (`mileage_line` custom block); recorded in the completion `status_changed` payload. The service-role ownership re-read is now shared: `lib/mechanics/owned-booking.ts` (extracted from `job-media.ts`).
- **Search.** `repair-search.tsx` above the browse list, a thin `searchRepairsAction` over `searchRepairCatalogue` (the mobile route's walk) counting against the **same rate-limit buckets** (`catalogueLimitRules` extracted from `lib/mobile/catalogue-limits.ts`). Rows (`repair-rows.tsx`) and links (`lib/bookings/repair-hrefs.ts`, tested) were pulled out of `repair-browser.tsx` so search hits and browsed rows are the same component.
- **Mobile app:** `0059` → `npm run db:types`; render `bookings.mileage` when non-null. No API shape change.

**Task 29 ✅ (2026-09-07) — Brad's legal documents published; cookie consent; acceptance links.** Merged to `main` 2026-09-07 (branch `task-29-legal-documents`). Detail in [docs/tasks/29](tasks/29-legal-documents.md). No migration, no mobile API change. `tsc` clean, 259 unit tests, lint clean on touched files, rendered pages word-diffed against the source documents.
- **The four `.odt` files Brad wrote (26 Aug 2026) are now the legal copy** for `/terms` (retitled "Customer Terms & Conditions"), `/mechanic-agreement` (retitled "Mechanic Terms & Conditions", **replaced outright** — the old page's operational rules on payouts, negative balances and dispatch are no longer published, owner decision), `/privacy` and `/cookies`. URLs unchanged. Sources and the update procedure live in `docs/legal/`. Each route's `content.ts` opens with the list of places it deliberately deviates from the document.
- **The "policy figures are live" rule now covers three pages.** `/terms` renders its cancellation table from `cancelFeeTiers()` (the document's "on the day £50" row is dropped — no such tier exists) and `/mechanic-agreement` renders its £200 worked example from `take_rate_base`. Both are `force-dynamic` for the same reason `/cancellation-policy` is.
- **Cookie consent exists now.** `components/cookie-consent.tsx` (root layout; reads the cookie client-side so no route goes dynamic) + `app/actions/cookie-consent.ts`. **`bmt_sid` is only minted with `bmt_consent=accepted`** and is deleted on reject — `track-event.ts` falls back to a throwaway id per event, so funnel rows still land but unconsented visits are not stitched together. Expect `/admin/analytics` session counts to rise relative to visitors.
- **Marketing copy still says "12-month guarantee"** while the legal pages say 12 months / 12,000 miles — owner decision, not an oversight.
- **Mobile app:** nothing to do. No schema change; legal URLs unchanged.

**Task 28 ✅ (2026-09-07) — a customer offers several all-day dates; the mechanic picks one day and a 2-hour window.** Merged to `main` 2026-09-07 (branch `task-28-flexible-days`). Detail in [docs/tasks/28](tasks/28-flexible-days.md). **Migrations `0057` and `0058` applied** (Brad, 2026-09-07). `npm run db:types` in the app was already done for `0057`. `tsc` clean, 259 unit tests (17 new), lint unchanged from baseline, production build compiles. **Not exercised in a browser** — the manual script is in the task md.
- **The ask (Brad).** "Flexible? Offer more than one day" under the customer's All day button: the date strip goes multi-select, the whole day is open on each ticked day, and the mechanic — after accepting — picks the day **and** the 2-hour window in one go (owner decision), the same one shot as Task 21.
- **How.** One additive column, `candidate_days`; `scheduled_at` stays parked on 8am of the **earliest** offered day (owner decision) so every list, cron, the fee boundary and the mobile app keep working; `slot_window` stays all-day. The Task 21 picker gained a day row and its action a `dayKey`; the pick moves `scheduled_at` to the chosen day and nulls `candidate_days` in the same guarded UPDATE. A new `formatBookingWhen` in `lib/slots.ts` is the one label ("Any of Tue 8, Wed 9 or Thu 10 Oct · All day") and every reader — customer, mechanic, admin, emails, texts — was switched to it. Dispatch is untouched (it never reads the date).
- **Realtime for events (`0058`, config only).** The app's new detail-screen hook subscribes to the booking row and its `booking_events`; only `bookings` was published (0049), so `0058` adds `booking_events` to `supabase_realtime`. RLS still gates it. Applied with `0057` (Brad, 2026-09-07); no type regen needed for this one.
- **Mobile app:** `0057` → `npm run db:types` (done on the app side 2026-09-07 — the app renders `candidate_days`, sends `candidateDays`, caps at 5 days client-side, and refetches on the row/events Realtime channel). `POST /bookings` accepts optional `candidateDays` (additive). Render `candidate_days` when non-null, else the app shows only the earliest day. While `confirmed`, `scheduled_at` may now move to a **different day** — still not a reschedule. `arrival_window_set` payload gains `candidate_days`. The customer's reschedule nulls `candidate_days` too.

**Fix (2026-09-07) — service radius cap raised to 100 miles.** Brad noticed the mechanic's own radius slider (`/mechanic/availability`) stopped at 20 miles and `updateServiceRadius` refused anything above it; the application form stopped at 50. Both now go to 100, which is what the schema CHECK (`0004`), the admin mechanic form and `submit-application` already allowed. No migration. **Mobile app:** nothing.

**Fix (2026-09-07) — dispatch radius failed for outward-only postcodes; service-area map is now OpenStreetMap.** Gareth reported a customer booking at NG10 never reached a mechanic based at NG12 (9 miles apart, 10-mile radius) while B77 → B77 worked. Cause: `lib/geo/postcodes.ts` only called postcodes.io `/postcodes/{code}`, which 404s for a bare district, so any outward-only postcode geocoded to `null` and `dispatchBooking` dropped to its exact-same-district fallback — B77 = B77 matched by luck, NG10 ≠ NG12 never could. The geocoder now resolves a bare district via `/outcodes/{code}` (district centroid) and an unknown full postcode falls back to its district centroid too; the same-district fallback only remains for a total geocoding failure. Tests in `lib/geo/postcodes.test.ts`. The mechanic dashboard / availability service-area card (`jobs/_components/area-map.tsx`) swapped its inline SVG for a live Leaflet + OpenStreetMap map (`leaflet-map.tsx`, client-only via `next/dynamic`; new dep `leaflet`); `lib/maps/project.ts` deleted. No migration. **Mobile app:** nothing — no API shape or schema change.

**Referral polish (2026-09-07).** (1) The customer dashboard's Give-£10 card crammed its code/buttons row in the desktop sidebar — it now uses a Tailwind container query (`@container` / `@lg:flex-row`) so the row only goes horizontal when the *card* is ≥32rem wide. (2) Web signup (`/signup`) has a visible "Have a referral code?" field (collapsed unless arriving via `?ref=`); `app/actions/signup.ts` rejects an unknown code with a customer-facing error *before* creating the account, instead of silently ignoring it. Verified in a browser (dev server + Playwright). **Referral flow status:** code-complete (signup → welcome credit → checkout deduction → referrer bonus on the referee's first completion) but the live ledger has never had a row — nobody has used it yet; credit only applies to signed-in bookings, never guests. **Mobile app:** nothing — `POST /api/mobile/v1/auth/signup` already accepts `referralCode` and still silently ignores an unknown one (left as-is so old builds can't start failing).

**Task 27 ✅ (2026-09-04) — the mechanic's repair manuals and technical data shown in-app.** Merged to `main` 2026-09-04. Detail in [docs/tasks/27](tasks/27-mechanic-technical-data-in-app.md). No migration. Brad: "we don't want to be sending anyone to HaynesPro" — the job page's Technical data card used to SSO out to WorkshopData Touch; it now links to `/mechanic/jobs/[id]/technical` (Repair manuals / Technical data tabs), which reuses the admin model page's in-app panels, extracted to `components/haynespro/technical-panels.tsx`. "Wiring & electronics" (SSO-only) is gone. **Mobile app:** nothing.

**Task 26 ✅ (2026-09-04) — our own layer over the HaynesPro tree: categories, renames, moves, combined repairs.** Merged to `main` 2026-09-04. Detail in [docs/tasks/26](tasks/26-repair-catalogue.md). **Migration `0056` applied** (Brad, 2026-09-04; confirmed in the live schema). `tsc`, tests, build and lint clean. **Not exercised in a browser.**
- **The asks (Gareth via Brad).** Combine pads and discs into one repair with a Front / Rear choice while keeping the separates; rename categories and move jobs between them; do it all on the Repairs screen, without the reference-vehicle picker and banner.
- **How.** An overlay keyed on HaynesPro node ids (`lib/catalogue/overlay.ts`, pure and tested): our categories (`g:<uuid>`), per-node custom names and new parents, and combined repairs — one pool of HaynesPro jobs each, whose options (`b:<uuid>`) tick a subset (Front / Rear / All round). The customer catalogue composes each level from HaynesPro plus the overlay; the quote expands a `b:` id into its jobs and prices them exactly as Task 24 does, keeping the combined repair's name on each line. `/admin/repairs` now has New category, rename (pencil, with HaynesPro's name as a hint), Move to…, Combine…, and cards for each combined repair (the job pool with a search box, options as ticks over it, shown/hidden, delete); categories are cards in a grid at every level. The model page shows the same composed tree read-only.
- **Mobile app:** `0056` → `npm run db:types`; node ids may now start with `g:` or `b:` (treat ids as opaque), nodes gain optional `bundleId` / `bundleName` / `optionLabel` / `custom`, `/quote` with `repairNodeIds` gains `items[]` and its lines `itemId` / `itemLabel`. All additive.

**Task 25 ✅ (2026-09-04) — a Disputes area in the mechanic dashboard.** Merged to `main` 2026-09-04. Detail in [docs/tasks/25](tasks/25-mechanic-disputes.md). **No migration.** `tsc` clean, unit tests green (4 new), production build clean, lint unchanged from baseline. **Not exercised in a browser** — the manual script is in the task md.
- **The ask.** Brad: "the same as we do for the admin but for the mechanic, in the sidebar." The detail and raise pages already existed (Task 12); what was missing was the list, the nav entry and a way to notice a new dispute.
- **How.** `lib/disputes/list.ts` reads under the mechanic's own RLS with an inner join on `bookings.mechanic_id` (the policy would otherwise also return disputes on bookings where the mechanic is the *customer*). `/mechanic/disputes` lists open (escalated → awaiting → new) then closed, with the outcome and refund; "Disputes" sits in the sidebar and drawer with an open-count badge fed by the shell layout; the detail page links back to the list and to the job; `revalidateDispute` refreshes the list. Admin-only arbitration stays admin-only.
- **Also:** the mechanic's "dispute opened" email no longer claims their payout is paused (untrue since the 2026-08-27 money-model change).
- **Mobile app:** nothing.

**Task 24 ✅ (2026-09-04) — several repairs in one booking (the trolley).** Merged to `main` 2026-09-04. Detail in [docs/tasks/24](tasks/24-multi-repair-bookings.md). **Migration `0055` applied** (Brad, 2026-09-04; confirmed in the live schema). Then `npm run db:types` in the app. **Not exercised in a browser** — the manual script is in the task md.
- **The ask.** Gareth's discs + pads; Brad's "choose an alternator, then add additional work … four or five jobs in a trolley". Everything assumed one repair per booking.
- **Pricing.** Labour = **each job's book time added up** × rate (Brad: "charge for both, not just one"), **1-hour minimum once per visit**, cap 8 jobs. HaynesPro's basket calculation (`processRepairTasksV4`, verified live: discs + pads on a Golf VII is 1.1 h with the pads at 0, not 1.9 h) is kept as an admin option — `/admin/pricing` → "Several jobs in one booking" (`platform_settings.repair_combine_mode`, default `sum`). One job never calls it — figures identical to before.
- **How.** `quoteRepairs(reg, nodeIds)` with `quoteRepair` as a thin wrapper; `repairs=a,b,c` on the URL (legacy `repair=` still read); `booking_repairs` lines with `repair_node_id`/`repair_description` kept as first job + summary so every one-line reader keeps working; every detail surface reads the lines in a separate query so it renders before `0055`. Price page gains **Add another job** and a per-job list; the repair browser becomes the add step with a sticky trolley card; recap, confirmation (which never named the repair), mechanic offer (before acceptance, via a new offer-scoped RLS policy), job detail, admin detail and the dashboard list every job; confirmation email gets a bullet list.
- **Mobile app:** `0055` → `npm run db:types`; optional `repairNodeIds[]` on `/quote`, `/checkout/prepare`, `/bookings`; `/quote` with it adds `lines`, `combinedRawHours`, `combineSource`; single-id calls byte-identical. The trolley UI is app-side work; booking screens nest `booking_repairs` on their `bookings` select.
- **Copy change:** the price card's "Parts & labour included" → "Labour included", and every "parts agreed with your mechanic" line is gone from the funnel (a parts API is coming).
- **Next asks from Gareth (not built):** admin-defined combined repairs with a Front/Rear choice, and renaming/moving categories — a curated overlay on the HaynesPro tree that sits on this task's basket pricing. Proposed as Task 26.

**Task 23 ✅ (2026-09-04) — hide a repair for all vehicles, with per-model overrides.** Merged to `main` 2026-09-04. Detail in [docs/tasks/23](tasks/23-global-repair-hides.md). **Migration `0054` applied** (Brad, 2026-09-04; confirmed in the live schema). Then `npm run db:types` in the app (it never reads the table). `tsc` clean, 191 unit tests (7 new), production build clean, lint unchanged from baseline. **Not exercised in a browser** — the manual script is in the task md.
- **The ask.** Gareth finds the customer repair list (HaynesPro's raw tree, ~43 groups, thousands of jobs) too long and wanted to switch things off once for every vehicle instead of model by model; Brad added that a model must still be able to override the global setting either way. Decided against a curated menu — the raw tree stays the list.
- **How.** Global hides are wildcard rows `('*','*', node, 'hide')` in the same table; a model's row is `'hide'` (as before) or the new `'show'` (override). Effective hidden set = (global − model `show`) ∪ model `hide`, in the one matcher every enforcement point already used, so **nothing changed in the funnel or the mobile API** — they just omit more nodes. **Proved first that a node id is the same job on every make** (`scripts/verify-repair-node-ids.mjs`: Golf VII vs Ranger, 42/42 shared root groups identical, front brake pads `1M01510000WV0` on both, by-id lookup across makes returns the job).
- **Admin.** A **Repairs** tab in the sidebar (`/admin/repairs`) is where hides for every vehicle are made — the HaynesPro tree browsed on a reference vehicle (the Golf VII; the picker and banner were removed in Task 26), count card. The model page's Repair times tab is this-model-only; toggles stay live with 🔒 "Hidden for all vehicles" (links to Repairs) / "Shown for this model · hidden elsewhere" captions, so a model can override a global hide. `/admin/repairs/hidden` reviews every global hide, which models override it, and can show it again.
- **Mobile app:** `0054` → `npm run db:types`. No request/response shape changed.

**Tasks 21 + 22 ✅ (2026-09-03) — mechanic arrival window on all-day bookings; SMS for every booking-time event; per-template on/off switches.** On branch `task-21-22-arrival-window-notifications`. Detail in [docs/tasks/21](tasks/21-mechanic-arrival-window.md) and [docs/tasks/22](tasks/22-notification-coverage-and-toggles.md). ⚠️ **Two migrations: `0053` (new `notification_toggles` table) is applied — Brad ran it 2026-09-03 and the table is confirmed in the live schema. `0052` (one new `booking_events.event_type`, `arrival_window_set`) is a CHECK-only change that can't be seen from here — confirm it has been run.** Then `npm run db:types` in the app (expect no usable diff). **Neither task has been exercised in a browser or against Twilio** — the manual scripts are in each task md. `tsc` clean, 184 unit tests (25 new), production build compiles, lint unchanged from baseline.
- **Task 21 — the ask from Gareth's test.** When a mechanic accepts an **all-day** booking they now land on the job page with the six 2-hour windows (never the all-day one), annotated from their own calendar: a clash with another job that day is greyed out and refused server-side; a window outside their saved hours is amber but selectable; a window that's passed is disabled. Picking one sets `slot_window` to the label and `scheduled_at` to its start **in place** — so the customer dashboard, confirmation page, emails **and the mobile app** (which reads those two columns raw over Realtime) show the narrower window with no further change and no app release. The customer gets email + push + SMS. **One shot** (owner decision): a second pick is refused and points at "Propose a new time". `lib/mechanics/arrival-windows.ts` is a pure, tested builder — and the **first code ever to read `mechanic_availability`**, which the editor had been writing into the void since Task 05. The day view now shows the window ("All day", "10am–12pm") with a "Pick a window" pill instead of a bare "08:00".
- **Fixed on the way:** the accept email told an all-day customer "08:00", in UTC — it now says "Wed 3 Sep · All day (8am–8pm)" plus "your mechanic will confirm a 2-hour arrival window"; the reschedule emails had the same unzoned formatter.
- **Task 22 — texts Brad assumed already existed.** Only six events texted (received, on the way, complete, cancelled, message fallback, reminders). Now also: mechanic confirmed (accept / replacement / **admin hand-assign — which used to send only a push, so a guest heard nothing**), arrival window, mechanic proposed a new time (links to the guest-safe confirmation page), customer's own reschedule, finding a replacement; and the **first mechanic-facing texts**: customer cancelled, customer moved the slot, proposal accepted / declined (`mechanicPhone()` reads `profiles.phone`). Ten new keys in `lib/sms/templates.ts`, which gained `audience`. Slot labels are transliterated to GSM-7 in `sendSms` (`gsmFriendly`: "8am–10am" → "8am-10am") so a text stays at 160 chars a segment.
- **Switches.** Every SMS and email template has an admin on/off switch (`/admin/sms/templates`, `/admin/emails`; shared `components/ui/switch.tsx`), stored in `notification_toggles` — **not** on the override tables, where Reset is a DELETE and would have re-enabled things. Enforced at the two choke points with zero call-site churn: `renderTemplateEmail` returns an empty render and `sendEmail` drops it; `getSmsTemplateBody` returns "" and `sendSms` refuses it **before** reserving a credit. Cached 60 s per instance, **fails open**. `password_reset` and internal alerts are locked on. **Assumption to confirm with Brad:** the switches are global admin settings, not per-customer preferences.
- **Mobile app:** `0052` + `0053` → `npm run db:types`. `booking_events` may now carry `arrival_window_set` (label it; default unknown types safely). While `confirmed`, `slot_window` may change from all-day to a 2-hour label and `scheduled_at` move later the same day — **not a reschedule**, `reschedule_status` stays null. New push "Your mechanic has confirmed an arrival window". No request/response shape changed.

**Task 20 ✅ (2026-09-01) — manual vehicle selection, on BOTH clients.** A customer can now correct the vehicle our fuzzy matcher guessed from their reg by picking make → model → variant, and the correction changes the price rather than the caption. Detail in [docs/tasks/20](tasks/20-manual-vehicle-selection.md). Migration `0051` is **applied** (Brad applied it mid-task); `0048`–`0050` were already in. **No outstanding migrations.**
- **Why it matters.** Reg → HaynesPro car type is a fuzzy match, not a lookup, and a wrong engine variant means wrong labour times means a **wrong price**. The live tree lists three Ford Ranger variants all named "2.0 (EcoBlue)", separated only by engine code and power — nothing in DVLA's `RANGER WILDTRAK ECOBLUE 4X4 A` picks between them.
- **P1–P3.** `GET /api/mobile/v1/vehicle/{makes,models,types}` — unauthenticated (guests price jobs; correction happens at step 1, before the account gate), on the existing `mobile_catalogue_*` buckets, flattened off `HpTreeNode` so the app isn't coupled to HaynesPro's wire shape. Power is sent as **`outputKw` and `outputBhp`** — HaynesPro's `output` is kW, and calling it bhp would print a 283 bhp Model 3 as 211.
- **P4.** `POST /api/mobile/v1/vehicle/resolve` writes the chosen type into `haynespro_vehicle_cache`, which **every** priced path already reads — so the corrected vehicle prices everywhere with no signature change anywhere. Three guards, because that cache is global and keyed on reg alone (one correction moves that plate's price for everyone, website included): authenticated with its own tighter `vehicle` rate family; the chosen type's make must agree with DVLA's (`make_mismatch` — DVLA is authoritative on make, it's the variant that's ambiguous); and `resolved_by`/`resolved_at` for the audit trail. `resolved_via = 'manual'` is also the don't-re-resolve flag — `resolveVehicle` now treats such a row as authoritative and never expires or overwrites it.
- **Verified live** against real HaynesPro + real DVLA + the live Supabase project: all three cascades return real data, and every refusal path fires correctly — including the guard, which refuses a Ranger's reg pointed at a Tesla. The existing `S28BSW` cache row was untouched throughout. 156 unit tests (12 new), `tsc` and lint clean, build compiles with all four routes.
- **The website got the same picker (Stage 2).** The free-text "Edit manually" form is **deleted** — it changed the caption and nothing else, which is worse than offering nothing. The picker now appears in three places: `/book/vehicle` ("Not your car? Choose it manually"), `/book/repairs` (on the "Repair times matched to your X" line — the only place the priced variant is visible, so the only place someone notices), and on the **not-matched dead end**, which used to end at "get in touch" and now offers "tell us what you drive" first. Wired through `app/actions/vehicle-picker.ts` into the exact same `lib/` functions the app calls, so the two clients cannot disagree about which car a reg is.
- **The make is fixed to DVLA's, not a dropdown** — the server refuses a correction to a different make, so offering the choice would be offering a dead end. That needed the matcher in the browser, hence `lib/haynespro/make-match.ts` (imports nothing, safe to bundle).
- **Guests can correct a vehicle on the website**, deliberately: the funnel prices before it asks for an account, so the moment someone spots the wrong car is a moment they're usually anonymous. The DVLA make guard doesn't care who is calling, so a plate can still only move to another variant of its own make; `resolved_by` is null for a guest. `selectVehicleManually` is the one place to change if this should be signed-in only.
- **Verified in a real browser** end-to-end: FORD seeded from DVLA, 96 models, 26 Ranger variants labelled by engine size / bhp / years, save wrote a correct `manual` row and the page re-priced. ⚠️ That test changed a live cache row (`S28BSW`) and **it was restored** to its exact previous value — the cache is global, so use a scratch reg next time.

**Owner-testing deploy prepared (2026-08-28).** The site is going up on `bmt.thedigicraft.co.uk` for the owner to test as admin, customer and mechanic, ahead of the real `bookmytech.co.uk`. No migration, no mobile impact. The app now keeps itself out of search engines on every host except `bookmytech.co.uk` (and subdomains) — `lib/site.ts` is the rule, `proxy.ts` sets `X-Robots-Tag: noindex, nofollow` off production, `app/layout.tsx` mirrors it as a meta tag, and a new `app/robots.ts` disallows the signed-in areas everywhere. Keyed on hostname, so there is no flag to flip at launch. The step-by-step (**Vercel must be on Pro first** — Hobby refuses the sub-daily crons in `vercel.json` and the deploy fails; Supabase redirect URLs; Stripe test webhook; the three test accounts) is in `docs/DEPLOYMENT_ENV.md` → "Staging for owner testing". Not yet deployed at time of writing.

**Dispute money model changed + booking slots now cut off in UK time (2026-08-27).** No migration. Two fixes from Brad's live test run:
- **Disputes no longer reverse the mechanic's payout on open.** The old "hold" reversed the completion transfer and re-sent it at resolution — but the re-transfer had no `source_transaction`, so it drew on the platform's *available* balance while the reversed £ was still *pending*; Stripe refused it, the `catch` only logged, and the dispute closed with the mechanic unpaid (booking 00081: £51 reversed 27 Aug, never re-sent — visible in Stripe's transfer list; the 22 Jun transfer shows the same). Owner decision: the mechanic **keeps the completion payout whatever the outcome**; a full/partial refund is fronted by BMT (`refundPayment`) and **clawed back through `mechanic_ledger`** (`recordRefundClawback`, netted off their next payout) — the same model `app/actions/bookings.ts` already used. `holdMechanicPayout`/`releaseMechanicPayout` are deleted; `disputes.payout_held` is now a relic (always false; no migration, column left in place). `resolveDispute` is retry-safe on the refund. Detail in [docs/tasks/12](tasks/12-disputes-polish-launch.md) → Stage 1 notes. **Not live-fired since the rewrite** — run a test-mode dispute through full and partial refund. Mobile app: unaffected (the dispute endpoints' shapes are unchanged; only the admin-only resolve action moved money differently).
- **The slot picker hid nothing** — at 5pm it still offered "8am–10am" today, and it built times from the *device's* clock. `lib/slots.ts` is now anchored to **Europe/London** (`londonInstant`, `isSlotBookable`, 60-minute lead via `MIN_LEAD_MINUTES`); windows whose start is inside the lead render disabled, today's chip disables once its last window closes, and `createBooking` rejects a start already in the past (customer-facing error). Slot/email/mechanic-jobs time labels now pass `timeZone: "Europe/London"` (they were UTC on Vercel — "6pm" printed as 17:00). 22 unit tests in `lib/slots.test.ts`. The e2e funnel helper clicked a "Morning" button that hadn't existed for a while; it now clicks the first *enabled* window. **Mobile app:** `POST /api/mobile/v1/bookings` now returns `{ error, code: "slot_passed" }` for a `scheduledAt` in the past (additive — a new failure case plus an optional field, not a shape change); the app's own picker should apply the same UK-time cut-off so customers don't hit it.
- **Follow-up (same day, found by the app repo's review):** the web checkout could strand a confirmed hold. After `confirmPayment` succeeded, a failed booking write left the form up but forgot the intent was confirmed — retry re-confirmed (Stripe refuses: `payment_intent_unexpected_state`), and the only way out was a reload, which placed a *second* hold. Now `SlotPicker` remembers `confirmedIntentId` the moment confirmation succeeds; a retry skips the card step and writes against that hold. For the slot-passed case specifically (`code: "slot_passed"` — a 3-D Secure trip that outlasts the 60-minute lead), the customer is sent back to the picker with a notice, everything else restored, and finishes on the same hold with a "Confirm booking" button — including on the 3DS *return* path, because the draft now parks the prepared checkout too. `createBooking` leaves the intent untouched on that error, so this is correct by construction. Drafts parked by older builds (no `checkout`) still fall back to the stranded path.

**HaynesPro is back (2026-08-26, later the same day).** Both logins verified live against the demo account, this time with a throwaway username so the production VRID in `platform_settings` was not invalidated: Data Exchange `getAuthenticationVrid` → `statusCode 0` + VRID, `getMakes` on that VRID returns the full list (so the dataset licence is live too, not just auth), and Portal-to-Portal `RegistrationV2` → `code 0` + a Touch redirectUrl. **Booking is no longer blocked.** No code change needed: `platform_settings.haynespro_health` still says `auth_failed` from the outage, but `lib/haynespro/catalogue.ts` only reads it on the failure path — the first real reg lookup gets a status 5 on the stale VRID, re-mints, and records `ok`, at which point the customer copy and `/admin/vehicles` both recover on their own. Not yet done: a live end-to-end booking through the funnel now it is up, and the deferred Task 19 P4 live-fire. The **new expiry date is unknown** — the `2026-08-09` dates in `docs/04-supplier-apis.md` and `.env.local` are stale; update them once HaynesPro confirms the term.

**Task 19 ✅ (2026-08-26) — mobile phase 5: push, live tracking, messaging.** The four items in the app's `docs/phase-5-crm-prompt.md`, plus a wider drift record. Detail in [docs/tasks/19](tasks/19-mobile-phase-5.md). ⚠️ **Three migrations to apply — `0048`, `0049`, `0050` — none applied from here** (no SQL access in this checkout; the CLI's account can't see the project). Apply them, then `node scripts/verify-mechanic-visibility.mjs` (expect 20/20) and `npm run db:types` in the app.
- **Push (P1).** `customer_push_tokens` + `push_receipts` + `profiles.reminder_via_push` (`0050`); `POST /api/mobile/v1/devices` and `/devices/remove`; `lib/push/send.ts` over `expo-server-sdk`, fired alongside SMS at accept (offer + admin assign), en-route, a mechanic's message, and reminders. Dead tokens are deleted from the ticket at once and from the receipt by a new `/api/cron/push-receipts` (every 15 min) — Expo throttles projects that keep sending to dead devices. `EXPO_ACCESS_TOKEN` documented in `docs/DEPLOYMENT_ENV.md`.
- **Drift (P2).** The live database has **`mechanic_locations`, `dvla_vehicle_cache`, the `mechanic_cards` view and six functions that no migration creates** — found by diffing the live PostgREST schema against every `create` in `supabase/migrations/`. `0048` records all of it (exact column/signature shapes; policy bodies reconstructed from the documented contract and then **proved equivalent to live** by the new verify script — every visibility rule matched from two customer sessions). `0049` publishes `bookings` and `mechanic_locations` over Realtime — the app's dashboard subscription has been silent since phase 4.
- **Messaging (P3).** `POST /bookings/:id/messages` on a new shared core `lib/messages/send.ts`; `app/actions/messages.ts` is now thin wrappers with unchanged signatures. New refusal on both clients: `completed`/`cancelled` bookings are closed to messages. Probed live 13/13 from owner, other-customer and mechanic sessions.
- **P4.** `preferredMechanicId` on `POST /bookings`, malformed values ignored (the hold is already taken by then).
- **Verified:** `tsc --noEmit` clean, 116 unit tests (7 new), production build compiles, lint byte-identical to baseline (349/335/14). HaynesPro re-checked the same morning: still `statusCode 1` — booking is still down, so P4 and the funnel weren't live-fired.

**Polish pass ✅ (2026-08-26) — error boundaries, 404, loading states, session-aware nav, the two missing legal pages, and HaynesPro outage visibility.** No migration. Prompted by testing the web funnel and hitting the expired-HaynesPro dead end. Detail in [docs/tasks/12](tasks/12-disputes-polish-launch.md) → Stage 2 and [docs/tasks/16](tasks/16-haynespro-integration.md).
- **The app had ZERO error boundaries.** No `error.tsx`, `not-found.tsx`, `global-error.tsx` or `loading.tsx` anywhere — every unhandled throw showed Next's default screen. Now: `app/global-error.tsx` (root; it replaces the root layout, so it carries its own `<html>`/`<body>` and inline styles — no Inter, no design tokens, because both are set up in the layout it is replacing), five per-section boundaries (customer, book funnel, dashboard, admin shell, mechanic shell), a branded `app/not-found.tsx`, and `loading.tsx` skeletons for the three dynamic areas. **Next 16 renamed the error-boundary reset prop to `unstable_retry`** — `reset` is silently inert, which is exactly the sort of thing `AGENTS.md` means about reading `node_modules/next/dist/docs/` first.
- **`CustomerNav` was hardcoded to "Sign in" for everyone, signed in or not** — so a logged-in customer had no route to their own dashboard from anywhere on the public site, which is why the dashboard looked to Brad like it had never been built. It now resolves the session in the BROWSER (`components/ui/use-customer-session.ts`, `getSession()` — a local read, no network) rather than on the server, specifically so `/`, `/help`, `/mechanics` and the legal pages **stay static**; reading auth cookies server-side would have made all four dynamic. Confirmed in the build output: `/` is still `○ (Static)`. It is a nav link, not a security boundary — every destination is still gated in `proxy.ts`.
- **`/cancellation-policy` reads its three fee tiers LIVE** from `platform_settings` via the now-exported `cancelFeeTiers()` — the same function `cancelBooking` charges from. A published policy that disagrees with what is actually charged is the one thing this page must never do, so there is exactly one source and the page is `force-dynamic`. `/mechanic-agreement` is static. Both linked from the footer; the cancellation policy is also linked from the checkout step.
- **HaynesPro outage visibility** — see the Task 16 note. Health is recorded to `platform_settings.haynespro_health` and surfaced on `/admin/vehicles`; the customer-facing copy no longer blames their registration for our expired licence. **The mobile wire contract is unchanged** (same `code`, additive optional `retryable`).
- **`job_count` now moves when a job completes.** It was written ONLY by `submitReview`, so it sat at 0 for every mechanic nobody had reviewed while four surfaces displayed it as fact. The recount moved to `lib/mechanics/aggregates.ts` and `completeAndCharge` calls it (non-fatal — the money has already moved by then).
- **Verified:** `tsc --noEmit` clean, 109 unit tests pass, production build compiles, and lint is byte-identical to the pre-change baseline (349 problems / 335 errors, all pre-existing, mostly `proposal/`). Runtime-checked in a real browser: the error boundary renders with a working retry and a digest, the 404 returns a real 404, and the nav shows "Sign in" signed out and "My account" signed in. The catalogue outage response was confirmed live.
- **Migration audit (2026-08-26).** Probed the live dev database directly rather than trusting the notes: `0040`–`0047` are **all applied**. `0045` was the only gap and Brad ran it the same day — re-verified, all 8 rows present with the migration's exact values. It was data-only and harmless anyway (`lib/rate-limit/limiter.ts` merges DB values over compiled-in defaults, so the endpoints were limited regardless; the rows only make those 8 limits tunable without a redeploy). **Worth repeating this probe against production** — it has never been checked, and `0046` exists precisely because live drifted from the migrations once already.

**Task 18 Stage 5 ✅ (2026-08-05) — customer actions: cancel, reschedule, review, disputes, stranded-hold release. Task 18 is now complete.** Ten new endpoints under `app/api/mobile/v1/`, closing the last gap that left an app customer unable to change a booking without phoning. Full detail in [docs/tasks/18-mobile-api.md](tasks/18-mobile-api.md) → "Stage 5". ⚠️ **Apply migrations `0046` and `0047`.**
- **Three shared cores extracted, three `app/actions/` files thinned to wrappers** — `lib/bookings/manage-booking.ts` (cancel, cancel-quote, reschedule, reschedule-response), `lib/reviews/submit-review.ts`, `lib/disputes/core.ts`. Same reason as Stage 3: all of these resolved the caller through the **cookie** session, which a mobile request doesn't have. **No `"use server"` export gained a caller argument** — every export of such a file is browser-reachable with arguments of the caller's choosing, so `cancelBooking(id, reason, userId)` would let anyone cancel anyone's booking. Every web action keeps its exact signature; no calling component was edited.
- **`lib/bookings/ownership.ts`** — the rule deciding "is this your booking?" is now one pure predicate with 10 unit tests, shared by the cancel/reschedule and review paths. It mirrors the "Customers can view own bookings" policy with one hardening the SQL doesn't need: in Postgres `null = null` is null and fails closed, but in TypeScript `null === null` is **true**, so a caller with no email on their token would have matched every guest booking that also has none.
- **Ownership was proved, not assumed.** A live probe drove a second customer's valid token at every one of the nine booking/dispute endpoints — including a reschedule-response against a *live* proposal, and `checkout/cancel` against another customer's real uncaptured hold. All nine refused; state was re-read afterwards and nothing had moved. Positive controls (the owner's own quote and hold release) passed, so the refusals aren't blanket. 19/19, plus 11/11 on reviews and 8/8 on customer RLS reads.
- **Reviews had no write path from any client, and still can't have an RLS one** — submitting recomputes `mechanics.rating`, which no customer may write. **A second review is REFUSED, not an edit** (a rating already folded into a public average shouldn't be quietly revisable), so no client should offer "Edit review". Submitting now also recomputes **`job_count`**, which *nothing in this codebase had ever written* — it sat at 0 while four admin/mechanic surfaces displayed it. That fix is in the wrong place long-term; it belongs in `completeJob`. See Follow-ups.
- **A `reviews` RLS policy exists on the live dev database that no migration in this repo creates.** Verified live. `0046` records it — expect a **no-op on dev** and load-bearing on any environment that never got the manual edit, possibly including production. It fails **silently**: RLS returns zero rows rather than an error, so the app reads "you haven't reviewed this yet" and puts the customer through leaving the same review twice. Worth diffing the rest of `supabase/migrations/` against live for the same drift.
- **`POST /checkout/cancel` releases a hold left stranded by a failed booking write** — the mirror of `reportOrphanedHold` (that one tells ops; this gives the money back). **It cancels a PaymentIntent named in a request body, so ownership is proved from Stripe:** `prepareCheckoutFor` now stamps `metadata.customer_id`, and no match means no cancel. It also refuses a hold that has a booking row against it, and is idempotent (`{ok:true, released:false}` on a second call). The metadata line is the only change to the website's money path and it is additive. **Holds opened before this deploy have no stamp and can only be released by ops or Stripe's 7-day expiry** — self-clearing within a week.
- **Dispute photos go through us, not straight to Storage** — `job-media` is a public bucket with service-role-only writes holding *every* job's media, so a customer-write policy would open all of it. `POST /disputes/photos` takes `multipart/form-data`; that route can't do the `application/json` CSRF check the others do, and the Bearer requirement covers it (no cookies means no ambient credential to replay). **Dispute reads need no endpoints** — the "parties read" policies from `0025` already work, confirmed live.
- **Verified:** `npm run build` compiles all ten routes, `tsc --noEmit` clean, 109 unit tests pass (10 of them new), and the three live probes above (all test data deleted afterwards). Migration `0047` is rate-limit seeds only — data, no schema change.

**Web checkout: missing Stripe `return_url` ✅ (2026-08-05).** Found by Stripe's own monitoring, not by us — confirmations were being **rejected outright** whenever the issuer wanted a 3-D Secure challenge it wouldn't run in Stripe's iframe. The customer saw "Payment failed. Please try again." and retrying never helped, because it failed identically every time for the same card. It survived testing because the common test cards authorise without a challenge. **The mobile app was never affected** — `StripeProvider` there supplies `urlScheme="bmtcustomer"`, which is how stripe-react-native builds its return URL. Detail in [docs/tasks/03-booking-flow.md](tasks/03-booking-flow.md).
- **`redirect: "if_required"` does not make `return_url` optional.** It means "don't redirect unless you have to"; when Stripe decides it does have to and finds no return URL, it refuses the confirmation. Nothing is held, so no booking row is written — the funnel just dead-ends.
- `prepareCheckoutFor` now pins the intent to `payment_method_types: ["card"]`. Left unset it offered whatever the Stripe dashboard had enabled, including redirect-only methods that have no business on a manual-capture hold captured days later. **This is shared with the mobile app's PaymentSheet** (same `prepareCheckoutFor`), which now offers card only — no app-side change needed, but it changes what the sheet shows.
- **The return path is the substance of the fix, not the `return_url` line.** A redirect that fires unmounts `SlotPicker` and destroys every answer the customer gave (slot, address, parking, instructions, name, email, and the `checkout` result) while the hold goes live on their card — landing them on an empty "Pick a time" form, charged, with nothing in the CRM. Strictly worse than an honest error. So the draft is parked in `sessionStorage` keyed by PaymentIntent id **before** confirming, and replayed on return: retrieve the intent, and on **`requires_capture`** write the booking and go to `/book/confirmed/[id]` exactly as the non-redirect path does.
- **`requires_capture`, not `succeeded`.** A confirmed manual-capture hold never reaches `succeeded` until the job is captured — testing for `succeeded` would reject every good payment. Statuses that hold nothing (`requires_payment_method` and friends) restore the draft onto the form and show the error instead of resetting the customer to step one.
- Ordering is unchanged: hold first, then write the row, so "a payment failure leaves no orphaned booking row" still holds. The new case is the **other** direction — a live hold with no booking — which is now reported: `app/actions/orphaned-hold.ts` re-reads the intent's status from Stripe, skips it if a booking row already exists, then logs, records an `orphaned_hold` funnel event and emails `ADMIN_ALERT_EMAIL`. **It is a public endpoint, so it needs two spam gates, not one:** re-reading from Stripe kills fabricated intent ids, but a *genuine* orphan passes every check on every call by definition, so it also **alerts at most once per intent id** — the `orphaned_hold` event doubles as the record of having alerted (`funnel_events.event_name` is free-form, so no migration). Caught in review by the app repo. The customer is told plainly that funds are held and to contact us. The hold releases itself after 7 days.
- **Verified:** build, lint and 99 unit tests pass. New e2e spec `tests/e2e/stripe-redirect-return.spec.ts` covers both return branches — the app parks the draft for real, the intent is a real confirmed `requires_capture` hold, and the assertions are the booked row / no row. **⚠️ Not yet run: it needs `E2E_REG` (a reg that resolves live), which isn't in `.env.local`.** And the browser trip to the bank can't be automated at all — Stripe's in-browser `confirmPayment` is gated by hCaptcha, which never resolves under Playwright — so **one manual pass with `4000 0027 6000 3184` is still owed**, plus a look at the sandbox payments log for `return_url` failures on new confirmations.

**Task 18 Stage 1 ✅ (2026-07-29) — the mobile API scaffolding.** Migration `0043`. See [docs/tasks/18-mobile-api.md](tasks/18-mobile-api.md) for the whole spec. Stages 2 and 3 shipped 2026-08-04 (below); Stage 5 (customer actions) shipped 2026-08-05 and completed the task.
- `lib/supabase/mobile.ts` — Bearer-authenticated Supabase client (`createMobileClient`), plus `requireMobileUser()` / `optionalMobileUser()`. **This exists because `lib/supabase/server.ts` derives auth from COOKIES and mobile sends none.** That is a live data-loss trap, not a 401: a booking's `customer_id` is the caller, so a mobile booking through the cookie client would silently be written as a *guest* booking — invisible in the customer's account, with credit and preferred-mechanic handling skipped. It would pass a smoke test. **No mobile route may reach cookie-derived auth.** (Stage 3 is why the booking core now takes `customerId` as a parameter.)
- `POST /api/mobile/v1/auth/signup` — thin wrapper over the existing `createCustomerAccount()` in `lib/customers/provision.ts`, so web and app accounts have identical shape (service-role create, `email_confirm: true`, referral code, welcome credit, guest-booking links). **`app/actions/signup.ts` was not touched** — it already delegated to the same function. 201 `{userId}` / 409 taken / 400 validation.
- `POST /api/mobile/v1/vehicle/lookup` — thin wrapper over `lookupVehicleAction`, returning the `LookupResult` union unchanged at 200. Unauthenticated, because the app lets guests price a job first.
- `lib/mobile/respond.ts` — the shared `{ error }` contract. Error strings are shown to the customer **verbatim**, so they're product copy. **No CORS headers anywhere**, and `Content-Type: application/json` is *required* — JSON isn't a CORS-simple type, so demanding it means a cross-origin page can't POST to these endpoints without a preflight we never answer.
- **Rate limiting is Postgres-backed, not Redis** (`0043`: `api_rate_limits` + the atomic `consume_rate_limit()` function; service-role only). Chosen over Upstash to avoid a new vendor for pre-launch volume — the reasoning is written into the migration. `/vehicle/lookup` **spends money on every miss** (DVLA VES + DVSA MOT are billed per call) and the in-memory cache in `lookupVehicleAction` is per-serverless-instance so protects nothing. Limits: per user 6/min + 50/day, per IP 10/min + 200/day, plus a **global 5000/day spend ceiling**; signup 5/min + 20/day per IP. All live in `platform_settings`, so they're **tunable without a redeploy** (60s propagation). **The limiter fails closed** — if the counter is unreachable the request is refused, never waved through.
- Verified live against the dev project: real signup + referral code + immediate `signInWithPassword`, duplicate email → 409 not 500, real DVLA result, and the limit tripping at exactly the seeded thresholds. Probe account deleted. **⚠️ `0043` was applied manually by Brad on 2026-07-29 — it still needs applying on every other environment**, or all mobile endpoints 429 (by design).
- **Not done:** no automated test covers a mobile *route handler* yet (the pure catalogue helpers added in Stage 2 are unit-tested), and there's no shared cache in front of DVLA (worth adding, but it changes tax/MOT freshness so it's its own decision — see the task's follow-ups).

**Task 18 Stage 2 ✅ (2026-08-04) — browse, search and quote.** Migration `0044` (**data only** — it seeds `platform_settings` rows; no schema change, so the app does not need to regenerate types). This unblocked the app's booking step 2, which was calling three routes that did not exist and showing "Something went wrong".
- `lib/haynespro/catalogue.ts` — **the new shared core, and the point of the whole change.** "Which repairs can this car have, and what do they cost" now lives in one place, behind both clients. The website's `RepairBrowser` was refactored onto it and no longer decides any of that itself; it only decides how it looks. The two clients cannot quote different prices for the same job.
- `GET /api/mobile/v1/repairs/tree?reg=&node=` — one level of the catalogue. `GET /api/mobile/v1/repairs/search?reg=&q=` — keyword search. `POST /api/mobile/v1/quote` `{reg, repairNodeId}` — the canonical price, a thin wrapper over the **same `quoteRepair`** the web funnel prices with, so the figure shown is the figure charged.
- All three follow the `/vehicle/lookup` convention: a correct request with a negative answer is **200 with `{ok:false, code, message}`**, not an error. Only transport-level problems get a non-2xx `{error}`.
- **Search is best-first, not breadth-first — that is load-bearing, not a refinement.** HaynesPro has no keyword search, so we walk the tree; it has ~43 groups at the root and the priced repairs sit two levels below them, so a breadth-first walk spends its whole 40-expansion budget on the root's children and returns **zero hits** (verified live). Best-first works because the path to a matching leaf is itself named for the query — "Renew the front brake pads" sits under "Brake pads" under "Brakes" — so groups are expanded in order of how many query tokens their own name carries. Hits dedupe on **name, not id** (a T-Roc has four distinct "Clutch" nodes), and bookable repairs sort above **all** groups, since a group named exactly "Clutch" would otherwise bury every priced row. `truncated` means the walk stopped early and the app must say "closest matches".
- Rate limits: catalogue 60/min + 1500/day per IP, 40/min + 600/day per user, **global 30000/day**; search adds its own tighter 15/min + 300/day per IP on top, because one search can cost dozens of upstream calls where a browse costs one. Deliberately far looser than `/vehicle/lookup` — drilling through the tree is several requests in a row and almost all are memo hits. Same `platform_settings` mechanism, so still tunable without a redeploy.
- Verified live against the dev project on a real reg: root (43 groups) → drill-in → priced leaves; search "brake pads" → 14 priced hits in ~1.1s; quote total matched the browse price exactly; every negative arm and error status; the search limit tripping at the threshold with a decreasing `Retry-After`, **without** blocking browsing. The refactored website page renders identically. **⚠️ `0044` still needs applying** — until then the new limits fall back to identical code defaults, so the endpoints work and stay limited.

**Task 18 Stage 3 ✅ (2026-08-04) — checkout and booking create.** Migration `0045` (**data only** — it seeds `platform_settings` rows; no schema change, so the app does not need to regenerate types). This unblocked the app's checkout: both routes were missing, so the app got a **404 HTML page** it could only show as an unknown failure, and no customer could complete a booking.
- `POST /api/mobile/v1/checkout/prepare` `{postcode, vehicleReg, repairNodeId}` and `POST /api/mobile/v1/bookings`, both authenticated, both thin wrappers over the same code the website books through.
- `lib/bookings/create-booking.ts` — **the new shared core.** `createBooking(input, customerId)` and `prepareCheckoutFor(input, customerId)` moved out of `app/actions/create-booking.ts`, which is now two wrappers that resolve the caller from the cookie session. **`createBookingAction(input)` and `prepareCheckout(input)` keep their exact signatures — `slot-picker.tsx` was not edited.**
- **Why the core moved instead of the Server Action taking a `customerId` argument** (which is what the task spec suggested): every export of a `"use server"` file is a public endpoint the browser can call *with arguments of its choosing*, so a `customerId` parameter there would let anyone attach a booking to anyone else's account. In `lib/` it is a parameter of a function no client can reach. The wrappers also moved from `getSession()` to `getUser()`, which verifies the JWT instead of trusting the cookie's claims.
- **Nothing about the customer comes from the request body.** The id and the email come from the verified Bearer token (the email is the key the guest-match half of the "Customers can view own bookings" RLS policy compares against, so accepting it from the client would let someone attach a booking to another person's dashboard); the phone comes from the profile; the price is re-quoted from `(reg, repairNodeId)`; `creditAppliedPence` is a cap that the redeem clamps to the ledger balance. Each of those was tested by sending a hostile value.
- Staff accounts get **403** on both routes, matching the funnel's `wrongRole` gate.
- Rate limits: checkout 10/min + 60/day per user (20/min + 300/day per IP), booking create 5/min + 25/day per user (10/min + 100/day per IP) — **separate buckets from the catalogue**, so browsing can never get a customer refused at the payment step. Same `platform_settings` mechanism.
- Verified live against the dev project in Stripe test mode: prepare → `preauth` £60 matching the browse price; with £60 of credit granted → `free` with `chargePence: 0` (**the cookie/Bearer proof** — a cookie-authed handler would have found no credit); a `free` booking and a `preauth` booking against a genuinely confirmed `requires_capture` hold, both rows owned by the caller with the token's email; every negative arm as 200 JSON and every error arm as non-2xx JSON; the limit tripping while `/quote` kept working. The website's `/book/slot` renders unchanged. Probe account, bookings and credits deleted; the test hold cancelled. **⚠️ `0045` still needs applying** — until then the new limits fall back to identical code defaults.
- **Not done, and worth knowing:** the confirmed `stripePaymentIntentId` is still client-supplied and **unverified on both clients** — nothing checks the intent is ours, uncaptured, and large enough. Pre-existing on the website; the mobile route makes it reachable with curl and a bearer token. The fix belongs in `createBooking` so both clients get it at once, but it changes the website's money path, so it wants its own change. See the task's follow-ups.

**Booking requires a customer account, created BEFORE payment (2026-07-29).** Guest checkout is retired — every booking now creates (or signs into) an account so the customer lands on a dashboard that owns their job. It is **not** a new step: the name / email / phone block moved from the payment screen up to the slot screen ([slot-picker.tsx](../app/(customer)/book/slot/_components/slot-picker.tsx)) and gained a password field; signed-in customers see none of it, just "Booking as …".

Why before the pre-auth rather than after (the ordering matters more than the gate):
- Account creation is the failure-prone half (email already registered, weak password). Running it first means a failure never leaves an orphaned hold on someone's card — nothing has been authorised yet.
- It fixes a real pricing bug: `prepareCheckout` reads account credit from the session, and previously ran before we knew who the customer was, so a returning customer with credit had the **full** amount held. The session now exists by then, so credit is priced into the hold.
- `createBookingAction` stamps `customer_id` at insert — no `linkGuestBookings` backfill for new rows.

Shape of it:
- `lib/customers/provision.ts` — `createCustomerAccount()` (auth user + profile + referral code + welcome credit + guest-booking links), shared by `/signup` and the funnel. `app/actions/signup.ts` is now a thin wrapper over it.
- `app/actions/booking-account.ts` — `ensureCustomerAccount()` (create → sign in; if the email is already registered it silently tries the typed password first, and only then falls back to a "you've booked with us before" sign-in prompt) and `requestPasswordReset()`.
- **Customer password reset now exists** (there was none anywhere in the app — with a hard account gate, a forgotten password would otherwise block booking entirely). Same mechanism as the mechanic invite: `generateLink({ type: 'recovery' })` → our own `password_reset` email template (`emails/registry.ts`) → `/auth/callback` → new `/dashboard/set-password`. Reachable from the funnel's sign-in prompt and from `/login` ("Forgotten your password?").
- `linkGuestBookings` + the `customer_id`-nullable read paths stay for historic guest rows only.
- e2e `customer-booking.spec.ts` updated: the guest test fills the account block and clicks **"Continue to payment"** (was "Confirm booking"); the credit-covered test asserts against the signed-in test user's email since the confirm step no longer asks for one.

**Staff sessions can't book.** Only a `role='customer'` session counts as "booking as this account" — an admin or mechanic in the funnel gets an amber "You're signed in as an admin" panel with a **Sign out and continue** button (client-side `signOut()` + `router.refresh()`, so the funnel state survives; a server sign-out would redirect away). Without this an admin silently booked as themselves, and middleware then kept them off `/dashboard`, so the job was invisible to them. It's also what you want when testing the funnel from an admin browser.

**Admin customers area ✅ (2026-07-29).** Migration `0041`. `/admin/customers` (Network group in the sidebar): name / email / phone / joined / jobs / spend / last booking, with search, segment filter (has booked · never booked · open disputes), sort and pagination. Detail at `/admin/customers/[id]`: rollup strip (spend, jobs, credit, avg rating given) + four tabs — Overview (contact, referral code / referred-by, vehicles booked, reviews they've left), Jobs, Disputes (party to, either side, deep-linked to `/admin/disputes/[id]`), Credit (ledger + spendable balance). Reads go through the service-role client (already behind the admin gate; `auth.users` is unreachable via RLS). Bookings resolve by `customer_id` **or** `customer_email` so pre-account history still attaches. An amber callout counts legacy guest bookings with no account (`head: true` count — reads no rows).

⚠️ **Apply migration `0041`** — the list page 500s without it. It does two things, and the second is a pre-existing platform fix, not just this feature:

1. **`customer_admin_summary` view** — one row per customer with the jobs / completed / spend / last-booking / open-disputes rollups, computed in SQL. The list searches, sorts, aggregates and paginates against the view and never holds more than 25 rows. **The first cut rolled these up in JS from an unbounded `.select()` on `bookings`, which was wrong, not just slow:** Supabase's auto API caps an unbounded select at the project's max-rows setting (1000 by default), so every total would have been computed from the first 1000 rows and rendered as fact. The view joins `auth.users` for email/signup date, so it runs with owner privileges and is granted to `service_role` only — `revoke`d from anon + authenticated. Account credit is deliberately NOT in the view: `availableCreditPence()` owns that rule and the detail page calls it, rather than having two definitions that can drift.
2. **First indexes on `public.bookings`.** The table had none beyond its PK — every filter on `customer_id` / `customer_email` / `mechanic_id` / `status` / `scheduled_at` was a sequential scan, which is the customer dashboard, mechanic detail, dispatch and the admin job lists as much as this page. `0041` adds all five (plus `disputes(booking_id)`).

**`/admin/jobs` + CSV export paginate in SQL ✅ (2026-07-29).** Migration `0042`. Same class of bug, now fixed: the list read `.limit(1000)` and the export `.limit(5000)`, both filtering in JS — so booking 1001 was absent from the list and its counts, and booking 5001 from the CSV, with nothing to say so. Now:
- Tab / area / search / page all live in the URL and go to Postgres. The list holds 50 rows and reports `X–Y of TOTAL` from `count: 'exact'`.
- Shared predicate in [lib/admin/job-filters.ts](../lib/admin/job-filters.ts) so the CSV can't drift from the screen (it already had: the two search haystacks differed). Search now also covers `customer_email` and `repair_description`; a zero-padded ref like `00042` is stripped and matched numerically against the `job_number` bigint (an ilike could never match it), and a pasted uuid matches `id`. **14 new unit tests** — `npm test` is now 93.
- The export **streams**, paging 500 at a time with a stable `created_at, id` sort, so it's the complete matching set at any size and never holds it in memory. If it fails mid-stream the response has already started, so it appends an `EXPORT INCOMPLETE` marker row rather than truncating silently.
- `0042` adds `bookings(created_at desc)` + a partial `bookings(area)` index, and a `booking_area_options` view for the area dropdown (which used to be derived from the fetched rows — impossible once paginated). That view is `security_invoker = true`, so it respects the caller's RLS; the jobs page reads under the admin's own session, not the service-role client, and that's preserved.

Not yet live-fired: build + lint + 79 unit tests pass, but the e2e spec needs `HAYNESPRO_*` + `E2E_REG` and wasn't run this session. Worth a manual pass on the three branches (new email, returning customer with the right password, returning customer who needs the reset email).

**Mechanic provisioning reuses existing accounts; admins can also be mechanics (2026-07-20).** Owner decisions: (1) billing uses the EXACT HaynesPro book time, min 1h (`lib/pricing/billable.ts` — round-up-to-whole-hours retired); (2) approving an application (or admin-creating a mechanic) for an email that already has an account no longer fails — a **customer** converts (role flips to `mechanic`; their bookings/disputes/credits stay linked to the same user id), an **admin keeps role='admin'** and just gains a `mechanics` row, an existing mechanic errors. Shared logic in `lib/mechanics/provision.ts` (`ensureMechanicAccount`, used by `app/actions/approvals.ts` + `createMechanicAction`). **"Is a mechanic" now = has a `mechanics` row, not `role==='mechanic'`**: shared guard `lib/mechanics/require-mechanic.ts` replaced the per-file copies (job-offers/progress/media, mechanic-jobs/profile, documents, stripe-connect), and middleware `/mechanic/*`, `signInMechanic`, and the mechanic shell layout gate on the row (RLS select-own allows it for any role). Dispute party resolution (`lib/disputes/load.ts`, `partyForDispute`) now checks the booking relationship BEFORE the admin role, so an admin-mechanic acts as the mechanic on their own jobs (and can't arbitrate them). Verified live against the dev DB (customer-convert / admin-reuse / duplicate-reject / fresh-email all pass; throwaways cleaned up). Sign-in landing is unchanged: role decides (admins land on `/admin` and navigate to `/mechanic/jobs` manually).

**Task 17 ✅ (2026-07-20) — packaged-services catalogue REMOVED; repairs are the only booking type.** Migration `0040` (backfills `repair_description` onto legacy service bookings, then drops `bookings.service_id`, `haynespro_vehicle_cache.durations`, and the `services`, `service_categories`, `service_area_prices`, `service_parts`, `service_time_mappings`, `service_vehicle_exclusions` tables). The funnel is reg-only (`/book` manual car-details tab gone) and the picker step is **`/book/repairs`** (renamed from `/book/service`; permanent redirects for `/book/service` and `/services` live in `next.config.ts`). `quoteRepair()` is the only pricing path (`calculatePrice` + the duration ladder + `lib/haynespro/durations.ts` are deleted; `computePrice`/`resolveArea`/rate getters remain). Dispatch broadcasts with **no specialism filter**; specialisms are informational only, served from the static `lib/specialisms.ts`. Admin: `/admin/services` deleted; `/admin/pricing` keeps hourly rate + commission + cancel fees + areas only; the vehicles model page keeps Repair times (with toggles) / Manuals / Technical data. Every job surface labels by `repair_description`. e2e booking spec needs `HAYNESPRO_*` + `E2E_REG` env (skips otherwise). Full detail + follow-ups in `docs/tasks/17-remove-services.md`. ⚠️ **Apply migration `0040`** — until it runs, booking creation fails (the insert no longer supplies `service_id`, which the live column requires).

**Task 16 Stage G ✅ (2026-07-10) — bookable HaynesPro repairs on the funnel.** Migration `0038`. `/book/service` gained two tabs once a reg is in: **Our services** (packaged grid — also fixed: a stale hard-coded slug list was hiding every card except Diagnostic) and **Repairs for your car** — the HaynesPro repair tree for the resolved vehicle, browsable to timed leaves, each priced `billable hours × hourly rate` with a Book button into the normal funnel (`/book/match?repair=<nodeId>`). Every step re-quotes server-side from (reg, node) via `lib/haynespro/repair-booking.ts`; bookings attach to a hidden `custom-repair` container service and snapshot `repair_node_id` + `repair_description`, which all job surfaces (mechanic offer/list/detail, admin list/detail, customer dashboard, emails) prefer over the service name. Dispatch skips the specialism filter for repair bookings. Reg→HaynesPro matching also hardened: trim-noisy DVLA model strings ("RANGER WILDTRAK ECOBLUE 4X4 A") now resolve via progressively shorter model-prefix searches, badge→series derivation ("320D"→"3", "C220"→"C") and make-stripping ("MAZDA3"→"3") + local capacity/fuel/year scoring, and **hybrids/EVs no longer fail the fuel gate** (HaynesPro tags hybrids as their combustion fuel; DVLA fuel families are mapped and hybrid-named variants preferred — verified live: Cayenne reg → "Cayenne (9YA) 3.0 E-Hybrid"). **Validated: 40/40 matched in a live sweep of the UK's most common cars** (Fiesta→911 incl. BMW/Merc badges, hybrids, EVs, Mazda3). Confirmed: HaynesPro's Data Exchange API has NO reg/plate lookup in any spec group — the WorkshopData reg box is their VRM-partner bolt-on; ours arrives with the VRM supplier docs. **Per-model repair toggles** (migration `0039`): the admin Repair times tab has on/off switches on every group and timed repair (`repair_vehicle_exclusions`); OFF hides the node/branch from the customer Repairs browser and `quoteRepair` refuses excluded leaves. 80 unit tests + build green. ⚠️ **Apply migrations `0036`–`0039`** (verified still unapplied 2026-07-10): without them booking creation FAILS and nothing HaynesPro-derived caches.

**Task 16 ✅ complete (2026-07-09) — HaynesPro integration (vehicle-specific pricing, per-vehicle services, admin Vehicles area, mechanic SSO).** Migrations `0036` + `0037`. The full build shipped in one session, Stages A–F (see `docs/tasks/16-haynespro-integration.md` for detail):
- **Vehicle-specific pricing**: `calculatePrice(..., vehicle?: { reg })` — new top rung on the duration ladder: HaynesPro OEM book time for the exact car, **billed exactly, minimum 1h** (`lib/pricing/billable.ts`; round-up-to-whole-hours retired by owner decision 2026-07-20), then per-(service,area) override → service default → legacy. Regs resolve via DVLA details → `findCarTypesByDetailsV3` (VIN path ready for the VRM supplier), cached per reg ~30 days in `haynespro_vehicle_cache` with raw per-service hours, so match → slot → checkout-hold → booking all price identically. Bookings snapshot `duration_source` + `vehicle_raw_duration_hours`. Price hero shows "Estimated time on your {car}: Xh". Funnel NEVER blocks on HaynesPro — every failure falls through silently.
- **Per-vehicle service availability**: `service_vehicle_exclusions` (`0037`, keyed on stable HaynesPro make/model NAMES) — default ON, admin toggles OFF per model; `/book/service` hides excluded services once the reg resolves.
- **Admin Vehicles area** at `/admin/vehicles`: brand-logo grid (all 88 makes — pack bundled in `public/brands/`, built from the owner's `car logos/` SVGs + 2 PNG gap-fills, initials fallback) → models with HaynesPro car images → model page with engine-variant picker + 4 tabs (service toggles + resolved raw→billed durations, repair-times tree browse, repair manuals viewer, adjustments/capacities/ID-locations).
- **Mechanic SSO**: "Technical data" card on `/mechanic/jobs/[id]` → `GET /api/haynespro/sso` mints one-time WorkshopData Touch links (SOAP `registerVisitByDistributor`, verified live) with the booking vehicle pre-selected.
- **VRID gotcha handled**: the session token is shared via `platform_settings.haynespro_vrid` (new VRIDs invalidate old ones per username — never cache per instance; when probing the API by hand, use a DIFFERENT username, e.g. `bookmytech_probe`).
- ⚠️ **Apply migrations `0036` + `0037` before deploying** — without them pricing quietly behaves as before, but **booking creation fails** on the new snapshot columns. 75 unit tests + typecheck + production build green; the live-API chain (auth, times, tree, manuals, adjustments, SSO mint) was verified against the demo account this session. Not yet done: a live end-to-end booking after the migrations are applied. Owner also to eyeball the seeded `service_time_mappings` in `/admin/vehicles` on a few real cars. Demo credentials expire **2026-08-09**.

**Supplier API credentials received + assessed (2026-07-09).** Demo accounts for **HaynesPro Data Exchange** (vehicle-specific repair times / maintenance schedules — the "supplier parts API" Task 15 was waiting on, at least for durations), **HaynesPro Portal-to-Portal SSO** (mechanic deep-links into WorkshopData Touch), and a **VRM lookup supplier** (reg → VIN; endpoint still unknown — blocked on their docs). Auth + repair-times + VIN-decode + maintenance-service-times all **verified live** against the demo account. Full assessment, verified call chain, integration design and proposed Task 16 build order in **`docs/04-supplier-apis.md`**. Credentials appended to `.env.local` (never commit them). Demo expires **2026-08-09**.

**Sequential job numbers ✅ (2026-07-02).** Migration `0035`. Job references shown to customers, mechanics and admins were previously derived on the fly from the booking UUID (`id.slice(0, 8).toUpperCase()`) — which reads as random. They're now a real **sequential number** stored on `bookings.job_number` (a `bigint` fed by the `bookings_job_number_seq` sequence, `default nextval(...)`, unique index), displayed zero-padded via `formatJobNumber()` in `lib/utils.ts` (e.g. `1 → "00001"`). The migration **backfills existing rows in `created_at` order** (oldest = `#00001`) and advances the sequence past the max, so live jobs get renumbered. Every display + notification site was migrated off the UUID slice: create-booking email/SMS, customer confirmed page, mechanic job + resolutions pages, admin jobs list/detail/CSV-export (Ref column + search now match the job number), admin live monitor + activity feed, disputes list/detail + all dispute emails, resolution-center loaders/pages, dispatch-sweep admin email, and the refund-clawback ledger note. The old `bookingShortRef` helper was removed. Loaders that only held a `booking_id` (`lib/resolutions/load.ts`, admin resolutions page) now embed `booking:bookings(job_number)`. ⚠️ **Apply migration `0035`** — until it runs, `job_number` is null and refs render as `—`. Typecheck + lint + 47 unit tests pass; not live-fired this session.

**Task 15 ✅ complete (2026-07-01) — duration × hourly-rate pricing.** Migration `0033`. Labour is no longer a fixed per-service price: it's `duration_hours × a global hourly rate` (`platform_settings.hourly_rate_pence`, seeded £60). Parts still add on top; commission is unchanged (whole total, taken out of it). The area `labour_multiplier` is **retired from pricing** — areas now only resolve a per-(service, area) **duration** override (`service_area_prices.duration_hours`), which is how price "fluctuates by area". `services.starting_price_pence` is kept as a **cached indicative price** (= `round(default duration × rate)`), recomputed on any duration/rate change, so all customer-facing "from £X" previews keep working untouched. Engine (`lib/pricing/calculate.ts` + new `getHourlyRatePence`), booking snapshot (`service_duration_hours` + `hourly_rate_pence`), the admin service form (duration input) and `/admin/pricing` (global hourly-rate control + per-service duration cells) all updated; 16 pricing unit tests rewritten and passing. **Dummy durations seeded** — owner to set real values (and per-area durations, once the supplier parts API lands) in admin before go-live. A dedicated **per-area duration grid** is deferred: column + engine + `upsertServiceAreaPrice({ durationHours })` are ready, only the grid UI remains. ⚠️ **Apply migration `0033`** before testing; not live-fired against a running app this session (build + typecheck + tests pass). See `docs/tasks/15-hourly-duration-pricing.md`.

**Mechanic balance ledger + admin refund clawback ✅ (2026-07-01).** Migration `0034`. A new money-recovery layer on top of the instant-payout model.
- **Model (owner decision 2026-07-01):** mechanics are still paid **instantly** on job completion — BMT does **not** hold their money or run scheduled payouts. But when an admin refunds a customer, BMT fronts that cash from its **own Stripe balance**, and the mechanic (already paid) is put into **debt**: their balance goes **negative** and is **netted off their next job's payout** before any transfer goes out. Only the surplus transfers; the withheld part repays what BMT fronted.
- **Schema (`0034`):** `mechanic_ledger` — append-only signed-pence ledger (`earning` +, `payout` −, `refund_clawback` −, `adjustment` ±). `balance = SUM(amount_pence)` = what BMT owes the mechanic (negative = they owe BMT). Sits at ~£0 in steady state (earn then instantly pay out); only goes negative between a refund and its recovery. RLS mirrors `customer_credits`: mechanic reads own, admin reads all, **service-role writes only** (no browser INSERT).
- **Helpers** ([lib/mechanics/balance.ts](../lib/mechanics/balance.ts)): `mechanicBalancePence`, `mechanicBalanceSummary`, `recordEarning`/`recordPayout`/`recordRefundClawback`. Pure netting maths `nettedPayout(priorBalance, gross)` lives in [lib/earnings.ts](../lib/earnings.ts) (**8 new unit tests**, `npm test` now 47).
- **completeAndCharge** ([job-progress.ts](../app/actions/job-progress.ts)) now: reads prior balance → records the gross `earning` → transfers only `nettedPayout(...).transferPence` (not the full payout) → records the `payout` row → logs a `note` event for any amount withheld to recover a debt. A failed transfer writes no payout row, so the balance stays positive (owed) for retry — more correct than before.
- **Admin refund** ([bookings.ts](../app/actions/bookings.ts) → `refundBooking(bookingId, amountPence, reason)`): admin picks the amount (clamped to charged − already-refunded), refunds the card via `refundPayment`, writes a `payment_refunded` event, then `recordRefundClawback` debits the assigned mechanic (no mechanic → BMT absorbs it). UI is a **Refund customer** panel in the job-detail actions ([booking-actions.tsx](../app/(admin)/admin/(shell)/jobs/[id]/_components/booking-actions.tsx)); the Payment card shows the already-refunded total.
- **Balance read-outs:** admin mechanic detail (`/admin/mechanics/[id]`) has a **Balance** card (total earned / paid out / current balance + recent ledger + a red "owed to BMT / being recovered" state); the mechanic **earnings** page shows a current-balance strip that turns red with an explanation when negative.
- **Left the tested dispute flow ([disputes.ts](../app/actions/disputes.ts)) alone** — it still does its own transfer-reversal-based hold/release. The two refund paths coexist: disputes reverse the transfer (money still in Stripe), the new admin refund uses the ledger (money already paid out). ⚠️ **Apply migration `0034`** before testing. **Not live-fired against Stripe** this session — build + 47 unit tests pass. The clawback is **full refund amount** (owner's stated model); if you later want "mechanic bears only their share" or "admin splits it", that's a small change to `refundBooking`.

**Task 04 ✅ complete (2026-05-29).** The admin operations area is done: overview dashboard at `/admin`, bookings admin at `/admin/jobs` (+ detail, timeline, CSV export, Stripe status, cancel/reassign/dispute actions), and the mechanic invite flow. See the Task 04 sub-section in "What's done" for the per-step detail and the two ⚠️ follow-ups (enable Realtime replication on `bookings`; live-fire the booking actions).

**Task 05 ✅ complete (2026-06-03).** The full mechanic desktop dashboard shipped — auth + light shell, jobs page (KPIs + live broadcast offers + dispatch), daily schedule + SVG service-area map, job-detail view at `/mechanic/jobs/[id]` (cancel + reschedule-propose; the customer's accept/decline of a reschedule + the "replacement accepted" email are stubbed for Task 09), earnings page (`/mechanic/earnings` — KPIs + recharts chart + seed payouts), and availability + profile settings (`/mechanic/availability`, `/mechanic/profile` — working hours, radius slider with live map, specialisms grid, profile edit + avatar upload to Storage). Every mechanic page lives under the `(shell)` route group; URLs are unchanged. ⚠️ **Apply migrations `0007`–`0010`** before testing (mechanic session tracking, job offers, job actions, availability + avatars/storage bucket).

**Task 06 ✅ complete (2026-06-04).** The web-buildable scope of the mechanic mobile PWA shipped: PWA shell (Stage 1), responsive mobile + day view (Stage 2), offer-screen UI (Stage 3), the live job lifecycle + photos/signature + Stripe capture (Stage 4, delivered on the responsive desktop view), and reviews (Stage 5). Migrations `0011` (job media) + `0012` (reviews) applied. **Deferred to the native-app build by decision** (not bugs/omissions): push notifications / FCM, offline IndexedDB sync, GPS live-location, the bottom-tab app shell, and the Me tab — plus an editable per-mechanic daily earnings target. Mobile = responsive website, not an app shell; notifications = email + SMS, not push. Per-stage detail below.

**Task 07 ✅ complete (2026-06-04).** Mechanic onboarding + approvals shipped across all three stages:
- **Stage 1 — public application flow** at `/mechanics/apply` (public, no login; footer "Become a mechanic" link wired). 5 URL-driven steps (About → Business → Specialisms & area → Documents & references → Review) backed by a client `ApplicationProvider` (sessionStorage-persisted; bank details deliberately kept out of storage). Documents upload to a **private `mechanic-docs` bucket** via service-role; bank sort-code/account **AES-256-GCM encrypted** (`lib/crypto/encrypt.ts`, `APP_ENCRYPTION_KEY`). Submit inserts `mechanic_applications` (status='submitted') and fires applicant + admin emails. Migration `0013`.
- **Stage 2 — admin approvals queue** at `/admin/approvals` (under `(shell)`). Oldest-first queue + status filters; detail with a 7-item verification checklist (auto-screen file-presence/size/format in `lib/auto-screen/checks.ts`), 1-hour **signed-URL** "View" links, persisted manual "mark verified" toggles (`verification jsonb`, migration `0014`), and the auto-screen summary. Four actions in `app/actions/approvals.ts`: Approve / Approve-with-28-day-grace / Reject (mandatory reason) / Request-more-info. **Approve provisions the mechanic** (auth user → profile → `mechanics` row, seeds `mechanic_documents`) and emails a **magic-link** sign-in (reuses Task 04's `createMechanicAction` flow — deviation from the spec's temp-password wording, deliberately, since no reset screen exists). Needs-info mints a `resubmit_token`; `/mechanics/resubmit/[token]` lets the applicant re-upload + resubmit.
- **Stage 3 — documents management.** `/mechanic/documents` (upload + expiry warnings) and `/admin/documents` (filter by needs-review/expiring/expired + approve/reject). Migration `0015_mechanic_documents.sql`. Daily `/api/cron/document-expiry` sweep (in `vercel.json`, `0 8 * * *`) emails the mechanic at 30/7/0 days, marks expired docs, and sets the mechanic **offline** when a dispatch-gating insurance doc expires.

⚠️ **Apply migrations `0013`–`0015`** before testing. Set **`APP_ENCRYPTION_KEY`** (required — bank encryption) and ideally **`ADMIN_ALERT_EMAIL`** + **`CRON_SECRET`** + **`NEXT_PUBLIC_SITE_URL`** in prod. A dev `APP_ENCRYPTION_KEY` + `ADMIN_ALERT_EMAIL` were appended to local `.env.local`.

**Task 08 ✅ complete (2026-06-04).** Pricing engine + Stripe Connect payouts shipped across all three stages. Migrations `0016`–`0018`.
- **Stage 1 — pricing engine.** `lib/pricing/calculate.ts`: a pure `computePrice` + `resolveArea` (longest-prefix postcode match) and an async `calculatePrice(serviceId, postcode)` DB wrapper. `0016` adds `areas` + `service_area_prices` and snapshot columns on `bookings` (`area_id`, `base_price_pence`, `labour_multiplier`, `parts_price_pence`, `platform_fee_pence`, `mechanic_payout_pence`; reuses the existing `commission_rate`), seeds 5 areas + dummy parts per service/area, makes `service_area_prices.commission_rate` nullable and adds `services.commission_rate`. `/book/match` + `/book/slot` price via the engine; the PI amount **and** booking total are recomputed server-side from `(service, postcode)` so the client can't tamper, and the full breakdown is snapshotted onto the row. **Vitest added** (`npm test`, 16 cases). **Commission is charged on the whole total** (base + parts), owner decision — `lib/earnings.ts` updated to match (supersedes the labour-only model).
- **Stage 2 — admin pricing controls** at `/admin/pricing` (six sections: base prices, per-service commission, area multipliers, service/area overrides + parts, cancellation-fee tiers, default commission rates). `0017` adds `platform_settings` (seeded) + `pricing_audit_log` (append-only, admin-read). Server actions in `app/actions/pricing.ts` are all audited; reusable click-to-edit `InlineNumber`/`InlineText` cells with optimistic UI + toasts. Changes apply to **new bookings only** (engine snapshots the rate at creation).
- **Stage 3 — Stripe Connect Express** for mechanic payouts. `0018` adds `mechanics.stripe_account_id` + `stripe_onboarding_complete`/`charges_enabled`/`payouts_enabled`. `lib/stripe/connect.ts` + `app/actions/stripe-connect.ts` create the account lazily on the mechanic's first click and mint the hosted onboarding link; `/mechanic/onboarding/stripe` page ("Get paid" nav item) drives it. Webhook `/api/webhooks/stripe` handles `account.updated` → syncs the flags. **Going online is gated** on `stripe_payouts_enabled` (server + UI). `completeAndCharge` now transfers `mechanic_payout_pence` to the current (or replacement) mechanic's connected account after capture; **transfer failure is non-fatal + logged**. Earnings page reads real Stripe transfers (falls back to the weekly preview when not connected).

⚠️ **Apply migrations `0016`–`0018`** before testing. Set **`STRIPE_WEBHOOK_SECRET`** (from `stripe listen --forward-to localhost:3000/api/webhooks/stripe`, or the dashboard endpoint secret in prod) — the webhook 500s without it. `STRIPE_SECRET_KEY` (test) is already set. **Pro-tier commission (`take_rate_pro`) is seeded/editable but not yet applied to bookings** — no mechanic is assigned at creation under broadcast dispatch, so it's deferred to Task 11. The **end-to-end Stripe test-bank run was not performed in this session** (needs the running app + webhook secret); build, typecheck and unit tests all pass.

**Task 09 ✅ complete (2026-06-04).** Customer accounts + dashboard (Stage 1) and **messaging-only** Stage 2 shipped, plus both Task 05 carry-over stubs. **Stage 3 (smart dispatch) closed by owner decision** — keep broadcast first-come-first-serve; scoring/sequential/weights dropped, **Pro-tier dispatch priority deferred to Task 11**, the stalled-booking admin escalation already exists (`/api/cron/dispatch-sweep`, Task 05), and the customer sourcing screen now has **timed escalation copy (≥60s / ≥5min)**; the £5-credit fallthrough is deferred until a customer-credits system exists. **Deferred (not dropped):** Stage 2 live GPS tracking + map + Distance-Matrix ETA (native app); the **Twilio SMS fallback is moved to the END of the roadmap** (stubbed in `lib/sms/send-sms.ts` — build last). Migration `0019` adds the `messages` table + new `booking_events` types. What shipped:
- **Carry-over stubs.** Customer reschedule accept/decline — `respondToReschedule` in [customer-bookings.ts](../app/actions/customer-bookings.ts) + the reusable [`RescheduleProposal`](../components/customer/reschedule-proposal.tsx) banner, surfaced on the confirmation tracker and the dashboard active card. "Replacement accepted" email now fires from `acceptOffer` ([job-offers.ts](../app/actions/job-offers.ts)) — it detects a prior `cancelled` event and emails the customer (replacement wording vs. first-confirm wording), writing `mechanic_reassigned` vs `mechanic_assigned`.
- **Stage 1 — accounts.** `signUp` ([signup.ts](../app/actions/signup.ts)) creates the auth user via service-role (`email_confirm: true`) then signs in; `link-guest-bookings.ts` stamps `customer_id` onto guest bookings by email. `signInCustomer` added to [sign-in.ts](../app/actions/sign-in.ts) (role-gated). Pages: `/login` + `/signup` under the `(customer)` group (shared `AuthShell`). The confirmation CTA pre-fills signup (`?name=&email=`) or links to `/dashboard` when already signed in. `middleware.ts` gates `/dashboard` (customer-only; admins/mechanics routed to their area) and bounces signed-in users off `/login`+`/signup`. A single `<Toaster>` now lives at `app/(customer)/layout.tsx`.
- **Stage 1 — dashboard** at `/dashboard` ([page.tsx](../app/(customer)/dashboard/page.tsx), service-role read scoped to the user's id+email so it can join the assigned mechanic). Sections: **active booking card** (Realtime via `subscribeToBooking`, status pill, mechanic reveal, call [en_route/in_progress only] + message buttons, reschedule banner), **upcoming** (inline cancel with live fee preview + reschedule), **saved vehicles** (derived from bookings), **past jobs** (rebook deep-link + 48-h dispute mailto + review link), and `/dashboard/settings` (name + phone). Cancel charges the fee via **partial Stripe capture** of the pre-auth (remainder released; £0 → hold cancelled); tiers from `platform_settings`. The guest **confirmation tracker** ([booking-tracker.tsx](../app/(customer)/book/confirmed/[id]/_components/booking-tracker.tsx)) now polls + shows **escalating "finding your mechanic" copy** (≥60s, ≥5min) off the booking's `created_at`.
- **Stage 2 — messaging only.** `messages` table + RLS (0019); `sendMessage`/`markMessagesRead` ([messages.ts](../app/actions/messages.ts), service-role write after a booking-party check); shared [`MessagesThread`](../components/messages/messages-thread.tsx) (client read under RLS + Realtime via `subscribeToMessages`). Customer messages from the active card; mechanic at `/mechanic/jobs/[id]/messages` (linked from the job-detail Customer card). SMS fallback is a **stub** ([lib/sms/send-sms.ts](../lib/sms/send-sms.ts)).

⚠️ **Apply migration `0019`** before testing. **No Supabase Realtime / replication is required** — see the polling note below. The **end-to-end Stripe cancellation-fee capture wasn't live-fired** this session (needs the running app + a real pre-auth); build + 16 unit tests pass.

**Realtime → polling (2026-06-04, whole-app).** Book My Tech no longer uses Supabase Realtime anywhere — it polls instead, matching the proven gam-learn-crm chat pattern, so **no table ever needs replication enabled**. `lib/use-stay-fresh.ts` (ported `useStayFresh`: refetch on tab-refocus + on an interval, paused while hidden) replaced `lib/supabase/realtime.ts` (deleted). Converted: admin live monitor (15s), mechanic offer feed (10s) + offer screen (8s), customer active-booking card (20s), and the message thread (8s). The older `0008` migration still lists `job_offers` in the `supabase_realtime` publication, but nothing subscribes to it now — harmless, no action needed.

**Task 10 — analytics, parts & multi-city** (`docs/tasks/10-analytics-parts-multi-city.md`) — **in progress**, three independent stages, doing them in order, one commit per stage.

**Stage 1 ✅ complete (2026-06-04) — Analytics dashboard + funnel tracking.** Migration `0020`.
- **Tracking infra.** `funnel_events` table (anonymous `session_id` cookie + nullable `user_id`) written by the `trackEvent` server action ([track-event.ts](../app/actions/track-event.ts)) via the **service-role** client — no public INSERT policy, admin SELECT only (same privileged-write pattern as `booking_events`). Client wrapper `track()` in [lib/analytics/track.ts](../lib/analytics/track.ts) is fire-and-forget; step names live in the plain (non-client) module [lib/analytics/events.ts](../lib/analytics/events.ts) so server components import them without pulling the client graph. `TrackOnMount` ([components/analytics/track-on-mount.tsx](../components/analytics/track-on-mount.tsx)) fires view-style events reliably after navigation completes.
- **5 funnel events wired:** `reg_lookup_started` (landing hero reg form), `service_selected` (service-grid clicks), `price_viewed` (`/book/match` mount), `slot_picked` (slot picker → proceed-to-payment), `booking_confirmed` (server-side in `createBookingAction`, so it can't be lost to navigation).
- **`/admin/analytics`** (replaced the placeholder). URL-driven period selector (7d/30d/90d/year, `?period=`). Four KPI cards (GMV, net revenue, bookings, repeat rate) each with a vs-previous-period delta. GMV trend line with **current-vs-previous overlay** (solid brand / dashed muted), service-mix donut, top-areas + top-mechanics ranked boards, and the 5-stage conversion funnel with step-to-step conversion %.
- **Aggregation.** Two SECURITY DEFINER RPCs do the heavy lifting in Postgres: `analytics_funnel` (distinct-session counts per step, LEFT-JOINed onto a fixed 5-step list so every bar renders) and `analytics_gmv_series` (day/week-bucketed GMV/net). KPIs, service mix and the top boards aggregate a single bounded (≤5000-row) bookings fetch in JS — same house pattern as the overview page. Repeat rate = share of period bookings whose customer (by id, else lowercased email) had an earlier booking. Pure range/bucketing helpers in [lib/analytics/periods.ts](../lib/analytics/periods.ts), **unit-tested** (9 cases; `npm test` now 25 total).
- ⚠️ **Apply migration `0020`** before testing (table + 2 RPCs). Build + 25 unit tests pass; the dashboard wasn't exercised against live funnel data this session (no `funnel_events` rows exist yet — they accrue as visitors move through `/book`).

**Stage 2 ✅ complete (2026-06-04) — Parts margin layer.** Migration `0021`.
- **Owner decisions (asked + recorded):** (1) **commission stays on the whole total** (base+parts) — NOT switched to service-only; parts margin (supplier→BMT spread) is platform revenue tracked for reporting. (2) **Parts are configured on the service in admin** — a booking auto-snapshots the service's parts; no customer picker, no ad-hoc mechanic adds. (3) **Mechanic sourcing toggle**: `self` (default) = today's payout exactly; `bmt` reduces that booking's `mechanic_payout_pence` by the BMT-sourced lines. Existing bookings untouched.
- **Schema (`0021`):** `parts` (catalogue — **admin-only RLS**, supplier_cost/margin are platform secrets), `service_parts` (which parts a service needs + qty), `booking_parts` (per-booking line items — only BMT-price columns, so safe to expose to customer/mechanic under RLS; default `sourcing='self'`). Seeds **40 parts** + 7 sample service→part mappings (full-service, brakes-tyres, battery).
- **`/admin/parts`** (new sidebar item): catalogue list (search + category/stock filters, margin %, stock toggle, delete-guarded-if-on-a-booking), create/edit form with a **live margin calculator**, and **CSV import** at `/admin/parts/import` (upsert on SKU, per-row summary). Service→parts config lives on the **service edit page** (`ServicePartsEditor`). Actions in [parts.ts](../app/actions/parts.ts).
- **Pricing/booking:** [calculate.ts](../lib/pricing/calculate.ts) now sources `partsPence` from the service's real configured parts (falls back to the legacy dummy `service_area_prices.parts_price_pence` only when none configured). `createBookingAction` snapshots `booking_parts` at creation (service-role; non-fatal). Shared loader [lib/parts/service-parts.ts](../lib/parts/service-parts.ts); pure margin maths [lib/parts/margin.ts](../lib/parts/margin.ts) (unit-tested, `npm test` now 31).
- **Customer:** `/book/match` shows an itemised "What's included" (labour + parts + fixed price), read via service-role so only BMT prices surface.
- **Mechanic:** Parts card on the job detail with a per-line **self-source / order-via-BMT** toggle ([booking-parts.ts](../app/actions/booking-parts.ts) → `setPartSourcing`, recomputes payout). `EarningsBreakdown` updated to deduct BMT-sourced parts and note self-sourced ones; commission still on the whole total. `completeAndCharge` transfers the (recomputed) `mechanic_payout_pence`, so the Stripe transfer stays correct.
- ⚠️ **Apply migration `0021`** before testing. Build + 31 unit tests pass; not exercised against a live booking this session. The legacy `service_area_prices.parts_price_pence` control on `/admin/pricing` is now **superseded** for any service with configured parts (kept as the no-parts fallback). Admin job-detail per-booking parts/margin display was **not** added (not in acceptance criteria) — margin reporting is via the catalogue.

**Stage 3 ✅ complete (2026-06-04) — Multi-city expansion tooling.** Migration `0022`.
- **Schema (`0022`):** `areas` gains `slug` (unique, backfilled from name), `status` ('active'|'planned'|'paused'), `target_mechanic_count`, `referral_code`, `recruitment_headline`/`recruitment_blurb`, `launch_checklist jsonb`, `acquisition_budget_pence`. `status` is the ops lifecycle; **`is_active` stays the pricing-engine gate** and the actions keep the two in lockstep (only 'active' prices bookings). `mechanic_applications.source_area_id` tags applications to their originating area.
- **`/admin/areas`** (replaced placeholder): per-area table (status pill, mechanics vs target, bookings, active demand, GMV) + the **demand heatmap**. **`/admin/areas/[id]`**: KPIs, recruitment link, launch checklist, applications from that area, and a status control (`setAreaStatus`). **`/admin/areas/setup`**: 5-step **AreaWizard** (definition → pricing → recruitment → demand seeding → checklist → save-as-planned / create-&-activate). Actions in [areas.ts](../app/actions/areas.ts). "Launch a city" CTA from the overview.
- **Demand heatmap** ([components/admin/demand-heatmap.tsx](../components/admin/demand-heatmap.tsx)) is a dependency-free **postcode-district heat grid** (tiles scaled by demand; amber ring where undersupplied), keyed off the booking `area` outward-code. **Deviation:** not a Google-Maps overlay — no Maps Platform key is wired; the spec explicitly allows a chart alternative.
- **Public recruitment** at **`/mechanics/[area-slug]`** (read via service-role so **planned** areas recruit pre-launch; paused → 404). Area-specific copy + Apply CTA carrying `?area=<slug>`. `AreaCapture` persists the slug through the sessionStorage apply flow; `submitApplication` resolves slug → `source_area_id`. (Static `apply`/`resubmit` routes take precedence over the dynamic segment — no conflict.)
- ⚠️ **Apply migration `0022`** before testing. Build + 31 unit tests pass; not exercised against live data this session.

**Task 10 ✅ complete (2026-06-04)** — all three stages shipped (analytics `0020`, parts `0021`, multi-city `0022`). ⚠️ **Apply migrations `0020`–`0022`.**

**Roadmap change (2026-06-05):** Task 11's **Stage 2 (Mechanic Pro tier)** and the **Twilio SMS infrastructure** were pulled into a new **[Task 13 — Final integrations](tasks/13-final-integrations.md)** (the new last task, after Task 12). Task 11 is now just **Stage 1 (rebooking + reminders)** and **Stage 3 (referrals + loyalty)**. Task 13 carries a full **SMS touchpoint catalogue** of everything stubbed so far, to wire once the `sms-credits` top-up infra is installed.

**Task 11 Stage 1 ✅ complete (2026-06-05) — rebooking + service reminders.** Migration `0023`.
- **Same-mechanic rebooking.** One-tap `RebookControl` ([rebook-control.tsx](../app/(customer)/dashboard/_components/rebook-control.tsx)) on past jobs deep-links to `/book/slot` with vehicle/service/postcode pre-filled (skips reg lookup + service pick) and a "same mechanic if available" toggle → `?pref=<mechanicId>` → `bookings.preferred_mechanic_id`. `dispatchBooking` offers the job **exclusively** to that mechanic when they're online + eligible (writes a `preferred_exclusive_offer` note event), else broadcasts normally. If the preferred mechanic doesn't accept, the existing 5-min dispatch-stall escalation surfaces it to admin — **no auto-rebroadcast** in this task (deliberate).
- **Service reminders.** `reminder_schedules` table; reminders derived at job completion ([scheduleRemindersForBooking](../lib/reminders/schedule-booking.ts) hooked into `completeAndCharge`) and back-filled daily by `/api/cron/schedule-reminders`. The hourly `/api/cron/send-reminders` sends due ones via MJML email (`emails/reminder.ts`) on the customer's chosen channels. Types: MOT due (DVLA expiry − 30d), annual service (+12mo), winter battery (next 1 Oct), summer air-con (next 15 May), brake follow-up (+6mo after a brakes job). Pure `deriveReminders` unit-tested (`npm test` now 36).
- **Click-through tracking.** Each reminder has a unique `token`; the CTA hits `/r/<token>`, which stamps `acted_on_at` and deep-links a pre-filled rebook.
- **Preferences UI** at `/dashboard/settings/reminders` (master toggle + email/SMS channels; `profiles.reminders_enabled/reminder_via_email/reminder_via_sms`).
- **Deviations:** crons are Next API routes + `vercel.json` (`0 6 * * *` / `0 * * * *`), **not** Supabase edge functions (project convention). **Push dropped** — email + SMS only, per the notifications decision; the **SMS channel is wired but `sendSms` is the Task 13 stub** (no-ops today). ⚠️ **Apply migration `0023`.** Build + 36 unit tests pass; not exercised against live data this session (no completed bookings to seed reminders from yet).

**Task 11 Stage 3 ✅ complete (2026-06-05) — referrals + account credits.** Migration `0024`.
- **Referrals.** Every customer gets a unique `BMT######` code (minted in `signUp`, existing customers back-filled in `0024`). Share via `ReferralCard` on the dashboard (copy link / Web Share). `?ref=<code>` flows through the signup page → `signUp`, which sets `profiles.referred_by` and grants the referee a £10 `referral_welcome` credit. The referrer's £10 `referral_bonus` is granted in `completeAndCharge` when the referee completes their **first** booking.
- **Credits = a ledger** (`customer_credits`: + grants / − redemptions, balance = unexpired sum). `prepareCheckout` applies `min(balance, total)` server-side; `createBookingAction` redeems it and snapshots `bookings.credit_applied_pence`. Mechanic payout + platform fee stay on the full total — credit is platform-funded.
- **The pre-auth hold is ALWAYS taken at booking (owner decision 2026-06-05).** `bookings.payment_mode` is just `preauth` (default — manual-capture hold of `total − credit`; guest path unchanged) or `free` (credit ≥ total → nothing to authorise, no card). The **Trusted-Customer skip-pre-auth / SetupIntent "deferred" flow was removed** — there is no loyalty path that avoids the hold. The Trusted Customer status/badge was dropped with it (no remaining benefit).
- ⚠️ **Apply migration `0024`.** Build + 39 unit tests pass. The credit redemption + `free` path weren't live-fired against Stripe this session; the guest pre-auth path is byte-for-byte unchanged.

**Task 11 ✅ complete (2026-06-05)** — Stage 1 (`0023`) + Stage 3 (`0024`); Stage 2 (Pro tier) moved to Task 13.

**Task 12 Stage 1 ✅ complete (2026-06-05) — disputes, refunds, mechanic suspensions.** Migration `0025`.
- **Open:** customer raises from past jobs within 48h (`/dashboard/disputes/new/[bookingId]`, replaces the mailto stub); mechanic from the job detail ("Raise an issue"). `openDispute` → booking `disputed`, **holds the mechanic payout** (reverses the Stripe transfer), emails admin + the other party. Disputed jobs stay visible on the dashboard with a "View dispute" link.
- **Lifecycle:** 3-party `dispute_messages` thread (customer / mechanic / **admin mediator**); shared `DisputeThread` (polling). States opened → responded → escalated → resolved/withdrawn. Opener can **withdraw** (releases the held payout). Manual + auto escalation (`/api/cron/escalate-disputes` hourly, 48h rule).
- **Admin arbitration:** `/admin/disputes` queue + `/admin/disputes/[id]` case file (payment status from the audit trail, suggested-resolution rule, thread, decision panel). `resolveDispute` → **Stripe refund** (`lib/stripe/refund.ts`), **compensation credit** (`customer_credits`), payout re-transfer (refunds eat the mechanic's share first), **mechanic flag** on a loss (3 losses in 30d → auto-suspend), emails both parties.
- **Suspensions:** `SuspensionControls` on `/admin/mechanics/[id]` (reason + optional end date) → `mechanics.is_suspended/suspended_until`; **dispatch excludes active suspensions**; `/api/cron/lift-suspensions` (daily) auto-lifts expired ones; suspend/lift emails; history on the mechanic detail.
- ⚠️ **Apply migration `0025`.** Build + 39 tests pass. **Refund / transfer-reversal / re-transfer Stripe paths NOT live-fired** — exercise a real resolution before relying on the money flow. Party self-resolution = withdraw; money outcomes are admin-gated (deliberate). Stages 2–4 of Task 12 (polish / ops / launch checklist — much of it founder/external) not started.

**Task 13 Stage B ✅ complete (2026-06-06) — SMS infrastructure + touchpoints.** Migration `0026`.
- Ported the `sms-credits` skill to BMT's stack — **Next.js route handlers + server actions, not Supabase edge functions**. SMS state in a `sms_settings` singleton (typed integer balance, atomic `reserve_sms_credit()`/`refund_sms_credit()` RPCs: reserve-before-Twilio, refund-on-failure → no oversend, never charge a failed send). Ledgers `sms_credit_purchases` + `sms_log`. All three tables RLS-locked (service-role only).
- `lib/sms/send-sms.ts` is now a **real Twilio sender** (signature unchanged, so all existing best-effort call sites just start working). Admin panel **`/admin/sms`** (Commercial nav): balance + enable toggle + sender ID + low-credit alert email + 10p/credit packages + test send + purchase history.
- **Buy credits = GoCardless** Instant Bank Pay (`app/actions/sms.ts` → billing request + flow). The agency reselling credits to the BMT owner — **Stripe is untouched** (that's the owner charging booking customers). Webhook **`/api/webhooks/gocardless-sms`** verifies HMAC over the raw body, tops up idempotently (unique index on payment id), and raises a paid **Xero** invoice (env-gated `XERO_*`, non-fatal).
- **Touchpoints:** #1 message fallback (now sends + stamps `messages.sms_notified_at`), #2 **new unread-message sweep cron** `/api/cron/message-sms-sweep` (`*/5`, one nudge per booking-recipient, stamps to avoid double-text), #3 reminders (already wired). Added SMS to **#4 mechanic on the way** + **#5 booking confirmed/complete/cancelled**. #7 dispatch-stall + #8 referral credit left **email-only**.
- ⚠️ **Apply migration `0026`.** Code compiles clean (the build's only TS errors are the pre-existing missing-`vitest` ones). **NOT live-fired** — needs Twilio + GoCardless (+ optional Xero) creds; see the env list in `docs/tasks/13-final-integrations.md`. **Booking funnel still doesn't collect a phone** → `bookings.customer_phone` is now backfilled from `profiles.phone` for signed-in customers, but **guest bookings have no phone**, so their lifecycle SMS stay dormant until the funnel collects one (follow-up).

**Next up: Task 12 Stage 2 remainder** (mechanic no-show auto-detection, the empty-state sweep, the accessibility audit and Lighthouse pass) **or Task 13 Stage A — Mechanic Pro tier** (eligibility cron, 12% take-rate snapshot, 5s dispatch head-start, instant payouts, `/mechanic/pro`, Pro badge, gained/lost notifications — SMS now available for these). Note `mechanics.is_pro` already exists and is DISPLAYED on three admin/mechanic surfaces, but nothing in the codebase ever sets it, so the badge is currently decorative. Also still open: **Task 12 Stages 3–4** (ops readiness / launch checklist). Still deferred elsewhere: **live GPS tracking** (native app) and the **partial-deposit model** (booking copy says "pre-authorised", full price held — see project memory; the pre-auth hold is always taken at booking). ✅ **HaynesPro is live again** (verified 2026-08-26, both Data Exchange and SSO) after the demo licence lapsed on 2026-08-09 and took the whole funnel down for 17 days — the health row self-heals on the first real lookup, but **run a live end-to-end booking to confirm** and find out the new expiry date. ✅ **Migrations `0048`–`0051` are all applied** — confirmed against the live schema 2026-09-01. Manual vehicle selection is live on the website and ready on the API for the app to wire its "Wrong car?" flow to.

**Task 14 ✅ complete (2026-07-01) — Resolution Center (mechanic ↔ admin).** Migration `0032`. An **internal** case system for mechanics + admins to raise/work issues about a specific job (e.g. "can't complete this — please redistribute"). **Deliberately separate from the customer-facing `disputes` system** (`0025`): 2-party only, **never visible to or notifying the customer**, jobs picked from a dropdown, reasons **admin-configured**, geared toward admin **redistribution**. The only customer touch-point is an admin-initiated email/SMS from the case workbench.
- **Schema (`0032`):** `resolution_reasons` (admin-configurable list, seeded 7, soft-delete via `active`, RLS SELECT for mechanic+admin only), `resolution_cases` (many-per-booking, snapshots `reason_label`; mechanic reads own, admin all; **no customer policy**), `resolution_messages` (internal mechanic/admin thread). Added `resolution_opened` + `resolution_redistributed` to the `booking_events` enum.
- **Actions** ([resolutions.ts](../app/actions/resolutions.ts)): `requireStaff`/`requireAdmin` guards, service-role writes. `openResolutionCase`, `postResolutionMessage`, `updateResolutionStatus`, `redistributeFromCase` (mirrors the cancel+rebroadcast in [mechanic-jobs.ts](../app/actions/mechanic-jobs.ts) → unassign, `sourcing_mechanic`, `dispatchBooking`; logs an event, marks case redistributed), `sendCaseCustomerEmail`/`sendCaseCustomerSms` (pick a template via `renderTemplateEmail`/`renderSmsTemplate` **or** write manual — each optional; every send logged as an admin note), reason CRUD. **Opening a case emails staff only** (admin team always; the mechanic when an admin raised it) via **configurable** registry templates `resolution_opened_admin`/`resolution_opened_mechanic` (editable at `/admin/emails`) — the customer is never notified of a case.
- **Mechanic UI:** **"Get help"** nav item ([nav-items.ts](../components/mechanic/nav-items.ts), `LifeBuoy`) → `/mechanic/resolutions` (list / `new` with job+reason `Select` dropdowns / `[id]` detail + internal thread + close).
- **Admin UI:** **"Resolution Center"** nav item (Operations) → `/admin/resolutions` (list / `[id]` workbench: summary, redistribute + status controls, customer-comms email/SMS panel, thread / `reasons` CRUD editor).
- Shared code in [components/resolutions/](../components/resolutions/), [lib/resolutions/load.ts](../lib/resolutions/load.ts), [lib/resolutions/constants.ts](../lib/resolutions/constants.ts).
- ⚠️ **Apply migration `0032`** before testing. **Not live-fired** against a running app this session (redistribute re-dispatch + customer email/SMS need the app + Twilio/Resend creds).

⚡ **Interim delivery (2026-06-03):** the **live job lifecycle** (start journey → en route → in progress → complete + Stripe capture) was shipped early on the **desktop** dashboard — the status enum and `en_route_at`/`started_at`/`completed_at` columns already existed (0004), so no mobile app was needed to drive them. See the "Interim delivery" block at the top of the Task 06 md. What shipped:
- `app/actions/job-progress.ts` — `startJourney` / `beginWork` / `completeAndCharge` (the last captures the manual-capture Stripe pre-auth + emails a receipt; capture failure leaves the job retryable).
- `jobs/[id]/_components/job-actions.tsx` — the old "use the mobile app" placeholder is now real Start journey / Begin work / Complete & charge buttons.
- `book/confirmed/[id]` — now a live customer status tracker (`_components/booking-tracker.tsx`): Booked → Mechanic confirmed (reveals mechanic name/avatar/rating) → On the way → Work in progress → Complete. Refresh-based.
- **Job photos + customer signature on the web view** — `0011_job_media.sql` adds a `booking_media` table + public `job-media` bucket; `app/actions/job-media.ts` (`uploadJobPhoto` / `deleteJobPhoto` / `saveSignature`) and the `photo-uploader.tsx` / `signature-pad.tsx` components wire it into the job-detail. Completion is gated on a captured signature (a dependency-free `<canvas>` pad, not the `signature_pad` library). ⚠️ **Apply migration `0011`** before testing.
- **Reviews (Stage 5)** — `0012_reviews.sql` adds the `reviews` table; `app/actions/reviews.ts` has `submitReview` (guest; recomputes `mechanics.rating`) + `respondToReview`. The mechanic `/mechanic/reviews` page is now real (average/count/responded KPIs, rating filter, respond/edit reply). Customers review at `/review/[bookingId]` — linked from the completed-state tracker CTA and one-tap star deep-links in the receipt email (`siteUrl()` added to `lib/utils.ts`; set `NEXT_PUBLIC_SITE_URL` in prod for correct email links). ⚠️ **Apply migration `0012`**. The **Me tab + Pro tier** stay deferred (mobile shell / Task 11).

- **Stage 1 — PWA shell** — installable + offline. Manifest via Next 16's `app/manifest.ts` (served `/manifest.webmanifest`, `start_url: /mechanic`); icons hand-cranked from `logo.png` with `sips` into `public/icons/`. **Service worker is hand-rolled `public/sw.js`** (registered prod-only via `components/pwa/service-worker-register.tsx`) — NOT `@serwist/next`, because Serwist needs webpack config and this app builds with Turbopack. Offline fallback `public/offline.html`. Install banner `components/pwa/install-prompt.tsx` (mounted in the mechanic shell; `beforeinstallprompt` on Android/Chromium + iOS instructions). `next.config.ts` got sw.js + security headers. Apple meta + theme-color in `app/layout.tsx`. ⚠️ Install can only be verified on a real device over HTTPS; the production build passes.
  - 🔧 Also fixed a latent **Stage 5 build error** the build surfaced: `app/actions/reviews.ts` (a `"use server"` file) exported the `REVIEW_TAGS` constant, which Next forbids — moved to `lib/reviews/tags.ts`. (The Stage 5 commit `9423f3c` would not have built in prod.)

- **Stage 2 — responsive mobile (no app shell)** — the desktop sidebar is now `hidden md:flex`; below `md` a **hamburger + slide-in drawer** (`components/mechanic/mobile-nav.tsx`, sharing `components/mechanic/nav-items.ts` with the sidebar) carries the nav. Top bar + shell padding are responsive with `env(safe-area-inset-*)` insets (`viewportFit: "cover"` added). The jobs page gained a **day-view header** (`jobs/_components/day-view-header.tsx`) — greeting + "N jobs · £X booked" + a circular **earnings-goal ring** (`components/mechanic/earnings-ring.tsx`, fixed `DAILY_TARGET_PENCE` default). Production build passes; real-device responsive check still advisable.

**Mobile nav decision (2026-06-04):** the mobile experience is a **responsive website on a phone, NOT an app-style shell** — the bottom-tab drawer in Task 06 Stage 2 is **deferred to the real app build**; the responsive hamburger drawer covers it for now.
**Notifications decision (2026-06-04):** customer/admin/mechanic notifications go via **email + SMS** (SMS sender not yet built), **not web push** — so Task 06 Stage 3 is **offer-screen UI only**; skip the push half until the native app.

- **Stage 3 — offer-screen UI** (no countdown, no push) — focused full-screen offer at `/mechanic/offer/[id]` (outside the `(shell)` group): urgency bar ("first to accept wins", no timer), gradient earnings highlight, four info tiles, truncated customer notes, large Accept/Decline + swipe-to-decline, and realtime that flips to a "no longer available" state if another mechanic accepts first. Reuses `acceptOffer`/`declineOffer`; offer cards in the feed now link to it. No countdown (broadcast first-to-accept) and no push (email/SMS instead).

Still open: the **Me tab**, offline IndexedDB sync, GPS live-location, and the deferred bottom-tab app shell + push notifications. An editable per-mechanic daily earnings target (Stage 2 ring) is a small follow-up. Read the task doc before continuing.

**Carry-over watch-outs:**
- ~~**Supabase Realtime** — enable replication on `public.bookings`…~~ **No longer applicable (2026-06-04):** the whole app polls via `lib/use-stay-fresh.ts` instead of Realtime, so no replication is needed anywhere. (See the "Realtime → polling" note in the Task 09 section.)
- **`booking_events` is append-only** — never UPDATE or DELETE rows; write a corrective `event_type = 'note'` row instead. The mechanic lifecycle actions (accept/en-route/start/complete) in Task 05 should each write an event, same as the admin actions do.
- **Cancellation/capture fees are still out of scope** until Task 12. Stripe auto-releases an uncaptured manual auth after 7 days.
- **`sonner` is wired** at the admin shell layout but not the customer/mechanic side yet. Mount a separate `<Toaster />` in the mechanic tree if Task 05 wants toasts.
- **The three admin booking actions weren't live-fired** (append-only audit rows) — worth exercising one before building on top of the lifecycle in Task 05.

## Picking up this project on a different machine

1. `git pull` to get the latest commits (last known: `c8e98ea`).
2. `npm install` to pick up any new deps (`mjml`, `recharts`).
3. Ensure `.env.local` exists with all required secrets — full list in this file under "Stack quirks worth knowing" plus `NEXT_PUBLIC_SITE_URL=http://localhost:3000` for local dev and a real `RESEND_API_KEY` for invite emails.
4. Confirm Supabase Auth URL Configuration includes `http://localhost:3000/auth/callback` in Redirect URLs (one-time per Supabase project).
5. Apply any un-applied migrations in `supabase/migrations/` via the Studio SQL editor (latest is `0006_admin_read_all_profiles.sql`).
6. `npm run build` once to confirm everything compiles. Should produce 30 routes including `/admin/jobs`, `/admin/jobs/[id]`, `/admin/jobs/export`, `/admin/mechanics`, `/auth/callback`, `/mechanic`.
7. Read this section + the Task 04 sub-section in "What's done" + the "Current task" section, then resume on Task 05.

## Working principles

- **Read before writing.** When asked to do a task, first summarise back what you understand and the steps you'll take. Don't write code until the human has confirmed.
- **Server components by default.** Add `"use client"` only when interactivity is needed.
- **Tailwind v4 utilities only.** Tokens live in `@theme` in `app/globals.css` and are referenced by name (`bg-brand-blue`, never `bg-[#2563EB]`). There is NO `tailwind.config.ts` — v4 is CSS-first.
- **Money is integer pence.** Never floats.
- **Update this HANDOFF when a task completes.** Mark what changed, what's the new "current task".

## Stack quirks worth knowing

- **Next 16** has deprecated `middleware.ts` in favour of `proxy.ts`. Renaming + updating the export name is a tiny follow-up but harmless to defer.
- **Tailwind v4** uses CSS-first config via `@theme { ... }` in `app/globals.css`. No `tailwind.config.ts` file.
- **`lucide-react` v1** dropped brand icons (Twitter/Instagram/LinkedIn). Hand-rolled SVGs live inline in `app/(customer)/_components/footer.tsx`.
- **`Icon` primitive** takes an `icon: LucideIcon` component prop, not a `name` string — preserves tree-shaking. Call sites: `import { Zap } from "lucide-react"; <Icon icon={Zap} />`.
- **Route groups + `tsc`**: bare `npx tsc --noEmit` reports a false-positive validator error because `.next/types/validator.ts` doesn't perfectly track route groups (looks for `app/page.tsx` when the page is at `app/(customer)/page.tsx`). `npm run build` passes cleanly — the build pipeline handles route groups correctly.
- **DVLA vs DVSA**: DVLA Vehicle Enquiry Service gives tax/MOT status but **not** the model. DVSA MOT History API gives the model (and full MOT history). We hit both in parallel and merge — see `app/actions/lookup-vehicle.ts`. Required env vars when running with real keys: `DVLA_API_KEY` (VES) plus `MOT_API_KEY` / `MOT_CLIENT_ID` / `MOT_CLIENT_SECRET` / `MOT_TOKEN_URL` / `MOT_SCOPE` (MOT). Missing either set falls back gracefully — DVLA to stub data, MOT to "no model".

## When in doubt

- For product / feature questions → check `00-working-brief.md`
- For "where does this file go" → check `01-architecture.md`
- For database / schema → check `02-data-model.md`
- For colours / spacing / component patterns → check `03-design-system.md`
- For supplier APIs (HaynesPro repair times, VRM lookup, SSO) → check `04-supplier-apis.md`
- For step-by-step instructions on the current task → check the task doc
