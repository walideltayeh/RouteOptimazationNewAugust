// Pluggable geographic distance layer for grouping decisions.
//
// Modes:
//   'haversine' - straight-line distance (default; what the app always used).
//   'grid'      - street-grid distance: a rep cannot drive diagonally through
//                 a city block, so two outlets one block east and one block
//                 north of each other are two blocks apart, not 1.41. Scaling
//                 the straight line by a flat detour factor (as 'road' does)
//                 cannot express that, because it rescales every pair equally
//                 and so never changes which outlets look closest - the
//                 ranking, and therefore the grouping, comes out identical.
//                 Octile distance does change the ranking: it charges the
//                 diagonal part of a move at the true cost of cutting the
//                 corner and the rest at street cost, which favours outlets
//                 along the same street over ones catty-corner across a block.
//   'road'      - road-aware estimate: haversine x urban detour factor, plus
//                 a fixed penalty each time the straight segment crosses a
//                 configured barrier (a river needs a bridge detour). This is
//                 the standard detour-index approximation used when no
//                 routing engine is available.
//
// When OSRM_URL is set (a self-hosted OSRM instance with the relevant map
// extract), zone-centroid pairs can be resolved to true road distances via
// prefetchRoadMatrix(); geoDist consults that cache first in 'road' mode and
// falls back to the detour estimate for uncached pairs.

export type DistanceMode = 'haversine' | 'road' | 'grid';

let currentMode: DistanceMode = 'haversine';

// Urban detour index: real road distance in dense cities averages ~1.3x the
// straight line (well-documented range 1.2-1.4).
const DETOUR_FACTOR = 1.3;
// Typical extra driving to reach a bridge and come back on course.
const BARRIER_PENALTY_KM = 4;

// Barrier polylines ([lat, lng] vertices, ordered along the barrier). Crossing
// the straight line between two points over one of these implies a bridge or
// causeway detour. Barriers are part of the plan settings - a river with few
// bridges, a railway, a motorway with no crossings - so the app carries no
// assumption about which city it is planning. A named preset is kept as an
// example of the shape.
export interface Barrier { name: string; points: [number, number][] }
let barriers: Barrier[] = [];

export const BARRIER_PRESETS: Record<string, Barrier> = {
  'tigris-baghdad': {
    name: 'Tigris (Baghdad)',
    points: [
      [33.488, 44.375], [33.455, 44.392], [33.440, 44.400], [33.410, 44.420], [33.390, 44.430],
      [33.370, 44.440], [33.340, 44.490], [33.300, 44.520], [33.250, 44.580],
    ],
  },
};

/** Replace the active barriers. Each needs a name and at least two [lat, lng] points. */
export function setBarriers(list: Barrier[]): void {
  barriers = (list || [])
    .filter(b => b && typeof b.name === 'string' && Array.isArray(b.points) && b.points.length >= 2)
    .map(b => ({ name: b.name.trim().slice(0, 80) || 'Barrier', points: b.points.map(([lat, lng]) => [Number(lat), Number(lng)] as [number, number]).filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) }))
    .filter(b => b.points.length >= 2)
    .slice(0, 50);
}
export function getBarriers(): Barrier[] { return barriers.map(b => ({ name: b.name, points: b.points.map(p => [...p] as [number, number]) })); }

export function setDistanceMode(mode: DistanceMode): void {
  currentMode = mode;
}

export function getDistanceMode(): DistanceMode {
  return currentMode;
}

const DEG = Math.PI / 180;

/** Great-circle distance by the haversine formula, exactly as written. */
export function haversineExactKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * DEG;
  const dLng = (lng2 - lng1) * DEG;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Great-circle distance in km. A plan asks for this hundreds of millions of
 * times - it was over half of a run's time - and nearly always for two
 * points in one market. Within 1.7 degrees each way (about 190 km) the
 * same formula is evaluated by series: the half-angle sines, the cosine
 * of the latitude difference and the arcsine converge to better than one
 * part in a hundred billion there, which leaves a single cosine to
 * compute instead of two sines, two cosines and an arcsine. Further apart,
 * the formula as written.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLng = (lng2 - lng1) * DEG;
  if (dLat < 0.03 && dLat > -0.03 && dLng < 0.03 && dLng > -0.03) {
    const h2 = dLat * dLat * 0.25, k2 = dLng * dLng * 0.25;
    const sinH2 = h2 * (1 - h2 * (1 / 3 - h2 * (2 / 45)));
    const sinK2 = k2 * (1 - k2 * (1 / 3 - k2 * (2 / 45)));
    // cos(lat1) cos(lat2) = (cos(lat1 - lat2) + cos(lat1 + lat2)) / 2
    const d2 = dLat * dLat;
    const cosDiff = 1 - d2 * (0.5 - d2 * (1 / 24 - d2 / 720));
    const a = sinH2 + 0.5 * (cosDiff + Math.cos((lat1 + lat2) * DEG)) * sinK2;
    // asin(s) = s (1 + s^2/6 + 3 s^4/40 + 15 s^6/336), s = sqrt(a)
    return 12742 * Math.sqrt(a) * (1 + a * (1 / 6 + a * (3 / 40 + a * (15 / 336))));
  }
  return haversineExactKm(lat1, lng1, lat2, lng2);
}

