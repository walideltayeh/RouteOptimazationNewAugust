import { describe, it, expect } from "vitest";
import { chooseHeadcount, classifyChannel, callMinutesFor, guessWorkingWeek, dayMinutes, kthNeighbourKm, legMinutes, travelPerVisit, travelFactorAt, DEFAULT_WORKDAY, CHANNEL_CALL_MINUTES } from "../server/rtm";
import { scorePlan, overlapShare } from "../server/scorecard";

describe("headcount", () => {
  it("aims for the middle of the band when several team sizes fit", () => {
    // 4,058 monthly visits on a 26-day cycle at 20-25 a day: 7 or 8 reps fit; 7 is nearest 22.5.
    const h = chooseHeadcount(4058, 26, 20, 25);
    expect(h.reps).toBe(7);
    expect(h.fits).toBe(true);
    expect(h.visitsPerDay).toBeCloseTo(22.3, 1);
  });
  it("takes one rep at 30.3 a day over two at 15.2 when nothing fits 25-30", () => {
    const h = chooseHeadcount(728, 24, 25, 30);
    expect(h.reps).toBe(1);
    expect(h.fits).toBe(false);
    expect(h.reason).toMatch(/nearest/);
    expect(h.options.map(o => o.reps)).toContain(2);
  });
  it("prefers a slightly light day to an overloaded one at equal distance", () => {
    // 2,300 visits, 24 days, 25-30: 3 reps = 31.9 (6% over), 4 reps = 24.0 (4% under).
    expect(chooseHeadcount(2300, 24, 25, 30).reps).toBe(4);
  });
  it("does not say one rep fits the band when the list is too small to fill a rep's days", () => {
    // 60 outlets, 76 visits a month over 24 days: 3.2 a day against a floor of 13.
    const h = chooseHeadcount(76, 24, 13, 15);
    expect(h.reps).toBe(1);
    expect(h.fits).toBe(false);
    expect(h.reason).toMatch(/not enough work/);
    expect(h.reason).not.toMatch(/keeps every day inside/);
  });
});

describe("channels and call time", () => {
  it("recognises channels in English and Arabic", () => {
    expect(classifyChannel("Super Market")).toBe("supermarket");
    expect(classifyChannel("سوبر ماركت")).toBe("supermarket");
    expect(classifyChannel("Retailer -مفرد")).toBe("grocery");
    expect(classifyChannel("GROCERY")).toBe("grocery");
    expect(classifyChannel("KIOSK")).toBe("kiosk");
    expect(classifyChannel("كشك")).toBe("kiosk");
    expect(classifyChannel("Wholesale - جملة")).toBe("wholesale");
    expect(classifyChannel("Mini Market")).toBe("minimarket");
    expect(classifyChannel("Petrol Station")).toBe("petrol");
    expect(classifyChannel("")).toBeNull();
    expect(classifyChannel("Something else")).toBe("other");
  });
  it("uses the outlet's own call time, else its channel's, else the fallback", () => {
    expect(callMinutesFor({ timePerVisit: 22, channel: "KIOSK" })).toBe(22);
    expect(callMinutesFor({ timePerVisit: 30, channel: "KIOSK" }, 15, false)).toBe(CHANNEL_CALL_MINUTES.kiosk);
    expect(callMinutesFor({ timePerVisit: 30, channel: null }, 15, false)).toBe(15);
  });
});

describe("working week", () => {
  it("reads the market's usual week from where the outlets are", () => {
    expect(guessWorkingWeek(33.51, 36.29)).toMatchObject({ country: "Syria", label: "Sat-Thu" });
    expect(guessWorkingWeek(33.33, 44.39)).toMatchObject({ country: "Iraq", label: "Sat-Thu" });
    expect(guessWorkingWeek(33.89, 35.50)).toMatchObject({ country: "Lebanon", label: "Mon-Sat" });   // Beirut
    expect(guessWorkingWeek(34.43, 35.84)).toMatchObject({ country: "Lebanon" });                      // Tripoli
    expect(guessWorkingWeek(34.01, 36.21)).toMatchObject({ country: "Lebanon" });                      // Baalbek
    expect(guessWorkingWeek(33.72, 36.10)).toMatchObject({ country: "Syria" });                        // Zabadani
    expect(guessWorkingWeek(48.85, 2.35)).toMatchObject({ country: null, label: "Mon-Sat" });
  });
});

