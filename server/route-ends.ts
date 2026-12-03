/**
 * Fixed start and end points on the planning side: what the drive to the
 * first call and home from the last costs, which rep gets which base, and
 * whether a point a planner gave can be right for the outlets loaded.
 *
 * Without fixed points a day carries a flat allowance for getting to the
 * first call and back (WorkdayModel.commuteMinutes, half for each end).
 * A fixed point replaces its half with the real drive. Pure: distances are
 * straight lines here; the route builder prices the legs it actually drives
 * by road when a road server is in use.
 */
import { DEFAULT_WORKDAY, type WorkdayModel, type DayAccess } from "./rtm";
import { haversineKm } from "./road-distance";
import { samePoint, formatPoint, type GeoPoint, type RepEnds, type RouteEndsSetting } from "@shared/route-ends";

/** The first kilometres of a leg are town driving; the rest is open road. */
const TOWN_KM = 5;
const OPEN_ROAD_KMH = 50;

/**
 * Minutes to drive a leg to or from a fixed point: town speed for the
 * first few kilometres, open-road speed beyond. A 3 km hop across town is
 * 7 minutes, the 40 km from a depot in the next city about 55.
 */
export function legMinutes(km: number, isRoadKm: boolean, wd: WorkdayModel = DEFAULT_WORKDAY): number {
  const road = Math.max(0, isRoadKm ? km : km * wd.detourFactor);
  const town = Math.min(road, TOWN_KM);
  return (town / Math.max(1, wd.speedKmh) + (road - town) / OPEN_ROAD_KMH) * 60;
}

/** A day's fixed legs from their kilometres (or the road server's own minutes when it gave them). */
export function accessFromLegs(
  startKm: number | null, endKm: number | null, isRoadKm: boolean, wd: WorkdayModel = DEFAULT_WORKDAY,
  free?: { start?: number | null; end?: number | null },
): DayAccess {
  const side = (km: number | null, freeFlow: number | null | undefined) =>
    km == null ? null : freeFlow != null && Number.isFinite(freeFlow) ? freeFlow * wd.roadTimeFactor : legMinutes(km, isRoadKm, wd);
  return { startMinutes: side(startKm, free?.start), endMinutes: side(endKm, free?.end) };
}

/** Getting to the first call and back from the last, minutes a day, for a day worked at this spot by a rep with these points. */
export function accessMinutesFor(ends: RepEnds | null | undefined, lat: number, lng: number, wd: WorkdayModel = DEFAULT_WORKDAY): number {
  const half = wd.commuteMinutes / 2;
  const side = (p: GeoPoint | null | undefined) => (p ? legMinutes(haversineKm(p.lat, p.lng, lat, lng), false, wd) : half);
  return side(ends?.start) + side(ends?.end);
}

/**
 * The same before reps have territories: from the shared points, or from
 * the base that serves this spot best. With `someRepsUnfixed` the team is
 * larger than the bases listed, so a spot far from all of them is worked by
 * a rep with no fixed points, at the flat allowance.
 */
export function accessMinutesAt(setting: RouteEndsSetting | null | undefined, lat: number, lng: number, wd: WorkdayModel = DEFAULT_WORKDAY, someRepsUnfixed = false): number {
  if (!setting || setting.mode === "none") return wd.commuteMinutes;
  if (setting.mode === "shared") return accessMinutesFor(setting.shared, lat, lng, wd);
  let best = someRepsUnfixed ? wd.commuteMinutes : Infinity;
  for (const b of setting.bases ?? []) best = Math.min(best, accessMinutesFor(b, lat, lng, wd));
  return Number.isFinite(best) ? best : wd.commuteMinutes;
}

/**
 * The same, outlet by outlet, holding each base to the reps it has.
 *
 * "The nearest base" is not enough when a list says the city depot has
 * eight reps and the work around it needs ten: two reps' worth of that work
 * is done by reps who start somewhere else, with a longer drive. So each
 * base takes only its share of the work - its reps out of the team - and
 * every base is given a price, raised while more work wants it than its
 * reps can do, until the work settles where the whole team drives least:
 * the overflow of a full base goes to the outlets that lose least by it,
 * the ones between two bases. Reps the list does not name (a team larger
 * than the list) take work at the flat allowance.
 *
 * `work` is each outlet's minutes of work a cycle; `team` is the team size
 * when it is known, else the list is taken to be the team.
 */
