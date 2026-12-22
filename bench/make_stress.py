# Lists that stress the app rather than the geography: very large, very small, one frequency only,
# no channel or frequency columns, and coordinates that are plainly wrong.
import csv, json, os, random, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = HERE
sys.path.insert(0, HERE)
def load(name, cc):
    rows = []
    for line in open(os.path.join(ROOT, "raw", f"{name}.jsonl")):
        r = json.loads(line)
        if r["conf"] < 0.6 or not r["name"] or r["country"] != cc: continue
        t = r["tax"] or r["cat"]
        if "supermarket" in t or t in ("warehouse_club_store", "discount_store"): k = ("Supermarket", 4)
        elif t == "convenience_store": k = ("Minimarket", 2)
        elif t in ("grocery_store", "food_and_beverage_store", "produce_store", "butcher_shop", "health_food_store", "liquor_store"): k = ("Grocery", 2)
        elif t == "pharmacy": k = ("Pharmacy", 2)
        elif t == "gas_station": k = ("Petrol station", 2)
        elif t in ("bakery", "coffee_shop", "cafe", "fast_food_restaurant"): k = ("HoReCa", 1)
        else: continue
        rows.append((r, k))
    return rows
def write(name, pick, what, cols=("vf", "channel"), vf=None):
    with open(os.path.join(ROOT, "data", f"{name}.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); head = ["Outlet Code", "Outlet Name", "Address", "Latitude", "Longitude"] + (["VF"] if "vf" in cols else []) + (["Channel"] if "channel" in cols else []); w.writerow(head)
        for i, (r, (ch, v)) in enumerate(pick):
            row = [f"S{i + 1:05d}", r["name"][:80], (r["addr"] or r["city"])[:80], r["lat"], r["lng"]] + ([vf or v] if "vf" in cols else []) + ([ch] if "channel" in cols else []); w.writerow(row)
    print(f"{name:16} {len(pick):6} outlets | {what}"); return {"name": name, "outlets": len(pick), "what": what}
rng = random.Random(99); out = []
ist = load("istanbul", "TR"); rng.shuffle(ist)
out.append(write("big15k", sorted(ist[:15000], key=lambda x: x[0]["id"]), "15,000 outlets in one city: does it finish, how long, how good"))
om = load("oman", "OM"); rng.shuffle(om)
out.append(write("tiny60", om[:60], "60 outlets: one rep or two"))
ca = load("cairo", "EG"); rng.shuffle(ca)
out.append(write("allweekly", ca[:1500], "every outlet weekly", vf=4))
pu = load("pune", "IN"); rng.shuffle(pu)
out.append(write("allmonthly", pu[:2500], "every outlet monthly", vf=1))
jo = load("jordan", "JO"); rng.shuffle(jo)
out.append(write("nocolumns", jo[:2500], "no frequency and no channel column: everything assumed", cols=()))
lb = load("lebanon", "LB"); rng.shuffle(lb); bad = lb[:1500]
for i in range(0, 40):                                   # forty rows with coordinates that cannot be right
    r = dict(bad[i][0])
    if i % 4 == 0: r["lat"], r["lng"] = r["lng"], r["lat"]            # swapped
    elif i % 4 == 1: r["lat"], r["lng"] = 0.0, 0.0                      # null island
    elif i % 4 == 2: r["lng"] = r["lng"] - 3.0                          # out at sea
    else: r["lat"] = r["lat"] + 8.0                                     # another country
    bad[i] = (r, bad[i][1])
out.append(write("badcoords", bad, "1,500 outlets, forty with impossible coordinates"))
json.dump(out, open(os.path.join(ROOT, "data", "stress.json"), "w"), indent=1)
