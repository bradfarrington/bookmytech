import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Ban, CalendarClock, ClipboardList, Flag, MessageCircle, Phone, Scale, Search, ShieldAlert, ShieldCheck, Star, UserCheck } from "lucide-react";
import { customerReservation } from "@/lib/dispatch/previous-mechanics";
import { reservationCopy } from "@/lib/dispatch/preferred-window";
import { CANCELLABLE, RESCHEDULABLE } from "@/lib/bookings/manage-booking";
import { openCancellationRequest } from "@/lib/bookings/cancellation-request";
import { bookingStatusMeta, isPastStatus } from "@/lib/bookings/status-meta";
import { loadCustomerBooking, vehicleName } from "@/lib/dashboard/customer-bookings";
import { DISPUTE_STATUS_LABELS, warrantyEndsAt } from "@/lib/disputes/constants";
import { CLOSED_STATUSES } from "@/lib/messages/send";
import { formatBookingSlot } from "@/lib/slots";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { formatJobNumber, formatPrice } from "@/lib/utils";
import {
  AvatarTile,
  buttonClass,
  ButtonLink,
  Caption,
  DetailRow,
  ListCard,
  ListRow,
  Notice,
  PageHeader,
  Panel,
  Screen,
  Section,
  Stack,
  StarRating,
  StatusPill,
} from "@/components/dashboard/ui";
import { RebookControl } from "../../_components/rebook-control";
import { AutoRefresh } from "../../_home/auto-refresh";
import {
  canClaimWarranty,
  canRebook,
  canReportProblem,
  canReview,
  jobsDoneLabel,
  mechanicFirstName,
  paymentNote,
  requestedTime,
  telHref,
  waitingOnCustomer,
} from "../../_home/booking-logic";
import { RescheduleRequestCard } from "../../_home/reschedule-request-card";
import { WaitingCard } from "../../_home/waiting-on-you";
import { LiveLocation } from "./_components/live-location";
import { ApprovePaymentCard } from "./_components/approve-payment-card";
import { listSavedCards } from "@/lib/payments/saved-cards";
import { ParkingLabel } from "./_components/parking-label";

