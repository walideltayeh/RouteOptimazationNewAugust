import { describe, it, expect } from "vitest";
import { parsePoint, parseBaseRows, cleanRouteEnds, describeEnds, repsNamed, samePoint, formatPoint, type RouteEndsSetting } from "../shared/route-ends";
import { legMinutes, accessFromLegs, accessMinutesFor, accessMinutesAt, accessByOutlet, assignMinCost, assignEnds, checkRouteEnds, anchorsOf } from "../server/route-ends";
import { dayMinutes, DEFAULT_WORKDAY } from "../server/rtm";

const BEIRUT = { lat: 33.8938, lng: 35.5018 };
const TRIPOLI = { lat: 34.4367, lng: 35.8497 };
const SAIDA = { lat: 33.5571, lng: 35.3729 };

describe("a point as a planner types or pastes it", () => {
  it("reads decimal coordinates however they are separated", () => {
    for (const text of ["33.8938, 35.5018", "33.8938 35.5018", "(33.8938; 35.5018)", "33,8938; 35,5018", "33,8938 35,5018", "33,8938, 35,5018", "lat 33.8938 lng 35.5018", "lat: 33.8938, lng: 35.5018"]) {
      expect(parsePoint(text), text).toEqual(BEIRUT);
    }
  });

  it("reads compass letters, degrees-minutes-seconds and longitude-first labels", () => {
    expect(parsePoint("33.8938 N, 35.5018 E")).toEqual(BEIRUT);
    expect(parsePoint("N33.8938 E35.5018")).toEqual(BEIRUT);
    expect(parsePoint("35.5018 E, 33.8938 N")).toEqual(BEIRUT);
    expect(parsePoint("lng: 35.5018, lat: 33.8938")).toEqual(BEIRUT);
    expect(parsePoint("33°53.628'N 35°30.108'E")).toEqual(BEIRUT);
    const dms = parsePoint(`33°53'37.7"N 35°30'06.5"E`)!;
    expect(dms.lat).toBeCloseTo(33.89381, 4);
    expect(dms.lng).toBeCloseTo(35.50181, 4);
    // South and west are negative.
    expect(parsePoint("33.9249° S, 18.4241° E")).toEqual({ lat: -33.9249, lng: 18.4241 });
    expect(parsePoint("Latitude: -33.92, Longitude: 18.42")).toEqual({ lat: -33.92, lng: 18.42 });
    // A first number that cannot be a latitude is the longitude.
    expect(parsePoint("133.2, 35.5")).toEqual({ lat: 35.5, lng: 133.2 });
  });

  it("reads the coordinates a map link carries, the pin before the middle of the view", () => {
    expect(parsePoint("https://www.google.com/maps/place/Beirut/@33.8892,35.4692,13z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d33.8938!4d35.5018")).toEqual(BEIRUT);
    expect(parsePoint("https://www.google.com/maps/@33.8938,35.5018,13z")).toEqual(BEIRUT);
    expect(parsePoint("https://maps.google.com/?q=33.8938,35.5018")).toEqual(BEIRUT);
    expect(parsePoint("https://www.google.com/maps/search/?api=1&query=33.8938%2C35.5018")).toEqual(BEIRUT);
    expect(parsePoint("https://maps.apple.com/?ll=33.8938,35.5018&z=12")).toEqual(BEIRUT);
    expect(parsePoint("https://www.openstreetmap.org/#map=14/33.8938/35.5018")).toEqual(BEIRUT);
    expect(parsePoint("https://www.bing.com/maps?cp=33.8938~35.5018&lvl=12")).toEqual(BEIRUT);
    expect(parsePoint("geo:33.8938,35.5018")).toEqual(BEIRUT);
  });

  it("says no rather than guess", () => {
    for (const text of ["", "12 Main Street, Beirut", "Warehouse 5", "https://maps.app.goo.gl/abcd1234", "0, 0", "95, 200", "33.8938", "1 2 3", "33 N 35 N", "see 33°N 35°E"]) {
      expect(parsePoint(text), text).toBeNull();
    }
  });

  it("keeps a point to about a metre, which is what the screen shows", () => {
    const p = parsePoint("33.89379134, 35.50177671")!;
    expect(p).toEqual({ lat: 33.89379, lng: 35.50178 });
    expect(parsePoint(formatPoint(p))).toEqual(p);
    expect(samePoint(p, { lat: 33.893794, lng: 35.501776 })).toBe(true);
    expect(samePoint(p, TRIPOLI)).toBe(false);
  });
});

