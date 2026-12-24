"""Bare-earth terrain from the LiDAR ground returns.

Writes terrain.bin.gz (2 m grid of centimetre heights) and terrain.json (grid layout, water level
and the base elevation of every building). Heights are metres above the Northrop Mall lawn, which
is y = 0 in the scene; the Mississippi is about 30 m below. Needs: numpy scipy shapely
"""
import gzip
import json
import os

import numpy as np
import shapely
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import linemerge, substring

ROOT = os.path.dirname(os.path.abspath(__file__))
X0, Z0, STEP = -1360, -1090, 2          # grid origin and spacing in scene metres
g = np.load(ROOT + "/lidar_cache/terrain.npz")
earth, water = g["earth"], g["water"]
smooth = np.load(ROOT + "/lidar_cache/grids.npz")["ground"]      # 0.5 m, the datum used by build_roofs.py
with open(ROOT + "/campus_data.json") as f:
    data = json.load(f)

mall = earth[int(20 - Z0) - 30:int(20 - Z0) + 30, int(-225 - X0) - 15:int(-225 - X0) + 15]
ZREF = float(np.nanmedian(mall))
h, w = earth.shape
X, Z = np.meshgrid(np.arange(w) + X0 + .5, np.arange(h) + Z0 + .5)

river = np.zeros((h, w), bool)
for r in data["water"]:
    river |= shapely.contains_xy(Polygon(r["polygon"]).buffer(0), X, Z)
level = float(np.nanmedian(water[river]))
print("mall %.1f m, river %.1f m (%.1f below), river surface p5-p95" % (ZREF, level, ZREF - level),
      np.nanpercentile(water[river], [5, 95]).round(1))

# Fill the gaps under buildings and bridges by relaxing inward from their surroundings.
known = np.isfinite(earth) & ~river
# Washington Avenue runs in a trench under West Bank Plaza, where the LiDAR saw only the plaza.
trench = np.zeros((h, w), bool)
for r in data["roads"]:
    if "Washington Avenue" in r["name"] and not r["bridge"]:
        trench |= shapely.contains_xy(LineString(r["points"]).buffer(9), X, Z)
trench &= (X > -845) & (X < -780)
# South side of the trench: one straight retaining wall from the parking ramp to Willey Hall, the plaza
# level behind it. streets.js draws the wall; the 2 m grid step hides behind its face.
WALL = np.array([[-846.39, 281.45], [-787.9, 268.07]])
south = (Z - WALL[0][1]) - (X - WALL[0][0]) * (WALL[1][1] - WALL[0][1]) / (WALL[1][0] - WALL[0][0])
trench |= (X > -847) & (X < -787) & (south < -.5) & (Z > 240)
earth = np.where(trench, ZREF - 9.8, earth)
known |= trench
# The walled terrace north of the plaza is a deck in bridges.json; the lawn below runs level up to its walls.
TERRACE = Polygon([(-842, 224), (-815.8, 224.5), (-807, 223), (-802, 223), (-792.5, 214.5), (-787, 210), (-791, 206.5), (-797, 212.6), (-805, 205.2), (-814, 204.8), (-818.6, 210.2),
                   (-827.4, 210.4), (-827.4, 203.5), (-842, 203.5)])
raised = shapely.contains_xy(TERRACE, X, Z)
low_ = known & ~raised & (earth < ZREF - 6) & shapely.contains_xy(TERRACE.buffer(14), X, Z)
fill = nd.distance_transform_edt(~low_, return_distances=False, return_indices=True)
plane = earth[tuple(fill)]
earth = np.where(raised, nd.gaussian_filter(np.where(np.isfinite(plane), plane, ZREF - 8), 2), earth)
known |= raised
# Below the roof in front of the East River Road Garage: the forecourt runs level up to the wall in the hillside.
garage = (X > -195.4) & (X < -181) & (Z > 314) & (Z < 342)
earth = np.where(garage, ZREF - 19.62, earth)
known |= garage
# Streets under rail bridges: the scan mixes embankment into the street, so run straight through.
for name, cx, cz, reach in (("15th Avenue", 124, -1053, 22),):
    for r in data["roads"]:
        line = LineString(r["points"])
        if name not in r["name"] or line.distance(Point(cx, cz)) > 12:
            continue
        at = line.project(Point(cx, cz))
        a, b = max(0, at - reach), min(line.length, at + reach)
        ends = []
        for d in (a, b):
            q = line.interpolate(d)
            near_end = known & (np.hypot(X - q.x, Z - q.y) < 12)        # the street may leave the surveyed box
            ends.append(np.median(earth[near_end]) if near_end.any() else np.nan)
        if not np.isfinite(ends).all():
            continue
        for i, j in zip(*np.nonzero(shapely.contains_xy(substring(line, a, b).buffer(8, cap_style=2), X, Z))):
            t = (line.project(Point(X[i, j], Z[i, j])) - a) / (b - a)
            earth[i, j] = ends[0] + (ends[1] - ends[0]) * t
            known[i, j] = True
