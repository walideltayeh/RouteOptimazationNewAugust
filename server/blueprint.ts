/**
 * The RTM blueprint: what the uploaded universe needs, worked out before
 * anything is planned. It reads the outlets the way an RTM consultant would
 * on day one - where the market is, how dense it is, which channels and
 * frequencies it holds, what a call costs in minutes - and proposes the
 * working week, the visits band, the hop limit and the team size, with the
 * reasons, plus the data problems to fix first. Pure: the route handler
 * feeds it storage and saved settings, and sends `body` to the optimizer.
 */
import {
  chooseHeadcount, classifyChannel, callMinutesFor, guessWorkingWeek, weekLabel, kthNeighbourKm, travelPerVisit, median, quantile,
  CHANNEL_LABELS, CHANNEL_CALL_MINUTES, DEFAULT_WORKDAY, type HeadcountChoice, type WorkdayModel, type ChannelKey,
} from "./rtm";
import { haversineKm } from "./road-distance";
import type { ScoreCheck } from "./scorecard";

export interface BlueprintOutlet {
  id: string; name: string; latitude: number; longitude: number; visitFrequency: number;
  timePerVisit?: number | null; channel?: string | null; territory?: string | null; geoStatus?: string | null; code?: string | null;
}
export interface SavedPlanSettings {
  workingDays?: number[]; minVisitsPerDay?: number; maxVisitsPerDay?: number; maxHopKm?: number;
  cycleMode?: "fixed" | "calendarMonth"; cycleWorkingDays?: number; planMonth?: string; monthEdges?: "wholeWeeks" | "allDays";
  country?: string | null; distanceMode?: string;
  /**
   * The band / hop limit of the last plan were the ones the data itself
   * suggested, not numbers the planner typed. They are worked out again for
   * the outlets loaded now: Beirut's 26-30 a day is not a choice anyone made
   * for the rest of the country.
   */
  bandAuto?: boolean; hopAuto?: boolean;
}
export interface UploadMeta {
  fileName?: string; sheetUsed?: string | null; otherSheets?: string[]; rowsUsingDefaultVf?: number; defaultVisitFrequency?: number;
  callTimeSources?: { file: number; channel: number; assumed: number }; skippedRows?: number; uploadedAt?: string;
}
export interface BlueprintInputs {
  outlets: BlueprintOutlet[];
  saved?: SavedPlanSettings | null;
  upload?: UploadMeta | null;
  workday?: WorkdayModel;
  roadServer?: boolean;
  /** The planner's own choices on the blueprint screen; they win over everything else. */
  choice?: { workingDays?: number[]; minVisitsPerDay?: number; maxVisitsPerDay?: number; balanceBy?: "visits" | "time"; maxHopKm?: number } | null;
  /**
   * When the plan fixes where the reps' days start or end: the minutes a day
   * spent getting to the first call and back from the last, for a day worked
   * at this outlet (server/route-ends.ts). It is reported, never planned on:
   * the team size, the visits band and how days are balanced come out
   * exactly as with nothing fixed.
   */
  access?: ((o: BlueprintOutlet) => number) | null;
}
export interface Blueprint {
  market: {
    outlets: number; active: number; heldForReview: number; excluded: number;
    country: string | null; centre: { lat: number; lng: number };
    radiusKm: number; neighbourKm: number; character: "dense city" | "city" | "city and towns" | "towns and villages";
  };
  frequency: { vf1: number; vf2: number; vf3: number; vf4: number; monthlyVisits: number; assumedRows: number; assumedVf: number };
  channels: { key: ChannelKey; label: string; count: number; callMinutes: number }[];
  call: { avgMinutes: number; source: "file" | "channel" | "assumed" | "mixed" };
  workload: {
    callMinutes: number; travelMinutesPerCall: number; sustainableCallsPerDay: number; dayHoursAtBand: number; shiftHours: number;
    /** With a road server: what it makes of the straight-line driving estimate in this market, over all visits (1 without one). */
    travelFactor: number;
    /** The same by length of drive, as measured (WorkdayModel.travelFactors); null without a road server. */
    travelFactors: { km: number; factor: number }[] | null;
    /** Minutes a day the plan allows for getting to the first call and back. */
    commuteMinutes: number;
    /** With fixed start and end points: the drive an average day has from them and back. Told to the planner; the plan is not sized on it. */
    driveFromPoints: number | null;
  };
  setup: {
    workingDays: number[]; weekLabel: string; weekSource: "your last plan" | "usual for the country" | "default" | "your choice";
    cycleMode: "fixed" | "calendarMonth"; cycleWorkingDays: number; planMonth?: string; monthEdges?: "wholeWeeks" | "allDays";
    minVisitsPerDay: number; maxVisitsPerDay: number; bandSource: "your last plan" | "workload" | "your choice";
    maxHopKm: number; distanceMode: "road" | "haversine";
    balanceBy: "visits" | "time"; balanceReason: string;
  };
  headcount: HeadcountChoice;
  checks: ScoreCheck[];
  /** The optimize request this blueprint stands for. */
  body: Record<string, unknown>;
}

