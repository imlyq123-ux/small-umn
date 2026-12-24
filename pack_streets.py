"""Pack what the page needs of street_surfaces.json into streets.bin.gz (about a tenth of the size).

build_streets.py calls write(); run this file on its own to repack an existing street_surfaces.json, which the other
build scripts keep reading. Layout, read by loadStreets() in streets.js: a line of JSON, then one stream of signed
varints. The JSON lists [path, kind, scales of the leading numbers, scales of the repeated columns] and every number is
stored as round(value * scale); repeated columns hold the difference from the row before, across the whole list.
  polygons  count, then per polygon: leading numbers, rings, then per ring: points, rows
  lines     count, then per line: leading numbers, points, rows
"""
import gzip
import json
import os

ROOT = os.path.dirname(os.path.abspath(__file__))
XZ = [100, 100]


def write(streets, path):
    index, out = [], bytearray()

    def put(v):
        v = v * 2 if v >= 0 else -v * 2 - 1
        while v > 127:
            out.append(v & 127 | 128)
            v >>= 7
        out.append(v)

    def rows(flat, scales, last):
        w = len(scales)
        assert len(flat) % w == 0
        put(len(flat) // w)
        for i in range(0, len(flat), w):
            for j, s in enumerate(scales):
                q = round(flat[i + j] * s)
                put(q - last[j])
                last[j] = q

    def lines(name, items, head=(), scales=XZ):
        index.append([name, "lines", list(head), scales])
        put(len(items))
        last = [0] * len(scales)
        for item in items:
            for v, s in zip(item, head):
                put(round(v * s))
            rows(item[len(head):], scales, last)

    def polygons(name, items, head=()):
        index.append([name, "polygons", list(head), XZ])
        put(len(items))
        last = [0, 0]
        for *lead, rings in items:
            for v, s in zip(lead, head):
                put(round(v * s))
            put(len(rings))
            for ring in rings:
                rows([c for p in ring for c in p], XZ, last)

    def table(name, items, scales):
        """Fixed-width records: one line whose points are the records."""
        lines(name, [[v for r in items for v in r]], (), scales)

    for key, items in streets["surfaces"].items():
        if key != "deckKerb":  # for build_terrain.py only
            polygons("surfaces." + key, [[rings] for rings in items])
    polygons("plazas", [[p[0], p[2] if len(p) > 2 else 0, p[1]] for p in streets["plazas"]], [1000, 1])
    for key, items in streets["marks"].items():
        lines("marks." + key, items)
    for key in ("street", "sunk", "deck", "open", "freight"):
        lines("rail." + key, streets["rail"][key])
    for key in ("borders", "trodden", "mall", "stalls"):
        lines(key, streets[key])
    lines("lanes", streets["lanes"], [100, 1])
    for key in ("core", "slabs"):
        lines(key, streets[key], [100])
    for key in ("kerbs", "dropped"):
        lines(key, streets[key], (), [100, 100, 10])
    table("symbols", streets["symbols"], [100, 100, 1000, 1, 1])
    table("ramps", streets["ramps"], [100, 100, 1000, 10, 1])
    table("pits", streets["pits"], [100, 100, 100])
    table("drains", streets["drains"], [100, 100, 1000])
    table("covers", streets["covers"], [100, 100, 100])
    table("parked", streets["parked"], [100, 100, 100])
    table("curbside", streets["curbside"], [100, 100, 100])
    raw = json.dumps(index, separators=(",", ":")).encode() + b"\n" + bytes(out)
    with open(path, "wb") as f:
        f.write(gzip.compress(raw, 9, mtime=0))
    print(os.path.basename(path), os.path.getsize(path) // 1024, "KB,", len(raw) // 1024, "KB unpacked")


if __name__ == "__main__":
    with open(ROOT + "/street_surfaces.json") as f:
        write(json.load(f), ROOT + "/streets.bin.gz")