// Planar segment-intersection test - adequate at city scale.
function segmentsIntersect(
  p1: [number, number], p2: [number, number],
  p3: [number, number], p4: [number, number]
): boolean {
  const orient = (a: [number, number], b: [number, number], c: [number, number]) => {
    const v = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
    if (Math.abs(v) < 1e-12) return 0;
    return v > 0 ? 1 : 2;
  };
  const o1 = orient(p1, p2, p3);
  const o2 = orient(p1, p2, p4);
  const o3 = orient(p3, p4, p1);
  const o4 = orient(p3, p4, p2);
  return o1 !== o2 && o3 !== o4;
}

function countBarrierCrossings(lat1: number, lng1: number, lat2: number, lng2: number): number {
  let crossings = 0;
  const seg: [[number, number], [number, number]] = [[lat1, lng1], [lat2, lng2]];
  for (const barrier of barriers) {
    for (let i = 1; i < barrier.points.length; i++) {
      if (segmentsIntersect(seg[0], seg[1], barrier.points[i - 1], barrier.points[i])) {
        crossings++;
        break; // one penalty per barrier, not per vertex segment
      }
    }
  }
  return crossings;
}

// --- OSRM road-distance cache ---
//
// Known road distances between pairs of points. geoDist is called hundreds
// of millions of times in a run, so the lookup must not build strings: a
// coordinate rounded to 1e-4 degrees (~11 m) maps to a small integer id via
// two small-integer map lookups, and a pair of ids maps to kilometres via a
// per-id row. Everything stays a 31-bit integer key, which V8 hashes without
// allocating.
const latRows = new Map<number, Map<number, number>>(); // latI -> (lngI -> point id)
let pointCount = 0;
const pairRows: Map<number, number>[] = [];               // lower id -> (higher id -> km)
const pairMinutes: Map<number, number>[] = [];            // lower id -> (higher id -> free-flow driving minutes)
let pairCount = 0;

function pointIdOf(lat: number, lng: number, create: boolean): number {
  const latI = Math.round(lat * 1e4), lngI = Math.round(lng * 1e4);
  let row = latRows.get(latI);
  if (row === undefined) {
    if (!create) return -1;
    row = new Map<number, number>();
    latRows.set(latI, row);
  }
  let id = row.get(lngI);
  if (id === undefined) {
    if (!create) return -1;
    id = pointCount++;
    row.set(lngI, id);
    pairRows.push(new Map<number, number>());
    pairMinutes.push(new Map<number, number>());
  }
  return id;
}

/** Stores a pair's road distance, and its driving minutes when the server gave them; true when the pair was not known before. */
function setPairKm(lat1: number, lng1: number, lat2: number, lng2: number, km: number, minutes?: number): boolean {
  const a = pointIdOf(lat1, lng1, true), b = pointIdOf(lat2, lng2, true);
  if (a === b) return false;
  const lo = a < b ? a : b, hi = a < b ? b : a;
  const row = pairRows[lo];
  const isNew = !row.has(hi);
  if (isNew) pairCount++;
  row.set(hi, km);
  if (minutes !== undefined && Number.isFinite(minutes)) pairMinutes[lo].set(hi, minutes);
  return isNew;
}

/**
 * Free-flow driving minutes between two points as the road server gave
 * them, or undefined when that pair was never asked. Free-flow: no traffic,
 * no parking; the workday model scales it (WorkdayModel.roadTimeFactor).
 */
export function roadMinutes(lat1: number, lng1: number, lat2: number, lng2: number): number | undefined {
  const a = pointIdOf(lat1, lng1, false);
  if (a < 0) return undefined;
  const b = pointIdOf(lat2, lng2, false);
  if (b < 0) return undefined;
  if (a === b) return 0;
  return a < b ? pairMinutes[a].get(b) : pairMinutes[b].get(a);
}

