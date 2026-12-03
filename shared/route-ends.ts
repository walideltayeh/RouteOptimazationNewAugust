/**
 * Where a rep's day starts and ends, when the plan fixes it.
 *
 * Some companies have every rep leave from one depot and come back to it;
 * some have each rep start at home and finish at an office; some fix nothing
 * and the day simply starts at the first call. The setting holds whichever
 * it is, and this file is the one place that reads a point a planner typed
 * or pasted - coordinates, a map link, a row copied from a spreadsheet - so
 * the screen and the server always agree on what was meant.
 */

export interface GeoPoint { lat: number; lng: number; label?: string }

/** One rep's fixed points. A side left null is not fixed: the day starts at its first call, or ends at its last. */
export interface RepEnds { start: GeoPoint | null; end: GeoPoint | null; label?: string }

/** A start and end shared by `reps` reps: a depot, or one rep's own home with `reps` 1. */
export interface RouteEndsBase extends RepEnds { reps: number }

export interface RouteEndsSetting {
  /** none: nothing fixed. shared: one start and end for the whole team. perRep: the bases listed, each for its reps. */
  mode: "none" | "shared" | "perRep";
  shared?: RepEnds;
  bases?: RouteEndsBase[];
}

export const NO_ROUTE_ENDS: RouteEndsSetting = { mode: "none" };

// Five decimals of a degree is about a metre, and what the screen shows: a point read back from the screen is the point that was saved.
const round5 = (n: number) => Math.round(n * 1e5) / 1e5;
const inRange = (lat: number, lng: number) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
const point = (lat: number, lng: number): GeoPoint | null => (inRange(lat, lng) ? { lat: round5(lat), lng: round5(lng) } : null);

/** Two points on the same spot (within a metre or so). */
export function samePoint(a: GeoPoint | null | undefined, b: GeoPoint | null | undefined): boolean {
  return !!a && !!b && Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;
}

export function formatPoint(p: GeoPoint | null | undefined): string {
  return p ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : "";
}

const NUM = "(-?\\d{1,3}(?:\\.\\d+)?)";
// In a link the pin itself comes first, then a search or destination, then the middle of the view.
const LINK_PATTERNS: RegExp[] = [
  new RegExp(`!3d${NUM}!4d${NUM}`),
  new RegExp(`[?&](?:q|query|ll|sll|center|destination|daddr|saddr|cp)=(?:loc:)?${NUM}\\s*(?:,|~|\\+|\\s)\\s*\\+?${NUM}`),
  new RegExp(`mlat=${NUM}&mlon=${NUM}`),
  new RegExp(`#map=\\d+(?:\\.\\d+)?/${NUM}/${NUM}`),
  new RegExp(`/(?:place|search|dir)/${NUM},\\+?${NUM}`),
  new RegExp(`@${NUM},${NUM}`),
  new RegExp(`^geo:${NUM},${NUM}`),
];

/**
 * Reads one point from what a planner typed or pasted:
 *   33.8938, 35.5018            33.8938 35.5018           (33.8938; 35.5018)
 *   33,8938; 35,5018            33.8938 N, 35.5018 E      N 33.8938 E 35.5018
 *   33°53'37.7"N 35°30'06.5"E   lat 33.8938 lng 35.5018
 *   a Google, Apple, Bing or OpenStreetMap link that carries coordinates
 * Null when it holds no usable point (a short "maps.app.goo.gl" link, an
 * address): the caller says so rather than guessing.
 */