describe("a list of reps and depots pasted from a spreadsheet", () => {
  it("reads names, start points, end points and how many reps start there", () => {
    const text = [
      "Name\tLat\tLng",
      "Ahmad\t33.8938\t35.5018",
      "Rima\t33.90\t35.48\t33.89\t35.50",
      "Tripoli depot\t34.4367\t35.8497\t3",
      "Zahle, 33.8463, 35.9020",
      "Saida; 33,5571; 35,3729; 2",
      "Jounieh depot, https://maps.google.com/?q=33.9808,35.6178",
      "Bad row, hello",
      "One cell\t33.56, 35.37\t33.57, 35.38",
    ].join("\n");
    const { bases, rejected } = parseBaseRows(text, "start");
    expect(bases.map(b => b.label)).toEqual(["Ahmad", "Rima", "Tripoli depot", "Zahle", "Saida", "Jounieh depot", "One cell"]);
    expect(bases[0]).toEqual({ label: "Ahmad", start: BEIRUT, end: BEIRUT, reps: 1 });
    expect(bases[1].end).toEqual({ lat: 33.89, lng: 35.5 });
    expect(bases[2]).toMatchObject({ start: TRIPOLI, end: TRIPOLI, reps: 3 });
    expect(bases[4]).toMatchObject({ start: SAIDA, reps: 2 });
    expect(bases[5].start).toEqual({ lat: 33.9808, lng: 35.6178 });
    expect(bases[6]).toMatchObject({ start: { lat: 33.56, lng: 35.37 }, end: { lat: 33.57, lng: 35.38 } });
    // The heading is not an error; the row with no numbers is.
    expect(rejected).toEqual([{ line: 8, text: "Bad row, hello" }]);
  });

  it("leaves the end open when the planner says days end at the last call", () => {
    const { bases } = parseBaseRows("Ahmad, 33.8938, 35.5018", "open");
    expect(bases[0]).toEqual({ label: "Ahmad", start: BEIRUT, end: null, reps: 1 });
  });
});

describe("the setting as the app keeps it", () => {
  it("reads an empty or broken answer as nothing fixed", () => {
    expect(cleanRouteEnds(null)).toEqual({ mode: "none" });
    expect(cleanRouteEnds({ mode: "shared" })).toEqual({ mode: "none" });
    expect(cleanRouteEnds({ mode: "shared", shared: { start: { lat: 999, lng: 0 } } })).toEqual({ mode: "none" });
    expect(cleanRouteEnds({ mode: "perRep", bases: [{ start: null, end: null }, "x"] })).toEqual({ mode: "none" });
    expect(cleanRouteEnds({ mode: "something" })).toEqual({ mode: "none" });
  });

  it("keeps valid points, trims names and holds the rep count in range", () => {
    const s = cleanRouteEnds({ mode: "perRep", bases: [
      { label: "  Tripoli depot  ", start: { ...TRIPOLI, extra: 1 }, end: null, reps: 3.7 },
      { start: BEIRUT, end: SAIDA, reps: 100000 },
      { start: { lat: "x" }, end: null },
    ] });
    expect(s).toEqual({ mode: "perRep", bases: [
      { label: "Tripoli depot", start: TRIPOLI, end: null, reps: 3 },
      { start: BEIRUT, end: SAIDA, reps: 200 },
    ] });
    expect(repsNamed(s)).toBe(203);
    expect(repsNamed({ mode: "shared", shared: { start: BEIRUT, end: null } })).toBe(Infinity);
    expect(repsNamed({ mode: "none" })).toBe(0);
  });

  it("describes a rep's day in a line", () => {
    expect(describeEnds(null)).toBe("Start at the first call, finish at the last");
    expect(describeEnds({ start: { ...BEIRUT, label: "Main depot" }, end: { ...BEIRUT } })).toBe("Start and finish at Main depot");
    expect(describeEnds({ label: "Rami", start: TRIPOLI, end: null })).toBe("Start at Rami, finish at the last call");
    expect(describeEnds({ start: null, end: SAIDA })).toBe("Start at the first call, finish at 33.55710, 35.37290");
  });
});

