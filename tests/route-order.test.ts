import { describe, it, expect } from "vitest";
import { orderStops, relieveLongLegs } from "../server/route-order";

const km = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const length = (r: number[][]) => r.slice(1).reduce((s, x, i) => s + km(r[i], x), 0);
const longLegs = (r: number[][], hop: number) => r.slice(1).filter((x, i) => km(r[i], x) > hop).length;

describe("stop order: path ends and long legs", () => {
  it("starts at the far end instead of jumping back to it", () => {
    // Five stops a kilometre apart heading east, and one a kilometre west of
    // the first, visited last: a 6 km jump back that starting there avoids.
    const street = [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]];
    const route = [...street, [0, 0]];
    const out = relieveLongLegs(route, km, 4);
    expect(longLegs(route, 4)).toBe(1);
    expect(longLegs(out, 4)).toBe(0);
    expect(length(out)).toBeCloseTo(5, 6);
    expect([out[0], out[5]]).toContainEqual([0, 0]);
  });

  it("drives a little further to avoid one jump over the hop limit", () => {
    // The shortest order (10.8 km) has a 4.5 km leg; 0.65 km more has none.
    const shortest = [[0.8, 4.2], [2.3, 4.9], [6.8, 5.3], [5.9, 4], [5.5, 3.8], [5.4, 1.2]];
    const out = relieveLongLegs(shortest, km, 4);
    expect(longLegs(shortest, 4)).toBe(1);
    expect(longLegs(out, 4)).toBe(0);
    expect(length(out) - length(shortest)).toBeLessThan(0.7);
  });

  it("does not drive a lot further for it", () => {
    // Two villages 6 km apart: the gap has to be crossed once, and nothing is
    // gained by weaving between them.
    const route = [[0, 0], [0.5, 0], [1, 0], [7, 0], [7.5, 0], [8, 0]];
    const out = relieveLongLegs(route, km, 4);
    expect(longLegs(out, 4)).toBe(1);
    expect(length(out)).toBeCloseTo(8, 6);
  });

  it("leaves a path alone when it cannot be bettered, and never drops a stop", () => {
    const route = [[0, 0], [1, 0], [2, 0], [3, 0]];
    expect(relieveLongLegs(route, km, 4)).toBe(route);
    const scattered = Array.from({ length: 30 }, (_, i) => [(i * 37) % 11, (i * 53) % 7]);
    const out = relieveLongLegs(scattered, km, 2);
    expect(out).toHaveLength(30);
    expect(new Set(out.map(p => p.join(",")))).toEqual(new Set(scattered.map(p => p.join(","))));
    expect(longLegs(out, 2)).toBeLessThanOrEqual(longLegs(scattered, 2));
  });

  it("orders outlets end to end with the hop limit in force", () => {
    const flat = (lat1: number, lng1: number, lat2: number, lng2: number) => Math.hypot((lat1 - lat2) * 111, (lng1 - lng2) * 111);
    // A street of eight stops and one stop beyond its western end, listed last.
    const stops = [...Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, latitude: 0, longitude: (i + 1) * 0.009 })), { id: "west", latitude: 0, longitude: 0 }];
    const out = orderStops(stops, flat, 4);
    expect(out).toHaveLength(9);
    expect([out[0].id, out[8].id]).toContain("west");
    for (let i = 1; i < out.length; i++) expect(flat(out[i - 1].latitude, out[i - 1].longitude, out[i].latitude, out[i].longitude)).toBeLessThan(1.1);
  });
});

