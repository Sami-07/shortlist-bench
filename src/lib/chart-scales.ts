// Positions for the Results page charts, as shares of the plot's width and height (0 to 1), so
// the charts draw with plain CSS at any screen width.

export type Tick = { value: number; position: number };

// Where a $0 cost sits, and where the log scale for paid costs starts and ends.
const ZERO_LANE = 0.04;
const LOG_START_AFTER_ZERO = 0.18;
const EDGE = 0.04;

// Cost per search on a log scale, one tick per power of ten. Costs span several powers of ten
// (an embedding costs millionths of a dollar, an LLM check cents), so a linear axis would pile
// every cheap pipeline onto zero. A log scale has no place for $0, so $0 gets its own lane at
// the left.
export function costScale(costs: number[]): { position: (cost: number) => number; ticks: Tick[] } {
  const paid = costs.filter((cost) => cost > 0);
  const hasFree = paid.length < costs.length;
  const ticks: Tick[] = hasFree ? [{ value: 0, position: ZERO_LANE }] : [];
  if (paid.length === 0) return { position: () => ZERO_LANE, ticks };

  let low = Math.floor(Math.log10(Math.min(...paid)));
  const high = Math.max(low + 1, Math.ceil(Math.log10(Math.max(...paid))));
  if (high - low < 2) low = high - 2;
  const start = hasFree ? LOG_START_AFTER_ZERO : EDGE;
  const end = 1 - EDGE;
  const position = (cost: number) => {
    if (cost === 0) return ZERO_LANE;
    return start + ((Math.log10(cost) - low) / (high - low)) * (end - start);
  };
  for (let power = low; power <= high; power++) {
    // Parsed from text because 10 ** -5 comes out as 0.000009999999999999999.
    const value = Number(`1e${power}`);
    ticks.push({ value, position: position(value) });
  }
  return { position, ticks };
}

// Ticks at round values from 0 up to at least the largest value: 0, 100, 200 and so on.
export function linearTicks(max: number, count = 5): Tick[] {
  const rough = max / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((multiple) => multiple * power).find((candidate) => candidate >= rough) ?? 10 * power;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: top / step + 1 }, (_, i) => ({ value: i * step, position: (i * step) / top }));
}

export type Placed = { names: string[]; x: number; y: number };

// Points close enough that their names would overlap share one label, listing every name, so no
// label is pushed away from its dot.
export function groupLabels(points: { name: string; x: number; y: number }[], near = { x: 0.12, y: 0.08 }): Placed[] {
  const groups: Placed[] = [];
  for (const point of points.toSorted((a, b) => a.x - b.x)) {
    const group = groups.find(
      (placed) => Math.abs(placed.x - point.x) < near.x && Math.abs(placed.y - point.y) < near.y,
    );
    if (group) group.names.push(point.name);
    else groups.push({ names: [point.name], x: point.x, y: point.y });
  }
  return groups;
}
