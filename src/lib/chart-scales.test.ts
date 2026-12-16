import { describe, expect, it } from "vitest";
import { costScale, groupLabels, linearTicks } from "./chart-scales";

describe("costScale", () => {
  it("puts $0 in its own lane at the left and paid costs on a log scale after it", () => {
    const scale = costScale([0, 0.000001, 0.001]);
    expect(scale.ticks.map((tick) => tick.value)).toEqual([0, 0.000001, 0.00001, 0.0001, 0.001]);
    expect(scale.position(0)).toBe(0.04);
    expect(scale.position(0.000001)).toBeCloseTo(0.18);
    expect(scale.position(0.001)).toBeCloseTo(0.96);
    expect(scale.position(0.00001)).toBeGreaterThan(scale.position(0.000001));
  });

  it("spans at least two powers of ten when every cost is close together", () => {
    const scale = costScale([0.02, 0.05]);
    expect(scale.ticks.map((tick) => tick.value)).toEqual([0.001, 0.01, 0.1]);
    expect(scale.position(0.001)).toBeCloseTo(0.04);
  });

  it("draws only the $0 lane when nothing costs anything", () => {
    const scale = costScale([0, 0]);
    expect(scale.ticks).toEqual([{ value: 0, position: 0.04 }]);
  });
});

describe("linearTicks", () => {
  it("steps by a round number up to at least the largest value", () => {
    expect(linearTicks(500).map((tick) => tick.value)).toEqual([0, 100, 200, 300, 400, 500]);
    expect(linearTicks(480).at(-1)).toEqual({ value: 500, position: 1 });
  });
});

describe("groupLabels", () => {
  it("gives points close together one label naming each of them, and keeps the rest apart", () => {
    const groups = groupLabels([
      { name: "Hybrid", x: 0.31, y: 0.46 },
      { name: "Vector", x: 0.3, y: 0.48 },
      { name: "Keyword", x: 0.04, y: 0.41 },
    ], { x: 0.12, y: 0.08 });
    expect(groups).toEqual([
      { names: ["Keyword"], x: 0.04, y: 0.41 },
      { names: ["Vector", "Hybrid"], x: 0.3, y: 0.48 },
    ]);
  });
});
