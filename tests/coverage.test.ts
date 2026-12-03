import { describe, it, expect } from "vitest";
import { planCoverage, type CoverageOutlet } from "../server/coverage";
import { placesNear, type Place } from "../server/places";
import { populationNear, type PopulationCell } from "../server/population";

// A town: outlets on a square lattice `stepKm` apart around a centre.
function town(prefix: string, lat: number, lng: number, n: number, stepKm = 0.08, extra: Partial<CoverageOutlet> = {}): CoverageOutlet[] {
  const side = Math.ceil(Math.sqrt(n)), out: CoverageOutlet[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / side) - side / 2, c = (i % side) - side / 2;
    out.push({ id: `${prefix}${i}`, latitude: lat + (r * stepKm) / 111, longitude: lng + (c * stepKm) / (111 * Math.cos((lat * Math.PI) / 180)), visitFrequency: 2, callMinutes: 15, ...extra });
  }
  return out;
}
// People on the ground around a spot: `people` spread over a 3 x 3 km square.
function crowd(lat: number, lng: number, people: number): PopulationCell[] {
  const out: PopulationCell[] = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) out.push({ lat: lat + dy / 111, lng: lng + dx / (111 * Math.cos((lat * Math.PI) / 180)), people: people / 9 });
  return out;
}
const place = (name: string, lat: number, lng: number, population = 0, kind = "P"): Place => ({ name, country: "XX", lat, lng, population, kind });
// One rep-day is 386 minutes here; a 15-minute outlet seen twice a cycle is about 30, so 300 outlets are about one rep of 24 days.
const A = { lat: 30.0, lng: 40.0 }, B = { lat: 30.0, lng: 40.6 }, C = { lat: 30.5, lng: 40.3 };

