import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The one card: a white panel with a hairline edge. Padding is the caller's, since tables run edge to edge. */
export function Surface({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]", className)} {...props} />;
}