describe("workday minutes", () => {
  it("adds calls, driving, commute and breaks", () => {
    // 25 calls of 12 min, 8 km straight -> 10.4 road km at 25 km/h = 25 min driving.
    const t = dayMinutes(300, 8);
    expect(t.drive).toBeCloseTo(24.96, 1);
    expect(t.total).toBeCloseTo(300 + 24.96 + 40 + 30, 1);
  });
  it("measures local density by the k-th nearest neighbour", () => {
    const pts = Array.from({ length: 100 }, (_, i) => ({ latitude: 33.5 + (i % 10) * 0.001, longitude: 36.3 + Math.floor(i / 10) * 0.001 }));
    const d = kthNeighbourKm(pts, 1);
    // A 10 x 10 grid at ~100 m spacing: every nearest neighbour is ~0.09-0.11 km away.
    for (const x of d) { expect(x).toBeGreaterThan(0.08); expect(x).toBeLessThan(0.12); }
    const lone = kthNeighbourKm([...pts, { latitude: 33.6, longitude: 36.3 }], 1);
    expect(lone[100]).toBeGreaterThan(9);
  });
});

describe("driving, leg by leg", () => {
  it("times a hop across town at town speed and the road between towns at open-road speed", () => {
    // 3 km in a straight line is 3.9 km by road at 25 km/h.
    expect(legMinutes(3, false)).toBeCloseTo(9.4, 1);
    // 30 km: the first 5 road-km at 25 km/h, the other 34 at 50 km/h - not the hour and a half town speed makes of it.
    expect(legMinutes(30, false)).toBeCloseTo(12 + 40.8, 1);
    expect(legMinutes(30, false)).toBeLessThan((30 * 1.3 / 25) * 60 * 0.6);
    // Road kilometres are taken as they are.
    expect(legMinutes(5, true)).toBeCloseTo(12, 5);
  });

  it("times a day on its own legs when it has them", () => {
    // Twenty calls 300 m apart in one town, then one drive of 30 km to the next.
    const legs = [...Array.from({ length: 19 }, () => 0.3), 30];
    const km = legs.reduce((a, b) => a + b, 0);
    const flat = dayMinutes(300, km), byLeg = dayMinutes(300, km, undefined, undefined, undefined, null, legs);
    expect(flat.between).toBeCloseTo((km * 1.3 / 25) * 60, 5);
    expect(byLeg.between).toBeCloseTo(19 * legMinutes(0.3, false) + legMinutes(30, false), 5);
    expect(byLeg.between).toBeLessThan(flat.between - 40);
    // In town the two agree: nothing there is open road.
    const town = Array.from({ length: 20 }, () => 0.3);
    expect(dayMinutes(300, 6, undefined, undefined, undefined, null, town).total).toBeCloseTo(dayMinutes(300, 6).total, 5);
    // A road server's own time still wins.
    expect(dayMinutes(300, km, undefined, 40, 30, null, legs).between).toBeCloseTo(30 * 1.6, 5);
  });
});

