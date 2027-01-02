import { useMemo } from "react";
import { districtDisplayName } from "@/lib/districtNames";
import { StatusChip } from "@/components/kit/StatusChip";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { teamFilterOptions, type TeamFilterOptionLists, type TeamFilterRow, type TeamFilters as TeamFiltersModel } from "./teamFilterModel";

/**
 * Country, State and District filters. The route owns the state in the URL.
 * One wrapping row on all widths; revisit if a fourth filter is added.
 */

const ALL_VALUE = "__all__";

function countActive(filters: TeamFiltersModel): number {
  return Object.values(filters).filter((value) => value !== undefined).length;
}

/** Copied from `events-list/EventFilters.tsx` so `teams-table/` does not depend on `events-list/`. */
function StringDimensionSelect({
  label,
  allLabel,
  values,
  value,
  onChange,
  display,
}: {
  label: string;
  allLabel: string;
  values: readonly string[];
  value: string | undefined;
  onChange: (value: string | undefined) => void;
  display?: (value: string) => string;
}) {
  const disabled = values.length === 0;
  return (
    <Select value={value ?? ALL_VALUE} onValueChange={(next) => onChange(next === ALL_VALUE ? undefined : next)} disabled={disabled}>
      <SelectTrigger aria-label={label} disabled={disabled} className="w-full max-w-[10rem] sm:w-auto">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_VALUE}>{allLabel}</SelectItem>
        {values.map((item) => (
          <SelectItem key={item} value={item} className="max-w-[12rem] truncate" title={display ? display(item) : item}>
            {display ? display(item) : item}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Also copied from `EventFilters.tsx`, without the week. */
function ActiveFilterChips({ filters }: { filters: TeamFiltersModel }) {
  const chips: Array<{ key: string; label: string }> = [];
  if (filters.country !== undefined) chips.push({ key: "country", label: filters.country });
  if (filters.state !== undefined) chips.push({ key: "state", label: filters.state });
  if (filters.district !== undefined) chips.push({ key: "district", label: districtDisplayName(filters.district) });

  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-[var(--spacing-xs)]">
      {chips.map((chip) => (
        <StatusChip key={chip.key} tone="neutral" className="block max-w-[10rem] truncate" title={chip.label}>
          {chip.label}
        </StatusChip>
      ))}
    </div>
  );
}

function DimensionControls({
  options,
  filters,
  onDimensionChange,
}: {
  options: TeamFilterOptionLists;
  filters: TeamFiltersModel;
  onDimensionChange: (patch: Partial<TeamFiltersModel>) => void;
}) {
  return (
    <>
      <StringDimensionSelect label="Country" allLabel="All Countries" values={options.countries} value={filters.country} onChange={(country) => onDimensionChange({ country })} />
      <StringDimensionSelect label="State" allLabel="All States" values={options.states} value={filters.state} onChange={(state) => onDimensionChange({ state })} />
      <StringDimensionSelect label="District" allLabel="All Districts" values={options.districts} value={filters.district} onChange={(district) => onDimensionChange({ district })} display={districtDisplayName} />
    </>
  );
}

export interface TeamsFiltersProps {
  rows: readonly TeamFilterRow[];
  filters: TeamFiltersModel;
  onFiltersChange: (filters: TeamFiltersModel) => void;
  onClearFilters: () => void;
}

export function TeamsFilters({ rows, filters, onFiltersChange, onClearFilters }: TeamsFiltersProps) {
  const options = useMemo(() => teamFilterOptions(rows), [rows]);
  const activeCount = countActive(filters);

  function handleDimensionChange(patch: Partial<TeamFiltersModel>) {
    onFiltersChange({ ...filters, ...patch });
  }

  return (
    <div data-testid="teams-filter-row" className="flex flex-col gap-[var(--spacing-sm)]">
      <div className="flex flex-wrap items-center gap-[var(--spacing-sm)]">
        <DimensionControls options={options} filters={filters} onDimensionChange={handleDimensionChange} />
        {activeCount > 0 && (
          <Button type="button" variant="link" onClick={onClearFilters} className="p-0">
            Clear filters
          </Button>
        )}
      </div>
      <ActiveFilterChips filters={filters} />
    </div>
  );
}
