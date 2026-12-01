#!/usr/bin/env python3
"""
Builds server/geodata/places.tsv.gz: the towns and neighbourhoods the
coverage planner names areas after, with their population where it is known.

Source: GeoNames (https://www.geonames.org), Creative Commons Attribution 4.0.
  - cities5000: every place in the world with 5,000 people or more;
  - the country files of the markets the app is used in, for every named
    place there (villages, neighbourhoods), most without a population.

Run:  python3 scripts/build-places.py [download-cache-dir]
One row a place: name, country code, latitude, longitude, population, kind
(C capital, A seat of a first-level region, a seat of a lower one, P place,
X a section of a place, L a locality). Sorted, and gzipped without a
timestamp, so the same sources give the same file.
"""
import gzip, io, os, sys, urllib.request, zipfile

COUNTRIES = ["LB", "SY", "IQ", "JO", "SA", "AE", "KW", "QA", "BH", "OM", "EG", "PS", "LY"]
KIND = {"PPLC": "C", "PPLA": "A", "PPLA2": "a", "PPLA3": "a", "PPLA4": "a", "PPLA5": "a", "PPLG": "a",
        "PPL": "P", "PPLS": "P", "STLMT": "P", "PPLX": "X", "PPLL": "L"}
BASE = "https://download.geonames.org/export/dump/"
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cache = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, ".places-cache")
os.makedirs(cache, exist_ok=True)

def rows(name):
    path = os.path.join(cache, name + ".zip")
    if not os.path.exists(path):
        print("downloading", name); urllib.request.urlretrieve(BASE + name + ".zip", path)
    with zipfile.ZipFile(path) as z:
        for line in io.TextIOWrapper(z.open(name + ".txt"), encoding="utf-8"):
            f = line.rstrip("\n").split("\t")
            if f[6] == "P" and f[7] in KIND: yield f

places = {}
for f in rows("cities5000"): places[f[0]] = f
for c in COUNTRIES:
    for f in rows(c): places.setdefault(f[0], f)

out = sorted(((f[2] or f[1]).replace("\t", " "), f[8], round(float(f[4]), 4), round(float(f[5]), 4), int(f[14] or 0), KIND[f[7]]) for f in places.values())
out.sort(key=lambda r: (r[1], r[2], r[3], r[0]))
target = os.path.join(root, "server", "geodata", "places.tsv.gz")
os.makedirs(os.path.dirname(target), exist_ok=True)
with open(target, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0, compresslevel=9) as g:
    for name, cc, lat, lng, pop, kind in out: g.write(f"{name}\t{cc}\t{lat}\t{lng}\t{pop}\t{kind}\n".encode("utf-8"))
print(len(out), "places,", sum(1 for r in out if r[4] > 0), "with a population ->", target, os.path.getsize(target), "bytes")
