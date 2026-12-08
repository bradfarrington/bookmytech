import { notFound } from "next/navigation";
import Link from "next/link";
import { CheckCircle, ArrowRight } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { formatPrice, formatJobNumber } from "@/lib/utils";
import { formatBookingSlot, formatBookingWhen } from "@/lib/slots";
import { groupRepairLines, repairLinesFor, type BookingRepairRow } from "@/lib/bookings/repair-lines";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { BookingTracker, type BookingMechanic } from "./_components/booking-tracker";
import { customerReservation } from "@/lib/dispatch/previous-mechanics";
import { RescheduleProposal } from "@/components/customer/reschedule-proposal";
import { RescheduleRequest } from "@/components/customer/reschedule-request";
import { QuoteProposal } from "@/components/customer/quote-proposal";
import { RevisionProposal } from "@/components/customer/revision-proposal";
import { loadQuotesForBooking, quoteMoney } from "@/lib/quotes/load";
import { loadRevisionsForBooking, revisionMoney } from "@/lib/revisions/load";

interface ConfirmedPageProps {
  params: Promise<{ id: string }>;
}

// Reflect live status as the mechanic drives the job forward (the tracker reads
// the same booking the mechanic mutates). Mechanic actions revalidate this
// path; a refresh always shows the latest.
export const dynamic = "force-dynamic";