describe("coverage on a budget", () => {
  it("covers everything when the budget is enough", () => {
    const outlets = [...town("a", A.lat, A.lng, 300), ...town("b", B.lat, B.lng, 300)];
    const p = planCoverage({ outlets, places: [place("Alpha", A.lat, A.lng, 200000), place("Beta", B.lat, B.lng, 100000)], population: [...crowd(A.lat, A.lng, 200000), ...crowd(B.lat, B.lng, 100000)], budgetReps: 3, cycleDays: 24 });
    expect(p.mode).toBe("all");
    expect(p.areas.every(a => a.selected)).toBe(true);
    expect(p.covered.outlets).toBe(600);
    expect(p.minimumReps).toBe(2);
    expect(p.cities.map(c => c.name).sort()).toEqual(["Alpha", "Beta"]);
  });

  it("puts a short budget where the people are", () => {
    const outlets = [...town("a", A.lat, A.lng, 300), ...town("b", B.lat, B.lng, 300)];
    const places = [place("Alpha", A.lat, A.lng, 50000), place("Beta", B.lat, B.lng, 400000)];
    const p = planCoverage({ outlets, places, population: [...crowd(A.lat, A.lng, 50000), ...crowd(B.lat, B.lng, 400000)], budgetReps: 1, cycleDays: 24 });
    expect(p.mode).toBe("prioritise");
    expect(p.basis).toBe("population");
    expect(p.populationSource).toBe("grid");
    const beta = p.cities.find(c => c.name === "Beta")!, alpha = p.cities.find(c => c.name === "Alpha")!;
    expect(beta.outletsSelected).toBeGreaterThan(200);
    expect(alpha.outletsSelected).toBe(0);
    expect(beta.score).toBeGreaterThan(alpha.score);
    // Inside the budget: a rep-day is planned to 95% of the shift.
    expect(p.covered.repDays).toBeLessThanOrEqual(24 + 0.05);
    expect(p.covered.people).toBeGreaterThan(p.all.people * 0.5);
  });

  it("with the same people, prefers the town where outlets are close together", () => {
    // Beta's outlets are 1.4 km apart: a quarter of an hour of selling costs minutes of driving.
    const outlets = [...town("a", A.lat, A.lng, 250, 0.08), ...town("b", B.lat, B.lng, 250, 0.9)];
    const pop = [...crowd(A.lat, A.lng, 150000)];
    for (const o of town("x", B.lat, B.lng, 250, 0.9)) pop.push({ lat: o.latitude, lng: o.longitude, people: 600 });
    const p = planCoverage({ outlets, places: [place("Alpha", A.lat, A.lng, 150000), place("Beta", B.lat, B.lng, 150000)], population: pop, budgetReps: 1, cycleDays: 24 });
    const alpha = p.areas.filter(a => a.city === "Alpha"), beta = p.areas.filter(a => a.city === "Beta");
    expect(Math.min(...alpha.map(a => a.sellingShare))).toBeGreaterThan(Math.max(...beta.map(a => a.sellingShare)));
    expect(alpha.every(a => a.selected)).toBe(true);
    expect(p.cities[0].name).toBe("Alpha");
  });

  it("does not send a short budget to a shop or two a long drive out", () => {
    const outlets = [...town("a", A.lat, A.lng, 400), ...town("v", A.lat + 0.3, A.lng, 2)];
    const pop = [...crowd(A.lat, A.lng, 100000), ...crowd(A.lat + 0.3, A.lng, 90000)];
    const p = planCoverage({ outlets, places: [place("Alpha", A.lat, A.lng, 100000), place("Hill", A.lat + 0.3, A.lng, 90000)], population: pop, budgetReps: 1, cycleDays: 24 });
    const hill = p.areas.find(a => a.name === "Hill")!;
    expect(hill.kind).toBe("outlying");
    expect(hill.city).toBe("Alpha");
    expect(hill.awayKm).toBeGreaterThan(25);
    expect(hill.workedFrom).toBe("Alpha");
    expect(hill.accessMinutes).toBeGreaterThan(hill.callMinutes);
    expect(hill.selected).toBe(false);
    // One shop does not serve ninety thousand people: it is counted for four times the usual at most.
    expect(hill.people).toBeLessThan(20000);
    // With the budget for all of it, it is covered.
    const all = planCoverage({ outlets, places: [], population: pop, budgetReps: 3, cycleDays: 24 });
    expect(all.mode).toBe("all");
    expect(all.areas.every(a => a.selected)).toBe(true);
  });

  it("places whole reps, each based in a town, on a connected piece of it", () => {
    // Beta: 0.7 rep of work and many people. Alpha, 12 km away: two reps of work, fewer people each.
    const near = { lat: A.lat, lng: A.lng + 0.125 };
    const outlets = [...town("a", A.lat, A.lng, 560), ...town("b", near.lat, near.lng, 210)];
    const pop = [...crowd(A.lat, A.lng, 300000), ...crowd(near.lat, near.lng, 400000)];
    const places = [place("Alpha", A.lat, A.lng, 300000), place("Beta", near.lat, near.lng, 400000)];
    // One rep: based in Beta, on all of Beta. Alpha is 12 km away and no neighbour of it: it waits for a rep of its own.
    const p = planCoverage({ outlets, places, population: pop, budgetReps: 1, cycleDays: 24 });
    expect(p.mode).toBe("prioritise");
    expect(p.team).toEqual([{ city: "Beta", reps: 1 }]);
    const beta = p.areas.filter(a => a.city === "Beta"), alpha = p.areas.filter(a => a.city === "Alpha");
    expect(beta.every(a => a.selected && a.awayKm === 0 && a.workedFrom === null)).toBe(true);
    expect(alpha.every(a => !a.selected && a.awayKm === 0 && a.accessMinutes === 0)).toBe(true);
    expect(p.covered.repDays).toBeLessThanOrEqual(24 + 0.05);
    // Covered first in the list, then the rest, each by what a rep-day there returns.
    expect(p.areas.map(a => a.rank)).toEqual(p.areas.map((_, i) => i + 1));
    expect(p.areas.slice(p.areas.findIndex(a => !a.selected)).every(a => !a.selected)).toBe(true);
    // Two reps: one in each town. Alpha's has a month's work, in districts that touch each other.
    const more = planCoverage({ outlets, places, population: pop, budgetReps: 2, cycleDays: 24 });
    expect(more.team).toEqual([{ city: "Alpha", reps: 1 }, { city: "Beta", reps: 1 }]);
    const inAlpha = more.areas.filter(a => a.city === "Alpha" && a.selected);
    expect(inAlpha.reduce((s, a) => s + a.reps, 0)).toBeGreaterThan(0.8);
    expect(inAlpha.reduce((s, a) => s + a.reps, 0)).toBeLessThanOrEqual(1.02);
    const km = (u: typeof inAlpha[number], v: typeof inAlpha[number]) => Math.hypot((u.centre.lat - v.centre.lat) * 111, (u.centre.lng - v.centre.lng) * 96);
    // Every district of the rep's month is within reach of another one of it: no island.
    for (const a of inAlpha) expect(Math.min(...inAlpha.filter(b => b !== a).map(b => km(a, b)))).toBeLessThan(1.0);
    expect(more.covered.repDays).toBeLessThanOrEqual(48 + 0.05);
  });

  it("never leaves a rep based in a town with too little to do, nor a village without its town", () => {
    const outlets = [...town("b", 33.889, 35.495, 700, 0.12), ...town("t", 34.436, 35.84, 320, 0.1), ...town("z", 33.847, 35.902, 260, 0.1),
      ...town("s", 33.558, 35.372, 240, 0.1), ...town("v", 33.70, 35.62, 3), ...town("w", 34.30, 35.95, 4)];
    const box = [33.5, 35.3, 34.5, 36.0] as const;
    const places = placesNear(...box), population = populationNear(...box);
    for (const reps of [1, 2, 3, 4]) {
      const p = planCoverage({ outlets, places, population, budgetReps: reps, cycleDays: 24 });
      expect(p.mode).toBe("prioritise");
      expect(p.covered.outlets).toBeGreaterThan(0);
      expect(p.covered.repDays).toBeLessThanOrEqual(reps * 24 + 0.05);
      // Whole reps, each based in a town, and no more of them than the budget.
      expect(p.team.reduce((n, t) => n + t.reps, 0)).toBeLessThanOrEqual(reps);
      expect(p.team.every(t => Number.isInteger(t.reps) && t.reps >= 1)).toBe(true);
      // A town's reps have about that much work, in the town and around it: never more than their months hold, and most of them.
      const work = new Map<string, number>();
      for (const a of p.areas) if (a.selected) { const base = a.workedFrom ?? a.city; work.set(base, (work.get(base) ?? 0) + a.reps); }
      for (const t of p.team) {
        expect(work.get(t.city)!, `${t.city} at ${reps} reps`).toBeLessThanOrEqual(t.reps + 0.02);
        expect(work.get(t.city)!, `${t.city} at ${reps} reps`).toBeGreaterThanOrEqual(0.6 * t.reps - 0.02);
      }
      // Nothing is worked from a town that has no rep.
      expect(Array.from(work.keys()).every(c => p.team.some(t => t.city === c))).toBe(true);
      // More budget never covers fewer people.
      if (reps > 1) expect(p.covered.people).toBeGreaterThanOrEqual(planCoverage({ outlets, places, population, budgetReps: reps - 1, cycleDays: 24 }).covered.people);
    }
  });

  it("ranks on the file's sales values when it has them", () => {
    const outlets = [...town("a", A.lat, A.lng, 300, 0.08, { value: 10 }), ...town("b", B.lat, B.lng, 300, 0.08, { value: 50 })];
    const p = planCoverage({ outlets, places: [place("Alpha", A.lat, A.lng, 900000), place("Beta", B.lat, B.lng, 1000)], population: [...crowd(A.lat, A.lng, 900000), ...crowd(B.lat, B.lng, 1000)], budgetReps: 1, cycleDays: 24 });
    expect(p.basis).toBe("value");
    expect(p.cities.find(c => c.name === "Beta")!.outletsSelected).toBeGreaterThan(200);
    expect(p.cities.find(c => c.name === "Alpha")!.outletsSelected).toBe(0);
    expect(p.areas.every(a => a.value !== null)).toBe(true);
    expect(p.notes.join(" ")).toMatch(/sales values/);
  });

  it("falls back to town populations, then to density, where there is no grid", () => {
    const outlets = [...town("a", A.lat, A.lng, 300), ...town("b", B.lat, B.lng, 300)];
    const places = [place("Alpha", A.lat, A.lng, 30000), place("Beta", B.lat, B.lng, 600000)];
    const towns = planCoverage({ outlets, places, budgetReps: 1, cycleDays: 24 });
    expect(towns.populationSource).toBe("towns");
    expect(towns.cities.find(c => c.name === "Beta")!.outletsSelected).toBeGreaterThan(200);
    expect(towns.notes.join(" ")).toMatch(/no population grid/);
    const none = planCoverage({ outlets, places: [], budgetReps: 1, cycleDays: 24 });
    expect(none.populationSource).toBe("none");
    expect(none.basis).toBe("density");
    expect(none.covered.outlets).toBeGreaterThan(200);
    expect(none.areas.every(a => a.people === 0)).toBe(true);
  });

  it("cuts a large town into districts and names them from the places on the ground", () => {
    const outlets = town("a", A.lat, A.lng, 1600, 0.1);          // 4 km across, about five reps
    const places = [place("Alpha", A.lat, A.lng, 800000, "C"), place("Northgate", A.lat + 0.014, A.lng, 0, "X"), place("Southbank", A.lat - 0.014, A.lng, 0, "X")];
    const p = planCoverage({ outlets, places, population: crowd(A.lat, A.lng, 800000), budgetReps: 2, cycleDays: 24 });
    expect(p.areas.length).toBeGreaterThan(4);
    expect(p.areas.every(a => a.kind === "district" && a.city === "Alpha")).toBe(true);
    const names = p.areas.map(a => a.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Northgate");
    expect(names).toContain("Southbank");
    expect(p.areas.reduce((s, a) => s + a.outlets, 0)).toBe(1600);
    expect(p.cities).toHaveLength(1);
    expect(p.cities[0]).toMatchObject({ name: "Alpha", areas: p.areas.length, outlets: 1600 });
    // No district is a sliver: a piece under a third of the usual size goes back to its neighbour.
    const usual = 1600 / p.areas.length;
    expect(Math.min(...p.areas.map(a => a.outlets))).toBeGreaterThan(usual / 3);
  });

  it("holds the days to the planner's visits ceiling", () => {
    const outlets = [...town("a", A.lat, A.lng, 300), ...town("b", B.lat, B.lng, 300), ...town("c", C.lat, C.lng, 300)];
    const pop = [...crowd(A.lat, A.lng, 300000), ...crowd(B.lat, B.lng, 200000), ...crowd(C.lat, C.lng, 100000)];
    const loose = planCoverage({ outlets, places: [], population: pop, budgetReps: 2, cycleDays: 24 });
    const tight = planCoverage({ outlets, places: [], population: pop, budgetReps: 2, cycleDays: 24, maxVisitsPerDay: 15 });
    expect(tight.covered.visits).toBeLessThanOrEqual(2 * 24 * 15);
    expect(tight.covered.visits).toBeLessThan(loose.covered.visits);
    // And the team size the blueprint recommends covers everything, whatever the arithmetic says.
    expect(planCoverage({ outlets, places: [], population: pop, budgetReps: 2, cycleDays: 24, coverAllFrom: 2 }).mode).toBe("all");
  });

  it("gives the same plan for the same outlets, and nothing for none", () => {
    const outlets = [...town("a", A.lat, A.lng, 500), ...town("b", B.lat, B.lng, 200), ...town("v", C.lat, C.lng, 3)];
    const inp = { outlets, places: [place("Alpha", A.lat, A.lng, 300000), place("Beta", B.lat, B.lng, 90000)], population: [...crowd(A.lat, A.lng, 300000), ...crowd(B.lat, B.lng, 90000)], budgetReps: 1, cycleDays: 24 };
    expect(JSON.stringify(planCoverage(inp))).toBe(JSON.stringify(planCoverage({ ...inp, outlets: [...outlets] })));
    const empty = planCoverage({ outlets: [], places: [], budgetReps: 3, cycleDays: 24 });
    expect(empty).toMatchObject({ mode: "all", areas: [], cities: [], minimumReps: 0 });
  });
});

describe("coverage on a budget, from fixed start points", () => {
  // Two towns alike in every way, 58 km apart. Based in either, a rep earns the same.
  const outlets = [...town("a", A.lat, A.lng, 300), ...town("b", B.lat, B.lng, 300)];
  const places = [place("Alpha", A.lat, A.lng, 150000), place("Beta", B.lat, B.lng, 150000)];
  const population = [...crowd(A.lat, A.lng, 150000), ...crowd(B.lat, B.lng, 150000)];
  // Every day starts and ends at a depot in Alpha: minutes a day, by where the day is worked.
  const km = (lat: number, lng: number) => Math.hypot((lat - A.lat) * 111, (lng - A.lng) * 96);
  const fromAlpha = (lat: number, lng: number) => 2 * (km(lat, lng) * 1.3 / 50) * 60 + 10;
  const fixed = { dayAccess: fromAlpha, fixedPoints: [{ lat: A.lat, lng: A.lng, label: "Alpha depot" }] };

  it("prices every area with the drive from the start point and back", () => {
    const base = planCoverage({ outlets, places, population, budgetReps: 1, cycleDays: 24 });
    const p = planCoverage({ outlets, places, population, budgetReps: 1, cycleDays: 24, ...fixed });
    expect(base.fixedEnds).toBe(false);
    expect(p.fixedEnds).toBe(true);
    expect(p.notes.join(" ")).toMatch(/drive from your start points/);
    const alpha = p.areas.filter(a => a.city === "Alpha"), beta = p.areas.filter(a => a.city === "Beta");
    // Beta is three hours of driving a day from the depot: a far smaller share of the day is selling there.
    expect(Math.min(...alpha.map(a => a.sellingShare))).toBeGreaterThan(Math.max(...beta.map(a => a.sellingShare)) + 0.2);
    expect(beta.every(a => a.awayKm > 50 && a.workedFrom === "Alpha depot")).toBe(true);
    expect(alpha.every(a => a.awayKm === 0 && a.workedFrom === null)).toBe(true);
    // The whole market takes more reps from one depot than with a rep based in each town.
    expect(p.all.reps).toBeGreaterThan(base.all.reps + 0.3);
  });

  it("keeps a short budget near the start point", () => {
    const p = planCoverage({ outlets, places, population, budgetReps: 1, cycleDays: 24, ...fixed });
    expect(p.mode).toBe("prioritise");
    const chosen = p.areas.filter(a => a.selected);
    expect(chosen.length).toBeGreaterThan(0);
    expect(chosen.every(a => a.city === "Alpha")).toBe(true);
    // The same budget from a depot in Beta covers Beta instead.
    const kmB = (lat: number, lng: number) => Math.hypot((lat - B.lat) * 111, (lng - B.lng) * 96);
    const q = planCoverage({ outlets, places, population, budgetReps: 1, cycleDays: 24, dayAccess: (lat, lng) => 2 * (kmB(lat, lng) * 1.3 / 50) * 60 + 10, fixedPoints: [{ lat: B.lat, lng: B.lng }] });
    expect(q.areas.filter(a => a.selected).every(a => a.city === "Beta")).toBe(true);
    expect(q.areas.find(a => a.city === "Alpha")!.workedFrom).toBe("the start point");
  });
});

describe("the places and population on file", () => {
  it("knows the towns of a market and how many people live in them", () => {
    const places = placesNear(33.80, 35.45, 33.95, 35.60, 5);
    const beirut = places.find(p => p.name === "Beirut");
    expect(beirut).toBeTruthy();
    expect(beirut!.population).toBeGreaterThan(1_000_000);
    expect(places.length).toBeGreaterThan(100);
    const cells = populationNear(33.80, 35.45, 33.95, 35.60, 0);
    const people = cells.reduce((s, c) => s + c.people, 0);
    expect(people).toBeGreaterThan(1_500_000);
    expect(people).toBeLessThan(3_500_000);
    expect(cells.every(c => c.lat > 33.78 && c.lat < 33.97 && c.lng > 35.43 && c.lng < 35.62)).toBe(true);
  });
  it("is empty where it has no data", () => {
    expect(populationNear(48.8, 2.2, 48.9, 2.5, 0)).toEqual([]);
    expect(placesNear(-60, -150, -59.9, -149.9, 1)).toEqual([]);
  });
  it("plans a real market on them", () => {
    // Beirut, Tripoli and Zahle, with outlets in proportion to nothing in particular.
    const outlets = [...town("b", 33.889, 35.495, 600, 0.12), ...town("t", 34.436, 35.84, 300, 0.1), ...town("z", 33.847, 35.902, 300, 0.1)];
    const p = planCoverage({ outlets, places: placesNear(33.8, 35.4, 34.5, 36.0), population: populationNear(33.8, 35.4, 34.5, 36.0), budgetReps: 2, cycleDays: 24 });
    expect(p.populationSource).toBe("grid");
    expect(p.cities.map(c => c.name)).toEqual(expect.arrayContaining(["Beirut", "Tripoli", "Zahle"]));
    // Beirut has several times the people of the other two for the same selling time.
    expect(p.cities[0].name).toBe("Beirut");
    expect(p.cities.find(c => c.name === "Beirut")!.score).toBeGreaterThan(p.cities.find(c => c.name === "Zahle")!.score);
  });
});
