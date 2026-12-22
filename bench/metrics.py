# Measures a finished plan from outside the app: what its own scorecard says, and three yardsticks
# the app had no part in - the stop order against a local-search travelling-salesman solver, a
# rep's week against a vehicle-routing solver given the same stops and the same day sizes, and
# the territories against a compactness-first balanced clustering.
#   python metrics.py <tag> [markets...]        -> run/<tag>/<market>/metrics.json and a table
import json, math, os, random, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = HERE
tag = sys.argv[1]
markets = sys.argv[2:] or [m["name"] for m in json.load(open(os.path.join(ROOT, "data", "markets.json")))]
FAST = os.environ.get("FAST") == "1"      # skip the vehicle-routing yardstick (the slow one)


def path_len(D, order): return float(sum(D[order[i], order[i + 1]] for i in range(len(order) - 1)))


def improve(D, order):
    """2-opt and or-opt on an open path, to a local optimum."""
    order = list(order); n = len(order)
    if n < 4: return order
    better = True
    while better:
        better = False
        for i in range(n - 1):                       # 2-opt: reverse order[i+1..j]
            for j in range(i + 1, n):
                a, b = order[i], order[i + 1] if i + 1 < n else None
                c, d = order[j], order[j + 1] if j + 1 < n else None
                if b is None or j == i: continue
                old = D[a, b] + (D[c, d] if d is not None else 0.0)
                new = D[a, c] + (D[b, d] if d is not None else 0.0)
                if new < old - 1e-9: order[i + 1:j + 1] = reversed(order[i + 1:j + 1]); better = True
        for j in range(1, n):                        # and the head: reverse order[0..j-1]
            if j < n and D[order[0], order[j]] < D[order[j - 1], order[j]] - 1e-9: order[0:j] = reversed(order[0:j]); better = True
        for seg in (1, 2, 3):                        # or-opt: move a run of 1-3 stops elsewhere, either way round
            i = 0
            while i + seg <= n:
                run = order[i:i + seg]; rest = order[:i] + order[i + seg:]
                prev = order[i - 1] if i > 0 else None; nxt = order[i + seg] if i + seg < n else None
                gain = (D[prev, run[0]] if prev is not None else 0) + (D[run[-1], nxt] if nxt is not None else 0) - (D[prev, nxt] if prev is not None and nxt is not None else 0)
                best, where, rev = 1e-9, None, False
                for p in range(len(rest) + 1):
                    u = rest[p - 1] if p > 0 else None; v = rest[p] if p < len(rest) else None
                    base = D[u, v] if u is not None and v is not None else 0
                    for r in (False, True):
                        s, e = (run[-1], run[0]) if r else (run[0], run[-1])
                        cost = (D[u, s] if u is not None else 0) + (D[e, v] if v is not None else 0) - base
                        if gain - cost > best: best, where, rev = gain - cost, p, r
                if where is not None and not (where == i and not rev):
                    order = rest[:where] + (run[::-1] if rev else run) + rest[where:]; better = True
                else: i += 1
    return order


def best_path(D, order, rng):
    n = len(order); best = improve(D, order); bl = path_len(D, best)
    for start in rng.sample(range(n), min(n, 4)):    # nearest-neighbour from a few starts, then the same polish
        left = set(range(n)); left.discard(start); tour = [start]
        while left:
            nx = min(left, key=lambda j: D[tour[-1], j]); tour.append(nx); left.discard(nx)
        t = improve(D, tour); tl = path_len(D, t)
        if tl < bl - 1e-9: best, bl = t, tl
    return bl


