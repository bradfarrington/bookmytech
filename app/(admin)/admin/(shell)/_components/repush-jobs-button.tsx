"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { repushJobs } from "@/app/actions/repush-jobs";

// Re-sends every job still waiting for a mechanic: new offers to anyone
// eligible who hasn't had it, and a reminder push to those already holding it.
export function RepushJobsButton({ waiting }: { waiting: number }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  return (
    <Button
      variant="secondary"
      size="sm"
      iconLeft={Send}
      disabled={pending || waiting === 0}
      title={waiting === 0 ? "No jobs are waiting for a mechanic" : undefined}
      onClick={() =>
        startTransition(async () => {
          const res = await repushJobs();
          if (!res.ok) {
            toast.error(res.error);
            return;
          }
          if (res.jobs === 0) {
            toast.success("No jobs are waiting for a mechanic.");
          } else if (res.reached === 0) {
            toast.error(
              `${plural(res.jobs, "job")} waiting, but no mechanic could be offered ${res.jobs === 1 ? "it" : "them"}. Check the job timeline for why.`,
            );
          } else {
            toast.success(
              `Re-sent ${plural(res.reached, "job")} of ${res.jobs}. ${plural(res.reminded, "mechanic")} reminded.`,
            );
          }
          router.refresh();
        })
      }
    >
      {pending ? "Re-sending…" : `Re-send open jobs${waiting ? ` (${waiting})` : ""}`}
    </Button>
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
