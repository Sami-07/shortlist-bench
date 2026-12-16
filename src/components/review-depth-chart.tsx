import { linearTicks } from "@/lib/chart-scales";
import { formatPercent, type ResultsView } from "@/lib/results";

const RECALL_TICKS = [0, 0.25, 0.5, 0.75, 1];

type ReviewDepth = NonNullable<ResultsView["reviewDepth"]>;

// Recall as the criteria check reviews more people, with a dashed line where adaptive mode
// stopped on average. The values are also in the table under the chart.
export function ReviewDepthChart({ depth }: { depth: ReviewDepth }) {
  const reviewedTicks = linearTicks(Math.max(...depth.points.map((point) => point.reviewed)));
  const top = reviewedTicks[reviewedTicks.length - 1]?.value ?? 1;
  // Where a point sits, in percent of the plot from its left and top edges.
  const at = (point: { reviewed: number; recall: number }) => ({
    x: (point.reviewed / top) * 100,
    y: (1 - point.recall) * 100,
  });
  const summary = depth.points.map((point) => `${point.reviewed} people, ${formatPercent(point.recall)}`).join("; ");
  const adaptive = depth.adaptiveReviewed === null ? null : Math.round(depth.adaptiveReviewed);
  const adaptiveSummary = adaptive === null ? "" : ` Adaptive mode stopped after ${adaptive} people on average.`;

  return (
    <div>
      <div
        role="img"
        aria-label={`Recall by people reviewed: ${summary}.${adaptiveSummary}`}
      >
        <div aria-hidden="true" className="mt-5 max-w-3xl pl-11 pr-8">
          <div className="relative h-56 border-b border-foreground/25">
            {RECALL_TICKS.map((tick) => (
              <div key={tick} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${tick * 100}%` }}>
                <span className="absolute -left-11 w-9 -translate-y-1/2 text-right text-xs text-muted-foreground tabular-nums">
                  {formatPercent(tick)}
                </span>
              </div>
            ))}
            {adaptive !== null && (
              <div
                className="absolute inset-y-0 border-l-[1.5px] border-dashed border-muted-foreground"
                style={{ left: `${(adaptive / top) * 100}%` }}
              />
            )}
            <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
              <polyline
                points={depth.points.map((point) => `${at(point).x},${at(point).y}`).join(" ")}
                fill="none"
                stroke="var(--primary)"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {depth.points.map((point) => (
              <span
                key={point.reviewed}
                title={`${point.reviewed} people reviewed: recall ${formatPercent(point.recall)}`}
                className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-background"
                style={{ left: `${at(point).x}%`, top: `${at(point).y}%` }}
              />
            ))}
          </div>
          <div className="relative h-6">
            {reviewedTicks.map((tick) => (
              <span
                key={tick.value}
                className="absolute top-1.5 -translate-x-1/2 text-xs text-muted-foreground tabular-nums"
                style={{ left: `${tick.position * 100}%` }}
              >
                {tick.value}
              </span>
            ))}
          </div>
          <p className="mt-1 text-center text-xs text-muted-foreground">People the criteria check reviewed per search</p>
          {adaptive !== null && (
            <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="w-5 border-t-[1.5px] border-dashed border-muted-foreground" />
              Adaptive mode, which stops when pages of people stop yielding matches, reviewed {adaptive} people per
              search on average.
            </p>
          )}
        </div>
      </div>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
        <table className="mt-3 w-full max-w-sm text-left">
          <thead className="border-b text-muted-foreground">
            <tr>
              <th className="py-2 font-medium">People reviewed</th>
              <th className="py-2 text-right font-medium">Recall in the top 100</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {depth.points.map((point) => (
              <tr key={point.reviewed} className="border-b">
                <td className="py-2">{point.reviewed}</td>
                <td className="py-2 text-right">{formatPercent(point.recall)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