export function accessByOutlet(
  setting: RouteEndsSetting | null | undefined,
  outlets: { latitude: number; longitude: number }[],
  work: number[],
  team: number | null = null,
  wd: WorkdayModel = DEFAULT_WORKDAY,
): number[] {
  if (!setting || setting.mode === "none") return outlets.map(() => wd.commuteMinutes);
  if (setting.mode === "shared") return outlets.map(o => accessMinutesFor(setting.shared, o.latitude, o.longitude, wd));
  const bases = setting.bases ?? [];
  const seats = bases.reduce((n, b) => n + b.reps, 0);
  if (bases.length === 0 || seats === 0 || outlets.length === 0) return outlets.map(() => wd.commuteMinutes);
  const size = team && team >= 1 ? team : seats;
  const F = bases.length;

  // A large market is settled block by block: outlets a few hundred metres apart are served from the
  // same base anyway, and three thousand blocks answer in a blink where fifteen thousand outlets do not.
  const blockOf = new Int32Array(outlets.length);
  let blocks: { lat: number; lng: number; work: number }[] = [];
  for (let cell = 0; ; cell = cell === 0 ? 0.003 : cell * 2) {
    const index = new Map<string, number>();
    blocks = [];
    outlets.forEach((o, i) => {
      const key = cell === 0 ? String(i) : `${Math.floor(o.latitude / cell)}:${Math.floor(o.longitude / cell)}`;
      let b = index.get(key);
      if (b === undefined) { b = blocks.length; index.set(key, b); blocks.push({ lat: 0, lng: 0, work: 0 }); }
      const w = Math.max(1e-6, work[i] ?? 0);
      blocks[b].lat += o.latitude * w; blocks[b].lng += o.longitude * w; blocks[b].work += w;
      blockOf[i] = b;
    });
    if (blocks.length <= 3000) break;
  }
  for (const b of blocks) { b.lat /= b.work; b.lng /= b.work; }
  const N = blocks.length;
  const total = blocks.reduce((t, b) => t + b.work, 0);
  const perRep = total / size;
  // What each choice can still take; the last one is the reps the list does not name.
  const room = bases.map(b => b.reps * perRep);
  const unnamed = Math.max(0, size - seats) * perRep;
  room.push(unnamed);
  const costs = blocks.map(b => {
    const c = new Float64Array(F + 1);
    for (let k = 0; k < F; k++) c[k] = accessMinutesFor(bases[k], b.lat, b.lng, wd);
    c[F] = unnamed > 0 ? wd.commuteMinutes : Infinity;
    return c;
  });

  // Prices first. Each block looks at the drive plus the price of every choice and takes the cheapest.
  // A choice asked for more work than it can take is priced up to where the work that still wants it
  // is the work it can do - the blocks that lose least by going elsewhere go - and that is repeated
  // round the choices until the prices stand still. (Each block weighs its six nearest bases and the
  // unnamed reps; the rest are too far to matter, and a long list stays quick. A price lands a little
  // above the exact figure, which settles two choices bidding for the same blocks in a few rounds.)
  const price = new Float64Array(F + 1);
  const near = Math.min(F, 6);
  const cand = costs.map(c => {
    const list = Array.from({ length: F }, (_, k) => k).sort((x, y) => c[x] - c[y] || x - y).slice(0, near);
    if (Number.isFinite(c[F])) list.push(F);
    return list;
  });
  const wanting: number[][] = Array.from({ length: F + 1 }, () => []);
  cand.forEach((list, i) => { for (const k of list) wanting[k].push(i); });
  const OVER = 1.5;
  for (let sweep = 0; sweep < 80; sweep++) {
    let moved = 0;
    for (let k = 0; k <= F; k++) {
      const who = wanting[k];
      if (who.length === 0) continue;
      // For each block, the price of k below which it takes k: what its best other choice costs, less the drive to k.
      const bid = new Float64Array(who.length);
      for (let n = 0; n < who.length; n++) {
        const i = who[n];
        let other = Infinity;
        for (const j of cand[i]) if (j !== k) { const v = costs[i][j] + price[j]; if (v < other) other = v; }
        bid[n] = other - costs[i][k];
      }
      const order = Array.from(who.keys()).sort((x, y) => bid[y] - bid[x]);
      let taken = 0, next = 0;
      for (const n of order) {
        if (!(bid[n] > 0)) break;                                                        // would not take it even free
        if (taken + blocks[who[n]].work > room[k] + 1e-9) { next = bid[n] + OVER; break; }   // the first that does not fit sets the price
        taken += blocks[who[n]].work;
      }
      moved += Math.abs(next - price[k]);
      price[k] = next;
    }
    if (moved < 0.5) break;
  }

  // Then the places are handed out for good, each base to its share. Blocks choose on the priced
  // drive, best first; one with much to lose by missing its best choice still open goes early, and
  // that is worked out again every time a base fills up.
  const priced = costs.map(c => c.map((v, k) => v + price[k]));
  const ranked = priced.map(c => Array.from({ length: F + 1 }, (_, k) => k).filter(k => Number.isFinite(c[k])).sort((x, y) => c[x] - c[y] || x - y));
  const at = new Int32Array(N);          // each block's best choice still open, as a place in its ranking
  const open = room.map(r => r > 1e-9);
  const choice = new Int32Array(N).fill(-1);
  let left = blocks.map((_, i) => i);
  while (left.length > 0) {
    const regret = new Float64Array(N);
    for (const i of left) {
      const r = ranked[i];
      while (at[i] < r.length && !open[r[at[i]]]) at[i]++;
      if (at[i] >= r.length) { regret[i] = Infinity; continue; }   // nothing open: it takes its own best, over the share
      let next = at[i] + 1;
      while (next < r.length && !open[r[next]]) next++;
      regret[i] = next < r.length ? priced[i][r[next]] - priced[i][r[at[i]]] : Infinity;
    }
    left.sort((a, b) => (regret[b] === regret[a] ? a - b : regret[b] - regret[a]));
    let n = 0;
    for (; n < left.length; n++) {
      const i = left[n], r = ranked[i];
      const k = at[i] < r.length ? r[at[i]] : r[0];
      if (k === undefined) continue;
      choice[i] = k;
      room[k] -= blocks[i].work;
      if (open[k] && room[k] <= 1e-9) { open[k] = false; n++; break; }   // a base is full: the rest choose again
    }
    left = left.slice(n);
  }
  // Each outlet's own drive from the base its block was given.
  return outlets.map((o, i) => {
    const k = choice[blockOf[i]];
    return k >= 0 && k < F ? accessMinutesFor(bases[k], o.latitude, o.longitude, wd) : wd.commuteMinutes;
  });
}

