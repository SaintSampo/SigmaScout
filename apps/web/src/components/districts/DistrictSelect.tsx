import { districtDisplayName } from "@/lib/districtNames";
import type { DistrictsIndexArtifact } from "../../../../../packages/harness/pageArtifacts.js";

export interface DistrictSelectProps {
  districts: readonly DistrictsIndexArtifact["districts"][number][];
  /** `undefined` means no district is picked yet. The page never picks one for the reader. */
  value: string | undefined;
  onValueChange: (districtKey: string) => void;
}

/**
 * The Locks page's district picker. A native select: fourteen districts fill
 * half a phone screen as chips, and a phone's own picker is the easiest thing
 * to use with a thumb. It reports the new key only; the route navigates.
 */
export function DistrictSelect({ districts, value, onValueChange }: DistrictSelectProps) {
  return (
    <label className="flex w-full flex-col gap-[var(--spacing-xs)] md:w-auto">
      <span className="text-role-label text-[var(--color-text-muted)]">District</span>
      <select
        value={value ?? ""}
        onChange={(event) => onValueChange(event.target.value)}
        className="tap-target w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-md)] font-semibold text-[var(--color-text-primary)] md:w-64"
      >
        {value === undefined && (
          <option value="" disabled>
            Choose one
          </option>
        )}
        {districts.map((district) => (
          <option key={district.districtKey} value={district.districtKey}>
            {districtDisplayName(district.abbreviation)}
          </option>
        ))}
      </select>
    </label>
  );
}
