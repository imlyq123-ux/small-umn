"""Retaining walls: abrupt steps in the LiDAR ground returns, traced into lines → terrain_walls.bin.gz.

The terrain is a 2 m grid, which turns every wall into a slope. terrain.js splits the cells a wall
crosses and gives each half its own corner heights, so the ground runs flat up to the wall on both
sides; bridges.js draws the wall itself. Where a path crosses a wall it gets a gap, or steps. Run after build_terrain.py.  Needs: numpy scipy shapely
"""
import gzip
import json
import math
import os
import re

import numpy as np
import shapely
import shapely.ops
from scipy import ndimage as nd
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

ROOT = os.path.dirname(os.path.abspath(__file__))
X0, Z0 = -1360, -1090
load = lambda n: json.load(open(f"{ROOT}/{n}"))
meta, campus, bridges, streets = load("terrain.json"), load("campus_data.json"), load("bridges.json"), load("street_surfaces.json")
bridges["stairs"] = [s for s in bridges["stairs"] if not s.get("src")]       # ours from an earlier run
H, W = 4360, 5700                                                           # 0.5 m cells
pts = np.load(ROOT + "/lidar_cache/ground.npy")
cell = ((pts[:, 1] - Z0) * 2).astype(int).clip(0, H - 1) * W + ((pts[:, 0] - X0) * 2).astype(int).clip(0, W - 1)
count = np.bincount(cell, minlength=H * W)
raw = np.where(count, np.bincount(cell, pts[:, 2] - meta["zref"], H * W) / np.maximum(count, 1), np.nan).reshape(H, W).astype("f4")   # scene heights
del pts, cell, count
dist, near = nd.distance_transform_edt(~np.isfinite(raw), return_indices=True)
E = nd.median_filter(raw[tuple(near)], 3)
GAP = dist * .5                                                              # metres to the nearest measured cell
garage = np.s_[int((314 - Z0) * 2):int((342 - Z0) * 2), int((-195.4 - X0) * 2):int((-181 - X0) * 2)]   # under the garage roof, see build_terrain.py
E[garage], GAP[garage] = -19.62, 0


def sample(a, x, z):
    return nd.map_coordinates(a, [np.atleast_1d((np.asarray(z) - Z0) * 2 - .5), np.atleast_1d((np.asarray(x) - X0) * 2 - .5)], order=1, mode="nearest")


# ------------------------------------------------------------------ where a wall may be
xs, zs = np.meshgrid(np.arange(W) * .5 + X0 + .25, np.arange(H) * .5 + Z0 + .25)
buildings = shapely.STRtree(solid := [Polygon(b["footprint"]).buffer(0) for b in campus["buildings"] if (b.get("minHeight") or 0) < 2.6])
ways = unary_union([LineString(r["points"]).buffer(9 if r["category"] == "path" else 16) for r in campus["roads"] if len(r["points"]) > 1])
decks = [Polygon(d["rings"][0]).buffer(0) for d in bridges["decks"] if d["kind"] not in ("board", "foot")]
footbridges = [Polygon(d["rings"][0]).buffer(0) for d in bridges["decks"] if d["kind"] == "foot"]
deck_zone = unary_union([d.buffer(1.5) for d in decks]
                       # landmark modules draw every wall of these two themselves
                       + [Polygon(b["footprint"]).buffer(4) for b in campus["buildings"] if b.get("name") in ("Weisman Art Museum", "Huntington Bank Stadium")]
                       + [shapely.box(*c["area"]) for c in bridges.get("courts", [])])
shapely.prepare(ways); shapely.prepare(deck_zone)
stairs = [(LineString(s["p"]), s["w"] / 2) for s in bridges["stairs"]]
stair_zone = unary_union([l.buffer(w + .6, cap_style=2) for l, w in stairs])

DIRS = [(math.cos(a), math.sin(a)) for a in np.arange(8) * math.pi / 8]


def shifted(d, k):
    return nd.shift(E, (-d[1] * k * 2, -d[0] * k * 2), order=1, mode="nearest")


best = np.zeros((H, W), "f4"); turn = np.zeros((H, W), "i1")
for i, d in enumerate(DIRS):
    a1, b1 = shifted(d, 1), shifted(d, -1)
    step = a1 - b1
    core = shifted(d, .75) - shifted(d, -.75)
    rest = abs(shifted(d, 3) - a1) + abs(shifted(d, -3) - b1)
    s = np.where((abs(step) > .75) & (abs(core) > .85 * abs(step)) & (rest < .4 * abs(step) + .15), abs(step) - .8 * rest, 0)
    m = s > best
    best[m] = s[m]; turn[m] = np.where(step[m] > 0, i, i + 8)
best[(GAP > 1.2) | (E < meta["river"] + 1.2)] = 0
cand = np.argwhere(best > .5)
cx, cz = xs[tuple(cand.T)], zs[tuple(cand.T)]
ok = shapely.contains_xy(ways, cx, cz)
cand = cand[ok]
cand = cand[np.argsort(-best[tuple(cand.T)])]
print("candidate cells", len(cand))


# ------------------------------------------------------------------ follow each step
def locate(x, z, nx, nz, reach=.9):
    """Where along the normal the step is steepest → offset, step height, how step-like."""
    o = np.arange(-reach, reach + .01, .15)
    rise = sample(E, x + nx * (o + .5), z + nz * (o + .5)) - sample(E, x + nx * (o - .5), z + nz * (o - .5))
    k = int(np.argmax(rise - .12 * abs(o)))
    top = rise[k]
    if top < .3:
        return (x, z), 0., 9.
    near_ = np.nonzero(rise > .93 * top)[0]
    near_ = near_[abs(near_ - k) < 5]
    off = float(o[near_].mean())
    p = x + nx * off, z + nz * off
    q = lambda t: float(sample(E, p[0] + nx * t, p[1] + nz * t)[0])
    hi, lo = q(1), q(-1)
    rest = abs(q(3) - hi) + abs(q(-3) - lo)
    return p, hi - lo, rest


