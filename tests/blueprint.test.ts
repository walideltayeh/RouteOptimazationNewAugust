import { describe, it, expect } from "vitest";
import { buildBlueprint, type BlueprintOutlet } from "../server/blueprint";

// A market around Beirut: `n` outlets on a grid `stepKm` apart.
const market = (n: number, stepKm: number): BlueprintOutlet[] => {
  const side = Math.ceil(Math.sqrt(n));
  return Array.from({ length: n }, (_, i) => ({
    id: `o${i}`, name: `Outlet ${i}`, territory: null, visitFrequency: 2, callMinutes: null, channel: null,
    latitude: 33.88 + (Math.floor(i / side) * stepKm) / 111, longitude: 35.5 + ((i % side) * stepKm) / 92.5,
  } as unknown as BlueprintOutlet));
};

describe("blueprint: the last plan's settings", () => {
  const city = market(400, 0.15), country = market(400, 2.5);
  const cityBand = buildBlueprint({ outlets: city }).setup;
  const countryBand = buildBlueprint({ outlets: country }).setup;

  it("suggests fewer visits a day where outlets are far apart", () => {
    expect(cityBand.bandSource).toBe("workload");
    expect(countryBand.maxVisitsPerDay).toBeLessThan(cityBand.maxVisitsPerDay);
  });

  it("keeps a band the planner typed for the next file of the same market", () => {
    const bp = buildBlueprint({ outlets: country, saved: { minVisitsPerDay: 26, maxVisitsPerDay: 30, country: buildBlueprint({ outlets: city }).market.country } });
    expect([bp.setup.minVisitsPerDay, bp.setup.maxVisitsPerDay]).toEqual([26, 30]);
    expect(bp.setup.bandSource).toBe("your last plan");
  });

  it("works out again a band the last file suggested for itself", () => {
    // One-click plan of the city, then the whole country is uploaded.
    const saved = { minVisitsPerDay: cityBand.minVisitsPerDay, maxVisitsPerDay: cityBand.maxVisitsPerDay, maxHopKm: cityBand.maxHopKm, bandAuto: true, hopAuto: true };
    const bp = buildBlueprint({ outlets: country, saved });
    expect(bp.setup.bandSource).toBe("workload");
    expect([bp.setup.minVisitsPerDay, bp.setup.maxVisitsPerDay]).toEqual([countryBand.minVisitsPerDay, countryBand.maxVisitsPerDay]);
    expect(bp.setup.maxHopKm).toBe(countryBand.maxHopKm);
    // And the same file planned twice gets the same suggestion.
    expect(buildBlueprint({ outlets: city, saved }).setup).toEqual(cityBand);
  });
});

describe("blueprint: fixed start and end points change nothing in the plan", () => {
  const city = market(400, 0.15);
  // A market large enough for a team size to move if anything were sized on the drive: 1,600 outlets.
  const large = market(1600, 0.15);
  const plain = buildBlueprint({ outlets: large });
  const samePlan = (bp: ReturnType<typeof buildBlueprint>, as: ReturnType<typeof buildBlueprint>) => {
    expect(bp.setup).toEqual(as.setup);
    expect(bp.headcount).toEqual(as.headcount);
    expect(bp.body).toEqual(as.body);
    expect({ ...bp.workload, driveFromPoints: null }).toEqual({ ...as.workload, driveFromPoints: null });
  };

  it("allows the flat commute and names no drive when nothing is fixed", () => {
    expect(plain.workload).toMatchObject({ commuteMinutes: 40, driveFromPoints: null });
    expect(plain.checks.some(c => c.id === "commute")).toBe(false);
  });

  it("recommends the same team, band and balancing however far the points are", () => {
    for (const minutes of [0, 10, 40, 160, 300]) {
      const bp = buildBlueprint({ outlets: large, access: () => minutes });
      samePlan(bp, plain);
      expect(bp.workload.driveFromPoints).toBe(minutes);
    }
    // And with a drive that differs from one side of the market to the other.
    const half = city.length / 2;
    const split = buildBlueprint({ outlets: city, access: o => (Number(o.id.slice(1)) < half ? 10 : 200) });
    samePlan(split, buildBlueprint({ outlets: city }));
    // Every outlet is the same work here, so the average day's drive is the plain average of the two sides.
    expect(split.workload.driveFromPoints).toBeGreaterThan(100);
    expect(split.workload.driveFromPoints).toBeLessThan(110);
  });

  it("says what a long drive does to the day, and stays quiet about a short one", () => {
    const far = buildBlueprint({ outlets: large, access: () => 160 });
    const check = far.checks.find(c => c.id === "commute")!;
    expect(check.status).toBe("warn");
    expect(check.title).toMatch(/takes about 160 minutes of an average day; the plan allows 40/);
    expect(check.detail).toMatch(/planned exactly as with nothing fixed/);
    expect(check.detail).toMatch(/about 120 minutes longer/);
    // The team that would absorb it is offered as advice, not applied.
    const offered = Number(/; (\d+) reps would bring it back inside/.exec(check.detail!)?.[1]);
    expect(offered).toBeGreaterThan(plain.headcount.reps);
    expect(far.headcount.reps).toBe(plain.headcount.reps);
    for (const minutes of [10, 40, 55]) {
      expect(buildBlueprint({ outlets: large, access: () => minutes }).checks.some(c => c.id === "commute")).toBe(false);
    }
  });
});
