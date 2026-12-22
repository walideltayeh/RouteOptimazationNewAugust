import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import type { Server } from "http";

/**
 * The app end to end on a free port with a temp data directory: first-run
 * setup, roles, upload, a background optimization, exports, and the
 * duplicate scan. Runs the real Express routes, not mocks.
 */
let server: Server;
let base = "";
const jars = new Map<string, string>();

async function call(who: string, method: string, url: string, body?: unknown, raw?: BodyInit) {
  const headers: Record<string, string> = {};
  if (jars.get(who)) headers.cookie = jars.get(who)!;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + url, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) jars.set(who, setCookie.split(";")[0]);
  const type = res.headers.get("content-type") || "";
  const data = type.includes("json") ? await res.json() : type.includes("spreadsheet") ? await res.arrayBuffer() : await res.text();
  return { status: res.status, data };
}

function sampleCsv(n = 120) {
  const lines = ["Outlet Code,Outlet Name,Address,Latitude,Longitude,Visit Frequency"];
  let seed = 7;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  for (let i = 0; i < n; i++) {
    // Three tight neighbourhoods a few km apart, so days cut cleanly.
    const c = i % 3;
    const lat = 33.50 + c * 0.03 + (rnd() - 0.5) * 0.012;
    const lng = 36.28 + c * 0.03 + (rnd() - 0.5) * 0.012;
    lines.push(`C${String(i).padStart(4, "0")},Outlet ${i},Damascus,${lat.toFixed(6)},${lng.toFixed(6)},${i % 5 === 0 ? 1 : 2}`);
  }
  // Two exact duplicates of outlet 3 (same spot, one Arabic-style variant name).
  const dup = lines[4].split(",");
  lines.push(`C9001,${dup[1]},Damascus,${dup[3]},${dup[4]},2`);
  lines.push(`C9002,${dup[1]} 2,Damascus,${dup[3]},${dup[4]},2`);
  return lines.join("\n");
}

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ro-api-"));
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPERUSER_EMAIL;
  delete process.env.SUPERUSER_PASSWORD;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { storage } = await import("../server/storage");
  const { registerRoutes } = await import("../server/routes");
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  await storage.ready;
  app.get("/api/health", async (_req, res) => res.json({ instance: "test", persistence: "disk", outlets: (await storage.getOutlets()).length }));
  server = await registerRoutes(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe("first run and sign-in", () => {
  it("refuses everything until someone signs in, except health and status", async () => {
    expect((await call("anon", "GET", "/api/outlets")).status).toBe(401);
    expect((await call("anon", "GET", "/api/health")).status).toBe(200);
    const status = await call("anon", "GET", "/api/auth/status");
    expect(status.data.setupRequired).toBe(true);
  });
  it("the first visitor creates the admin, and only once", async () => {
    const r = await call("admin", "POST", "/api/auth/setup", { email: "owner@co.com", name: "Owner", password: "owner-pass-1" });
    expect(r.status).toBe(200);
    expect(r.data.user.role).toBe("admin");
    expect((await call("anon", "POST", "/api/auth/setup", { email: "x@co.com", name: "X", password: "xxxxxxxx" })).status).toBe(403);
    const status = await call("admin", "GET", "/api/auth/status");
    expect(status.data.user.email).toBe("owner@co.com");
    expect(status.data.canEdit).toBe(true);
  });
  it("admin adds a planner and a viewer; roles are enforced", async () => {
    expect((await call("admin", "POST", "/api/users", { email: "plan@co.com", name: "Planner", role: "planner", password: "planner-pass" })).status).toBe(201);
    expect((await call("admin", "POST", "/api/users", { email: "view@co.com", name: "Viewer", role: "viewer", password: "viewer-pass1" })).status).toBe(201);
    expect((await call("planner", "POST", "/api/auth/login", { email: "plan@co.com", password: "planner-pass" })).status).toBe(200);
    expect((await call("viewer", "POST", "/api/auth/login", { email: "view@co.com", password: "viewer-pass1" })).status).toBe(200);
    expect((await call("planner", "GET", "/api/users")).status).toBe(403);
    expect((await call("viewer", "GET", "/api/outlets")).status).toBe(200);
    const denied = await call("viewer", "POST", "/api/outlets/delete-many", { outletIds: ["x"] });
    expect(denied.status).toBe(403);
    expect(denied.data.message).toMatch(/view-only/);
  });
  it("wrong password is refused and the message is plain", async () => {
    const r = await call("anon", "POST", "/api/auth/login", { email: "plan@co.com", password: "nope-nope" });
    expect(r.status).toBe(401);
    expect(r.data.message).toBe("Wrong email or password");
  });
});

describe("plan lifecycle", () => {
  it("a planner uploads a file", async () => {
    const form = new FormData();
    form.append("file", new Blob([sampleCsv()], { type: "text/csv" }), "outlets.csv");
    const r = await call("planner", "POST", "/api/upload", undefined, form);
    expect(r.status).toBe(200);
    expect(r.data.analysis.outlets).toBe(122);
    expect((await call("viewer", "GET", "/api/outlets")).data.length).toBe(122);
  });
  it("the duplicate scan finds the planted pair", async () => {
    const r = await call("planner", "GET", "/api/outlets/duplicates?radiusM=10");
    expect(r.status).toBe(200);
    const clusters: any[] = r.data.clusters;
    const planted = clusters.find(c => (c.members || []).some((o: any) => o.code === "C9001" || o.name === "Outlet 3"));
    expect(planted, JSON.stringify(clusters).slice(0, 300)).toBeTruthy();
  });
  it("duplicates can be taken out before anything is planned, and put back", async () => {
    const scan = (await call("planner", "GET", "/api/outlets/duplicates")).data;
    const planted = scan.clusters.find((c: any) => c.members.some((o: any) => o.code === "C9001"));
    const extra: string[] = planted.suggestedRemoveIds;
    expect(extra.length).toBeGreaterThanOrEqual(1);
    expect((await call("planner", "GET", "/api/schedules")).data).toHaveLength(0); // nothing planned yet

    expect((await call("viewer", "POST", "/api/outlets/hold-out", { outletIds: extra })).status).toBe(403);
    expect((await call("planner", "POST", "/api/outlets/hold-out", { outletIds: [] })).status).toBe(400);
    const held = await call("planner", "POST", "/api/outlets/hold-out", { outletIds: extra });
    expect(held.status).toBe(200);
    expect(held.data).toMatchObject({ heldOut: extra.length, active: 122 - extra.length, heldOutTotal: extra.length });
    // Asked twice, nothing more is held out.
    expect((await call("planner", "POST", "/api/outlets/hold-out", { outletIds: extra })).data.heldOut).toBe(0);

    // They are out of the scan, out of the blueprint's count, and still on file.
    const after = (await call("planner", "GET", "/api/outlets/duplicates")).data;
    expect(after.clusters.some((c: any) => c.members.some((o: any) => extra.includes(o.id)))).toBe(false);
    const bp = (await call("planner", "GET", "/api/rtm/blueprint")).data;
    expect(bp.market.active).toBe(122 - extra.length);
    expect(bp.market.excluded).toBe(extra.length);
    expect((await call("viewer", "GET", "/api/outlets")).data).toHaveLength(122);
    expect((await call("viewer", "GET", "/api/outlets/excluded")).data.count).toBe(extra.length);

    expect((await call("planner", "POST", "/api/outlets/restore", {})).data.restored).toBe(extra.length);
    expect((await call("planner", "GET", "/api/rtm/blueprint")).data.market.active).toBe(122);
  });
  it("optimizes as a background job and builds a plan on the saved settings", async () => {
    const body = { workingDays: [6, 7, 1, 2, 3, 4], workingDaysPerWeek: 6, cycleMode: "calendarMonth", planMonth: "2026-10", monthEdges: "wholeWeeks", cycleWorkingDays: 0, minVisitsPerDay: 8, maxVisitsPerDay: 12, weightMode: "isolation", distanceMode: "haversine", maxZoneRadiusKm: 30, maxHopKm: 4 };
    const started = await call("planner", "POST", "/api/optimize", body);
    expect(started.status).toBe(202);
    expect(started.data.jobId).toBeTruthy();
    expect((await call("planner", "POST", "/api/reoptimize", {})).status).toBe(409); // one at a time
    let job: any;
    for (let i = 0; i < 600; i++) {
      job = (await call("planner", "GET", `/api/jobs/${started.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 200));
    }
    expect(job.status, job.error).toBe("done");
    expect(job.result.success).toBe(true);
    expect(job.result.requiredReps).toBeGreaterThanOrEqual(1);
    expect((await call("planner", "GET", "/api/jobs/active")).data).toBeNull();

    const settings = (await call("viewer", "GET", "/api/plan-settings")).data;
    expect(settings.configured).toBe(true);
    expect(settings.planStart).toBe("2026-10-03");
    expect(settings.planEnd).toBe("2026-10-29");
    expect(settings.cycleDays).toBe(24);
    expect(settings.workingDayNames[0]).toBe("Saturday");

    const schedules: any[] = (await call("viewer", "GET", "/api/schedules")).data;
    const reps: any[] = (await call("viewer", "GET", "/api/reps")).data;
    expect(reps.length).toBe(job.result.requiredReps);
    expect(schedules.length).toBe(reps.length * 24);
    // Every outlet's visits match its frequency (VF1 once, VF2 twice a month).
    const outlets: any[] = (await call("viewer", "GET", "/api/outlets")).data;
    const visits = new Map<string, number>();
    for (const c of schedules) for (const id of c.outletIds) visits.set(id, (visits.get(id) ?? 0) + 1);
    for (const o of outlets) if (o.repId) expect(visits.get(o.id), o.name).toBe(o.visitFrequency);
    // Nobody left without a rep except held-out duplicates.
    expect(outlets.filter(o => !o.repId && o.territory !== "Excluded").length).toBe(0);
  });
  it("a viewer can export, a planner can move an outlet to a route and it sticks", async () => {
    const xlsx = await call("viewer", "GET", "/api/export/territories");
    expect(xlsx.status).toBe(200);
    expect((xlsx.data as ArrayBuffer).byteLength).toBeGreaterThan(5000);

    const schedules: any[] = (await call("planner", "GET", "/api/schedules")).data;
    const outlets: any[] = (await call("planner", "GET", "/api/outlets")).data;
    const outlet = outlets.find(o => o.repId && o.visitFrequency === 2)!;
    const target = schedules.find(c => !c.outletIds.includes(outlet.id) && c.outletIds.length > 0)!;
    const moved = await call("planner", "POST", `/api/outlets/${outlet.id}/move-to-route`, { repId: target.repId, week: target.week, dayOfWeek: target.dayOfWeek });
    expect(moved.status).toBe(200);
    expect(moved.data.to.length).toBe(2);
    expect(moved.data.to.every((c: any) => c.repId === target.repId && c.dayOfWeek === target.dayOfWeek)).toBe(true);
    const after: any[] = (await call("planner", "GET", "/api/schedules")).data;
    const cells = after.filter(c => c.outletIds.includes(outlet.id));
    expect(cells.length).toBe(2);
    expect(cells.every(c => c.repId === target.repId && c.dayOfWeek === target.dayOfWeek)).toBe(true);
    expect(Math.abs(cells[0].week - cells[1].week)).toBe(2);       // a fortnightly outlet: two weeks apart, as before
    expect((await call("viewer", "POST", `/api/outlets/${outlet.id}/move-to-route`, { repId: target.repId, week: 1, dayOfWeek: 6 })).status).toBe(403);

  });
  it("a scenario applied after outlets were deleted leaves no visit to an outlet that is gone", async () => {
    const captured = await call("planner", "POST", "/api/scenarios/capture", { name: "before the delete" });
    expect(captured.status).toBeLessThan(300);
    const outlets: any[] = (await call("planner", "GET", "/api/outlets")).data;
    const gone = outlets.filter(o => o.repId).slice(0, 3).map(o => o.id);
    expect((await call("planner", "POST", "/api/outlets/delete-many", { outletIds: gone })).data.deleted).toBe(3);
    const applied = await call("planner", "POST", `/api/scenarios/${captured.data.id}/apply`, {});
    expect(applied.status).toBe(200);
    expect(applied.data.missingOutlets).toBe(3);
    const ids = new Set(((await call("planner", "GET", "/api/outlets")).data as any[]).map(o => o.id));
    const schedules: any[] = (await call("planner", "GET", "/api/schedules")).data;
    expect(schedules.length).toBeGreaterThan(0);
    for (const c of schedules) {
      expect(c.outletIds.every((id: string) => ids.has(id))).toBe(true);
      expect([...c.routeOrder].sort()).toEqual([...c.outletIds].sort());
    }
    // The three come back with an undo of the delete only if that step still fits the plan; either way nothing dangles.
    expect(schedules.some(c => c.outletIds.some((id: string) => gone.includes(id)))).toBe(false);
  });
  it("the plan survives a restart of the routes on the same data directory", async () => {
    const before = (await call("viewer", "GET", "/api/schedules")).data.length;
    const { storage } = await import("../server/storage");
    await storage.flush();
    const snapshot = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR!, "storage-snapshot.json"), "utf-8"));
    expect(snapshot.schedules.length).toBe(before);
    expect(fs.existsSync(path.join(process.env.DATA_DIR!, "auth.json"))).toBe(true);
    expect(fs.existsSync(path.join(process.env.DATA_DIR!, "plan-settings.json"))).toBe(true);
  });
});

describe("upload of a planner's workbook", () => {
  it("reads the sheet that has coordinates, names the others, and says what it assumed", async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    // A summary sheet first, as planners' workbooks usually open.
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Rep", "Stores"], ["TDR1", 290]]), "Route Summary");
    const rows: (string | number)[][] = [["Client Code", "Name", "Latitude", "Longitude"]];
    for (let i = 0; i < 30; i++) rows.push([`K${i}`, `Shop ${i}`, 33.50 + (i % 6) * 0.004, 36.28 + Math.floor(i / 6) * 0.004]);
    rows.push(["K99", "Tripoli in Libya", 32.8872, 13.1913]); // a geocoding mistake
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Outlets");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Working Day", "Date"], [1, "2026-10-03"]]), "Calendar");
    const buf: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const form = new FormData();
    form.append("file", new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "plan.xlsx");
    const r = await call("planner", "POST", "/api/upload", undefined, form);
    expect(r.status).toBe(200);
    expect(r.data.report.sheetUsed).toBe("Outlets");
    expect(r.data.report.otherSheets).toEqual(["Route Summary", "Calendar"]);
    expect(r.data.report.validOutlets).toBe(31);
    expect(r.data.report.rowsUsingDefaultVf).toBe(31);
    expect(r.data.report.geoOutliers).toBe(1);
    expect(r.data.report.geoOutlierDetails[0].name).toBe("Tripoli in Libya");
  });
});

describe("RTM Studio: upload, blueprint, one-click build, scorecard, journey plan", () => {
  it("plans a channel-tagged universe in one click and exports the journey plan", async () => {
    // 150 outlets in three neighbourhoods; a supermarket in every five.
    const lines = ["Outlet Code,Outlet Name,Channel,Latitude,Longitude,VF"];
    let seed = 11; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    for (let i = 0; i < 150; i++) {
      const c = i % 3;
      lines.push(`R${i},Shop ${i},${i % 5 === 0 ? "Super Market" : "Grocery"},${(33.50 + c * 0.03 + (rnd() - 0.5) * 0.012).toFixed(6)},${(36.28 + c * 0.03 + (rnd() - 0.5) * 0.012).toFixed(6)},2`);
    }
    const form = new FormData();
    form.append("file", new Blob([lines.join("\n")], { type: "text/csv" }), "universe.csv");
    const up = await call("planner", "POST", "/api/upload", undefined, form);
    expect(up.status).toBe(200);
    expect(up.data.report.callTimeSources).toEqual({ file: 0, channel: 150, assumed: 0 });
    expect(up.data.blueprint.headcount.reps).toBeGreaterThanOrEqual(1);

    const bp = (await call("viewer", "GET", "/api/rtm/blueprint")).data;
    expect(bp.market.country).toBe("Syria");
    expect(bp.setup.weekLabel).toBe("Sat-Thu");
    expect(bp.channels.map((c: any) => c.key).sort()).toEqual(["grocery", "supermarket"]);
    expect(bp.setup.balanceBy).toBe("time"); // 30-minute supermarkets next to 12-minute groceries
    expect(bp.checks.find((c: any) => c.id === "calltime").status).toBe("pass");

    // The planner's edits recompute the blueprint: a 5-day week and 8-14 visits.
    const edited = (await call("viewer", "GET", "/api/rtm/blueprint?days=6,7,1,2,3&min=8&max=14")).data;
    expect(edited.setup.weekSource).toBe("your choice");
    expect(edited.setup.workingDays).toEqual([6, 7, 1, 2, 3]);
    expect(edited.setup.cycleWorkingDays).toBe(20);
    expect([edited.setup.minVisitsPerDay, edited.setup.maxVisitsPerDay]).toEqual([8, 14]);
    expect(edited.setup.bandSource).toBe("your choice");
    // 300 visits a month on 20 days at 8-14 a day: one or two reps.
    expect(edited.headcount.reps).toBeGreaterThanOrEqual(1);
    expect(edited.headcount.reps).toBeLessThanOrEqual(2);

    // A viewer cannot build; a planner can, with one override.
    expect((await call("viewer", "POST", "/api/rtm/autopilot", { overrides: {} })).status).toBe(403);
    const started = await call("planner", "POST", "/api/rtm/autopilot", { overrides: { minVisitsPerDay: 8, maxVisitsPerDay: 14 } });
    expect(started.status).toBe(202);
    let job: any;
    for (let i = 0; i < 600; i++) {
      job = (await call("planner", "GET", `/api/jobs/${started.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 100));
    }
    expect(job.status).toBe("done");
    expect(job.result.scorecard.grade).toMatch(/[ABCD]/);
    expect(job.result.headcount.reps).toBeGreaterThanOrEqual(1);

    const sc = (await call("viewer", "GET", "/api/plan/scorecard")).data;
    expect(sc.kpis.planned).toBe(150);
    expect(sc.kpis.coveragePct).toBe(100);
    expect(sc.kpis.balanceBy).toBe("time");
    expect(sc.perRep.length).toBe(sc.kpis.reps);

    const pjp = await call("viewer", "GET", "/api/export/pjp");
    expect(pjp.status).toBe(200);
    const XLSX = await import("xlsx");
    const wb = XLSX.read(new Uint8Array(pjp.data as ArrayBuffer), { type: "array" });
    expect(wb.SheetNames.slice(0, 3)).toEqual(["Summary", "Journey Plan", "Rep Days"]);
    expect(wb.SheetNames).toContain("Outlet Master");
    const stops = XLSX.utils.sheet_to_json<any>(wb.Sheets["Journey Plan"]);
    // Every planned visit in the cycle is a row: 150 outlets twice a month.
    expect(stops.length).toBe(300);
    expect(stops[0]["Date"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // The same plan as a calendar: every route a cell, and the cells add up.
    const cal = (await call("viewer", "GET", "/api/plan/calendar")).data;
    expect(cal.reps).toHaveLength(sc.kpis.reps);
    const cells = cal.reps.flatMap((r: any) => r.days);
    expect(cells).toHaveLength(sc.kpis.dayRoutes);
    expect(cells.reduce((n: number, d: any) => n + d.calls, 0)).toBe(300);
    expect(cells.every((d: any) => d.minutes === d.callMinutes + d.driveMinutes + 70 || Math.abs(d.minutes - d.callMinutes - d.driveMinutes - 70) <= 1)).toBe(true);
    expect(Math.max(...cells.map((d: any) => d.minutes)) / 60).toBeCloseTo(sc.kpis.maxWorkdayHours, 0);

    // And as route sheets: one rep's routes stop by stop, in driving order.
    const sheet = (await call("viewer", "GET", `/api/plan/route-sheet?repId=${cal.reps[0].repId}`)).data;
    expect(sheet.rep.name).toBe(cal.reps[0].name);
    expect(sheet.days).toHaveLength(cal.reps[0].days.length);
    expect(sheet.days[0].stops.map((x: any) => x.seq)).toEqual(sheet.days[0].stops.map((_: any, i: number) => i + 1));
    expect(sheet.days[0].stops[0].legKm).toBe(0);
    expect((await call("viewer", "GET", "/api/plan/route-sheet?repId=nobody")).status).toBe(404);

    // The first plan of a file has nothing before it. Built again with a
    // wider band, it is compared with the first - not with the plan of the
    // file that was loaded before this one.
    expect((await call("viewer", "GET", "/api/plan/previous")).data).toBeNull();
    const again = await call("planner", "POST", "/api/rtm/autopilot", { overrides: { minVisitsPerDay: 10, maxVisitsPerDay: 16 } });
    for (let i = 0; i < 600; i++) {
      job = (await call("planner", "GET", `/api/jobs/${again.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 100));
    }
    expect(job.status).toBe("done");
    const prev = (await call("viewer", "GET", "/api/plan/previous")).data;
    expect(prev).toMatchObject({ grade: sc.grade, score: sc.score, reps: sc.kpis.reps, kmPerDay: sc.kpis.kmPerDay, overloadedDays: sc.kpis.overloadedDays });
  });
});

describe("edited universe: lasso edits, then save as '<file> Universe Edited v.N'", () => {
  it("counts deletes and moves, saves a re-uploadable file and carries the version on", async () => {
    const XLSX = await import("xlsx");
    const u0 = (await call("planner", "GET", "/api/universe")).data;
    expect(u0).toMatchObject({ fileName: "universe.csv", baseName: "universe", editsSinceSave: 0, nextVersion: 1, nextFileName: "universe Universe Edited v.1.xlsx" });

    // What the lasso does: delete two outlets, move three to a rep.
    const outlets = (await call("planner", "GET", "/api/outlets")).data as any[];
    const reps = (await call("planner", "GET", "/api/reps")).data as any[];
    // The days each outlet is driven on, before and after an edit.
    const daysOf = async () => {
      const m = new Map<string, string>();
      for (const c of (await call("planner", "GET", "/api/schedules")).data as any[]) for (const id of c.outletIds) m.set(id, [...(m.get(id)?.split(" ") ?? []), `${c.repId}:${c.week}:${c.dayOfWeek}`].filter(Boolean).sort().join(" "));
      return m;
    };
    const before = await daysOf();
    const del = await call("planner", "POST", "/api/outlets/delete-many", { outletIds: [outlets[0].id, outlets[1].id] });
    expect(del.status).toBe(200);
    // The plan follows the edit and keeps its days: the reps that lost an
    // outlet are re-planned in place, and everything else is where it was.
    expect(del.data.repsReworked.length).toBeGreaterThan(0);
    expect(del.data.repsReworked.every((r: any) => r.plan === "kept")).toBe(true);
    const afterDelete = await daysOf();
    expect(afterDelete.has(outlets[0].id)).toBe(false);
    const stillThere = outlets.slice(2).filter(o => before.has(o.id));
    const changed = stillThere.filter(o => afterDelete.get(o.id) !== before.get(o.id)).length;
    expect(changed).toBe(del.data.repsReworked.reduce((n: number, r: any) => n + r.changedDay, 0));
    expect(changed).toBeLessThanOrEqual(4);
    expect((await call("planner", "GET", "/api/schedules")).data.every((c: any) => c.totalDistance !== null)).toBe(true);

    const moving = outlets.slice(2, 5).map(o => o.id);
    const target = reps[reps.length - 1];
    const moved = await call("planner", "POST", "/api/reps/reassign-outlets", { outletIds: moving, toRepId: target.id });
    expect(moved.status).toBe(200);
    // The three are on the target rep's routes now, as often as they are due,
    // and no outlet that was not moved has changed rep.
    const afterMove = await daysOf();
    for (const id of moving) expect(afterMove.get(id)!.split(" ").every(d => d.startsWith(target.id + ":"))).toBe(true);
    for (const o of stillThere) if (!moving.includes(o.id)) expect(afterMove.get(o.id)!.split(":")[0]).toBe(afterDelete.get(o.id)!.split(":")[0]);
    for (const o of stillThere) expect(afterMove.get(o.id)!.split(" ")).toHaveLength(afterDelete.get(o.id)!.split(" ").length);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(5);

    // A viewer cannot save; a planner gets the file under the versioned name.
    expect((await call("viewer", "POST", "/api/universe/save")).status).toBe(403);
    const res = await fetch(base + "/api/universe/save", { method: "POST", headers: { cookie: jars.get("planner")! } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("filename*=UTF-8''universe%20Universe%20Edited%20v.1.xlsx");
    const saved = new Uint8Array(await res.arrayBuffer());
    const rows = XLSX.utils.sheet_to_json<any>(XLSX.read(saved, { type: "array" }).Sheets["Universe"]);
    expect(rows).toHaveLength(148);
    expect(rows.filter(r => r["Assigned Rep"] === target.name).map(r => r["Outlet Code"])).toEqual(expect.arrayContaining(outlets.slice(2, 5).map(o => o.code)));

    const u1 = (await call("planner", "GET", "/api/universe")).data;
    expect(u1).toMatchObject({ editsSinceSave: 0, nextVersion: 2, nextFileName: "universe Universe Edited v.2.xlsx" });
    expect(u1.lastSaved).toMatchObject({ fileName: "universe Universe Edited v.1.xlsx", version: 1, outlets: 148 });

    // Uploading the saved file plans from it and the next save is v.2.
    const form = new FormData();
    form.append("file", new Blob([saved], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "universe Universe Edited v.1.xlsx");
    const up = await call("planner", "POST", "/api/upload", undefined, form);
    expect(up.status).toBe(200);
    expect(up.data.report.validOutlets).toBe(148);
    expect((await call("planner", "GET", "/api/universe")).data).toMatchObject({ baseName: "universe", editsSinceSave: 0, nextFileName: "universe Universe Edited v.2.xlsx" });
  });
});

describe("coverage on a budget: what everything takes, and where a smaller team works", () => {
  const runJob = async (body: unknown) => {
    const started = await call("planner", "POST", "/api/rtm/autopilot", body);
    expect(started.status).toBe(202);
    let job: any;
    for (let i = 0; i < 900; i++) {
      job = (await call("planner", "GET", `/api/jobs/${started.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 200));
    }
    return job;
  };
  it("recommends a team, plans a smaller one on the best areas, and brings the rest back", async () => {
    // Beirut, Tripoli and Zahle on their real coordinates: about three reps of work.
    const lines = ["Outlet Code,Outlet Name,Latitude,Longitude,VF"];
    const town = (tag: string, lat: number, lng: number, n: number) => {
      const side = Math.ceil(Math.sqrt(n));
      for (let i = 0; i < n; i++) lines.push(`${tag}${i},${tag} shop ${i},${(lat + (Math.floor(i / side) - side / 2) * 0.0011).toFixed(6)},${(lng + ((i % side) - side / 2) * 0.0013).toFixed(6)},2`);
    };
    town("B", 33.889, 35.495, 360); town("T", 34.436, 35.84, 240); town("Z", 33.847, 35.902, 200);
    const form = new FormData();
    form.append("file", new Blob([lines.join("\n")], { type: "text/csv" }), "lebanon.csv");
    expect((await call("planner", "POST", "/api/upload", undefined, form)).status).toBe(200);

    // What everything takes; no budget yet, so no plan.
    const first = (await call("viewer", "GET", "/api/rtm/coverage")).data;
    expect(first.universe).toMatchObject({ outlets: 800, heldForBudget: 0 });
    expect(first.universe.recommendedReps).toBeGreaterThanOrEqual(3);
    expect(first.universe.minimumReps).toBeLessThanOrEqual(first.universe.recommendedReps);
    expect(first.plan).toBeNull();
    expect(first.savedBudget).toBeNull();
    // The recommended team covers everything.
    const enough = (await call("viewer", "GET", `/api/rtm/coverage?reps=${first.universe.recommendedReps}`)).data.plan;
    expect(enough.mode).toBe("all");
    expect(enough.covered.outlets).toBe(800);

    // One rep: the people decide, and Beirut has the most for each rep-day.
    const one = (await call("viewer", "GET", "/api/rtm/coverage?reps=1")).data.plan;
    expect(one).toMatchObject({ mode: "prioritise", basis: "population", populationSource: "grid", budgetReps: 1 });
    expect(one.covered.outlets).toBeGreaterThan(150);
    expect(one.covered.outlets).toBeLessThan(500);
    expect(one.covered.reps).toBeLessThanOrEqual(1.001);
    expect(one.cities.map((c: any) => c.name)).toEqual(expect.arrayContaining(["Beirut", "Tripoli", "Zahle"]));
    expect(one.cities[0].name).toBe("Beirut");
    expect(one.areas.every((a: any) => a.outletIds === undefined && a.points.length > 0)).toBe(true);
    const chosen: string[] = one.areas.filter((a: any) => a.selected).map((a: any) => a.id);
    expect(chosen.length).toBeGreaterThan(0);

    // A plan drawn for other outlets or another setup is refused, and nothing is held out.
    const stale = await runJob({ overrides: {}, coverage: { reps: 1, key: "not-this-plan", areaIds: chosen } });
    expect(stale.status).toBe("failed");
    expect(stale.error).toMatch(/changed since/);
    expect((await call("viewer", "GET", "/api/rtm/coverage")).data.universe.heldForBudget).toBe(0);
    expect((await call("viewer", "POST", "/api/rtm/autopilot", { overrides: {}, coverage: { reps: 1, key: one.key } })).status).toBe(403);

    // Build for one rep on the chosen areas.
    const built = await runJob({ overrides: { reps: 1 }, coverage: { reps: 1, key: one.key, query: "", areaIds: chosen } });
    expect(built.status, built.error).toBe("done");
    expect(built.result.requiredReps).toBe(1);
    const all = (await call("viewer", "GET", "/api/outlets")).data as any[];
    const out = all.filter(o => o.territory === "Excluded");
    expect(out.length).toBe(800 - one.covered.outlets);
    expect(out.every(o => o.heldOutReason === "budget" && !o.repId)).toBe(true);
    expect(all.filter(o => o.repId).length).toBe(one.covered.outlets);
    const schedules = (await call("viewer", "GET", "/api/schedules")).data as any[];
    const planned = new Set(schedules.flatMap(s => s.outletIds));
    expect(out.some(o => planned.has(o.id))).toBe(false);

    // They are not "removed duplicates": that list stays empty, and the budget is remembered.
    const excluded = (await call("viewer", "GET", "/api/outlets/excluded")).data;
    expect(excluded.count).toBe(0);
    expect(excluded.budget.count).toBe(out.length);
    const after = (await call("viewer", "GET", "/api/rtm/coverage")).data;
    expect(after.universe).toMatchObject({ outlets: 800, heldForBudget: out.length, recommendedReps: first.universe.recommendedReps });
    expect(after.savedBudget).toBe(1);
    // Restoring removed outlets leaves the budget's alone.
    expect((await call("planner", "POST", "/api/outlets/restore", {})).data.restored).toBe(0);
    // The same budget asked again starts from the whole universe, not from what is left.
    const again = (await call("viewer", "GET", "/api/rtm/coverage?reps=1")).data.plan;
    expect(again.key).toBe(one.key);
    expect(again.all.outlets).toBe(800);
    // The journey plan says which outlets are outside the budget.
    const pjp = await call("viewer", "GET", "/api/export/pjp");
    expect(pjp.status).toBe(200);
    const XLSX = await import("xlsx");
    const sheets = XLSX.read(new Uint8Array(pjp.data as ArrayBuffer), { type: "array" });
    const statuses = Object.values(sheets.Sheets).flatMap(sh => XLSX.utils.sheet_to_json<any>(sh).flatMap(r => Object.values(r))).filter(v => v === "Outside the budget");
    expect(statuses.length).toBe(out.length);

    // A viewer cannot bring them back; a planner can, and the budget is forgotten.
    expect((await call("viewer", "POST", "/api/outlets/restore", { scope: "budget" })).status).toBe(403);
    expect((await call("planner", "POST", "/api/outlets/restore", { scope: "budget" })).data.restored).toBe(out.length);
    const back = (await call("viewer", "GET", "/api/rtm/coverage")).data;
    expect(back.universe.heldForBudget).toBe(0);
    expect(back.savedBudget).toBeNull();
    expect((await call("viewer", "GET", "/api/outlets")).data.every((o: any) => o.territory !== "Excluded" && !o.heldOutReason)).toBe(true);
  }, 240_000);
});

describe("undo on the Territory Map: the last ten lasso edits", () => {
  const build = async (body: unknown) => {
    const started = await call("planner", "POST", "/api/rtm/autopilot", body);
    expect(started.status).toBe(202);
    let job: any;
    for (let i = 0; i < 900; i++) {
      job = (await call("planner", "GET", `/api/jobs/${started.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 200));
    }
    expect(job.status, job.error).toBe("done");
  };
  // Everything an undo has to put back: each outlet's rep and zone, and each rep-day's outlets in driving order.
  const picture = async () => {
    const outlets = ((await call("planner", "GET", "/api/outlets")).data as any[]).map(o => `${o.id}|${o.repId}|${o.territory}|${o.cluster}|${o.pinnedRoute}`).sort();
    const days = ((await call("planner", "GET", "/api/schedules")).data as any[])
      .map(c => `${c.id}|${c.repId}|${c.week}|${c.dayOfWeek}|${c.outletIds.join(",")}|${(c.routeOrder ?? []).join(",")}|${c.totalDistance}`).sort();
    return JSON.stringify({ outlets, days });
  };
  const steps = async (who = "planner") => (await call(who, "GET", "/api/edits/undo")).data.steps as { label: string; kind: string }[];

  it("takes back deletes, moves and re-cut days, newest first, exactly", async () => {
    const lines = ["Outlet Code,Outlet Name,Latitude,Longitude,VF"];
    let seed = 5; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    for (let i = 0; i < 180; i++) { const c = i % 3; lines.push(`U${i},Shop ${i},${(33.50 + c * 0.03 + (rnd() - 0.5) * 0.012).toFixed(6)},${(36.28 + c * 0.03 + (rnd() - 0.5) * 0.012).toFixed(6)},2`); }
    const form = new FormData();
    form.append("file", new Blob([lines.join("\n")], { type: "text/csv" }), "undo.csv");
    expect((await call("planner", "POST", "/api/upload", undefined, form)).status).toBe(200);
    await build({ overrides: { reps: 3, minVisitsPerDay: 4, maxVisitsPerDay: 8 } });
    const reps = (await call("planner", "GET", "/api/reps")).data as any[];
    expect(reps).toHaveLength(3);
    const outlets = (await call("planner", "GET", "/api/outlets")).data as any[];
    expect(await steps()).toEqual([]);
    expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(404);
    const start = await picture();

    // Three edits: a delete, a move to another rep, a re-cut of that rep's days.
    const gone = outlets.filter(o => o.repId === reps[0].id).slice(0, 4).map(o => o.id);
    expect((await call("planner", "POST", "/api/outlets/delete-many", { outletIds: gone })).data.deleted).toBe(4);
    const afterDelete = await picture();
    const moving = outlets.filter(o => o.repId === reps[1].id).slice(0, 5).map(o => o.id);
    expect((await call("planner", "POST", "/api/reps/reassign-outlets", { outletIds: moving, toRepId: reps[2].id })).status).toBe(200);
    const afterMove = await picture();
    expect((await call("planner", "POST", "/api/reps/recut-days", { repIds: [reps[2].id] })).status).toBe(200);
    expect(await picture()).not.toBe(afterMove);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(9);

    // A viewer sees what could be undone but cannot undo it.
    const listed = await steps("viewer");
    expect(listed.map(s => s.kind)).toEqual(["recut", "move", "delete"]);
    expect(listed.map(s => s.label)).toEqual([`Re-cut the days of ${reps[2].name}`, `Moved 5 outlets to ${reps[2].name}`, "Deleted 4 outlets"]);
    expect((await call("viewer", "POST", "/api/edits/undo", {})).status).toBe(403);

    // Newest first, and each time the plan is exactly what it was before that edit.
    const u1 = await call("planner", "POST", "/api/edits/undo", {});
    expect(u1.status).toBe(200);
    expect(u1.data).toMatchObject({ undone: { kind: "recut" }, remaining: 2, next: `Moved 5 outlets to ${reps[2].name}`, outlets: 176 });
    expect(await picture()).toBe(afterMove);
    const u2 = await call("planner", "POST", "/api/edits/undo", {});
    expect(u2.data).toMatchObject({ undone: { kind: "move", label: `Moved 5 outlets to ${reps[2].name}` }, remaining: 1, outlets: 176 });
    expect(await picture()).toBe(afterDelete);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(4);
    const u3 = await call("planner", "POST", "/api/edits/undo", {});
    expect(u3.data).toMatchObject({ undone: { kind: "delete", restoredOutlets: 4 }, remaining: 0, next: null, outlets: 180 });
    expect(await picture()).toBe(start);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(0);
    expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(404);
    // The plan still scores: nothing was left half-restored.
    expect((await call("viewer", "GET", "/api/plan/scorecard")).data.kpis.planned).toBe(180);
  }, 240_000);

  it("keeps ten steps, counts an undo after a save as an edit, and drops the steps when the plan is rebuilt", async () => {
    const outlets = (await call("planner", "GET", "/api/outlets")).data as any[];
    const start = await picture();
    // Twelve single deletes: the first two can no longer be undone.
    for (let i = 0; i < 12; i++) expect((await call("planner", "POST", "/api/outlets/delete-many", { outletIds: [outlets[i].id] })).data.deleted).toBe(1);
    expect(await steps()).toHaveLength(10);
    for (let i = 0; i < 10; i++) expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(200);
    expect((await call("planner", "GET", "/api/outlets")).data).toHaveLength(178);
    expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(404);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(2);
    expect(await picture()).not.toBe(start);

    // Saved with an edit in it: undoing that edit afterwards makes the plan differ from the saved file again.
    const one = (await call("planner", "GET", "/api/outlets")).data[0].id;
    await call("planner", "POST", "/api/outlets/delete-many", { outletIds: [one] });
    expect((await fetch(base + "/api/universe/save", { method: "POST", headers: { cookie: jars.get("planner")! } })).status).toBe(200);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(0);
    expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(200);
    expect((await call("viewer", "GET", "/api/universe")).data.editsSinceSave).toBe(1);

    // An edit made on one plan cannot be undone on another: after a rebuild the steps are gone.
    const two = (await call("planner", "GET", "/api/outlets")).data[0].id;
    await call("planner", "POST", "/api/outlets/delete-many", { outletIds: [two] });
    expect(await steps()).toHaveLength(1);
    await build({ overrides: { reps: 3, minVisitsPerDay: 4, maxVisitsPerDay: 8 } });
    expect(await steps()).toEqual([]);
    expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(404);
    expect((await call("planner", "GET", "/api/outlets")).data).toHaveLength(177);

    // And one changed another way since - a duplicate held out of the same rep - is refused, not restored over it.
    const now = (await call("planner", "GET", "/api/outlets")).data as any[];
    const rep = now.find(o => o.repId).repId;
    const mine = now.filter(o => o.repId === rep);
    await call("planner", "POST", "/api/outlets/delete-many", { outletIds: [mine[0].id] });
    expect(await steps()).toHaveLength(1);
    expect((await call("planner", "POST", "/api/outlets/hold-out", { outletIds: [mine[1].id] })).data.heldOut).toBe(1);
    const refused = await call("planner", "POST", "/api/edits/undo", {});
    expect(refused.status).toBe(409);
    expect(refused.data.message).toMatch(/can no longer be undone/);
    expect(await steps()).toEqual([]);
    expect((await call("planner", "GET", "/api/outlets")).data).toHaveLength(176);
  }, 240_000);
});

describe("start and end points: one depot for the team, a rep's own, or nothing fixed", () => {
  const km = (lat1: number, lng1: number, lat2: number, lng2: number) => {
    const r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(a));
  };
  const build = async (overrides: Record<string, unknown> = {}) => {
    const started = await call("planner", "POST", "/api/rtm/autopilot", { overrides });
    expect(started.status).toBe(202);
    let job: any;
    for (let i = 0; i < 900; i++) {
      job = (await call("planner", "GET", `/api/jobs/${started.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 100));
    }
    return job;
  };
  // A depot eight kilometres north-east of the outlets.
  const DEPOT = { lat: 33.6, lng: 36.38, label: "Main depot" };
  /** Who visits what, and when: each rep's outlets and each day's outlets, whatever the reps are called and whatever order a day is driven in. */
  const planOf = async () => {
    const schedules = (await call("viewer", "GET", "/api/schedules")).data as any[];
    const byRep = new Map<string, Set<string>>();
    for (const s of schedules) { const set = byRep.get(s.repId) ?? new Set<string>(); for (const id of s.outletIds as string[]) set.add(id); byRep.set(s.repId, set); }
    return {
      territories: Array.from(byRep.values()).map(set => Array.from(set).sort().join(",")).sort(),
      days: schedules.map(s => `${s.week}:${s.dayOfWeek}:${[...(s.outletIds as string[])].sort().join(",")}`).sort(),
    };
  };

  it("asks, checks the answer, plans between the points and shows them everywhere", async () => {
    const lines = ["Outlet Code,Outlet Name,Latitude,Longitude,VF"];
    let seed = 23; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    for (let i = 0; i < 150; i++) {
      const c = i % 3;
      lines.push(`E${i},Shop ${i},${(33.50 + c * 0.03 + (rnd() - 0.5) * 0.012).toFixed(6)},${(36.28 + c * 0.03 + (rnd() - 0.5) * 0.012).toFixed(6)},2`);
    }
    const form = new FormData();
    form.append("file", new Blob([lines.join("\n")], { type: "text/csv" }), "depot universe.csv");
    expect((await call("planner", "POST", "/api/upload", undefined, form)).status).toBe(200);

    // Nothing fixed to begin with: the flat allowance.
    const first = (await call("viewer", "GET", "/api/rtm/route-ends")).data;
    expect(first.setting).toEqual({ mode: "none" });
    expect(first.allowanceMinutes).toBe(40);
    const plain = (await call("viewer", "GET", "/api/rtm/blueprint")).data;
    expect(plain.workload).toMatchObject({ commuteMinutes: 40, driveFromPoints: null });
    // The plan as it is built with nothing fixed, and what one rep's budget would cover: the yardstick for everything below.
    let job = await build();
    expect(job.status).toBe("done");
    const plainPlan = await planOf();
    const plainReps = job.result.headcount.reps;
    expect(plainPlan.territories).toHaveLength(plainReps);
    const plainBudget = (await call("viewer", "GET", "/api/rtm/coverage?reps=1")).data.plan;

    // A viewer cannot change it; an answer with no readable point, or a point in another country, is refused and nothing is saved.
    expect((await call("viewer", "PUT", "/api/rtm/route-ends", { setting: { mode: "shared", shared: { start: DEPOT, end: DEPOT } } })).status).toBe(403);
    const empty = await call("planner", "PUT", "/api/rtm/route-ends", { setting: { mode: "shared", shared: { start: null, end: null } } });
    expect(empty.status).toBe(400);
    const london = await call("planner", "PUT", "/api/rtm/route-ends", { setting: { mode: "shared", shared: { start: { lat: 51.5074, lng: -0.1278 }, end: null } } });
    expect(london.status).toBe(422);
    expect(london.data.message).toMatch(/km from the nearest outlet/);
    expect((await call("viewer", "GET", "/api/rtm/route-ends")).data.setting).toEqual({ mode: "none" });

    // Typed longitude first: turned round, and said.
    const swapped = await call("planner", "PUT", "/api/rtm/route-ends", { setting: { mode: "shared", shared: { start: { lat: DEPOT.lng, lng: DEPOT.lat, label: "Main depot" }, end: null } } });
    expect(swapped.status).toBe(200);
    expect(swapped.data.setting.shared.start).toMatchObject({ lat: DEPOT.lat, lng: DEPOT.lng });
    expect(swapped.data.warnings.join(" ")).toMatch(/turned round/);

    // One depot for the team, out and back. The blueprint says what the drive comes to and changes nothing else:
    // the same team, the same band, the same balancing, and the same areas for a short budget.
    const saved = await call("planner", "PUT", "/api/rtm/route-ends", { setting: { mode: "shared", shared: { start: DEPOT, end: DEPOT } } });
    expect(saved.status).toBe(200);
    expect(saved.data.problems).toEqual([]);
    const bp = (await call("viewer", "GET", "/api/rtm/blueprint")).data;
    expect(bp.workload.driveFromPoints).toBeGreaterThan(40);
    expect({ ...bp.workload, driveFromPoints: null }).toEqual(plain.workload);
    expect(bp.setup).toEqual(plain.setup);
    expect(bp.headcount).toEqual(plain.headcount);
    expect(bp.body).toEqual(plain.body);
    expect((await call("viewer", "GET", "/api/rtm/coverage?reps=1")).data.plan).toEqual(plainBudget);

    job = await build();
    expect(job.status).toBe("done");
    expect(job.result.routeEnds).toMatchObject({ mode: "shared", unfixedReps: 0, unusedListed: 0 });
    expect(job.result.routeEnds.fixedReps).toBe(job.result.headcount.reps);
    // The plan is the one built with nothing fixed: the same team, every outlet with the same rep and on the same days.
    expect(job.result.headcount.reps).toBe(plainReps);
    expect(await planOf()).toEqual(plainPlan);

    // Every rep carries the depot, and every day its two legs as driven.
    const reps = (await call("viewer", "GET", "/api/reps")).data as any[];
    expect(reps.every(r => r.routeEnds?.start?.label === "Main depot" && r.routeEnds.end.lat === DEPOT.lat)).toBe(true);
    const outlets = new Map(((await call("viewer", "GET", "/api/outlets")).data as any[]).map(o => [o.id, o]));
    const schedules = (await call("viewer", "GET", "/api/schedules")).data as any[];
    expect(schedules.length).toBeGreaterThan(0);
    for (const s of schedules) {
      const order = (s.routeOrder as string[]).map(id => outlets.get(id));
      const firstStop = order[0], last = order[order.length - 1];
      expect(s.startKm).toBeCloseTo(km(DEPOT.lat, DEPOT.lng, firstStop.latitude, firstStop.longitude), 1);
      expect(s.endKm).toBeCloseTo(km(last.latitude, last.longitude, DEPOT.lat, DEPOT.lng), 1);
      // The day runs between the points: driven the other way round it would be no shorter.
      expect(s.startKm + s.endKm).toBeLessThanOrEqual(km(DEPOT.lat, DEPOT.lng, last.latitude, last.longitude) + km(firstStop.latitude, firstStop.longitude, DEPOT.lat, DEPOT.lng) + 0.02);
    }

    // The scorecard, the calendar and the route sheets count the legs.
    const sc = (await call("viewer", "GET", "/api/plan/scorecard")).data;
    expect(sc.kpis.fixedEnds.reps).toBe(sc.kpis.reps);
    expect(sc.kpis.fixedEnds.kmPerDay).toBeGreaterThan(10);
    expect(sc.checks.find((c: any) => c.id === "ends").title).toMatch(/^Every rep's day starts and ends at the fixed points/);
    expect(sc.perRep.every((r: any) => r.fixedKmPerDay > 10 && r.kmPerDay > r.fixedKmPerDay)).toBe(true);
    const cal = (await call("viewer", "GET", "/api/plan/calendar")).data;
    expect(cal.reps[0].ends.start.label).toBe("Main depot");
    const cells = cal.reps.flatMap((r: any) => r.days);
    expect(cells.every((d: any) => d.startKm > 0 && d.endKm > 0 && d.startMinutes > 0 && d.endMinutes > 0)).toBe(true);
    // No flat allowance on top: calls, driving (the legs included) and the break.
    expect(cells.every((d: any) => Math.abs(d.minutes - d.callMinutes - d.driveMinutes - 30) <= 1)).toBe(true);
    expect(cells.every((d: any) => d.km > d.startKm + d.endKm)).toBe(true);
    const sheet = (await call("viewer", "GET", `/api/plan/route-sheet?repId=${cal.reps[0].repId}`)).data;
    expect(sheet.rep.ends.start.label).toBe("Main depot");
    expect(sheet.days[0].start).toMatchObject({ name: "Main depot", latitude: DEPOT.lat });
    expect(sheet.days[0].end.legKm).toBeCloseTo(sheet.days[0].endKm, 0);

    // The journey plan has a Start row before each day's first stop and an End row after its last.
    const XLSX = await import("xlsx");
    let wb = XLSX.read(new Uint8Array((await call("viewer", "GET", "/api/export/pjp")).data as ArrayBuffer), { type: "array" });
    let stops = XLSX.utils.sheet_to_json<any>(wb.Sheets["Journey Plan"]);
    expect(stops.filter(r => r["Stop"] === "Start")).toHaveLength(sc.kpis.dayRoutes);
    expect(stops.filter(r => r["Stop"] === "End")).toHaveLength(sc.kpis.dayRoutes);
    expect(stops.filter(r => typeof r["Stop"] === "number")).toHaveLength(300);
    expect(stops[0]).toMatchObject({ Stop: "Start", "Outlet name": "Start: Main depot", Latitude: DEPOT.lat });
    expect(stops[1]["Km from previous"]).toBeGreaterThan(0);
    const repDays = XLSX.utils.sheet_to_json<any>(wb.Sheets["Rep Days"]);
    expect(repDays[0]["Km from start point"]).toBeGreaterThan(0);
    expect(repDays[0]["Km"]).toBeGreaterThan(repDays[0]["Km from start point"] + repDays[0]["Km to end point"]);
    const summary = XLSX.utils.sheet_to_json<any[]>(wb.Sheets["Summary"], { header: 1 }).map(r => r.join(" | "));
    expect(summary.some(l => l.startsWith("Start and end of the day | Fixed for"))).toBe(true);
    expect(summary.some(l => l.includes("Start and finish at Main depot"))).toBe(true);

    // A rebuild after an edit keeps the points: delete an outlet, and its rep's days still run from the depot.
    const victim = schedules[0].routeOrder[3];
    expect((await call("planner", "POST", "/api/outlets/delete-many", { outletIds: [victim] })).status).toBe(200);
    const after = ((await call("viewer", "GET", "/api/schedules")).data as any[]).filter(s => s.repId === schedules[0].repId);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every(s => s.startKm > 0 && s.endKm > 0)).toBe(true);
    // Put it back for the comparisons that follow.
    expect((await call("planner", "POST", "/api/edits/undo", {})).status).toBe(200);

    // A rep's own points: one rep listed, starting at home and finishing at the last call. The rest of the team has nothing fixed.
    const home = { lat: 33.53, lng: 36.31 };
    const one = await call("planner", "PUT", "/api/rtm/route-ends", { setting: { mode: "perRep", bases: [{ label: "Rami", start: home, end: null, reps: 1 }] } });
    expect(one.status).toBe(200);
    job = await build({ reps: 2 });
    expect(job.status).toBe("done");
    expect(job.result.routeEnds).toMatchObject({ mode: "perRep", fixedReps: 1, unfixedReps: 1, unusedListed: 0 });
    const twoRepPlan = await planOf();
    const twoReps = (await call("viewer", "GET", "/api/reps")).data as any[];
    expect(twoReps).toHaveLength(2);
    const rami = twoReps.filter(r => r.routeEnds);
    expect(rami).toHaveLength(1);
    expect(rami[0].routeEnds).toMatchObject({ label: "Rami", start: home, end: null });
    const mixed = (await call("viewer", "GET", "/api/schedules")).data as any[];
    expect(mixed.filter(s => s.repId === rami[0].id).every(s => s.startKm >= 0 && s.endKm === null)).toBe(true);
    expect(mixed.filter(s => s.repId !== rami[0].id).every(s => s.startKm === null && s.endKm === null)).toBe(true);
    const sc2 = (await call("viewer", "GET", "/api/plan/scorecard")).data;
    expect(sc2.kpis.fixedEnds.reps).toBe(1);
    expect(sc2.checks.find((c: any) => c.id === "ends").title).toMatch(/^1 of 2 reps start and end their day/);
    // Half the allowance still stands for the way home of a day with only its start fixed.
    const ramiDays = (await call("viewer", "GET", "/api/plan/calendar")).data.reps.find((r: any) => r.repId === rami[0].id).days;
    expect(ramiDays.every((d: any) => d.endKm === null && Math.abs(d.minutes - d.callMinutes - d.driveMinutes - 50) <= 1)).toBe(true);

    // Back to nothing fixed: a team of two is split exactly as it was with one rep's home fixed,
    expect((await call("planner", "PUT", "/api/rtm/route-ends", { setting: { mode: "none" } })).status).toBe(200);
    job = await build({ reps: 2 });
    expect(job.status).toBe("done");
    expect(await planOf()).toEqual(twoRepPlan);
    // and the next plan is as plans always were.
    job = await build();
    expect(job.status).toBe("done");
    expect(await planOf()).toEqual(plainPlan);
    expect(job.result.routeEnds).toMatchObject({ mode: "none", fixedReps: 0 });
    expect(((await call("viewer", "GET", "/api/reps")).data as any[]).every(r => !r.routeEnds)).toBe(true);
    expect(((await call("viewer", "GET", "/api/schedules")).data as any[]).every(s => s.startKm === null && s.endKm === null)).toBe(true);
    expect((await call("viewer", "GET", "/api/plan/scorecard")).data.kpis.fixedEnds).toBeNull();
    wb = XLSX.read(new Uint8Array((await call("viewer", "GET", "/api/export/pjp")).data as ArrayBuffer), { type: "array" });
    stops = XLSX.utils.sheet_to_json<any>(wb.Sheets["Journey Plan"]);
    expect(stops.every(r => typeof r["Stop"] === "number")).toBe(true);
    expect(Object.keys(XLSX.utils.sheet_to_json<any>(wb.Sheets["Rep Days"])[0])).not.toContain("Km from start point");
  });
});

describe("the weeks of a weekday: fortnightly halves and monthly quarters cut along the same lines", () => {
  it("visits a monthly outlet in a week when the fortnightly outlets round it are visited too", async () => {
    // One town four kilometres across, 420 outlets mixed evenly on the ground: a third monthly, half fortnightly, a sixth weekly.
    const lines = ["Outlet Code,Outlet Name,Latitude,Longitude,VF"];
    let seed = 41; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    for (let i = 0; i < 420; i++) lines.push(`M${i},Shop ${i},${(33.50 + rnd() * 0.036).toFixed(6)},${(36.28 + rnd() * 0.043).toFixed(6)},${i % 6 === 0 ? 4 : i % 2 === 1 ? 2 : 1}`);
    const form = new FormData();
    form.append("file", new Blob([lines.join("\n")], { type: "text/csv" }), "mixed frequencies.csv");
    expect((await call("planner", "POST", "/api/upload", undefined, form)).status).toBe(200);
    // The setup spelled out, so the plans built earlier in this file leave nothing behind in it: two reps, a six-day week, four weeks.
    const started = await call("planner", "POST", "/api/rtm/autopilot", { overrides: {
      reps: 2, workingDays: [6, 7, 1, 2, 3, 4], workingDaysPerWeek: 6, cycleMode: "fixed", cycleWorkingDays: 24, minVisitsPerDay: 19, maxVisitsPerDay: 23, maxHopKm: 4, balanceBy: "time",
    } });
    expect(started.status).toBe(202);
    let job: any;
    for (let i = 0; i < 1200; i++) {
      job = (await call("planner", "GET", `/api/jobs/${started.data.jobId}`)).data;
      if (job.status === "done" || job.status === "failed") break;
      await new Promise(r => setTimeout(r, 100));
    }
    expect(job.status).toBe("done");

    const outlets = new Map(((await call("viewer", "GET", "/api/outlets")).data as any[]).map(o => [o.id, o]));
    const schedules = (await call("viewer", "GET", "/api/schedules")).data as any[];
    const weekdays = new Map<string, Map<number, string[]>>();
    for (const s of schedules) {
      const key = `${s.repId}:${s.dayOfWeek}`;
      if (!weekdays.has(key)) weekdays.set(key, new Map());
      weekdays.get(key)!.set(s.week, s.outletIds as string[]);
    }
    const km = (a: any, b: any) => Math.hypot((a.latitude - b.latitude) * 111, (a.longitude - b.longitude) * 92.6);
    let near = 0, monthly = 0;
    weekdays.forEach(weeks => {
      if (weeks.size < 4) return;
      const fortnightly = (week: number) => (weeks.get(week) ?? []).map(id => outlets.get(id)).filter(o => o && o.visitFrequency === 2);
      const halves = [fortnightly(1), fortnightly(2)];              // seen in weeks 1 and 3, and in weeks 2 and 4
      if (halves[0].length < 3 || halves[1].length < 3) return;
      for (const [week, ids] of Array.from(weeks.entries())) {
        const own = halves[(week - 1) % 2], other = halves[week % 2];
        for (const o of ids.map(id => outlets.get(id)).filter(o => o && o.visitFrequency === 1)) {
          monthly++;
          if (Math.min(...own.map((f: any) => km(o, f))) <= Math.min(...other.map((f: any) => km(o, f)))) near++;
        }
      }
    });
    // Cut each frequency on its own and a monthly outlet is as likely to fall in the other half's week as in its own:
    // 44% on this list, with 22% of stops inside another route of the same rep. Cut together: 76%, and 6%.
    expect(monthly).toBeGreaterThan(80);
    expect(near / monthly).toBeGreaterThan(0.62);
    // And the routes of a weekday no longer lie on top of each other.
    const sc = (await call("viewer", "GET", "/api/plan/scorecard")).data;
    expect(sc.kpis.routeOverlapPct).toBeLessThan(13);
    // Nor do the two reps' territories: whatever the reps exchanged after their days were cut, neither holds an outlet inside the other's area.
    expect(sc.kpis.territoryOverlapPct).toBeLessThanOrEqual(1);
    // Every outlet still gets exactly its visits, on one weekday.
    const seen = new Map<string, { week: number; day: number }[]>();
    for (const s of schedules) for (const id of s.outletIds as string[]) seen.set(id, [...(seen.get(id) ?? []), { week: s.week, day: s.dayOfWeek }]);
    for (const [id, o] of Array.from(outlets.entries())) {
      if (!o.repId) continue;
      expect(seen.get(id)?.length, o.name).toBe(o.visitFrequency);
      expect(new Set(seen.get(id)!.map(v => v.day)).size, o.name).toBe(1);
    }

    // A weekly outlet moves with all four of its visits. The weeks of a weekday share little but their weekly
    // outlets, and telling a route's repeats from shared outlets moved two visits and left two on the old weekday.
    const weekly = Array.from(outlets.values()).find((o: any) => o.repId && o.visitFrequency === 4)!;
    expect(weekly).toBeTruthy();
    const now: any[] = schedules;
    const was = now.filter(c => c.outletIds.includes(weekly.id));
    expect(was.length).toBe(4);
    const other = now.find(c => c.repId === weekly.repId && c.dayOfWeek !== was[0].dayOfWeek && c.outletIds.length > 0)!;
    const movedWeekly = await call("planner", "POST", `/api/outlets/${weekly.id}/move-to-route`, { repId: other.repId, week: other.week, dayOfWeek: other.dayOfWeek });
    expect(movedWeekly.status).toBe(200);
    const then: any[] = (await call("planner", "GET", "/api/schedules")).data;
    const on = then.filter(c => c.outletIds.includes(weekly.id));
    expect(on.map(c => c.week).sort()).toEqual([1, 2, 3, 4]);
    expect(on.every(c => c.repId === other.repId && c.dayOfWeek === other.dayOfWeek)).toBe(true);
    // And back again: the four visits return to the weekday they came from.
    const back = await call("planner", "POST", `/api/outlets/${weekly.id}/move-to-route`, { repId: was[0].repId, week: was[0].week, dayOfWeek: was[0].dayOfWeek });
    expect(back.status).toBe(200);
    const again: any[] = (await call("planner", "GET", "/api/schedules")).data;
    expect(again.filter(c => c.outletIds.includes(weekly.id)).every(c => c.dayOfWeek === was[0].dayOfWeek)).toBe(true);
  }, 240_000);
});