export function parsePoint(input: unknown): GeoPoint | null {
  let text = String(input ?? "").trim();
  if (!text || text.length > 2000) return null;

  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|geo:|www\.)/i.test(text) || /\/maps/i.test(text)) {
    let s = text;
    try { s = decodeURIComponent(text); } catch { /* as typed */ }
    for (const re of LINK_PATTERNS) {
      const m = s.match(re);
      if (m) { const p = point(parseFloat(m[1]), parseFloat(m[2])); if (p) return p; }
    }
    return null;
  }

  // Decimal commas: "33,8938; 35,5018", "33,8938 35,5018", "33,8938, 35,5018".
  const commaDecimals = text.replace(/[()\[\]]/g, " ").trim().split(/\s*;\s*|,\s+|\s+/).filter(Boolean);
  if (commaDecimals.length === 2 && commaDecimals.every(t => /^-?\d{1,3},\d+$/.test(t))) text = commaDecimals.map(t => t.replace(",", ".")).join(" ");

  const hasMarks = /[°º'′’"″”]|deg/i.test(text);
  const lettered = /(^|[\s\d°º'′’"″”,;])[NSEW]($|[\s\d,;.-])/i.test(text.replace(/lat(?:itude)?|lon(?:gitude)?|lng|long/gi, " "));

  if (!hasMarks && !lettered) {
    // Plain numbers, perhaps labelled. "lng ... lat ..." is the other way round.
    const lngFirst = /(?:lon(?:gitude)?|lng|long)\b[\s\S]*\blat/i.test(text);
    const rest = text.replace(/lat(?:itude)?|lon(?:gitude)?|lng|long/gi, " ");
    if (/[a-z]/i.test(rest)) return null;
    const nums = rest.match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length !== 2) return null;
    let a = parseFloat(nums[0]), b = parseFloat(nums[1]);
    if (lngFirst || (Math.abs(a) > 90 && Math.abs(b) <= 90)) [a, b] = [b, a];
    return point(a, b);
  }

  // Degrees with marks or compass letters, each part as degrees, minutes, seconds.
  const cleaned = text.replace(/lat(?:itude)?|lon(?:gitude)?|lng|long/gi, " ").replace(/[:=()\[\]]/g, " ");
  const body = "(-?\\d{1,3}(?:\\.\\d+)?)\\s*(?:°|º|deg)?\\s*(?:(\\d{1,2}(?:\\.\\d+)?)\\s*['′’]\\s*(?:(\\d{1,2}(?:\\.\\d+)?)\\s*(?:\"|″|”|'')\\s*)?)?";
  const prefixed = /^\s*[NSEW]/i.test(cleaned);
  const re = new RegExp(prefixed ? `([NSEW])\\s*${body}` : `${body}\\s*([NSEW])?`, "gi");
  const parts: { value: number; letter: string }[] = [];
  let left = cleaned;
  for (const m of Array.from(cleaned.matchAll(re))) {
    const letter = ((prefixed ? m[1] : m[4]) ?? "").toUpperCase();
    const deg = parseFloat(prefixed ? m[2] : m[1]), min = parseFloat((prefixed ? m[3] : m[2]) ?? "0"), sec = parseFloat((prefixed ? m[4] : m[3]) ?? "0");
    if (!Number.isFinite(deg) || min >= 60 || sec >= 60) return null;
    const sign = deg < 0 || letter === "S" || letter === "W" ? -1 : 1;
    parts.push({ value: sign * (Math.abs(deg) + min / 60 + sec / 3600), letter });
    left = left.replace(m[0], " ");
  }
  if (parts.length !== 2 || !/^[\s,;]*$/.test(left)) return null;
  const isLat = (l: string) => l === "N" || l === "S", isLng = (l: string) => l === "E" || l === "W";
  if (isLng(parts[0].letter) || isLat(parts[1].letter)) {
    if (isLat(parts[0].letter) || isLng(parts[1].letter)) return null; // "33 N 35 N"
    return point(parts[1].value, parts[0].value);
  }
  return point(parts[0].value, parts[1].value);
}

function cleanPoint(p: unknown): GeoPoint | null {
  if (!p || typeof p !== "object") return null;
  const r = p as Record<string, unknown>;
  const at = point(Number(r.lat), Number(r.lng));
  if (!at) return null;
  const label = typeof r.label === "string" ? r.label.trim().slice(0, 60) : "";
  return label ? { ...at, label } : at;
}
const cleanLabel = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 60) : "");

/** The setting as the app keeps it: valid points only, sizes capped, an empty choice read as "nothing fixed". */
export function cleanRouteEnds(raw: unknown): RouteEndsSetting {
  const r = raw as { mode?: unknown; shared?: Record<string, unknown>; bases?: unknown } | null;
  if (!r || typeof r !== "object") return { mode: "none" };
  if (r.mode === "shared") {
    const start = cleanPoint(r.shared?.start), end = cleanPoint(r.shared?.end);
    const label = cleanLabel(r.shared?.label);
    return start || end ? { mode: "shared", shared: { start, end, ...(label ? { label } : {}) } } : { mode: "none" };
  }
  if (r.mode === "perRep") {
    const bases: RouteEndsBase[] = [];
    for (const b of Array.isArray(r.bases) ? r.bases.slice(0, 300) : []) {
      if (!b || typeof b !== "object") continue;
      const row = b as Record<string, unknown>;
      const start = cleanPoint(row.start), end = cleanPoint(row.end);
      if (!start && !end) continue;
      const label = cleanLabel(row.label);
      const reps = Math.max(1, Math.min(200, Math.floor(Number(row.reps)) || 1));
      bases.push({ start, end, reps, ...(label ? { label } : {}) });
    }
    return bases.length > 0 ? { mode: "perRep", bases } : { mode: "none" };
  }
  return { mode: "none" };
}

