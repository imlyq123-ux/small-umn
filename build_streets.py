"""Build street surfaces, kerbs and markings from OpenStreetMap, LiDAR and the aerial image.

Reads osm_raw.json, osm_cache/bridge.json (freight tracks), campus_data.json, lidar_cache/{ground.npy,grids.npz,naip.png}; writes
street_surfaces.json for the other build scripts, streets.bin.gz (the same, packed) and textures/ground_macro.webp for the page.

Kerb positions are measured: ground returns are averaged along each street, and the 10-15 cm step
at the kerb shows up clearly in the cross-section. lidar_cache/ground.npy holds the class 2 returns
as float32 [x, z, height]; without it the widths saved in road_widths.json are used.
Needs: numpy scipy shapely pillow
"""
import json
import math
import os
import pickle
from collections import Counter, defaultdict

import numpy as np
import shapely
import shapely.affinity
from PIL import Image
from scipy import ndimage as nd
from shapely.geometry import LineString, MultiLineString, Point, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import linemerge, unary_union
from shapely.strtree import STRtree

import pack_streets

ROOT = os.path.dirname(os.path.abspath(__file__))
CLAT, CLON = 44.9748, -93.2325
MLAT, MLON = 111132.0, 111319.5 * math.cos(math.radians(CLAT))
MIN_X, MAX_X, MIN_Z, MAX_Z = -1350, 1480, -1080, 1080
RES, IMG_X0, IMG_Z0 = 0.5, -1360, -1090
TILE = 150
AREA = box(MIN_X, MIN_Z, MAX_X, MAX_Z)
GUTTER = .45

with open(ROOT + "/osm_raw.json") as f:
    elements = json.load(f)["elements"]
with open(ROOT + "/campus_data.json") as f:
    data = json.load(f)
nodes = {e["id"]: ((e["lon"] - CLON) * MLON, -(e["lat"] - CLAT) * MLAT) for e in elements if e["type"] == "node"}
ways = {e["id"]: e for e in elements if e["type"] == "way"}


def coords(way):
    return [nodes[n] for n in way["nodes"] if n in nodes]


def cached(name, make):
    """Set STREETS_CACHE to a folder to reuse what was read from the aerial while working on the rest."""
    folder = os.environ.get("STREETS_CACHE")
    path = folder and os.path.join(folder, name + ".pickle")
    if path and os.path.exists(path):
        with open(path, "rb") as f:
            return pickle.load(f)
    v = make()
    if path:
        with open(path, "wb") as f:
            pickle.dump(v, f)
    return v


def parts(g, kind="Polygon"):
    return [p for p in getattr(g, "geoms", [g]) if p.geom_type == kind and not p.is_empty]


def clean(g, r=.4):
    return g.simplify(.03).buffer(r, quad_segs=2).buffer(-2 * r, quad_segs=2).buffer(r, quad_segs=2).simplify(.03)


buildings = unary_union([Polygon(b["footprint"], b["holes"]).buffer(0) for b in data["buildings"] if not b["minHeight"]])
water = unary_union([Polygon(w["polygon"]).buffer(0) for w in data["water"]])
clear = buildings.buffer(.4, join_style=2)

# --- Measure the kerbs ----------------------------------------------------------------------

roads = []
for r in data["roads"]:
    if r["category"] == "path" or (r["category"] == "service" and r["bridge"]):
        continue
    line = LineString(r["points"])
    if line.length < 1:
        continue
    roads.append({**r, "line": line, "tags": ways[r["way"]].get("tags", {})})

DEFAULT = {"major": 5.6, "street": 4.6, "service": 2.6}
STATION = 6.0


def kerb_step(t, h, side, lo, hi):
    """Offset of the first upward step going outward from the centre line, or None."""
    t = t * side
    best = None
    for o in np.arange(lo, hi, .125):
        a, b = h[(t > o - .9) & (t < o - .1)], h[(t > o + .1) & (t < o + .9)]
        c = h[(t > o - 2.6) & (t < o - 1.2)]
        if min(len(a), len(b)) < 6:
            continue
        step = np.median(b) - np.median(a)
        if len(c) > 5:                                    # ignore steady cross-fall
            step -= max(0, (np.median(a) - np.median(c)) / 1.4)
        if step > .055:
            if best is None or step > best[1]:
                best = (o, step)
        if best and o > best[0] + .8:
            break
    return best


