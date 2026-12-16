import { formatPercent } from "@/lib/results";

const PERCENT_TICKS = [0, 0.25, 0.5, 0.75, 1];

// The gridlines and labels up the side of both Results charts, which plot a share from 0% to 100%.
// They go inside the plot box, which leaves room on its left for the labels.
export function PercentGridlines() {
  return PERCENT_TICKS.map((tick) => (
    <div key={tick} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${tick * 100}%` }}>
      <span className="absolute -left-11 w-9 -translate-y-1/2 text-right text-xs text-muted-foreground tabular-nums">
        {formatPercent(tick)}
      </span>
    </div>
  ));
}
