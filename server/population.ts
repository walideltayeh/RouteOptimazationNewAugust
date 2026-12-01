/**
 * How many people live in each square kilometre, for the markets the app is
 * used in. Read from server/geodata/population.bin.gz, which
 * scripts/build-population.py makes from WorldPop (worldpop.org, CC BY 4.0):
 * population counts for 2020 on a 1 km grid, adjusted to the UN totals.
 * The file format is described in that script.
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";

export interface PopulationCell { lat: number; lng: number; people: number }

const FILE = path.join(process.cwd(), "server", "geodata", "population.bin.gz");
let lastKey = "", lastHit: PopulationCell[] = [];

/** The populated cells inside a box of coordinates widened by `marginKm`. Empty where the grid has no data. */
export function populationNear(minLat: number, minLng: number, maxLat: number, maxLng: number, marginKm = 8): PopulationCell[] {
  const dLat = marginKm / 111, dLng = marginKm / (111 * Math.max(0.2, Math.cos(((minLat + maxLat) / 2) * Math.PI / 180)));
  const rowLo = Math.floor((minLat - dLat) * 120) + 10800, rowHi = Math.floor((maxLat + dLat) * 120) + 10800;
  const colLo = Math.floor((minLng - dLng) * 120) + 21600, colHi = Math.floor((maxLng + dLng) * 120) + 21600;
  const key = `${rowLo},${rowHi},${colLo},${colHi}`;
  if (key === lastKey) return lastHit;
  let buf: Buffer;
  try { buf = zlib.gunzipSync(fs.readFileSync(FILE)); }
  catch (err) { console.warn(`[population] ${FILE} could not be read: ${(err as Error).message}`); return []; }
  const out: PopulationCell[] = [];
  for (let at = 0; at + 6 <= buf.length;) {
    const row = buf.readUInt16LE(at), col = buf.readUInt16LE(at + 2), n = buf.readUInt16LE(at + 4);
    at += 6;
    if (row >= rowLo && row <= rowHi && col <= colHi && col + n > colLo) {
      const lat = (row - 10800 + 0.45) / 120;
      for (let k = Math.max(0, colLo - col); k < n && col + k <= colHi; k++) {
        const b = buf[at + k];
        if (b > 0) out.push({ lat, lng: (col + k - 21600 + 0.35) / 120, people: 10 * Math.pow(1.045, b) });
      }
    }
    at += n;
  }
  lastKey = key; lastHit = out;
  return out;
}
