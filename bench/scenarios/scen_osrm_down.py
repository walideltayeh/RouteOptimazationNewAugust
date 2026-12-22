# The road server configured but not answering: the blueprint must still come at once and the plan must still build.
import json, sys, time
import lib
app = lib.App(sys.argv[1], int(sys.argv[2]), "osrm-down", osrm="http://localhost:59999")
try:
    app.upload("lagos")
    t = time.time(); bp = app.j("/api/rtm/blueprint"); first = round(time.time() - t, 2)
    t = time.time(); app.j("/api/rtm/blueprint"); second = round(time.time() - t, 2)
    job = app.build(); p = app.plan()
    print(json.dumps({"blueprintSeconds": [first, second], "mode": bp["body"].get("distanceMode"), "travelFactors": bp["workload"]["travelFactors"], "build": job.get("status"), "seconds": job.get("seconds"),
                      "broken": lib.check(p), **{k: v for k, v in lib.kpis(p).items() if k in ("grade", "reps", "basis", "over")}}))
    log = open(app.dir + "/server.log").read().splitlines()
    print([l[:140] for l in log if "[road" in l][:4])
finally:
    app.stop()
