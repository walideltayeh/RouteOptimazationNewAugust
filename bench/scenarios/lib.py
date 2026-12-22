# Shared pieces for the scenario tests: start one build of the app on its own data folder, talk to
# it as a planner would, and check what every plan must satisfy whatever the settings.
import json, os, secrets, signal, subprocess, time, collections
import requests

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)      # bench/
REPO = os.environ.get("REPO") or os.path.dirname(ROOT)


class App:
    def __init__(self, build, port, name, osrm=None, max_table=None):
        self.port, self.base = port, f"http://localhost:{port}"
        self.dir = os.path.join(ROOT, "run", "scen", name); subprocess.run(["rm", "-rf", self.dir]); os.makedirs(os.path.join(self.dir, "appdata"))
        self.email, self.password = "bench@local.test", secrets.token_urlsafe(18)
        env = dict(os.environ, NODE_ENV="benchmark", PORT=str(port), DATA_DIR=os.path.join(self.dir, "appdata"), MAPBOX_PUBLIC_KEY="pk.local-benchmark-no-map",
                   SUPERUSER_EMAIL=self.email, SUPERUSER_PASSWORD=self.password)
        env.pop("OSRM_URL", None); env.pop("DATABASE_URL", None)
        if osrm: env["OSRM_URL"] = osrm
        if max_table: env["OSRM_MAX_TABLE"] = str(max_table)
        self.log = open(os.path.join(self.dir, "server.log"), "w")
        self.srv = subprocess.Popen(["node", os.path.join(build, "index.js")], cwd=REPO, env=env, stdout=self.log, stderr=subprocess.STDOUT, preexec_fn=os.setsid)
        self.cookies = requests.cookies.RequestsCookieJar()
        for _ in range(300):
            try:
                if requests.get(self.base + "/api/health", timeout=2, proxies={"http": None, "https": None}).ok: break
            except requests.RequestException: time.sleep(0.15)
        self.post("/api/auth/login", json={"email": self.email, "password": self.password}).raise_for_status()

    def _do(self, method, path, **kw):
        kw.setdefault("timeout", 900); last = None
        for attempt in range(60):
            try:
                with requests.Session() as one:
                    one.trust_env = False; one.cookies.update(self.cookies)
                    r = one.request(method, self.base + path, headers={"Connection": "close"}, **kw)
                    self.cookies.update(one.cookies); return r
            except (requests.ConnectionError, requests.exceptions.ChunkedEncodingError) as e:
                last = e
                if self.srv.poll() is not None: raise RuntimeError(f"the server stopped (exit {self.srv.returncode})")
                time.sleep(1.5)
        raise last
    def get(self, path, **kw): return self._do("GET", path, **kw)
    def post(self, path, **kw): return self._do("POST", path, **kw)
    def put(self, path, **kw): return self._do("PUT", path, **kw)
    def j(self, path): return self.get(path).json()

    def upload(self, market, path=None):
        p = path or os.path.join(ROOT, "data", f"{market}.csv")
        with open(p, "rb") as f: r = self.post("/api/upload", files={"file": (os.path.basename(p), f, "text/csv")}, timeout=900)
        scan = self.j("/api/outlets/duplicates")
        remove = [i for c in scan.get("clusters", []) if c.get("confidence") == "high" for i in c.get("suggestedRemoveIds", [])]
        if remove: self.post("/api/outlets/hold-out", json={"outletIds": remove})
        return r

    def wait(self, job_id):
        t = time.time()
        while True:
            st = self.j(f"/api/jobs/{job_id}")
            if st.get("status") in ("done", "failed"): st["seconds"] = round(time.time() - t, 1); return st
            time.sleep(0.7)

    def build(self, overrides=None, coverage=None):
        body = {"overrides": overrides or {}}
        if coverage: body["coverage"] = coverage
        r = self.post("/api/rtm/autopilot", json=body)
        if r.status_code != 202: return {"status": "refused", "http": r.status_code, "error": r.text[:300]}
        return self.wait(r.json()["jobId"])

    def plan(self):
        return {"outlets": self.j("/api/outlets"), "schedules": self.j("/api/schedules"), "reps": self.j("/api/reps"),
                "scorecard": self.j("/api/plan/scorecard"), "calendar": self.j("/api/plan/calendar")}

    def stop(self):
        try: os.killpg(os.getpgid(self.srv.pid), signal.SIGTERM)
        except ProcessLookupError: pass
        self.log.close(); subprocess.run(["rm", "-rf", os.path.join(self.dir, "appdata")])