const fmt = (n: number) => n.toLocaleString("en-US");
/** A day may run this far past the shift before it counts as over it (the scorecard's grace). */
const GRACE_MINUTES = 15;

export function buildBlueprint(inp: BlueprintInputs): Blueprint {
  const wd = inp.workday ?? DEFAULT_WORKDAY;
  const all = inp.outlets;
  const excluded = all.filter(o => o.territory === "Excluded").length;
  const held = all.filter(o => o.territory !== "Excluded" && (o.geoStatus === "offset" || o.territory === "Needs Review"));
  const active = all.filter(o => o.territory !== "Excluded" && !(o.geoStatus === "offset" || o.territory === "Needs Review"));
  const pts = active.length > 0 ? active : all;

  // Where and how dense.
  const centre = { lat: median(pts.map(o => o.latitude)), lng: median(pts.map(o => o.longitude)) };
  const radiusKm = quantile(pts.map(o => haversineKm(centre.lat, centre.lng, o.latitude, o.longitude)), 0.9);
  const nn = kthNeighbourKm(pts, 2);
  const neighbourKm = median(nn);
  const character: Blueprint["market"]["character"] =
    neighbourKm < 0.12 ? "dense city" : neighbourKm < 0.3 ? "city" : neighbourKm < 0.8 ? "city and towns" : "towns and villages";
  const guess = guessWorkingWeek(centre.lat, centre.lng);

  // Frequencies.
  const vf = (k: number) => pts.filter(o => o.visitFrequency === k).length;
  const monthlyVisits = pts.reduce((s, o) => s + (o.visitFrequency || 1), 0);

  // Channels and call time.
  const chCount = new Map<ChannelKey, number>();
  for (const o of pts) { const k = classifyChannel(o.channel); if (k) chCount.set(k, (chCount.get(k) ?? 0) + 1); }
  const sources = inp.upload?.callTimeSources;
  const callSource: Blueprint["call"]["source"] = !sources ? "assumed"
    : sources.file > 0 && sources.channel + sources.assumed === 0 ? "file"
    : sources.channel > 0 && sources.file + sources.assumed === 0 ? "channel"
    : sources.assumed > 0 && sources.file + sources.channel === 0 ? "assumed" : "mixed";
  // Visit-weighted: a weekly supermarket costs four calls a month, a monthly kiosk one.
  const callMin = monthlyVisits > 0
    ? pts.reduce((s, o) => s + (o.visitFrequency || 1) * callMinutesFor(o, 15, true), 0) / monthlyVisits
    : 15;

  // Setup: what the user chose last time wins, unless that plan was for another country.
  const saved = inp.saved ?? null;
  const sameMarket = !saved?.country || !guess.country || saved.country === guess.country;
  const choice = inp.choice ?? null;
  const chosenWeek = choice?.workingDays?.length ? choice.workingDays : null;
  const workingDays = chosenWeek ?? (saved?.workingDays?.length && sameMarket ? saved.workingDays : guess.days);
  const weekSource: Blueprint["setup"]["weekSource"] = chosenWeek ? "your choice" : saved?.workingDays?.length && sameMarket ? "your last plan" : guess.country ? "usual for the country" : "default";
  const cycleMode = saved?.cycleMode && sameMarket && !chosenWeek ? saved.cycleMode : "fixed";
  const cycleWorkingDays = cycleMode === "fixed"
    ? (saved?.cycleWorkingDays && sameMarket && (!chosenWeek || chosenWeek.length === saved.workingDays?.length) ? saved.cycleWorkingDays : workingDays.length * 4)
    : (saved?.cycleWorkingDays ?? workingDays.length * 4);

  // Travel between calls, outlet by outlet: the drive from a neighbour that
  // is visited the same week, town speed across town and open road between
  // towns (travelPerVisit, server/rtm.ts). Visit-weighted, like the call.
  const weeks = Math.max(1, Math.round((cycleWorkingDays || workingDays.length * 4) / Math.max(1, workingDays.length)));
  const travel = travelPerVisit(pts, weeks, wd);
  const travelMin = monthlyVisits > 0 ? pts.reduce((s, o, i) => s + (o.visitFrequency || 1) * travel.minutes[i], 0) / monthlyVisits : 0;
  // The same without the road calibration, to say what the road server made of it.
  const plain = wd.travelFactors ? travelPerVisit(pts, weeks, { ...wd, travelFactors: undefined }) : travel;
  const plainTravelMin = monthlyVisits > 0 ? pts.reduce((s, o, i) => s + (o.visitFrequency || 1) * plain.minutes[i], 0) / monthlyVisits : 0;
  const productive = wd.shiftMinutes - wd.breakMinutes - wd.commuteMinutes;
  // The most calls a day holds: a day that just fits the shift with the
  // quarter-hour of grace the scorecard gives it. The grace matters now that
  // the driving is forecast as it is: without it the ceiling sits a call
  // lower, the average day of a well-sized team is right under it, and the
  // days have no room to follow the map - they come out as leftovers swept
  // from all over the territory (Cairo: 13% of stops inside another route,
  // against 3% with the room).
  const sustainable = Math.max(4, Math.floor((productive + GRACE_MINUTES) / Math.max(1, callMin + travelMin)));

  const chosenBand = choice?.minVisitsPerDay && choice?.maxVisitsPerDay ? [Math.min(choice.minVisitsPerDay, choice.maxVisitsPerDay), Math.max(choice.minVisitsPerDay, choice.maxVisitsPerDay)] : null;
  const savedBand = saved?.minVisitsPerDay && saved?.maxVisitsPerDay && sameMarket && !saved.bandAuto ? [saved.minVisitsPerDay, saved.maxVisitsPerDay] : null;
  const band = chosenBand ?? savedBand ?? [Math.max(6, Math.round(sustainable * 0.85)), Math.max(8, Math.min(45, sustainable))];
  const bandSource: Blueprint["setup"]["bandSource"] = chosenBand ? "your choice" : savedBand ? "your last plan" : "workload";
  const p75 = quantile(kthNeighbourKm(pts, 3), 0.75);
  const maxHopKm = choice?.maxHopKm && choice.maxHopKm > 0 ? choice.maxHopKm : saved?.maxHopKm && sameMarket && !saved.hopAuto ? saved.maxHopKm : p75 > 1.5 ? 8 : 4;
  const distanceMode: "road" | "haversine" = inp.roadServer ? "road" : "haversine";

  // Balance by working time when the work per visit differs enough to
  // matter: a 30-minute supermarket next to an 8-minute kiosk, or villages
  // whose next call is several kilometres away. Spread measured as the
  // visit-weighted coefficient of variation of call + travel minutes.
  const perVisit = pts.map((o, i) => callMinutesFor(o, 15, true) + travel.minutes[i]);
  const wSum = pts.reduce((s, o) => s + (o.visitFrequency || 1), 0) || 1;
  const wMean = pts.reduce((s, o, i) => s + (o.visitFrequency || 1) * perVisit[i], 0) / wSum;
  const wVar = pts.reduce((s, o, i) => s + (o.visitFrequency || 1) * (perVisit[i] - wMean) ** 2, 0) / wSum;
  const spread = wMean > 0 ? Math.sqrt(wVar) / wMean : 0;
  const balanceBy: "visits" | "time" = choice?.balanceBy ?? (spread > 0.2 ? "time" : "visits");
  const balanceReason = choice?.balanceBy
    ? (balanceBy === "time" ? "Your choice: days balanced by working time." : "Your choice: days balanced by visit count.")
    : balanceBy === "time"
    ? `Work per visit varies a lot here (from ${Math.round(quantile(perVisit, 0.1))} to ${Math.round(quantile(perVisit, 0.9))} minutes), so days are balanced by working time: a day of large stores or far-apart villages gets fewer calls.`
    : `Work per visit is similar across outlets (${Math.round(wMean)} minutes on average), so days are balanced by visit count.`;

  const slots = cycleWorkingDays || workingDays.length * 4;
  const headcount = chooseHeadcount(monthlyVisits, slots, band[0], band[1]);
  // Then against the shift. The forecast of a day's length holds - on
  // fifteen real markets it came within six minutes of the average day of
  // the plan that was then built - so the team can be sized on it. Days of
  // a plan come out within about half an hour of each other, so an average
  // day of 96% of the shift keeps the longest inside its quarter-hour of
  // grace: on those markets, plans at 7.7 hours had 0.3% of days over.
  const FILL = 0.96, shiftHours = wd.shiftMinutes / 60;
  const hoursAt = (k: number) => ((monthlyVisits / (k * slots)) * (callMin + travelMin) + wd.commuteMinutes + wd.breakMinutes) / 60;
  const perDayAt = (k: number) => monthlyVisits / (k * slots);
  const setTeam = (k: number, reason: string) => {
    const perDay = perDayAt(k);
    headcount.reason = reason; headcount.reps = k; headcount.visitsPerDay = Math.round(perDay * 10) / 10;
    headcount.fits = perDay >= band[0] - 1e-9 && perDay <= band[1] + 1e-9;
    if (!headcount.options.some(o => o.reps === k)) { headcount.options.push({ reps: k, visitsPerDay: headcount.visitsPerDay, fits: headcount.fits }); headcount.options.sort((x, y) => x.reps - y.reps); }
  };
  // A team whose average day would run past that gets one more rep, if one
  // more still fits the band. Visits alone put Lebanon at 8 reps and
  // 7.8-hour days; 9 is 7.0 hours. A small team has no in-between - Lagos
  // is 8.1 hours for three reps and 6.4 for four - and there the shift
  // decides, not the band: three reps had a quarter of their days over it.
  while (hoursAt(headcount.reps) > FILL * shiftHours) {
    const k = headcount.reps;
    if (perDayAt(k + 1) < band[0] * 0.9 && hoursAt(k) <= shiftHours) break;
    setTeam(k + 1, `${k + 1} reps: with ${k} the average day would be ${hoursAt(k).toFixed(1)} hours of an ${shiftHours}-hour shift; ${k + 1} gives ${hoursAt(k + 1).toFixed(1)} hours and ${perDayAt(k + 1).toFixed(1)} visits a day.`);
  }
  // And where days are balanced by working time, the fewest reps that still
  // fit are the team: aiming for the middle of the visits band left Cairo's
  // fourteen reps with 7.2-hour days where thirteen fill 7.7 of the eight.
  // (Balanced by visit count, the middle stays: every day has to land
  // inside the band, so the average needs room on both sides.)
  while (balanceBy === "time" && headcount.reps > 1) {
    const k = headcount.reps - 1;
    if (perDayAt(k) > band[1] + 1e-9 || hoursAt(k) > FILL * shiftHours) break;
    setTeam(k, `${k} reps: the fewest whose average day, ${hoursAt(k).toFixed(1)} hours and ${perDayAt(k).toFixed(1)} visits, leaves room in the ${shiftHours}-hour shift for the longer days` +
      (k > 1 && perDayAt(k - 1) <= band[1] + 1e-9 ? `; ${k - 1} would run ${hoursAt(k - 1).toFixed(1)} hours.` : "."));
  }
  const dayHours = hoursAt(headcount.reps);

  // Readiness: what to fix before rolling out.
  const checks: ScoreCheck[] = [];
  checks.push({ id: "outlets", status: "pass", title: `${fmt(pts.length)} outlets ready to plan${inp.upload?.fileName ? ` from ${inp.upload.fileName}` : ""}.`,
    detail: inp.upload?.sheetUsed && (inp.upload.otherSheets?.length ?? 0) > 0 ? `Read the sheet "${inp.upload.sheetUsed}"; the workbook also has ${inp.upload.otherSheets!.join(", ")}.` : undefined });
  if ((inp.upload?.skippedRows ?? 0) > 0) checks.push({ id: "skipped", status: "warn", title: `${fmt(inp.upload!.skippedRows!)} rows were skipped for missing names or coordinates.` });
  if (held.length > 0) checks.push({ id: "held", status: "warn", title: `${fmt(held.length)} outlet${held.length === 1 ? " is" : "s are"} far from every other outlet and will be held for review.`, detail: "Most likely wrong coordinates. The plan is built without them." });
  const assumed = inp.upload?.rowsUsingDefaultVf ?? 0;
  if (assumed > 0) checks.push({ id: "frequency", status: "warn", title: `${assumed === all.length ? "No" : `${fmt(assumed)} rows had no`} visit frequency; ${assumed === all.length ? "all outlets were" : "they were"} set to every two weeks.`, detail: "Frequency decides the team size. Add a VF column (1, 2 or 4) if that is not right." });
  else checks.push({ id: "frequency", status: "pass", title: `Visit frequency from the file: ${[vf(4) && `${fmt(vf(4))} weekly`, vf(2) && `${fmt(vf(2))} every two weeks`, vf(1) && `${fmt(vf(1))} monthly`, vf(3) && `${fmt(vf(3))} three weeks in four`].filter(Boolean).join(", ")}.` });
  checks.push(callSource === "file"
    ? { id: "calltime", status: "pass", title: `Call times from the file, ${callMin.toFixed(0)} minutes on average.` }
    : callSource === "assumed"
      ? { id: "calltime", status: "warn", title: "No call times or channels in the file: 15 minutes a call is assumed.", detail: "Add a Channel column (Supermarket, Grocery, Kiosk...) or a call-minutes column for a truer workday." }
      : { id: "calltime", status: "pass", title: `Call times set by channel, ${callMin.toFixed(0)} minutes on average.` });
  // Same name on the same spot: a list exported twice.
  const seen = new Map<string, number>();
  for (const o of pts) { const k = `${o.name.trim().toLowerCase()}|${o.latitude.toFixed(5)}|${o.longitude.toFixed(5)}`; seen.set(k, (seen.get(k) ?? 0) + 1); }
  const dups = Array.from(seen.values()).reduce((s, n) => s + (n > 1 ? n - 1 : 0), 0);
  if (dups > 0) checks.push({ id: "duplicates", status: "warn", title: `${fmt(dups)} likely duplicate${dups === 1 ? "" : "s"}: same name on the same spot.`, detail: "Remove them above before you build, or keep them if they are different shops." });
  if (!headcount.fits) checks.push({ id: "band", status: "warn", title: `No team size fits ${band[0]}-${band[1]} visits a day exactly.`, detail: headcount.reason });

  // Fixed start and end points do not change any of the above: the same
  // team, the same band, the same days. What they do change is the drive at
  // the two ends of each day, and that is said here so nobody is surprised
  // by it on the scorecard. A day's drive is the drive of where that day is
  // worked, and days follow the work, so the average is weighted by work.
  let driveFromPoints: number | null = null;
  if (inp.access && monthlyVisits > 0) {
    const work = pts.map((o, i) => (o.visitFrequency || 1) * perVisit[i]);
    const total = work.reduce((s, w) => s + w, 0);
    driveFromPoints = total > 0 ? pts.reduce((s, o, i) => s + work[i] * Math.max(0, inp.access!(o)), 0) / total : wd.commuteMinutes;
    const extra = driveFromPoints - wd.commuteMinutes;
    if (extra >= 20) {
      const withDrive = (k: number) => hoursAt(k) + extra / 60;
      let enough = 0;
      if (withDrive(headcount.reps) > shiftHours) {
        for (let k = headcount.reps + 1; k <= headcount.reps * 3 && !enough; k++) if (withDrive(k) <= FILL * shiftHours) enough = k;
      }
      checks.push({ id: "commute", status: "warn",
        title: `From the start and end points, getting to the first call and back takes about ${Math.round(driveFromPoints)} minutes of an average day; the plan allows ${wd.commuteMinutes}.`,
        detail: `The team, the territories and the days are planned exactly as with nothing fixed, so days will run about ${Math.round(extra)} minutes longer where the drive is long.`
          + (enough ? ` With ${headcount.reps} reps the average day comes to ${withDrive(headcount.reps).toFixed(1)} hours of the ${shiftHours}-hour shift; ${enough} reps would bring it back inside.` : "")
          + " A start point nearer the outlets, or reps based in the far areas, gives that time back." });
    }
  }

  const body: Record<string, unknown> = {
    workingDays, workingDaysPerWeek: workingDays.length,
    cycleMode, cycleWorkingDays, ...(cycleMode === "calendarMonth" ? { planMonth: saved?.planMonth, monthEdges: saved?.monthEdges ?? "wholeWeeks" } : {}),
    minVisitsPerDay: band[0], maxVisitsPerDay: band[1], maxHopKm, distanceMode,
    weightMode: "isolation", maxZoneRadiusKm: 30, country: guess.country, balanceBy, reps: headcount.reps,
  };

  return {
    market: { outlets: all.length, active: pts.length, heldForReview: held.length, excluded, country: guess.country, centre, radiusKm: Math.round(radiusKm * 10) / 10, neighbourKm: Math.round(neighbourKm * 1000) / 1000, character },
    frequency: { vf1: vf(1), vf2: vf(2), vf3: vf(3), vf4: vf(4), monthlyVisits, assumedRows: assumed, assumedVf: inp.upload?.defaultVisitFrequency ?? 2 },
    channels: Array.from(chCount.entries()).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, label: CHANNEL_LABELS[key], count, callMinutes: CHANNEL_CALL_MINUTES[key] })),
    call: { avgMinutes: Math.round(callMin * 10) / 10, source: callSource },
    workload: { callMinutes: Math.round(callMin * 10) / 10, travelMinutesPerCall: Math.round(travelMin * 10) / 10, sustainableCallsPerDay: sustainable, dayHoursAtBand: Math.round(dayHours * 10) / 10, shiftHours: wd.shiftMinutes / 60,
      travelFactor: wd.travelFactors && wd.travelFactors.length > 0 && plainTravelMin > 0 ? Math.round((travelMin / plainTravelMin) * 100) / 100 : 1,
      travelFactors: wd.travelFactors ?? null,
      commuteMinutes: wd.commuteMinutes, driveFromPoints: driveFromPoints == null ? null : Math.round(driveFromPoints) },
    setup: { workingDays, weekLabel: weekLabel(workingDays), weekSource, cycleMode, cycleWorkingDays, planMonth: saved?.planMonth, monthEdges: saved?.monthEdges, minVisitsPerDay: band[0], maxVisitsPerDay: band[1], bandSource, maxHopKm, distanceMode, balanceBy, balanceReason },
    headcount, checks, body,
  };
}
