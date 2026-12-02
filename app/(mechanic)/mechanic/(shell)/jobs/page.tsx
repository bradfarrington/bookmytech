import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { geocodePostcode, haversineMiles, type LatLng } from "@/lib/geo/postcodes";
import { bookingPayoutPence } from "@/lib/earnings";
import { formatPrice } from "@/lib/utils";
import { ALL_DAY_SLOT, formatBookingWhen, isFlexibleBooking } from "@/lib/slots";
import { KpiCards, type MechanicKpis } from "./_components/kpi-cards";
import { OfferFeed, type OfferView } from "./_components/offer-feed";
import { Schedule, type ScheduleItem } from "./_components/schedule";
import { AreaMap, type AreaPin } from "./_components/area-map";
import { DayViewHeader } from "./_components/day-view-header";
import { RunningLate, type LateCandidate } from "./_components/running-late";

// Daily earnings goal for the day-view ring. A fixed default for now; making it
// editable per-mechanic in the profile is a small follow-up (needs a column).
const DAILY_TARGET_PENCE = 24_000;

function greetingFor(hour: number): string {
  if (hour < 12) return "Morning";
  if (hour < 18) return "Afternoon";
  return "Evening";
}

// One-to-one Supabase joins arrive typed as arrays; normalise to a single row.
function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

interface OfferRow {
  id: string;
  offered_at: string;
  booking: unknown;
}

interface BookingJoin {
  id: string;
  vehicle_reg: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  area: string | null;
  postcode: string | null;
  scheduled_at: string | null;
  slot_window: string | null;
  candidate_days: string[] | null;
  total_pence: number | null;
  commission_rate: number | null;
  mechanic_payout_pence: number | null;
  mechanic_take_home_pence: number | null;
  stripe_fee_pence: number | null;
  discount_pence: number | null;
  credit_applied_pence: number | null;
  repair_description: string | null;
}

interface ScheduleRow {
  id: string;
  scheduled_at: string | null;
  slot_window: string | null;
  candidate_days: string[] | null;
  status: string;
  postcode: string | null;
  area: string | null;
  total_pence: number | null;
  commission_rate: number | null;
  mechanic_payout_pence: number | null;
  mechanic_take_home_pence: number | null;
  stripe_fee_pence: number | null;
  discount_pence: number | null;
  credit_applied_pence: number | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  repair_description: string | null;
}

interface CompletedRow {
  total_pence: number | null;
  commission_rate: number | null;
  mechanic_payout_pence: number | null;
  mechanic_take_home_pence: number | null;
  stripe_fee_pence: number | null;
  discount_pence: number | null;
  credit_applied_pence: number | null;
  completed_at: string | null;
}

const UPCOMING_STATUSES = ["confirmed", "en_route", "in_progress"];

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfWeek(): Date {
  const d = startOfToday();
  const diff = (d.getDay() + 6) % 7; // days since Monday
  d.setDate(d.getDate() - diff);
  return d;
}

