import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  Car,
  ChevronRight,
  MapPin,
  CalendarClock,
  Clock,
  Route,
  Wallet,
  User,
  Phone,
  Lock,
  StickyNote,
  MessageSquare,
  ImageIcon,
  Gauge,
  Package,
  Sparkles,
  ListChecks,
  Settings2,
  Receipt,
  Scale,
  ShieldCheck,
  Flag,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Pill } from "@/components/ui/pill";
import { Overline } from "@/components/ui/overline";
import { formatPrice } from "@/lib/utils";
import { Timeline, type TimelineEvent } from "@/app/(admin)/admin/(shell)/jobs/[id]/_components/timeline";
import type { ArrivalWindowOptions } from "@/lib/mechanics/arrival-windows";
import { EarningsBreakdown } from "./earnings-breakdown";
import { JobActions } from "./job-actions";
import { CustomerRescheduleRequest } from "./customer-reschedule-request";
import { PhotoUploader, type JobPhoto } from "./photo-uploader";
import { PartsOrder, type JobPart } from "./parts-order";
import { ArrivalWindowPicker } from "./arrival-window-picker";
import { MileageField } from "./mileage-field";
import { ChecklistPanel } from "./checklist-panel";
import type { LoadedChecklist } from "@/lib/checklists/load";
import { JobExtras, type FollowOnPrefillLine } from "./job-extras";
import type { FaultView, QuoteView } from "@/lib/quotes/load";
import { ReviseJob, type ReviseJobLine } from "./revise-job";
import type { RevisionView } from "@/lib/revisions/load";

export interface JobDetailProps {
  bookingId: string;
  status: string;
  shortRef: string; // short id ("ref" is reserved by React — can't be a prop name)
  createdAt: string | null;
  /** One line for the booking — a summary ("X + 2 more jobs") when there are several. */
  serviceName: string;
  /** Every job of a multi-job booking (Task 24); absent for one job. `product` = a fixed-price product (Task 31). */
  serviceLines?: Array<{ description: string; chargedHours: number | null; product?: boolean }>;
  vehicle: string; // "VW Golf"
  reg: string | null;
  /** Odometer reading the mechanic recorded (Task 30); null until they do. */
  mileage: number | null;
  /** Task 32: a servicing / inspection job can't complete without a reading. */
  mileageRequired?: boolean;
  /** The checklists this job carries (Task 32); empty on a plain repair. */
  checklists?: LoadedChecklist[];
  /** Faults noted and quotes sent on this job (Task 33). */
  faults?: FaultView[];
  quotes?: QuoteView[];
  /** Revised jobs (Task 37): every line as booked (with its catalogue ids), and the revisions so far. */
  revisionLines?: ReviseJobLine[];
  revisions?: RevisionView[];
  /** What the mechanic may charge if the customer declines the revised job (Task 37). */
  onSiteFees?: { diagnosticPence: number; enRoutePence: number };
  /** Task 38: the work an approved revision took off, ready to quote as a return visit once complete. */
  followOnPrefill?: FollowOnPrefillLine[];
  /** Task 38: how many of today's later jobs "Running late?" could move. */
  laterJobsToday?: number;
  hourlyRatePence?: number;
  whenLabel: string;
  distanceLabel: string;
  durationLabel: string;
  earningsPence: number;
  // Customer
  customerName: string;
  customerPhone: string | null;
  phoneRevealed: boolean; // status en_route / in_progress
  specialInstructions: string | null;
  address: string;
  // Earnings
  totalPence: number;
  discountPence: number;
  creditPence: number;
  platformFeePence: number;
  cardFeePence: number;
  commissionRate: number;
  // Parts
  parts: JobPart[];
  partsPence: number;
  bmtPartsPence: number;
  // Match reasons
  matchReasons: Array<{ label: string; detail: string }>;
  // Lifecycle
  cancellationReason: string | null;
  rescheduleStatus: string | null;
  /**
   * Task 88: the customer's card hold, placed in this mechanic's name when they
   * accepted. Anything but "held" shows a warning; the job stays theirs and
   * what to do about it is their call.
   */
  paymentHoldStatus?: "held" | "needs_customer" | "failed" | null;
  rescheduleProposedAt: string | null;
  /** Who made the open proposal (0092): "customer", "mechanic", or null (before 0092, the mechanic's). */
  rescheduleProposedBy: string | null;
  rescheduleNote: string | null;
  /**
   * The customer's request for a new time, labelled ("Wed 2 Dec · 2pm–4pm"),
   * while it waits on this mechanic (0092); null otherwise.
   */
  customerRequestLabel: string | null;
  scheduledAt: string | null;
  slotWindow: string | null;
  // Arrival window (Task 21): present only while this is a confirmed ALL-DAY
  // job of the mechanic's — the six 2-hour windows annotated from their
  // calendar, one entry per day. Several entries when the customer offered
  // several days (Task 28) and the mechanic still has to pick one.
  arrivalWindows: ArrivalWindowOptions[] | null;
  events: TimelineEvent[];
  // Job evidence (mechanic-captured)
  photos: JobPhoto[];
  /** What completing will capture: total − credit − discount. */
  chargePence: number;
  // Dispute (Task 12): id of an existing dispute on this job, if any.
  disputeId: string | null;
  /** The customer's warranty claim on this job, if any (Task 89). */
  warrantyClaimId?: string | null;
  // Technical data (Task 16): HaynesPro SSO configured → show the deep links.
  technicalDataEnabled: boolean;
}

