/** In its own file so the methodology pages can draw a status without loading the ledger. */
import type { ReactNode } from "react";
import { StatusChip, type StatusTone } from "@/components/kit/StatusChip";
import type { DistrictLedgerShownStatusKey } from "../../../../../packages/client/locks/districtFieldOverlay.js";

/** The two settled calls are a size up from the calls that can still move. */
const SETTLED_CHIP = "px-2.5 text-[length:var(--type-small)]";
const MUTED_INK = "text-[var(--color-text-muted)]";

/** How each status draws through the one chip. Locked is the one proven status, so it gets the check. Out is muted, not red. */
const STATUS_CHIP: Record<DistrictLedgerShownStatusKey, { tone: StatusTone; proven?: boolean; className?: string }> = {
  prequalified: { tone: "special" },
  locked: { tone: "locked", proven: true, className: SETTLED_CHIP },
  declined: { tone: "ring", className: MUTED_INK },
  inRange: { tone: "ring" },
  outOfRange: { tone: "ring", className: MUTED_INK },
  lockedOut: { tone: "muted", className: SETTLED_CHIP },
};

/** A Locks status chip. The status word always shows beside the colour. */
export function LockStatusChip({ status, className = "", children }: { status: DistrictLedgerShownStatusKey; className?: string; children?: ReactNode }) {
  const chip = STATUS_CHIP[status];
  return (
    <StatusChip tone={chip.tone} proven={chip.proven} data-lock-status={status} className={`${chip.className ?? ""} ${className}`}>
      {children}
    </StatusChip>
  );
}
