"""Ground floors that are open: porches, arcades, overhangs and passages, cut out of the building outlines.

open_ground.json (kept by hand: read off the LiDAR and photographs) says where: per building a list of
  ring     outline of the open space, x/z in metres; its outer side may run a little past the building
  height   metres from the ground there to the ceiling
  columns  [x, z, half width, "round" or "square"], columnColour
  raised   true for a porch on steps, whose floor nobody walks on here
  back, backColour   what the ground-floor wall behind it is made of: glass, brick, stone, concrete or metal
Gives those buildings an "open" entry in campus_data.json: storeys ("bands") in separate parts below the lowest
ceiling that covers the whole outline. build_campus_data.py calls it; run it alone after editing the list.
"""
import gzip
import json
import os

import numpy as np
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

ROOT = os.path.dirname(os.path.abspath(__file__))


def ring(p):
    return [[round(x, 2), round(z, 2)] for x, z in list(p.coords)[:-1]]


def polys(g, least=1.0):
    return [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon" and p.area > least]


def ground():
    with open(ROOT + "/terrain.json") as f:
        m = json.load(f)
    raw = np.frombuffer(gzip.open(ROOT + "/terrain.bin.gz").read(), "u1").reshape(2, -1)
    h = np.cumsum((raw[0] | raw[1].astype("u2") << 8).astype("<i2").reshape(m["rows"], m["cols"]).astype(int), 1) / 100
    return m["base"], lambda x, z: float(h[int(round((z - m["z0"]) / m["step"])), int(round((x - m["x0"]) / m["step"]))])


def open_ground(campus):
    with open(ROOT + "/open_ground.json") as f:
        listed = {o["id"]: o["spaces"] for o in json.load(f)}
    base, at = ground()
    done = 0
    for b in campus["buildings"]:
        b.pop("open", None)
        b.pop("passage", None)
        if b["id"] not in listed:
            continue
        body, spaces = Polygon(b["footprint"], b.get("holes") or []).buffer(0), []
        for s in listed[b["id"]]:
            for p in polys(Polygon(s["ring"]).buffer(0).buffer(.12, join_style=2).intersection(body)):
                rim = p.exterior.intersection(body.exterior.buffer(.3))
                mouth = [q.interpolate(.5, normalized=True) for q in getattr(rim, "geoms", [rim]) if q.length > .5] or [p.centroid]
                y = float(np.median([at(q.x, q.y) for q in mouth])) - base.get(b["id"], 0)
                spaces.append({**{k: s[k] for k in ("back", "backColour", "columnColour", "raised") if k in s}, "ring": ring(p.simplify(.03).exterior), "height": round(s["height"] + y, 2), "floor": round(y, 2),
                               "columns": [c for c in s.get("columns", []) if Polygon(s["ring"]).buffer(2.5).contains(Point(c[:2]))], "shape": p})
        if not spaces:
            continue
        spaces.sort(key=lambda s: s["height"])                 # ceilings within a hand's breadth are one ceiling
        for p, q in zip(spaces, spaces[1:]):
            if 0 < q["height"] - p["height"] < .45:
                q["height"] = p["height"]
        bands, low = [], 0
        for top in sorted({s["height"] for s in spaces}):
            rest = body.difference(unary_union([s["shape"].buffer(.01, join_style=2) for s in spaces if s["height"] >= top - .01]))
            bands.append({"from": low, "to": top, "parts": [[ring(p.exterior), *[ring(h) for h in p.interiors if Polygon(h).area > 1]] for p in polys(rest.buffer(-.02, join_style=2).buffer(.02, join_style=2))]})
            low = top
        for s in spaces:
            del s["shape"]
        b["open"] = {"spaces": spaces, "bands": bands}
        done += 1
    print("open ground floors:", done, "buildings,", sum(len(b["open"]["spaces"]) for b in campus["buildings"] if "open" in b), "spaces; not found:", [i for i in listed if not any(b["id"] == i for b in campus["buildings"])])


if __name__ == "__main__":
    with open(ROOT + "/campus_data.json") as f:
        data = json.load(f)
    open_ground(data)
    with open(ROOT + "/campus_data.json", "w") as f:
        json.dump(data, f, separators=(",", ":"))
