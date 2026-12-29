/**
 * SVG scatter of the filtered teams: Total by Sigma Score, coloured by rarity
 * tier. Without any Sigma Score (OPR, EPA) it shows one sentence instead.
 *
 * Not Recharts, which makes a node per point and is too slow for thousands of
 * teams. The cloud is at most four `<path>` nodes, with hover and click done by
 * hit testing. So `pathByTone` must never depend on hover state. The cost: a
 * point has no `href`, so new tab and copy link live in the table only.
 */
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { cn } from "@/lib/utils";
import { metricDisplayLabel } from "@/lib/metricLabels";
import { TOTAL_KEY } from "@/lib/metricKeys";
import { MetricValue } from "@/components/MetricValue";
import { algorithmDisplayLabel } from "@/components/ribbon/AlgorithmSelect";
import { Button } from "@/components/ui/button";
import type { TeamRow } from "./rowModel.js";
import {
  BUBBLE_CHART,
  BUBBLE_TONE_DRAW_ORDER,
  buildBubbleModel,
  buildHitIndex,
  hitTestNearest,
  plotRectFor,
  projectX,
  projectY,
  tonePathData,
  tooltipAnchorFor,
  SIGMA_AXIS_LABEL,
  type BubbleColorBy,
  type BubblePoint,
  type BubbleTone,
} from "./teamsBubbleModel.js";

export interface TeamsBubbleChartProps {
  rows: readonly TeamRow[];
  /**
     /** The route does the navigation, so tests can render this with no router. */
  onSelectTeam?: (point: BubblePoint) => void;
    /** Which rarity tier colours the points. */
  colorBy?: BubbleColorBy;
  onColorByChange?: (next: BubbleColorBy) => void;
}

const COLOR_BY_LABEL = "Colour by";

/** Key labels. The first is not just "Common": the data cannot tell unranked from Common. */
const TONE_KEY_LABEL: Readonly<Record<BubbleTone, string>> = {
  neutral: "Common / unranked",
  rare: "Rare",
  epic: "Epic",
  legendary: "Legendary",
};

function omissionNote(count: number, reason: string): string {
  const subject = count === 1 ? "team is" : "teams are";
  return `${count} ${subject} not plotted: ${reason}`;
}