def check(plan, repeats=4):
    """What must hold for any plan. Returns a dict of counts; all zero is a sound plan."""
    outlets, sch = plan["outlets"], plan["schedules"]
    by_id = {o["id"]: o for o in outlets}
    seen = collections.defaultdict(list); bad = collections.Counter()
    for s in sch:
        ids = s["outletIds"]; order = s.get("routeOrder") or ids
        if len(set(ids)) != len(ids): bad["an outlet twice on one day"] += 1
        if sorted(order) != sorted(ids): bad["stop order is not the day's outlets"] += 1
        if not ids: bad["empty day"] += 1
        for i in ids:
            o = by_id.get(i)
            if o is None: bad["a day holds an outlet that no longer exists"] += 1; continue
            if o.get("repId") != s["repId"]: bad["an outlet on a day of a rep who does not own it"] += 1
            if o.get("territory") == "Excluded" or o.get("heldOutReason"): bad["a held-out outlet on a day"] += 1
            seen[i].append((s["week"], s["dayOfWeek"]))
    slots = collections.Counter((s["repId"], s["week"], s["dayOfWeek"]) for s in sch)
    bad["two routes for one rep on one day"] += sum(1 for v in slots.values() if v > 1)
    for o in outlets:
        if not o.get("repId"):
            if o["id"] in seen: bad["an outlet with no rep on a day"] += 1
            continue
        want = min(repeats, max(1, int(o.get("visitFrequency") or 1))); got = seen.get(o["id"], [])
        if len(got) != want: bad["wrong number of visits"] += 1
        if len({d for _, d in got}) > 1: bad["visits on different weekdays"] += 1
        if len(set(got)) != len(got): bad["visited twice the same day"] += 1
        wk = sorted(w for w, _ in got)
        if want == 2 and len(wk) == 2 and wk[1] - wk[0] != 2: bad["fortnightly visits not two weeks apart"] += 1
    return {k: v for k, v in bad.items() if v}


def kpis(plan):
    sc = plan["scorecard"]; k = sc.get("kpis") or {}
    cal = plan["calendar"]; days = [x for r in cal.get("reps", []) for x in r["days"]]
    over = sum(1 for x in days if x["minutes"] > cal["shiftMinutes"] + cal["graceMinutes"]) if days else 0
    return {"grade": f"{sc.get('grade')}{sc.get('score')}", "reps": k.get("reps"), "planned": k.get("planned"), "held": k.get("heldForReview"), "excluded": k.get("excluded"), "v/day": k.get("visitsPerDay"),
            "inBand%": k.get("daysInBandPct"), "km/day": k.get("kmPerDay"), "h": f"{k.get('workdayHours')}/{k.get('maxWorkdayHours')}", "over": f"{over}/{len(days)}",
            "ovl%": k.get("routeOverlapPct"), "terr%": k.get("territoryOverlapPct"), "bal%": k.get("repBalancePct"), "basis": f"{k.get('kmBasis')}/{k.get('driveTimeBasis')}",
            "fails": ",".join(c["id"] for c in sc.get("checks", []) if c["status"] == "fail")}


def membership(plan):
    """Who is on which day, whatever the order: for comparing two plans. Reps by name: a re-plan makes them anew."""
    name = {r["id"]: r.get("name") for r in plan["reps"]}
    return sorted((name.get(s["repId"], s["repId"]), s["week"], s["dayOfWeek"], tuple(sorted(s["outletIds"]))) for s in plan["schedules"])


def difference(a, b):
    """How far apart two plans are: days that differ, and outlets on a different (rep, week, weekday)."""
    A, B = set(membership(a)), set(membership(b))
    where = lambda plan: {(i, w, d): n for n, w, d, ids in membership(plan) for i in ids}
    wa, wb = where(a), where(b)
    return {"daysOnlyInOne": len(A ^ B), "visitsElsewhere": sum(1 for k in wa if wb.get(k) != wa[k]) + sum(1 for k in wb if k not in wa)}