def tangent(a, b, n):
    d = np.subtract(b, a); l = np.hypot(*d)
    t = d / l
    m = np.array([-t[1], t[0]])
    return m if np.dot(m, n) > 0 else -m


used = np.zeros((H, W), bool)
lines = []
for r, c in cand:
    if used[r, c]:
        continue
    i = turn[r, c]; d = DIRS[i % 8]; n0 = np.array(d) * (1 if i < 8 else -1)
    p0, h0, rest = locate(xs[r, c], zs[r, c], *n0)
    if h0 < .7:
        used[r, c] = True; continue
    sides = []
    for sgn in (1, -1):
        p, n, pts, miss = np.array(p0), n0.copy(), [], 0
        for _ in range(400):
            t = np.array([n[1], -n[0]]) * sgn
            q = p + t * .8
            if not (X0 + 4 < q[0] < 1486 and Z0 + 4 < q[1] < 1086):
                break
            loc, h, rest = locate(*q, *n)
            good = h > .5 and rest < .6 * h + .25 and float(sample(GAP, *loc)[0]) < 1.6
            i, j = int((loc[1] - Z0) * 2), int((loc[0] - X0) * 2)
            if used[i, j]:
                break
            if good:
                loc = np.array(loc); back = pts[-3] if len(pts) > 3 else p0
                pts.append(tuple(loc)); p, miss = loc, 0
                if math.dist(loc, back) > .5:
                    m = tangent(back, loc, n); n = m * .6 + n * .4; n /= np.hypot(*n)
            else:
                miss += 1; p = q
                if miss > 3:
                    break
        sides.append(pts)
    pts = sides[1][::-1] + [tuple(p0)] + sides[0]
    line = LineString(pts) if len(pts) > 1 else None
    x0, z0 = np.min(pts, 0); x1, z1 = np.max(pts, 0)
    sl = np.s_[max(0, int((z0 - Z0) * 2) - 5):int((z1 - Z0) * 2) + 6, max(0, int((x0 - X0) * 2) - 5):int((x1 - X0) * 2) + 6]
    used[sl] |= shapely.contains_xy((line or Point(p0)).buffer(1.8), xs[sl], zs[sl])
    if line is None or line.length < 4:
        continue
    lines.append((np.array(pts), n0))
print("traced", len(lines), "total %.0f m" % sum(LineString(p).length for p, _ in lines))

# ------------------------------------------------------------------ keep what is a built wall
roads = unary_union([LineString(r["points"]) for r in campus["roads"] if r["category"] != "path" and len(r["points"]) > 1])
hard = []
for k in ("asphalt", "concrete", "walk", "brick"):
    hard += [p if p.is_valid else p.buffer(0) for p in (Polygon(q[0], q[1:]) for q in streets["surfaces"][k])]
hard_tree = shapely.STRtree(hard)
asphalt = [p if p.is_valid else p.buffer(0) for p in (Polygon(q[0], q[1:]) for q in streets["surfaces"]["asphalt"])]
asphalt_tree = shapely.STRtree(asphalt)
campus_zone = unary_union([Polygon(b["footprint"]).buffer(40) for b in campus["buildings"] if b.get("bldgNum")])


def normals(p):
    d = np.gradient(p, axis=0); d /= np.hypot(*d.T)[:, None] + 1e-9
    return np.c_[-d[:, 1], d[:, 0]]


def oriented(p):
    """Same line, with the high ground on the side of its normals."""
    n = normals(p)
    up = sample(E, *(p + n * 1.2).T) - sample(E, *(p - n * 1.2).T)
    return p if np.median(up) > 0 else p[::-1]


walls = []
for p, _ in lines:
    p = oriented(p); n = normals(p)
    c = shapely.points(p)
    gone = shapely.contains_xy(deck_zone, *p.T) | shapely.contains_xy(stair_zone, *p.T) | (buildings.query_nearest(c, return_distance=True, all_matches=False)[1] < .7)
    h = sample(E, *(p + n * 1.1).T) - sample(E, *(p - n * 1.1).T)
    sharp = (sample(E, *(p + n * .6).T) - sample(E, *(p - n * .6).T)) / np.maximum(h, .1)
    gone |= h < .45
    lab, k = nd.label(~gone)
    for i in range(1, k + 1):
        m = lab == i
        q = p[m]
        if len(q) < 6:
            continue
        L, tall, crisp, y = LineString(q).length, float(np.median(h[m])), float(np.median(sharp[m])), float(np.median(sample(E, *q.T)))
        beside = roads.distance(LineString(q))
        if L < 5 or tall < .6 or crisp < (.8 if tall > 2.2 else .87):
            continue
        if y < -6 and (beside > 14 or L < 12 or crisp < .92):
            continue                                        # ledges of the river bluff
        walls.append({"q": q, "tall": tall, "y": y, "beside": beside, "L": L})
# Walls the scan saw only in part, because a bridge springs from them.
MANUAL = [[(-296.6, 168.5), (-296.6, 211.5)], [(-195.6, 306), (-195.6, 342.5)], [(-174.4, 200.4), (-174.4, 217)]]                              # west side of the Coffman lawn
for q in MANUAL:
    l = LineString(q); zone = l.buffer(1.6)
    walls = [w for w in walls if LineString(w["q"]).intersection(zone).length < .4 * w["L"]]
    p = oriented(np.array([l.interpolate(v).coords[0] for v in np.arange(0, l.length, .8)]))
    walls.append({"q": p, "tall": 4, "y": -1, "beside": 5, "L": 1000})
