/**
 * Towns and neighbourhoods, with their population where it is known, for
 * naming the areas of a market and weighing them. Read from
 * server/geodata/places.tsv.gz, which scripts/build-places.py makes from
 * GeoNames (geonames.org, CC BY 4.0): every place of 5,000 people or more
 * worldwide, and every named place in the Middle East markets.
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";

export interface Place {
  name: string; country: string; lat: number; lng: number; population: number;
  /** C capital, A seat of a first-level region, a seat of a lower one, P place, X a section of a place, L a locality. */
  kind: string;
}

const FILE = path.join(process.cwd(), "server", "geodata", "places.tsv.gz");
let lastKey = "", lastHit: Place[] = [];

/** The places inside a box of coordinates widened by `marginKm`. Empty if the data file is not there. */
export function placesNear(minLat: number, minLng: number, maxLat: number, maxLng: number, marginKm = 30): Place[] {
  const dLat = marginKm / 111, dLng = marginKm / (111 * Math.max(0.2, Math.cos(((minLat + maxLat) / 2) * Math.PI / 180)));
  const a = minLat - dLat, b = maxLat + dLat, c = minLng - dLng, d = maxLng + dLng;
  const key = [a, b, c, d].map(v => v.toFixed(3)).join(",");
  if (key === lastKey) return lastHit;
  let text: string;
  try { text = zlib.gunzipSync(fs.readFileSync(FILE)).toString("utf-8"); }
  catch (err) { console.warn(`[places] ${FILE} could not be read: ${(err as Error).message}`); return []; }
  const out: Place[] = [];
  let from = 0;
  while (from < text.length) {
    let to = text.indexOf("\n", from); if (to < 0) to = text.length;
    const f = text.slice(from, to).split("\t"); from = to + 1;
    if (f.length < 6) continue;
    const lat = +f[2], lng = +f[3];
    if (lat < a || lat > b || lng < c || lng > d) continue;
    out.push({ name: f[0], country: f[1], lat, lng, population: +f[4] || 0, kind: f[5] });
  }
  lastKey = key; lastHit = out;
  return out;
}