def week_vrp(XY, days, seconds=6):
    """The same stops, the same number of days, no day larger or smaller than the plan's own: shortest total driving a routing solver finds."""
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2
    nodes = [i for d in days for i in d]; n = len(nodes); k = len(days)
    P = XY[nodes]; D = np.hypot(P[:, None, 0] - P[None, :, 0], P[:, None, 1] - P[None, :, 1])
    M = np.zeros((n + 1, n + 1), dtype=np.int64); M[1:, 1:] = np.round(D * 1000).astype(np.int64)
    mgr = pywrapcp.RoutingIndexManager(n + 1, k, 0); r = pywrapcp.RoutingModel(mgr)
    cb = r.RegisterTransitCallback(lambda a, b: int(M[mgr.IndexToNode(a), mgr.IndexToNode(b)]))
    r.SetArcCostEvaluatorOfAllVehicles(cb)
    one = r.RegisterUnaryTransitCallback(lambda a: 0 if mgr.IndexToNode(a) == 0 else 1)
    r.AddDimension(one, 0, max(len(d) for d in days), True, "n"); dim = r.GetDimensionOrDie("n")
    lo = min(len(d) for d in days)
    for v in range(k): dim.SetCumulVarSoftLowerBound(r.End(v), lo, 10_000_000)
    p = pywrapcp.DefaultRoutingSearchParameters()
    p.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    p.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    p.time_limit.FromSeconds(seconds)
    # twice: from the plan's own days (so the solver can only do as well or better), and from scratch
    # (so it is not held near the plan's own answer); the shorter of the two counts
    init = r.ReadAssignmentFromRoutes([[nodes.index(i) + 1 for i in d] for d in days], True)
    best = None
    for sol in ((r.SolveFromAssignmentWithParameters(init, p) if init else None), r.SolveWithParameters(p)):
        if not sol: continue
        km, sizes = 0.0, []
        for v in range(k):
            i = r.Start(v); seq = []
            while not r.IsEnd(i):
                if mgr.IndexToNode(i) != 0: seq.append(mgr.IndexToNode(i) - 1)
                i = sol.Value(r.NextVar(i))
            sizes.append(len(seq)); km += sum(D[seq[j], seq[j + 1]] for j in range(len(seq) - 1))
        if min(sizes) >= lo and (best is None or km < best[0]): best = (km, sizes)
    return best


def balanced_kmeans(XY, w, k, tol, rng, rounds=20):
    """Territories built for compactness alone, each within `tol` of an equal share of the work."""
    n = len(XY); cap = w.sum() / k * (1 + tol)
    C = XY[rng.choice(n, 1)]
    while len(C) < k:                                # k-means++ seeding
        d2 = ((XY[:, None, :] - C[None, :, :]) ** 2).sum(-1).min(1); C = np.vstack([C, XY[rng.choice(n, 1, p=d2 * w / (d2 * w).sum())]])
    lab = None
    for _ in range(rounds):
        Dm = np.hypot(XY[:, None, 0] - C[None, :, 0], XY[:, None, 1] - C[None, :, 1])
        srt = np.sort(Dm, 1); regret = srt[:, 1] - srt[:, 0]
        load = np.zeros(k); new = np.full(n, -1)
        for i in np.argsort(-regret):                # the outlets with most to lose choose first
            for c in np.argsort(Dm[i]):
                if load[c] + w[i] <= cap: new[i] = c; load[c] += w[i]; break
            else: c = int(np.argmin(load)); new[i] = c; load[c] += w[i]
        if lab is not None and (new == lab).all(): break
        lab = new
        C = np.array([np.average(XY[lab == c], axis=0, weights=w[lab == c]) if (lab == c).any() else C[c] for c in range(k)])
    return lab


def spread_km(XY, w, lab):
    tot = 0.0
    for c in set(lab.tolist()):
        m = lab == c; cen = np.average(XY[m], axis=0, weights=w[m]); tot += (np.hypot(XY[m, 0] - cen[0], XY[m, 1] - cen[1]) * w[m]).sum()
    return tot / w.sum()


def island_of(lat, lng):                             # the Canary Islands, by box
    if lng < -17.85: return "El Hierro"
    if lng < -17.65: return "La Palma"
    if lng < -17.05: return "La Gomera"
    if lng < -16.05: return "Tenerife"
    if lng < -15.2: return "Gran Canaria"
    return "Lanzarote" if lat > 28.8 else "Fuerteventura"


def strait_side(lat, lng):                           # Istanbul: which side of the Bosphorus
    line = [(41.25, 29.13), (41.17, 29.075), (41.11, 29.06), (41.08, 29.05), (41.045, 29.03), (41.02, 29.005), (41.0, 28.995), (40.85, 28.995)]
    for (la1, lo1), (la2, lo2) in zip(line, line[1:]):
        if la2 <= lat <= la1: return "Europe" if lng < lo1 + (lo2 - lo1) * (la1 - lat) / max(1e-9, la1 - la2) else "Asia"
    return "Europe" if lng < 29.0 else "Asia"


