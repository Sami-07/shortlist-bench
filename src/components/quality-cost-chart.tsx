import { costScale, groupLabels, type Tick } from "@/lib/chart-scales";
import { formatPercent, formatUsd, type PipelineSummary } from "@/lib/results";

const QUALITY_TICKS = [0, 0.25, 0.5, 0.75, 1];

type Point = { name: string; number: number; x: number; y: number; summary: string };

// The headline chart: one dot per pipeline, quality up the side and cost per search along the
// bottom, drawn twice, once for each measure of quality. Every value is also in the table below it.
export function QualityCostChart({ pipelines }: { pipelines: PipelineSummary[] }) {
  const scale = costScale(pipelines.map((pipeline) => pipeline.costUsd));
  const panels = [
    {
      title: "Recall in the top 100",
      meaning: "Of the people who truly match a brief, the share found in the first 100 results.",
      quality: (pipeline: PipelineSummary) => pipeline.recallAt100,
    },
    {
      title: "Precision in the top 10",
      meaning: "Of the first 10 results, the share who truly match.",
      quality: (pipeline: PipelineSummary) => pipeline.precisionAt10,
    },
  ];

  return (
    <div className="max-w-3xl space-y-14">
      {panels.map((panel) => {
        const points = pipelines.map((pipeline, i) => {
          const quality = panel.quality(pipeline);
          return {
            name: pipeline.label,
            number: i + 1,
            x: scale.position(pipeline.costUsd),
            y: quality,
            summary: `${pipeline.label}: ${formatPercent(quality)} at ${formatUsd(pipeline.costUsd)} per search`,
          };
        });
        const summaries = points.map((point) => point.summary).join(". ");
        const description = `${panel.title} against cost per search. ${summaries}.`;
        return (
          <div key={panel.title}>
            <h3 className="font-medium">{panel.title}</h3>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">{panel.meaning}</p>
            <div role="img" aria-label={description}>
              <Plot points={points} costTicks={scale.ticks} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Names sit beside the dots where there is room. On a phone the dots carry numbers instead, with a
// key under the chart, because names would run into each other.
function Plot({ points, costTicks }: { points: Point[]; costTicks: Tick[] }) {
  const nameLabels = groupLabels(points, { x: 0.2, y: 0.08 });
  const numberLabels = groupLabels(
    points.map((point) => ({ ...point, name: String(point.number) })),
    { x: 0.06, y: 0.08 },
  );

  return (
    <div aria-hidden="true" className="mt-5 pl-11 pr-8">
      <div className="relative h-56 border-b border-foreground/25">
        {QUALITY_TICKS.map((tick) => (
          <div key={tick} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${tick * 100}%` }}>
            <span className="absolute -left-11 w-9 -translate-y-1/2 text-right text-xs text-muted-foreground tabular-nums">
              {formatPercent(tick)}
            </span>
          </div>
        ))}
        {points.map((point) => (
          <span
            key={point.name}
            title={point.summary}
            className="absolute flex size-6 -translate-x-1/2 translate-y-1/2 items-center justify-center"
            style={{ left: `${point.x * 100}%`, bottom: `${point.y * 100}%` }}
          >
            <span className="size-2.5 rounded-full bg-primary ring-2 ring-background" />
          </span>
        ))}
        {nameLabels.map((group) => (
          <DotLabel key={group.names.join()} x={group.x} y={group.y} className="hidden sm:inline">
            {group.names.join(", ")}
          </DotLabel>
        ))}
        {numberLabels.map((group) => (
          <DotLabel key={group.names.join()} x={group.x} y={group.y} className="sm:hidden">
            {group.names.join(", ")}
          </DotLabel>
        ))}
      </div>
      <div className="relative h-6">
        {costTicks.map((tick, i) => (
          <span
            key={tick.value}
            className={`absolute top-1.5 -translate-x-1/2 text-xs text-muted-foreground tabular-nums ${
              i % 2 === 1 ? "hidden sm:inline" : ""
            }`}
            style={{ left: `${tick.position * 100}%` }}
          >
            {formatUsd(tick.value)}
          </span>
        ))}
      </div>
      <p className="mt-1 text-center text-xs text-muted-foreground">Cost per search, log scale</p>
      <ol className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs sm:hidden">
        {points.map((point) => (
          <li key={point.name}>
            <span className="font-medium tabular-nums">{point.number}</span> {point.name}
          </li>
        ))}
      </ol>
    </div>
  );
}

// A label beside a dot: to its right, or to its left near the right edge so it stays inside.
function DotLabel({ x, y, className, children }: { x: number; y: number; className: string; children: string }) {
  const side = x > 0.6 ? "-translate-x-full pr-3.5" : "pl-3.5";
  return (
    <span
      className={`absolute translate-y-1/2 whitespace-nowrap text-xs font-medium ${side} ${className}`}
      style={{ left: `${x * 100}%`, bottom: `${y * 100}%` }}
    >
      {children}
    </span>
  );
}
