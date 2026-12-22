# Turns the raw places of each market into an outlet list the app can plan: real coordinates and
# names, the kind of place as the channel, and a visit frequency a field team would give that kind.
import csv, json, os, random, sys, collections
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = HERE; os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
# market, country code to keep (None = all in the box), how many outlets, what it tests
MARKETS = [
    ("lebanon",   "LB", 3000, "whole small country: coast strip, mountains, one dominant city"),
    ("cairo",     "EG", 6000, "megacity, very dense, river through the middle"),
    ("riyadh",    "SA", 3000, "sprawling grid city, long distances inside town"),
    ("jordan",    "JO", 3500, "whole country: capital in the north, a city 300 km south, desert"),
    ("kenya",     "KE", 2500, "capital plus towns up to 150 km away"),
    ("lagos",     "NG", 3000, "city split by a lagoon: mainland and islands"),
    ("istanbul",  "TR", 5000, "city on two sides of a strait"),
    ("kurdistan", "IQ", 2000, "three cities 150 km apart with little between"),
    ("canarias",  "ES", 2500, "seven islands: no driving between them"),
    ("hochiminh", "VN", 4000, "ultra-dense Asian city"),
    ("iowa",      "US", 2000, "rural: one city and many small towns on a grid"),
    ("chile",     "CL", 3500, "two cities 100 km apart with a mountain range between"),
    ("oman",      "OM", 1200, "a thin coastal strip 250 km long"),
    ("pune",      "IN", 3000, "dense Indian city"),
    ("portugal",  "PT", 4000, "whole country, 560 km long, two big cities"),
]
# kind of place -> (channel as a planner would write it, visits a month, weight in the sample)
def kind(tax, cat):
    t = tax or cat
    if "supermarket" in t or t in ("warehouse_club_store", "discount_store"): return ("Supermarket", 4)
    if t == "convenience_store": return ("Minimarket", 2)
    if t in ("grocery_store", "food_and_beverage_store", "produce_store", "butcher_shop", "health_food_store", "liquor_store", "specialty_grocery_store", "international_grocery_store"): return ("Grocery", 2)
    if t == "pharmacy": return ("Pharmacy", 2)
    if t == "gas_station": return ("Petrol station", 2)
    if t in ("tobacco_shop", "newsstand", "kiosk"): return ("Kiosk", 1)
    if t in ("bakery", "coffee_shop", "cafe", "fast_food_restaurant", "ice_cream_shop", "dessert_shop"): return ("HoReCa", 1)
    return None
out_stats = []
for name, cc, target, what in MARKETS:
    rows, seen = [], set()
    for line in open(os.path.join(ROOT, "raw", f"{name}.jsonl")):
        r = json.loads(line)
        if r["conf"] < 0.6 or not r["name"] or (cc and r["country"] != cc) or r["status"] == "permanently_closed": continue
        k = kind(r["tax"], r["cat"])
        if not k: continue
        rows.append((r, k))
    rng = random.Random(20261222)
    # Eating places far outnumber shops in this data; keep them to a third so the list reads like a sales universe.
    shops = [x for x in rows if x[1][0] != "HoReCa"]; eat = [x for x in rows if x[1][0] == "HoReCa"]
    rng.shuffle(shops); rng.shuffle(eat)
    n_eat = min(len(eat), max(target // 3, target - len(shops)))
    pick = shops[:target - n_eat] + eat[:n_eat]
    pick = pick[:target]
    pick.sort(key=lambda x: x[0]["id"])
    path = os.path.join(ROOT, "data", f"{name}.csv")
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(["Outlet Code", "Outlet Name", "Address", "Latitude", "Longitude", "VF", "Channel"])
        for i, (r, (ch, vf)) in enumerate(pick):
            w.writerow([f"{name[:3].upper()}{i + 1:05d}", r["name"][:80], (r["addr"] or r["city"])[:80], r["lat"], r["lng"], vf, ch])
    ch = collections.Counter(k[0] for _, k in pick)
    lats = [r["lat"] for r, _ in pick]; lngs = [r["lng"] for r, _ in pick]
    print(f"{name:10} {len(pick):5} of {len(rows):6} eligible | {dict(ch.most_common())} | lat {min(lats):.2f}..{max(lats):.2f} lng {min(lngs):.2f}..{max(lngs):.2f} | {what}")
    out_stats.append({"name": name, "country": cc, "outlets": len(pick), "eligible": len(rows), "what": what})
json.dump(out_stats, open(os.path.join(ROOT, "data", "markets.json"), "w"), indent=1)