describe("the drive a visit costs, before any route exists", () => {
  // Outlets on a grid, `step` km apart, around 30N 40E.
  const grid = (n: number, step: number, vf: (i: number) => number) => {
    const side = Math.ceil(Math.sqrt(n));
    return Array.from({ length: n }, (_, i) => ({ latitude: 30 + (Math.floor(i / side) * step) / 111, longitude: 40 + ((i % side) * step) / 96.3, visitFrequency: vf(i) }));
  };

  it("is the distance to a neighbour visited the same week", () => {
    const t = travelPerVisit(grid(400, 0.5, () => 2));
    const mid = t.km[210];
    expect(mid).toBeGreaterThan(0.45);
    expect(mid).toBeLessThan(0.55);
    expect(t.minutes[210]).toBeCloseTo(legMinutes(mid, false), 5);
    // Twice as far apart, twice the drive.
    expect(travelPerVisit(grid(400, 1.0, () => 2)).km[210]).toBeCloseTo(2 * mid, 1);
  });

  it("counts a weekly outlet's extra visits among the outlets that are also visited then", () => {
    // One outlet in four is weekly, the rest monthly: on three weeks of four the weekly ones are visited alone, and they are 1 km apart, not 500 m.
    const side = 20, mixed = grid(400, 0.5, i => ((Math.floor(i / side) % 2 === 0 && (i % side) % 2 === 0) ? 4 : 1));
    const t = travelPerVisit(mixed);
    const weekly = 210 - (210 % side % 2) - (Math.floor(210 / side) % 2) * side, monthly = weekly + 1;
    expect(mixed[weekly].visitFrequency).toBe(4);
    expect(mixed[monthly].visitFrequency).toBe(1);
    expect(t.km[monthly]).toBeGreaterThan(0.45);
    expect(t.km[monthly]).toBeLessThan(0.55);
    // (0.5 + 1 + 1 + 1) / 4
    expect(t.km[weekly]).toBeGreaterThan(0.8);
    expect(t.km[weekly]).toBeLessThan(0.95);
    // The same outlets all monthly: every visit is among all of them.
    expect(travelPerVisit(mixed.map(o => ({ ...o, visitFrequency: 1 }))).km[weekly]).toBeLessThan(0.55);
  });

  it("counts driving as a road server measured it, by length of drive", () => {
    // A road server found that hops up to 600 m cost 2.5 times the estimate (one-way streets) and longer drives 1.2 times.
    const wd = { ...DEFAULT_WORKDAY, travelFactors: [{ km: 0.6, factor: 2.5 }, { km: Infinity, factor: 1.2 }] };
    expect(travelFactorAt(0.5, wd)).toBe(2.5);
    expect(travelFactorAt(3, wd)).toBe(1.2);
    expect(travelFactorAt(3, DEFAULT_WORKDAY)).toBe(1);
    const near = grid(400, 0.5, () => 2), far = grid(400, 2, () => 2);
    // 500 m apart: every drive is a short hop. 2 km apart: every drive is a longer one. Kilometres are what they were.
    expect(travelPerVisit(near, 4, wd).minutes[210]).toBeCloseTo(2.5 * travelPerVisit(near).minutes[210], 6);
    expect(travelPerVisit(far, 4, wd).minutes[210]).toBeCloseTo(1.2 * travelPerVisit(far).minutes[210], 6);
    expect(travelPerVisit(near, 4, wd).km[210]).toBeCloseTo(travelPerVisit(near).km[210], 9);
  });

  it("times a village an hour from the next at open-road speed, and does not let one stray outlet count without limit", () => {
    // Two villages of five outlets, 25 km apart: within a village the drive is short.
    const village = (lat: number) => Array.from({ length: 5 }, (_, i) => ({ latitude: lat + i * 0.001, longitude: 40, visitFrequency: 2 }));
    const far = { latitude: 33, longitude: 40, visitFrequency: 2 };       // 300 km from everything
    const t = travelPerVisit([...village(30), ...village(30.225), far]);
    expect(t.km[2]).toBeLessThan(0.3);
    expect(t.km[10]).toBe(40);
    expect(t.minutes[10]).toBeCloseTo(legMinutes(40, false), 5);
    expect(travelPerVisit([]).km).toEqual([]);
    expect(travelPerVisit([far]).km).toEqual([0]);
  });
});

