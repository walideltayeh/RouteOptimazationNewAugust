# One market planned twice - on straight lines, and on a real road server (OSRM over OpenStreetMap)
# as production does - and both plans then driven on the road network, stop by stop.
#   scen_road.py <build> <market> <app port> <osrm port> [road-only]
import json, os, subprocess, sys, time, signal
from concurrent.futures import ThreadPoolExecutor
import numpy as np, requests
import lib

build, market, port, oport = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
# OSRM_DIR holds graph/<market>/<market>.osrm (osrm-extract + osrm-contract of an OpenStreetMap extract); OSRM_ROUTED is the server binary.
OS = os.environ.get("OSRM_DIR") or os.path.join(lib.ROOT, "osrm")
BIN = os.environ.get("OSRM_ROUTED") or os.path.join(OS, "node_modules/@project-osrm/osrm/lib/binding_napi_v8/osrm-routed")
osrm = subprocess.Popen([BIN, "--algorithm", "ch", "-p", str(oport), "--max-table-size", "1000", "--max-viaroute-size", "1000", os.path.join(OS, "graph", market, f"{market}.osrm")],
                        stdout=open(os.path.join(lib.ROOT, "run", f"osrm-{market}.log"), "w"), stderr=subprocess.STDOUT, preexec_fn=os.setsid)
URL = f"http://localhost:{oport}"
S = requests.Session(); S.trust_env = False
for _ in range(200):
    try:
        if S.get(f"{URL}/nearest/v1/driving/0,0", timeout=2).status_code in (200, 400): break
    except requests.RequestException: time.sleep(0.2)

def island_of(lat, lng):
    if lng < -17.85: return "El Hierro"
    if lng < -17.65: return "La Palma"
    if lng < -17.05: return "La Gomera"
    if lng < -16.05: return "Tenerife"
    if lng < -15.2: return "Gran Canaria"
    return "Lanzarote" if lat > 28.8 else "Fuerteventura"
def strait_side(lat, lng):
    line = [(41.25, 29.13), (41.17, 29.075), (41.11, 29.06), (41.08, 29.05), (41.045, 29.03), (41.02, 29.005), (41.0, 28.995), (40.85, 28.995)]
    for (la1, lo1), (la2, lo2) in zip(line, line[1:]):
        if la2 <= lat <= la1: return "Europe" if lng < lo1 + (lo2 - lo1) * (la1 - lat) / max(1e-9, la1 - la2) else "Asia"
    return "Europe" if lng < 29.0 else "Asia"
part_of = island_of if market == "canarias" else strait_side if market == "istanbul" else None