walls.sort(key=lambda w: -w["L"])
print("walls", len(walls), "%.0f m" % sum(w["L"] for w in walls))


# ------------------------------------------------------------------ people walk here
# A path that crosses a wall goes through it. Its own heights say how: level or sloping → a gap; a step
# of up to 2.6 m → a flight of stairs. Anything higher passes over or under and the wall stays.
raw_osm = load("osm_raw.json")["elements"]
place = {e["id"]: ((e["lon"] + 93.2325) * 111319.5 * math.cos(math.radians(44.9748)), -(e["lat"] - 44.9748) * 111132) for e in raw_osm if "lat" in e}
feet = []
for e in raw_osm:
    t = e.get("tags") or {}
    if e["type"] != "way" or t.get("highway") not in ("footway", "path", "pedestrian", "cycleway", "service"):
        continue
    if any(t.get(k, "no") != "no" for k in ("tunnel", "bridge", "indoor", "covered")) or t.get("layer", "0") != "0" or t.get("location") == "underground":
        continue
    q = [place[k] for k in e["nodes"] if k in place]
    if len(q) > 1:
        feet.append((LineString(q), t["highway"]))
feet_tree = shapely.STRtree([f[0] for f in feet])
opened, portals = {"gap": 0, "steps": 0, "kept": 0}, []


def densify(l):
    n = max(1, math.ceil(l.length / .8))
    return np.array([l.interpolate(i / n, normalized=True).coords[0] for i in range(n + 1)])


def walk_through(w):
    """The wall in the pieces left once every path has got through."""
    l, cuts = LineString(w["q"]), []
    for k in feet_tree.query(l, "crosses"):
        way, kind = feet[k]
        if w["L"] == 1000 and kind != "service":
            continue
        x = l.intersection(way)
        for g in shapely.get_parts(x):
            g = g.centroid; s = way.project(g)
            a, b = np.array(way.interpolate(max(0, s - .6)).coords[0]), np.array(way.interpolate(min(way.length, s + .6)).coords[0])
            d = (b - a) / (math.dist(a, b) or 1)
            v = l.project(g); e0, e1 = np.array(l.interpolate(max(0, v - .6)).coords[0]), np.array(l.interpolate(min(l.length, v + .6)).coords[0])
            along = abs(np.dot(d, (e1 - e0) / (math.dist(e0, e1) or 1)))
            c = np.array([g.x, g.y])
            side = []
            for sg in (-1, 1):                              # ground on the path a little before and after
                o = np.arange(1.2, 3.6, .3) * sg
                h, gap = sample(E, *(c + np.outer(o, d)).T), sample(GAP, *(c + np.outer(o, d)).T)
                side.append(float(np.median(h[gap < 1])) if (gap < 1).sum() > 2 else np.nan)
            drop = abs(side[1] - side[0])
            vehicle = kind == "service"
            half = 3.2 if vehicle else 1.4
            if not np.isfinite(drop) or along > .85 or drop > (1.6 if vehicle else 2.6):
                opened["kept"] += 1
                # A driveway that runs square into a high wall goes on inside it: a garage door.
                if vehicle and drop >= 2.5 and along < .5 and not any(math.dist(c, q[:2]) < 4.4 for q in portals):
                    out = -d if side[1] > side[0] else d
                    e = (e1 - e0) / (math.dist(e0, e1) or 1); m = np.array([-e[1], e[0]]); m = m if m @ out > 0 else -m
                    portals.append([round(float(v), 2) for v in (*(c + m * .32), min(side), *m, min(3.6, 2 * min(v, l.length - v) - .4, 9), min(2.6, drop - .35))])
                continue
            if drop > .45 and not vehicle and stair_zone.distance(g) > 5:
                n = max(3, round(drop / .16)); run = n * .33; up = d if side[1] > side[0] else -d
                if any(math.dist(c, s["p"][0]) < 4 for s in bridges["stairs"] if s.get("src")):
                    continue
                bridges["stairs"].append({"p": [[round(float(v), 2) for v in c - up * run * .55], [round(float(v), 2) for v in c + up * run * .45]],
                                          "y": [round(min(side), 2), round(max(side), 2)], "w": 2.4, "n": n, "rail": 1, "up": 1, "src": 1})
                opened["steps"] += 1; half = 1.38
            else:
                opened["gap"] += 1
            cuts.append(LineString([c - d * 4, c + d * 4]).buffer(half, cap_style=2))
    if not cuts:
        return [w]
    out_ = []
    for part in shapely.get_parts(l.difference(unary_union(cuts))):
        if part.length > 2.4:
            q = densify(part); out_.append({**w, "q": q, "L": part.length, "y": float(np.median(sample(E, *q.T)))})
    return out_


walls = [q for w in walls for q in walk_through(w)]
print("paths through walls", opened, "walls now", len(walls))


def side_of(p, x, z):
    """Signed distance of points from a line; positive on the high side. Lines run on past their ends."""
    x, z = np.asarray(x, float), np.asarray(z, float)
    a, b = p[:-1], p[1:]; d = b - a; l2 = (d ** 2).sum(1)
    best = np.full(x.shape, np.inf); out = np.zeros(x.shape)
    for i in range(len(a)):
        rx, rz = x - a[i, 0], z - a[i, 1]
        f = np.clip((rx * d[i, 0] + rz * d[i, 1]) / l2[i], 0, 1)
        e = np.hypot(rx - f * d[i, 0], rz - f * d[i, 1])
        s = np.sign(d[i, 0] * rz - d[i, 1] * rx)
        m = e < best - 1e-9
        best = np.where(m, e, best); out = np.where(m, s * e, out)
    return out