rows = []
for market in markets:
    d = os.path.join(ROOT, "run", tag, market)
    if not os.path.exists(os.path.join(d, "scorecard.json")): print(market, "no plan"); continue
    run = json.load(open(os.path.join(d, "run.json"))); sc = json.load(open(os.path.join(d, "scorecard.json")))
    if run.get("status") != "done" or "kpis" not in sc: print(market, "not built:", run.get("status"), run.get("error")); rows.append({"market": market, "status": run.get("status")}); continue
    outlets = json.load(open(os.path.join(d, "outlets.json"))); sch = json.load(open(os.path.join(d, "schedules.json")))
    cal = json.load(open(os.path.join(d, "calendar.json"))); bp = json.load(open(os.path.join(d, "blueprint.json")))
    k = sc["kpis"]; rng = random.Random(7); nrng = np.random.default_rng(7)
    lat0 = np.mean([o["latitude"] for o in outlets]); kx = 111.32 * math.cos(math.radians(lat0))
    idx = {o["id"]: i for i, o in enumerate(outlets)}
    XY = np.array([[o["longitude"] * kx, o["latitude"] * 110.57] for o in outlets])
    m = {"market": market, "status": "done", "buildSeconds": run["buildSeconds"], "grade": sc["grade"], "score": sc["score"], "reps": k["reps"], "planned": k["planned"],
         "held": k["heldForReview"], "balanceBy": k["balanceBy"], "visitsPerDay": k["visitsPerDay"], "kmPerDay": k["kmPerDay"], "workdayHours": k["workdayHours"], "maxWorkdayHours": k["maxWorkdayHours"],
         "overDays": k["overloadedDays"], "dayRoutes": k["dayRoutes"], "routeOverlapPct": k["routeOverlapPct"], "territoryOverlapPct": k["territoryOverlapPct"], "repBalancePct": k["repBalancePct"],
         "longHops": k["longHops"], "avoidableLongHops": k["avoidableLongHops"], "longestHopKm": k["longestHopKm"], "evenDaysPct": k.get("evenDaysPct"), "daysInBandPct": k.get("daysInBandPct"),
         "band": [bp["setup"]["minVisitsPerDay"], bp["setup"]["maxVisitsPerDay"]], "hopKm": bp["setup"]["maxHopKm"],
         "failing": [c["id"] for c in sc["checks"] if c["status"] == "fail"], "warning": [c["id"] for c in sc["checks"] if c["status"] == "warn"]}
    # the calendar: how long the days really are
    days = [x for r in cal["reps"] for x in r["days"]]; mins = np.array([x["minutes"] for x in days]); shift = cal["shiftMinutes"]
    m.update(daysOverPct=round(100 * float((mins > shift + cal["graceMinutes"]).mean()), 1), daysOver1hPct=round(100 * float((mins > shift + 60).mean()), 1), p95Hours=round(float(np.percentile(mins, 95)) / 60, 2),
             daysUnder6hPct=round(100 * float((mins < 360).mean()), 1), dayHoursCv=round(float(mins.std() / mins.mean()), 3))
    # frequency: every outlet gets its visits, the same weekday each time
    seen = {}
    for s in sch:
        for oid in s["outletIds"]: seen.setdefault(oid, []).append((s["week"], s["dayOfWeek"]))
    planned = [o for o in outlets if o.get("repId")]
    wrong = sum(1 for o in planned if len(seen.get(o["id"], [])) != (o["visitFrequency"] or 1))
    mixed = sum(1 for o in planned if len({dw for _, dw in seen.get(o["id"], [])}) > 1)
    m.update(wrongVisitCount=wrong, visitsOnDifferentWeekdays=mixed)
    # 1. stop order against a travelling-salesman local search
    routes = [[idx[i] for i in (s.get("routeOrder") or s["outletIds"]) if i in idx] for s in sch]
    sample = [r for r in routes if len(r) >= 5]; rng.shuffle(sample); sample = sample[:120]
    gaps = []
    for r in sample:
        P = XY[r]; D = np.hypot(P[:, None, 0] - P[None, :, 0], P[:, None, 1] - P[None, :, 1])
        mine = path_len(D, list(range(len(r)))); best = best_path(D, list(range(len(r))), rng)
        gaps.append((mine / best - 1) * 100 if best > 1e-9 else 0.0)
    m.update(orderGapMeanPct=round(float(np.mean(gaps)), 2), orderGapP90Pct=round(float(np.percentile(gaps, 90)), 2), orderWorsePct=round(100 * float((np.array(gaps) > 5).mean()), 1))
    # 2. a rep's week against a vehicle-routing solver
    if not FAST:
        by_rep = {}
        for s in sch:
            if s["week"] == 1: by_rep.setdefault(s["repId"], []).append([idx[i] for i in (s.get("routeOrder") or s["outletIds"]) if i in idx])
        reps = sorted(by_rep); rng.shuffle(reps); ratios = []
        for rep in reps[:4]:
            dd = [x for x in by_rep[rep] if x]
            if len(dd) < 2: continue
            mine = sum(float(np.hypot(*(XY[x[j]] - XY[x[j + 1]]))) for x in dd for j in range(len(x) - 1))
            got = week_vrp(XY, dd)
            if got and got[0] > 1e-6: ratios.append(mine / got[0])
        if ratios: m.update(weekVsSolver=round(float(np.mean(ratios)), 3), weekVsSolverWorst=round(float(np.max(ratios)), 3))
    # 3. territories against compactness-first balanced clustering
    pl = [i for i, o in enumerate(outlets) if o.get("repId")]
    rep_of = {r: n for n, r in enumerate(sorted({outlets[i]["repId"] for i in pl}))}
    lab = np.array([rep_of[outlets[i]["repId"]] for i in pl]); w = np.array([float(outlets[i]["visitFrequency"] or 1) for i in pl]); P = XY[pl]
    loads = np.array([w[lab == c].sum() for c in range(len(rep_of))]); tol = max(0.1, float(loads.max() / loads.mean() - 1))
    mine = spread_km(P, w, lab); other = min(spread_km(P, w, balanced_kmeans(P, w, len(rep_of), tol, np.random.default_rng(s))) for s in (1, 2, 3)) if len(rep_of) > 1 else mine
    m.update(territorySpreadKm=round(mine, 2), territoryVsCompact=round(mine / other, 3) if other > 1e-9 else 1.0, repLoadSpreadPct=round(100 * float((loads.max() - loads.min()) / loads.mean()), 1))
    # water: days that would need a boat
    if market in ("canarias", "istanbul"):
        f = island_of if market == "canarias" else strait_side
        part = [f(o["latitude"], o["longitude"]) for o in outlets]
        m["daysAcrossWater"] = sum(1 for r in routes if len({part[i] for i in r}) > 1)
        m["repsAcrossWater"] = sum(1 for rep in rep_of if len({part[i] for i in pl if outlets[i]["repId"] == rep}) > 1)
    json.dump(m, open(os.path.join(d, "metrics.json"), "w"), indent=1); rows.append(m)