describe("scorecard", () => {
  const outlet = (id: string, lat: number, lng: number, extra: Record<string, unknown> = {}) => ({ id, name: id, latitude: lat, longitude: lng, visitFrequency: 2, timePerVisit: 12, channel: null, territory: null, geoStatus: null, repId: "r1", ...extra });
  // Two reps, each with two compact routes side by side: a clean plan.
  const block = (p: string, lat: number, lng: number) => Array.from({ length: 25 }, (_, i) => outlet(`${p}${i}`, lat + (i % 5) * 0.002, lng + Math.floor(i / 5) * 0.002));
  const a1 = block("a", 33.50, 36.30), a2 = block("b", 33.50, 36.32), b1 = block("c", 33.53, 36.30), b2 = block("d", 33.53, 36.32);
  const outlets = [...a1, ...a2, ...b1, ...b2];
  const cell = (repId: string, week: number, day: number, g: typeof a1) => ({ repId, week, dayOfWeek: day, outletIds: g.map(o => o.id), routeOrder: g.map(o => o.id) });
  const clean = [cell("r1", 1, 1, a1), cell("r1", 1, 2, a2), cell("r2", 1, 1, b1), cell("r2", 1, 2, b2)];
  const base = { outlets, reps: [{ id: "r1", name: "Rep 1" }, { id: "r2", name: "Rep 2" }], band: { min: 20, max: 30 }, maxHopKm: 4, callTimeIsReal: true };

  it("counts the drive from a fixed start point and back in the day and says so", () => {
    const plain = scorePlan({ ...base, schedules: clean });
    expect(plain.kpis.fixedEnds).toBeNull();
    expect(plain.checks.some(c => c.id === "ends")).toBe(false);
    expect(plain.perRep.every(r => r.fixedKmPerDay === null)).toBe(true);
    // Rep 1 starts and ends every day at a depot 6 km out, 14 minutes each way; Rep 2 has no fixed point.
    const fixed = { startKm: 6, endKm: 6, access: { startMinutes: 14, endMinutes: 14 } };
    const withDepot = clean.map(c => (c.repId === "r1" ? { ...c, fixed } : c));
    const s = scorePlan({ ...base, schedules: withDepot });
    expect(s.kpis.fixedEnds).toEqual({ reps: 1, kmPerDay: 12, minutesPerDay: 28, longestKm: 12 });
    const r1 = s.perRep.find(r => r.repId === "r1")!, was = plain.perRep.find(r => r.repId === "r1")!;
    expect(r1.fixedKmPerDay).toBe(12);
    expect(r1.kmPerDay).toBeCloseTo(was.kmPerDay + 12, 1);
    // 28 minutes of real driving in place of the 40-minute allowance.
    expect(r1.hoursPerDay).toBeCloseTo(was.hoursPerDay - 0.2, 1);
    expect(s.perRep.find(r => r.repId === "r2")).toEqual(plain.perRep.find(r => r.repId === "r2"));
    const check = s.checks.find(c => c.id === "ends")!;
    expect(check.status).toBe("pass");
    expect(check.title).toBe("1 of 2 reps start and end their day at the fixed points: 12 km and 28 minutes of an average day are the drive out and back.");
    // A depot two hours' driving a day away is flagged.
    const far = scorePlan({ ...base, schedules: clean.map(c => ({ ...c, fixed: { startKm: 45, endKm: 45, access: { startMinutes: 60, endMinutes: 60 } } })) });
    const heavy = far.checks.find(c => c.id === "ends")!;
    expect(heavy.status).toBe("warn");
    expect(heavy.title).toMatch(/^Every rep's day starts and ends at the fixed points: 90 km and 120 minutes/);
    expect(heavy.detail).toMatch(/25% of the shift/);
  });

  it("grades a clean, balanced, fully covered plan an A", () => {
    const s = scorePlan({ ...base, schedules: clean });
    expect(s.kpis.coveragePct).toBe(100);
    expect(s.kpis.routeOverlapPct).toBe(0);
    expect(s.kpis.territoryOverlapPct).toBe(0);
    expect(s.kpis.repBalancePct).toBe(0);
    expect(s.kpis.daysInBandPct).toBe(100);
    expect(s.grade).toBe("A");
    expect(s.checks.every(c => c.status === "pass")).toBe(true);
    expect(s.perRep.map(r => r.name)).toEqual(["Rep 1", "Rep 2"]);
    // 25 calls of 12 min = 5 h of calls; plus a short drive, commute and break.
    expect(s.kpis.callHoursPerDay).toBe(5);
  });

  it("marks interleaved routes, missing outlets and overloaded days", () => {
    // Rep 1's two routes take alternate outlets of both blocks: they cover the same ground.
    const both = [...a1, ...a2];
    const odd = both.filter((_, i) => i % 2 === 1), even = both.filter((_, i) => i % 2 === 0);
    const messy = [cell("r1", 1, 1, even), cell("r1", 1, 2, odd), cell("r2", 1, 1, b1)]; // b2 is never visited
    const s = scorePlan({ ...base, schedules: messy, outlets: outlets.map(o => ({ ...o, timePerVisit: 25 })) });
    expect(s.kpis.routeOverlapPct).toBeGreaterThan(30);
    expect(s.kpis.unplanned).toBe(25);
    expect(s.kpis.overloadedDays).toBeGreaterThan(0); // 25 calls x 25 min = 10.4 h
    expect(s.grade).not.toBe("A");
    const ids = s.checks.filter(c => c.status !== "pass").map(c => c.id);
    expect(ids).toEqual(expect.arrayContaining(["coverage", "overlap", "workday"]));
  });

  it("counts outlets held for review apart from unplanned ones", () => {
    const held = outlet("far", 41.84, 12.46, { geoStatus: "offset", territory: "Needs Review" });
    const s = scorePlan({ ...base, schedules: clean, outlets: [...outlets, held] });
    expect(s.kpis.heldForReview).toBe(1);
    expect(s.kpis.unplanned).toBe(0);
    expect(s.checks.find(c => c.id === "held")?.status).toBe("warn");
  });

  it("counts only the long drives a route does not need", () => {
    // Two villages 6 km apart on one route: one drive between them is the price of the route.
    const v1 = Array.from({ length: 4 }, (_, i) => outlet(`v${i}`, 33.50 + i * 0.001, 36.30));
    const v2 = Array.from({ length: 4 }, (_, i) => outlet(`w${i}`, 33.50 + i * 0.001, 36.365));
    const tidy = [...v1, ...v2];
    const zigzag = [v1[0], v2[0], v1[1], v2[1], v1[2], v2[2], v1[3], v2[3]];
    const one = (order: typeof v1) => scorePlan({ ...base, outlets: [...v1, ...v2], band: { min: 1, max: 30 }, schedules: [{ repId: "r1", week: 1, dayOfWeek: 1, outletIds: order.map(o => o.id), routeOrder: order.map(o => o.id) }] });
    const a = one(tidy), b = one(zigzag);
    expect(a.kpis.longHops).toBe(1);
    expect(a.kpis.avoidableLongHops).toBe(0);
    expect(a.checks.find(c => c.id === "hops")?.status).toBe("pass");
    expect(b.kpis.longHops).toBe(7);
    expect(b.kpis.avoidableLongHops).toBe(6);
    expect(b.checks.find(c => c.id === "hops")?.status).toBe("fail");
    expect(a.headline).toMatch(/^(Ready to roll out: )?1 rep, 8 outlets/);
  });

  it("measures overlap between groups by convex hulls", () => {
    const sq = (x: number, y: number): [number, number][] => [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1], [x + 0.5, y + 0.5]];
    expect(overlapShare([sq(0, 0), sq(2, 0)])).toBe(0);
    expect(overlapShare([sq(0, 0), [[0.4, 0.4], [0.6, 0.6], [0.5, 0.45]]])).toBeGreaterThan(0.3);
  });
});
