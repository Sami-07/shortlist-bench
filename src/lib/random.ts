import { createHash } from "node:crypto";

export type Random = {
  next: () => number;
  int: (min: number, max: number) => number;
  chance: (probability: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
  weighted: <T>(entries: readonly (readonly [T, number])[]) => T;
};

// Every random choice draws from its own stream, keyed by the seed, the person, company or search,
// and the purpose. Adding people, companies or new kinds of facts therefore never shifts the
// choices already made for anything else.
export function randomFor(seed: number, ...key: (string | number)[]): Random {
  const hash = createHash("sha256").update(JSON.stringify([seed, ...key])).digest();
  let a = hash.readUInt32LE(0);
  let b = hash.readUInt32LE(4);
  let c = hash.readUInt32LE(8);
  let d = hash.readUInt32LE(12);
  // sfc32, the small fast generator from the PractRand test suite.
  const next = () => {
    a |= 0;
    b |= 0;
    c |= 0;
    d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(0, items.length - 1)];
    if (item === undefined) throw new Error("Cannot pick from an empty list");
    return item;
  };
  const weighted = <T>(entries: readonly (readonly [T, number])[]): T => {
    let roll = next() * entries.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [value, weight] of entries) {
      if (weight <= 0) continue;
      roll -= weight;
      if (roll < 0) return value;
    }
    const last = entries.findLast(([, weight]) => weight > 0);
    if (!last) throw new Error("Cannot pick from an empty list");
    return last[0];
  };
  return { next, int, chance: (probability) => next() < probability, pick, weighted };
}

export function shuffle<T>(random: Random, items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random.int(0, i);
    [items[i], items[j]] = [items[j], items[i]];
  }
}

export const zip = <T>(values: readonly T[], weights: number[]): [T, number][] => values.map((value, i) => [value, weights[i] ?? 0]);