# The Lower St. Anthony Falls dam holds the river about 5 m higher upstream of this line.
DAM = (-1187.5, -529.0), (-1202.0, -421.0)
upstream = (X - DAM[0][0]) * (DAM[1][1] - DAM[0][1]) - (Z - DAM[0][1]) * (DAM[1][0] - DAM[0][0]) < 0
pool = river & upstream & (X < -1150) & (Z < -380)
upper = float(np.nanmedian(water[pool]))
print("pool above the dam %.2f" % (upper - ZREF))
surface = np.where(pool, upper, level)


def local_plane(v, ok, sigma, rounds=5, tol=.12):
    """Height of the plane that most of the measured ground around each cell agrees on (NaN: too little).

    Gaussian-weighted least squares; every round trusts cells less that stood off the last fit, so scan
    noise, planters and stoops along a wall do not tilt the paving beside them.
    """
    v0, trust = np.where(ok, v, 0.0), ok.astype("f8")
    blur = lambda a: nd.gaussian_filter(a, sigma, truncate=3, mode="constant")
    for i in range(rounds):
        n = blur(trust)
        n1 = np.maximum(n, 1e-9)
        mx, mz, mv = blur(trust * X) / n1, blur(trust * Z) / n1, blur(trust * v0) / n1
        cxx = blur(trust * X * X) / n1 - mx * mx + sigma * .25
        czz = blur(trust * Z * Z) / n1 - mz * mz + sigma * .25
        cxz = blur(trust * X * Z) / n1 - mx * mz
        cxv, czv = blur(trust * X * v0) / n1 - mx * mv, blur(trust * Z * v0) / n1 - mz * mv
        det = cxx * czz - cxz ** 2
        fit = mv + (cxv * czz - czv * cxz) / det * (X - mx) + (czv * cxx - cxv * cxz) / det * (Z - mz)
        trust = ok / (1 + ((v0 - fit) / max(tol, .5 / (i + 1))) ** 2)
    return np.where(n > .004, fit, np.nan)