describe("what the drive from a fixed point costs", () => {
  it("is town speed for the first kilometres and open road beyond", () => {
    const wd = DEFAULT_WORKDAY;
    expect(legMinutes(0, true)).toBe(0);
    expect(legMinutes(2.5, true)).toBeCloseTo((2.5 / wd.speedKmh) * 60, 6);       // 6 minutes across town
    expect(legMinutes(45, true)).toBeCloseTo(12 + (40 / 50) * 60, 6);             // an hour from the next city
    // Straight-line kilometres are stretched to road kilometres first.
    expect(legMinutes(10, false)).toBeCloseTo(legMinutes(10 * wd.detourFactor, true), 6);
    expect(legMinutes(20, true)).toBeGreaterThan(legMinutes(10, true));
  });

  it("replaces the flat commute side by side", () => {
    const wd = DEFAULT_WORKDAY;
    const flat = dayMinutes(300, 10).total;
    expect(flat).toBe(300 + (13 / 25) * 60 + wd.commuteMinutes + wd.breakMinutes);
    // Nothing fixed is the day as it always was.
    expect(dayMinutes(300, 10, wd, undefined, undefined, null).total).toBe(flat);
    expect(dayMinutes(300, 10, wd, undefined, undefined, { startMinutes: null, endMinutes: null }).total).toBe(flat);
    // A fixed start: its real drive, and half the allowance still stands for the way home.
    const startOnly = dayMinutes(300, 10, wd, undefined, undefined, { startMinutes: 35, endMinutes: null });
    expect(startOnly.total).toBeCloseTo(flat - wd.commuteMinutes + 35 + wd.commuteMinutes / 2, 6);
    expect(startOnly.access).toBe(35);
    // Both fixed: no allowance at all, and the legs count as driving.
    const both = dayMinutes(300, 10, wd, undefined, undefined, { startMinutes: 35, endMinutes: 50 });
    expect(both.total).toBeCloseTo(flat - wd.commuteMinutes + 85, 6);
    expect(both.drive).toBeCloseTo(both.between + 85, 6);
  });

  it("uses the road server's own minutes for a leg when it has them", () => {
    const wd = DEFAULT_WORKDAY;
    const a = accessFromLegs(12, null, true, wd, { start: 10 });
    expect(a).toEqual({ startMinutes: 10 * wd.roadTimeFactor, endMinutes: null });
    const b = accessFromLegs(12, 8, true, wd);
    expect(b.startMinutes).toBeCloseTo(legMinutes(12, true), 6);
    expect(b.endMinutes).toBeCloseTo(legMinutes(8, true), 6);
  });

  it("is the flat allowance when nothing is fixed, the real drive from the points when they are", () => {
    const wd = DEFAULT_WORKDAY;
    expect(accessMinutesAt({ mode: "none" }, 33.9, 35.5)).toBe(wd.commuteMinutes);
    expect(accessMinutesFor(null, 33.9, 35.5)).toBe(wd.commuteMinutes);
    const shared: RouteEndsSetting = { mode: "shared", shared: { start: BEIRUT, end: BEIRUT } };
    // At the depot's door the drive is nothing; in Tripoli, 65 km away, it is hours.
    expect(accessMinutesAt(shared, BEIRUT.lat, BEIRUT.lng)).toBeLessThan(1);
    expect(accessMinutesAt(shared, TRIPOLI.lat, TRIPOLI.lng)).toBeGreaterThan(150);
    // A start only: the real drive out, half the allowance back.
    const startOnly: RouteEndsSetting = { mode: "shared", shared: { start: BEIRUT, end: null } };
    expect(accessMinutesAt(startOnly, BEIRUT.lat, BEIRUT.lng)).toBeCloseTo(wd.commuteMinutes / 2, 0);
    // A list: the base that serves the spot best.
    const list: RouteEndsSetting = { mode: "perRep", bases: [{ start: BEIRUT, end: BEIRUT, reps: 2 }, { start: TRIPOLI, end: TRIPOLI, reps: 1 }] };
    expect(accessMinutesAt(list, TRIPOLI.lat, TRIPOLI.lng)).toBeLessThan(1);
    // Halfway between, far from both: with reps the list does not name, one of those does it at the allowance.
    const mid = { lat: 34.16, lng: 35.67 };
    expect(accessMinutesAt(list, mid.lat, mid.lng)).toBeGreaterThan(wd.commuteMinutes);
    expect(accessMinutesAt(list, mid.lat, mid.lng, wd, true)).toBe(wd.commuteMinutes);
  });
});