def drive(plan):
    """Every day of a plan driven on the road network in its own stop order."""
    by = {o["id"]: o for o in plan["outlets"]}; cal = plan["calendar"]
    call = {(d["repId"], d["week"], d["dayOfWeek"]): d for r in cal["reps"] for d in r["days"]}
    rev = {}
    def one(s):
        ids = [i for i in (s.get("routeOrder") or s["outletIds"]) if i in by]
        if len(ids) < 2: return (s, 0.0, 0.0, 0, [], 0.0)
        coords = ";".join(f"{by[i]['longitude']:.6f},{by[i]['latitude']:.6f}" for i in ids)
        for attempt in range(4):
            try:
                r = S.get(f"{URL}/route/v1/driving/{coords}?overview=false&continue_straight=false", timeout=120).json(); break
            except requests.RequestException: time.sleep(1); r = {}
        if r.get("code") != "Ok": return (s, None, None, len(ids), [], 0.0)
        legs = r["routes"][0]["legs"]; snap = [w.get("distance", 0) for w in r["waypoints"]]
        back = ";".join(reversed(coords.split(";")))
        try: rb = S.get(f"{URL}/route/v1/driving/{back}?overview=false&continue_straight=false", timeout=120).json(); bk = rb["routes"][0]["distance"] / 1000 if rb.get("code") == "Ok" else None
        except requests.RequestException: bk = None
        rev[(s["repId"], s["week"], s["dayOfWeek"])] = bk
        return (s, r["routes"][0]["distance"] / 1000, r["routes"][0]["duration"] / 60, len(ids), [l["duration"] / 60 for l in legs], float(np.mean([d > 500 for d in snap])))
    with ThreadPoolExecutor(8) as ex: rows = list(ex.map(one, plan["schedules"]))
    ok = [x for x in rows if x[1] is not None]
    km = np.array([x[1] for x in ok]); mins = np.array([x[2] for x in ok])
    # The day as the app times a road plan: calls, the road server's driving time x1.6, commute and break.
    total = np.array([call[(x[0]["repId"], x[0]["week"], x[0]["dayOfWeek"])]["callMinutes"] + 1.6 * x[2] + cal["commuteMinutes"] + 30 for x in ok])
    appDrive = np.array([call[(x[0]["repId"], x[0]["week"], x[0]["dayOfWeek"])].get("driveMinutes") or 0 for x in ok]); appKm = np.array([call[(x[0]["repId"], x[0]["week"], x[0]["dayOfWeek"])].get("km") or 0 for x in ok])
    bkm = np.array([rev.get((x[0]["repId"], x[0]["week"], x[0]["dayOfWeek"])) or x[1] for x in ok])
    out = {"days": len(rows), "noRoute": len(rows) - len(ok), "appKmVsRoad": round(float(appKm.sum() / max(1e-9, km.sum())), 3), "reverseVsForward": round(float(bkm.sum() / max(1e-9, km.sum())), 3),
           "appKmVsMeanOfBothWays": round(float(appKm.sum() / max(1e-9, (km.sum() + bkm.sum()) / 2)), 3), "betterWayVsForward": round(float(np.minimum(km, bkm).sum() / max(1e-9, km.sum())), 3), "appDriveMinVsRoadX1.6": round(float(appDrive.sum() / max(1e-9, 1.6 * mins.sum())), 3), "roadKmPerDay": round(float(km.mean()), 1), "driveHoursPerDay": round(float(1.6 * mins.mean() / 60), 2),
           "dayHours": round(float(total.mean() / 60), 2), "longestDayHours": round(float(total.max() / 60), 2), "daysOverPct": round(100 * float((total > cal["shiftMinutes"] + cal["graceMinutes"]).mean()), 1),
           "daysOver1hPct": round(100 * float((total > cal["shiftMinutes"] + 60).mean()), 1), "longestLegMin": round(float(max((max(x[4]) for x in ok if x[4]), default=0)), 0),
           "legsOver45Min": int(sum(sum(1 for l in x[4] if l > 45) for x in ok)), "stopsFarFromAnyRoadPct": round(100 * float(np.mean([x[5] for x in ok])), 1),
           "appSaysDayHours": plan["scorecard"]["kpis"].get("workdayHours"), "appSaysKmPerDay": plan["scorecard"]["kpis"].get("kmPerDay")}
    if part_of:
        out["daysAcrossWater"] = sum(1 for s in plan["schedules"] if len({part_of(by[i]["latitude"], by[i]["longitude"]) for i in s["outletIds"] if i in by}) > 1)
        reps = {}
        for o in plan["outlets"]:
            if o.get("repId"): reps.setdefault(o["repId"], set()).add(part_of(o["latitude"], o["longitude"]))
        out["repsAcrossWater"] = sum(1 for v in reps.values() if len(v) > 1)
    return out

res = {}
def plan_with(name, road):
    app = lib.App(build, port + (1 if road else 0), f"road-{market}-{name}", osrm=URL if road else None)
    try:
        app.upload(market); bp = app.j("/api/rtm/blueprint")
        job = app.build()
        line = {"market": market, "planned on": name, "status": job.get("status"), "seconds": job.get("seconds"), "error": job.get("error"), "blueprint": {"reps": bp["headcount"]["reps"], "mode": bp["body"].get("distanceMode"), "dayHours": bp["workload"]["dayHoursAtBand"]}}
        if job.get("status") == "done":
            p = app.plan(); json.dump(p, open(os.path.join(app.dir, "plan.json"), "w"))
            line.update(broken=lib.check(p), **lib.kpis(p)); line["driven on roads"] = drive(p)
        log = open(os.path.join(app.dir, "server.log")).read()
        line["osrmLines"] = [l[:160] for l in log.splitlines() if "road" in l.lower() and ("osrm" in l.lower() or "matrix" in l.lower())][:6]
        print(json.dumps(line), flush=True); res[name] = line
    except Exception as e:
        print(json.dumps({"market": market, "planned on": name, "status": "crashed", "error": repr(e)[:300]}), flush=True)
    finally:
        app.stop()
try:
    with ThreadPoolExecutor(2) as ex:
        list(ex.map(lambda a: plan_with(*a), ([("roads", True)] if len(sys.argv) > 5 else [("straight lines", False), ("roads", True)])))
    json.dump(res, open(os.path.join(lib.ROOT, "run", f"road-{market}.json"), "w"), indent=1)
finally:
    try: os.killpg(os.getpgid(osrm.pid), signal.SIGTERM)
    except ProcessLookupError: pass