def even(p, step):
    l = LineString(p); n = max(2, round(l.length / step))
    return np.array([l.interpolate(i / n, normalized=True).coords[0] for i in range(n + 1)])


# ------------------------------------------------------------------ split the terrain cells
grid = np.frombuffer(gzip.open(ROOT + "/terrain.bin.gz").read(), "u1")
cells = meta["cols"] * meta["rows"]
grid = (grid[:cells].astype("u2") | (grid[cells:].astype("u2") << 8)).view("i2").reshape(meta["rows"], meta["cols"])
grid = np.cumsum(grid, 1).astype("i2") / 100
gx0, gz0, step, cols, rows = meta["x0"], meta["z0"], meta["step"], meta["cols"], meta["rows"]
split, node, out = {}, {}, []


def near_level(p, x, z, sign, back):
    """Ground level at a point as the land on one side of the wall would carry on to it."""
    i0, j0 = int((z - Z0) * 2), int((x - X0) * 2); r = 9
    if not (r < i0 < H - r and r < j0 < W - r):
        return back
    sl = np.s_[i0 - r:i0 + r + 1, j0 - r:j0 + r + 1]
    X, Z, v = xs[sl], zs[sl], E[sl]
    d = side_of(p, X, Z) * sign
    m = (d > .5) & (GAP[sl] < .8) & (np.hypot(X - x, Z - z) < 4.5) & (abs(v - back) < 1.6)
    if m.sum() < 6:
        return back
    w = np.exp(-((X[m] - x) ** 2 + (Z[m] - z) ** 2) / 6)
    A = np.c_[np.ones(m.sum()), X[m] - x, Z[m] - z]
    c = np.linalg.solve(A.T @ (A * w[:, None]) + np.diag([0, 1, 1]) * w.sum() * .4, A.T @ (v[m] * w))
    lo, hi = np.percentile(v[m], [5, 95])
    return float(np.clip(c[0], lo - .15, hi + .15))