/** How many reps the setting names a start or end for; Infinity when it is the whole team. */
export function repsNamed(setting: RouteEndsSetting | null | undefined): number {
  if (!setting || setting.mode === "none") return 0;
  if (setting.mode === "shared") return Infinity;
  return (setting.bases ?? []).reduce((n, b) => n + b.reps, 0);
}

export interface BaseRowsResult {
  bases: RouteEndsBase[];
  /** Lines that could not be read, as typed, with their line number (from 1). */
  rejected: { line: number; text: string }[];
}

/**
 * A list of reps or depots pasted from a spreadsheet, one per line:
 *   name, start lat, start lng                      (the day ends as `endWhenMissing` says)
 *   name, start lat, start lng, end lat, end lng
 *   ... and a last whole number for how many reps start there.
 * Cells are split on tabs (a paste from Excel), else semicolons, else
 * commas; a cell may also hold a whole point ("33.89, 35.50" or a map
 * link). A heading row is skipped.
 */
export function parseBaseRows(text: string, endWhenMissing: "start" | "open" = "start"): BaseRowsResult {
  const bases: RouteEndsBase[] = [];
  const rejected: { line: number; text: string }[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    // A map link carries its own commas: read it first, then split the rest.
    const line = raw.trim().replace(/(?:https?:\/\/|geo:)\S+/gi, link => {
      const p = parsePoint(link.replace(/[,;]+$/, ""));
      return p ? `\u0001${p.lat}\u0001${p.lng}\u0001` : link;
    });
    const cells = line.split(line.includes("\t") ? /[\t\u0001]/ : line.includes(";") ? /[;\u0001]/ : /[,\u0001]/).map(c => c.trim());
    const names: string[] = [];
    const nums: number[] = [];
    for (const cell of cells) {
      if (!cell) continue;
      if (/^-?\d+(?:[.,]\d+)?$/.test(cell)) { nums.push(parseFloat(cell.replace(",", "."))); continue; }
      const p = parsePoint(cell);
      if (p) { nums.push(p.lat, p.lng); continue; }
      if (nums.length === 0) names.push(cell);
    }
    // "3 reps" as a trailing count: an odd number of numbers, the last a small whole one.
    let reps = 1;
    if ((nums.length === 3 || nums.length === 5) && Number.isInteger(nums[nums.length - 1]) && nums[nums.length - 1] >= 1 && nums[nums.length - 1] <= 200) reps = nums.pop()!;
    const start = nums.length >= 2 ? point(nums[0], nums[1]) : null;
    const end = nums.length === 4 ? point(nums[2], nums[3]) : null;
    if (!start || (nums.length !== 2 && nums.length !== 4) || (nums.length === 4 && !end)) {
      // A heading ("Name, Lat, Lng") is not an error.
      if (!(i === 0 && nums.length === 0)) rejected.push({ line: i + 1, text: raw });
      return;
    }
    const label = names.join(" ").trim().slice(0, 60);
    bases.push({ start, end: end ?? (endWhenMissing === "start" ? { ...start } : null), reps, ...(label ? { label } : {}) });
  });
  return { bases: bases.slice(0, 300), rejected };
}

/** A line for a summary: "Start and finish at Main depot", "Start at 33.89380, 35.50180, finish at the last call". */
export function describeEnds(e: RepEnds | null | undefined): string {
  if (!e || (!e.start && !e.end)) return "Start at the first call, finish at the last";
  const name = (p: GeoPoint) => p.label || e.label || formatPoint(p);
  if (e.start && e.end && samePoint(e.start, e.end)) return `Start and finish at ${name(e.start)}`;
  if (e.start && e.end) return `Start at ${name(e.start)}, finish at ${e.end.label || formatPoint(e.end)}`;
  if (e.start) return `Start at ${name(e.start)}, finish at the last call`;
  return `Start at the first call, finish at ${name(e.end!)}`;
}