export default async function MechanicJobsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/mechanic/login");

  const [{ data: mechanic }, { data: profile }] = await Promise.all([
    supabase
      .from("mechanics")
      .select("base_postcode, service_radius_miles, rating")
      .eq("id", user.id)
      .single(),
    supabase.from("profiles").select("full_name").eq("id", user.id).single(),
  ]);
  const firstName = profile?.full_name?.trim().split(/\s+/)[0] || "there";

  const baseCoords: LatLng | null = await geocodePostcode(mechanic?.base_postcode);
  const radiusMiles = mechanic?.service_radius_miles ?? 10;

  // --- Live offers ----------------------------------------------------------
  const { data: offerRows } = await supabase
    .from("job_offers")
    .select(
      "id, offered_at, booking:bookings(id, vehicle_reg, vehicle_make, vehicle_model, area, postcode, scheduled_at, slot_window, candidate_days, total_pence, commission_rate, mechanic_payout_pence, mechanic_take_home_pence, stripe_fee_pence, discount_pence, credit_applied_pence, repair_description)",
    )
    .eq("mechanic_id", user.id)
    .is("response", null)
    .order("offered_at", { ascending: false });

  const offers: OfferView[] = [];
  for (const row of (offerRows ?? []) as unknown as OfferRow[]) {
    const b = one(row.booking as never) as BookingJoin | null;
    if (!b) continue;

    let distanceLabel: string | null = null;
    if (baseCoords && b.postcode) {
      const jobCoords = await geocodePostcode(b.postcode);
      if (jobCoords) distanceLabel = `${haversineMiles(baseCoords, jobCoords).toFixed(1)} mi`;
    }

    offers.push({
      id: row.id,
      bookingId: b.id,
      offeredAt: row.offered_at,
      serviceName: b.repair_description ?? "Vehicle repair",
      vehicle: [b.vehicle_make, b.vehicle_model].filter(Boolean).join(" ") || "Vehicle",
      reg: b.vehicle_reg ?? "",
      area: b.area ?? b.postcode ?? "Location not set",
      distanceLabel,
      slot: formatBookingWhen(b, { relative: true }),
      earningsPence: bookingPayoutPence(b),
    });
  }

  // --- Today's schedule + upcoming jobs (for the map pins) ------------------
  const { data: bookingRows } = await supabase
    .from("bookings")
    .select(
      "id, scheduled_at, slot_window, candidate_days, status, postcode, area, total_pence, commission_rate, mechanic_payout_pence, mechanic_take_home_pence, stripe_fee_pence, discount_pence, credit_applied_pence, vehicle_make, vehicle_model, repair_description",
    )
    .eq("mechanic_id", user.id)
    .gte("scheduled_at", startOfToday().toISOString())
    .in("status", ["confirmed", "en_route", "in_progress", "completed"])
    .order("scheduled_at", { ascending: true })
    .limit(50);

  const todayStartMs = startOfToday().getTime();
  const tomorrowStartMs = todayStartMs + 86_400_000;

  const scheduleItems: ScheduleItem[] = [];
  const pins: AreaPin[] = [];
  // Today's jobs that haven't started — what "Running late?" can move (Task 38).
  const lateCandidates: LateCandidate[] = [];
  let nextAssigned = true; // first upcoming item is "next up"
  let jobsToday = 0; // upcoming jobs scheduled for today
  let bookedTodayPence = 0; // mechanic's share of today's upcoming jobs

  for (const b of (bookingRows ?? []) as ScheduleRow[]) {
    const whenMs = b.scheduled_at ? new Date(b.scheduled_at).getTime() : 0;
    const title = `${b.repair_description ?? "Vehicle repair"} · ${[b.vehicle_make, b.vehicle_model].filter(Boolean).join(" ") || "Vehicle"}`;
    const status = b.status as ScheduleItem["status"];

    if (whenMs >= todayStartMs && whenMs < tomorrowStartMs) {
      const isUpcoming = UPCOMING_STATUSES.includes(status);
      if (isUpcoming) {
        jobsToday += 1;
        bookedTodayPence += bookingPayoutPence(b);
      }
      const isNext = isUpcoming && nextAssigned;
      if (isNext) nextAssigned = false;
      // Show the arrival window rather than a bare start time — an all-day job
      // is "All day", not "08:00". Legacy rows without a window keep the time.
      // A flexible job (Task 28) is parked on its earliest offered day until
      // the mechanic picks; say how many days are open.
      const isAllDay = b.slot_window === ALL_DAY_SLOT.window;
      const isFlexible = isFlexibleBooking(b);
      const time = isFlexible
        ? `Any of ${b.candidate_days!.length} days`
        : isAllDay
        ? "All day"
        : b.slot_window ??
          (b.scheduled_at
            ? new Date(b.scheduled_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })
            : "No time set");
      scheduleItems.push({
        bookingId: b.id,
        time,
        title,
        where: b.area ?? b.postcode ?? "Location not set",
        earnings: formatPrice(bookingPayoutPence(b)),
        status,
        isNext,
        // A confirmed all-day job still needs its 2-hour window picking (Task 21);
        // a flexible one needs its day picking too (Task 28).
        needsWindow: isAllDay && status === "confirmed",
        needsDay: isFlexible && status === "confirmed",
      });
      if (status === "confirmed" && b.scheduled_at && !isFlexible) {
        lateCandidates.push({ bookingId: b.id, title, scheduledAt: b.scheduled_at, slotWindow: isAllDay ? "All day" : b.slot_window });
      }
    }

    // Map pins: upcoming (not completed) jobs anywhere from today forward.
    if (baseCoords && UPCOMING_STATUSES.includes(status) && b.postcode) {
      const coords = await geocodePostcode(b.postcode);
      if (coords) {
        pins.push({ id: b.id, lat: coords.lat, lng: coords.lng, label: title });
      }
    }
  }

  // --- KPIs -----------------------------------------------------------------
  const { data: completed } = await supabase
    .from("bookings")
    .select("total_pence, commission_rate, mechanic_payout_pence, mechanic_take_home_pence, stripe_fee_pence, discount_pence, credit_applied_pence, completed_at")
    .eq("mechanic_id", user.id)
    .eq("status", "completed");

  const weekStartMs = startOfWeek().getTime();
  let todayEarningsPence = 0;
  let jobsThisWeek = 0;
  for (const c of (completed ?? []) as CompletedRow[]) {
    if (!c.completed_at) continue;
    const t = new Date(c.completed_at).getTime();
    if (t >= todayStartMs) {
      todayEarningsPence += bookingPayoutPence(c);
    }
    if (t >= weekStartMs) jobsThisWeek += 1;
  }

  // From midnight 30 days ago (a pure derivation of the day already computed above).
  const thirtyDaysAgo = new Date(todayStartMs - 30 * 86_400_000).toISOString();
  const { data: responded } = await supabase
    .from("job_offers")
    .select("response")
    .eq("mechanic_id", user.id)
    .not("response", "is", null)
    .gte("responded_at", thirtyDaysAgo);

  let accepted = 0;
  let declined = 0;
  for (const r of (responded ?? []) as { response: string | null }[]) {
    if (r.response === "accepted") accepted += 1;
    else if (r.response === "declined") declined += 1;
  }
  const decisions = accepted + declined;

  const kpis: MechanicKpis = {
    todayEarningsPence,
    jobsThisWeek,
    acceptanceRate: decisions > 0 ? Math.round((accepted / decisions) * 100) : null,
    rating: mechanic?.rating ?? null,
  };

  return (
    <div className="space-y-6">
      <DayViewHeader
        firstName={firstName}
        greeting={greetingFor(new Date().getHours())}
        jobsToday={jobsToday}
        bookedTodayPence={bookedTodayPence}
        earnedTodayPence={todayEarningsPence}
        targetPence={DAILY_TARGET_PENCE}
      />

      <KpiCards kpis={kpis} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <OfferFeed mechanicId={user.id} offers={offers} />
          <Schedule items={scheduleItems} />
          <RunningLate jobs={lateCandidates} />
        </div>
        <div className="lg:col-span-1">
          <AreaMap
            basePostcode={mechanic?.base_postcode ?? null}
            baseCoords={baseCoords}
            radiusMiles={radiusMiles}
            pins={pins}
            jobsInArea={pins.length}
          />
        </div>
      </div>
    </div>
  );
}
