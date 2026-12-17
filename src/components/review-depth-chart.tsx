import { PercentGridlines } from "@/components/percent-gridlines";
import { linearTicks } from "@/lib/chart-scales";
import { formatPercent, type ResultsView } from "@/lib/results";

type ReviewDepth = NonNullable<ResultsView["reviewDepth"]>;

// Recall as the criteria check reviews more people, with a line where each review stopped on
// average: dashed grey for adaptive, the main one, and dotted indigo for fixed, which live search
// runs. The values are also in the tables under the chart.
export function ReviewDepthChart({ depth }: { depth: ReviewDepth }) {
  // Adaptive mode can review more people than the deepest point of the sweep, and its line must
  // still fall inside the plot.
  const reviewedTicks = linearTicks(
    Math.max(...depth.points.map((point) => point.reviewed), depth.adaptive?.reviewed ?? 0),
  );
  const top = reviewedTicks[reviewedTicks.length - 1]?.value ?? 1;
  const at = (point: { reviewed: number; recall: number }) => ({
    x: (point.reviewed / top) * 100,
    y: (1 - point.recall) * 100,
  });
  const summary = depth.points.map((point) => `${point.reviewed} people, ${formatPercent(point.recall)}`).join("; ");
  const adaptive = depth.adaptive && Math.round(depth.adaptive.reviewed);
  const fixed = depth.fixed && Math.round(depth.fixed.reviewed);
  const reviews = [
    { name: "Adaptive, the main one", scores: depth.adaptive },
    { name: "Fixed 50, as live search runs", scores: depth.fixed },
  ];
  const reviewSummary =
    (adaptive === null ? "" : ` Adaptive review stopped after ${adaptive} people on average.`) +
    (fixed === null ? "" : ` Fixed review read ${fixed} people on average.`);

  return (
    <div>
      <div
        role="img"
        aria-label={`Recall by people reviewed: ${summary}.${reviewSummary}`}
      >
        <div aria-hidden="true" className="mt-5 max-w-3xl pl-11 pr-8">
          <div className="relative h-56 border-b border-foreground/25">
            <PercentGridlines />
            {adaptive !== null && (
              <div
                className="absolute inset-y-0 border-l-[1.5px] border-dashed border-muted-foreground"
                style={{ left: `${(adaptive / top) * 100}%` }}
              />
            )}
            {fixed !== null && (
              <div
                className="absolute inset-y-0 border-l-2 border-dotted border-primary/60"
                style={{ left: `${(fixed / top) * 100}%` }}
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
              <span className="w-5 shrink-0 border-t-[1.5px] border-dashed border-muted-foreground" />
              Adaptive review, the main one, which stops when pages of people stop yielding matches: {adaptive} people
              per search on average.
            </p>
          )}
          {fixed !== null && (
            <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="w-5 shrink-0 border-t-2 border-dotted border-primary/60" />
              Fixed review, which live search runs: the first 50 people, {fixed} per search on average.
            </p>
          )}
        </div>
      </div>
      {(depth.adaptive || depth.fixed) && (
        <table className="mt-8 w-full max-w-xl text-left text-sm">
          <caption className="sr-only">The scores of each review</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 pr-4 font-medium">Review</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">People reviewed</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">Recall in top 100</th>
              <th scope="col" className="py-2 text-right font-medium whitespace-nowrap">R-precision</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {reviews.map(
              ({ name, scores }) =>
                scores && (
                  <tr key={name} className="border-b">
                    <th scope="row" className="py-2 pr-4 font-normal">{name}</th>
                    <td className="py-2 pr-4 text-right">{Math.round(scores.reviewed)}</td>
                    <td className="py-2 pr-4 text-right">{formatPercent(scores.recallAt100)}</td>
                    <td className="py-2 text-right">{scores.rPrecision === null ? "—" : formatPercent(scores.rPrecision)}</td>
                  </tr>
                ),
            )}
          </tbody>
        </table>
      )}
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
        <table className="mt-3 w-full max-w-sm text-left">
          <caption className="sr-only">Recall in the top 100 by people the criteria check reviewed</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 font-medium">People reviewed</th>
              <th scope="col" className="py-2 text-right font-medium">Recall in the top 100</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {depth.points.map((point) => (
              <tr key={point.reviewed} className="border-b">
                <th scope="row" className="py-2 font-normal">{point.reviewed}</th>
                <td className="py-2 text-right">{formatPercent(point.recall)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
