import { PercentGridlines } from "@/components/percent-gridlines";
import { linearTicks } from "@/lib/chart-scales";
import { formatPercent, type ResultsView } from "@/lib/results";

type ReviewDepth = NonNullable<ResultsView["reviewDepth"]>;

// Right people found as the AI check reads more people, with a line where each way of reading
// stopped on average: dashed grey for reading until people stop fitting, the main one, and dotted
// indigo for checking only the first 50, as live search does. The values are also in the tables
// under the chart.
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
    { name: "Reads until people stop fitting", scores: depth.adaptive },
    { name: "Checks only the first 50, as live search does", scores: depth.fixed },
  ];
  const reviewSummary =
    (adaptive === null ? "" : ` Reading until people stop fitting stopped after ${adaptive} people on average.`) +
    (fixed === null ? "" : ` Checking only the first 50 read ${fixed} people on average.`);

  return (
    <div>
      <div
        role="img"
        aria-label={`Right people found by how many people the AI check read: ${summary}.${reviewSummary}`}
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
                title={`${point.reviewed} people read: ${formatPercent(point.recall)} of the right people found`}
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
          <p className="mt-1 text-center text-xs text-muted-foreground">People the AI check read per search</p>
          {adaptive !== null && (
            <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="w-5 shrink-0 border-t-[1.5px] border-dashed border-muted-foreground" />
              Reading until people stop fitting, the main way: {adaptive} people per search on average.
            </p>
          )}
          {fixed !== null && (
            <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="w-5 shrink-0 border-t-2 border-dotted border-primary/60" />
              Checking only the first 50, as live search does: {fixed} people per search on average.
            </p>
          )}
        </div>
      </div>
      {(depth.adaptive || depth.fixed) && (
        <table className="mt-8 w-full max-w-xl text-left text-sm">
          <caption className="sr-only">The scores of each way of reading</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 pr-4 font-medium">AI check</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">People read</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">Right people found</th>
              <th scope="col" className="py-2 text-right font-medium">Right people at the top</th>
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
          <caption className="sr-only">Right people found by how many people the AI check read</caption>
          <thead className="border-b text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 font-medium">People read</th>
              <th scope="col" className="py-2 text-right font-medium">Right people found</th>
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