for w in walls:
    q = w["q"]
    s = np.array(LineString(q).simplify(.22).coords)
    p = even(s, 1.6) if len(s) > 2 else even(s, 2)
    for _ in range(2):
        p[1:-1] = p[1:-1] * .5 + (p[:-2] + p[2:]) * .25
    measured = oriented(p); p = measured.copy()
    # The street edge comes from the aerial, the wall from LiDAR: stand the wall just behind the kerb.
    n = normals(p)
    for i, (x, z) in enumerate(p):
        pt = Point(x, z)
        k = asphalt_tree.query(pt.buffer(1.6), "intersects")
        if not len(k):
            continue
        a = unary_union([asphalt[j] for j in k]); e = a.boundary.distance(pt)
        o = e + .25 if a.contains(pt) and e < 1.6 else .25 - e if not a.contains(pt) and e < .25 else 0
        if o:                                               # outwards, along the wall's own normal
            for sgn in (1, -1):
                t = Point(x + n[i, 0] * o * sgn, z + n[i, 1] * o * sgn)
                if not a.contains(t):
                    p[i] = t.coords[0]; break
    for _ in range(2):
        p[1:-1] = p[1:-1] * .5 + (p[:-2] + p[2:]) * .25
    line = LineString(p)
    if not line.is_simple or line.length < 4:
        continue
    n = normals(measured)
    lohi = np.zeros((len(p), 2))
    for c, sg in enumerate((-1, 1)):
        v = np.array([sample(E, *(measured + n * sg * t).T) for t in (.9, 1.3, 1.8)])
        lohi[:, c] = nd.median_filter(np.median(v, 0), 5, mode="nearest")
    lohi = nd.gaussian_filter1d(lohi, 1, axis=0, mode="nearest")
    back = lambda x, z, sg: lohi[np.argmin(np.hypot(*(p - (x, z)).T)), int(sg > 0)]
    # Run the line on to the edge of the cell it ends in.
    ends = [p[0] + (p[0] - p[1]) / math.dist(p[0], p[1]) * 3, p[-1] + (p[-1] - p[-2]) / math.dist(p[-1], p[-2]) * 3]
    cellof = lambda q: (int((q[1] - gz0) // step), int((q[0] - gx0) // step))
    boxof = lambda r, c: shapely.box(gx0 + c * step, gz0 + r * step, gx0 + (c + 1) * step, gz0 + (r + 1) * step)
    first, last = cellof(p[0]), cellof(p[-1])
    full = [tuple(v) for v in p]
    for end, cell, front in ((ends[0], first, 1), (ends[1], last, 0)):
        tail = LineString([full[0] if front else full[-1], end]).intersection(boxof(*cell))
        if tail.geom_type == "LineString" and tail.length > .02:
            e = tail.coords[-1]
            full = [e] + full if front else full + [e]
    path = LineString(full)
    if not path.is_simple:
        continue
    x0, z0, x1, z1 = path.bounds
    mine, level = {}, {}
    pa = np.array(full)
    for r in range(int((z0 - gz0) // step), int((z1 - gz0) // step) + 1):
        for c in range(int((x0 - gx0) // step), int((x1 - gx0) // step) + 1):
            if not (0 <= r < rows - 1 and 0 <= c < cols - 1) or (r, c) in split:
                continue
            box = boxof(r, c)
            if path.intersection(box).length < .02:
                continue
            parts = [g for g in shapely.get_parts(shapely.ops.split(box, path)) if g.area > 1e-4]
            if len(parts) < 2:
                continue
            mine[r, c] = parts
    # Where the line stops, both sides meet again.
    shut = set()
    for e in (full[0], full[-1]):
        x, z = (e[0] - gx0) / step, (e[1] - gz0) / step
        if abs(x - round(x)) < abs(z - round(z)):
            shut |= {(math.floor(z), round(x)), (math.floor(z) + 1, round(x))}
        else:
            shut |= {(round(z), math.floor(x)), (round(z), math.floor(x) + 1)}
    nodes = {(r + a, c + b) for r, c in mine for a in (0, 1) for b in (0, 1)}
    wide = {(r + a, c + b) for r, c in nodes for a in (-1, 0, 1) for b in (-1, 0, 1)}
    for r, c in wide:
        x, z = gx0 + c * step, gz0 + r * step
        if not (0 <= r < rows and 0 <= c < cols):
            continue
        d = float(side_of(pa, np.array([x]), np.array([z]))[0])
        own = 1 if d > 0 else -1
        if (r, c) in shut or grid[r, c] < meta["river"] + .3:
            level[r, c] = {1: node.get((r, c), grid[r, c]), -1: node.get((r, c), grid[r, c])}
            continue
        if abs(d) < 3.4 and (r, c) not in node:
            node[r, c] = near_level(measured, x, z, own, back(x, z, own))
        if (r, c) in nodes:
            v = node.get((r, c), grid[r, c])
            level[r, c] = {own: v, -own: near_level(measured, x, z, -own, back(x, z, -own))}
    for (r, c), parts in mine.items():
        enc = []
        for g in parts:
            m = g.representative_point()
            sg = 1 if side_of(pa, np.array([m.x]), np.array([m.y]))[0] > 0 else -1
            hs = [level[r + a, c + b][sg] for a, b in ((0, 0), (0, 1), (1, 0), (1, 1))]
            enc.append((g, hs))
        split[r, c] = enc
    top = hard_tree.query(LineString(p + normals(p) * 1.5).buffer(1.2), "intersects")
    walkable = len(top) > 0
    drop = lohi[:, 1] - lohi[:, 0]
    tall = float(np.median(drop))
    on = campus_zone.contains(Point(p[len(p) // 2]))
    knoll = -560 < p[0][0] < -230 and -450 < p[0][1] < -160      # the oldest part of campus is walled in local limestone
    look = "ledge" if tall > 5 and w["y"] < -6 else "stone" if knoll else "concrete" if on or w["beside"] < 12 and tall > 1.6 else ("stone", "block", "concrete")[int(abs(p[0][0]) * 7) % 3]
    rows_ = [[round(float(a), 2), round(float(b), 2), round(float(l), 2), round(float(max(t, l + .1)), 2)] for (a, b), (l, t) in zip(p, lohi)]
    rail = int(walkable and tall > .95 and look != "ledge")
    # Footbridges spring from the top of a wall: no coping or railing there, and nothing to bump into.
    landing = [any(f.distance(Point(q[:2])) < 1.1 for f in footbridges) for q in rows_]
    i = 0
    while i < len(rows_) - 1:
        j = i + 1
        while j < len(rows_) - 1 and landing[j] == landing[i]:
            j += 1
        run = [list(q) for q in rows_[i:j + 1]]
        if landing[i]:
            run = [[a, b, l, round(max(l, t - 1.3), 2)] for a, b, l, t in run]
        out.append({"look": "retaining", "src": 1, "face": look, "h": .12, "rail": 0 if landing[i] else rail, "under": int(landing[i]), "p": run})
        i = j



for w_ in out:                                            # the railing beside Bruininks Hall runs straight on to the plaza, as in the aerial
    q = w_["p"]
    if any(math.dist(k[:2], (-332.4, 96.9)) < 1.5 for k in (q[0], q[-1])):
        bend = [k for k in q if k[1] > 88.5]
        for k in bend:
            k[0] = -335.2
        end = q[0] if q[0][1] > q[-1][1] else q[-1]
        end[1] = 100.4; end[2:] = [-5.5, -.36]


def carve(poly, height):
    """Give the land inside an outline its own surface, whatever the grid says around it."""
    x0, z0, x1, z1 = poly.bounds
    r0, r1, c0, c1 = int((z0 - gz0) // step), int((z1 - gz0) // step) + 1, int((x0 - gx0) // step), int((x1 - gx0) // step) + 1
    shapely.prepare(poly)
    before = {(r, c): node.get((r, c), grid[r, c]) for r in range(r0, r1 + 1) for c in range(c0, c1 + 1)}
    dry = {k: v for k, v in before.items() if not poly.contains(Point(gx0 + k[1] * step, gz0 + k[0] * step))}

    def outside(r, c):                                     # what the land beside it would be at a covered corner
        if (r, c) in dry or not dry:
            return before[r, c]
        near_ = sorted(dry, key=lambda k: math.dist(k, (r, c)))[:3]
        return float(np.average([dry[k] for k in near_], weights=[1 / math.dist(k, (r, c)) ** 2 for k in near_]))
    for r in range(r0, r1):
        for c in range(c0, c1):
            box = shapely.box(gx0 + c * step, gz0 + r * step, gx0 + (c + 1) * step, gz0 + (r + 1) * step)
            if not poly.intersects(box) or poly.contains(box):
                if poly.contains(box):
                    split.pop((r, c), None)
                continue
            corners = [(r + a, c + b) for a, b in ((0, 0), (0, 1), (1, 0), (1, 1))]
            parts = []
            for g, hs in split.get((r, c), [(box, [outside(*k) for k in corners])]):
                parts += [(q, hs) for q in shapely.get_parts(g.difference(poly)) if q.area > 1e-3]
            inner = [height(gx0 + k[1] * step, gz0 + k[0] * step) for k in corners]
            parts += [(q, inner) for q in shapely.get_parts(box.intersection(poly)) if q.area > 1e-3]
            split[r, c] = parts
    for r, c in before:
        x, z = gx0 + c * step, gz0 + r * step
        if poly.contains(Point(x, z)):
            node[r, c] = height(x, z)


def deck_height(d):
    g = d["grid"]; h = np.array(g["h"]).reshape(g["rows"], g["cols"]) / 100
    return lambda x, z: float(nd.map_coordinates(h, [[(z - g["z0"]) / g["step"]], [(x - g["x0"]) / g["step"]]], order=1, mode="nearest")[0])


floors = [Polygon(d["rings"][0]) for d in bridges["decks"] if d["use"] == "walk"]
# University Avenue at 14th: the pavement runs level up to the bridge. The survey smears the railway cutting into it.
corner_deck = next(d for d in bridges["decks"] if d["name"] == "University Avenue and 14th")
corner_top, corner_plate = deck_height(corner_deck), Polygon(corner_deck["rings"][0])
for r in range(int((-527.4 - gz0) // step), int((-518 - gz0) // step) + 1):
    for c in range(int((-346 - gx0) // step), int((-319 - gx0) // step) + 1):
        x, z = gx0 + c * step, gz0 + r * step
        kerb = float(sample(E, x, -518.5)[0]); f_ = min(1, max(0, (z + 525.4) / 6.9))
        want = corner_top(x, min(z, -525.4)) * (1 - f_) + kerb * f_ - (.16 if corner_plate.contains(Point(x, z)) else 0)
        if want > node.get((r, c), grid[r, c]):
            node[r, c] = want
            for cell in ((r, c), (r - 1, c), (r, c - 1), (r - 1, c - 1)):
                split.pop(cell, None)
for c in bridges.get("courts", []):                       # the land beside a surveyed edge keeps its measured height
    zone = shapely.box(*c["area"]); x0, z0, x1, z1 = zone.buffer(7).bounds
    for r in range(int((z0 - gz0) // step), int((z1 - gz0) // step) + 2):
        for k in range(int((x0 - gx0) // step), int((x1 - gx0) // step) + 2):
            x, z = gx0 + k * step, gz0 + r * step; f_ = np.clip((7 - zone.distance(Point(x, z))) / 4, 0, 1)
            v = node.get((r, k), grid[r, k]); y = float(sample(E, x, z)[0])
            if f_ and float(sample(GAP, x, z)[0]) < 1 and abs(y - v) < 1.2:
                node[r, k] = float(v + (y - v) * f_)
for c in bridges.get("courts", []):                       # hard slabs hide the land a little way under them
    for q in c["slabs"]:
        x0, z0, x1, z1 = q["r"]; ya, yb = q["y"]
        carve(shapely.box(x0, z0, x1, z1), lambda x, z: ya + (yb - ya) * min(1, max(0, (x - x0) / (x1 - x0))) - (0 if q["m"] == "garden" else .34 if q["m"] == "ramp" else max(ya, yb) - .55))
# Plinths and fountains are rigid: the land under each lies level and runs out to its surroundings.
SIZE = {"goldy": 2.6, "goldyWood": 1.2, "hiker": 1.5, "platonic": 1.6, "pillsbury": 5, "steppedTower": 1.6, "quixote": 1.4, "david": 1.4, "dialogue": 1.6, "fountain": 2.8, "rokker": 1.5}
sites = re.search(r"const SITES = \[(.*?)\n\];", open(ROOT + "/statues.js").read(), re.S)[1]
for kind, x, z in re.findall(r"^  \['(\w+)', (-?[\d.]+), (-?[\d.]+)", sites, re.M):
    x, z, size = float(x), float(z), SIZE.get(kind)
    if not size or any(q.contains(Point(x, z)) for q in floors):
        continue
    around = {(r, c): math.dist((gx0 + c * step, gz0 + r * step), (x, z)) for r in range(int((z - gz0) // step) - 4, int((z - gz0) // step) + 6) for c in range(int((x - gx0) // step) - 4, int((x - gx0) // step) + 6)}
    y = float(np.median([node.get(k, grid[k]) for k, d in around.items() if d < size + 1.5]))
    for k, d in around.items():
        v, f = node.get(k, grid[k]), np.clip((size + 4 - d) / 2.6, 0, 1)
        if f and abs(v - y) < .8:
            node[k] = float(v + (y - v) * f)
# Terraces stand on solid ground; flights of stairs are cut into it, so no bump swallows a tread.
for d in bridges["decks"]:
    if d["kind"] == "terrace":
        f = deck_height(d); carve(Polygon(d["rings"][0]).buffer(-.05), lambda x, z: f(x, z) - .12)
edge = lambda s, t: (-841.3 + .97484 * s + .22293 * t, 276.8 - .22293 * s + .97484 * t)          # as in build_bridges.py
carve(Polygon([edge(-5.5, 1.3), edge(53, 1.3), edge(53, 9), edge(-5.5, 9)]), lambda x, z: -4.99)     # the square runs level up to the steps of West Bank Plaza
from clear_ways import KELLER_FLOOR, KELLER_RIM, KELLER_WALLS
carve(Polygon(KELLER_RIM + KELLER_WALLS), lambda x, z: -.35)
carve(Polygon(KELLER_FLOOR + KELLER_WALLS), lambda x, z: -.95)
for w_ in [s for s in bridges["stairs"] if s.get("fixed") and s["w"] == 6.7]:        # the stairwell under West Bank Plaza
    (ax, az), (bx, bz) = w_["p"]; l_ = math.dist((ax, az), (bx, bz))
    ux, uz = (bx - ax) / l_, (bz - az) / l_
    carve(LineString(w_["p"]).buffer(3.5, cap_style=2), lambda x, z: w_["y"][0] + (w_["y"][1] - w_["y"][0]) * min(1, max(0, ((x - ax) * ux + (z - az) * uz) / l_)) - .5)


def beyond(s, end):
    """Unit vector leading off a flight at its first (0) or last (1) point, and that point."""
    a, b = (s["p"][1], s["p"][0]) if end == 0 else (s["p"][-2], s["p"][-1])
    return np.subtract(b, a) / (math.dist(a, b) or 1), np.array(b, float)


moved = 0
for s in bridges["stairs"]:
    l = LineString(s["p"]); rise = abs(s["y"][1] - s["y"][0])
    if rise < .3 or l.length < .8 or s.get("fixed"):
        continue
    pads = []
    for end in (0, 1):
        d, p = beyond(s, end); nrm = np.array([-d[1], d[0]])
        if any(q.distance(Point(p)) < 1.2 for q in floors):
            continue                                        # lands on a deck, not on the ground
        at_ = np.array([p + d * o + nrm * k * s["w"] for o in (.4, .8, 1.2) for k in (-.35, -.15, 0, .15, .35)])
        v, gap = sample(E, *at_.T), sample(GAP, *at_.T)
        if (gap < .7).sum() > 5:
            y = float(np.median(v[gap < .7]))
            other = s["y"][1 - end]
            if abs(y - s["y"][end]) < 1.6 and (y - other) * (s["y"][end] - other) > 0 and abs(y - other) > .28:
                moved += abs(y - s["y"][end]) > .2; s["y"][end] = round(y, 2)
        elif not len(s["y"]):
            continue
        pads.append((end, d, p))
    s["pad"] = [e for e, *_ in pads]
    for end, d, p in pads:
        # A level pad at the foot and head, and land that meets it without a lip.
        y = s["y"][end]; pad = LineString([p, p + d * 1.2]).buffer(s["w"] / 2 + .12, cap_style=2)
        x0, z0, x1, z1 = pad.buffer(2.6).bounds
        for r in range(int((z0 - gz0) // step), int((z1 - gz0) // step) + 2):
            for c in range(int((x0 - gx0) // step), int((x1 - gx0) // step) + 2):
                q = Point(gx0 + c * step, gz0 + r * step); v = node.get((r, c), grid[r, c])
                if pad.distance(q) < 2.4 and np.dot((q.x - p[0], q.y - p[1]), d) > .2 and abs(v - y) < .7 and not any((r - a, c - b) in split for a in (0, 1) for b in (0, 1)):
                    node[r, c] = float(np.clip(v, y - .1, y + .06))
        carve(pad, lambda x, z: y - .03)
    carve(l.buffer(s["w"] / 2 + .12, cap_style=2, join_style=2), lambda x, z: s["y"][0] + (s["y"][1] - s["y"][0]) * l.project(Point(x, z)) / l.length - .34)

# Paving the survey lost beside a drop: the walk by Bruininks Hall, and behind the stair head at Coffman.
shown = shapely.union_all([Polygon(d["rings"][0]).buffer(0) for d in bridges["decks"]]).buffer(-.3)
carve(Polygon([(-335.2, 89), (-335.2, 100.4), (-328.6, 100.4), (-328.6, 89)]).difference(shown), lambda x, z: .19 - (z - 90) * .055)
carve(shapely.box(-256, 145.4, -250.6, 149.2).difference(shown), lambda x, z: .55)

# ------------------------------------------------------------------ banks under the overpasses
# The survey sees no ground under a deck. A real one ends in an abutment wall above a flat paved slope.
def land_at(x, z):
    return float(nd.map_coordinates(grid, [[(z - gz0) / step], [(x - gx0) / step]], order=1, mode="nearest")[0])


def abutments(d):
    g = [(np.array(q[:2]), np.array(q[2:])) for q in d.get("girders") or []]
    if len(g) < 2:
        return []
    a = max((q - p for p, q in g), key=lambda v: np.hypot(*v)); a = a / np.hypot(*a); m = np.array([-a[1], a[0]])
    lines = {}
    for p, q in g:                                          # pieces of one girder line belong together
        lines.setdefault(round(float(p @ m), 1), []).extend([p @ a, q @ a])
    ts = sorted(lines); f = deck_height(d); found = []
    for sg in (-1, 1):
        rows_ = []
        for t in ts:
            lo, hi = min(lines[t]), max(lines[t])
            o = np.arange(0, hi - lo, .5)                    # from the end of the girder inwards
            if len(o) < 12:
                continue
            P_ = np.outer(hi - o if sg > 0 else lo + o, a) + m * t
            low = np.array([land_at(*p) for p in P_]); clear_ = np.array([f(*p) for p in P_]) - low
            k = int(np.argmax(clear_ > 1.7)); j = k + 1
            if clear_.max() < 3.5 or not 0 < k < len(o) - 6:
                continue
            while j < len(o) - 5 and low[j] - low[j + 4] > .25:
                j += 1
            rows_.append((t, P_[k] @ a, P_[j] @ a, f(*P_[k]), low[j]))
        for _ in range(4):                                  # a stray girder must not skew the edge
            q = np.array(rows_)
            if len(q) < 4:
                break
            off = sum(abs(q[:, c] - np.poly1d(np.polyfit(q[:, 0], q[:, c], 1))(q[:, 0])) for c in (1, 2))
            if off.max() < 1.6:
                break
            rows_.pop(int(np.argmax(off)))
        if len(rows_) < 3:
            continue
        r_ = np.array(rows_); fit = lambda c: np.poly1d(np.polyfit(r_[:, 0], r_[:, c], 1))
        top, toe, yd, yt = (fit(c) for c in (1, 2, 3, 4)); t0, t1 = ts[0] - .9, ts[-1] + .9
        run = np.mean([abs(top(t) - toe(t)) for t in (t0, t1)])
        if run < 1.5 or run > 28:
            continue
        put_ = lambda t, s_: [round(float(v), 2) for v in a * s_(t) + m * t]
        quad = [put_(t0, top), put_(t1, top), put_(t1, toe), put_(t0, toe)]
        found.append({"p": quad, "y": [round(float(v), 2) for v in (yd(t0) - 2, yd(t1) - 2, yt(t1) - .1, yt(t0) - .1)]})
    return found


for d in bridges["decks"]:
    d.pop("abut", None)
    if d["kind"] != "over":
        continue
    d["abut"] = []
    for e in abutments(d):
        poly = Polygon(e["p"]); ys = np.array(e["y"]); q = np.array(e["p"])
        # On a wide skewed lid no straight edge fits: such a slope would hang in the air beside the deck.
        inside = poly.is_valid and poly.intersection(Polygon(d["rings"][0]).buffer(1.5)).area > .85 * poly.area
        # build_terrain.py stands its own abutments (streets.js draws them); two at one bank would cross.
        if any(LineString(e["p"][:2]).distance(LineString([v[:2], v[2:4]])) < 14 for v in meta.get("faces", [])):
            continue
        if not inside or math.dist(e["p"][0], e["p"][1]) > 70 or poly.area < 6 or ys[0] - ys[3] < 1:
            continue
        # one plane through the four corners
        c_, *_r = np.linalg.lstsq(np.c_[q, np.ones(4)], ys, rcond=None)
        if abs(np.c_[q, np.ones(4)] @ c_ - ys).max() > 1.2:
            continue
        plane = lambda x, z: float(c_[0] * x + c_[1] * z + c_[2])
        e["y"] = [round(plane(*p), 2) for p in e["p"]]
        side = []
        for i, j in ((3, 0), (2, 1)):                        # land beside the slope, from toe to top
            o = q[i] - q[j ^ 1]; o = o / (np.hypot(*o) or 1)
            side.append([round(max(plane(*p), land_at(*(p + o * 1.2))), 2) for p in (q[i] + (q[j] - q[i]) * f_ for f_ in np.linspace(0, 1, 5))])
        e["side"] = side; d["abut"].append(e)
        carve(poly.buffer(.05), lambda x, z: plane(x, z) - .08)
print("abutments", sum(len(d.get("abut", [])) for d in bridges["decks"]))

used_ = {(r + a, c + b) for r, c in split for a in (0, 1) for b in (0, 1)}           # these must match the cells exactly
changed = {k: node.get(k, grid[k]) for k in set(node) | used_ if k in used_ or abs(node[k] - grid[k]) > .02}


def pack():
    """Little-endian: 4 counts; node and cell indices as differences (u32); node heights, then four corner heights
    per piece (i16, cm); pieces per cell and corners per piece (u8); corners in cm from the cell's origin (u8)."""
    nk, ck = sorted(changed), sorted(split)
    pieces = [(hs, np.round((np.array(g.exterior.coords)[:-1] - (gx0 + c * step, gz0 + r * step)) * 100)) for r, c in ck for g, hs in split[r, c]]
    index = lambda ks: np.diff([r * cols + c for r, c in ks], prepend=0).astype("<u4").tobytes()
    cm = lambda v: np.round(np.array(v, float) * 100).astype("<i2").tobytes()
    return b"".join([np.array([len(nk), len(ck), len(pieces), sum(len(p) for _, p in pieces)], "<u4").tobytes(), index(nk), index(ck),
                     cm([changed[k] for k in nk]), cm([h for h, _ in pieces]), bytes(len(split[k]) for k in ck), bytes(len(p) for _, p in pieces),
                     np.concatenate([p for _, p in pieces]).clip(0, 255).astype("u1").tobytes()])


with open(ROOT + "/terrain_walls.bin.gz", "wb") as f:
    f.write(gzip.compress(pack(), 9, mtime=0))

# Hand the walls to bridges.js; mapped retaining walls that the survey also saw are the same wall.
seen = shapely.STRtree([LineString([q[:2] for q in w["p"]]).buffer(2.5) for w in out])
zones = seen.geometries


def doubled(w):
    l = LineString([q[:2] for q in w["p"]])
    k = seen.query(l, "intersects")
    return w["look"] in ("retaining", "wall") and len(k) and l.intersection(unary_union([zones[i] for i in k])).length > .5 * l.length


bridges["walls"] = [w for w in bridges["walls"] if not w.get("src") and not doubled(w)] + out
bridges["portals"] = [q for q in portals if q[5] > 2.2]
print("garage doors", len(bridges["portals"]))
json.dump(bridges, open(ROOT + "/bridges.json", "w"), separators=(",", ":"))
print("cells", len(split), "nodes", len(changed), "stair ends moved", moved, "terrain_walls.bin.gz %d KB" % (os.path.getsize(ROOT + "/terrain_walls.bin.gz") // 1024),
      {k: sum(w["face"] == k for w in out) for k in ("concrete", "stone", "block", "ledge")}, "railed", sum(w["rail"] for w in out))
if os.environ.get("DEBUG"):
    json.dump([[q[:2] for q in w["p"]] for w in out], open(os.environ["DEBUG"], "w"))