# --- Under overpasses -----------------------------------------------------------------------------
# The scan sees nothing below a deck. The floor there continues the ground on either side; from each
# abutment a paved bank falls to it at a steady 1 : 1.6, as built.
slopes, faces = [], []
edge = lambda s, t: (round(-841.3 + .97484 * s + .22293 * t, 2), round(276.8 - .22293 * s + .97484 * t, 2))     # as in build_bridges.py
faces += [[*edge(-6, 1.05), *edge(.1, 1.05), -9.95, -5.02], [*edge(.1, 1.05), *edge(16.8, 1.05), -9.95, -4.5], [*edge(16.8, 1.05), *edge(24, 1.05), -9.95, -7.0], [*edge(24, 1.05), *edge(54, 1.05), -9.95, -4.5]]
faces += [[*edge(s, 1.05), *edge(s, 5.2), -9.95, -3.95] for s in (16.6, 24.2)]
FIXED = len(faces)
if os.path.exists(ROOT + "/bridges.json"):
    with open(ROOT + "/bridges.json") as f:
        overpasses = [d for d in json.load(f)["decks"] if d["kind"] == "over"]
    below = [LineString(r["points"]).buffer(5) for r in data["roads"] if not r["bridge"] and r["category"] != "path"]
    with open(ROOT + "/osm_cache/bridge.json") as f:
        extra = json.load(f)["elements"]
    at_ = {e["id"]: ((e["lon"] + 93.2325) * 111319.5 * np.cos(np.radians(44.9748)), -(e["lat"] - 44.9748) * 111132.0) for e in extra if e["type"] == "node"}
    for e in extra:
        if e["type"] == "way" and e.get("tags", {}).get("railway") == "rail" and e["tags"].get("bridge", "no") == "no":
            c = [at_[n] for n in e["nodes"] if n in at_]
            below += [LineString(c).buffer(3)] if len(c) > 1 else []
    below = shapely.union_all(below)
    for d in overpasses:
        g_ = d["grid"]
        plate = Polygon(d["rings"][0]).buffer(0)
        top_at = lambda x, y: nd.map_coordinates(np.array(g_["h"], float).reshape(g_["rows"], g_["cols"]) / 100, [
            (np.asarray(y) - g_["z0"]) / g_["step"], (np.asarray(x) - g_["x0"]) / g_["step"]], order=1, mode="nearest") + ZREF
        x0, z0, x1, z1 = plate.bounds
        sl = slice(max(0, int(z0 - Z0) - 30), int(z1 - Z0) + 30), slice(max(0, int(x0 - X0) - 30), int(x1 - X0) + 30)
        xs, zs, seen_, e_ = X[sl], Z[sl], known[sl], earth[sl]
        if not seen_.any():
            continue
        deck_y = top_at(xs, zs)
        X, Z, keep_ = xs, zs, (X, Z)
        floor = local_plane(e_, seen_ & (deck_y - e_ > 2.6), 9, 4)
        X, Z = keep_
        if not np.isfinite(floor).any():
            continue
        inside = shapely.contains_xy(plate.buffer(1), xs, zs)
        dark = nd.binary_opening(inside & ~seen_ & ~river[sl], iterations=2)
        high = seen_ & (deck_y - e_ < 1.8)
        front = nd.binary_dilation(dark, iterations=3) & high & inside     # where the solid approach ends
        lab, count = nd.label(nd.binary_dilation(front, iterations=2))
        face, banks = np.full(xs.shape, -np.inf), []
        for k in range(1, count + 1):
            m = front & (lab == k)
            if m.sum() < 14:
                continue
            c = np.stack([xs[m], zs[m]], 1)
            for _ in range(4):                              # a line through the edge, less its stragglers
                mid = c.mean(0)
                t = np.linalg.svd(c - mid, full_matrices=False)[2][0]
                n_ = np.array([-t[1], t[0]])
                off_ = (c - mid) @ n_
                c = c[abs(off_) < max(1.2, 1.5 * off_.std())]
            if np.ptp((c - mid) @ t) < 5:
                continue
            mid_dark = np.array([xs[dark].mean(), zs[dark].mean()])
            n_ = n_ if (mid_dark - mid) @ n_ > 0 else -n_
            mid = mid + n_ * 1.2
            into = (xs - mid[0]) * n_[0] + (zs - mid[1]) * n_[1]
            along = (xs - mid[0]) * t[0] + (zs - mid[1]) * t[1]
            lo, hi = np.percentile((c - mid) @ t, [2, 98]) + (-6, 6)
            y_ = float(np.median(deck_y[m])) - 1.9          # the bearing shelf under the girders
            # The bank gets the room between the abutment and the nearest street or track; a wall takes the rest.
            lane = shapely.contains_xy(below, xs, zs) & dark & (along > lo + 6) & (along < hi - 6) & (into > 1)
            room_ = np.percentile(into[lane], 3) if lane.any() else 99
            low_ = np.nanmedian(np.where(dark & (into < min(room_, 14) + 3), floor, np.nan))
            start = min(y_, low_ + max(room_ - 2.5, 0) / 1.6)
            if not np.isfinite(low_) or y_ - low_ < 1.2:
                continue
            face = np.maximum(face, np.where((into > -1) & (along > lo) & (along < hi), np.where(into < 0, y_ + 1.2, start - np.maximum(into - 2.3, 0) / 1.6), -np.inf))
            banks.append((mid, t, n_, lo, hi, start))
            ends = [mid + t * lo_ + n_ * 2.3 for lo_ in np.percentile((c - mid) @ t, [0, 100])]
            faces.append([round(float(v), 2) for v in (*ends[0], *ends[1], min(start, low_) - .6 - ZREF, y_ + .7 - ZREF)])
        under = dark | (inside & high & (face > -np.inf)) | (inside & ~seen_ & ~river[sl])
        under &= np.isfinite(floor)
        val = np.where(seen_ & high & (face == -np.inf), e_, np.maximum(floor, face))
        earth[sl] = np.where(under, val, e_)
        known[sl] |= under
        for mid, t, n_, lo, hi, y_ in banks:
            on = under & (face > floor)
            drop = y_ - floor[on].mean() if on.any() else 0
            if drop > 1.2:
                a_, b_ = mid + t * lo - n_, mid + t * hi - n_
                drop = max(drop, 1.8)
                foot = n_ * (drop * 1.6 + 2.0)
                g = Polygon([a_, b_, b_ + foot, a_ + foot]).intersection(plate.buffer(1))
                slopes += [[[round(float(a), 2), round(float(b), 2)] for a, b in k.exterior.coords[:-1]] for k in getattr(g, "geoms", [g]) if k.geom_type == "Polygon" and k.area > 10]
        print("under", d["name"], "abutments", len(banks), "cells", int(under.sum()))

    # build_walls.py draws the abutments it can fit to the girders; ours stand in only where it found none.
    built = [LineString(e["p"][:2]) for d in overpasses for e in d.get("abut") or []]
    faces = faces[:FIXED] + [f for f in faces[FIXED:] if all(q.distance(LineString([f[:2], f[2:4]])) > 14 for q in built)]

