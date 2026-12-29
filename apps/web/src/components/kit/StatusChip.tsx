import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export type StatusTone = "positive" | "negative" | "neutral";

// Emerald and rose are the win and loss pair, clear of alliance colours and tiers.
const TONE_CLASS: Record<StatusTone, string> = {
  positive: "bg-[rgba(5,150,105,0.14)] text-[#047857]",
  negative: "bg-[rgba(225,29,72,0.12)] text-[#be123c]",
  neutral: "bg-[var(--color-bg-inset)] text-[var(--color-text-muted)]",
};

/** The word always shows, so colour is never the only signal. `proven` adds a check: facts only, never predictions. */
export function StatusChip({ tone, proven = false, className, children }: { tone: StatusTone; proven?: boolean; className?: string; children: ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] leading-[1.5] font-semibold whitespace-nowrap", TONE_CLASS[tone], className)}>
      {proven && <Check aria-hidden="true" className="size-3" strokeWidth={3.5} />}
      {children}
    </span>
  );
}
