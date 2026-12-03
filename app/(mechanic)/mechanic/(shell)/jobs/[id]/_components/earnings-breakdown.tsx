import { formatPrice } from "@/lib/utils";

// Earnings breakdown for the job-detail view. Pure presentational; the figures
// come from jobMoney (lib/mechanics/job-money.ts), the same sum the mechanic
// app is served. Commission is on what the customer pays, after any discount
// and account credit (Brad, 2026-12-02), and never changes with sourcing.
// Only the parts money moves:
//   - self-sourced parts stay in the payout (the mechanic fronts & keeps them)
//   - BMT-sourced parts come OFF the payout (BMT supplies & keeps that money)
// Stripe's card fee comes off the mechanic's side too (Task 88 direct charges).
// There's no estimate (Brad, 2026-12-03: Gareth didn't like an estimate that
// then changed): until the card is charged the row says the fee comes off
// when the customer pays and "You receive" is before it; then the real fee.
// So: You receive = customer pays − fee − (BMT-sourced parts) − card fee.

export function EarningsBreakdown({
  totalPence,
  discountPence = 0,
  creditPence = 0,
  platformFeePence,
  cardFeePence = 0,
  cardFeePending = true,
  commissionRate,
  partsPence = 0,
  bmtPartsPence = 0,
  approvedExtrasPence = 0,
}: {
  /** The job's full price, before discount and credit. */
  totalPence: number;
  discountPence?: number;
  creditPence?: number;
  /** BMT's fee, as stored on the booking (on what the customer pays). */
  platformFeePence: number;
  /** Stripe's real card fee once charged; 0 before. */
  cardFeePence?: number;
  /** True until the card is charged (the fee isn't known yet). */
  cardFeePending?: boolean;
  commissionRate: number;
  /** Total parts on the booking (BMT price). */
  partsPence?: number;
  /** Of which is being ordered via BMT (comes off the payout). */
  bmtPartsPence?: number;
  /** Approved quotes for extra work on this visit (Task 33) — already inside totalPence. */
  approvedExtrasPence?: number;
}) {
  const ratePct = Math.round(commissionRate * 1000) / 10; // 0.15 → 15
  const customerPence = Math.max(0, totalPence - discountPence - creditPence);
  const selfParts = Math.max(0, partsPence - bmtPartsPence);
  const youReceive = Math.max(0, customerPence - platformFeePence - bmtPartsPence - cardFeePence);
  const reductions = [
    discountPence > 0 ? `${formatPrice(discountPence)} discount` : null,
    creditPence > 0 ? `${formatPrice(creditPence)} account credit` : null,
  ].filter(Boolean);

  return (
    <div className="space-y-2.5">
      <BreakdownRow
        label="Customer pays"
        value={formatPrice(customerPence)}
        hint={reductions.length ? `${formatPrice(totalPence)} less ${reductions.join(" and ")}` : undefined}
      />
      {approvedExtrasPence > 0 && (
        <BreakdownRow label="of which approved extra work" value={`+ ${formatPrice(approvedExtrasPence)}`} muted />
      )}
      <BreakdownRow
        label={`Platform fee (${ratePct}%)`}
        value={`– ${formatPrice(platformFeePence)}`}
        muted
      />
      {bmtPartsPence > 0 && (
        <BreakdownRow
          label="Parts ordered via BMT"
          value={`– ${formatPrice(bmtPartsPence)}`}
          muted
          hint="BMT supplies these; their cost comes off your payout"
        />
      )}
      {cardFeePending && customerPence > 0 ? (
        <BreakdownRow
          label="Stripe card fee"
          value="When paid"
          muted
          hint="Comes off when the customer's card is charged, and shows here then"
        />
      ) : (
        cardFeePence > 0 && (
          <BreakdownRow label="Stripe card fee" value={`– ${formatPrice(cardFeePence)}`} muted />
        )
      )}
      <div className="my-1 border-t border-border" />
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-bold text-text-primary">
          You receive
          {cardFeePending && customerPence > 0 && (
            <span className="ml-1 block text-[11px] font-normal text-text-muted">Before the card fee</span>
          )}
        </span>
        <span className="text-2xl font-extrabold tracking-tight text-success">
          {formatPrice(youReceive)}
        </span>
      </div>
      {selfParts > 0 && (
        <p className="text-xs text-text-muted">
          Includes {formatPrice(selfParts)} for parts you source yourself.
        </p>
      )}
      <p className="text-xs text-text-muted">
        Stripe pays it into your bank, usually 7 days after the job.
      </p>
    </div>
  );
}

function BreakdownRow({
  label,
  value,
  muted,
  hint,
}: {
  label: string;
  value: string;
  muted?: boolean;
  hint?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-sm text-text-secondary">
        {label}
        {hint && <span className="ml-1 block text-[11px] text-text-muted">{hint}</span>}
      </span>
      <span
        className={
          muted
            ? "text-sm font-medium tabular-nums text-text-muted"
            : "text-sm font-semibold tabular-nums text-text-primary"
        }
      >
        {value}
      </span>
    </div>
  );
}