near = nd.distance_transform_edt(~known, return_distances=False, return_indices=True)
z = np.where(known, earth, earth[tuple(near)])
bed = surface - 1.5
z = np.where(river, bed, z)
free = ~known & ~river
for s in (12, 6, 3, 2, 1):
    for _ in range(12):
        z = np.where(free, nd.gaussian_filter(z, s), z)
z = np.where(river, z, np.maximum(z, surface + .15))
z = nd.median_filter(z, 3)
# Level the metre-scale lumps left by scan noise on gentle ground; keep banks, walls and stairs crisp.
soft = nd.gaussian_filter(z, 2.2)
gy, gx = np.gradient(soft)
keep = np.clip((np.hypot(gx, gy) - .09) / .1, 0, 1)
z = np.where(river, z, soft + (z - soft) * nd.maximum_filter(keep, 3))

# --- Level corridors ------------------------------------------------------------------------------
# Streets, paths and railways are graded: level across, smooth along. Without this the asphalt drapes
# over every bank it is cut into, and spots the scan missed (under bridges) leave humps.
with open(ROOT + "/road_widths.json") as f:
    widths = json.load(f)
with open(ROOT + "/osm_raw.json") as f:
    osm = json.load(f)["elements"]
MLON = 111319.5 * np.cos(np.radians(44.9748))
place = lambda e: ((e["lon"] + 93.2325) * MLON, -(e["lat"] - 44.9748) * 111132.0)
nodes = {e["id"]: place(e) for e in osm if e["type"] == "node"}
lanes_ = set()                                            # driveways and ramps
corridors = []                                              # line, half width kept level, smoothing, longest ramp
for r in data["roads"]:
    if r["bridge"] or r["category"] == "path":
        continue
    v = [x for side in widths.get("%d:%g,%g" % (r["way"], *r["points"][0]), []) for x in side if x]
    half = np.median(v) if len(v) > 3 else {"major": 5.6, "street": 4.6, "service": 2.6}[r["category"]]
    corridors.append((LineString(r["points"]), half + 1.4, 5, 5))
    if r["category"] == "service":
        lanes_.add(id(corridors[-1][0]))
walks = []
for e in osm:
    t = e.get("tags", {})
    if e["type"] != "way" or t.get("highway") not in ("footway", "path", "cycleway", "pedestrian") or t.get("area") == "yes":
        continue
    if t.get("bridge") == "yes" or t.get("tunnel") or t.get("indoor") == "yes" or t.get("layer", "0")[0] == "-" or t.get("covered") == "yes":
        continue
    c = [nodes[n] for n in e["nodes"] if n in nodes]
    if len(c) > 1:
        walks.append(((5.5 if t["highway"] == "pedestrian" else 3 if t["highway"] == "cycleway" else 2.2), LineString(c)))
for w in {w for w, _ in walks}:
    m = linemerge([l for v, l in walks if v == w])
    corridors += [(l, w / 2 + .9, 2.5, 3.5) for l in getattr(m, "geoms", [m])]
tracks = [LineString(r["points"]) for r in data["rail"] if not r["bridge"]]
with open(ROOT + "/osm_cache/bridge.json") as f:
    extra = json.load(f)["elements"]
spots = {**nodes, **{e["id"]: place(e) for e in extra if e["type"] == "node"}}
for e in extra:
    t = e.get("tags", {})
    if e["type"] == "way" and t.get("railway") == "rail" and "tunnel" not in t and t.get("bridge", "no") == "no":
        c = [spots[n] for n in e["nodes"] if n in spots]
        if len(c) > 1:
            tracks.append(LineString(c))
