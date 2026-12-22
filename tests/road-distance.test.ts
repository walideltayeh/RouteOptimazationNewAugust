import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { geoDist, haversineKm, setDistanceMode, prefetchOutletMatrix, roadPairs, roadPairKnown, roadMatrixSize, clearRoadMatrix } from "../server/road-distance";

// A fake OSRM table service: the road distance between two points is their
// straight-line distance times 1.5, plus 200 m one way (a one-way street).
function fakeOsrm() {
  const calls: number[] = [];
  const fetchMock = vi.fn(async (url: string) => {
    const m = /\/table\/v1\/driving\/([^?]+)/.exec(url);
    if (!m) return { ok: false, status: 404, json: async () => ({}) } as any;
    const pts = m[1].split(';').map(s => s.split(',').map(Number)).map(([lng, lat]) => ({ lat, lng }));
    calls.push(pts.length);
    const distances = pts.map((a, i) => pts.map((b, j) => (i === j ? 0 : haversineKm(a.lat, a.lng, b.lat, b.lng) * 1500 + (i < j ? 200 : 0))));
    return { ok: true, status: 200, json: async () => ({ code: 'Ok', distances }) } as any;
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}
const pt = (i: number) => ({ lat: 33.5 + (i % 10) * 0.005, lng: 36.3 + Math.floor(i / 10) * 0.005 });

describe("road distances from OSRM", () => {
  beforeEach(() => { process.env.OSRM_URL = 'http://osrm.test'; clearRoadMatrix(); });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.OSRM_URL; setDistanceMode('haversine'); });

  it("fetches every pair of a rep's outlets in chunk pairs and answers by road, the two directions averaged", async () => {
    const calls = fakeOsrm();
    const points = Array.from({ length: 120 }, (_, i) => pt(i)); // 3 chunks of 50 at the default cap of 100
    const r = await prefetchOutletMatrix(points);
    expect(r.failed).toBe(false);
    expect(calls.length).toBe(3);                    // each pair of chunks in one request
    expect(calls.every(n => n <= 100)).toBe(true);   // never over the table cap
    expect(r.filled).toBe(120 * 119 / 2);
    expect(roadMatrixSize()).toBe(120 * 119 / 2);
    for (let i = 0; i < 120; i++) for (let j = i + 1; j < 120; j++) expect(roadPairKnown(points[i].lat, points[i].lng, points[j].lat, points[j].lng)).toBe(true);

    setDistanceMode('road');
    const a = points[3], b = points[77];
    const straight = haversineKm(a.lat, a.lng, b.lat, b.lng);
    expect(geoDist(a.lat, a.lng, b.lat, b.lng)).toBeCloseTo(straight * 1.5 + 0.1, 6);          // the average of the two directions, in km
    expect(geoDist(b.lat, b.lng, a.lat, a.lng)).toBeCloseTo(straight * 1.5 + 0.1, 6);          // symmetric
    expect(geoDist(a.lat + 0.00003, a.lng, b.lat, b.lng)).toBeCloseTo(straight * 1.5 + 0.1, 3); // a GPS jitter of 3 m still hits
    // An unknown point falls back to the detour estimate, and straight-line mode ignores the roads.
    expect(geoDist(a.lat, a.lng, 33.7, 36.5)).toBeCloseTo(haversineKm(a.lat, a.lng, 33.7, 36.5) * 1.3, 6);
    setDistanceMode('haversine');
    expect(geoDist(a.lat, a.lng, b.lat, b.lng)).toBeCloseTo(straight, 9);
    // Nothing is asked twice.
    await prefetchOutletMatrix(points);
    expect(calls.length).toBe(3);
  });

  it("keeps the run going on a failing server", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    const r = await prefetchOutletMatrix([pt(0), pt(1), pt(2)]);
    expect(r.failed).toBe(true);
    expect(roadMatrixSize()).toBe(0);
    setDistanceMode('road');
    expect(geoDist(pt(0).lat, pt(0).lng, pt(1).lat, pt(1).lng)).toBeCloseTo(haversineKm(pt(0).lat, pt(0).lng, pt(1).lat, pt(1).lng) * 1.3, 6);
  });

  it("asks again when the connection drops, instead of planning the rep on estimates", async () => {
    // What a build does to a kept-alive connection: the first request of every rep lands on a socket the server has closed.
    const calls = fakeOsrm();
    const answer = (globalThis as any).fetch as (url: string) => Promise<unknown>;
    const seen = new Set<string>();
    let dropped = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!seen.has(url)) { seen.add(url); dropped++; throw new TypeError('fetch failed'); }
      return answer(url);
    }));
    const points = Array.from({ length: 120 }, (_, i) => pt(i));
    const r = await prefetchOutletMatrix(points);
    expect(dropped).toBe(3);                         // every request failed once
    expect(r.failed).toBe(false);
    expect(calls.length).toBe(3);                    // and was answered the second time
    expect(r.filled).toBe(120 * 119 / 2);            // the whole matrix is by road
  });

  it("measures a list of pairs, each the average of its two directions", async () => {
    const calls = fakeOsrm();
    const pairs = Array.from({ length: 70 }, (_, i) => [pt(i), pt(i + 3)] as [{ lat: number; lng: number }, { lat: number; lng: number }]);
    const got = await roadPairs(pairs);
    expect(calls.length).toBe(2);                    // fifty pairs a request
    expect(calls.every(n => n <= 100)).toBe(true);
    expect(got.length).toBe(70);
    // The fake server gives no driving times, so nothing can be said about minutes: no answer rather than a wrong one.
    expect(got.every(g => g === null)).toBe(true);
    // With times: 60 km/h one way and 30 km/h back.
    const timed = (globalThis as any).fetch as (url: string) => Promise<any>;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const r = await timed(url); const body = await r.json();
      const durations = body.distances.map((row: number[], i: number) => row.map((m: number, j: number) => (i < j ? m / (60000 / 3600) : m / (30000 / 3600))));
      return { ok: true, status: 200, json: async () => ({ ...body, durations }) };
    }));
    const again = await roadPairs(pairs.slice(0, 5));
    const km = haversineKm(pt(0).lat, pt(0).lng, pt(3).lat, pt(3).lng) * 1.5 + 0.1;
    expect(again[0]!.km).toBeCloseTo(km, 6);
    expect(again[0]!.minutes).toBeGreaterThan(km);        // slower than 60 km/h on average
    expect(again[0]!.minutes).toBeLessThan(2 * km + 0.5);    // faster than 30 km/h on average
  });

  it("does not ask again when the server refuses the request itself", async () => {
    const refuse = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ code: 'TooBig', message: 'Too many table coordinates' }) }));
    vi.stubGlobal('fetch', refuse);
    const r = await prefetchOutletMatrix([pt(0), pt(1), pt(2)]);
    expect(r.failed).toBe(true);
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});
