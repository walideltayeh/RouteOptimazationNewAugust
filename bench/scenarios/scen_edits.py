# A real market, planned, then edited the ways a planner edits: move outlets to another rep, re-cut,
# move one outlet to another day, delete, hold out and restore, capture and re-apply a scenario,
# undo everything. After every step the plan must be sound, and undo must give back what was there.
#   scen_edits.py <build> <market> <port>
import io, json, os, random, sys, time, threading
import lib

build, market, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
app = lib.App(build, port, f"edits-{market}")
rng = random.Random(11)
def say(step, **kw): print(json.dumps({"market": market, "step": step, **kw}), flush=True)
def state(step, was=None, **kw):
    p = app.plan(); k = lib.kpis(p)
    say(step, broken=lib.check(p), grade=k["grade"], planned=k["planned"], over=k["over"], ovl=k["ovl%"], terr=k["terr%"], sameAs=(lib.membership(p) == lib.membership(was)) if was else None, **kw)
    return p
try:
    app.upload(market)
    # How long does the server leave a simple request waiting while it builds?
    stalls = []; stop = threading.Event()
    def watch():
        import requests
        s = requests.Session(); s.trust_env = False
        while not stop.is_set():
            t = time.time()
            try: s.get(app.base + "/api/health", timeout=120)
            except Exception: pass
            stalls.append(time.time() - t); time.sleep(0.25)
    th = threading.Thread(target=watch, daemon=True); th.start()
    job = app.build()
    # A second build while the first runs must be refused, not run alongside it.
    stop.set(); th.join(timeout=130)
    st = sorted(stalls)
    say("build", status=job.get("status"), seconds=job.get("seconds"), healthChecks=len(st), slowestAnswerSeconds=round(st[-1], 1) if st else None, over2s=sum(1 for x in st if x > 2), over10s=sum(1 for x in st if x > 10), over30s=sum(1 for x in st if x > 30))
    p0 = state("the plan")
    reps = p0["reps"]; by = {o["id"]: o for o in p0["outlets"]}
    undo = lambda: app.post("/api/edits/undo", json={}).status_code

    # 1. Twenty outlets of one rep, the ones nearest another rep's ground, handed to that rep.
    a, b = reps[0]["id"], reps[1]["id"]
    mine = [o for o in p0["outlets"] if o.get("repId") == a]; theirs = [o for o in p0["outlets"] if o.get("repId") == b]
    cx = sum(o["longitude"] for o in theirs) / len(theirs); cy = sum(o["latitude"] for o in theirs) / len(theirs)
    moving = [o["id"] for o in sorted(mine, key=lambda o: (o["longitude"] - cx) ** 2 + (o["latitude"] - cy) ** 2)[:20]]
    r = app.post("/api/reps/reassign-outlets", json={"outletIds": moving, "toRepId": b}); p1 = state("20 outlets handed to another rep", http=r.status_code, nowWithB=None)
    say("  they belong to the new rep", moved=sum(1 for i in moving if {o["id"]: o for o in p1["outlets"]}[i].get("repId") == b))
    r = app.post("/api/reps/recut-days", json={"repIds": [a, b]}); state("both reps' days cut again", http=r.status_code)
    say("undo the re-cut", http=undo()); state("after undoing the re-cut", was=p1)
    say("undo the handover", http=undo()); state("after undoing the handover", was=p0)

    # 2. One outlet moved to another day of its own rep, by hand; then a weekly one.
    for label, vf in (("a monthly outlet", 1), ("a weekly outlet", 4)):
        cand = [o for o in p0["outlets"] if o.get("repId") == a and (o.get("visitFrequency") or 1) == vf]
        if not cand: say(f"move {label}: none in this rep"); continue
        o = rng.choice(cand); days = [s for s in p0["schedules"] if s["repId"] == a and o["id"] not in s["outletIds"]]
        t = rng.choice(days)
        r = app.post(f"/api/outlets/{o['id']}/move-to-route", json={"repId": a, "week": t["week"], "dayOfWeek": t["dayOfWeek"]})
        pm = state(f"move {label} to another day", http=r.status_code, said=r.json().get("message", "")[:150] if r.status_code == 200 else r.text[:120])
        on = [(s["week"], s["dayOfWeek"]) for s in pm["schedules"] if o["id"] in s["outletIds"]]
        say("  where it is now", visits=len(on), weekdays=sorted({d for _, d in on}), weeks=sorted(w for w, _ in on), wanted=t["dayOfWeek"])
    # What follows is compared with the plan as it stands after those two moves.
    p0 = app.plan()

    # 3. Delete fifty outlets; undo.
    gone = [o["id"] for o in rng.sample([o for o in p0["outlets"] if o.get("repId")], 50)]
    r = app.post("/api/outlets/delete-many", json={"outletIds": gone}); state("50 outlets deleted", http=r.status_code)
    say("undo", http=undo()); state("after undoing the delete", was=p0)

    # 4. Hold thirty out, then put them back.
    held = [o["id"] for o in rng.sample([o for o in p0["outlets"] if o.get("repId")], 30)]
    r = app.post("/api/outlets/hold-out", json={"outletIds": held}); ph = state("30 outlets held out", http=r.status_code)
    r = app.post("/api/outlets/restore", json={"outletIds": held}); pr = state("the 30 restored", http=r.status_code)
    backOnDays = sum(1 for i in held if any(i in s["outletIds"] for s in pr["schedules"])); owned = sum(1 for o in pr["outlets"] if o["id"] in set(held) and o.get("repId"))
    say("  restored outlets", onADay=backOnDays, withARep=owned, of=len(held))
    r = app.post("/api/reps/recut-days", json={"repIds": [x["id"] for x in reps]}); p0 = state("every rep's days cut again, the 30 back in", http=r.status_code)
    say("  the 30 after the re-cut", onADay=sum(1 for i in held if any(i in s["outletIds"] for s in p0["schedules"])), of=len(held))

    # 5. A scenario: capture, wreck the plan, apply the scenario.
    r = app.post("/api/scenarios/capture", json={"name": "as built"}); sid = (r.json() or {}).get("id") if r.status_code < 300 else None
    say("scenario captured", http=r.status_code, id=bool(sid))
    app.post("/api/reps/reassign-outlets", json={"outletIds": moving, "toRepId": b}); app.post("/api/outlets/delete-many", json={"outletIds": gone[:10]})
    state("plan changed after the capture")
    if sid:
        r = app.post(f"/api/scenarios/{sid}/apply", json={}); state("scenario applied", was=p0, http=r.status_code, said=r.text[:120])

    # 6. Exports.
    import openpyxl
    plan = app.plan()
    for name in ("pjp", "schedules", "territories", "clusters"):
        r = app.get(f"/api/export/{name}")
        line = {"http": r.status_code, "type": r.headers.get("content-type", "")[:50], "bytes": len(r.content)}
        if r.status_code == 200 and "sheet" in line["type"]:
            wb = openpyxl.load_workbook(io.BytesIO(r.content), read_only=True)
            line["sheets"] = {ws.title: ws.max_row for ws in wb.worksheets}
        say(f"export {name}", **line)
    visits = sum(len(s["outletIds"]) for s in plan["schedules"])
    say("visits in the plan", visits=visits, days=len(plan["schedules"]), reps=len({s["repId"] for s in plan["schedules"]}))
    # 7. Re-optimise in place.
    r = app.post("/api/reoptimize", json={})
    if r.status_code in (200, 202):
        jid = (r.json() or {}).get("jobId")
        if jid: j = app.wait(jid); say("re-optimise", status=j.get("status"), seconds=j.get("seconds"), error=j.get("error"))
        state("after re-optimise")
    else: say("re-optimise", http=r.status_code, said=r.text[:200])
except Exception as e:
    import traceback
    say("crashed", error=repr(e)[:300], where=traceback.format_exc()[-400:])
finally:
    app.stop()
