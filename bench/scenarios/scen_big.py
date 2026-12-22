# The largest list: how much memory the build takes, and how long the server leaves other requests waiting.
#   scen_big.py <build> <market> <port>
import json, sys, threading, time
import requests, lib
build, market, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
app = lib.App(build, port, f"big-{market}")
try:
    t = time.time(); app.upload(market); up = round(time.time() - t, 1)
    stalls = []; stop = threading.Event()
    def watch():
        s = requests.Session(); s.trust_env = False
        while not stop.is_set():
            t0 = time.time()
            try: s.get(app.base + "/api/health", timeout=300)
            except Exception: pass
            stalls.append(time.time() - t0); time.sleep(0.25)
    th = threading.Thread(target=watch, daemon=True); th.start()
    job = app.build(); stop.set(); th.join(timeout=310)
    mem = {l.split(":")[0]: l.split(":")[1].strip() for l in open(f"/proc/{app.srv.pid}/status") if l.startswith(("VmHWM", "VmRSS"))}
    st = sorted(stalls); p = app.plan()
    print(json.dumps({"market": market, "uploadSeconds": up, "buildSeconds": job.get("seconds"), "status": job.get("status"), "peakMemory": mem.get("VmHWM"), "healthChecks": len(st),
                      "slowestAnswerSeconds": round(st[-1], 1) if st else None, "over5s": sum(1 for x in st if x > 5), "over15s": sum(1 for x in st if x > 15), "over30s": sum(1 for x in st if x > 30), "over60s": sum(1 for x in st if x > 60),
                      "broken": lib.check(p), **lib.kpis(p)}))
finally:
    app.stop()
