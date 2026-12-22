# A fresh plan, re-optimised in place with nothing changed: it should come out as good.   scen_reopt.py <build> <market> <port>
import json, sys
import lib
build, market, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
app = lib.App(build, port, f"reopt-{market}")
def say(step, **kw): print(json.dumps({"market": market, "step": step, **kw}), flush=True)
try:
    app.upload(market); job = app.build(); p0 = app.plan(); say("built", seconds=job["seconds"], broken=lib.check(p0), **lib.kpis(p0))
    for i in (1, 2):
        r = app.post("/api/reoptimize", json={}); body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if body.get("jobId"): j = app.wait(body["jobId"]); say("re-optimise job", status=j.get("status"), seconds=j.get("seconds"), error=j.get("error"))
        else: say("re-optimise", http=r.status_code, said=r.text[:160])
        p = app.plan(); say(f"re-optimised {i}", broken=lib.check(p), **lib.kpis(p), **lib.difference(p0, p))
    log = open(app.dir + "/server.log").read().splitlines()
    say("log", weeks=sum(1 for l in log if l.startswith("[weeks]")), shift=sum(1 for l in log if l.startswith("[shift]")), workload=[l[:150] for l in log if l.startswith("[workload]")][-3:])
finally:
    app.stop()