describe("the drive outlet by outlet, each base holding the reps it has", () => {
  // Forty outlets round Beirut, ten round Tripoli, all the same work.
  const outlets = [
    ...Array.from({ length: 40 }, (_, i) => ({ latitude: BEIRUT.lat + 0.002 * (i % 8), longitude: BEIRUT.lng + 0.002 * Math.floor(i / 8) })),
    ...Array.from({ length: 10 }, (_, i) => ({ latitude: TRIPOLI.lat + 0.002 * i, longitude: TRIPOLI.lng })),
  ];
  const work = outlets.map(() => 100);

  it("is the flat allowance with nothing fixed and the plain drive with one shared point", () => {
    expect(accessByOutlet({ mode: "none" }, outlets, work)).toEqual(outlets.map(() => DEFAULT_WORKDAY.commuteMinutes));
    const shared: RouteEndsSetting = { mode: "shared", shared: { start: BEIRUT, end: BEIRUT } };
    const a = accessByOutlet(shared, outlets, work);
    expect(a[0]).toBeLessThan(1);
    expect(a[45]).toBeGreaterThan(150);
  });

  it("serves each outlet from its nearest base when the bases have the reps for it", () => {
    const fits: RouteEndsSetting = { mode: "perRep", bases: [{ start: BEIRUT, end: BEIRUT, reps: 4 }, { start: TRIPOLI, end: TRIPOLI, reps: 1 }] };
    const a = accessByOutlet(fits, outlets, work);
    expect(Math.max(...a)).toBeLessThan(15);
  });

  it("sends the overflow of a short-handed base to the reps of another", () => {
    // One rep in Beirut and four in Tripoli: Beirut's rep can take a fifth of the work, ten outlets.
    const short: RouteEndsSetting = { mode: "perRep", bases: [{ start: BEIRUT, end: BEIRUT, reps: 1 }, { start: TRIPOLI, end: TRIPOLI, reps: 4 }] };
    const a = accessByOutlet(short, outlets, work);
    const fromBeirut = a.slice(0, 40).filter(m => m < 15).length;
    expect(fromBeirut).toBe(10);
    expect(a.slice(0, 40).filter(m => m > 150).length).toBe(30);
    expect(Math.max(...a.slice(40))).toBeLessThan(15);
  });

  it("gives the overflow to reps the list does not name, at the flat allowance", () => {
    // A team of five with one rep listed: the other four have no fixed point.
    const one: RouteEndsSetting = { mode: "perRep", bases: [{ start: BEIRUT, end: BEIRUT, reps: 1 }] };
    const a = accessByOutlet(one, outlets, work, 5);
    expect(a.filter(m => m < 15).length).toBe(10);
    expect(a.filter(m => m === DEFAULT_WORKDAY.commuteMinutes).length).toBe(40);
    // And Tripoli is never driven from Beirut while an unfixed rep can do it.
    expect(Math.max(...a.slice(40))).toBe(DEFAULT_WORKDAY.commuteMinutes);
  });
});

describe("which rep gets which territory", () => {
  it("finds the cheapest one-to-one assignment", () => {
    const cost = [[4, 1, 3], [2, 0, 5], [3, 2, 2]];
    const got = assignMinCost(cost);
    expect(got).toEqual([1, 0, 2]);
    // Against every permutation, on a few random rectangles.
    let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const perms = (n: number, m: number): number[][] => (n === 0 ? [[]] : perms(n - 1, m).flatMap(p => Array.from({ length: m }, (_, j) => j).filter(j => !p.includes(j)).map(j => [...p, j])));
    for (let t = 0; t < 20; t++) {
      const n = 1 + Math.floor(rnd() * 4), m = n + Math.floor(rnd() * 3);
      const c = Array.from({ length: n }, () => Array.from({ length: m }, () => Math.round(rnd() * 100)));
      const total = (p: number[]) => p.reduce((s, j, i) => s + c[i][j], 0);
      const best = Math.min(...perms(n, m).map(total));
      const a = assignMinCost(c);
      expect(new Set(a).size).toBe(n);
      expect(total(a)).toBe(best);
    }
  });

  const around = (p: { lat: number; lng: number }) => Array.from({ length: 12 }, (_, i) => ({ latitude: p.lat + 0.003 * (i % 4), longitude: p.lng + 0.003 * Math.floor(i / 4) }));
  const territories = [around(SAIDA), around(TRIPOLI), around(BEIRUT)];

  it("gives the whole team a shared start and end", () => {
    const shared: RouteEndsSetting = { mode: "shared", shared: { start: BEIRUT, end: BEIRUT, label: "Main depot" } };
    const a = assignEnds(shared, territories);
    expect(a.ends.every(e => e?.label === "Main depot" && samePoint(e.start, BEIRUT))).toBe(true);
    expect(a).toMatchObject({ unfixed: 0, unused: 0 });
    expect(assignEnds({ mode: "none" }, territories)).toEqual({ ends: [null, null, null], unfixed: 3, unused: 0 });
  });

  it("seats each listed rep at the territory nearest their start point", () => {
    const list: RouteEndsSetting = { mode: "perRep", bases: [
      { label: "Rami", start: TRIPOLI, end: TRIPOLI, reps: 1 }, { label: "Maya", start: BEIRUT, end: BEIRUT, reps: 1 }, { label: "Omar", start: SAIDA, end: null, reps: 1 },
    ] };
    const a = assignEnds(list, territories);
    expect(a.ends.map(e => e?.label)).toEqual(["Omar", "Rami", "Maya"]);
    expect(a).toMatchObject({ unfixed: 0, unused: 0 });
  });

  it("leaves the rest of a larger team unfixed, and the worst-placed seats of a longer list empty", () => {
    const one: RouteEndsSetting = { mode: "perRep", bases: [{ label: "Rami", start: TRIPOLI, end: TRIPOLI, reps: 1 }] };
    const few = assignEnds(one, territories);
    expect(few.ends.map(e => e?.label ?? null)).toEqual([null, "Rami", null]);
    expect(few).toMatchObject({ unfixed: 2, unused: 0 });
    const many: RouteEndsSetting = { mode: "perRep", bases: [{ label: "Beirut depot", start: BEIRUT, end: BEIRUT, reps: 3 }, { label: "Tripoli depot", start: TRIPOLI, end: TRIPOLI, reps: 2 }] };
    const more = assignEnds(many, territories);
    // Tripoli's territory goes to a Tripoli rep; the two southern ones to Beirut reps; one seat of each depot is left over.
    expect(more.ends.map(e => e?.label)).toEqual(["Beirut depot", "Tripoli depot", "Beirut depot"]);
    expect(more).toMatchObject({ unfixed: 0, unused: 2 });
  });
});

