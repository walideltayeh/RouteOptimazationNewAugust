#!/usr/bin/env python3
"""
Builds server/geodata/population.bin.gz: how many people live in each square
kilometre of the markets the app is used in. The coverage planner uses it to
say how many people the outlets of an area serve.

Source: WorldPop (https://www.worldpop.org), "Population counts, 1 km,
UN-adjusted, 2020", Creative Commons Attribution 4.0.

Run:  python3 scripts/build-population.py [download-cache-dir]
Needs: pip install numpy tifffile imagecodecs

The file is a list of runs along lines of latitude, little-endian:
  uint16 row, uint16 column, uint16 n, then n bytes, one a cell.
A cell is 1/120 of a degree each way. Row r and column c have their centre at
  latitude (r - 10800 + 0.45) / 120, longitude (c - 21600 + 0.35) / 120
(the WorldPop lattice). A byte b > 0 is 10 * 1.045^b people, so within 2.3%;
0 is a cell with fewer than 25 people, kept only to join two runs.
"""
import gzip, math, os, struct, sys, urllib.request
import numpy as np, tifffile

COUNTRIES = ["LBN", "SYR", "IRQ", "JOR", "SAU", "ARE", "KWT", "QAT", "BHR", "OMN", "EGY", "PSE", "LBY"]
BASE = "https://data.worldpop.org/GIS/Population/Global_2000_2020_1km_UNadj/2020/{0}/{1}_ppp_2020_1km_Aggregated_UNadj.tif"
FLOOR, STEP = 25, 1.045
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cache = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, ".population-cache")

cells = {}
for c in COUNTRIES:
    folder = os.path.join(cache, c); os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "pop.tif")
    if not os.path.exists(path):
        print("downloading", c); urllib.request.urlretrieve(BASE.format(c, c.lower()), path)
    with tifffile.TiffFile(path) as t:
        page = t.pages[0]; a = page.asarray()
        tags = {tag.name: tag.value for tag in page.tags}
        scale, tie = tags["ModelPixelScaleTag"][0], tags["ModelTiepointTag"]
        nodata = float(tags.get("GDAL_NODATA", -99999))
    rows, cols = np.nonzero((a != nodata) & np.isfinite(a) & (a > 0))
    lat = tie[4] - (rows + 0.5) * scale; lng = tie[3] + (cols + 0.5) * scale
    r = np.floor(lat * 120).astype(np.int64) + 10800; k = np.floor(lng * 120).astype(np.int64) + 21600
    for rr, kk, v in zip(r.tolist(), k.tolist(), a[rows, cols].tolist()):
        cells[(rr, kk)] = cells.get((rr, kk), 0.0) + v        # a border cell is in two countries' files
    print(c, len(rows), "cells", int(a[rows, cols].sum()), "people")

keep = sorted((rc, v) for rc, v in cells.items() if v >= FLOOR)
out = bytearray(); runs = 0
i = 0
while i < len(keep):
    (row, col), _ = keep[i]
    values = []; j = i; at = col
    while j < len(keep) and keep[j][0][0] == row and keep[j][0][1] - at <= 3 and len(values) < 60000:
        values.extend([0] * (keep[j][0][1] - at))                 # a gap of up to three cells stays in the run
        values.append(max(1, min(255, round(math.log(keep[j][1] / 10) / math.log(STEP)))))
        at = keep[j][0][1] + 1; j += 1
    out += struct.pack("<HHH", row, col, len(values)) + bytes(values); runs += 1
    i = j
target = os.path.join(root, "server", "geodata", "population.bin.gz")
os.makedirs(os.path.dirname(target), exist_ok=True)
with open(target, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0, compresslevel=9) as g: g.write(bytes(out))
print(len(keep), "cells of", FLOOR, "people or more,", int(sum(v for _, v in keep)), "people, in", runs, "runs ->", target, os.path.getsize(target), "bytes")
