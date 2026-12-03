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

describe("blueprint: fixed start and end points", () => {
  const city = market(400, 0.15);
  const plain = buildBlueprint({ outlets: city });

  it("allows the flat commute when nothing is fixed", () => {
    expect(plain.workload).toMatchObject({ commuteMinutes: 40, commuteSource: "allowance" });
    expect(plain.checks.some(c => c.id === "commute")).toBe(false);
  });

  it("is the same plan when the drive from the points equals the allowance", () => {
    const same = buildBlueprint({ outlets: city, access: () => 40 });
    expect(same.workload).toMatchObject({ commuteMinutes: 40, commuteSource: "start and end points" });
    expect(same.setup).toEqual(plain.setup);
    expect(same.headcount.reps).toBe(plain.headcount.reps);
  });

  it("fits fewer calls into a day and adds reps when the start point is a long drive away", () => {
    // A market large enough for the team size to move: 1,600 outlets, five or six reps as it stands.
    const large = market(1600, 0.15);
    const plain = buildBlueprint({ outlets: large });
    const far = buildBlueprint({ outlets: large, access: () => 160 });
    expect(far.workload.commuteMinutes).toBe(160);
    expect(far.workload.sustainableCallsPerDay).toBeLessThan(plain.workload.sustainableCallsPerDay);
    expect(far.setup.maxVisitsPerDay).toBeLessThan(plain.setup.maxVisitsPerDay);
    expect(far.headcount.reps).toBeGreaterThan(plain.headcount.reps);
    expect(far.workload.dayHoursAtBand).toBeLessThanOrEqual(8);
    const check = far.checks.find(c => c.id === "commute")!;
    expect(check.status).toBe("warn");
    expect(check.title).toMatch(/takes about 2\.7 hours of each 8-hour day/);
    // A nearer start point gives that time back.
    const near = buildBlueprint({ outlets: large, access: () => 10 });
    expect(near.workload.sustainableCallsPerDay).toBeGreaterThan(plain.workload.sustainableCallsPerDay);
    expect(near.checks.some(c => c.id === "commute")).toBe(false);
  });

  it("counts the far side of the market by the days it takes, not by its share of the visits", () => {
    // Half the outlets at the depot's door, half 200 minutes of driving a day away. A day out there
    // holds 250 minutes of work against 440 at the door, so it takes most of the days: the average
    // day has more than the 105 minutes a plain average of the outlets would say.
    const half = city.length / 2;
    const split = buildBlueprint({ outlets: city, access: o => (Number(o.id.slice(1)) < half ? 10 : 200) });
    expect(split.workload.commuteMinutes).toBeGreaterThan(125);
    expect(split.workload.commuteMinutes).toBeLessThan(140);
    // Work per visit now differs by place, so days are balanced by working time.
    expect(split.setup.balanceBy).toBe("time");
  });
});