def measure():
    pts = np.load(ROOT + "/lidar_cache/ground.npy")
    key = ((pts[:, 0] + 1400) // 10).astype(int) * 1000 + ((pts[:, 1] + 1100) // 10).astype(int)
    order = np.argsort(key, kind="stable")
    pts, key = pts[order], key[order]
    out = {}
    for r in roads:
        if r["bridge"]:
            continue
        p = np.array(r["points"], float)
        x0, z0 = p.min(0) - 14
        x1, z1 = p.max(0) + 14
        near = []
        for i in range(int((x0 + 1400) // 10), int((x1 + 1400) // 10) + 1):
            a, b = np.searchsorted(key, [i * 1000 + int((z0 + 1100) // 10), i * 1000 + int((z1 + 1100) // 10) + 1])
            near.append(pts[a:b])
        q = np.concatenate(near)
        best = np.full(len(q), 1e9)
        S, T = np.zeros(len(q)), np.zeros(len(q))
        run = 0
        for a, b in zip(p, p[1:]):
            L = math.dist(a, b)
            if L == 0:
                continue
            u = (b - a) / L
            e = q[:, :2] - a
            s = e @ u
            t = e @ np.array([-u[1], u[0]])                # + is the driver's right
            d = np.hypot(s - s.clip(0, L), t)
            m = (d < best) & (d < 14)
            best[m], S[m], T[m] = d[m], run + s[m], t[m]
            run += L
        m = best < 14
        S, T, H = S[m], T[m], q[m, 2].astype(float)
        c = abs(T) < 1.6
        n = max(2, int(run / STATION) + 1)
        st = np.linspace(0, run, n)
        mid = np.array([np.median(H[c & (abs(S - s) < 4)]) if (c & (abs(S - s) < 4)).sum() > 3 else np.nan for s in st])
        if np.isnan(mid).all():
            continue
        ok = ~np.isnan(mid)
        H = H - np.interp(S, st[ok], mid[ok])
        lo, hi = {"major": (3, 11.5), "street": (2.2, 9), "service": (1.6, 6)}[r["category"]]
        sides = []
        for side in (-1, 1):
            v = []
            for s in st:
                w = abs(S - s) < 13
                k = kerb_step(T[w], H[w], side, lo, hi)
                v.append(round(k[0], 2) if k else None)
            sides.append(v)
        out["%d:%g,%g" % (r["way"], *r["points"][0])] = sides
    return out


widths_file = ROOT + "/road_widths.json"
if os.path.exists(ROOT + "/lidar_cache/ground.npy") and not os.environ.get("KEEP_WIDTHS"):
    widths = measure()
    with open(widths_file, "w") as f:
        json.dump(widths, f, separators=(",", ":"))
with open(widths_file) as f:
    widths = json.load(f)

by_name = defaultdict(list)
for r in roads:
    r["key"] = "%d:%g,%g" % (r["way"], *r["points"][0])
    r["raw"] = widths.get(r["key"])
    if r["raw"]:
        for v in r["raw"]:
            by_name[(r["name"] or r["way"], r["category"], r["tags"].get("oneway"), r["tags"].get("lanes"))] += [x for x in v if x]
for r in roads:
    L = r["line"].length
    n = max(2, int(L / STATION) + 1) if not r["raw"] else len(r["raw"][0])
    st = np.linspace(0, L, n)
    group = by_name[(r["name"] or r["way"], r["category"], r["tags"].get("oneway"), r["tags"].get("lanes"))]
    usual = float(np.median(group)) if len(group) > 4 else DEFAULT[r["category"]]
    if r["bridge"]:
        usual = DEFAULT[r["category"]] if len(group) < 5 else usual
    half, seen = [], 0
    for side in (0, 1):
        v = r["raw"][side] if r["raw"] else [None] * n
        good = [(s, x) for s, x in zip(st, v) if x]
        seen += len(good) / n / 2
        if len(good) >= max(2, .2 * n):
            g = np.array(good)
            med = np.sort(g[:, 1])[len(g) // 2]
            g = g[abs(g[:, 1] - med) < 1.6]                # bays wider than that are drawn from their own ways
            y = np.interp(st, g[:, 0], g[:, 1])
            y = nd.median_filter(y, 5, mode="nearest")
            y = nd.gaussian_filter1d(y, 1.2, mode="nearest")
        else:
            y = np.full(n, usual)
        half.append(y)
    r["st"], r["left"], r["right"], r["seen"] = st, half[0], half[1], seen
    r["kerbed"] = r["category"] != "service" or seen > .3
print("kerbs measured on %.0f%% of street length" % (100 * sum(r["line"].length * r["seen"] for r in roads if r["category"] != "service")
      / sum(r["line"].length for r in roads if r["category"] != "service")))


def at_offset(r, t, s0=0, s1=None):
    """Polyline at t(s) metres to the right of the centre line; t is an array over r['st'] or a number."""
    line, L = r["line"], r["line"].length
    s1 = L if s1 is None else s1
    own = [line.project(Point(p)) for p in r["points"][1:-1]]
    ss = sorted({round(s, 3) for s in [s0, s1, *own, *r["st"]] if s0 - 1e-6 <= s <= s1 + 1e-6})
    out = []
    for s in ss:
        p, q = line.interpolate(max(0, s - .8)), line.interpolate(min(L, s + .8))
        d = p.distance(q) or 1
        ux, uz = (q.x - p.x) / d, (q.y - p.y) / d
        c = line.interpolate(s)
        o = float(np.interp(s, r["st"], t)) if np.ndim(t) else t
        out.append((c.x - uz * o, c.y + ux * o))
    return out


def surface(r, extra=0, ends=True):
    a, b = at_offset(r, -(r["left"] + extra)), at_offset(r, r["right"] + extra)
    g = [Polygon(a + b[::-1]).buffer(0)]
    for p, k in ((r["points"][0], 0), (r["points"][-1], -1)) if ends else ():
        g.append(Point(p).buffer(min(r["left"][k], r["right"][k]) + extra - .02, quad_segs=6))
    return unary_union(g)


ground = [r for r in roads if not r["bridge"]]
street_ground = unary_union([surface(r) for r in ground if r["category"] != "service"])
# Closing rounds the inside corners into kerb returns.
street_ground = street_ground.buffer(5, quad_segs=8).buffer(-5, quad_segs=8).difference(clear)

lots, aisles = [], []
for w in ways.values():
    t = w.get("tags", {})
    if t.get("amenity") == "parking" and t.get("parking", "surface") in ("surface", "yes") and "building" not in t:
        c = coords(w)
        if len(c) > 3 and not t.get("layer", "0").startswith("-"):
            p = Polygon(c).buffer(0).difference(clear)
            if p.area > 120:
                lots.append(p)
    if t.get("service") == "parking_aisle" and not t.get("layer", "0").startswith("-") and t.get("tunnel") != "yes":
        c = coords(w)
        if len(c) > 1:
            aisles.append(LineString(c))
lots_u = unary_union(lots).intersection(AREA)
soft = [r for r in ground if r["category"] == "service" and r["tags"].get("surface") in ("dirt", "unpaved", "compacted", "gravel")]
service_low = unary_union([surface(r) for r in ground if r["category"] == "service" and r["kerbed"]] + [lots_u])
service_flush = unary_union([surface(r) for r in ground if r["category"] == "service" and not r["kerbed"] and r not in soft])

# --- What the aerial shows ------------------------------------------------------------------

rgb = np.asarray(Image.open(ROOT + "/lidar_cache/naip.png").convert("RGB")).astype("f4")
rgb = nd.uniform_filter(rgb, (3, 3, 0))
R_, G_, B_ = rgb[..., 0], rgb[..., 1], rgb[..., 2]
lum = rgb.mean(-1)
grids = np.load(ROOT + "/lidar_cache/grids.npz")
tall = np.nan_to_num(grids["top"] - grids["ground"])[:lum.shape[0], :lum.shape[1]] > 2.5


def aerial(line_pts):
    """Median brightness and warmth of the open ground along a line."""
    i = ((np.array([p[1] for p in line_pts]) - IMG_Z0) * 2).astype(int).clip(0, lum.shape[0] - 1)
    j = ((np.array([p[0] for p in line_pts]) - IMG_X0) * 2).astype(int).clip(0, lum.shape[1] - 1)
    ok = ~tall[i, j] & (lum[i, j] > 95)
    if ok.sum() < 6:
        return None
    return float(np.median(lum[i, j][ok])), float(np.median((R_ - B_)[i, j][ok]))


looks = cached("looks", lambda: [aerial([p for o in (-1.5, 1.5) for p in at_offset(r, o)]
                                        + [r["line"].interpolate(k).coords[0] for k in range(max(2, int(r["line"].length)))]) for r in roads])
for r, look in zip(roads, looks):
    tag = r["tags"].get("surface", "")
    # Old asphalt weathers nearly as pale as concrete, so go by the tag unless the aerial is unmistakable.
    r["concrete"] = tag.startswith("concrete") or (tag in ("", "paved") and r["category"] != "service" and look is not None and look[0] > 172 and look[1] > 6)

# One surface per freeway, and concrete all along the Washington Avenue transit mall and its bridge.
votes = defaultdict(float)
freeway = [r for r in roads if r["tags"].get("highway", "").startswith("motorway")]
for r in freeway:
    votes[r["tags"].get("ref") or "ramps"] += r["line"].length * (1 if r["concrete"] else -1)
for r in freeway:
    r["concrete"] = votes[r["tags"].get("ref") or "ramps"] > 0
for r in roads:
    if "Washington Avenue" in r["name"]:                    # the city's part east of Oak Street is asphalt
        r["concrete"] = -880 < r["line"].centroid.x < 300
concrete_roads = unary_union([surface(r, .3, False) for r in ground if r["concrete"]])
asphalt_roads = unary_union([surface(r, 0, False) for r in ground if not r["concrete"] and r["category"] != "service"])
low = unary_union([street_ground, service_low.difference(clear)]).intersection(AREA)
low = low.buffer(1.0, quad_segs=5).buffer(-1.8, quad_segs=5).buffer(.8, quad_segs=5).difference(clear)

# Washington Avenue transit mall: the light rail runs on its own slab, a kerb above the bus lanes, and
# drops to street level only where cross streets pass.
WASH = box(-352, 95, 672, 165)
wash_roads = [r for r in ground if "Washington Avenue" in r["name"]]
carriage = unary_union([surface(r, 0, False) for r in wash_roads]).intersection(WASH)
tracks = [LineString(r["points"]).intersection(WASH) for r in data["rail"] if not r["bridge"]]
tracks = [l for t in tracks for l in parts(t, "LineString")]
trackway = unary_union([l.buffer(1.75, cap_style=2) for l in tracks]).buffer(1.1).buffer(-1.1)
guideway = trackway.buffer(5.5, quad_segs=6).buffer(-5.5, quad_segs=6).buffer(.35)       # both tracks and the median between
crossing_streets = unary_union([surface(r, 3.6) for r in ground if r not in wash_roads and r["category"] != "service"
                                and r["line"].intersects(guideway)] or [Point(0, 0)])
guideway = unary_union([p for p in parts(guideway.difference(crossing_streets).buffer(-.9, quad_segs=6).buffer(.9, quad_segs=6)) if p.length > 40])
low = low.difference(guideway)
low = low.buffer(-.5, quad_segs=4).buffer(.5, quad_segs=4).difference(guideway)          # no splinters of road beside it
low = unary_union([p for p in parts(low) if p.area > 25])
low = unary_union([Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area > 5]) for p in parts(low)])
flush = service_flush.difference(clear).difference(low).intersection(AREA)
flush_concrete = flush.intersection(concrete_roads)
flush = flush.difference(concrete_roads)
concrete_road = low.intersection(concrete_roads).difference(asphalt_roads)
# A short concrete stub between asphalt streets reads as a slab dropped on the road.
concrete_road = unary_union([p for p in parts(concrete_road) if p.area > 900 or p.intersects(WASH)] or [Point(0, 0)])
asphalt = low.difference(concrete_road)

deck_parts = [surface(r) for r in roads if r["bridge"]]
decks = unary_union(deck_parts).buffer(1, quad_segs=4).buffer(-1, quad_segs=4).intersection(AREA)
decks_wide = unary_union([surface(r, 2.6) for r in roads if r["bridge"]]).intersection(AREA)
deck_concrete = unary_union([surface(r, .1) for r in roads if r["bridge"] and r["concrete"]]).intersection(decks)

# Paving outside the carriageways, read from the aerial. Pale warm grey is concrete, darker neutral
# grey asphalt, reddish brick or clay pavers.
flats = np.nan_to_num(grids["ground"][:lum.shape[0], :lum.shape[1]] - 256.81) < -12   # sun-dried river flats look like paving
grey = (G_ < R_ * np.where(flats, 1.01, 1.03)) & (R_ - B_ < np.where(flats, .07, .112) * lum) & (B_ - R_ < .13 * lum) & (lum > 92)
red = (R_ - B_ > .108 * lum) & (R_ - B_ < .25 * lum) & (R_ > G_ * 1.055) & (lum > 95) & (lum < 200) & ~flats
shadow = (lum <= 92) & (G_ < B_ * 1.03)            # shaded ground follows its lit surroundings
near = nd.uniform_filter((grey | red).astype("f4"), 25) / np.maximum(.05, nd.uniform_filter((~shadow).astype("f4"), 25))
paved = grey | red | (shadow & (near > .6))
paved = nd.binary_opening(nd.binary_closing(paved, iterations=2), iterations=3)
lit = (grey & ~tall).astype("f4")
smooth_l = nd.uniform_filter(lum * lit, 13) / np.maximum(.02, nd.uniform_filter(lit, 13))
smooth_w = nd.uniform_filter((R_ - B_) * lit, 13) / np.maximum(.02, nd.uniform_filter(lit, 13))
tar = paved & (smooth_l < 153) & (smooth_w < 6) & (nd.uniform_filter(lit, 13) > .15)
tar = nd.binary_opening(nd.binary_closing(tar, iterations=3), iterations=6)
clay = (nd.uniform_filter((red & ~tall).astype("f4"), 11) / np.maximum(.3, nd.uniform_filter((~tall).astype("f4"), 11))) > .55
clay = nd.binary_opening(nd.binary_closing(clay, iterations=5), iterations=6)


# Limestone, sand and shaded banks look like paving from above. On steep ground, and anywhere down in
# the gorge, believe the aerial only right beside something OpenStreetMap maps as paved.
rise = nd.gaussian_filter(np.nan_to_num(grids["ground"][:lum.shape[0], :lum.shape[1]]), 2.5)
rise = np.hypot(*np.gradient(rise, RES))
bank = nd.binary_dilation(nd.binary_opening(rise > .2, iterations=3), iterations=5)
bank |= nd.binary_dilation(flats, iterations=4)
bank |= nd.distance_transform_edt(np.nan_to_num(grids["ground"][:lum.shape[0], :lum.shape[1]] - 256.81) > -22) < 1


def trace(mask, min_area, tol=.5):
    mask = nd.gaussian_filter(mask.astype("f4"), 1.6) > .5
    lab, n = nd.label(mask)
    mask &= (np.bincount(lab.ravel(), minlength=n + 1) * RES * RES > min_area)[lab]
    m = np.pad(mask, 1).astype(np.int8)
    i, j = np.nonzero(np.diff(m, axis=0))                   # unit edges between inside and outside
    a = np.stack([np.stack([j, i + 1], 1), np.stack([j + 1, i + 1], 1)], 1)
    i, j = np.nonzero(np.diff(m, axis=1))
    b = np.stack([np.stack([j + 1, i], 1), np.stack([j + 1, i + 1], 1)], 1)
    faces = shapely.get_parts(shapely.polygonize(shapely.linestrings(np.concatenate([a, b]).astype(float))))
    q = shapely.get_coordinates(shapely.point_on_surface(faces)).astype(int)
    faces = faces[m[q[:, 1], q[:, 0]] == 1]
    g = unary_union([p.simplify(1.5).buffer(0) for p in shapely.transform(faces, lambda c: c - 1)])
    g = shapely.transform(g, lambda c: c * RES + (IMG_X0, IMG_Z0))
    g = g.buffer(.9, quad_segs=2).buffer(-1.6, quad_segs=2).buffer(.7, quad_segs=2)
    return unary_union([Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area > 14])
                        for p in parts(g.intersection(AREA)) if p.area > min_area]).simplify(tol)


def straighten(g, tol=1.2, r=1.6):
    """Turn the staircase of a traced outline into straight runs joined by curves."""
    g = g.simplify(tol)
    return g.buffer(-r, quad_segs=5).buffer(2 * r, quad_segs=5).buffer(-r, quad_segs=5).simplify(.05)


lawns = unary_union([Polygon(g["polygon"]).buffer(0) for g in data["greens"]
                     if g["type"] == "pitch" or (g["type"] == "park" and not g["name"])])
bank_u = cached("bank", lambda: trace(bank, 30))
off = unary_union([water.buffer(6), lawns.buffer(-.3), buildings.buffer(-1)])
apron = cached("paved", lambda: straighten(trace(paved, 45))).difference(off)
tar_apron = cached("tar", lambda: straighten(trace(tar, 160), 1.6, 2.2)).difference(off)
clay_apron = cached("clay", lambda: straighten(trace(clay, 140, .8), 1.6, 2.2)).difference(off)

# --- Footways -------------------------------------------------------------------------------

walk, brick, tan, bike, crossings, slabs = [], [], [], [], [], []


def reddish(g):
    """Is the open ground here brick red in the aerial, rather than tan or grey pavers?"""
    x0, z0, x1, z1 = g.bounds
    xs, zs = np.meshgrid(np.arange(x0, x1, .5), np.arange(z0, z1, .5))
    m = shapely.contains_xy(g, xs, zs)
    i, j = ((zs[m] - IMG_Z0) * 2).astype(int), ((xs[m] - IMG_X0) * 2).astype(int)
    m = (i >= 0) & (i < lum.shape[0]) & (j >= 0) & (j < lum.shape[1])
    i, j = i[m], j[m]
    m = ~tall[i, j] & (lum[i, j] > 95)
    return m.sum() < 20 or np.median((R_ - B_)[i, j][m] / lum[i, j][m]) > .13


for w in ways.values():
    t = w.get("tags", {})
    hw = t.get("highway")
    if hw not in ("footway", "path", "cycleway", "pedestrian", "steps"):
        continue
    if t.get("indoor") == "yes" or t.get("tunnel") in ("yes", "building_passage") or t.get("bridge") == "yes" \
            or t.get("layer", "0").startswith("-") or t.get("covered") == "yes":
        continue
    c = coords(w)
    if len(c) < 2:
        continue
    if t.get("area") == "yes":
        p = Polygon(c).buffer(0)
        (brick if t.get("surface") == "paving_stones" and reddish(p) else walk).append(p)
        if t.get("surface") == "paving_stones" and not reddish(p):
            tan.append(p)
        continue
    line = LineString(c)
    if not line.intersects(AREA):
        continue
    if t.get("footway") == "crossing" or t.get("cycleway") == "crossing":
        crossings.append((line, t))
        continue
    try:
        width = float(t.get("width", "x").split()[0])
    except ValueError:
        width = 5.5 if hw == "pedestrian" else 3 if hw == "cycleway" else 1.6 if hw == "path" else 2.2
    shape = line.buffer(width / 2, cap_style=1, quad_segs=2)
    if hw == "cycleway" and t.get("surface", "asphalt") == "asphalt":
        bike.append(shape)
    elif t.get("surface") in ("dirt", "ground", "unpaved", "fine_gravel", "gravel", "compacted"):
        soft.append({"shape": shape})
    else:
        if t.get("surface") == "paving_stones" and line.intersection(guideway.buffer(4)).length > .4 * line.length:
            continue                                        # the median of the transit mall is laid out below
        (brick if t.get("surface") == "paving_stones" and reddish(shape) else walk).append(shape)
        if t.get("surface") != "asphalt" and hw != "steps":
            slabs.append((line, width))
walks = unary_union(walk).buffer(.8, quad_segs=2).buffer(-.8, quad_segs=2)
bricks = unary_union([*brick, clay_apron.difference(bank_u).intersection(unary_union([apron, walks]))])
bikeways = unary_union(bike)
mapped = unary_union([low, flush, flush_concrete, walks, unary_union(brick), bikeways])
wild = bank_u.difference(mapped.buffer(1.5))
apron, tar_apron = [unary_union([p for p in parts(g.difference(wild)) if p.area > 12]) for g in (apron, tar_apron)]
# The aerial adds forecourts and widenings to the mapped paths, not a ragged fringe along them.
extra = apron.difference(walks.buffer(.7, quad_segs=2)).buffer(-1.3, quad_segs=4).buffer(1.5, quad_segs=4)
shapely.prepare(buildings)
extra = unary_union([p for p in parts(extra) if p.area > 45 or (p.area > 18 and shapely.dwithin(buildings, p, 2))])
apron = unary_union([extra, walks]).buffer(1.5, quad_segs=6).buffer(-1.5, quad_segs=6)
apron = unary_union([p for p in parts(unary_union([apron, buildings]).buffer(1, join_style=2).buffer(-1, join_style=2).difference(buildings))]).difference(off).simplify(.04)
tar_apron = unary_union([p for p in parts(tar_apron.intersection(extra)) if p.area > 120])
soils = unary_union([s["shape"] if "shape" in s else surface(s) for s in soft])
# Nothing grows in the dry shade under a road bridge.
soils = unary_union([soils, decks.buffer(-.8).difference(unary_union([low, flush, flush_concrete, walks, water.buffer(1), buildings]))])
for w in ways.values():
    t = w.get("tags", {})
    if t.get("leisure") == "playground" or t.get("surface") in ("sand",) and t.get("leisure") == "pitch":
        c = coords(w)
        if len(c) > 3:
            soils = soils.union(Polygon(c).buffer(0))

# --- Lane layout ----------------------------------------------------------------------------

marks = defaultdict(list)           # style -> polylines
symbols = []                        # [x, z, heading, kind]
street_cars = []
QUIET = ("residential", "living_street", "unclassified")
main = [r for r in roads if r["category"] != "service"]
lane_info = {}


def side_tag(t, key, side):
    return t.get(f"{key}:{side}") or t.get(f"{key}:both") or t.get(key) or ""


for r in main:
    t = r["tags"]
    tag = t.get("lanes", "")
    oneway = t.get("oneway") in ("yes", "1", "-1") or t.get("junction") == "roundabout" or "motorway" in t.get("highway", "")
    n = int(tag) if tag.isdecimal() and int(tag) else r.get("lanes") or (4 if r["category"] == "major" and not oneway else 2)
    if not oneway:
        n = max(2, n)
    fwd = n if oneway else int(t.get("lanes:forward", "0") or 0) or r.get("forwardLanes") or max(1, n // 2)
    fwd = min(fwd, n if oneway else n - 1)
    width = float(np.median(r["left"] + r["right"]))
    centre = (r["right"] - r["left"]) / 2
    room = width - 2 * GUTTER
    bikes = [bool(side_tag(t, "cycleway", s).startswith("lane")) for s in ("left", "right")]
    if oneway and not (t.get("cycleway:left") or t.get("cycleway:both")):
        bikes[0] = False
    parks = [any(side_tag(t, k, s) in ("lane", "parallel", "yes", "street_side") for k in ("parking", "parking:lane")) for s in ("left", "right")]
    spare = room - n * 3.05 - 1.5 * sum(bikes)
    if t.get("highway") in QUIET and not any(parks) and not t.get("parking:both") == "no" and spare > 2.1:
        parks[1] = True                                     # Minneapolis side streets park at least one side
        parks[0] = spare > 4.3
    parks = [p and spare > 2.1 * (i + 1 if all(parks) else 1) for i, p in enumerate(parks)]
    room -= 2.2 * sum(parks)
    bike_w = min(1.8, max(1.2, (room - n * 3.05) / max(1, sum(bikes)))) if any(bikes) else 0
    lane_w = (room - bike_w * sum(bikes)) / n
    shoulder = 0
    if lane_w > 3.9:
        shoulder = (lane_w - 3.6) * n / 2
        lane_w = 3.6
    o = -width / 2 + GUTTER
    lay = {"centre": centre, "lane_w": lane_w, "n": n, "fwd": fwd, "oneway": oneway, "width": width}
    lines, x = [], o + (2.2 if parks[0] else 0) + shoulder
    if shoulder > .5 or (parks[0] and bikes[0]):
        lines.append(("white", x))
    if bikes[0]:
        lay["bikeL"] = x + bike_w / 2
        x += bike_w
        lines.append(("white", x))
    lay["lanes"] = [x + (i + .5) * lane_w for i in range(n)]
    for i in range(1, n):
        e = x + i * lane_w
        if not oneway and i == n - fwd:
            lines += [("yellow", e - .13), ("yellow", e + .13)]
        else:
            lines.append(("dash", e))
    x += n * lane_w
    if bikes[1]:
        lines.append(("white", x))
        lay["bikeR"] = x + bike_w / 2
        x += bike_w
    if shoulder > .5 or (parks[1] and bikes[1]):
        lines.append(("white", x))
    if t.get("highway") in QUIET and not any(bikes):
        lines = []
    if "bus" in t or t.get("access") == "no" or t.get("motor_vehicle") == "no":
        lay["bus"] = True
    lay["lines"], lay["parks"], lay["bike_w"] = lines, parks, bike_w
    r["lay"], r["oneway"], r["lanes"], r["width"] = lay, oneway, n, width
    r["reverse"] = t.get("oneway") == "-1"
    if not r["bridge"]:
        lane_info[r["key"]] = [round(float(np.median(centre)) + v, 2) for v in lay["lanes"]]

arms = defaultdict(list)            # node -> [(road, outgoing direction)]
for r in main:
    p = r["points"]
    for i, q in enumerate(p):
        for j in (i - 1, i + 1):
            if 0 <= j < len(p) and p[j] != q:
                L = math.dist(p[j], q)
                arms[tuple(q)].append((r, ((p[j][0] - q[0]) / L, (p[j][1] - q[1]) / L)))
junctions = []
for q, a in arms.items():
    if len(a) >= 3:
        cross = [r["width"] for r, d in a if any(abs(d[0] * e[1] - d[1] * e[0]) > .5 for _, e in a)]
        if cross:
            junctions.append(Point(q).buffer(max(cross) / 2 + 2.6))
junction_u = unary_union(junctions)
junction_pts = [j.centroid for j in junctions]
junction_tree = STRtree(junction_pts)

crosswalk_zones = []
stripe_roads = STRtree([r["line"] for r in main])
drivable = unary_union([street_ground, decks])
shapely.prepare(drivable)
for line, t in crossings:
    m, kind = t.get("crossing:markings"), t.get("crossing")
    if m == "no" or (m is None and kind not in ("traffic_signals", "marked", "zebra", "uncontrolled")):
        continue
    for seg in parts(line.intersection(drivable), "LineString"):
        if not 4 < seg.length < 45:
            continue
        crosswalk_zones.append(seg.buffer(2.4, cap_style=2))
        a, b = seg.coords[0], seg.coords[-1]
        ux, uz = (b[0] - a[0]) / math.dist(a, b), (b[1] - a[1]) / math.dist(a, b)
        # Bars run with traffic, so take their direction from the road being crossed.
        ri = stripe_roads.nearest(seg.interpolate(.5, normalized=True))
        rl = main[ri]["line"]
        s = rl.project(seg.interpolate(.5, normalized=True))
        p, q = rl.interpolate(max(0, s - 3)), rl.interpolate(min(rl.length, s + 3))
        dx, dz = q.x - p.x, q.y - p.y
        n = math.hypot(dx, dz) or 1
        dx, dz = dx / n, dz / n
        if abs(dx * uz - dz * ux) < .5:
            dx, dz = -uz, ux
        suffix = "Deck" if decks.contains(seg.interpolate(.5, normalized=True)) else ""
        if m == "lines":
            for o in (-1.5, 1.5):
                marks["thin" + suffix].append([(a[0] + dx * o, a[1] + dz * o), (b[0] + dx * o, b[1] + dz * o)])
        else:                                               # 0.6 m bars, 0.6 m gaps
            k = 1.0
            while k < seg.length - .8:
                c = seg.interpolate(k)
                marks["bar" + suffix].append([(c.x - dx * 1.5, c.y - dz * 1.5), (c.x + dx * 1.5, c.y + dz * 1.5)])
                k += 1.22
        if kind == "traffic_signals" and len(junction_pts):  # stop line on the approach
            mid = seg.interpolate(.5, normalized=True)
            j = junction_pts[junction_tree.nearest(mid)]
            if j.distance(mid) < 26:
                for ri in stripe_roads.query(seg):
                    r = main[ri]
                    x = r["line"].intersection(seg)
                    if x.is_empty or x.geom_type != "Point":
                        continue
                    s = r["line"].project(x)
                    p, q = r["line"].interpolate(max(0, s - 2)), r["line"].interpolate(min(r["line"].length, s + 2))
                    L = p.distance(q) or 1
                    fx, fz = (q.x - p.x) / L, (q.y - p.y) / L
                    toward = 1 if (j.x - x.x) * fx + (j.y - x.y) * fz > 0 else -1
                    if r["oneway"] and (toward > 0) == r["reverse"]:
                        continue
                    lay = r["lay"]
                    c0 = float(np.interp(s, r["st"], lay["centre"]))
                    half = lay["lane_w"] / 2
                    mine = lay["lanes"] if r["oneway"] else lay["lanes"][lay["n"] - lay["fwd"]:] if toward > 0 else lay["lanes"][:lay["n"] - lay["fwd"]]
                    o0, o1 = c0 + mine[0] - half + .15, c0 + mine[-1] + half
                    cx, cz = x.x - fx * toward * 3.0, x.y - fz * toward * 3.0
                    marks["stop" + suffix].append([(cx - fz * o0, cz + fx * o0), (cx - fz * o1, cz + fx * o1)])

no_paint = unary_union([junction_u, *crosswalk_zones])
shapely.prepare(no_paint)
ARROWS = {"left": 1, "through": 2, "right": 3, "through;left": 4, "left;through": 4, "through;right": 5,
          "right;through": 5, "slight_right": 3, "slight_left": 1, "through;slight_right": 5}
keep = AREA.difference(no_paint)
shapely.prepare(keep)
shapely.prepare(low)
shapely.prepare(AREA)
lane_strips = []                    # polylines with their width: tyre wear and cracks follow them
for r in main:
    lay, line = r["lay"], r["line"]
    suffix = "Deck" if r["bridge"] else ""

    def paint(style, t, area=keep):
        for s in parts(LineString(at_offset(r, lay["centre"] + t)).intersection(area), "LineString"):
            if s.length > 2.5:
                marks[style + suffix].append(list(s.simplify(.04).coords))

    for style, t in lay["lines"]:
        paint(style, t)
    for t in lay["lanes"]:
        for s in parts(LineString(at_offset(r, lay["centre"] + t)).simplify(.05).intersection(AREA), "LineString"):
            if s.length > 2:
                lane_strips.append([round(lay["lane_w"], 2), (1 if r["bridge"] else 0) + (2 if r["concrete"] else 0), *[round(v, 2) for q in s.coords for v in q]])

    def place(t, s, kind, heading):
        if not 0 < s < line.length:
            return
        c0 = float(np.interp(s, r["st"], lay["centre"])) + t
        p, q = line.interpolate(max(0, s - 1)), line.interpolate(min(line.length, s + 1))
        L = p.distance(q) or 1
        ux, uz = (q.x - p.x) / L, (q.y - p.y) / L
        c = line.interpolate(s)
        x, z = c.x - uz * c0, c.y + ux * c0
        if AREA.contains(Point(x, z)) and not no_paint.contains(Point(x, z)):
            symbols.append([round(x, 2), round(z, 2), round(math.atan2(uz, ux) + (0 if heading > 0 else math.pi), 3), kind, 1 if r["bridge"] else 0])

    for key, way in (("bikeR", 1), ("bikeL", 1 if r["oneway"] else -1)):
        if key in lay:
            for s in np.arange(9, line.length, 48):
                place(lay[key], s, 6, way)
            # Green lane where turning cars cross it, just before a signal.
            for end in (0, line.length):
                c = line.interpolate(end)
                if junction_pts and junction_pts[junction_tree.nearest(c)].distance(c) < 3 and (end > 0) == (way > 0) and line.length > 45:
                    a, b = (line.length - 24, line.length) if end else (0, 24)
                    for g in parts(LineString(at_offset(r, lay["centre"] + lay[key], a, b)).intersection(keep), "LineString"):
                        marks["green" + suffix].append(list(g.coords))
    for tag, back in (("turn:lanes", False), ("turn:lanes:forward", False), ("turn:lanes:backward", True)):
        spec = r["tags"].get(tag)
        if not spec or (tag == "turn:lanes" and not r["oneway"]):
            continue
        spec = spec.split("|")
        mine = lay["lanes"] if r["oneway"] else lay["lanes"][:lay["n"] - lay["fwd"]][::-1] if back else lay["lanes"][lay["n"] - lay["fwd"]:]
        if len(spec) != len(mine):
            continue
        rev = back or r["reverse"]
        for s, t in zip(spec, mine):
            if s in ARROWS:
                for d in (11, 32):
                    place(t, d if rev else line.length - d, ARROWS[s], -1 if rev else 1)
    if not r["bridge"] and any(lay["parks"]):
        for side, on in zip((-1, 1), lay["parks"]):
            for s in np.arange(8, line.length - 8, 6.4):
                if on and (int(s * 7.7 + abs(r["points"][0][0]) * 3) % 100) < 58:
                    t = lay["centre"] + side * (r["width"] / 2 - 1.25)
                    c0 = float(np.interp(s, r["st"], t))
                    p, q = line.interpolate(s - 1), line.interpolate(s + 1)
                    ux, uz = (q.x - p.x) / 2, (q.y - p.y) / 2
                    c = line.interpolate(s)
                    pt = Point(c.x - uz * c0, c.y + ux * c0)
                    if AREA.contains(pt) and no_paint.distance(pt) > 4 and low.contains(pt.buffer(1)):
                        head = math.atan2(uz, ux) + (math.pi if side < 0 and not r["oneway"] else 0)
                        street_cars.append([round(pt.x, 1), round(pt.y, 1), round(head, 2)])

# --- Parking stalls --------------------------------------------------------------------------

stalls, stall_pos = [], []
aisle_tree = STRtree(aisles)
stall_area = lots_u.difference(unary_union([a.buffer(2.9) for a in aisles])).difference(street_ground.buffer(.5)).buffer(.15)
shapely.prepare(stall_area)
for ai, a in enumerate(aisles):
    c = list(a.coords)
    for (x0, z0), (x1, z1) in zip(c, c[1:]):
        L = math.hypot(x1 - x0, z1 - z0)
        if L < 6:
            continue
        ux, uz = (x1 - x0) / L, (z1 - z0) / L
        for side in (-1, 1):
            nx, nz = -uz * side, ux * side
            run = []
            for k in range(int(L / 2.7) + 1):
                px, pz = x0 + ux * k * 2.7, z0 + uz * k * 2.7
                s = LineString([(px + nx * 3.1, pz + nz * 3.1), (px + nx * 7.9, pz + nz * 7.9)])
                mid = s.interpolate(.5, normalized=True)
                ok = stall_area.contains(s) and aisle_tree.nearest(mid) == ai
                run.append(ok)
                if ok:
                    stalls.append([round(v, 1) for q in s.coords for v in q])
                    if k and run[k - 1]:
                        stall_pos.append([round(mid.x - ux * 1.35, 1), round(mid.y - uz * 1.35, 1),
                                          round(math.atan2(nz, nx), 2)])

# --- Kerb ramps and kerb lines ---------------------------------------------------------------

deck_edge = decks_wide.buffer(1)
edge_lines = []
for p in parts(low):
    p = orient(p.simplify(.04), 1)                          # road on the left of every line in x/z
    for ring in [p.exterior, *p.interiors]:
        g = ring.difference(deck_edge).intersection(AREA.buffer(-.5))
        g = linemerge(g) if g.geom_type == "MultiLineString" else g
        edge_lines += [l for l in parts(g, "LineString") + parts(g, "LinearRing") if l.length > 1]
edge_lines = [LineString(l.coords) for l in edge_lines]
edge_tree = STRtree(edge_lines)

wanted = []                         # (point, width, tactile)
for line, t in crossings:
    for i in edge_tree.query(line.buffer(1.2)):
        x = edge_lines[i].intersection(LineString([line.interpolate(0), *line.coords, line.interpolate(line.length)]))
        for p in parts(x, "Point"):
            wanted.append((p, 1.8, 1))
    for end in (line.coords[0], line.coords[-1]):           # crossings that stop just short of the kerb
        p = Point(end)
        i = edge_tree.nearest(p)
        if .05 < edge_lines[i].distance(p) < 1.6:
            wanted.append((edge_lines[i].interpolate(edge_lines[i].project(p)), 1.8, 1))
for line, width in slabs:
    for i in edge_tree.query(line):
        for p in parts(edge_lines[i].intersection(line), "Point"):
            if street_ground.distance(p) < .5:
                wanted.append((p, min(width, 2.2), 0))
for r in ground:
    if r["category"] == "service" and not r["kerbed"]:
        for i in edge_tree.query(r["line"]):
            for p in parts(edge_lines[i].intersection(r["line"]), "Point"):
                wanted.append((p, 2 * DEFAULT["service"] + .6, 2))
wanted.sort(key=lambda w: -w[2])
ramps, by_line = [], defaultdict(list)
for p, w, kind in wanted:
    i = edge_tree.nearest(p)
    l = edge_lines[i]
    s = l.project(p)
    if s < w / 2 + 1 or s > l.length - w / 2 - 1:
        if not l.is_ring:
            continue
    if any(math.dist(q[:2], (p.x, p.y)) < (w + q[3]) / 2 + 1.0 for q in ramps):
        continue
    a, b = l.interpolate(max(0, s - .7)), l.interpolate(min(l.length, s + .7))
    d = a.distance(b) or 1
    ux, uz = (b.x - a.x) / d, (b.y - a.y) / d              # outward (away from the road) is to the right
    back = Point(p.x + uz * 1.3, p.y - ux * 1.3)
    if buildings.contains(back) or low.contains(back):
        continue
    ramps.append([round(p.x, 2), round(p.y, 2), round(math.atan2(-ux, uz), 3), w, kind])
    by_line[i].append((s, w))

kerbs, dropped = [], []
FLARE = .9
for i, l in enumerate(edge_lines):
    # Two ramps on one corner: drop the kerb between them too, rather than leave a stub standing.
    row = sorted(by_line[i])
    by_line[i] += [((s + q) / 2, q - s) for (s, w), (q, v) in zip(row, row[1:]) if 0 < q - s - (w + v) / 2 - 2 * FLARE < 4.5]
    cuts = {0.0, l.length, *[l.project(Point(c)) for c in l.coords[1:-1]]}
    for s, w in by_line[i]:
        cuts |= {min(l.length, max(0, s + d)) for d in (-w / 2 - FLARE, -w / 2, w / 2, w / 2 + FLARE)}
    row = []
    for s in sorted(cuts):
        if row and s - last < .02:
            continue
        last = s
        h = .15
        for c, w in by_line[i]:
            h = min(h, .02 + .13 * min(1, max(0, (abs(s - c) - w / 2) / FLARE)))
        c = l.interpolate(s)
        row += [round(c.x, 2), round(c.y, 2), round(h * 100, 1)]
    kerbs.append(row)
    # The dropped stretches, neighbours closer than a stride joined, for the ramps behind them
    span = []
    for s, w in sorted(by_line[i]):
        a, b = max(0, s - w / 2 - FLARE), min(l.length, s + w / 2 + FLARE)
        if span and a - span[-1][1] < 1.5:
            span[-1][1] = max(b, span[-1][1])
        else:
            span.append([a, b])
    for a, b in span:
        out_ = []
        for s in sorted({a, b, *[c for c in cuts if a < c < b], *np.arange(a, b, .45)}):
            h = .15
            for c, w in by_line[i]:
                h = min(h, .02 + .13 * min(1, max(0, (abs(s - c) - w / 2) / FLARE)))
            q = l.interpolate(s)
            if not out_ or math.dist(out_[-3:-1], (q.x, q.y)) > .04:
                out_ += [round(q.x, 2), round(q.y, 2), round(h * 100, 1)]
        dropped.append(out_)

# Drains sit in the gutter near junctions and every 70 m or so between them; covers in the lanes.
drains, covers = [], []
for i, l in enumerate(edge_lines):
    for s in np.arange(14, l.length - 6, 63):
        p = l.interpolate(s)
        if street_ground.distance(p) < .5 and not any(abs(s - c) < w / 2 + 2 for c, w in by_line[i]):
            a, b = l.interpolate(s - .5), l.interpolate(s + .5)
            drains.append([round(p.x, 2), round(p.y, 2), round(math.atan2(b.y - a.y, b.x - a.x), 3)])
for k, r in enumerate(main):
    if not r["bridge"]:
        for j, s in enumerate(np.arange(17 + k % 13, r["line"].length - 8, 58)):
            c, o = r["line"].interpolate(s), (-1.3, .9, 2.1)[(k + j) % 3]
            q = r["line"].interpolate(s + 1)
            spot = (c.x - (q.y - c.y) * o, c.y + (q.x - c.x) * o)
            if any(math.dist(spot, v[:2]) < 14 for v in covers) or not low.contains(Point(spot).buffer(.8)):
                continue
            covers.append([round(c.x - (q.y - c.y) * o, 2), round(c.y + (q.x - c.x) * o, 2), round((k * .7 + j) % 3.1, 2)])

# --- Rail: embedded in the street or on ballast ----------------------------------------------

rail_street, rail_open = [], []
on_street = box(-845, -200, 722, 400)                       # paved in from the West Bank portal to Stadium Village
for r in data["rail"]:
    l = LineString(r["points"])
    for a, b in zip(r["points"], r["points"][1:]):
        s = LineString([a, b])
        target = rail_street if r["bridge"] or on_street.contains(s.interpolate(.5, normalized=True)) else rail_open
        target.append((s, r["bridge"]))
freight = []
if os.path.exists(ROOT + "/osm_cache/bridge.json"):
    with open(ROOT + "/osm_cache/bridge.json") as f:
        extra = json.load(f)["elements"]
    spots = {e["id"]: ((e["lon"] - CLON) * MLON, -(e["lat"] - CLAT) * MLAT) for e in extra if e["type"] == "node"}
    for e in extra:
        t = e.get("tags", {})
        if e["type"] == "way" and t.get("railway") == "rail" and "tunnel" not in t and t.get("bridge", "no") == "no":
            c = [spots.get(n) or nodes.get(n) for n in e["nodes"]]
            c = [p for p in c if p]
            if len(c) > 1:
                g = LineString(c).intersection(AREA).difference(buildings)
                freight += parts(g, "LineString")
rail_freight = [(l, False) for l in freight]
ballast = unary_union([l.buffer(2.6) for l in freight]).buffer(4).buffer(-4).difference(low)
ballast = unary_union([ballast, *[s.buffer(2.2) for s, b in rail_open if not b]]).difference(low)


def rail_out(rows, bridge, cut=None):
    g = [s for s, b in rows if b == bridge]
    if not g:
        return []
    m = linemerge(MultiLineString(g)) if len(g) > 1 else g[0]
    if cut is not None:
        m = m.intersection(low) if cut else m.difference(low)
    return [[round(v, 2) for q in l.coords for v in q] for l in parts(m, "LineString")]


# --- Macro colour map: dryness of the grass, leaf litter, brightness of the paving -------------

H2, W2 = lum.shape[0] // 4, lum.shape[1] // 4


def shrink(a):
    return a[:H2 * 4, :W2 * 4].reshape(H2, 4, W2, 4).mean((1, 3))


def fill(value, ok, wide):
    """Weighted blur: measured where ok, spread smoothly elsewhere."""
    out = np.zeros((H2, W2)), np.zeros((H2, W2))
    for s in (.8, 3, 10, wide):
        w = nd.gaussian_filter(ok, s)
        v = nd.gaussian_filter(value * ok, s) / np.maximum(w, 1e-6)
        k = np.clip(w * 3, 0, 1) * (1 - out[1])
        out = out[0] + v * k, out[1] + k
    return np.where(out[1] > 0, out[0] / np.maximum(out[1], 1e-6), .5)


green = (~tall & ~paved & (lum > 70) & (G_ > B_ * 1.05)).astype("f4")
dry = np.clip(((R_ / np.maximum(G_, 1)) - .82) / .36, 0, 1)
canopy = tall.astype("f4")
roof = np.zeros_like(tall)
bx = shapely.STRtree([Polygon(b["footprint"]).buffer(1.5) for b in data["buildings"]])
yy, xx = np.mgrid[0:H2, 0:W2]
pts = shapely.points(IMG_X0 + xx.ravel() * 2 + 1, IMG_Z0 + yy.ravel() * 2 + 1)
hit = np.zeros(H2 * W2, bool)
hit[np.unique(bx.query(pts, predicate="within")[0])] = True
roof = hit.reshape(H2, W2)
can = np.where(roof, 0, shrink(canopy))
dense = nd.gaussian_filter(can, 4) / np.maximum(.2, nd.gaussian_filter((~roof).astype("f4"), 4))
ground_h = shrink(np.nan_to_num(grids["ground"][:lum.shape[0], :lum.shape[1]])) - 256.81
gy, gx = np.gradient(nd.gaussian_filter(ground_h, 1), 2.0)
steep = np.hypot(gx, gy)
gorge = np.clip((-ground_h - 5) / 6, 0, 1)
litter = np.clip((dense - .55) / .3, 0, 1) * np.clip(.35 + gorge + (steep > .3), 0, 1)
macro = np.dstack([fill(shrink(dry * green) / np.maximum(shrink(green), .01), shrink(green), 40),
                   np.clip(litter, 0, 1),
                   fill(np.clip((shrink(lum) - 95) / 110, 0, 1), shrink(lit), 40)])
Image.fromarray((macro.clip(0, 1) * 255).round().astype("u1")).save(ROOT + "/textures/ground_macro.webp", quality=82, method=6)

# --- Output ---------------------------------------------------------------------------------

def tiles(g, tol, digits, least=.4):
    out = []
    g = g.simplify(tol)
    for x in range(MIN_X, MAX_X, TILE):                     # by columns first: far less to cut per tile
        column = g.intersection(box(x, MIN_Z, min(x + TILE, MAX_X), MAX_Z))
        for z in range(MIN_Z, MAX_Z, TILE):
            for p in parts(column.intersection(box(x, z, min(x + TILE, MAX_X), min(z + TILE, MAX_Z)))):
                if p.area > least:
                    out.append([[[round(a, digits), round(b, digits)] for a, b in ring.coords[:-1]]
                                for ring in [p.exterior, *p.interiors]])
    return out


# Trees whose measured top leans over a carriageway: stand the trunk on the verge instead.
verge = low.buffer(1.1)
shapely.prepare(verge)
moved = {}
edge = verge.boundary
for i, (x, z, _) in enumerate(data["trees"]):
    if verge.contains(Point(x, z)):
        q = edge.interpolate(edge.project(Point(x, z)))
        moved[i] = [round(q.x, 1), round(q.y, 1)] if q.distance(Point(x, z)) < 7 else None

# Deck slabs run a little past the bridge ends, so carry the street onto the deck map there.
tips = Counter(tuple(p) for r in roads if r["bridge"] for p in (r["points"][0], r["points"][-1]))
joints = unary_union([Point(p).buffer(24) for p, n in tips.items() if n == 1])
deck_top = unary_union([decks.difference(deck_concrete), asphalt.intersection(joints)])
deck_slab = unary_union([deck_concrete, concrete_road.intersection(joints)])
for style in [k for k in marks if not k.endswith("Deck")]:
    for l in marks[style]:
        marks[style + "Deck"] += [list(s.coords) for s in parts(LineString(l).intersection(joints), "LineString") if s.length > .3]
for w, flags, *l in list(lane_strips):
    if not flags & 1:
        for s in parts(LineString(list(zip(l[::2], l[1::2]))).intersection(joints), "LineString"):
            if s.length > 1:
                lane_strips.append([w, flags | 1, *[round(v, 2) for q in s.coords for v in q]])
rail_deck = rail_out(rail_street, True) + [[round(v, 2) for q in s.coords for v in q] for l in rail_out(rail_street, False)
                                           for s in parts(LineString(list(zip(l[::2], l[1::2]))).intersection(joints), "LineString")]

# Paving runs up to the kerb: close the slivers of lawn too narrow to be planted.
shapely.prepare(low)
near_kerb = unary_union([clean(apron), walks]).difference(low)
apron = apron.difference(ballast)
gap = unary_union([near_kerb, low]).buffer(1.1, quad_segs=2).buffer(-1.1, quad_segs=2).difference(low).difference(off)
apron = unary_union([apron, *[p for p in parts(gap.difference(near_kerb)) if shapely.dwithin(low, p, .1)]])

# Transit mall: track slab, median with planters where the aerial is green, paved walks to the buildings
median = guideway.difference(trackway.buffer(.25))
beds = median.buffer(-.3).buffer(-.35, join_style=2).buffer(.35, join_style=2)
planters = []
leafy = (G_ > R_ * 1.03) & (G_ > B_ * 1.05)
dark = lum < 70
for x in np.arange(-352, 672, 11.0):
    for p in parts(beds.intersection(box(x, 90, x + 9.4, 170))):
        x0, z0, x1, z1 = p.bounds
        cut = (slice(int((z0 - 1.5 - IMG_Z0) * 2), int((z1 + 1.5 - IMG_Z0) * 2)), slice(int((x0 - IMG_X0) * 2), int((x1 - IMG_X0) * 2)))
        if p.area > 5 and leafy[cut].sum() > .16 * max(1, (~dark[cut]).sum()) and dark[cut].mean() < .8:
            planters.append(p)
planters = unary_union(planters)
if planters.is_empty:
    planters = Polygon()
frontage = unary_union([carriage, guideway]).buffer(8, quad_segs=6).buffer(-8, quad_segs=6)
walkside = frontage.buffer(3.2, quad_segs=6)
walkside = unary_union([walkside, unary_union([apron, walks]).intersection(frontage.buffer(9))]).intersection(box(-250, 95, 312, 165))
walkside = walkside.buffer(1.2).buffer(-2.4).buffer(1.2).difference(low).difference(buildings).difference(guideway)
walkside = walkside.difference(decks_wide)
tan_u = unary_union([*tan, walkside, median.difference(planters)]).difference(low).intersection(AREA)
inner = frontage.difference(low).difference(guideway).difference(buildings).difference(walkside)     # what is left between the lanes
apron = unary_union([apron, tan_u, inner, guideway]).difference(planters)
walks = walks.difference(unary_union([guideway, planters]))
bricks = bricks.difference(guideway)
# Where shops face a street the sidewalk runs from the kerb to the wall (street walls: build_shops.py).
fronts = []
shapely.prepare(low)
for b in data["buildings"]:
    shops_on = {s[0] for s in b.get("shops", [])}
    if b["minHeight"] or not (shops_on or b["style"] == "urban_commercial"):
        continue
    c = b["footprint"]
    c = c[:-1] if c[0] == c[-1] else c
    shape = Polygon(c)
    for i, kind in enumerate(b.get("walls", "")[:len(c)]):
        if kind != "s" and i not in shops_on:
            continue
        p, q = c[i], c[(i + 1) % len(c)]
        L = math.dist(p, q)
        if L < 1:
            continue
        nx, nz = (q[1] - p[1]) / L, -(q[0] - p[0]) / L
        mx, mz = (p[0] + q[0]) / 2, (p[1] + q[1]) / 2
        if shape.contains(Point(mx + nx * .2, mz + nz * .2)):
            nx, nz = -nx, -nz
        reach = min((d for t in (.1, .5, .9) for d in np.arange(.5, 13.5, .5)
                     if low.contains(Point(p[0] + (q[0] - p[0]) * t + nx * d, p[1] + (q[1] - p[1]) * t + nz * d))), default=3.0)
        fronts.append(Polygon([p, q, (q[0] + nx * reach, q[1] + nz * reach), (p[0] + nx * reach, p[1] + nz * reach)]).buffer(.3, join_style=2))
fronts = unary_union(fronts).buffer(1.5).buffer(-1.5).difference(low).difference(buildings).difference(lawns).difference(water.buffer(3))
print("shopfront paving %.0f m2" % fronts.area)
apron = unary_union([apron, fronts.difference(planters)])
apron = clean(apron, .2)
apron = unary_union([Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area > 14]) for p in parts(apron)])
apron = apron.difference(low.buffer(-.3)).difference(planters)
tar_apron = tar_apron.difference(unary_union([walkside.buffer(1), guideway]))

# Front yards of Fraternity Row (University Avenue), read off the aerial: lawn, each with one walk from
# the door to the pavement. The drives between the houses stay paved.
YARDS = [
    ((-153.7, -455.6), (-138.6, -447.1), (-142.8, -439.6), (-157.8, -448.2)),
    ((-84.6, -409.7), (-71, -402), (-75.1, -394.6), (-88.8, -402.3)),
    ((-66.3, -398.3), (-50.9, -389.6), (-55.1, -382.2), (-70.5, -390.9)),
    ((-31.6, -379.4), (-19.1, -372.3), (-23.3, -364.9), (-35.8, -372)),
    ((-16, -369.3), (1.9, -359.1), (-2.2, -351.7), (-20.2, -361.9)),
    ((58.5, -336.8), (70.3, -330.1), (66.1, -322.7), (54.3, -329.4)),
    ((73.2, -328.9), (84.2, -322.7), (80, -315.3), (69.1, -321.5)),
    ((84.6, -321.6), (97, -314.6), (92.8, -307.2), (80.4, -314.2)),
    ((101.4, -313), (113.4, -306.2), (109.2, -298.8), (97.2, -305.6)),
    ((133, -286.1), (150, -276.5), (145.8, -269.1), (128.8, -278.7)),
    ((156.2, -282.5), (174.1, -272.4), (169.9, -264.9), (152, -275.1)),
    ((176.2, -270.8), (188.6, -263.8), (184.4, -256.4), (172, -263.4)),
    ((190.7, -262.2), (205.9, -253.6), (201.7, -246.2), (186.5, -254.8)),
    ((205, -247.6), (220, -239.1), (215.9, -231.6), (200.8, -240.2)),
    ((239.9, -223.3), (259.6, -212.2), (255.4, -204.8), (235.8, -215.9))]
kept = unary_union([walks, low.buffer(.1), flush, flush_concrete, buildings])
yards = []
for c in YARDS:
    ends = sorted(((Point((c[i][0] + c[j][0]) / 2, (c[i][1] + c[j][1]) / 2)) for i, j in ((0, 1), (2, 3))), key=buildings.distance)
    a, b = np.array(ends[0].coords[0]), np.array(ends[1].coords[0])
    u = (b - a) / np.hypot(*(b - a))
    plot = Polygon(c)
    yard = unary_union([plot, shapely.affinity.translate(plot, *(u * 7))]).difference(kept)     # as far as the pavement
    yard = unary_union([q for q in parts(yard) if q.distance(Point(a + u * 2)) < 8])
    line = LineString([a - u * 2, b + u * 7]).difference(walks.buffer(-.3).union(low))         # straight out from the middle of the front
    line = min(parts(line, "LineString"), key=lambda l: l.distance(Point(a)))
    slabs.append((line, 1.5))
    yards.append(yard.difference(line.buffer(.75, cap_style=2)))
yards = unary_union(yards)
apron, tar_apron, bricks, tan_u = [g.difference(yards) for g in (apron, tar_apron, bricks, tan_u)]
apron = unary_union([apron, *[l.buffer(w / 2, cap_style=2) for l, w in slabs[-len(YARDS):]]]).difference(low).difference(buildings)
print("front yards %.0f m2 of lawn" % yards.area)

# Joints. Wide areas get one square grid, turned to their edges and the buildings on them; paths get a grid
# that follows them. `spill` lets a path's grid run on over paving beside it.
building_tree = STRtree(parts(buildings))
building_list = parts(buildings)


def grid_angle(p):
    """Dominant edge direction modulo a right angle."""
    c = s_ = 0
    rings = [p.simplify(.8).exterior] + [building_list[i].exterior for i in building_tree.query(p.buffer(2.5))]
    for k, ring in enumerate(rings):
        q = np.array(ring.coords)
        if k:                                               # only the walls that face the paving
            mid = (q[1:] + q[:-1]) / 2
            near_ = shapely.distance(shapely.points(mid), p) < 4
        d = np.diff(q, axis=0)
        L = np.hypot(*d.T)
        L = L * (2 * near_ if k else 1)
        a = np.arctan2(d[:, 1], d[:, 0]) * 4
        c, s_ = c + (L ** 1.5 * np.cos(a)).sum(), s_ + (L ** 1.5 * np.sin(a)).sum()
    return math.atan2(s_, c) / 4


paved_all = unary_union([apron, walks]).difference(low)
mall_strip = unary_union([walkside, guideway])
plazas = paved_all.difference(mall_strip).buffer(-2.7, quad_segs=3).buffer(3.0, quad_segs=3).intersection(paved_all)
plazas = [p for p in parts(plazas) if p.area > 90]
plaza_u = unary_union(plazas)
slab_out = []
tail = unary_union([low.buffer(.02), mall_strip])
for w in sorted({w for _, w in slabs}):
    m = linemerge([l for l, v in slabs if v == w])
    for line in parts(m, "LineString"):
        for s in parts(line.intersection(AREA).difference(tail), "LineString"):
            if s.length > 1.5:
                slab_out.append([round(w, 1), *[round(v, 2) for q in s.simplify(.05).coords for v in q]])
core = []
for w, *l in slab_out:
    for s in parts(LineString(list(zip(l[::2], l[1::2]))).difference(plaza_u), "LineString"):
        if s.length > 1.5:
            core.append([w, *[round(v, 2) for q in s.coords for v in q]])
# Painted in this order: where a door path meets the sidewalk, the longer one keeps its grid.
for rows in (slab_out, core):
    rows.sort(key=lambda r: LineString(list(zip(r[1::2], r[2::2]))).length)
# Along the mall the walks are scored to the street line.
mall_lines = []
by_street = defaultdict(list)
for r in ground:
    if r["category"] != "service" and "Washington Avenue" not in r["name"]:
        by_street[r["name"] or r["way"]].append(r["line"])
scored = [(r["line"], box(-352, 95, 312, 165)) for r in wash_roads]
near_shops = fronts.buffer(11, quad_segs=2)
scored += [(unary_union(lines), near_shops) for lines in by_street.values()]                # and so are storefront sidewalks
for line, where in scored:
    g = line.intersection(where)
    g = linemerge(g) if g.geom_type == "MultiLineString" else g
    for s in parts(g, "LineString"):
        if s.length > 5:
            mall_lines.append([round(v, 2) for q in s.simplify(.15).coords for v in q])
mall_lines.sort(key=len)

# Trees standing in paving get a square pit, lined up with the nearest kerb.
pits = []
hard_top = paved_all.difference(planters)
shapely.prepare(hard_top)
for i, (x, z, _) in enumerate(data["trees"]):
    x, z = moved.get(i, [x, z]) or (None, None)
    if x is None or not hard_top.contains(Point(x, z).buffer(.5)):
        continue
    e = edge_lines[edge_tree.nearest(Point(x, z))]
    s = e.project(Point(x, z))
    a, b = e.interpolate(max(0, s - 1)), e.interpolate(min(e.length, s + 1))
    pits.append([round(x, 2), round(z, 2), round(math.atan2(b.y - a.y, b.x - a.x), 2)])

# Design of the larger plazas: brick fields where the aerial is red, otherwise bays between brick bands.
borders, plaza_rows, plaza_cells = [], [], []
redness = np.where(lum > 70, (R_.astype("f4") - B_) / np.maximum(lum, 1), np.nan)
campus_core = unary_union([Polygon(b["footprint"]).buffer(25) for b in data["buildings"] if b.get("bldgNum")])
stall_tree = STRtree([Point(s[0], s[1]) for s in stalls])


def design(p):
    if p.intersection(campus_core).area < .7 * p.area or p.intersection(tar_apron).area > .1 * p.area:
        return 0
    if len(stall_tree.query(p, predicate="intersects")) > 4 or p.intersection(decks_wide).area > .15 * p.area:
        return 0
    x0, z0, x1, z1 = p.bounds
    xs, zs = np.meshgrid(np.arange(x0, x1, 1.0), np.arange(z0, z1, 1.0))
    ok = shapely.contains_xy(p, xs, zs)
    i, j = ((zs[ok] - IMG_Z0) * 2).astype(int).clip(0, lum.shape[0] - 1), ((xs[ok] - IMG_X0) * 2).astype(int).clip(0, lum.shape[1] - 1)
    # Only ground that is one plane: paving on banks and ramps is plain concrete.
    A = np.c_[np.ones(ok.sum()), xs[ok] - x0, zs[ok] - z0]
    y_ = np.nan_to_num(grids["ground"][i, j]).astype("f8")
    if len(y_) < 50 or np.std(y_ - A @ np.linalg.lstsq(A, y_, rcond=None)[0]) > .4:
        return 0
    v = redness[i, j][~tall[i, j]]
    v = v[np.isfinite(v)]
    red = float(np.median(v)) if len(v) > 30 else 0
    return 2 if red > .15 else 1 if p.area > 700 and p.buffer(-6).area > 90 else 0
for p in plazas:
    k = design(p) if p.area > 250 else 0
    if k:
        inner = p.simplify(.8).buffer(-.45, join_style=2)
        for q in parts(inner):
            if q.area > 200:
                borders += [[round(v, 2) for c in r.coords for v in c] for r in [q.exterior, *q.interiors] if r.length > 30]
        plaza_rows.append((k, p))
    a_ = round(grid_angle(p), 3)
    plaza_cells += [[a_, rings, k] if k else [a_, rings] for rings in tiles(p, .3, 1, 1)]
print("plaza designs", Counter(k for k, _ in plaza_rows), "borders", len(borders))
for k, p in sorted(plaza_rows, key=lambda q: -q[1].area)[:24]:
    print("  ", k, [round(v) for v in p.centroid.coords[0]], round(p.area))

# People cut the corner where two paths meet on a lawn: a trodden line across it.
trodden, meet = [], defaultdict(list)
for line, width in slabs:
    c = list(line.coords)
    for k in range(len(c)):
        for o in (k - 1, k + 1):
            if 0 <= o < len(c) and math.dist(c[k], c[o]) > .5:
                L = math.dist(c[k], c[o])
                meet[round(c[k][0], 1), round(c[k][1], 1)].append(((c[o][0] - c[k][0]) / L, (c[o][1] - c[k][1]) / L, L))
for (x, z), arms in meet.items():
    if len(arms) < 3 or not AREA.contains(Point(x, z)):
        continue
    arms.sort(key=lambda a: math.atan2(a[1], a[0]))
    for a, b in zip(arms, arms[1:] + arms[:1]):
        dot = a[0] * b[0] + a[1] * b[1]
        r = 3.2 + (abs(x * 7.3 + z * 3.1) % 1) * 2.4
        if -.45 < dot < .7 and min(a[2], b[2]) > r and (abs(x * 3.7 + z * 9.1 + dot * 5) % 1) < .55:
            p0, p1 = (x + a[0] * r, z + a[1] * r), (x + b[0] * r, z + b[1] * r)
            pull = (x + (a[0] + b[0]) * r * .27, z + (a[1] + b[1]) * r * .27)
            trodden.append([round(v, 2) for t in np.linspace(0, 1, 6) for v in
                            [(1 - t) ** 2 * p0[k] + 2 * t * (1 - t) * pull[k] + t * t * p1[k] for k in (0, 1)]])
print("trodden corners", len(trodden))

# Joints follow a path's curve: round the corners of its line, or they kink with it.
def rounded(row, cut=1.6):
    c = [(row[i], row[i + 1]) for i in range(1, len(row), 2)]
    out_ = [c[0]]
    for a, b, d in zip(c, c[1:], c[2:]):
        la, ld = math.dist(a, b), math.dist(b, d)
        if min(la, ld) < .2:
            continue
        u, v = min(cut, la * .45), min(cut, ld * .45)
        p, q = [b[k] + (a[k] - b[k]) * u / la for k in (0, 1)], [b[k] + (d[k] - b[k]) * v / ld for k in (0, 1)]
        bend = abs(math.atan2((b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]), (b[0] - a[0]) * (d[0] - b[0]) + (b[1] - a[1]) * (d[1] - b[1])))
        n_ = 1 if bend < .06 else min(6, 2 + int(bend / .25))
        out_ += [b] if n_ == 1 else [tuple((1 - t) ** 2 * p[k] + 2 * t * (1 - t) * b[k] + t * t * q[k] for k in (0, 1)) for t in np.linspace(0, 1, n_ + 1)]
    out_.append(c[-1])
    return [row[0], *[round(v, 2) for q in out_ for v in q]]
slab_out, core = [rounded(r) for r in slab_out], [rounded(r) for r in core]

aprons = [[0, rings] for rings in tiles(apron, .08, 2, .6)]
from clear_ways import KELLER_FLOOR, KELLER_RIM, PLAZA_ROAD, Ways

ways_ = Ways(data)                                         # no parked car stands across a driveway
out = {
    "plazas": plaza_cells,
    "borders": borders,
    "trodden": trodden,
    "surfaces": {
        "apron": [rings for _, rings in aprons],
        "tan": tiles(tan_u, .08, 2),
        "track": tiles(trackway.buffer(.25).intersection(guideway), .05, 2),
        "planter": tiles(planters, .05, 2),
        "tar": tiles(clean(tar_apron).difference(low.buffer(-.3)), .3, 1),
        "walk": tiles(walks.intersection(AREA), .06, 2),
        "bike": tiles(bikeways.intersection(AREA), .06, 2),
        "brick": tiles(bricks.intersection(AREA), .1, 2),
        "ballast": tiles(ballast, .1, 1),
        "soil": tiles(soils.intersection(AREA).difference(Polygon(PLAZA_ROAD)), .1, 1) + [[KELLER_RIM + KELLER_FLOOR[::-1]]],
        "flush": tiles(flush, .05, 2),
        "flushConcrete": tiles(flush_concrete, .05, 2),
        "asphalt": tiles(asphalt, .04, 2),
        "concrete": tiles(concrete_road, .04, 2),
        "deckKerb": tiles(decks_wide, .06, 2),
        "deck": tiles(deck_top, .05, 2),
        "deckConcrete": tiles(deck_slab, .05, 2),
    },
    "marks": {k: [[round(c, 2) for q in l for c in q] for l in v] for k, v in marks.items()},
    "lanes": lane_strips,
    "laneOffsets": lane_info,
    "symbols": symbols,
    "kerbs": kerbs,
    "ramps": ramps,
    "dropped": dropped,
    "pits": pits,
    "core": core,
    "mall": mall_lines,
    "drains": drains,
    "covers": covers,
    "slabs": slab_out,
    "rail": {"street": rail_out(rail_street, False, False), "sunk": rail_out(rail_street + rail_open + rail_freight, False, True),
             "deck": rail_deck, "open": rail_out(rail_open, False, False), "freight": rail_out(rail_freight, False, False)},
    "stalls": stalls,
    "parked": [c for c in stall_pos if not ways_.across(*c)],
    "curbside": [c for c in street_cars if not ways_.across(*c)],
    "movedTrees": moved,
    "tile": [MIN_X, MIN_Z, TILE, MAX_X, MAX_Z],
}
with open(ROOT + "/street_surfaces.json", "w") as f:
    json.dump(out, f, separators=(",", ":"))
pack_streets.write(out, ROOT + "/streets.bin.gz")
print({k: (len(v), len(json.dumps(v)) // 1024) for k, v in out["surfaces"].items()})
print({k: (len(v), len(json.dumps(v)) // 1024) for k, v in out.items()})
print({k: len(v) for k, v in marks.items()}, Counter(s[3] for s in symbols), Counter(r[4] for r in ramps))
print(os.path.getsize(ROOT + "/street_surfaces.json") // 1024, "KB")
