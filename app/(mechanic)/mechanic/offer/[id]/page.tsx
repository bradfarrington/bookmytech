import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { CheckCircle2, ArrowLeft, UserCheck } from "lucide-react";
import { reservationActive } from "@/lib/dispatch/preferred-window";
import { createClient } from "@/lib/supabase/server";
import { geocodePostcode, haversineMiles, type LatLng } from "@/lib/geo/postcodes";
import { bookingPayoutPence } from "@/lib/earnings";
import { formatBookingWhen } from "@/lib/slots";
import { repairLinesFor, type BookingRepairRow } from "@/lib/bookings/repair-lines";
import { OfferScreen } from "./_components/offer-screen";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

// One-to-one Supabase joins arrive typed as arrays; normalise to a single row.
function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

// Minimal full-screen chrome — this route lives outside the (shell) group on
// purpose, so the offer is a focused decision screen with no sidebar/top-bar.
function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface pt-[env(safe-area-inset-top)]">
      {children}
    </div>
  );
}

export default async function OfferPage({ params }: PageProps) {
  const { id } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/mechanic/login");

  // RLS ("Mechanics can view own offers", 0008) scopes this to the caller's
  // offers; anything else returns no row.
  const { data: offer } = await supabase
    .from("job_offers")
    .select(
      `id, response, mechanic_id, offered_at,
       booking:bookings(id, vehicle_reg, vehicle_make, vehicle_model, area, postcode,
         scheduled_at, slot_window, candidate_days, total_pence, commission_rate, mechanic_payout_pence, mechanic_take_home_pence, stripe_fee_pence, discount_pence, credit_applied_pence, special_instructions,
         repair_description, preferred_mechanic_id, preferred_offer_until, preferred_released_at)`,
    )
    .eq("id", id)
    .maybeSingle();

  if (!offer || offer.mechanic_id !== user.id) notFound();

  // Offer already resolved (this mechanic responded, or someone else accepted
  // and it was superseded) → the job's no longer up for grabs. Checked BEFORE
  // the booking: once an offer is answered, 0082 stops its booking being
  // readable through it, so the join above comes back empty.
  if (offer.response !== null) {
    return (
      <Shell>
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <div className="flex size-16 items-center justify-center rounded-full bg-border-subtle">
            <CheckCircle2 size={30} className="text-text-muted" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-text-primary">This job&apos;s no longer available</h1>
            <p className="mt-1 text-sm text-text-secondary">
              {offer.response === "accepted"
                ? "You accepted this job."
                : "Another mechanic accepted it first, or it was withdrawn."}
            </p>
          </div>
          <Link
            href="/mechanic/jobs"
            className="inline-flex h-11 items-center rounded-button bg-brand-blue px-5 text-sm font-semibold text-white transition-colors hover:bg-brand-blue-dark"
          >
            Back to jobs
          </Link>
        </div>
      </Shell>
    );
  }

  const booking = one(offer.booking as never) as
    | {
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
        special_instructions: string | null;
        repair_description: string | null;
        preferred_mechanic_id: string | null;
        preferred_offer_until: string | null;
        preferred_released_at: string | null;
      }
    | null;
  if (!booking) notFound();

  // Task 90: a repeat customer chose this mechanic. While the reservation runs
  // nobody else has the offer; say until when.
  const askedForYou = booking.preferred_mechanic_id === user.id;
  const reservedUntil =
    askedForYou && reservationActive(booking, new Date()) && booking.preferred_offer_until
      ? new Date(booking.preferred_offer_until)
          .toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Europe/London" })
          .replace(" ", "")
      : null;

  // Every job of a multi-job booking (Task 24). A mechanic must see all of
  // them BEFORE accepting, which "Mechanics read offered booking repairs"
  // (0055) allows while the offer is live. Separate query so the screen still
  // renders before that migration exists — an error just means "one job".
  const { data: lineRows } = await supabase
    .from("booking_repairs")
    .select("*")
    .eq("booking_id", booking.id)
    .order("position");
  const repairLines = repairLinesFor(booking, (lineRows ?? null) as BookingRepairRow[] | null);

  // Distance from the mechanic's base to the job.
  const { data: mechanic } = await supabase
    .from("mechanics")
    .select("base_postcode")
    .eq("id", user.id)
    .single();

  let distanceLabel: string | null = null;
  if (mechanic?.base_postcode && booking.postcode) {
    const base: LatLng | null = await geocodePostcode(mechanic.base_postcode);
    const job: LatLng | null = await geocodePostcode(booking.postcode);
    if (base && job) distanceLabel = `${haversineMiles(base, job).toFixed(1)} mi`;
  }

  return (
    <Shell>
      <header className="flex h-14 items-center gap-2 px-4">
        <Link
          href="/mechanic/jobs"
          aria-label="Back to jobs"
          className="flex size-10 items-center justify-center rounded-button text-text-secondary transition-colors hover:bg-border-subtle"
        >
          <ArrowLeft size={20} />
        </Link>
        <span className="text-sm font-semibold text-text-muted">New job offer</span>
      </header>

      {askedForYou && (
        <div className="mx-4 mb-2 flex items-start gap-2.5 rounded-xl border border-brand-blue/20 bg-blue-50 px-4 py-3">
          <UserCheck size={18} className="mt-0.5 shrink-0 text-brand-blue" aria-hidden />
          <p className="text-sm text-text-primary">
            <span className="font-semibold">A previous customer asked for you.</span>{" "}
            {reservedUntil
              ? `Only you have this job until ${reservedUntil}. After that it goes to other mechanics nearby.`
              : "It's now open to other mechanics too."}
          </p>
        </div>
      )}

      <OfferScreen
        offerId={offer.id}
        bookingId={booking.id}
        mechanicId={user.id}
        serviceName={booking.repair_description ?? "Vehicle repair"}
        serviceLines={
          repairLines.length > 1
            ? repairLines.map((line) => ({
                description: line.itemLabel ? `${line.description} · ${line.itemLabel}` : line.description,
                chargedHours: line.chargedHours,
                product: line.product,
              }))
            : undefined
        }
        vehicle={[booking.vehicle_make, booking.vehicle_model].filter(Boolean).join(" ") || "Vehicle"}
        reg={booking.vehicle_reg}
        whenLabel={formatBookingWhen(booking, { relative: true })}
        where={booking.area ?? booking.postcode ?? "Location not set"}
        distanceLabel={distanceLabel}
        notes={booking.special_instructions}
        earningsPence={bookingPayoutPence(booking)}
      />
    </Shell>
  );
}
