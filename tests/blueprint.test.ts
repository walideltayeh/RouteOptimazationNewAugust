import { describe, it, expect } from "vitest";
import { buildBlueprint, type BlueprintOutlet } from "../server/blueprint";
import { DEFAULT_WORKDAY } from "../server/rtm";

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

describe("blueprint: the team is sized on a forecast of the day that holds", () => {
  // A city of kiosks and supermarkets: calls of 8 and 30 minutes, so days are balanced by working time.
  const mixed = (n: number, stepKm: number): BlueprintOutlet[] => market(n, stepKm).map((o, i) => ({ ...o, channel: i % 3 === 0 ? "Supermarket" : "Kiosk", visitFrequency: i % 3 === 0 ? 4 : 2 }));

  it("sizes the team on the road server's driving where there is one", () => {
    // The same city, but its road server says a short hop costs three times what a straight line suggests.
    const plain = buildBlueprint({ outlets: mixed(1800, 0.2) });
    const roads = buildBlueprint({ outlets: mixed(1800, 0.2), roadServer: true, workday: { ...DEFAULT_WORKDAY, travelFactors: [{ km: 1, factor: 3 }, { km: Infinity, factor: 1.2 }] } });
    expect(plain.workload.travelFactor).toBe(1);
    expect(plain.workload.travelFactors).toBeNull();
    expect(roads.workload.travelFactor).toBeGreaterThan(1.5);
    expect(roads.workload.travelMinutesPerCall).toBeGreaterThan(1.5 * plain.workload.travelMinutesPerCall);
    // More of the day goes on driving, so fewer calls fit it and the team is no smaller.
    expect(roads.workload.sustainableCallsPerDay).toBeLessThanOrEqual(plain.workload.sustainableCallsPerDay);
    expect(roads.headcount.reps).toBeGreaterThanOrEqual(plain.headcount.reps);
    expect(roads.workload.dayHoursAtBand).toBeLessThanOrEqual(0.96 * 8 + 0.05);
  });

  it("forecasts the drive between calls from how far apart the outlets are", () => {
    const tight = buildBlueprint({ outlets: market(900, 0.15) }), spread = buildBlueprint({ outlets: market(900, 3) });
    // 150 m apart: about half a minute a call. 3 km apart: about nine and a half.
    expect(tight.workload.travelMinutesPerCall).toBeGreaterThan(0.3);
    expect(tight.workload.travelMinutesPerCall).toBeLessThan(0.7);
    expect(spread.workload.travelMinutesPerCall).toBeGreaterThan(8.5);
    expect(spread.workload.travelMinutesPerCall).toBeLessThan(10.5);
    // Fewer calls fit a day out there, and the team is larger for it.
    expect(spread.workload.sustainableCallsPerDay).toBeLessThan(tight.workload.sustainableCallsPerDay);
    expect(spread.headcount.reps).toBeGreaterThan(tight.headcount.reps);
  });

  it("takes the fewest reps whose average day leaves room in the shift, when days are balanced by working time", () => {
    const bp = buildBlueprint({ outlets: mixed(1800, 0.2) });
    expect(bp.setup.balanceBy).toBe("time");
    const k = bp.headcount.reps, hoursOf = (reps: number) => {
      const visits = bp.frequency.monthlyVisits / (reps * bp.setup.cycleWorkingDays);
      return (visits * (bp.workload.callMinutes + bp.workload.travelMinutesPerCall) + 40 + 30) / 60;
    };
    // The average day is inside 96% of the eight hours, and one rep fewer would not be (or would be over the visits ceiling).
    expect(bp.workload.dayHoursAtBand).toBeLessThanOrEqual(0.96 * 8 + 0.05);
    expect(bp.workload.dayHoursAtBand).toBeGreaterThan(7);
    expect(hoursOf(k - 1) > 0.96 * 8 - 0.05 || bp.frequency.monthlyVisits / ((k - 1) * bp.setup.cycleWorkingDays) > bp.setup.maxVisitsPerDay).toBe(true);
    expect(bp.headcount.visitsPerDay).toBeLessThanOrEqual(bp.setup.maxVisitsPerDay);
    expect(bp.headcount.options.some(o => o.reps === k)).toBe(true);
  });

  it("keeps to the middle of the visits band when days are balanced by visit count", () => {
    const bp = buildBlueprint({ outlets: market(1600, 0.15) });
    expect(bp.setup.balanceBy).toBe("visits");
    const mid = (bp.setup.minVisitsPerDay + bp.setup.maxVisitsPerDay) / 2, k = bp.headcount.reps;
    const visits = (reps: number) => bp.frequency.monthlyVisits / (reps * bp.setup.cycleWorkingDays);
    const off = (reps: number) => Math.abs(visits(reps) - mid);
    const hours = (reps: number) => (visits(reps) * (bp.workload.callMinutes + bp.workload.travelMinutesPerCall) + 40 + 30) / 60;
    // Nearest the middle of the band - unless the day of the team one smaller would not leave room in the shift.
    expect(off(k) <= off(k - 1) + 1e-9 || hours(k - 1) > 0.96 * 8 - 0.05).toBe(true);
    expect(off(k)).toBeLessThanOrEqual(off(k + 1) + 1e-9);
    // And it is not walked down to the fewest that fit, as a plan balanced by working time is: one rep fewer still fits this band.
    const few = buildBlueprint({ outlets: market(1600, 0.15), choice: { balanceBy: "time" } });
    expect(few.headcount.reps).toBeLessThanOrEqual(k);
  });

  it("puts the visits ceiling at a day that just fits the shift with its quarter-hour of grace", () => {
    const bp = buildBlueprint({ outlets: market(900, 0.15) });
    const perCall = bp.workload.callMinutes + bp.workload.travelMinutesPerCall;
    expect(bp.setup.bandSource).toBe("workload");
    expect(bp.setup.maxVisitsPerDay).toBe(bp.workload.sustainableCallsPerDay);
    expect(bp.workload.sustainableCallsPerDay * perCall).toBeLessThanOrEqual(410 + 15 + perCall * 0.05);
    expect((bp.workload.sustainableCallsPerDay + 1) * perCall).toBeGreaterThan(410 + 15 - perCall * 0.05);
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
