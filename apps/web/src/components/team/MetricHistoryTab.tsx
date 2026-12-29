/**
 * Lazy loads the chart behind a skeleton and an error boundary. Retry reimports
 * the chunk; the data already came with the page. `loadChart` exists for tests.
 */
import { Component, lazy, Suspense, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import type { TeamSeasonArtifact } from "../../../../../packages/harness/pageArtifacts.js";
import type { MetricHistoryChartProps } from "./MetricHistoryChart.js";
import { drawsSigmaBand, METRIC_HISTORY_LEGEND_HEIGHT_PX } from "./metricHistorySeries.js";

export interface MetricHistoryTabProps {
  artifact: TeamSeasonArtifact;
  algorithmId: string;
  season: number;
  loadChart?: () => Promise<{ default: ComponentType<MetricHistoryChartProps> }>;
}

const defaultLoadChart = () => import("./MetricHistoryChart.js");

function eventNameByKeyFrom(artifact: TeamSeasonArtifact): Readonly<Record<string, string>> {
  const map: Record<string, string> = {};
  for (const event of artifact.events) {
    map[event.eventKey] = event.eventName;
  }
  return map;
}

/**
 * Loading placeholder shaped like the chart. The legend spacer is a sibling of
 * the 280px box, since a child of it would add no height.
 */
function ChartSkeleton({ drawsBand }: { drawsBand: boolean }) {
  return (
    <>
      <div data-testid="metric-history-chart-skeleton" className="h-[280px] w-full p-[var(--spacing-md)]">
        <Skeleton className="h-full w-full" />
      </div>
      {drawsBand && <div data-testid="metric-history-legend-skeleton-spacer" style={{ height: METRIC_HISTORY_LEGEND_HEIGHT_PX }} />}
    </>
  );
}

interface ChartErrorBoundaryProps {
  children: ReactNode;
  onRetry: () => void;
}

interface ChartErrorBoundaryState {
  hasError: boolean;
}

/** React only supports error boundaries as classes. Catches the chunk load failure. */
class ChartErrorBoundary extends Component<ChartErrorBoundaryProps, ChartErrorBoundaryState> {
  state: ChartErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ChartErrorBoundaryState {
    return { hasError: true };
  }

  handleRetry = (): void => {
    this.setState({ hasError: false });
    this.props.onRetry();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center gap-[var(--spacing-sm)] px-[var(--spacing-lg)] py-[var(--spacing-2xl)] text-center">
          <p className="text-role-body text-destructive">Chart failed to load</p>
          <p className="text-role-body text-muted-foreground">Check your connection and try again.</p>
          <Button type="button" variant="outline" onClick={this.handleRetry} className="border-destructive text-destructive">
            Retry
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * `importKey` makes a new `lazy()` on retry: one `lazy()` instance caches a
 * rejected import forever.
 */
export function MetricHistoryTab({ artifact, algorithmId, season, loadChart = defaultLoadChart }: MetricHistoryTabProps) {
  const rows = artifact.metricHistory;
  const [importKey, setImportKey] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- importKey intentionally forces recreation on retry
  const ChartComponent = useMemo(() => lazy(loadChart), [importKey, loadChart]);
    // Never import `MetricHistoryChart.tsx` statically: it pulls Recharts into the eager bundle.
  const drawsBand = drawsSigmaBand(rows, algorithmId);

  return (
    <ChartErrorBoundary key={importKey} onRetry={() => setImportKey((key) => key + 1)}>
      <Suspense fallback={<ChartSkeleton drawsBand={drawsBand} />}>
        <ChartComponent rows={rows} algorithmId={algorithmId} season={season} eventNameByKey={eventNameByKeyFrom(artifact)} />
      </Suspense>
    </ChartErrorBoundary>
  );
}