/**
 * Cheapest one-to-one assignment of rows to columns (rows <= columns), by
 * the Hungarian method. Returns the column of each row.
 */
export function assignMinCost(cost: number[][]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const m = cost[0].length;
  if (m < n) throw new Error("assignMinCost: more rows than columns");
  const u = new Float64Array(n + 1), v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1), way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(Infinity);
    const used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0 !== 0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j] > 0) out[p[j] - 1] = j - 1;
  return out;
}

export interface EndsAssignment {
  /** Each territory's start and end, in the order the territories came; null where nothing is fixed. */
  ends: (RepEnds | null)[];
  /** Territories whose rep has no fixed point because fewer reps were listed than the team has. */
  unfixed: number;
  /** Listed reps that got no territory because more were listed than the team has. */
  unused: number;
}

/**
 * Which territory each listed rep works. Territories are cut for the
 * outlets first; this then seats the reps so that, over the whole team, the
 * daily drive from their start points and back to their end points is as
 * short as it can be. Every listed rep gets a territory while there are
 * territories left; a team larger than the list leaves the rest unfixed.
 */
export function assignEnds(
  setting: RouteEndsSetting | null | undefined,
  territories: { latitude: number; longitude: number }[][],
  wd: WorkdayModel = DEFAULT_WORKDAY,
): EndsAssignment {
  const K = territories.length;
  if (!setting || setting.mode === "none") return { ends: territories.map(() => null), unfixed: K, unused: 0 };
  if (setting.mode === "shared") {
    const e = setting.shared && (setting.shared.start || setting.shared.end) ? setting.shared : null;
    return { ends: territories.map(() => (e ? { ...e } : null)), unfixed: e ? 0 : K, unused: 0 };
  }
  const seats: RepEnds[] = [];
  for (const b of setting.bases ?? []) {
    for (let i = 0; i < b.reps && seats.length < 2000; i++) seats.push({ start: b.start, end: b.end, ...(b.label ? { label: b.label } : {}) });
  }
  if (K === 0 || seats.length === 0) return { ends: territories.map(() => null), unfixed: K, unused: seats.length };
  // A territory seen from a seat: the drive on an average day there.
  const sampleOf = (t: { latitude: number; longitude: number }[]) => {
    const step = Math.max(1, Math.ceil(t.length / 60));
    return t.filter((_, i) => i % step === 0);
  };
  const samples = territories.map(sampleOf);
  const columns = Math.max(K, seats.length);
  const cost = samples.map(sample => {
    const row = new Array<number>(columns);
    for (let s = 0; s < columns; s++) {
      const seat = seats[s];
      row[s] = !seat || sample.length === 0
        ? wd.commuteMinutes
        : sample.reduce((t, o) => t + accessMinutesFor(seat, o.latitude, o.longitude, wd), 0) / sample.length;
    }
    return row;
  });
  const seatOf = assignMinCost(cost);
  const ends = seatOf.map(s => (s >= 0 && s < seats.length ? seats[s] : null));
  const used = ends.filter(Boolean).length;
  return { ends, unfixed: K - used, unused: seats.length - used };
}