corridors += [(l, 2.6, 14, 5) for l in tracks if l.length > 3]

walls = np.zeros((h, earth.shape[1]), bool)                 # ground storeys
for b in data["buildings"]:
    if not b["minHeight"]:
        g_ = Polygon(b["footprint"]).buffer(0)
        a0, b0, a1, b1 = (np.array(g_.bounds) - (X0, Z0, X0, Z0)).astype(int) + (-1, -1, 2, 2)
        box_ = slice(max(b0, 0), b1), slice(max(a0, 0), a1)
        walls[box_] |= shapely.contains_xy(g_, X[box_], Z[box_])

# --- Paving is laid flat ----------------------------------------------------------------------------
# Plazas, aprons and the ground along walls follow the plane of the open ground around them, not the
# ridges the scan leaves beside every wall; the plane runs on under the walls so nothing curls up there.
h, w = river.shape
paved = np.zeros((h, w), bool)
if os.path.exists(ROOT + "/street_surfaces.json"):
    with open(ROOT + "/street_surfaces.json") as f:
        surfaces = json.load(f)["surfaces"]
    shapes = [Polygon(r[0], r[1:]).buffer(0) for k in ("apron", "walk", "brick", "tan", "tar", "flush", "flushConcrete") for r in surfaces.get(k, [])]
    shapes += [Polygon(g_["polygon"]).buffer(0) for g_ in data["greens"] if g_["type"] == "plaza"]
    for g_ in shapes:
        if g_.is_empty:
            continue
        a0, b0, a1, b1 = (np.array(g_.bounds) - (X0, Z0, X0, Z0)).astype(int) + (-1, -1, 2, 2)
        box_ = slice(max(b0, 0), b1), slice(max(a0, 0), a1)
        paved[box_] |= shapely.contains_xy(g_, X[box_], Z[box_])
off_wall = nd.distance_transform_edt(~walls)
clean_ = known & ~river & (off_wall > 1.2)
flat = np.full(river.shape, np.nan)
for ok, reach_ in ((clean_ & paved, 4.5), (clean_, 5.0)):
    fit = local_plane(z, ok, reach_)
    here = nd.maximum_filter(paved, 3) if ok is not clean_ else np.ones((h, w), bool)
    flat = np.where(np.isfinite(flat), flat, np.where(here, fit, np.nan))
gy, gx = np.gradient(np.where(np.isfinite(flat), flat, z))
gentle = nd.gaussian_filter((np.clip((.2 - np.hypot(gx, gy)) / .08, 0, 1)), 1)
want = np.maximum(nd.gaussian_filter(nd.maximum_filter(paved, 3).astype("f8"), 1), np.clip((7 - off_wall) / 4, 0, 1))
want = np.where(walls, 1, want) * gentle
want *= np.clip((2.2 - abs(np.where(np.isfinite(flat), flat, z) - z)) / .8, 0, 1) * np.isfinite(flat)
want = np.where(river | trench, 0, nd.gaussian_filter(want, .8))
lift = np.where(want > 0, (np.where(np.isfinite(flat), flat, z) - z) * want, 0)
z = z + lift
print("paving laid flat: moved p50/p95/p99.9 %s m" % np.percentile(abs(lift[paved]), [50, 95, 99.9]).round(2))

