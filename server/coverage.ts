/**
 * Coverage on a budget.
 *
 * A universe may need seventeen reps to visit every outlet, and the budget
 * may hold eight. Stretching eight reps over everything gives days nobody
 * can work; the question is which part of the market to cover. This module
 * answers it the way a route-to-market consultant would:
 *
 *  1. The outlets are grouped into areas a planner recognises: towns,
 *     districts of the larger cities, and the villages around them, named
 *     after the places they sit in.
 *  2. Each area gets its cost - the rep-days a cycle of its visits takes:
 *     minutes in the outlets, driving between them, and for a place away
 *     from any town that could base a rep, the drive out and back.
 *  3. Each area gets its return: the people its outlets serve. People are
 *     counted where they live, on a one-kilometre population grid, and
 *     shared among the outlets around them by a retail gravity model
 *     (Huff): a household shops at the outlets near it, more at the larger
 *     ones, less the further away they are. Where the file carries sales
 *     values, those are the return instead.
 *  4. Areas are ranked by return per rep-day: high where outlets are close
 *     together (little driving) and where each one serves many people.
 *  5. The budget is placed one rep at a time. A rep is a whole person based
 *     in a town, so for every town the best connected block of areas one
 *     more rep there could work is weighed, and the rep goes where that
 *     returns the most. Each town ends with a whole number of reps and about
 *     that much work, in one piece: ground the route engine can cut into
 *     territories that do not cross.
 *
 * When the plan fixes where the reps' days start and end - one depot for
 * the team, or a point per rep - there is no question of where to base a
 * rep. Every area is then priced from those points: the drive out to it and
 * back, each day worked there, in place of the flat commute. The far side of
 * the market costs what it really costs, and a short budget stays near home.
 *
 * Pure and deterministic: outlets, places, population cells and the
 * workday model come in.
 */
import { DEFAULT_WORKDAY, kthNeighbourKm, type WorkdayModel } from "./rtm";
import type { Place } from "./places";
import type { PopulationCell } from "./population";

export interface CoverageOutlet {
  id: string; latitude: number; longitude: number;
  visitFrequency: number; callMinutes: number; value?: number | null;
}
export interface CoverageArea {
  id: string;
  /** The town it belongs to, or is worked from: the heading it is listed under. */
  city: string;
  /** "Zahle" for a whole town, "Bourj Hammoud" for a district, "Around Qana" for villages. */
  name: string;
  /** town: a whole town. district: part of a larger one. outlying: a place worked from the town, with a drive out. */
  kind: "town" | "district" | "outlying";
  outlets: number; visits: number;
  centre: { lat: number; lng: number };
  /** Minutes a cycle: in the outlets, driving between them, and driving out to the area and back. */
  callMinutes: number; travelMinutes: number; accessMinutes: number;
  repDays: number; reps: number;
  /** Share of the working time that is spent in outlets, not on the road. */
  sellingShare: number;
  /** Kilometres to the town it is worked from; 0 for the town itself. With fixed start points, kilometres from the nearest of them. */
  awayKm: number;
  /** The town it is worked from, when that is a drive away. With fixed start points, the name of the nearest. */
  workedFrom: string | null;
  /** People its outlets serve. */
  people: number;
  peoplePerRepDay: number;
  value: number | null;
  /** Return per rep-day against the whole universe's, 100 = average. */
  score: number;
  rank: number; selected: boolean;
  outletIds: string[];
}
export interface CoverageCity {
  name: string; areas: number; areasSelected: number;
  outlets: number; outletsSelected: number; reps: number; repsSelected: number;
  people: number; peopleSelected: number; score: number;
  /** Why a town that scores well is not covered, when that needs saying. */
  note: string | null;
}
export interface CoverageTotals { areas: number; outlets: number; visits: number; repDays: number; reps: number; people: number }
export interface CoveragePlan {
  budgetReps: number;
  /** all: the budget covers everything. prioritise: it does not, and `areas` says where to put it. */
  mode: "all" | "prioritise";
  basis: "population" | "value" | "density";
  /** grid: the 1 km population grid. towns: town populations, where the grid has no data. none: neither. */
  populationSource: "grid" | "towns" | "none";
  cycleDays: number;
  /** The fewest reps who could visit everything inside the shift. */
  minimumReps: number;
  /** Hours of an average day if the budgeted reps had to cover everything. */
  hoursPerDayIfAll: number;
  capacityRepDays: number;
  all: CoverageTotals;
  covered: CoverageTotals;
  /** Where the budgeted reps are based: a whole number in each town. Empty when the budget covers everything. */
  team: { city: string; reps: number }[];
  areas: CoverageArea[];
  cities: CoverageCity[];
  notes: string[];
  /** The areas are priced from the plan's fixed start and end points, not from towns that could base a rep. */
  fixedEnds: boolean;
}
export interface CoverageInput {
  outlets: CoverageOutlet[];
  places: Place[];
  /** People by square kilometre; empty where there is no grid, and town populations are used. */
  population?: PopulationCell[];
  budgetReps: number;
  cycleDays: number;
  workday?: WorkdayModel;
  /** Ceiling of the visits band, when the planner has fixed one. */
  maxVisitsPerDay?: number;
  /** A budget of this many reps or more covers everything, whatever the arithmetic here says: the team size the blueprint recommends. */
  coverAllFrom?: number;
  /**
   * When the plan fixes where days start or end: the minutes a day spent
   * getting to the first call and back from the last, for a day worked at a
   * spot. Replaces the flat commute and the drive from a base town.
   */
  dayAccess?: ((lat: number, lng: number) => number) | null;
  /** The fixed points themselves, to say how far an area is from them. */
  fixedPoints?: { lat: number; lng: number; label?: string }[];
}