// One booking (Task 48; mockup 04 "Booking · En route" and "Booking · Quote
// waiting"): what's waiting on the customer, the mechanic, the details, the
// payment and what they can do next. Read through loadCustomerBooking for the
// cookie session's user, so someone else's booking id is a 404.
export const dynamic = "force-dynamic";

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const booking = await loadCustomerBooking({ userId: user.id, email: user.email ?? null }, id);
  if (!booking) notFound();

  // Task 88: the hold is placed in the mechanic's name when they accept. When
  // the bank wanted the customer to approve it (or declined it), ask them here.
  const { data: hold } = await createAdminClient()
    .from("bookings")
    .select("payment_hold_status, stripe_payment_method_id")
    .eq("id", id)
    .maybeSingle();
  const holdNeedsCustomer =
    (hold?.payment_hold_status === "needs_customer" || hold?.payment_hold_status === "failed") &&
    !["completed", "cancelled"].includes(booking.status);
  const savedCards = holdNeedsCustomer ? await listSavedCards(user.id) : null;

  const now = new Date();
  const meta = bookingStatusMeta(booking.status);
  const mechanic = booking.mechanic;
  const who = mechanicFirstName(mechanic?.name);
  const waiting = waitingOnCustomer([booking]);
  // The customer's own request for a new time, waiting on the mechanic (0092).
  const requested = requestedTime(booking);
  const requestedLabel = requested ? formatBookingSlot(requested.at, requested.window) : null;
  // Their own unanswered "please cancel" (0092). The booking is proved theirs above.
  const cancelRequest = (CANCELLABLE as readonly string[]).includes(booking.status)
    ? await openCancellationRequest(createAdminClient(), booking.id)
    : null;
  const messagesOpen = !!mechanic && !(CLOSED_STATUSES as readonly string[]).includes(booking.status);
  // Task 90: their chosen mechanic has it to themselves for now.
  const reservation =
    booking.status === "sourcing_mechanic"
      ? await createAdminClient()
          .from("bookings")
          .select("status, preferred_mechanic_id, preferred_offer_until, preferred_released_at")
          .eq("id", booking.id)
          .maybeSingle()
          .then(({ data }) => (data ? customerReservation(createAdminClient(), data) : null))
      : null;
  const reservationText = reservation ? reservationCopy(reservation.name, reservation.until) : null;
  const detailHref = `/dashboard/bookings/${booking.id}`;

  const name = vehicleName(booking);
  const vehicle = booking.vehicleReg ? (name !== booking.vehicleReg ? `${name} · ${booking.vehicleReg}` : booking.vehicleReg) : null;
  const where = [booking.addressLine1, booking.addressLine2, booking.postcode].filter((line): line is string => !!line?.trim());
  const note = paymentNote(booking);
  const disputeStatus = booking.dispute
    ? (DISPUTE_STATUS_LABELS as Record<string, string>)[booking.dispute.status]
    : undefined;
  const claimStatus = booking.warrantyClaim
    ? (DISPUTE_STATUS_LABELS as Record<string, string>)[booking.warrantyClaim.status]
    : undefined;
  const warrantyEnd = warrantyEndsAt(booking.completedAt);
  const warrantyUntil = warrantyEnd
    ? warrantyEnd.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" })
    : null;

  const actions = [
    // While a request is with the mechanic, it's withdrawn (on its card) before another is made.
    (RESCHEDULABLE as readonly string[]).includes(booking.status) && !requested && (
      <ListRow
        key="reschedule"
        href={`${detailHref}/reschedule`}
        icon={CalendarClock}
        title="Reschedule"
        caption="Choose a different day or time"
      />
    ),
    booking.status === "completed" && booking.hasReport && (
      <ListRow
        key="report"
        href={`${detailHref}/report`}
        icon={ClipboardList}
        title="Service report"
        caption="What your mechanic checked and found"
      />
    ),
    canReview(booking) ? (
      <ListRow key="review" href={`${detailHref}/review`} icon={Star} title="Leave a review" caption={`Tell us how ${who} did`} />
    ) : (
      booking.rating != null && (
        <ListRow
          key="rated"
          icon={Star}
          tone="warn"
          title={`You rated ${booking.rating}/5`}
          trailing={<StarRating value={booking.rating} />}
        />
      )
    ),
    canReportProblem(booking, now) && (
      <ListRow
        key="problem"
        href={`/dashboard/disputes/new/${booking.id}`}
        icon={ShieldAlert}
        title="Report a problem"
        caption="Available for 48 hours after the job is completed"
      />
    ),
    canClaimWarranty(booking, now) && (
      <ListRow
        key="warranty"
        href={`/dashboard/disputes/new/${booking.id}?kind=warranty`}
        icon={ShieldCheck}
        title="Make a warranty claim"
        caption={warrantyUntil ? `Until ${warrantyUntil} or 12,000 miles, whichever comes first` : "12 months or 12,000 miles, whichever comes first"}
      />
    ),
    booking.dispute && (
      <ListRow
        key="dispute"
        href={`/dashboard/disputes/${booking.dispute.id}`}
        icon={Scale}
        title="View dispute"
        caption={disputeStatus}
      />
    ),
    booking.warrantyClaim && (
      <ListRow
        key="claim"
        href={`/dashboard/disputes/${booking.warrantyClaim.id}`}
        icon={ShieldCheck}
        title="View warranty claim"
        caption={claimStatus}
      />
    ),
  ].filter(Boolean);

  return (
    <Screen>
      {!isPastStatus(booking.status) && <AutoRefresh />}

      <PageHeader
        title={booking.jobNumber != null ? `Job ${formatJobNumber(booking.jobNumber)}` : "Your booking"}
        backHref="/dashboard"
        backLabel="Back to Home"
        action={
          meta && (
            <StatusPill tone={meta.tone} pulse={booking.status === "en_route"}>
              {meta.label}
            </StatusPill>
          )
        }
      />

      <Stack>
        <div>
          <h2 className="font-display text-[22px] font-extrabold leading-7 tracking-[-0.5px] text-text-primary">
            {booking.repairDescription}
          </h2>
          {vehicle && <Caption className="mt-1">{vehicle}</Caption>}
        </div>

        {reservationText ? (
          <Notice icon={UserCheck} title={reservationText.title}>
            {reservationText.body}
          </Notice>
        ) : booking.status === "sourcing_mechanic" && (
          <Notice icon={Search} title="Finding you a mechanic">
            Your job has gone out to vetted mechanics near you, and the first to accept takes it. You&apos;ll get an
            email the moment one does.
          </Notice>
        )}

        {holdNeedsCustomer && (
          <ApprovePaymentCard
            bookingId={booking.id}
            mechanicName={mechanic?.name ?? "Your mechanic"}
            declined={hold?.payment_hold_status === "failed"}
            cards={
              savedCards?.ok
                ? savedCards.cards.map((c) => ({
                    id: c.id,
                    label: `${c.brand.charAt(0).toUpperCase()}${c.brand.slice(1)} ending ${c.last4}`,
                  }))
                : []
            }
            defaultCardId={(hold?.stripe_payment_method_id as string | null) ?? null}
          />
        )}

        {waiting.map((item) => (
          <WaitingCard key={item.key} item={item} />
        ))}

        {cancelRequest && (
          <Notice icon={Flag} title="You've asked us to cancel this booking">
            We&apos;ll be in touch. Until then your booking stays at {booking.whenLabel}.
          </Notice>
        )}

        {requestedLabel && (
          <RescheduleRequestCard
            bookingId={booking.id}
            mechanicName={who}
            requestedLabel={requestedLabel}
            currentLabel={booking.whenLabel}
            note={booking.rescheduleNote}
          />
        )}

        {booking.status === "en_route" && booking.mechanicId && (
          <LiveLocation mechanicId={booking.mechanicId} mechanicName={who} />
        )}

        {mechanic && (
          <Section title="Your mechanic">
            <Panel className="relative transition-colors hover:border-slate-300">
              <div className="flex items-center gap-3">
                <AvatarTile name={mechanic.name} src={mechanic.avatarUrl} />
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/dashboard/mechanics/${mechanic.id}`}
                    className="text-sm font-bold leading-[21px] text-text-primary after:absolute after:inset-0 after:rounded-2xl after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-brand-blue"
                  >
                    {mechanic.name}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    {mechanic.rating != null && <StarRating value={mechanic.rating} />}
                    <Caption>
                      {mechanic.rating != null ? `${mechanic.rating.toFixed(1)} · ` : ""}
                      {jobsDoneLabel(mechanic.jobCount)}
                    </Caption>
                  </div>
                </div>
                {(messagesOpen || mechanic.phone) && (
                  <div className="relative z-10 flex shrink-0 items-center gap-1.5">
                    {messagesOpen && (
                      <Link
                        href={`${detailHref}/messages`}
                        aria-label={`Message ${who}`}
                        className={buttonClass({ variant: "secondary", size: "sm", className: "w-8 px-0" })}
                      >
                        <MessageCircle size={14} strokeWidth={2.2} aria-hidden />
                      </Link>
                    )}
                    {mechanic.phone && (
                      <a href={telHref(mechanic.phone)} aria-label={`Call ${who}`} className={buttonClass({ size: "sm" })}>
                        <Phone size={14} strokeWidth={2.2} aria-hidden />
                        Call
                      </a>
                    )}
                  </div>
                )}
              </div>
            </Panel>
          </Section>
        )}

        <Section title="Details">
          <ListCard>
            <DetailRow
              label="When"
              value={
                requestedLabel ? (
                  <>
                    <div>{booking.whenLabel}</div>
                    <div className="text-xs font-normal text-text-muted">New time requested: {requestedLabel}</div>
                  </>
                ) : (
                  booking.whenLabel
                )
              }
            />
            <DetailRow
              label="Where"
              value={where.length ? where.map((line, index) => <div key={`${index}-${line}`}>{line}</div>) : "Not set"}
            />
            {booking.parkingType && <DetailRow label="Parking" value={<ParkingLabel value={booking.parkingType} />} />}
            <DetailRow label="Vehicle" value={vehicle ?? "Not set"} />
            <DetailRow
              label={booking.repairLines.length > 1 ? "Jobs" : "Job"}
              value={booking.repairLines.map((line, index) => (
                <div key={`${index}-${line}`}>{line}</div>
              ))}
            />
            {booking.specialInstructions?.trim() && (
              <DetailRow
                label="Instructions"
                value={<span className="whitespace-pre-line font-normal">{booking.specialInstructions.trim()}</span>}
              />
            )}
          </ListCard>
        </Section>

        <Section title="Payment">
          <ListCard>
            <DetailRow label="Total" value={formatPrice(booking.totalPence)} />
            {/* Parts are inside the total, never priced on their own to a customer. */}
            {booking.partsPricePence > 0 && <DetailRow label="Includes parts" value="Yes" />}
            {booking.discountPence > 0 && (
              <DetailRow
                label={booking.promoCode ? `Discount (${booking.promoCode})` : "Discount"}
                value={`−${formatPrice(booking.discountPence)}`}
              />
            )}
          </ListCard>
          {note && <Caption className="px-1">{note}</Caption>}
        </Section>

        {actions.length > 0 && (
          <Section title="Manage">
            <ListCard>{actions}</ListCard>
          </Section>
        )}

        {canRebook(booking) && (
          <Panel>
            <RebookControl
              reg={booking.vehicleReg}
              postcode={booking.postcode}
              repairNodeIds={booking.repairNodeIds}
              make={booking.vehicleMake}
              model={booking.vehicleModel}
              // Task 90: only a mechanic who finished the job can be asked for again.
              mechanicId={booking.status === "completed" ? booking.mechanicId : null}
              mechanicName={mechanic?.name ?? null}
            />
          </Panel>
        )}

        {(CANCELLABLE as readonly string[]).includes(booking.status) && (
          <ButtonLink href={`${detailHref}/cancel`} variant="outline-danger" full icon={Ban}>
            Cancel booking
          </ButtonLink>
        )}
      </Stack>
    </Screen>
  );
}
