"use client";

import { Star, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { PREFERRED_HOLD_MINUTES } from "@/lib/dispatch/preferred-window";

// Task 90: a repeat customer can offer the job to one of their previous
// mechanics first. Only shown when they have one; "Any available mechanic" is
// the default and needs no explaining beyond its caption.

export interface PreviousMechanicOption {
  id: string;
  /** "Alex T". */
  name: string;
  rating: number | null;
  lastJob: string;
  lastJobAt: string | null;
}

function monthYear(iso: string | null): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? null
    : at.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "Europe/London" });
}

export function MechanicChoice({
  mechanics,
  value,
  onChange,
  disabled,
}: {
  mechanics: PreviousMechanicOption[];
  /** The chosen mechanic's id, or "" for anyone. */
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const chosen = mechanics.find((m) => m.id === value) ?? null;
  const hours = PREFERRED_HOLD_MINUTES / 60;

  return (
    <fieldset className="flex flex-col gap-2.5" disabled={disabled}>
      <legend className="mb-2.5 text-[11px] font-bold uppercase tracking-[0.12em] text-text-muted">
        Who should we offer it to?
      </legend>

      <Option
        checked={!chosen}
        onSelect={() => onChange("")}
        icon={<Users size={18} className="text-text-secondary" aria-hidden />}
        title="Any available mechanic"
        caption="Offered to every vetted mechanic near you. Usually the quickest."
      />
      {mechanics.map((m) => {
        const when = monthYear(m.lastJobAt);
        return (
          <Option
            key={m.id}
            checked={chosen?.id === m.id}
            onSelect={() => onChange(m.id)}
            icon={
              <span className="flex size-[18px] items-center justify-center text-[11px] font-bold text-brand-blue-dark" aria-hidden>
                {m.name.slice(0, 1)}
              </span>
            }
            title={
              <>
                {m.name}
                {m.rating != null && m.rating > 0 && (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 text-xs font-semibold text-text-secondary">
                    <Star size={12} className="fill-amber-400 text-amber-400" aria-hidden />
                    {m.rating.toFixed(1)}
                  </span>
                )}
              </>
            }
            caption={`Did your ${m.lastJob}${when ? `, ${when}` : ""}`}
          />
        );
      })}

      {chosen && (
        <p className="rounded-xl bg-blue-50 px-4 py-3 text-sm leading-5 text-text-primary">
          We&apos;ll offer the job to {chosen.name} first. If they can&apos;t take it within {hours} hours, we&apos;ll
          offer it to other mechanics near you. If your slot is soon, we&apos;ll go to others sooner.
        </p>
      )}
    </fieldset>
  );
}

function Option({
  checked,
  onSelect,
  icon,
  title,
  caption,
}: {
  checked: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  title: React.ReactNode;
  caption: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-2xl border bg-white px-4 py-3 transition-colors",
        checked ? "border-brand-blue ring-2 ring-brand-blue/20" : "border-border hover:border-brand-blue/40",
      )}
    >
      <input type="radio" name="mechanic-choice" checked={checked} onChange={onSelect} className="sr-only" />
      <span
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-full",
          checked ? "bg-blue-100" : "bg-surface",
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-text-primary">{title}</span>
        <span className="block text-xs leading-4 text-text-muted">{caption}</span>
      </span>
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full border-2",
          checked ? "border-brand-blue" : "border-border",
        )}
        aria-hidden
      >
        {checked && <span className="size-2.5 rounded-full bg-brand-blue" />}
      </span>
    </label>
  );
}