describe("a point held against the outlets it is for", () => {
  const outlets = Array.from({ length: 30 }, (_, i) => ({ latitude: BEIRUT.lat + 0.004 * (i % 6), longitude: BEIRUT.lng + 0.004 * Math.floor(i / 6) }));

  it("passes a point among the outlets, and warns about one a long drive away", () => {
    expect(checkRouteEnds({ mode: "shared", shared: { start: BEIRUT, end: BEIRUT } }, outlets)).toMatchObject({ problems: [], warnings: [] });
    const far = checkRouteEnds({ mode: "shared", shared: { start: TRIPOLI, end: null } }, outlets);
    expect(far.problems).toEqual([]);
    expect(far.warnings[0]).toMatch(/The start point is 6\d km from the nearest outlet/);
  });

  it("refuses a point that cannot be this market", () => {
    const london = checkRouteEnds({ mode: "shared", shared: { start: { lat: 51.5074, lng: -0.1278 }, end: null } }, outlets);
    expect(london.problems[0]).toMatch(/is 3,4\d\d km from the nearest outlet/);
    const row = checkRouteEnds({ mode: "perRep", bases: [{ label: "Rami", start: BEIRUT, end: { lat: 10, lng: 10 }, reps: 1 }] }, outlets);
    expect(row.problems[0]).toMatch(/^The end point of Rami/);
  });

  it("turns round a point typed longitude first, and says so", () => {
    const swapped = checkRouteEnds({ mode: "shared", shared: { start: { lat: BEIRUT.lng, lng: BEIRUT.lat }, end: { lat: BEIRUT.lng, lng: BEIRUT.lat } } }, outlets);
    expect(swapped.problems).toEqual([]);
    expect(swapped.setting.shared?.start).toMatchObject(BEIRUT);
    expect(swapped.setting.shared?.end).toMatchObject(BEIRUT);
    expect(swapped.warnings).toHaveLength(1);
    expect(swapped.warnings[0]).toMatch(/read as longitude, latitude and turned round/);
  });

  it("has nothing to say with no setting or no outlets", () => {
    expect(checkRouteEnds({ mode: "none" }, outlets)).toEqual({ setting: { mode: "none" }, problems: [], warnings: [] });
    expect(checkRouteEnds({ mode: "shared", shared: { start: { lat: 51.5, lng: -0.12 }, end: null } }, []).problems).toEqual([]);
  });

  it("hands the stop order its anchors", () => {
    expect(anchorsOf(null)).toBeNull();
    expect(anchorsOf({ start: null, end: null })).toBeNull();
    expect(anchorsOf({ start: BEIRUT, end: null })).toEqual({ start: { latitude: BEIRUT.lat, longitude: BEIRUT.lng }, end: null });
  });
});