raw = z.copy()
room = np.clip((off_wall - .5) / 2, 0, 1)                    # banks beside a corridor stop short of buildings
seen = known & ~nd.binary_dilation(~known & ~river, iterations=1)
total, weight, strongest = np.zeros((h, w0 := earth.shape[1])), np.zeros((h, w0)), np.zeros((h, w0))
for line, half, smooth_s, ramp in corridors:
    st = np.arange(0, line.length + .5, 1.0)
    c = shapely.get_coordinates(shapely.line_interpolate_point(line, st))
    d = np.gradient(c, axis=0) if len(c) > 1 else np.array([[1.0, 0]])
    d /= np.maximum(np.hypot(*d.T), 1e-6)[:, None]
    n = np.stack([-d[:, 1], d[:, 0]], 1)
    core = min(half - .8, 3)
    q = c[None] + n[None] * np.linspace(-core, core, 7)[:, None, None]
    i, j = np.floor(q[..., 1] - Z0).astype(int), np.floor(q[..., 0] - X0).astype(int)
    inside = (i >= 0) & (i < h) & (j >= 0) & (j < w0)
    if not inside.any():
        continue
    i, j = i.clip(0, h - 1), j.clip(0, w0 - 1)
    v = np.where(inside & seen[i, j] & ~river[i, j], raw[i, j], np.nan)
    tall_ = np.nanmax(np.where(np.isfinite(v), v, -1e9), 0) - np.nanmin(np.where(np.isfinite(v), v, 1e9), 0) > 2.2
    calm = ~nd.binary_dilation(tall_, iterations=2) if id(line) in lanes_ else np.ones(len(c), bool)     # a ramp along a retaining wall: leave both levels as surveyed
    good = np.isfinite(v).sum(0) > 1
    if good.sum() < 2:                                      # nothing surveyed: keep the relaxed ground
        v, good = np.where(inside & ~river[i, j], raw[i, j], np.nan), None
        good = np.isfinite(v).sum(0) > 1
        if good.sum() < 2:
            continue
    p = np.interp(st, st[good], np.nanmedian(v[:, good], 0))
    if len(p) > 9:                                          # drop short lumps, then even out the grade
        p = nd.median_filter(p, min(len(p) // 2 * 2 - 1, 7 if smooth_s < 10 else 31), mode="nearest")
    # A driveway that ends at a garage in a wall: the ground above the door is not its next metre.
    for at_end in (True, False) if id(line) in lanes_ and len(p) > 8 else ():
        r_ = p[::-1] if at_end else p                       # views: r_[0] is the end
        jumps = np.nonzero(abs(np.diff(r_[:7])) > .8)[0]
        if len(jumps):
            r_[:jumps[-1] + 1] = r_[jumps[-1] + 1]
    # Mirror oddly at the ends, so a sloping street keeps its slope there.
    pad = int(3 * smooth_s)
    p = nd.gaussian_filter1d(np.pad(p, pad, mode="reflect", reflect_type="odd") if len(p) > pad else np.pad(p, pad, mode="edge"), smooth_s)[pad:-pad]
    x0, z0 = np.floor(c.min(0) - half - ramp).astype(int) - (X0, Z0)
    x1, z1 = np.ceil(c.max(0) + half + ramp).astype(int) - (X0, Z0)
    x0, z0, x1, z1 = max(x0, 0), max(z0, 0), min(x1, w0), min(z1, h)
    if x1 <= x0 or z1 <= z0:
        continue
    px = np.stack([X[z0:z1, x0:x1], Z[z0:z1, x0:x1]], -1)
    dist, k = cKDTree(c).query(px, distance_upper_bound=half + ramp + .5)
    hit = np.isfinite(dist)
    k = k[hit]
    e = px[hit] - c[k]
    along, across = (e * d[k]).sum(1), abs((e * n[k]).sum(1))
    beyond = np.where((k == 0) & (along < 0) | (k == len(c) - 1) & (along > 0), abs(along), 0)
    slot = (slice(z0, z1), slice(x0, x1))
    grade = p[k] + np.where(beyond > 0, 0, along * np.gradient(p)[k] if len(p) > 1 else 0)
    reach = np.clip(2.2 * abs(raw[slot][hit] - grade), 2, ramp)
    a = 1 - np.clip((across - half) / reach, 0, 1)
    a = np.where(across > half, a * room[slot][hit], a)
    a = a * a * (3 - 2 * a) * (1 - np.clip((beyond - .5) / 1.5, 0, 1))
    a = a * calm[k]
    b = (a ** 4 + 1e-9) * (40 if smooth_s > 10 else 1)      # nothing bends a railway
    for grid_, val in ((total, b * grade), (weight, b)):
        sub = grid_[slot]
        sub[hit] += val
    sub = strongest[slot]
    sub[hit] = np.maximum(sub[hit], a)
# Stairs were measured against the surveyed ground, so leave their feet alone.
if os.path.exists(ROOT + "/bridges.json"):
    with open(ROOT + "/bridges.json") as f:
        flights = json.load(f)["stairs"]
    feet = np.concatenate([LineString(s["p"]).segmentize(1).coords for s in flights if s["p"][0] != s["p"][1]])
    d = cKDTree(feet).query(np.stack([X, Z], -1), distance_upper_bound=5)[0]
    strongest *= np.clip((np.where(np.isfinite(d), d, 9) - 1.8) / 2.5, 0, 1)
z = np.where(strongest > 0, z + (total / np.maximum(weight, 1e-9) - z) * strongest, z)
z = z + (nd.gaussian_filter(z, 1.2) - z) * np.clip(strongest * 2 - 1, 0, 1)      # ease the joins between ways
z = np.where(river, raw, z)
moved = abs(z - raw)
print("corridors %d, ground moved by p50/p95/p99.9 %s m" % (len(corridors), np.percentile(moved[strongest > .5], [50, 95, 99.9]).round(2)))

# --- Bridge ends ----------------------------------------------------------------------------------
# The bank under a deck must not reach out from beneath it: where a street runs on to a bridge, the ground
# comes up level with the deck, and goes over into the street within a dozen metres.
if os.path.exists(ROOT + "/bridges.json"):
    with open(ROOT + "/bridges.json") as f:
        spans_ = [d for d in json.load(f)["decks"] if d["use"] == "road" or d["kind"] == "truss"]
    ground_at = lambda x, y: float(z[min(max(int(y - Z0), 0), h - 1), min(max(int(x - X0), 0), w0 - 1)]) - ZREF
    count = 0
    for d in spans_:
        g_, plate = d["grid"], Polygon(d["rings"][0]).buffer(0)
        H_ = np.array(g_["h"], float).reshape(g_["rows"], g_["cols"]) / 100
        top_at = lambda x, y: nd.map_coordinates(H_, [(np.asarray(y) - g_["z0"]) / g_["step"], (np.asarray(x) - g_["x0"]) / g_["step"]], order=1, mode="nearest")
        rim = plate.buffer(.4)
        for r in data["roads"]:
            if r["bridge"] or (r["category"] == "path") != (d["kind"] == "truss") or len(r["points"]) < 2:
                continue
            line = LineString(r["points"])
            if line.distance(plate) > 3 or line.length < 3:
                continue
            st = np.append(np.arange(0, line.length, 1.0), line.length)
            c = shapely.get_coordinates(shapely.line_interpolate_point(line, st))
            on = shapely.contains_xy(rim, c[:, 0], c[:, 1])
            ends = [(k, 1) for k in range(len(c) - 1) if on[k] and not on[k + 1]] + [(k + 1, -1) for k in range(len(c) - 1) if on[k + 1] and not on[k]]
            ends += [(k, s_) for k, s_ in ((0, 1), (len(c) - 1, -1)) if not on[k] and Point(c[k]).distance(plate) < 3]
            for k, way_ in ends:
                out_ = c[k:k + 17] if way_ > 0 else c[max(0, k - 16):k + 1][::-1]
                if len(out_) < 4:
                    continue
                y_ = float(top_at(c[k][:1], c[k][1:])[0])
                if abs(ground_at(*out_[-1]) - y_) > 1.8:         # passes below, or comes in from the side
                    continue
                v = [x for side in widths.get("%d:%g,%g" % (r.get("way") or 0, *r["points"][0]), []) for x in side if x]
                half = (np.median(v) if len(v) > 3 else {"major": 5.6, "street": 4.6, "service": 2.6, "path": 1.5}[r["category"]]) + 2.5
                u_ = (out_[3] - out_[0]) / (np.hypot(*(out_[3] - out_[0])) or 1)
                strip = LineString(np.vstack([out_[0] - u_ * 3, out_]))
                x0, z0, x1, z1 = strip.buffer(half + 3).bounds
                sl = slice(max(int(z0 - Z0), 0), int(z1 - Z0) + 1), slice(max(int(x0 - X0), 0), int(x1 - X0) + 1)
                xs, zs = X[sl], Z[sl]
                if not xs.size:
                    continue
                p_ = shapely.points(xs, zs)
                near_, gap_ = shapely.distance(strip, p_), shapely.distance(plate, p_)
                edge_ = shapely.get_coordinates(shapely.shortest_line(plate, p_))[0::2].reshape(*xs.shape, 2)
                want_ = top_at(edge_[..., 0], edge_[..., 1]) + ZREF - .05 - .025 * gap_ - .06 * (gap_ == 0)
                ease = np.clip((13 - gap_) / 7, 0, 1); ease = ease * ease * (3 - 2 * ease) * np.clip((half + 2 - near_) / 2, 0, 1)
                z[sl] += ease * np.maximum(want_ - z[sl], 0) * (want_ - z[sl] < 6)
                count += 1
    # Nothing pokes up through a carriageway.
    for d in spans_:
        g_, plate = d["grid"], Polygon(d["rings"][0]).buffer(0)
        H_ = np.array(g_["h"], float).reshape(g_["rows"], g_["cols"]) / 100
        x0, z0, x1, z1 = plate.bounds
        sl = slice(max(int(z0 - Z0) - 1, 0), int(z1 - Z0) + 2), slice(max(int(x0 - X0) - 1, 0), int(x1 - X0) + 2)
        under_ = shapely.contains_xy(plate.buffer(-.3), X[sl], Z[sl])
        top_ = nd.map_coordinates(H_, [(Z[sl] - g_["z0"]) / g_["step"], (X[sl] - g_["x0"]) / g_["step"]], order=1, mode="nearest") + ZREF
        z[sl] = np.where(under_, np.minimum(z[sl], top_ - .16), z[sl])
    print("bridge ends levelled", count)

# --- Shores ---------------------------------------------------------------------------------------
# The bed shelves away and low banks come down to the water, along an uneven line. Walls by the locks
# and the dam stay as they are.
rng = np.random.default_rng(4)
rough = sum(k * nd.gaussian_filter(rng.standard_normal((h, w0)), s) * s * 3.545 for s, k in ((7, .9), (2.2, .6)))
out = nd.distance_transform_edt(~river) - nd.distance_transform_edt(river) + rough
built = (X < -1010) & (Z < -380)
quay = nd.maximum_filter(np.where(river, -99, z), 5) - level > 4.5          # steep where it meets the water
wild = ~built & (strongest < .05)
shelf = np.where(out < 0, level - .12 + np.maximum(out * .3, -2.4), level + .1 + out * np.where(quay, .8, .34))
shore = wild & (out < np.where(quay, 2.5, 6)) & (river | (z < level + 6))
z = np.where(shore & (out < 0) & river, shelf, z)
z = np.where(shore & (out >= 0) & river, np.minimum(shelf, level + .5), z)
z = np.where(shore & ~river, np.minimum(z, shelf), z)

if not np.isfinite(z).all():
    raise SystemExit("terrain has gaps; nothing written")
grid = z[::STEP, ::STEP]                 # cell centres at X0 + .5
cm = np.round((grid - ZREF) * 100).astype("<i2")
delta = np.diff(cm, axis=1, prepend=0).astype("<i2")
raw = delta.view("u1").reshape(-1, 2).T.tobytes()                # low bytes, then high bytes
with open(ROOT + "/terrain.bin.gz", "wb") as f:
    f.write(gzip.compress(raw, 9, mtime=0))

upper_side = Polygon([DAM[0], DAM[1], (-1230, -200), (-1700, -200), (-1700, -900), (-1187.5, -900)])
pool_shape = [[[round(a, 1), round(b, 1)] for a, b in p.exterior.coords[:-1]] for r in data["water"]
              for g_ in [Polygon(r["polygon"]).buffer(1.5).intersection(upper_side)] for p in getattr(g_, "geoms", [g_]) if p.area > 50]

base = {}
H5, W5 = smooth.shape
for b in data["buildings"]:
    p = Polygon(b["footprint"]).buffer(0)
    x0, z0, x1, z1 = p.bounds
    xs, zs = np.meshgrid(np.arange(x0 - 3, x1 + 3, .5), np.arange(z0 - 3, z1 + 3, .5))
    rim = shapely.contains_xy(p.buffer(3), xs, zs) & ~shapely.contains_xy(p.buffer(.8), xs, zs)
    i = ((zs[rim] - Z0) * 2).astype(int).clip(0, H5 - 1), ((xs[rim] - X0) * 2).astype(int).clip(0, W5 - 1)
    base[b["id"]] = round(float(np.median(smooth[i])) - ZREF, 2)
with open(ROOT + "/terrain.json", "w") as f:
    json.dump({"x0": X0 + .5, "z0": Z0 + .5, "step": STEP, "cols": cm.shape[1], "rows": cm.shape[0],
               "river": round(level - ZREF, 2), "pool": round(upper - ZREF, 2), "dam": DAM, "poolShape": pool_shape, "zref": round(ZREF, 2), "slopes": slopes, "faces": faces, "base": base}, f, separators=(",", ":"))
print(cm.shape, "range", cm.min() / 100, cm.max() / 100, os.path.getsize(ROOT + "/terrain.bin.gz") // 1024, "KB")