describe("stop order between a fixed start and end", () => {
  const flat = (lat1: number, lng1: number, lat2: number, lng2: number) => Math.hypot((lat1 - lat2) * 111, (lng1 - lng2) * 111);
  const at = (xKm: number, yKm: number) => ({ latitude: yKm / 111, longitude: xKm / 111 });
  const stop = (id: string, xKm: number, yKm: number) => ({ id, ...at(xKm, yKm) });
  const driven = (r: { latitude: number; longitude: number }[], start?: { latitude: number; longitude: number } | null, end?: { latitude: number; longitude: number } | null) => {
    let d = 0;
    if (start) d += flat(start.latitude, start.longitude, r[0].latitude, r[0].longitude);
    for (let i = 1; i < r.length; i++) d += flat(r[i - 1].latitude, r[i - 1].longitude, r[i].latitude, r[i].longitude);
    if (end) d += flat(r[r.length - 1].latitude, r[r.length - 1].longitude, end.latitude, end.longitude);
    return d;
  };
  // A street of six stops a kilometre apart, west to east.
  const street = Array.from({ length: 6 }, (_, i) => stop(`s${i}`, i, 0));

  it("starts at the end of the street the rep arrives from", () => {
    const fromEast = orderStops(street, flat, 4, { start: at(9, 0) });
    expect(fromEast.map(s => s.id)).toEqual(["s5", "s4", "s3", "s2", "s1", "s0"]);
    const fromWest = orderStops(street, flat, 4, { start: at(-3, 0) });
    expect(fromWest.map(s => s.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5"]);
  });

  it("finishes on the side the rep leaves by, with or without a fixed start", () => {
    const toWest = orderStops(street, flat, 4, { end: at(-3, 0) });
    expect(toWest[5].id).toBe("s0");
    const through = orderStops(street, flat, 4, { start: at(-3, 0), end: at(9, 0) });
    expect(through.map(s => s.id)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5"]);
  });

  it("makes a round trip from a depot a loop, not a line there and a drive back", () => {
    // Stops on a circle of 2 km round the middle, the depot 6 km south: out by one side, back by the other.
    const ring = Array.from({ length: 10 }, (_, i) => stop(`r${i}`, 2 * Math.cos((i * Math.PI) / 5), 2 * Math.sin((i * Math.PI) / 5)));
    const depot = at(0, -6);
    const out = orderStops(ring, flat, 4, { start: depot, end: depot });
    expect(new Set(out.map(s => s.id)).size).toBe(10);
    // First and last stops are the two nearest the depot, next to each other on the ring.
    const south = [...ring].sort((a, b) => a.latitude - b.latitude).slice(0, 3).map(s => s.id);
    expect(south).toContain(out[0].id);
    expect(south).toContain(out[9].id);
    // And nothing shorter exists: the ring once round, plus the drive out and back.
    const chord = flat(ring[0].latitude, ring[0].longitude, ring[1].latitude, ring[1].longitude);
    expect(driven(out, depot, depot)).toBeLessThan(9 * chord + 2 * 5.2 + 0.01);
  });

  it("is the shortest order on small days, whatever is fixed", () => {
    let seed = 5; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const perms = <T,>(a: T[]): T[][] => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])));
    let worst = 0;
    for (let t = 0; t < 60; t++) {
      const n = 2 + Math.floor(rnd() * 5);
      const stops = Array.from({ length: n }, (_, i) => stop(`o${i}`, rnd() * 8, rnd() * 8));
      const start = rnd() < 0.8 ? at(rnd() * 20 - 6, rnd() * 20 - 6) : null;
      const end = rnd() < 0.3 ? start : rnd() < 0.6 ? at(rnd() * 20 - 6, rnd() * 20 - 6) : null;
      if (!start && !end) continue;
      const got = orderStops(stops, flat, 0, { start, end });
      expect(new Set(got.map(s => s.id)).size).toBe(n);
      const best = Math.min(...perms(stops).map(p => driven(p, start, end)));
      worst = Math.max(worst, driven(got, start, end) / best - 1);
    }
    expect(worst).toBeLessThan(0.03);
  });

  it("does not count the drive out or back against the hop limit", () => {
    // A depot 30 km away: the two long legs are the way to work, and the street between them stays in order.
    const depot = at(-30, 0);
    const out = orderStops(street, flat, 4, { start: depot, end: depot });
    expect(["s0", "s5"]).toContain(out[0].id);
    for (let i = 1; i < out.length; i++) expect(flat(out[i - 1].latitude, out[i - 1].longitude, out[i].latitude, out[i].longitude)).toBeLessThan(5.1);
    // The same pass on its own: fixed ends decide which way a path runs.
    const d = (a: number[], b: number[]) => km(a, b);
    const line = [[3, 0], [2, 0], [1, 0], [0, 0]];
    expect(relieveLongLegs(line, d, 4, 0.5, first => km([-5, 0], first))).toEqual([[0, 0], [1, 0], [2, 0], [3, 0]]);
    expect(relieveLongLegs(line, d, 4, 0.5, undefined, last => km(last, [-5, 0]))).toBe(line);
    // Two stops are enough for the ends to matter; without them a pair is left alone.
    const pair = [[1, 0], [0, 0]];
    expect(relieveLongLegs(pair, d, 4, 0.5, first => km([-5, 0], first))).toEqual([[0, 0], [1, 0]]);
    expect(relieveLongLegs(pair, d, 4)).toBe(pair);
  });

  it("orders exactly as before when nothing is fixed", () => {
    const scattered = Array.from({ length: 24 }, (_, i) => stop(`p${i}`, (i * 37) % 11, (i * 53) % 7));
    const plain = orderStops(scattered, flat, 4).map(s => s.id);
    expect(orderStops(scattered, flat, 4, null).map(s => s.id)).toEqual(plain);
    expect(orderStops(scattered, flat, 4, { start: null, end: null }).map(s => s.id)).toEqual(plain);
    expect(orderStops([street[0]], flat, 4, { start: at(9, 9) })).toEqual([street[0]]);
  });
});