const HOP_CAP_KM = 6;        // driving between calls is counted up to this, as in the blueprint
const LINK_KM = 1.0;         // outlets nearer than this are one built-up area
const MERGE_KM = 3;          // a hamlet joins the town this near
const VILLAGE_LINK_KM = 6;   // villages this near each other are one run
const ACCESS_KMH = 50;       // between towns
const REACH_KM = 6;          // how far people go to shop
const HUB_REPS = 0.6;        // a town with this much work can base a rep
const TOWN_DENSITY = 8000;   // people a square kilometre, to draw a town's footprint when there is no grid

interface Pt { i: number; x: number; y: number; w: number; call: number; travel: number; vf: number }

/** A set of points on a square grid, to find the ones near a spot without looking at all of them. */
class Grid {
  private cells = new Map<number, number[]>();
  constructor(private size: number, xs: ArrayLike<number>, ys: ArrayLike<number>, only?: (i: number) => boolean) {
    for (let i = 0; i < xs.length; i++) {
      if (only && !only(i)) continue;
      const k = this.key(Math.floor(xs[i] / size), Math.floor(ys[i] / size));
      const l = this.cells.get(k); if (l) l.push(i); else this.cells.set(k, [i]);
    }
  }
  private key(cx: number, cy: number) { return (cx + 32768) * 65536 + (cy + 32768); }
  /** Every point in the cells within `reach` cells of the spot. */
  around(x: number, y: number, visit: (i: number) => void, reach = 1) {
    const cx = Math.floor(x / this.size), cy = Math.floor(y / this.size);
    for (let dx = -reach; dx <= reach; dx++) for (let dy = -reach; dy <= reach; dy++) {
      const l = this.cells.get(this.key(cx + dx, cy + dy));
      if (l) for (const i of l) visit(i);
    }
  }
}