json.dump(rows, open(os.path.join(ROOT, "run", tag, "summary.json"), "w"), indent=1)
hdr = f"{'market':10} {'grade':>7} {'reps':>4} {'v/day':>11} {'km/d':>6} {'h avg/max':>10} {'over%':>6} {'>1h%':>5} {'ovlp%':>6} {'hops':>9} {'bal%':>5} {'order':>11} {'week':>10} {'terr':>5} {'water':>6} {'sec':>4}  fails"
print(hdr)
for m in rows:
    if m.get("status") != "done": print(f"{m['market']:10} {m.get('status')}"); continue
    v = m["visitsPerDay"]
    print(f"{m['market']:10} {m['grade'] + ' ' + str(m['score']):>7} {m['reps']:>4} {str(v['min']) + '/' + str(v['avg']) + '/' + str(v['max']):>11} {m['kmPerDay']:>6} {str(m['workdayHours']) + '/' + str(m['maxWorkdayHours']):>10} {m['daysOverPct']:>6} {m['daysOver1hPct']:>5} {m['routeOverlapPct']:>6} "
          f"{str(m['avoidableLongHops']) + '/' + str(m['longHops']):>9} {m['repBalancePct']:>5} {str(m['orderGapMeanPct']) + '/' + str(m['orderGapP90Pct']):>11} {str(m.get('weekVsSolver', '-')) + '/' + str(m.get('weekVsSolverWorst', '-')):>10} {m['territoryVsCompact']:>5} {str(m.get('daysAcrossWater', '')):>6} {m['buildSeconds']:>4.0f}  {','.join(m['failing'])} | {','.join(m['warning'])}")
ok = [m for m in rows if m.get("status") == "done"]
if ok:
    g = {x: sum(1 for m in ok if m["grade"] == x) for x in "ABCD"}
    print(f"\n{len(ok)} markets: grades {g}, mean score {np.mean([m['score'] for m in ok]):.1f}, days over the shift {np.mean([m['daysOverPct'] for m in ok]):.1f}%, order gap {np.mean([m['orderGapMeanPct'] for m in ok]):.2f}%, "
          f"week vs solver {np.mean([m['weekVsSolver'] for m in ok if 'weekVsSolver' in m]) if any('weekVsSolver' in m for m in ok) else float('nan'):.3f}, territories vs compact {np.mean([m['territoryVsCompact'] for m in ok]):.3f}, build {sum(m['buildSeconds'] for m in ok):.0f}s")
