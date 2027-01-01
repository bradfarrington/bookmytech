"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  approveApplication,
  fullyApproveApplication,
  rejectApplication,
  requestInfo,
} from "@/app/actions/approvals";
import { liftSuspension } from "@/app/actions/mechanic-admin";

type Mode = "reject" | "needs_info" | "full_approve" | null;

export interface GraceState {
  /** Labels of required documents not on file (or rejected / expired). */
  missing: string[];
}

export interface SuspensionState {
  mechanicId: string;
  reason: string | null;
}

const TEXTAREA =
  "w-full rounded-button border border-border bg-surface-card px-3 py-2 text-sm text-text-primary placeholder:text-text-disabled focus:border-brand-blue focus:outline-none focus:ring-2 focus:ring-brand-blue/20";

export function DetailActions({
  applicationId,
  decided,
  grace,
  suspension,
}: {
  applicationId: string;
  /** True once approved/rejected — actions are hidden. */
  decided: boolean;
  /** Set while approved with grace — the one decided state that can move on. */
  grace: GraceState | null;
  /** Set while the approved mechanic is suspended, for whatever reason. */
  suspension: SuspensionState | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [mode, setMode] = useState<Mode>(null);
  const [text, setText] = useState("");

  function run(fn: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    startTransition(async () => {
      const result = await fn();
      if (!result.ok) {
        toast.error(result.error ?? "Something went wrong.");
        return;
      }
      toast.success(success);
      setMode(null);
      setText("");
      router.refresh();
    });
  }

  const suspensionPanel = suspension && (
    <div className="space-y-2 rounded-button bg-danger/10 px-3 py-2 text-sm text-danger">
      <p>
        <span className="font-semibold">Suspended, so not being offered jobs.</span>{" "}
        {suspension.reason}
      </p>
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() =>
          run(() => liftSuspension(suspension.mechanicId), "Suspension lifted. Mechanic emailed.")
        }
      >
        Lift suspension
      </Button>
    </div>
  );

  if (grace) {
    const confirming = mode === "full_approve";
    return (
      <div className="space-y-3">
        {suspensionPanel}
        {grace.missing.length > 0 ? (
          <div className="rounded-button bg-warning/10 px-3 py-2 text-sm text-warning">
            <p className="font-semibold">Still missing:</p>
            <ul className="list-disc pl-5">
              {grace.missing.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-text-secondary">All required documents are on file.</p>
        )}
        {confirming && (
          <p className="text-sm text-text-primary">
            Approve anyway? The 28-day deadline ends, so they won&apos;t be reminded about these
            documents or suspended for not sending them.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={pending}
            onClick={() =>
              grace.missing.length > 0 && !confirming
                ? setMode("full_approve")
                : run(() => fullyApproveApplication(applicationId), "Mechanic fully approved.")
            }
          >
            {pending ? "Approving…" : confirming ? "Yes, fully approve" : "Fully approve"}
          </Button>
          {confirming && (
            <Button variant="ghost" disabled={pending} onClick={() => setMode(null)}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (decided) {
    return (
      suspensionPanel || (
        <p className="rounded-button bg-border-subtle px-3 py-2 text-center text-sm text-text-muted">
          This application has been decided. No further actions available.
        </p>
      )
    );
  }

  if (mode) {
    const isReject = mode === "reject";
    return (
      <div className="space-y-3">
        <label className="block text-sm font-semibold text-text-primary">
          {isReject ? "Reason for rejection" : "What does the applicant need to supply?"}
        </label>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          placeholder={
            isReject
              ? "e.g. Insurance certificate has expired."
              : "e.g. Your trade insurance certificate is unreadable. Please re-upload a clear copy."
          }
          className={TEXTAREA}
          autoFocus
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={pending} onClick={() => { setMode(null); setText(""); }}>
            Cancel
          </Button>
          <Button
            variant={isReject ? "destructive" : "primary"}
            disabled={pending || !text.trim()}
            onClick={() =>
              run(
                () =>
                  isReject
                    ? rejectApplication(applicationId, text)
                    : requestInfo(applicationId, text),
                isReject ? "Application rejected." : "Info request sent.",
              )
            }
          >
            {pending ? "Sending…" : isReject ? "Reject application" : "Send request"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="primary"
        disabled={pending}
        onClick={() => run(() => approveApplication(applicationId, false), "Mechanic approved & invited.")}
      >
        Approve
      </Button>
      <Button
        variant="secondary"
        disabled={pending}
        onClick={() => run(() => approveApplication(applicationId, true), "Approved with 28-day grace.")}
      >
        Approve with 28-day grace
      </Button>
      <Button variant="ghost" disabled={pending} onClick={() => setMode("needs_info")}>
        Request more info
      </Button>
      <Button variant="destructive" disabled={pending} onClick={() => setMode("reject")}>
        Reject
      </Button>
    </div>
  );
}
