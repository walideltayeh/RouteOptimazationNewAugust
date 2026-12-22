# One market, planned again and again with the settings a planner can change. Every plan must be
# sound (lib.check), and some must equal others exactly.   scen_settings.py <build> <market> <port>
import json, os, sys
import lib

build, market, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
app = lib.App(build, port, f"settings-{market}")
out = open(os.path.join(app.dir, "results.jsonl"), "w")
def say(step, **kw):
    line = {"market": market, "step": step, **kw}; out.write(json.dumps(line) + "\n"); out.flush(); print(json.dumps(line), flush=True)
def run(step, overrides=None, coverage=None, repeats=4):
    job = app.build(overrides, coverage)
    if job.get("status") != "done": say(step, status=job.get("status"), error=str(job.get("error"))[:300], http=job.get("http")); return None
    p = app.plan(); say(step, status="done", seconds=job["seconds"], broken=lib.check(p, repeats), **lib.kpis(p)); return p
try:
    app.upload(market)
    bp = app.j("/api/rtm/blueprint"); rec = bp["headcount"]["reps"]; band = [bp["setup"]["minVisitsPerDay"], bp["setup"]["maxVisitsPerDay"]]
    say("blueprint", reps=rec, band=band, week=bp["setup"]["weekLabel"], cycle=[bp["setup"]["cycleMode"], bp["setup"]["cycleWorkingDays"]], balance=bp["body"].get("balanceBy"), mode=bp["body"].get("distanceMode"))
    first = run("default")
    # The same again, on top of the plan that is there: the same plan.
    again = run("default again")
    if first and again: say("same file, same plan", identical=lib.membership(first) == lib.membership(again), **lib.difference(first, again))
    # A depot for everyone: the days must not change, only their order and what is reported.
    o = [x for x in first["outlets"] if x.get("repId")]
    lat = sorted(x["latitude"] for x in o)[len(o) // 2]; lng = sorted(x["longitude"] for x in o)[len(o) // 2]
    near = min(o, key=lambda x: (x["latitude"] - lat) ** 2 + (x["longitude"] - lng) ** 2)      # a depot where the outlets are: beside the one nearest their middle
    depot = {"lat": round(near["latitude"] + 0.002, 5), "lng": round(near["longitude"] + 0.002, 5), "label": "Depot"}
    r = app.put("/api/rtm/route-ends", json={"setting": {"mode": "shared", "shared": {"start": depot, "end": depot}}}); say("set depot", http=r.status_code, body=r.text[:160])
    dep = run("with a depot")
    if first and dep:
        cal = dep["calendar"]; ends = sum(1 for rr in cal["reps"] if rr.get("ends"))
        say("depot leaves the days as they were", identical=lib.membership(first) == lib.membership(dep), **lib.difference(first, dep), repsWithEnds=ends, fixedEnds=dep["scorecard"]["kpis"].get("fixedEnds"))
    r = app.put("/api/rtm/route-ends", json={"setting": {"mode": "none"}}); say("clear depot", http=r.status_code, body=r.text[:80])
    back = run("depot removed")
    if first and back: say("depot removed: the first plan again", identical=lib.membership(first) == lib.membership(back), **lib.difference(first, back))
    # Other settings.
    run("balance by visits", {"balanceBy": "visits"})
    run("balance by time, band two wider", {"balanceBy": "time", "minVisitsPerDay": max(4, band[0] - 2), "maxVisitsPerDay": band[1] + 2})
    run("five-day week", {"workingDays": [1, 2, 3, 4, 5], "workingDaysPerWeek": 5, "cycleMode": "fixed", "cycleWorkingDays": 20})
    run("one rep more", {"reps": rec + 1})
    run("two reps fewer, nothing left out", {"reps": max(1, rec - 2)})
    # A budget: two reps fewer, and the app chooses what to leave out.
    n = max(1, rec - 2)
    cov = app.j(f"/api/rtm/coverage?reps={n}").get("plan") or {}
    say("coverage plan", reps=n, covered=(cov.get("covered") or {}).get("outlets"), left=(cov.get("left") or cov.get("uncovered") or {}).get("outlets") if isinstance(cov.get("left") or cov.get("uncovered"), dict) else None, keys=sorted(cov.keys())[:14])
    if cov.get("key"):
        b = run("budget of two reps fewer", {"reps": n}, {"reps": n, "key": cov["key"], "query": ""})
        if b:
            outl = b["outlets"]; held = [x for x in outl if x.get("heldOutReason") == "budget"]
            planned = {i for s in b["schedules"] for i in s["outletIds"]}
            say("budget: what is left out is not planned", heldForBudget=len(held), ofThemPlanned=sum(1 for x in held if x["id"] in planned), covered=(cov.get("covered") or {}).get("outlets"), plannedOutlets=sum(1 for x in outl if x.get("repId")))
        # And back to the full team: everything is planned again.
        full = app.j(f"/api/rtm/coverage?reps={rec}").get("plan") or {}
        f = run("back to the full team", {"reps": rec}, {"reps": rec, "key": full.get("key"), "query": ""}) if full.get("key") else run("back to the full team", {"reps": rec})
        if f and first: say("full team again: nobody left out", heldForBudget=sum(1 for x in f["outlets"] if x.get("heldOutReason") == "budget"), plannedOutlets=sum(1 for x in f["outlets"] if x.get("repId")), firstPlanned=sum(1 for x in first["outlets"] if x.get("repId")))
except Exception as e:
    say("crashed", error=repr(e)[:400])
finally:
    app.stop()
