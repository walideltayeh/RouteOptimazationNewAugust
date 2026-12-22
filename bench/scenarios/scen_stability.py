# Does the plan depend on things it should not? The same list with its rows in another order; a second
# build asked for while one is running.   scen_stability.py <build> <market> <port>
import csv, json, os, random, sys, time
import lib
build, market, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
def say(step, **kw): print(json.dumps({"market": market, "step": step, **kw}), flush=True)
def days_by_code(p):
    code = {o["id"]: o.get("code") or o["name"] for o in p["outlets"]}
    return sorted((s["week"], s["dayOfWeek"], tuple(sorted(code[i] for i in s["outletIds"]))) for s in p["schedules"])
src = os.path.join(lib.ROOT, "data", f"{market}.csv")
rows = list(csv.reader(open(src, encoding="utf-8"))); head, body = rows[0], rows[1:]
plans = {}
for name, order in (("as uploaded", body), ("rows shuffled", random.Random(5).sample(body, len(body))), ("rows reversed", body[::-1])):
    path = os.path.join(lib.ROOT, "run", f"_{market}-{name.replace(' ', '-')}.csv")
    with open(path, "w", newline="", encoding="utf-8") as f: w = csv.writer(f); w.writerow(head); w.writerows(order)
    app = lib.App(build, port, f"stability-{market}")
    try:
        app.upload(market, path)
        if name == "as uploaded":
            # two builds at once
            r1 = app.post("/api/rtm/autopilot", json={"overrides": {}}); r2 = app.post("/api/rtm/autopilot", json={"overrides": {}}); r3 = app.post("/api/reoptimize", json={})
            say("a second build while one runs", first=r1.status_code, second=r2.status_code, secondSays=r2.text[:120], reoptimise=r3.status_code)
            job = app.wait(r1.json()["jobId"])
        else:
            job = app.build()
        p = app.plan(); plans[name] = p
        say(name, status=job.get("status"), seconds=job.get("seconds"), broken=lib.check(p), **{k: v for k, v in lib.kpis(p).items() if k in ("grade", "reps", "planned", "km/day", "h", "over", "ovl%", "bal%")})
    finally:
        app.stop()
base = days_by_code(plans["as uploaded"])
for name in ("rows shuffled", "rows reversed"):
    other = days_by_code(plans[name]); A, B = set(base), set(other)
    say(f"{name}: the same days?", identical=base == other, daysOnlyInOne=len(A ^ B), ofDays=len(A))