export interface EndsCheck {
  /** The setting, with any point that was plainly typed longitude-first put right. */
  setting: RouteEndsSetting;
  /** Reasons the setting cannot be planned with as it stands. */
  problems: string[];
  /** Things worth a second look that do not stop a plan. */
  warnings: string[];
}

const FAR_KM = 60;      // worth a second look
const WRONG_KM = 250;   // not this market

/**
 * Holds the points against the outlets they are for. A point hundreds of
 * kilometres from every outlet is a typing mistake or last year's market;
 * one that only fits with latitude and longitude swapped is swapped.
 */
export function checkRouteEnds(setting: RouteEndsSetting, outlets: { latitude: number; longitude: number }[]): EndsCheck {
  const problems: string[] = [], warnings: string[] = [];
  if (setting.mode === "none" || outlets.length === 0) return { setting, problems, warnings };
  const step = Math.max(1, Math.ceil(outlets.length / 4000));
  const sample = outlets.filter((_, i) => i % step === 0);
  const nearestKm = (lat: number, lng: number) => {
    let best = Infinity;
    for (const o of sample) { const d = haversineKm(lat, lng, o.latitude, o.longitude); if (d < best) best = d; }
    return best;
  };
  const seen = new Map<string, GeoPoint | null>();
  const fit = (p: GeoPoint | null, what: string): GeoPoint | null => {
    if (!p) return null;
    const key = `${p.lat}:${p.lng}`;
    if (seen.has(key)) { const was = seen.get(key)!; return was ? { ...was, ...(p.label ? { label: p.label } : {}) } : p; }
    let at = p;
    let km = nearestKm(p.lat, p.lng);
    if (km > FAR_KM && Math.abs(p.lng) <= 90 && nearestKm(p.lng, p.lat) < Math.min(FAR_KM, km / 4)) {
      at = { ...p, lat: p.lng, lng: p.lat };
      km = nearestKm(at.lat, at.lng);
      warnings.push(`${what} was read as longitude, latitude and turned round: ${formatPoint(at)}.`);
    }
    seen.set(key, at);
    if (km > WRONG_KM) problems.push(`${what} (${formatPoint(at)}) is ${Math.round(km).toLocaleString("en-US")} km from the nearest outlet. Check the coordinates.`);
    else if (km > FAR_KM) warnings.push(`${what} is ${Math.round(km)} km from the nearest outlet: every day starts with that drive.`);
    return at;
  };
  const side = (e: RepEnds, name: string): RepEnds => {
    const round = samePoint(e.start, e.end);
    const start = fit(e.start, round ? `The start and end point${name}` : `The start point${name}`);
    const end = round && start ? { ...start, ...(e.end?.label ? { label: e.end.label } : {}) } : fit(e.end, `The end point${name}`);
    return { ...e, start, end };
  };
  if (setting.mode === "shared" && setting.shared) return { setting: { mode: "shared", shared: side(setting.shared, "") }, problems, warnings };
  const bases = (setting.bases ?? []).map((b, i) => ({ ...b, ...side(b, ` of ${b.label || `row ${i + 1}`}`) }));
  return { setting: { mode: "perRep", bases }, problems, warnings };
}

/** Fixed points as the stop-order code takes them. */
export function anchorsOf(ends: RepEnds | null | undefined): { start: { latitude: number; longitude: number } | null; end: { latitude: number; longitude: number } | null } | null {
  if (!ends || (!ends.start && !ends.end)) return null;
  return {
    start: ends.start ? { latitude: ends.start.lat, longitude: ends.start.lng } : null,
    end: ends.end ? { latitude: ends.end.lat, longitude: ends.end.lng } : null,
  };
}