export function planCoverage(inp: CoverageInput): CoveragePlan {
  const wd = inp.workday ?? DEFAULT_WORKDAY;
  const D = Math.max(1, Math.round(inp.cycleDays));
  const X = Math.max(1, Math.floor(inp.budgetReps));
  // With fixed start and end points the drive to the area and back is priced area by area, so no flat commute comes off the day.
  const fixed = inp.dayAccess ?? null;
  const commute = fixed ? 0 : wd.commuteMinutes;
  const productive = wd.shiftMinutes - wd.breakMinutes - commute;          // a full day in outlets and between them
  const planned = 0.95 * wd.shiftMinutes - wd.breakMinutes - commute;      // what a day is planned to, as the blueprint does
  const os = inp.outlets;
  const n = os.length;
  const zero: CoverageTotals = { areas: 0, outlets: 0, visits: 0, repDays: 0, reps: 0, people: 0 };
  if (n === 0) {
    return { budgetReps: X, mode: "all", basis: "density", populationSource: "none", cycleDays: D, minimumReps: 0, hoursPerDayIfAll: 0,
      capacityRepDays: X * D, all: zero, covered: zero, team: [], areas: [], cities: [], notes: [], fixedEnds: !!inp.dayAccess };
  }

  // ---- the ground, in kilometres from the middle of the universe
  const lat0 = os.reduce((s, o) => s + o.latitude, 0) / n, lng0 = os.reduce((s, o) => s + o.longitude, 0) / n;
  const kx = 111 * Math.max(0.2, Math.cos((lat0 * Math.PI) / 180));
  const toX = (lng: number) => (lng - lng0) * kx, toY = (lat: number) => (lat - lat0) * 111;
  const nn = kthNeighbourKm(os, 2);
  const pts: Pt[] = os.map((o, i) => {
    const vf = Math.max(1, o.visitFrequency || 1), call = vf * Math.max(1, o.callMinutes);
    const travel = vf * (Math.min(nn[i] ?? 0, HOP_CAP_KM) * wd.detourFactor / wd.speedKmh) * 60;
    return { i, x: toX(o.longitude), y: toY(o.latitude), w: call + travel, call, travel, vf };
  });
  const px = pts.map(p => p.x), py = pts.map(p => p.y);
  const totalMinutes = pts.reduce((s, p) => s + p.w, 0);
  const dist = (a: number, b: number) => Math.hypot(px[a] - px[b], py[a] - py[b]);

  // ---- 1. built-up areas: outlets within a kilometre of each other
  const parent = pts.map((_, i) => i);
  const find = (a: number): number => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  const g1 = new Grid(LINK_KM, px, py);
  for (const p of pts) g1.around(p.x, p.y, j => { if (j > p.i && dist(p.i, j) <= LINK_KM) union(p.i, j); });
  const workByRoot = () => { const w = new Map<number, number>(); for (const p of pts) { const r = find(p.i); w.set(r, (w.get(r) ?? 0) + p.w); } return w; };
  const membersByRoot = () => { const m = new Map<number, number[]>(); for (const p of pts) { const r = find(p.i); const l = m.get(r); if (l) l.push(p.i); else m.set(r, [p.i]); } return m; };

  // A hamlet with under a rep-day of work joins the town within three kilometres.
  const g3 = new Grid(MERGE_KM, px, py);
  for (let pass = 0; pass < 6; pass++) {
    const work = workByRoot(), members = membersByRoot();
    const small = Array.from(work.entries()).filter(([, w]) => w < planned).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    let merged = 0;
    for (const [root] of small) {
      if (find(root) !== root) continue;
      let best = -1, bestD = MERGE_KM + 1e-9;
      for (const i of members.get(root) ?? []) g3.around(px[i], py[i], j => {
        if (find(j) === root) return;
        const d = dist(i, j);
        if (d < bestD - 1e-12 || (Math.abs(d - bestD) <= 1e-12 && j < best)) { bestD = d; best = j; }
      });
      if (best >= 0) { union(root, best); merged++; }
    }
    if (merged === 0) break;
  }
  // Built-up areas are fixed here: a town is one of these, whatever is grouped with it later.
  const townOf = pts.map(p => find(p.i));
  const townWork = workByRoot();

  // Villages - a few outlets each - that lie within a short drive of each other are one run.
  const isVillage = (i: number) => (townWork.get(townOf[i]) ?? 0) < 0.3 * planned;
  const g6 = new Grid(VILLAGE_LINK_KM, px, py, isVillage);
  for (const p of pts) if (isVillage(p.i)) g6.around(p.x, p.y, j => { if (j > p.i && dist(p.i, j) <= VILLAGE_LINK_KM) union(p.i, j); });
  const comps = membersByRoot();

  // ---- 2. anything large is cut into pieces of a size a planner can choose between
  const repOf = (minutes: number) => minutes / (planned * D);
  const unit = Math.min(0.25, Math.max(0.12, repOf(totalMinutes) / 60)) * planned * D;
  const groups: { comp: number; idx: number[]; parts: number }[] = [];
  for (const root of Array.from(comps.keys()).sort((a, b) => a - b)) {
    const idx = comps.get(root)!;
    const work = idx.reduce((s, i) => s + pts[i].w, 0);
    const k = work > 1.5 * unit ? Math.max(2, Math.round(work / unit)) : 1;
    if (k === 1 || idx.length < 2 * k) { groups.push({ comp: root, idx, parts: 1 }); continue; }
    // k-means on the ground, weighted by work; the first centres as far apart as they go.
    const m = idx.length;
    const ax = new Float64Array(m), ay = new Float64Array(m), aw = new Float64Array(m);
    idx.forEach((i, q) => { ax[q] = px[i]; ay[q] = py[i]; aw[q] = pts[i].w; });
    let cx0 = 0, cy0 = 0;
    for (let q = 0; q < m; q++) { cx0 += ax[q] * aw[q]; cy0 += ay[q] * aw[q]; }
    cx0 /= work; cy0 /= work;
    let first = 0, far = -1;
    for (let q = 0; q < m; q++) { const d = Math.hypot(ax[q] - cx0, ay[q] - cy0); if (d > far) { far = d; first = q; } }
    const centres: [number, number][] = [[ax[first], ay[first]]];
    const dmin = new Float64Array(m);
    for (let q = 0; q < m; q++) dmin[q] = Math.hypot(ax[q] - ax[first], ay[q] - ay[first]);
    while (centres.length < k) {
      let pick = 0, best = -1;
      for (let q = 0; q < m; q++) if (dmin[q] > best) { best = dmin[q]; pick = q; }
      centres.push([ax[pick], ay[pick]]);
      for (let q = 0; q < m; q++) { const d = Math.hypot(ax[q] - ax[pick], ay[q] - ay[pick]); if (d < dmin[q]) dmin[q] = d; }
    }
    const assign = new Int32Array(m).fill(-1);
    const sx = new Float64Array(k), sy = new Float64Array(k), sw = new Float64Array(k);
    for (let it = 0; it < 30; it++) {
      let moved = 0;
      sx.fill(0); sy.fill(0); sw.fill(0);
      for (let q = 0; q < m; q++) {
        let bj = 0, bd = Infinity;
        for (let j = 0; j < k; j++) { const dx = ax[q] - centres[j][0], dy = ay[q] - centres[j][1], d = dx * dx + dy * dy; if (d < bd) { bd = d; bj = j; } }
        if (assign[q] !== bj) { assign[q] = bj; moved++; }
        sx[bj] += ax[q] * aw[q]; sy[bj] += ay[q] * aw[q]; sw[bj] += aw[q];
      }
      for (let j = 0; j < k; j++) if (sw[j] > 0) centres[j] = [sx[j] / sw[j], sy[j] / sw[j]];
      if (moved === 0) break;
    }
    // A sliver - a few outlets cut off at the edge - goes back to the piece next to it.
    for (;;) {
      sx.fill(0); sy.fill(0); sw.fill(0);
      for (let q = 0; q < m; q++) { const j = assign[q]; sx[j] += ax[q] * aw[q]; sy[j] += ay[q] * aw[q]; sw[j] += aw[q]; }
      const live: number[] = []; for (let j = 0; j < k; j++) if (sw[j] > 0) { live.push(j); centres[j] = [sx[j] / sw[j], sy[j] / sw[j]]; }
      const thin = live.filter(j => sw[j] < 0.3 * unit).sort((u, v) => sw[u] - sw[v] || u - v)[0];
      if (thin === undefined || live.length < 2) break;
      let to = -1, bd = Infinity;
      for (const j of live) { if (j === thin) continue; const d = Math.hypot(centres[j][0] - centres[thin][0], centres[j][1] - centres[thin][1]); if (d < bd) { bd = d; to = j; } }
      for (let q = 0; q < m; q++) if (assign[q] === thin) assign[q] = to;
    }
    const split: number[][] = centres.map(() => []);
    idx.forEach((i, q) => split[assign[q]].push(i));
    const parts = split.filter(p => p.length > 0);
    for (const part of parts) groups.push({ comp: root, idx: part, parts: parts.length });
  }

  // ---- 3. the people each outlet serves
  // Outlets by square kilometre, with their pull: the minutes a month a rep spends in them.
  const binKey = (bx: number, by: number) => (bx + 32768) * 65536 + (by + 32768);
  const bins = new Map<number, { x: number; y: number; pull: number; got: number; idx: number[] }>();
  for (const p of pts) {
    const k = binKey(Math.floor(p.x), Math.floor(p.y));
    const b = bins.get(k);
    if (b) { b.x += p.x * p.call; b.y += p.y * p.call; b.pull += p.call; b.idx.push(p.i); }
    else bins.set(k, { x: p.x * p.call, y: p.y * p.call, pull: p.call, got: 0, idx: [p.i] });
  }
  for (const b of Array.from(bins.values())) { b.x /= b.pull; b.y /= b.pull; }
  const reach = Math.ceil(REACH_KM);
  /** Share a cell's people among the outlets within reach: by their pull, over the square of the distance. */
  const share = (cells: { x: number; y: number; people: number }[]) => {
    let reached = 0;
    const found: { b: { got: number }; w: number }[] = [];
    for (const c of cells) {
      const bx = Math.floor(c.x), by = Math.floor(c.y);
      found.length = 0; let sum = 0;
      for (let dx = -reach; dx <= reach; dx++) for (let dy = -reach; dy <= reach; dy++) {
        const b = bins.get(binKey(bx + dx, by + dy));
        if (!b) continue;
        const d = Math.hypot(b.x - c.x, b.y - c.y);
        if (d > REACH_KM) continue;
        const w = b.pull / (d + 0.5) ** 2;
        found.push({ b, w }); sum += w;
      }
      if (sum > 0) { reached += c.people; for (const f of found) f.b.got += c.people * (f.w / sum); }
    }
    return reached;
  };
  let source: CoveragePlan["populationSource"] = "none";
  if (share((inp.population ?? []).map(c => ({ x: toX(c.lng), y: toY(c.lat), people: c.people }))) > 0) source = "grid";
  else {
    // No grid here: a town's people are spread over the ground a town of its size takes up.
    const cells: { x: number; y: number; people: number }[] = [];
    for (const t of inp.places) {
      if (!(t.population > 0) || t.kind === "X") continue;
      const tx = toX(t.lng), ty = toY(t.lat), r = Math.max(1.5, Math.sqrt(t.population / (Math.PI * TOWN_DENSITY)));
      const spots: [number, number][] = [];
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) if (Math.hypot(dx, dy) <= r) spots.push([tx + dx, ty + dy]);
      for (const [sx, sy] of spots) cells.push({ x: sx, y: sy, people: t.population / spots.length });
    }
    if (share(cells) > 0) source = "towns";
  }
  const peopleOf = new Array<number>(n).fill(0);
  for (const b of Array.from(bins.values())) for (const i of b.idx) peopleOf[i] = b.got * (pts[i].call / b.pull);
  // People for each minute a rep sells in the outlet, against the universe's middle. An outlet is
  // not counted for more than four times that: the file is not every shop in the market, so one
  // outlet alone in a crowded district does not serve all of it.
  const hasValues = os.filter(o => o.value != null && o.value > 0).length >= 0.8 * n;
  const byRatio = pts.map(p => ({ r: peopleOf[p.i] / p.call, w: p.call })).sort((a, b) => a.r - b.r);
  let half = byRatio.reduce((s, k) => s + k.w, 0) / 2, mid = 0;
  for (const k of byRatio) { half -= k.w; mid = k.r; if (half <= 0) break; }
  if (mid > 0) for (const p of pts) peopleOf[p.i] = Math.min(peopleOf[p.i], 4 * mid * p.call);
  const basis: CoveragePlan["basis"] = hasValues ? "value" : source === "none" || mid <= 0 ? "density" : "population";
  // What an outlet is worth to the ranking: its selling time, weighted by the people it serves.
  // With diminishing returns - four times the people counts double - and never under half.
  const worthOf = (p: Pt) => basis === "value" ? Math.max(0, os[p.i].value ?? 0)
    : basis === "density" ? p.call
    : Math.max(0.5, Math.sqrt(peopleOf[p.i] / p.call / mid)) * p.call;

  // ---- 4. names, from the places on the ground
  const places = inp.places.map(p => ({ ...p, x: toX(p.lng), y: toY(p.lat) }));
  const rankOfKind: Record<string, number> = { C: 4, A: 3, a: 2, P: 1, X: 0, L: 0 };
  // The town a built-up area is: the largest place that has outlets of it within a kilometre and a half.
  const townName = new Map<number, { name: string; population: number; rank: number }>();
  for (const pl of places) {
    if (pl.kind === "X" || pl.kind === "L") continue;
    const touched = new Set<number>();
    g1.around(pl.x, pl.y, j => { if (Math.hypot(px[j] - pl.x, py[j] - pl.y) <= 1.5) touched.add(townOf[j]); }, 2);
    for (const t of Array.from(touched)) {
      const cur = townName.get(t), rank = rankOfKind[pl.kind] ?? 0;
      if (!cur || pl.population > cur.population || (pl.population === cur.population && (rank > cur.rank || (rank === cur.rank && pl.name < cur.name)))) townName.set(t, { name: pl.name, population: pl.population, rank });
    }
  }
  const pg = new Grid(2, places.map(p => p.x), places.map(p => p.y));
  /** The nearest place to a spot within `maxKm`, any kind, skipping `not`. */
  const nearestPlace = (x: number, y: number, maxKm: number, not = "") => {
    let best = "", bd = maxKm;
    pg.around(x, y, j => {
      const pl = places[j]; if (pl.name === not) return;
      // A place with a known population, or a town, is the better name of two at a like distance.
      const d = Math.hypot(pl.x - x, pl.y - y) * (pl.kind === "L" ? 1.4 : 1) * (pl.population > 0 ? 0.75 : 1);
      if (d < bd - 1e-12 || (Math.abs(d - bd) <= 1e-12 && pl.name < best)) { bd = d; best = pl.name; }
    }, Math.ceil(maxKm / 2));
    return best;
  };
  const at = (cx: number, cy: number) => `${(lat0 + cy / 111).toFixed(2)}, ${(lng0 + cx / kx).toFixed(2)}`;
  const centreOf = (idx: number[]) => {
    const w = idx.reduce((s, i) => s + pts[i].w, 0);
    const cx = idx.reduce((s, i) => s + px[i] * pts[i].w, 0) / w, cy = idx.reduce((s, i) => s + py[i] * pts[i].w, 0) / w;
    return { cx, cy, w, radius: Math.sqrt(idx.reduce((s, i) => s + ((px[i] - cx) ** 2 + (py[i] - cy) ** 2) * pts[i].w, 0) / w) };
  };
  const compass = (dx: number, dy: number) => ["east", "north-east", "north", "north-west", "west", "south-west", "south", "south-east"][Math.round((((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360) / 45) % 8];

  // ---- 5. towns that could base a rep; everything else is worked from the nearest of them
  let bases = Array.from(townWork.entries()).filter(([, w]) => repOf(w) >= HUB_REPS).map(([c]) => c).sort((a, b) => a - b);
  if (bases.length === 0) bases = [Array.from(townWork.entries()).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]];
  const baseAt = new Map(bases.map((h, k) => [h, k]));
  const baseCity = bases.map(h => {
    const c = centreOf(pts.filter(p => townOf[p.i] === h).map(p => p.i));
    return (townName.get(h)?.name ?? nearestPlace(c.cx, c.cy, 10)) || `Area at ${at(c.cx, c.cy)}`;
  });

  // ---- 6. the areas, as they stand whatever the budget
  const draft = groups.map((g, gi) => {
    const p = g.idx.map(i => pts[i]);
    const { cx, cy, w, radius } = centreOf(g.idx);
    const towns = Array.from(new Set(g.idx.map(i => townOf[i])));
    const own = towns.map(t => baseAt.get(t)).find(k => k !== undefined) ?? -1;      // the base town it is part of, if any
    return { gi, g, p, w, cx, cy, radius, towns, own, call: p.reduce((s, q) => s + q.call, 0), travel: p.reduce((s, q) => s + q.travel, 0),
      maxVf: p.reduce((m, q) => Math.max(m, q.vf), 1), worth: p.reduce((s, q) => s + worthOf(q), 0), people: p.reduce((s, q) => s + peopleOf[q.i], 0),
      toBase: new Float64Array(bases.length).fill(Infinity), city: "", name: "", kind: "outlying" as CoverageArea["kind"] };
  });
  // How far each area is from each base town: from its middle to the town's nearest outlet.
  for (const h of pts) {
    const k = baseAt.get(townOf[h.i]); if (k === undefined) continue;
    for (const a of draft) { const d = Math.hypot(h.x - a.cx, h.y - a.cy); if (d < a.toBase[k]) a.toBase[k] = d; }
  }
  for (const a of draft) if (a.own >= 0) a.toBase[a.own] = 0;
  // With fixed points: each area's daily drive from them and back, and how far it is from the nearest.
  const fixedAt = fixed ? draft.map(a => Math.max(0, fixed(lat0 + a.cy / 111, lng0 + a.cx / kx))) : null;
  const fixedFrom = draft.map(a => {
    let km = Infinity, label: string | null = null;
    for (const p of inp.fixedPoints ?? []) { const d = Math.hypot(toX(p.lng) - a.cx, toY(p.lat) - a.cy); if (d < km) { km = d; label = p.label ?? null; } }
    return { km: Number.isFinite(km) ? km : 0, label };
  });
  /** The drive a cycle of an area's visits costs: from a base town `awayKm` off, or from the fixed points. */
  const accessOf = (a: typeof draft[number], awayKm: number) => {
    if (fixedAt) {
      // A day there has what the drive leaves of it; that sets how many days the area takes.
      const perDay = fixedAt[a.gi];
      return Math.max(a.w / Math.max(60, productive - perDay), Math.min(a.maxVf, D)) * perDay;
    }
    // Away from its base: the drive out and back, each day worked there.
    const trips = Math.max(a.w / productive, Math.min(a.maxVf, D));
    return awayKm > 0 ? trips * 2 * (awayKm * wd.detourFactor / ACCESS_KMH) * 60 : 0;
  };
  /** Where an area is worked from, and what the drive costs, given the towns that base a rep. */
  const place = (a: typeof draft[number], open: boolean[]) => {
    let k = -1, awayKm = Infinity;
    for (let j = 0; j < bases.length; j++) if (open[j] && a.toBase[j] < awayKm) { awayKm = a.toBase[j]; k = j; }
    if (!isFinite(awayKm)) awayKm = 0;
    return { base: k, awayKm, access: accessOf(a, awayKm) };
  };
  const everyBase = bases.map(() => true);
  for (const a of draft) {
    const home = place(a, everyBase);
    a.city = baseCity[home.base] ?? "";
    if (a.own >= 0 && a.g.parts === 1) { a.name = a.city; a.kind = "town"; }
    else if (a.own >= 0) {
      a.kind = "district";
      const whole = centreOf(comps.get(a.g.comp)!);
      const off = Math.hypot(a.cx - whole.cx, a.cy - whole.cy);
      const far = nearestPlace(a.cx, a.cy, 3, a.city);
      a.name = nearestPlace(a.cx, a.cy, Math.max(1, 0.75 * a.radius), a.city) || (off < 0.3 * whole.radius ? "Centre" : far ? `Towards ${far}` : `The ${compass(a.cx - whole.cx, a.cy - whole.cy)}`);
    } else {
      // Its own town if it is one, the largest among its villages if it is several.
      const own = a.towns.map(t => townName.get(t)).filter((t): t is NonNullable<typeof t> => !!t).sort((u, v) => v.population - u.population || v.rank - u.rank || (u.name < v.name ? -1 : 1))[0];
      const label = own?.name ?? nearestPlace(a.cx, a.cy, 5);
      a.name = !label ? `Outlets at ${at(a.cx, a.cy)}` : a.towns.length > 1 ? `Around ${label}` : own ? label : `Near ${label}`;
    }
  }
  // No two areas of a town under the same name.
  const seen = new Map<string, number>();
  for (const a of [...draft].sort((u, v) => v.w - u.w || u.gi - v.gi)) {
    const key = `${a.city}|${a.name}`, k = (seen.get(key) ?? 0) + 1;
    seen.set(key, k); if (k > 1) a.name = `${a.name} ${k}`;
  }

  // ---- 7. the budget, one rep at a time
  const capacity = X * D * planned;
  const visitCap = inp.maxVisitsPerDay && inp.maxVisitsPerDay > 0 ? X * D * inp.maxVisitsPerDay : Infinity;
  const visitsOf = (a: typeof draft[number]) => a.p.reduce((s, q) => s + q.vf, 0);
  // Everything, with every town that could base a rep basing one: what the universe needs.
  const atHome = draft.map(a => place(a, everyBase));
  const fullCost = draft.reduce((s, a, i) => s + a.w + atHome[i].access, 0);
  const meanReturn = fullCost > 0 ? draft.reduce((s, a) => s + a.worth, 0) / fullCost : 0;
  const usualShare = fullCost > 0 ? draft.reduce((s, a) => s + a.call, 0) / fullCost : 1;
  const enough = inp.coverAllFrom !== undefined && X >= inp.coverAllFrom;
  const mode: CoveragePlan["mode"] = !enough && (fullCost > capacity + 1e-6 || draft.reduce((s, a) => s + visitsOf(a), 0) > visitCap + 1e-6) ? "prioritise" : "all";

  let placed = atHome;
  let chosen = draft.map(() => true);
  let order = draft.map((_, i) => i);
  const rateOf = (i: number) => draft[i].worth / (draft[i].w + placed[i].access);
  const repsAt = bases.map(() => 0);
  if (mode === "prioritise") {
    // Reps are whole people, each based in a town. So the budget is placed one rep at a time:
    // for every town, the best areas within reach that one more rep there could work - its own
    // districts, the places around it, a neighbouring town that has no rep - and the rep goes
    // where that returns the most. A town therefore ends with a whole number of reps and about
    // that much work, which is what lets the plan give each rep a territory of their own.
    const repMinutes = planned * D, repVisits = inp.maxVisitsPerDay && inp.maxVisitsPerDay > 0 ? D * inp.maxVisitsPerDay : Infinity;
    const from = (i: number, k: number) => {
      const a = draft[i], awayKm = a.toBase[k];
      return { base: k, awayKm, access: accessOf(a, awayKm) };
    };
    const workedFrom = draft.map(() => -1);
    // Which areas touch: a rep's districts are neighbours of each other, so their month is one
    // piece of the town and not the best blocks wherever they lie.
    const areaOf = new Int32Array(n);
    draft.forEach((a, i) => { for (const q of a.p) areaOf[q.i] = i; });
    const touches = draft.map(() => new Set<number>());
    for (const p of pts) g1.around(p.x, p.y, j => { if (areaOf[j] !== areaOf[p.i] && dist(p.i, j) <= LINK_KM) touches[areaOf[p.i]].add(areaOf[j]); });
    /** What a rep based in town k could still take: each area with its cost from there. */
    const within = (k: number) => {
      const can = new Map<number, { cost: number; rate: number }>();
      draft.forEach((a, i) => {
        if (workedFrom[i] >= 0) return;
        // An area is worked from the nearest town that has a rep, or would have with this one.
        for (let j = 0; j < bases.length; j++) if (j !== k && repsAt[j] > 0 && a.toBase[j] < a.toBase[k] - 1e-9) return;
        const cost = a.w + from(i, k).access;
        // A place where a rep would sell for less than half the usual share of the day - a shop
        // or two a long drive out - is not covered on a short budget.
        if (a.call / cost < 0.5 * usualShare) return;
        can.set(i, { cost, rate: a.worth / cost });
      });
      return { can, byRate: Array.from(can.keys()).sort((u, v) => can.get(v)!.rate - can.get(u)!.rate || draft[u].gi - draft[v].gi) };
    };
    // A district may join what a town's reps cover when it touches it: the covered part of a town
    // grows outward as one piece, with no islands. A place out of town is its own trip, and may always join.
    const joins = (i: number, k: number, more: number[]) =>
      draft[i].own < 0 || more.some(m => touches[m].has(i)) || draft.some((_, m) => workedFrom[m] === k && touches[m].has(i));
    /** The areas one more rep based in town k would take, and what they return. */
    const oneMore = (k: number, atLeast: number) => {
      const { can, byRate } = within(k);
      const started = workedFrom.some((b, m) => b === k && draft[m].own >= 0);
      let best: { k: number; ids: number[]; worth: number; used: number } | null = null;
      // Start from each of the best few areas - next to what the town's reps already cover, if
      // they cover any - and grow round it: the nearest area that joins, as long as it is at
      // least half as good as where the rep started. Nearest, not best: a rep's month is then a
      // compact block the route engine can cut clean territories from, not a string of the best
      // districts across town.
      for (const seed of byRate.filter(i => !started || joins(i, k, [])).slice(0, 4)) {
        const ids = [seed], inIt = new Set(ids);
        let used = can.get(seed)!.cost, visits = visitsOf(draft[seed]), worth = draft[seed].worth;
        if (used > repMinutes + 1e-6 || visits > repVisits + 1e-6) continue;
        const sx = draft[seed].cx, sy = draft[seed].cy;
        for (;;) {
          let next = -1, nearest = Infinity;
          for (const i of byRate) {
            if (inIt.has(i)) continue;
            const c = can.get(i)!;
            if (c.rate < 0.5 * can.get(seed)!.rate) break;
            if (used + c.cost > repMinutes + 1e-6 || visits + visitsOf(draft[i]) > repVisits + 1e-6) continue;
            if (!joins(i, k, ids)) continue;
            const d = Math.hypot(draft[i].cx - sx, draft[i].cy - sy);
            if (d < nearest - 1e-9) { nearest = d; next = i; }
          }
          if (next < 0) break;
          ids.push(next); inIt.add(next); used += can.get(next)!.cost; visits += visitsOf(draft[next]); worth += draft[next].worth;
        }
        if (used >= atLeast * repMinutes && (!best || worth > best.worth + 1e-9)) best = { k, ids, worth, used };
      }
      return best;
    };
    chosen = draft.map(() => false);
    const usedAt = bases.map(() => 0), visitsAt = bases.map(() => 0);
    for (let rep = 0; rep < X; rep++) {
      // A rep is placed only where there is most of a month's work for them; the last resort,
      // when nowhere has that much left, is the best of what remains.
      let best: NonNullable<ReturnType<typeof oneMore>> | null = null;
      for (const atLeast of [HUB_REPS, 0]) {
        // The same areas can be reached from two towns: the nearer one bases the rep.
        for (let k = 0; k < bases.length; k++) { const c = oneMore(k, atLeast); if (c && (!best || c.worth > best.worth + 1e-9 || (c.worth > best.worth - 1e-9 && c.used < best.used - 1e-9))) best = c; }
        if (best) break;
      }
      if (!best) break;
      for (const i of best.ids) { chosen[i] = true; workedFrom[i] = best.k; visitsAt[best.k] += visitsOf(draft[i]); }
      usedAt[best.k] += best.used;
      repsAt[best.k]++;
    }
    // Then each town's reps are filled up: whatever still joins and fits goes in, best first, so
    // that reps have full months of much the same size wherever they are based.
    for (let k = 0; k < bases.length; k++) {
      if (repsAt[k] === 0) continue;
      for (;;) {
        const { can, byRate } = within(k);
        const next = byRate.find(i => usedAt[k] + can.get(i)!.cost <= repsAt[k] * repMinutes + 1e-6 && visitsAt[k] + visitsOf(draft[i]) <= repsAt[k] * repVisits + 1e-6 && joins(i, k, []));
        if (next === undefined) break;
        chosen[next] = true; workedFrom[next] = k; usedAt[k] += can.get(next)!.cost; visitsAt[k] += visitsOf(draft[next]);
      }
    }
    // What is covered is shown as it will be worked. What is left out is shown as it would be with a
    // rep based in its own town: what it would take to add it, not what it costs from far away.
    placed = draft.map((_, i) => (chosen[i] ? from(i, workedFrom[i]) : atHome[i]));
    const picked = (i: number) => (chosen[i] ? 0 : 1);
    order.sort((u, v) => picked(u) - picked(v) || rateOf(v) - rateOf(u) || draft[v].p.length - draft[u].p.length || draft[u].gi - draft[v].gi);
  } else {
    order.sort((u, v) => rateOf(v) - rateOf(u) || draft[v].p.length - draft[u].p.length || draft[u].gi - draft[v].gi);
  }

  const costOf = new Map<string, number>(), worthOfArea = new Map<string, number>();
  const areas: CoverageArea[] = order.map((i, at) => {
    const a = draft[i], id = `a${a.gi + 1}`;
    const cost = a.w + placed[i].access;
    const repDays = cost / planned;
    costOf.set(id, cost); worthOfArea.set(id, a.worth);
    return {
      id, city: a.city, name: a.name, kind: a.kind,
      outlets: a.p.length, visits: visitsOf(a),
      centre: { lat: lat0 + a.cy / 111, lng: lng0 + a.cx / kx },
      callMinutes: Math.round(a.call), travelMinutes: Math.round(a.travel), accessMinutes: Math.round(placed[i].access),
      repDays: Math.round(repDays * 10) / 10, reps: Math.round((repDays / D) * 100) / 100,
      sellingShare: Math.round((a.call / cost) * 100) / 100,
      awayKm: Math.round((fixedAt ? (fixedFrom[i].km > 3 ? fixedFrom[i].km : 0) : placed[i].awayKm) * 10) / 10,
      workedFrom: fixedAt ? (fixedFrom[i].km > 3 ? fixedFrom[i].label ?? "the start point" : null) : placed[i].awayKm > 0 ? baseCity[placed[i].base] ?? null : null,
      people: Math.round(a.people), peoplePerRepDay: Math.round(a.people / Math.max(1e-9, repDays)),
      value: hasValues ? Math.round(a.p.reduce((s, q) => s + Math.max(0, os[q.i].value ?? 0), 0)) : null,
      score: meanReturn > 0 ? Math.round(((a.worth / cost) / meanReturn) * 100) : 100,
      rank: at + 1, selected: chosen[i],
      outletIds: a.p.map(q => os[q.i].id),
    };
  });

  const total = (list: CoverageArea[]): CoverageTotals => {
    const minutes = list.reduce((s, a) => s + costOf.get(a.id)!, 0);
    return { areas: list.length, outlets: list.reduce((s, a) => s + a.outlets, 0), visits: list.reduce((s, a) => s + a.visits, 0),
      repDays: Math.round((minutes / planned) * 10) / 10, reps: Math.round((minutes / planned / D) * 100) / 100, people: list.reduce((s, a) => s + a.people, 0) };
  };
  // The towns, for the heading each area is listed under: best first.
  const byCity = new Map<string, CoverageArea[]>();
  for (const a of areas) { const l = byCity.get(a.city); if (l) l.push(a); else byCity.set(a.city, [a]); }
  const lowestIn = areas.filter(a => a.selected).reduce((m, a) => Math.min(m, a.score), Infinity);
  const repsOf = (list: CoverageArea[]) => Math.round((list.reduce((s, a) => s + costOf.get(a.id)!, 0) / planned / D) * 100) / 100;
  const cities: CoverageCity[] = Array.from(byCity.entries()).map(([name, list]) => {
    const sel = list.filter(a => a.selected);
    const cost = list.reduce((s, a) => s + costOf.get(a.id)!, 0), worth = list.reduce((s, a) => s + worthOfArea.get(a.id)!, 0);
    return { name, areas: list.length, areasSelected: sel.length,
      outlets: list.reduce((s, a) => s + a.outlets, 0), outletsSelected: sel.reduce((s, a) => s + a.outlets, 0),
      reps: repsOf(list), repsSelected: repsOf(sel),
      people: list.reduce((s, a) => s + a.people, 0), peopleSelected: sel.reduce((s, a) => s + a.people, 0),
      score: meanReturn > 0 && cost > 0 ? Math.round(((worth / cost) / meanReturn) * 100) : 100,
      // Left out though part of it scores as well as what is covered: a rep is a whole person.
      note: mode === "prioritise" && sel.length === 0 && list.some(a => a.score > lowestIn) && bases.some((_, k) => baseCity[k] === name)
        ? "A rep based here would return less than the reps placed elsewhere." : null };
  }).sort((u, v) => v.repsSelected - u.repsSelected || v.score - u.score || v.outlets - u.outlets || (u.name < v.name ? -1 : 1));

  const notes: string[] = [];
  if (basis === "value") notes.push("Areas are ranked on the sales values in your file, per rep-day.");
  if (basis === "density") notes.push("There are no population figures for this market, so areas are ranked on how much of a rep's day they turn into selling time.");
  if (source === "towns" && basis === "population") notes.push("There is no population grid for this country; people are estimated from the populations of its towns.");
  if (fixedAt) notes.push("Each area is priced with the drive from your start points and back to your end points, every day it is worked.");
  return {
    budgetReps: X, mode, basis, populationSource: source, cycleDays: D,
    minimumReps: Math.max(1, Math.ceil(fullCost / (planned * D) - 1e-9)),
    hoursPerDayIfAll: Math.round(((fullCost / (X * D) + commute + wd.breakMinutes) / 60) * 10) / 10,
    capacityRepDays: X * D,
    all: { areas: draft.length, outlets: n, visits: draft.reduce((s, a) => s + visitsOf(a), 0), repDays: Math.round((fullCost / planned) * 10) / 10,
      reps: Math.round((fullCost / planned / D) * 100) / 100, people: Math.round(draft.reduce((s, a) => s + a.people, 0)) },
    covered: total(areas.filter(a => a.selected)),
    team: bases.map((_, k) => ({ city: baseCity[k], reps: repsAt[k] })).filter(t => t.reps > 0).sort((u, v) => v.reps - u.reps || (u.city < v.city ? -1 : 1)),
    areas, cities, notes, fixedEnds: !!fixedAt,
  };
}
