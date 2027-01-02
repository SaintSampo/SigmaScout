import type { ComponentProps } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * `positive` and `negative` are win and loss. `neutral` is a plain fact and
 * `muted` a quieter one. `strong` is the Championship mark, `outline` means
 * unofficial, and `info` and `special` are the blue and purple Locks pair.
 * `red` and `blue` name an alliance.
 * `locked` is the Locks green for a proven place, and `ring` is a solid
 * hairline for a call that can still move.
 */
export type StatusTone = "positive" | "negative" | "neutral" | "muted" | "strong" | "outline" | "info" | "special" | "red" | "blue" | "locked" | "ring";

/** The one chip. `proven` adds a check: facts only, never predictions. */
export function StatusChip({ tone, proven = false, className, children, ...props }: { tone: StatusTone; proven?: boolean } & ComponentProps<"span">) {
  return (
    <span className={cn("chip", `chip--${tone}`, className)} {...props}>
      {proven && <Check aria-hidden="true" className="size-3" strokeWidth={3.5} />}
      {children}
    </span>
  );
}
