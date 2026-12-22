# Prints one run, or two runs side by side.   table.py <tag> [<other tag>]
import json, os, sys
import numpy as np
ROOT = os.path.dirname(os.path.abspath(__file__))
def load(tag):
    out = {}
    for m in json.load(open(os.path.join(ROOT, "data", "markets.json"))):
        p = os.path.join(ROOT, "run", tag, m["name"], "metrics.json")
        if os.path.exists(p): out[m["name"]] = json.load(open(p))
    return out
tags = sys.argv[1:]; runs = [load(t) for t in tags]
cols = [("grade", lambda m: f"{m['grade']}{m['score']}"), ("reps", lambda m: m["reps"]), ("km/day", lambda m: m["kmPerDay"]), ("h avg", lambda m: m["workdayHours"]), ("h max", lambda m: m["maxWorkdayHours"]),
        ("over%", lambda m: m["daysOverPct"]), ("ovlp%", lambda m: m["routeOverlapPct"]), ("bal%", lambda m: m["repBalancePct"]), ("order%", lambda m: m["orderGapMeanPct"]),
        ("week", lambda m: m.get("weekVsSolver", "-")), ("terr", lambda m: m["territoryVsCompact"]), ("water", lambda m: m.get("daysAcrossWater", "")), ("sec", lambda m: round(m["buildSeconds"]))]
print(f"{'market':10} " + " ".join(f"{c:>{7 * len(tags) + len(tags) - 1}}" for c, _ in cols) + "  fails")
for name in runs[0]:
    cells = []
    for c, f in cols: cells.append("/".join(f"{str(f(r[name])) if name in r else '-':>7}" for r in runs))
    print(f"{name:10} " + " ".join(cells) + "  " + " -> ".join(",".join(r[name]["failing"]) if name in r else "-" for r in runs))
for t, r in zip(tags, runs):
    ok = list(r.values()); g = {x: sum(1 for m in ok if m["grade"] == x) for x in "ABCD"}
    wk = [m["weekVsSolver"] for m in ok if "weekVsSolver" in m]
    print(f"{t:6}: grades {g} | mean score {np.mean([m['score'] for m in ok]):.1f} | km/day {np.mean([m['kmPerDay'] for m in ok]):.1f} | days over {np.mean([m['daysOverPct'] for m in ok]):.1f}% | overlap {np.mean([m['routeOverlapPct'] for m in ok]):.1f}% | "
          f"balance {np.mean([m['repBalancePct'] for m in ok]):.1f}% | order gap {np.mean([m['orderGapMeanPct'] for m in ok]):.2f}% | week vs solver {np.mean(wk) if wk else float('nan'):.3f} | reps {sum(m['reps'] for m in ok)} | build {sum(m['buildSeconds'] for m in ok):.0f}s")