function ChevronRightIcon() {
  return <ChevronRight size={13} className="text-text-muted" />;
}

const STATUS_LABEL: Record<string, string> = {
  sourcing_mechanic: "Sourcing mechanic",
  confirmed: "Confirmed",
  en_route: "En route",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  disputed: "Disputed",
};

function statusTone(status: string): "active" | "success" | "pending" | "error" | "neutral" {
  if (["confirmed", "en_route", "in_progress"].includes(status)) return "active";
  if (status === "completed") return "success";
  if (status === "sourcing_mechanic") return "pending";
  if (status === "disputed") return "error";
  return "neutral";
}

export function JobDetail(props: JobDetailProps) {
  const {
    bookingId,
    status,
    serviceName,
    serviceLines,
    vehicle,
    reg,
    customerName,
    customerPhone,
    phoneRevealed,
    specialInstructions,
    address,
    matchReasons,
    cancellationReason,
    events,
    photos,
    disputeId,
    warrantyClaimId = null,
    technicalDataEnabled,
  } = props;

  const canEditPhotos = ["confirmed", "en_route", "in_progress"].includes(status);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <Link href="/mechanic/jobs">
        <Button variant="ghost" size="sm" iconLeft={ArrowLeft}>
          Back to jobs
        </Button>
      </Link>

      {(props.paymentHoldStatus === "needs_customer" || props.paymentHoldStatus === "failed") &&
        !["completed", "cancelled"].includes(props.status) && (
          <div className="rounded-[16px] border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-semibold text-amber-900">The customer&apos;s card hasn&apos;t been authorised yet</p>
            <p className="mt-1 text-sm text-amber-800">
              {props.paymentHoldStatus === "failed"
                ? "Their card was declined. "
                : "Their bank wants them to approve the payment. "}
              We&apos;ve asked them to sort it out. Until they do, the job can&apos;t be charged when you complete it.
              It&apos;s your call whether to go ahead: message them, or cancel the job if you&apos;d rather not.
            </p>
            <Link
              href={`/mechanic/jobs/${props.bookingId}/messages`}
              className="mt-2 inline-block text-sm font-semibold text-brand-blue hover:underline"
            >
              Message the customer
            </Link>
          </div>
        )}

      {/* Header */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Overline>Job detail</Overline>
          <div className="mt-1 flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-text-primary">
              {serviceName}
            </h1>
            <Pill tone={statusTone(status)}>{STATUS_LABEL[status] ?? status}</Pill>
          </div>
          {serviceLines && serviceLines.length > 1 && (
            <ul className="mt-2 flex flex-col gap-1 rounded-xl border border-border bg-surface-card px-4 py-3 text-sm">
              {serviceLines.map((line, index) => (
                <li key={`${index}-${line.description}`} className="flex items-start justify-between gap-3">
                  <span className="text-text-primary">{line.description}</span>
                  <span className="shrink-0 text-xs text-text-muted">
                    {line.product
                      ? "Fixed price"
                      : line.chargedHours == null
                        ? ""
                        : line.chargedHours === 0
                          ? "no extra time"
                          : `${Number(line.chargedHours.toFixed(2))} h`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-sm text-text-muted">
            <Car size={14} className="text-text-muted" />
            <span className="font-medium text-text-secondary">{vehicle}</span>
            {reg && (
              <>
                <span aria-hidden>·</span>
                <span className="font-mono font-semibold uppercase tracking-wide text-text-secondary">
                  {reg}
                </span>
              </>
            )}
          </p>
        </div>
        <div className="text-right">
          <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-text-muted">
            You earn
          </div>
          <div className="text-2xl font-extrabold tracking-tight text-text-primary">
            {formatPrice(props.earningsPence)}
          </div>
        </div>
      </header>

      {/* Cancellation banner */}
      {status === "cancelled" && cancellationReason && (
        <Card className="border-red-200 bg-red-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-red-700">
            Cancellation reason
          </p>
          <p className="mt-1 text-sm text-red-800">{cancellationReason}</p>
        </Card>
      )}

      {/* A new time the customer asked for, waiting on this mechanic (0092) */}
      {props.customerRequestLabel && props.rescheduleProposedAt && (
        <CustomerRescheduleRequest
          bookingId={bookingId}
          requestedIso={props.rescheduleProposedAt}
          requestedLabel={props.customerRequestLabel}
          currentLabel={props.whenLabel}
          note={props.rescheduleNote}
        />
      )}

      {/* Arrival window — an all-day job the mechanic hasn't narrowed yet */}
      {props.arrivalWindows && props.arrivalWindows.length > 0 && (
        <ArrivalWindowPicker bookingId={bookingId} days={props.arrivalWindows} />
      )}

      {/* Info tiles */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <InfoTile icon={CalendarClock} label="When" value={props.whenLabel} />
        <InfoTile icon={Route} label="Distance" value={props.distanceLabel} />
        <InfoTile icon={Clock} label="Estimated time" value={props.durationLabel} />
        <InfoTile icon={Wallet} label="You earn" value={formatPrice(props.earningsPence)} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Main column */}
        <div className="space-y-6 lg:col-span-2">
          {/* Customer */}
          <Card className="space-y-4 p-6">
            <CardTitle icon={User}>Customer</CardTitle>
            <Row icon={User} label="Name" value={customerName || "Not given"} />
            <Row icon={MapPin} label="Address" value={address || "Not given"} />
            <div className="flex items-start gap-3">
              <Phone size={16} className="mt-1 shrink-0 text-text-muted" />
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-text-muted">
                  Phone
                </p>
                {phoneRevealed ? (
                  <p className="text-sm font-semibold text-text-primary">
                    {customerPhone || "Not provided"}
                  </p>
                ) : (
                  <p className="flex items-center gap-1.5 text-sm text-text-muted">
                    <Lock size={13} />
                    Revealed once you&apos;re en route
                  </p>
                )}
              </div>
            </div>
            {["confirmed", "en_route", "in_progress"].includes(status) && (
              <Link href={`/mechanic/jobs/${bookingId}/messages`}>
                <Button variant="secondary" size="sm" iconLeft={MessageSquare} fullWidth>
                  Message customer
                </Button>
              </Link>
            )}
            {warrantyClaimId && (
              <Link href={`/mechanic/disputes/${warrantyClaimId}`}>
                <Button variant="secondary" size="sm" iconLeft={ShieldCheck} fullWidth>
                  View warranty claim
                </Button>
              </Link>
            )}
            {/* Dispute: view an open case, or raise an issue on an active/completed job. */}
            {disputeId ? (
              <Link href={`/mechanic/disputes/${disputeId}`}>
                <Button variant="secondary" size="sm" iconLeft={Scale} fullWidth>
                  View dispute
                </Button>
              </Link>
            ) : (
              ["en_route", "in_progress", "completed"].includes(status) && (
                <Link href={`/mechanic/disputes/new/${bookingId}`}>
                  <Button variant="ghost" size="sm" iconLeft={Flag} fullWidth>
                    Raise an issue
                  </Button>
                </Link>
              )
            )}
          </Card>

          {/* Customer notes */}
          <Card className="space-y-3 p-6">
            <CardTitle icon={StickyNote}>Customer notes</CardTitle>
            {specialInstructions ? (
              <p className="rounded-lg bg-surface px-3.5 py-3 text-sm text-text-secondary">
                {specialInstructions}
              </p>
            ) : (
              <p className="text-sm text-text-muted">No notes left for this job.</p>
            )}
          </Card>

          {/* Technical data — the manufacturer's repair manuals and technical
              data for THIS booking's vehicle, shown inside the app (Task 27;
              they used to open HaynesPro's WorkshopData site, which the owner
              doesn't want anyone sent to). */}
          {technicalDataEnabled && (
            <Card className="space-y-3 p-6">
              <CardTitle icon={BookOpen}>Technical data</CardTitle>
              <p className="text-sm text-text-secondary">
                The manufacturer&apos;s repair manuals and technical data for this vehicle.
              </p>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["manuals", "Repair manuals"],
                    ["data", "Technical data"],
                  ] as const
                ).map(([tab, label]) => (
                  <Link
                    key={tab}
                    href={`/mechanic/jobs/${bookingId}/technical?tab=${tab}`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2 text-sm font-semibold text-text-primary transition-colors hover:border-brand-blue/50 hover:text-brand-blue"
                  >
                    {label}
                    <ChevronRightIcon />
                  </Link>
                ))}
              </div>
            </Card>
          )}

          {/* Checklist — a service or inspection's items, answered on the job (Task 32) */}
          {props.checklists && props.checklists.length > 0 && (
            <Card className="space-y-4 p-6">
              <CardTitle icon={ListChecks}>
                {props.checklists.length > 1 ? "Checklists" : "Checklist"}
              </CardTitle>
              <ChecklistPanel bookingId={bookingId} checklists={props.checklists} status={status} />
              {status === "in_progress" && (
                <p className="text-xs text-text-muted">
                  Every item needs an answer, and the mileage recorded, before you can complete the job.
                  The customer sees this as their report.
                </p>
              )}
            </Card>
          )}

          {/* Running over (Task 38): trim today's job, complete it, quote the rest; and move the later jobs. */}
          {status === "in_progress" && (
            <Card className="space-y-3 border-amber-200 bg-amber-50/40 p-6">
              <CardTitle icon={Clock}>Can&apos;t finish today?</CardTitle>
              <ol className="list-decimal space-y-1 pl-5 text-sm text-text-secondary">
                <li>
                  <strong className="text-text-primary">Trim today&apos;s job</strong>: in <em>Change what&apos;s being done</em> below, remove what you won&apos;t get to; the customer approves and pays only for that.
                </li>
                <li>
                  <strong className="text-text-primary">Complete &amp; charge</strong> as normal.
                </li>
                <li>
                  <strong className="text-text-primary">Quote the rest</strong>: the job page then offers a follow-on quote pre-filled with what you took off; the customer books the return visit and you&apos;re offered it first.
                </li>
              </ol>
              <div className="flex flex-wrap gap-2">
                <a href="#change-job" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2 text-sm font-semibold text-text-primary transition-colors hover:border-brand-blue/50 hover:text-brand-blue">
                  Trim today&apos;s job <ChevronRightIcon />
                </a>
                <Link href="/mechanic/jobs#running-late" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3.5 py-2 text-sm font-semibold text-text-primary transition-colors hover:border-brand-blue/50 hover:text-brand-blue">
                  Move my later jobs{props.laterJobsToday ? ` (${props.laterJobsToday})` : ""} <ChevronRightIcon />
                </Link>
              </div>
            </Card>
          )}

          {/* The booked repair isn't right — change the job (Task 37) */}
          {(status === "in_progress" || (props.revisions ?? []).length > 0) && (
            <Card className="space-y-4 p-6" id="change-job">
              <CardTitle icon={Wrench}>Change what&apos;s being done</CardTitle>
              <ReviseJob
                bookingId={bookingId}
                status={status}
                lines={props.revisionLines ?? []}
                // The mechanic's own parts only: supplier parts priced into the
                // booking (Task 43) go with the jobs and are re-priced with them.
                parts={props.parts
                  .filter((p) => p.source !== "catalogue")
                  .map((p) => ({ id: p.id, name: p.name, quantity: p.quantity, unitPricePence: p.unitPricePence, totalPence: p.totalPence, sourcing: p.sourcing }))}
                revisions={props.revisions ?? []}
                fees={props.onSiteFees ?? { diagnosticPence: 5999, enRoutePence: 5000 }}
              />
            </Card>
          )}

          {/* Faults, quotes for extra work, price changes (Task 33) */}
          {!["sourcing_mechanic", "cancelled"].includes(status) && (
            <Card className="space-y-4 p-6">
              <CardTitle icon={Wrench}>Extra work &amp; faults</CardTitle>
              <JobExtras
                bookingId={bookingId}
                status={status}
                faults={props.faults ?? []}
                quotes={props.quotes ?? []}
                hourlyRatePence={props.hourlyRatePence ?? 6000}
                commissionRate={props.commissionRate}
                followOnPrefill={props.followOnPrefill ?? []}
              />
            </Card>
          )}

          {/* Job photos — mechanic-captured evidence of the work */}
          <Card className="space-y-3 p-6">
            <CardTitle icon={ImageIcon}>Job photos</CardTitle>
            <PhotoUploader bookingId={bookingId} photos={photos} canEdit={canEditPhotos} />
            {canEditPhotos && (
              <p className="text-xs text-text-muted">
                Snap before/after shots or any issues you spot. Visible to the
                customer and our team.
              </p>
            )}
          </Card>

          {/* Parts allocated to this job (the side column lists them in full
              once any are added). */}
          <Card className="space-y-3 p-6">
            <CardTitle icon={Package}>Parts allocated</CardTitle>
            <p className="text-sm text-text-muted">
              No parts have been allocated to this job.
            </p>
          </Card>

          {/* Timeline */}
          <Card className="space-y-4 p-6">
            <CardTitle icon={ListChecks}>Timeline</CardTitle>
            <Timeline events={events} />
          </Card>
        </div>

        {/* Side column */}
        <div className="space-y-6">
          {/* Earnings breakdown */}
          <Card className="space-y-4 p-6">
            <CardTitle icon={Receipt}>Earnings breakdown</CardTitle>
            <EarningsBreakdown
              totalPence={props.totalPence}
              discountPence={props.discountPence}
              creditPence={props.creditPence}
              platformFeePence={props.platformFeePence}
              cardFeePence={props.cardFeePence}
              commissionRate={props.commissionRate}
              partsPence={props.partsPence}
              bmtPartsPence={props.bmtPartsPence}
              approvedExtrasPence={(props.quotes ?? []).filter((q) => q.kind === "now" && q.status === "approved").reduce((s, q) => s + q.totalPence, 0)}
            />
          </Card>

          {/* Parts */}
          {props.parts.length > 0 && (
            <Card className="space-y-4 p-6">
              <CardTitle icon={Package}>Parts</CardTitle>
              <PartsOrder parts={props.parts} canEdit={canEditPhotos} />
            </Card>
          )}

          {/* Mileage — typed by the mechanic when they're with the car */}
          <Card className="space-y-3 p-6">
            <CardTitle icon={Gauge}>Mileage</CardTitle>
            <MileageField
              bookingId={bookingId}
              mileage={props.mileage}
              canEdit={canEditPhotos}
              required={props.mileageRequired}
            />
          </Card>

          {/* Why you're a great match */}
          <Card className="space-y-3 p-6">
            <CardTitle icon={Sparkles}>Why you&apos;re a great match</CardTitle>
            <ul className="space-y-2.5">
              {matchReasons.map((r) => (
                <li key={r.label} className="flex items-start gap-2.5">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-success" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-text-primary">
                      {r.label}
                    </span>
                    <span className="block text-xs text-text-muted">{r.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>

          {/* Actions */}
          <Card className="space-y-4 p-6">
            <CardTitle icon={Settings2}>Actions</CardTitle>
            <JobActions
              bookingId={bookingId}
              status={status}
              scheduledAt={props.scheduledAt}
              rescheduleStatus={props.rescheduleStatus}
              rescheduleProposedAt={props.rescheduleProposedAt}
              rescheduleProposedBy={props.rescheduleProposedBy}
              chargePence={props.chargePence}
            />
          </Card>
        </div>
      </div>
    </div>
  );
}

function CardTitle({ icon: Icon, children }: { icon: LucideIcon; children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-text-muted">
      <Icon size={14} />
      {children}
    </h2>
  );
}

function Row({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3">
      <Icon size={16} className="mt-1 shrink-0 text-text-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold uppercase tracking-[0.04em] text-text-muted">
          {label}
        </p>
        <p className="break-words text-sm font-semibold text-text-primary">{value}</p>
      </div>
    </div>
  );
}

function InfoTile({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-text-muted">
        <Icon size={13} />
        {label}
      </div>
      <p className="mt-1.5 text-sm font-bold text-text-primary">{value}</p>
    </Card>
  );
}
