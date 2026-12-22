# Reads real places (name, category, coordinates) for a box of coordinates out of the open
# Overture Maps "places" release on S3, fetching only the parts of the files that cover the box.
#   python fetch_overture.py index            -> builds raw/index.json (which row groups cover what)
#   python fetch_overture.py get <name> <minLng> <minLat> <maxLng> <maxLat>  -> raw/<name>.jsonl
import io, json, os, sys, time
import requests
import pyarrow.parquet as pq

BASE = "https://overturemaps-us-west-2.s3.amazonaws.com/"
PREFIX = "release/2026-12-16.0/theme=places/type=place/"
HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw"); os.makedirs(RAW, exist_ok=True)
S = requests.Session()


class RangeFile(io.RawIOBase):
    """A remote file read by HTTP range requests, in blocks that are kept."""
    def __init__(self, url, size, block=4 << 20):
        self.url, self.size, self.block, self.pos, self.cache, self.requests, self.bytes = url, size, block, 0, {}, 0, 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos
    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos
    def _get(self, a, b):
        for attempt in range(5):
            try:
                r = S.get(self.url, headers={"Range": f"bytes={a}-{b - 1}"}, timeout=120)
                if r.status_code in (200, 206): self.requests += 1; self.bytes += len(r.content); return r.content
            except requests.RequestException:
                pass
            time.sleep(1.5 * (attempt + 1))
        raise IOError(f"range {a}-{b} of {self.url} failed")
    def read(self, n=-1):
        if n < 0: n = self.size - self.pos
        n = min(n, self.size - self.pos)
        if n <= 0: return b""
        a, b = self.pos, self.pos + n
        first, last = a // self.block, (b - 1) // self.block
        missing = [k for k in range(first, last + 1) if k not in self.cache]
        if missing:
            # one request for the whole run of missing blocks
            lo, hi = missing[0] * self.block, min(self.size, (missing[-1] + 1) * self.block)
            data = self._get(lo, hi)
            for k in range(missing[0], missing[-1] + 1):
                self.cache[k] = data[(k - missing[0]) * self.block:(k - missing[0] + 1) * self.block]
        out = b"".join(self.cache[k] for k in range(first, last + 1))
        out = out[a - first * self.block:a - first * self.block + n]
        self.pos = b
        if len(self.cache) > 64:
            for k in list(self.cache)[:-32]: del self.cache[k]
        return out


def files():
    import re
    x = S.get(BASE, params={"list-type": "2", "prefix": PREFIX}, timeout=60).text
    return [(k, int(s)) for k, s in re.findall(r"<Key>([^<]+)</Key>.*?<Size>(\d+)</Size>", x)]


def build_index():
    out = []
    for key, size in files():
        t = time.time(); f = RangeFile(BASE + key, size, block=1 << 20)
        md = pq.ParquetFile(f).metadata
        cols = {md.row_group(0).column(j).path_in_schema: j for j in range(md.num_columns)}
        groups = []
        for i in range(md.num_row_groups):
            rg = md.row_group(i)
            st = lambda name, which: getattr(rg.column(cols[name]).statistics, which)
            groups.append([st("bbox.xmin", "min"), st("bbox.ymin", "min"), st("bbox.xmax", "max"), st("bbox.ymax", "max"), rg.num_rows])
        out.append({"key": key, "size": size, "groups": groups})
        print(f"{key[-52:]}: {md.num_row_groups} row groups, {md.num_rows:,} rows, {f.requests} requests, {f.bytes / 1e6:.1f} MB, {time.time() - t:.1f}s", flush=True)
    json.dump(out, open(os.path.join(RAW, "index.json"), "w"))
    print("columns:", sorted(set(c.split(".")[0] for c in cols)))


def get(name, x0, y0, x1, y1):
    index = json.load(open(os.path.join(RAW, "index.json")))
    rows, t, nreq, nbytes = [], time.time(), 0, 0
    for f in index:
        hit = [i for i, g in enumerate(f["groups"]) if not (g[2] < x0 or g[0] > x1 or g[3] < y0 or g[1] > y1)]
        if not hit: continue
        rf = RangeFile(BASE + f["key"], f["size"])
        pf = pq.ParquetFile(rf)
        for i in hit:
            tb = pf.read_row_group(i, columns=["id", "names", "basic_category", "taxonomy", "confidence", "bbox", "addresses", "operating_status"]).to_pylist()
            for r in tb:
                b = r["bbox"]; x, y = (b["xmin"] + b["xmax"]) / 2, (b["ymin"] + b["ymax"]) / 2
                if not (x0 <= x <= x1 and y0 <= y <= y1): continue
                a = (r.get("addresses") or [{}])[0] or {}
                rows.append({"id": r["id"], "name": ((r.get("names") or {}).get("primary") or "").strip(), "cat": r.get("basic_category") or "", "tax": ((r.get("taxonomy") or {}).get("primary") or ""), "status": r.get("operating_status") or "",
                             "conf": round(r.get("confidence") or 0, 3), "lat": round(y, 6), "lng": round(x, 6), "country": a.get("country") or "", "addr": (a.get("freeform") or "")[:80], "city": a.get("locality") or ""})
        nreq += rf.requests; nbytes += rf.bytes
    with open(os.path.join(RAW, f"{name}.jsonl"), "w") as w:
        for r in rows: w.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(f"{name}: {len(rows):,} places in the box, {nreq} requests, {nbytes / 1e6:.0f} MB, {time.time() - t:.0f}s", flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "index": build_index()
    else: get(sys.argv[2], *map(float, sys.argv[3:7]))