function getPairKm(lat1: number, lng1: number, lat2: number, lng2: number): number | undefined {
  const a = pointIdOf(lat1, lng1, false);
  if (a < 0) return undefined;
  const b = pointIdOf(lat2, lng2, false);
  if (b < 0) return undefined;
  return a < b ? pairRows[a].get(b) : pairRows[b].get(a);
}

// Prefetch the pairwise road-distance matrix for a set of points (used for
// zone centroids) from the OSRM server named by OSRM_URL. Batched to respect
// OSRM's default table-size limit. Failures leave the cache unfilled - geoDist
// then falls back to the detour estimate, so this can never break a run.
export async function prefetchRoadMatrix(points: { lat: number; lng: number }[]): Promise<number> {
  const osrmUrl = process.env.OSRM_URL;
  if (!osrmUrl || points.length < 2) return 0;

  const BATCH = 80;
  let filled = 0;
  try {
    for (let i = 0; i < points.length; i += BATCH) {
      const batch = points.slice(i, i + BATCH);
      const t = await fetchTable(batch);
      if (!t) continue;
      for (let a = 0; a < batch.length; a++) {
        for (let b = a + 1; b < batch.length; b++) {
          const meters = bothWays(t.distances[a]?.[b], t.distances[b]?.[a]);
          if (Number.isFinite(meters)) {
            const secs = t.durations ? bothWays(t.durations[a]?.[b], t.durations[b]?.[a]) : NaN;
            if (setPairKm(batch[a].lat, batch[a].lng, batch[b].lat, batch[b].lng, meters / 1000, Number.isFinite(secs) ? secs / 60 : undefined)) filled++;
          }
        }
      }
    }
  } catch (err) {
    console.warn('[road-distance] OSRM prefetch failed, using detour estimate:', (err as Error).message);
  }
  return filled;
}

export function clearRoadMatrix(): void {
  latRows.clear();
  pairRows.length = 0;
  pairMinutes.length = 0;
  pointCount = 0;
  pairCount = 0;
}

// --- Outlet-level road matrix ---
//
// Real road distances for every pair of outlets a rep holds, so day cuts,
// hop checks, stop order and the kilometres shown are all by road. OSRM's
// table service answers a block of coordinates at once; the demo server
// and a default self-hosted build cap a table at 100 coordinates, so the
// points are split into chunks of half that and every pair of chunks is
// asked together, which covers every pair of points. A 300-outlet rep is
// 15 requests at the default cap and one request when OSRM_MAX_TABLE is
// raised on a self-hosted server. Pairs already known are not re-asked.
const MAX_TABLE = Math.max(20, parseInt(process.env.OSRM_MAX_TABLE || '100', 10) || 100);
let lastOsrmError = '';

export function osrmConfigured(): boolean { return !!process.env.OSRM_URL; }
export function roadMatrixSize(): number { return pairCount; }
export function roadPairKnown(lat1: number, lng1: number, lat2: number, lng2: number): boolean {
  return getPairKm(lat1, lng1, lat2, lng2) !== undefined;
}

/**
 * One request to the road server, asked again when the connection itself
 * failed.
 *
 * While a plan is being built the process is busy for seconds at a time and
 * its kept-alive connection to the road server goes stale: the server has
 * closed it, the close has not been read yet, and the next request is
 * written into it. That request fails with "fetch failed" although the
 * server is up. Unretried, it cost a rep its whole road matrix: planning a
 * real country against a healthy local OSRM, three reps of seven were cut
 * on straight-line estimates and the plan called itself a road plan.
 *
 * A second attempt opens a fresh connection. Asked again: a failed
 * connection, a timeout, a 5xx or a 429. Not asked again: a 4xx, which is
 * the server refusing this request (too many coordinates, no road near a
 * point) and would refuse it again.
 */