export function TeamsBubbleChart({ rows, onSelectTeam, colorBy = "total", onColorByChange }: TeamsBubbleChartProps) {
    // Width is measured by hand with a fallback, as jsdom always measures 0.
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>(BUBBLE_CHART.fallbackWidth);

  useLayoutEffect(() => {
    const measure = (): void => {
      const el = containerRef.current;
      if (!el) return;
      const measured = el.getBoundingClientRect().width;
      setWidth(measured > 0 ? measured : BUBBLE_CHART.fallbackWidth);
    };
    measure();
    window.addEventListener("resize", measure);
        // Scroll only clears the cached rect; measuring here would cost layout.
    const invalidateRect = (): void => {
      rectRef.current = null;
    };
    window.addEventListener("scroll", invalidateRect, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", invalidateRect, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rectRef is a ref, stable across renders.
  }, []);

  const model = useMemo(() => buildBubbleModel(rows, colorBy), [rows, colorBy]);
  const plot = useMemo(() => plotRectFor(width), [width]);

    // Must not depend on hover state (see the file header).
  const pathByTone = useMemo(() => {
    const groups = new Map<BubbleTone, BubblePoint[]>();
    for (const tone of BUBBLE_TONE_DRAW_ORDER) groups.set(tone, []);
    for (const point of model.points) {
      groups.get(point.tone)!.push(point);
    }
    const paths = new Map<BubbleTone, string>();
    for (const tone of BUBBLE_TONE_DRAW_ORDER) {
      paths.set(tone, tonePathData(groups.get(tone) ?? [], model.x, model.y, plot));
    }
    return paths;
  }, [model, plot]);

  const hitIndex = useMemo(() => buildHitIndex(model.points, model.x, model.y, plot), [model, plot]);

    // An index, not a point, so the change check is cheap.
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

    // Cached: measuring on every pointer move would force layout each time.
  const rectRef = useRef<DOMRect | null>(null);

  const resolveHit = useCallback(
    (event: { currentTarget: SVGSVGElement; clientX: number; clientY: number }): number | null => {
      rectRef.current ??= event.currentTarget.getBoundingClientRect();
      const rect = rectRef.current;
            // An all zero rect (jsdom) must not give an infinite scale.
      const scale = rect.width > 0 ? width / rect.width : 1;
      const px = (event.clientX - rect.left) * scale;
      const py = (event.clientY - rect.top) * scale;
      return hitTestNearest(hitIndex, px, py);
    },
    [hitIndex, width],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const hit = resolveHit(event);
            // No re-render while the pointer stays on the same point.
      setHoveredIndex((current) => (current === hit ? current : hit));
    },
    [resolveHit],
  );

  const handlePointerLeave = useCallback(() => {
    setHoveredIndex(null);
    rectRef.current = null;
  }, []);

  const handleClick = useCallback(
    (event: ReactMouseEvent<SVGSVGElement>) => {
            // Hit test the click itself: a touch tap has no `pointermove` first.
      const hit = resolveHit(event);
      if (hit === null) return; // A click on empty plot area must never navigate.
      onSelectTeam?.(model.points[hit]!);
    },
    [resolveHit, onSelectTeam, model.points],
  );

  const totalLabel = metricDisplayLabel(TOTAL_KEY);

  const colorByOptions: readonly { value: BubbleColorBy; label: string }[] = [
    { value: "total", label: totalLabel },
    { value: "sigma", label: SIGMA_AXIS_LABEL },
  ];

    // Must stay after every hook. With no rows, the normal empty state shows. The
    // copy must hold for OPR and EPA and also for SPR before any team has played,
    // so it does not tell the reader to choose SPR.
  if (rows.length > 0 && !model.hasAnySigma) {
    const sprLabel = algorithmDisplayLabel("spr");
    return (
      <div data-testid="teams-bubble-chart" className="flex flex-col gap-[var(--spacing-md)]">
        <p data-testid="bubble-chart-no-sigma" className="text-role-body text-[var(--color-text-muted)]">
          {`No team here has a ${SIGMA_AXIS_LABEL} to plot. ${SIGMA_AXIS_LABEL} is published for ${sprLabel} only, and a team gets one after it plays its first match of the season.`}
        </p>
      </div>
    );
  }

  const omissionNotes: string[] = [];
  if (model.omittedNoSigma > 0) {
        // Does not say "has not played": a demo or disqualified alliance can also
        // leave a team with no Sigma.
    omissionNotes.push(omissionNote(model.omittedNoSigma, `they have no ${SIGMA_AXIS_LABEL} for this season.`));
  }
  if (model.omittedNoTotal > 0) {
    omissionNotes.push(omissionNote(model.omittedNoTotal, `they carry no ${totalLabel} for this algorithm.`));
  }

  const hoveredPoint = hoveredIndex !== null ? model.points[hoveredIndex] : undefined;
  const tooltipAnchor =
    hoveredIndex !== null ? tooltipAnchorFor(hitIndex.cx[hoveredIndex]!, hitIndex.cy[hoveredIndex]!, plot) : null;

  return (
    <div data-testid="teams-bubble-chart" className="flex flex-col gap-[var(--spacing-md)]">
            {/* The key and the control stay siblings: a test pins the key's children. */}
      <div className="flex flex-wrap items-center justify-between gap-[var(--spacing-sm)]">
                {/* The key row. */}
        <div
          data-testid="bubble-chart-key"
          className="flex flex-wrap items-center gap-[var(--spacing-sm)] text-role-label text-[var(--color-text-muted)]"
        >
          {BUBBLE_TONE_DRAW_ORDER.map((tone) => (
            <span key={tone} className="flex items-center gap-[var(--spacing-xs)]">
              <span aria-hidden="true" className={cn("bubble-tone", `bubble-tone--${tone}`, "inline-block h-3 w-3 rounded-full")} />
              {TONE_KEY_LABEL[tone]}
            </span>
          ))}
        </div>

                {/* `aria-labelledby` so the visible text is the name and is read once. */}
        <div className="flex items-center gap-[var(--spacing-xs)] text-role-label text-[var(--color-text-muted)]">
          <span id="bubble-chart-color-by-label">{COLOR_BY_LABEL}</span>
          <div
            role="group"
            aria-labelledby="bubble-chart-color-by-label"
            data-testid="bubble-chart-color-by"
            className="inline-flex gap-[var(--spacing-xs)]"
          >
            {colorByOptions.map((option) => {
              const isActive = option.value === colorBy;
              return (
                <Button
                  key={option.value}
                  type="button"
                  variant={isActive ? "default" : "ghost"}
                  size="sm"
                  aria-pressed={isActive}
                  data-testid={`bubble-chart-color-by-${option.value}`}
                  onClick={() => onColorByChange?.(option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </div>
        </div>
      </div>

            {/* Promises pointer use only; the chart has no keyboard control. */}
      <p className="text-role-label text-[var(--color-text-muted)]">
        Hover a point for its team; click to open that team's page.
      </p>

      <div ref={containerRef} className="relative w-full">
        {model.points.length === 0 ? (
          <p data-testid="bubble-chart-empty" className="text-role-body text-[var(--color-text-muted)]">
            No teams have both a {totalLabel} value and a {SIGMA_AXIS_LABEL} to plot.
          </p>
        ) : (
          <svg
            role="img"
            aria-label={`${model.points.length} teams plotted. Horizontal axis: ${totalLabel}. Vertical axis: ${SIGMA_AXIS_LABEL}.`}
            width={width}
            height={BUBBLE_CHART.height}
            viewBox={`0 0 ${width} ${BUBBLE_CHART.height}`}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            onClick={handleClick}
            className={cn(onSelectTeam !== undefined && hoveredIndex !== null && "cursor-pointer")}
          >
                        {/* Gridlines and tick labels. */}
            {model.x.ticks.map((tick) => {
              const tx = projectX(tick, model.x, plot);
              return (
                <g key={`x-${tick}`}>
                  <line x1={tx} y1={plot.top} x2={tx} y2={plot.top + plot.height} stroke="var(--color-border)" />
                  <text x={tx} y={plot.top + plot.height + 16} textAnchor="middle" fontSize={11} fill="var(--color-text-muted)">
                    {tick.toFixed(model.x.decimals)}
                  </text>
                </g>
              );
            })}
            {model.y.ticks.map((tick) => {
              const ty = projectY(tick, model.y, plot);
              return (
                <g key={`y-${tick}`}>
                  <line x1={plot.left} y1={ty} x2={plot.left + plot.width} y2={ty} stroke="var(--color-border)" />
                  <text x={plot.left - 8} y={ty + 3} textAnchor="end" fontSize={11} fill="var(--color-text-muted)">
                    {tick.toFixed(model.y.decimals)}
                  </text>
                </g>
              );
            })}

                        {/* One path per tone, empty ones skipped. */}
            {BUBBLE_TONE_DRAW_ORDER.map((tone) => {
              const d = pathByTone.get(tone);
              if (!d) return null;
              return <path key={tone} data-tone={tone} className={cn("bubble-tone", `bubble-tone--${tone}`)} d={d} />;
            })}

                        {/* Axis titles. Y uses the full name, not the table's short one. */}
            <text x={plot.left + plot.width / 2} y={BUBBLE_CHART.height - 6} textAnchor="middle" fontSize={12} fill="var(--color-text-muted)">
              {totalLabel}
            </text>
            <text
              x={16}
              y={plot.top + plot.height / 2}
              textAnchor="middle"
              fontSize={12}
              fill="var(--color-text-muted)"
              transform={`rotate(-90, 16, ${plot.top + plot.height / 2})`}
            >
              {SIGMA_AXIS_LABEL}
            </text>

                        {/* Highlight ring, drawn last to sit on top. No `data-tone`: tests count nodes by it. */}
            {hoveredIndex !== null && (
              <circle
                data-testid="bubble-chart-highlight"
                cx={hitIndex.cx[hoveredIndex]}
                cy={hitIndex.cy[hoveredIndex]}
                r={BUBBLE_CHART.highlightRadius}
                fill="none"
                stroke="var(--color-text-primary)"
                strokeWidth={1.5}
                pointerEvents="none"
              />
            )}
          </svg>
        )}

                {/*
                  `pointer-events-none` is required, or the card steals the pointer and
                  flickers. `aria-hidden`: it repeats a table row, and a live region
                  would fire on every move.
                */}
        {hoveredPoint && tooltipAnchor && (
          <div
            data-testid="bubble-chart-tooltip"
            aria-hidden="true"
            style={{ left: tooltipAnchor.left, top: tooltipAnchor.top, width: BUBBLE_CHART.tooltipWidth }}
            className="pointer-events-none absolute rounded-[var(--radius)] border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-[var(--spacing-sm)] py-[var(--spacing-xs)]"
          >
            <p className="text-role-heading text-[var(--color-text-primary)]">{hoveredPoint.teamNumber}</p>
            <p className="text-role-label text-[var(--color-text-muted)] truncate">{hoveredPoint.nickname}</p>
            <div className="flex items-center justify-between gap-[var(--spacing-sm)]">
              <span className="text-role-label text-[var(--color-text-muted)]">{totalLabel}</span>
              <MetricValue metric={{ value: hoveredPoint.x }} />
            </div>
            <div className="flex items-center justify-between gap-[var(--spacing-sm)]">
              <span className="text-role-label text-[var(--color-text-muted)]">{SIGMA_AXIS_LABEL}</span>
              <MetricValue metric={{ value: hoveredPoint.y }} />
            </div>
          </div>
        )}
      </div>

      {omissionNotes.map((note) => (
        <p key={note} className="text-role-label text-[var(--color-text-muted)]">
          {note}
        </p>
      ))}
    </div>
  );
}
