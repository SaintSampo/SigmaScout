/**
 * The verdict drawer's outcome list: one chance bar per named outcome. The
 * caller orders the rows by points; do not sort here.
 */
import { districtLedgerOutcomeChance, districtLedgerOutcomePointsLabel } from "./districtLedgerCopy.js";
import type { VerdictOutcomeRow } from "./ledgerVerdict.js";

export interface DistrictOutcomeListProps {
  readonly rows: readonly VerdictOutcomeRow[];
  /** The list's accessible name. */
  readonly label: string;
  readonly testId?: string;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function DistrictOutcomeList({ rows, label, testId }: DistrictOutcomeListProps) {
  // An empty labelled list would be announced to screen readers and leave an empty box.
  if (rows.length === 0) return null;
  return (
    <div role="list" aria-label={label} className="district-ledger-verdict-outcomes" data-testid={testId}>
      {rows.map((row) => {
        const zero = row.chance <= 0 ? " district-ledger-verdict-outcomes__zero" : "";
        return (
          <div role="listitem" key={row.key} className="district-ledger-verdict-outcomes__row" data-testid="district-ledger-outcome-row" data-outcome={row.key}>
            <span className={`district-ledger-verdict-outcomes__label${zero}`}>{row.label}</span>
            <span aria-hidden="true" className="district-ledger-verdict-outcomes__track">
              <span
                data-testid="district-ledger-outcome-bar"
                className="district-ledger-verdict-outcomes__fill"
                style={{ width: `${String(clamp01(row.chance) * 100)}%` }}
              />
            </span>
            <span className={`district-ledger-verdict-outcomes__chance${zero}`}>{districtLedgerOutcomeChance(row.chance)}</span>
            <span className="district-ledger-verdict-outcomes__points">{districtLedgerOutcomePointsLabel(row.points, row.pointsHigh)}</span>
          </div>
        );
      })}
    </div>
  );
}