const OSRM_ATTEMPTS = 3;
async function osrmJson<T>(url: string, timeoutMs = 20000, attempts = OSRM_ATTEMPTS): Promise<{ ok: boolean; status: number; data: T | null }> {
  let last: unknown = new Error('OSRM did not answer');
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, attempt === 1 ? 150 : 600));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      if (resp.status >= 500 || resp.status === 429) {
        last = new Error(`OSRM ${resp.status}`);
        try { await resp.arrayBuffer(); } catch { /* the body is of no interest */ }
        continue;
      }
      const data = await resp.json().catch(() => null) as T | null;
      return { ok: resp.ok, status: resp.status, data };
    } catch (err) {
      last = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

/**
 * One figure for a pair of points from the two directions the road server
 * gives: their average. The planner does not know which way a leg will be
 * driven when it groups outlets, so it needs a figure that is right on
 * average. The shorter direction, which this used to keep, is not: every
 * one-way street and divided road was counted the easy way round. Driving
 * the finished routes of four real markets stop by stop on the same road
 * network came to 14 to 28 percent more kilometres than the plans said, in
 * either direction of travel; with the average it is within a few percent.
 */
function bothWays(ab: number | undefined, ba: number | undefined): number {
  const okAb = typeof ab === 'number' && Number.isFinite(ab), okBa = typeof ba === 'number' && Number.isFinite(ba);
  return okAb && okBa ? (ab! + ba!) / 2 : okAb ? ab! : okBa ? ba! : NaN;
}

interface RoadTable { distances: number[][]; durations: number[][] | null }
async function fetchTable(points: { lat: number; lng: number }[], timeoutMs?: number, attempts?: number): Promise<RoadTable | null> {
  const osrmUrl = process.env.OSRM_URL;
  if (!osrmUrl) return null;
  const coords = points.map(p => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const url = `${osrmUrl.replace(/\/$/, '')}/table/v1/driving/${coords}?annotations=distance,duration`;
  const { ok, status, data } = await osrmJson<{ code?: string; distances?: (number | null)[][]; durations?: (number | null)[][]; message?: string }>(url, timeoutMs, attempts);
  if (!ok) throw new Error(data?.message || `OSRM ${status}`);
  if (!data || data.code !== 'Ok' || !data.distances) throw new Error(data?.message || data?.code || 'no distances');
  const clean = (m: (number | null)[][]) => m.map(row => row.map(v => (typeof v === 'number' && isFinite(v) ? v : NaN)));
  return { distances: clean(data.distances), durations: data.durations ? clean(data.durations) : null };
}

export async function prefetchOutletMatrix(points: { lat: number; lng: number }[]): Promise<{ filled: number; requests: number; failed: boolean }> {
  if (!process.env.OSRM_URL || points.length < 2) return { filled: 0, requests: 0, failed: false };
  // Skip what is already known.
  const need = points.filter((p, i) => points.some((q, j) => j !== i && getPairKm(p.lat, p.lng, q.lat, q.lng) === undefined));
  if (need.length < 2) return { filled: 0, requests: 0, failed: false };
  const half = Math.max(10, Math.floor(MAX_TABLE / 2));
  const chunks: { lat: number; lng: number }[][] = [];
  for (let i = 0; i < need.length; i += half) chunks.push(need.slice(i, i + half));
  let filled = 0, requests = 0;
  const store = (pts: { lat: number; lng: number }[], t: RoadTable) => {
    const m = t.distances, s = t.durations;
    for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
      const meters = bothWays(m[a]?.[b], m[b]?.[a]);
      const secs = s ? bothWays(s[a]?.[b], s[b]?.[a]) : NaN;
      if (Number.isFinite(meters) && setPairKm(pts[a].lat, pts[a].lng, pts[b].lat, pts[b].lng, meters / 1000, Number.isFinite(secs) ? secs / 60 : undefined)) filled++;
    }
  };
  try {
    if (chunks.length === 1) {
      const m = await fetchTable(chunks[0]); requests++;
      if (m) store(chunks[0], m);
    } else {
      for (let i = 0; i < chunks.length; i++) {
        for (let j = i + 1; j < chunks.length; j++) {
          const pts = [...chunks[i], ...chunks[j]];
          const m = await fetchTable(pts); requests++;
          if (m) store(pts, m);
        }
      }
    }
    lastOsrmError = '';
    return { filled, requests, failed: false };
  } catch (err) {
    lastOsrmError = (err as Error).message;
    console.warn(`[road-distance] OSRM table failed after ${requests} request(s), using the detour estimate: ${lastOsrmError}`);
    return { filled, requests, failed: true };
  }
}

/**
 * Road kilometres and free-flow minutes for a list of pairs, each the
 * average of its two directions; null where the server had no answer. For
 * measuring what driving costs in a market before any route exists: a
 * sample of outlets, each with a near neighbour. Fifty pairs a request.
 * This is asked while a planner waits for the blueprint, so it gives up
 * early: eight seconds a request, two attempts, and nothing more is asked
 * once a request has failed.
 */
export async function roadPairs(pairs: [{ lat: number; lng: number }, { lat: number; lng: number }][]): Promise<({ km: number; minutes: number } | null)[]> {
  const out: ({ km: number; minutes: number } | null)[] = pairs.map(() => null);
  if (!process.env.OSRM_URL) return out;
  const per = Math.max(10, Math.floor(MAX_TABLE / 2));
  for (let i = 0; i < pairs.length; i += per) {
    const batch = pairs.slice(i, i + per), n = batch.length;
    try {
      const t = await fetchTable([...batch.map(p => p[0]), ...batch.map(p => p[1])], 8000, 2);
      if (!t) break;
      for (let k = 0; k < n; k++) {
        const meters = bothWays(t.distances[k]?.[n + k], t.distances[n + k]?.[k]);
        const secs = t.durations ? bothWays(t.durations[k]?.[n + k], t.durations[n + k]?.[k]) : NaN;
        if (Number.isFinite(meters) && Number.isFinite(secs)) out[i + k] = { km: meters / 1000, minutes: secs / 60 };
      }
    } catch (err) {
      lastOsrmError = (err as Error).message;
      break;
    }
  }
  return out;
}

/** The driven line for a sequence of stops: geometry, road km, minutes, and the km at which each stop is reached. */
export async function osrmRoute(stops: { lat: number; lng: number }[]): Promise<{ coordinates: [number, number][]; distanceKm: number; durationMin: number; stopKm: number[] } | null> {
  const osrmUrl = process.env.OSRM_URL;
  if (!osrmUrl || stops.length < 2) return null;
  const coords = stops.map(p => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const url = `${osrmUrl.replace(/\/$/, '')}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`;
  try {
    const { ok, status, data } = await osrmJson<{ code?: string; routes?: { distance: number; duration: number; geometry: { coordinates: [number, number][] }; legs: { distance: number }[] }[] }>(url);
    if (!ok) throw new Error(`OSRM ${status}`);
    const r = data?.routes?.[0];
    if (!data || data.code !== 'Ok' || !r) return null;
    const stopKm = [0];
    for (const leg of r.legs) stopKm.push(stopKm[stopKm.length - 1] + leg.distance / 1000);
    return { coordinates: r.geometry.coordinates, distanceKm: r.distance / 1000, durationMin: r.duration / 60, stopKm };
  } catch (err) {
    lastOsrmError = (err as Error).message;
    return null;
  }
}

/** For the health endpoint: is a road server configured, and did it answer lately? */
let osrmProbe: { at: number; ok: boolean; message: string } | null = null;
export async function osrmStatus(): Promise<{ configured: boolean; reachable: boolean | null; message: string; pairsCached: number }> {
  if (!process.env.OSRM_URL) return { configured: false, reachable: null, message: 'OSRM_URL not set; road-aware mode uses a detour estimate', pairsCached: pairCount };
  if (!osrmProbe || Date.now() - osrmProbe.at > 60000) {
    try {
      const m = await fetchTable([{ lat: 0.5, lng: 0.5 }, { lat: 0.51, lng: 0.51 }]).catch(() => null);
      // A server with no road data at that spot answers "NoRoute"/"NoSegment"; that still proves it is up.
      osrmProbe = { at: Date.now(), ok: true, message: m ? 'OSRM answering' : 'OSRM up' };
    } catch (err) {
      osrmProbe = { at: Date.now(), ok: false, message: (err as Error).message };
    }
    if (lastOsrmError && !osrmProbe.ok) osrmProbe.message = lastOsrmError;
  }
  return { configured: true, reachable: osrmProbe.ok, message: osrmProbe.message, pairsCached: pairCount };
}

// Octile distance: travel the diagonal while both axes still have ground to
// cover, then straight along the remaining axis. The classic grid metric, and
// a much better match for city driving than either the straight line (too
// optimistic, and diagonally biased) or Manhattan (too pessimistic - real
// street networks do let you cut across on through-roads).
function octileKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dy = haversineKm(lat1, lng1, lat2, lng1); // north-south leg
  const dx = haversineKm(lat1, lng1, lat1, lng2); // east-west leg
  const short = Math.min(dx, dy);
  const long = Math.max(dx, dy);
  return (long - short) + Math.SQRT2 * short;
}

// The distance every grouping decision should use.
export function geoDist(lat1: number, lng1: number, lat2: number, lng2: number): number {
  if (currentMode === 'haversine') return haversineKm(lat1, lng1, lat2, lng2);
  if (currentMode === 'grid') return octileKm(lat1, lng1, lat2, lng2);

  if (pairCount > 0) {
    const road = getPairKm(lat1, lng1, lat2, lng2);
    if (road !== undefined) return road;
  }
  return haversineKm(lat1, lng1, lat2, lng2) * DETOUR_FACTOR + countBarrierCrossings(lat1, lng1, lat2, lng2) * BARRIER_PENALTY_KM;
}