export default async function ConfirmedPage({ params }: ConfirmedPageProps) {
  const { id } = await params;
  // Service-role read: guests have no auth session, so the customer-scoped
  // RLS policy on `bookings` wouldn't let them see their own confirmation.
  // Safe because (a) we look up by full UUID, (b) the page surfaces nothing
  // not already in the customer's confirmation email.
  const supabase = createAdminClient();

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, job_number, vehicle_reg, vehicle_make, vehicle_model, scheduled_at, slot_window, candidate_days, created_at, total_pence, customer_name, customer_email, address_line_1, status, mechanic_id, reschedule_status, reschedule_proposed_at, reschedule_note, reschedule_proposed_by, reschedule_proposed_window, repair_node_id, repair_description, preferred_mechanic_id, preferred_offer_until, preferred_released_at")
    .eq("id", id)
    .single();

  if (!booking) notFound();

  // Task 90: their chosen mechanic has it to themselves for now.
  const reservation = await customerReservation(supabase, booking);

  // The job lines of a multi-job booking (Task 24). A separate query rather
  // than an embed so the page still renders before migration 0055 exists —
  // an error here just means "one job", which repairLinesFor synthesises.
  const { data: lineRows } = await supabase
    .from("booking_repairs")
    .select("*")
    .eq("booking_id", id)
    .order("position");
  const lines = repairLinesFor(booking, (lineRows ?? null) as BookingRepairRow[] | null);
  const lineGroups = groupRepairLines(lines);
  // A quote (Task 33) or a revised job (Task 37) from the mechanic waiting on the customer.
  const [pendingQuote, pendingRevision] = await Promise.all([
    loadQuotesForBooking(supabase, id).then((q) => quoteMoney(q).pendingNow),
    loadRevisionsForBooking(supabase, id).then((r) => revisionMoney(r).pending),
  ]);

  // Is the viewer already signed in? If so, route them to their dashboard
  // instead of nudging them to create an account.
  const sessionClient = await createClient();
  const {
    data: { user },
  } = await sessionClient.auth.getUser();
  const signedIn = Boolean(user);

  const signupHref = `/signup?${new URLSearchParams({
    ...(booking.customer_name ? { name: booking.customer_name } : {}),
    ...(booking.customer_email ? { email: booking.customer_email } : {}),
  }).toString()}`;

  // Reveal the mechanic once one is assigned (confirmed and beyond). Name +
  // avatar from profiles, rating from mechanics.
  let mechanic: BookingMechanic | null = null;
  if (booking.mechanic_id) {
    const [{ data: profile }, { data: mech }] = await Promise.all([
      supabase.from("profiles").select("full_name, avatar_url").eq("id", booking.mechanic_id).single(),
      supabase.from("mechanics").select("rating").eq("id", booking.mechanic_id).single(),
    ]);
    if (profile) {
      mechanic = {
        name: profile.full_name ?? "Your mechanic",
        avatarUrl: profile.avatar_url ?? null,
        rating: mech?.rating ?? null,
      };
    }
  }

  const ref = formatJobNumber(booking.job_number);
  const slotDate = booking.scheduled_at ? formatBookingWhen(booking) : null;

  // An open new time is either the mechanic's, for the customer to answer, or
  // (0092) the customer's own request, waiting on the mechanic. Null "by" is a
  // proposal from before 0092: the mechanic's.
  const openProposal =
    booking.reschedule_status === "proposed" && booking.reschedule_proposed_at && booking.status !== "cancelled"
      ? booking.reschedule_proposed_at
      : null;
  const customerRequested = booking.reschedule_proposed_by === "customer";

  const vehicle = [booking.vehicle_make, booking.vehicle_model]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex flex-col gap-6 pb-8">
      {/* Success header */}
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <div className="flex size-16 items-center justify-center rounded-full bg-green-50">
          <CheckCircle size={32} className="text-success" />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-text-primary">Booking confirmed</h1>
          <p className="mt-1 text-text-secondary">
            Ref: <span className="font-bold text-text-primary">{ref}</span>
          </p>
        </div>
      </div>

      {/* Mechanic-proposed reschedule awaiting the customer's response */}
      {openProposal && !customerRequested && (
        <RescheduleProposal
          bookingId={booking.id}
          proposedAt={openProposal}
          currentAt={booking.scheduled_at}
          currentLabel={slotDate}
          note={booking.reschedule_note}
          signedIn={signedIn}
        />
      )}

      {/* The customer's own new time, waiting on the mechanic */}
      {openProposal && customerRequested && (
        <RescheduleRequest
          bookingId={booking.id}
          requestedLabel={formatBookingSlot(openProposal, booking.reschedule_proposed_window)}
          currentLabel={slotDate}
          note={booking.reschedule_note}
          canWithdraw={signedIn}
        />
      )}

      {pendingRevision && (
        <RevisionProposal
          revision={{
            id: pendingRevision.id,
            afterTotalPence: pendingRevision.after.totalPence,
            differencePence: pendingRevision.differencePence,
            repairDescription: pendingRevision.after.repairDescription,
          }}
        />
      )}
      {pendingQuote && (
        <QuoteProposal quote={{ id: pendingQuote.id, totalPence: pendingQuote.totalPence, kind: pendingQuote.kind, title: pendingQuote.title }} />
      )}

      {/* Live status tracker */}
      <BookingTracker
        bookingId={booking.id}
        status={booking.status}
        mechanic={mechanic}
        createdAt={booking.preferred_released_at ?? booking.created_at}
        reservation={reservation}
      />

      {/* Booking summary */}
      <Card>
        <h2 className="mb-4 text-sm font-bold uppercase tracking-wide text-text-muted">
          Booking summary
        </h2>
        <dl className="flex flex-col gap-3">
          {booking.customer_name && (
            <Row label="Name" value={booking.customer_name} />
          )}
          <Row
            label={lineGroups.length > 1 ? `Repairs (${lineGroups.length})` : "Repair"}
            value={
              lines.length > 1 ? (
                <ul className="flex flex-col gap-0.5">
                  {lineGroups.map((group) => (
                    <li key={group.key}>
                      {group.label ? (
                        <>
                          {group.label}
                          <span className="font-normal text-text-muted">
                            {" "}
                            ({group.lines.map((l) => l.description).join(", ")})
                          </span>
                        </>
                      ) : (
                        group.lines[0].description
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                lines[0].description
              )
            }
          />
          <Row label="Vehicle" value={`${booking.vehicle_reg}${vehicle ? ` (${vehicle})` : ""}`} />
          {slotDate && <Row label="Date & time" value={slotDate} />}
          {booking.address_line_1 && (
            <Row label="Address" value={booking.address_line_1} />
          )}
          <Row
            label={
              booking.status === "completed"
                ? "Amount charged"
                : booking.status === "sourcing_mechanic"
                  ? "Held when a mechanic accepts"
                  : "Amount pre-authorised"
            }
            value={formatPrice(booking.total_pence)}
          />
        </dl>
      </Card>

      <Card className="bg-surface">
        <p className="text-sm text-text-secondary leading-relaxed">
          {booking.status === "completed"
            ? "Your payment has now been captured and a receipt has been emailed to you."
            : "No money has left your account. Your payment will only be captured once your mechanic has completed the job."}
        </p>
      </Card>

      <Link href={signedIn ? "/dashboard" : signupHref}>
        <Button variant="secondary" size="lg" fullWidth iconRight={ArrowRight}>
          {signedIn ? "Go to your dashboard" : "Create an account to track your booking"}
        </Button>
      </Link>

      <p className="text-center text-sm text-text-muted">
        Questions?{" "}
        <a href="mailto:support@bookmytech.co.uk" className="font-semibold text-brand-blue hover:underline">
          support@bookmytech.co.uk
        </a>
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 text-sm">
      <dt className="shrink-0 text-text-muted">{label}</dt>
      <dd className="text-right font-semibold text-text-primary">{value}</dd>
    </div>
  );
}
