# Plans one market with one build of the app, the way a planner would: upload the list, take out the
# duplicates the app is sure of, accept the blueprint, build. Saves everything the plan consists of.
#   python bench.py <build dir> <tag> <market> <port> [overrides as JSON]
import json, os, secrets, signal, subprocess, sys, time
import requests

build, tag, market, port = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
overrides = json.loads(sys.argv[5]) if len(sys.argv) > 5 else {}
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = HERE
REPO = os.path.dirname(HERE)
out = os.path.join(ROOT, "run", tag, market); data_dir = os.path.join(out, "appdata")
subprocess.run(["rm", "-rf", out]); os.makedirs(data_dir)
# The server this run starts lives for the run only, on localhost, with an account made up on the spot.
EMAIL, PASSWORD = "bench@local.test", secrets.token_urlsafe(18)
env = dict(os.environ, NODE_ENV="benchmark", PORT=str(port), DATA_DIR=data_dir, MAPBOX_PUBLIC_KEY="pk.local-benchmark-no-map",
           SUPERUSER_EMAIL=EMAIL, SUPERUSER_PASSWORD=PASSWORD)
env.pop("OSRM_URL", None); env.pop("DATABASE_URL", None)
log = open(os.path.join(out, "server.log"), "w")
srv = subprocess.Popen(["node", os.path.join(build, "index.js")], cwd=REPO, env=env, stdout=log, stderr=subprocess.STDOUT, preexec_fn=os.setsid)
base = f"http://localhost:{port}"
class Client:
    """Every call on its own connection, tried again if the server was too busy planning to answer:
    while a plan is being built the server holds its connections idle for seconds at a time."""
    def _do(self, method, path, **kw):
        kw.setdefault("timeout", 900); last = None
        for attempt in range(40):
            try:
                with requests.Session() as one:
                    one.trust_env = False; one.cookies.update(self.cookies)
                    r = one.request(method, base + path, headers={"Connection": "close"}, **kw)
                    self.cookies.update(one.cookies); return r
            except (requests.ConnectionError, requests.exceptions.ChunkedEncodingError) as e:
                last = e
                if srv.poll() is not None: raise RuntimeError(f"the server stopped (exit {srv.returncode})")
                time.sleep(1.5)
        raise last
    def __init__(self): self.cookies = requests.cookies.RequestsCookieJar()
    def get(self, path, **kw): return self._do("GET", path[len(base):] if path.startswith(base) else path, **kw)
    def post(self, path, **kw): return self._do("POST", path[len(base):] if path.startswith(base) else path, **kw)
s = Client()
res = {"market": market, "tag": tag}
try:
    for _ in range(200):
        try:
            if requests.get(base + "/api/health", timeout=2, proxies={"http": None, "https": None}).ok: break
        except requests.RequestException: time.sleep(0.15)
    r = s.post(base + "/api/auth/login", json={"email": EMAIL, "password": PASSWORD}); r.raise_for_status()
    t = time.time()
    with open(os.path.join(ROOT, "data", f"{market}.csv"), "rb") as f:
        up = s.post(base + "/api/upload", files={"file": (f"{market}.csv", f, "text/csv")}, timeout=600)
    res["uploadStatus"] = up.status_code; res["uploadSeconds"] = round(time.time() - t, 1)
    scan = s.get(base + "/api/outlets/duplicates", timeout=600).json()
    remove = [i for c in scan.get("clusters", []) if c.get("confidence") == "high" for i in c.get("suggestedRemoveIds", [])]
    if remove: s.post(base + "/api/outlets/hold-out", json={"outletIds": remove}, timeout=600)
    res["duplicatesRemoved"] = len(remove)
    bp = s.get(base + "/api/rtm/blueprint", timeout=600).json()
    json.dump(bp, open(os.path.join(out, "blueprint.json"), "w"))
    t = time.time()
    job = s.post(base + "/api/rtm/autopilot", json={"overrides": overrides}, timeout=600).json()
    st = {}
    while True:
        st = s.get(base + f"/api/jobs/{job['jobId']}", timeout=600).json()
        if st.get("status") in ("done", "failed"): break
        time.sleep(1)
    res["buildSeconds"] = round(time.time() - t, 1); res["status"] = st.get("status"); res["error"] = st.get("error")
    for name, path in (("scorecard", "/api/plan/scorecard"), ("outlets", "/api/outlets"), ("reps", "/api/reps"), ("schedules", "/api/schedules"), ("calendar", "/api/plan/calendar")):
        json.dump(s.get(base + path, timeout=600).json(), open(os.path.join(out, name + ".json"), "w"))
    sc = json.load(open(os.path.join(out, "scorecard.json")))
    res.update(grade=sc.get("grade"), score=sc.get("score"), reps=(sc.get("kpis") or {}).get("reps"))
except Exception as e:  # the run is recorded as failed, with why
    res["status"] = "crashed"; res["error"] = repr(e)[:300]
finally:
    try: os.killpg(os.getpgid(srv.pid), signal.SIGTERM)
    except ProcessLookupError: pass
    log.close()
json.dump(res, open(os.path.join(out, "run.json"), "w"))
subprocess.run(["rm", "-rf", data_dir])
print(json.dumps(res))
