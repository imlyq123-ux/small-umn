"""Bridges, raised plazas and skyways measured from LiDAR and OpenStreetMap.

Writes bridges.json, read by bridges.js. Heights are scene y (metres above the Northrop Mall lawn).
  decks    outline rings plus a coarse height grid (cm) fitted to the LiDAR bridge-deck returns
  skyways  centre line, width, underside and roof heights read off the oblique LiDAR returns
  courts   split-level plaza edges, slab by slab (measured by hand from the LiDAR returns)
  stairs, walls, platforms, wires  from OpenStreetMap, stood on the terrain or on a deck
Needs: numpy scipy shapely pillow, lidar_cache/ and osm_cache/ (see fetch_lidar.py)
"""
import json
import math
import os

import numpy as np
import shapely
import shapely.affinity
from PIL import Image
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

ROOT = os.path.dirname(os.path.abspath(__file__))
X0, Z0 = -1360, -1090
with open(ROOT + "/terrain.json") as f:
    ZREF = json.load(f)["zref"]
with open(ROOT + "/campus_data.json") as f:
    campus = json.load(f)
tz = np.load(ROOT + "/lidar_cache/terrain.npz")
EARTH = tz["earth"] - ZREF                                 # 1 m, ground returns
DECK = tz["deck"] - ZREF                                   # 1 m, bridge-deck returns
gz = np.load(ROOT + "/lidar_cache/grids.npz")
TOP, GROUND, LOW = gz["top"] - ZREF, gz["ground"] - ZREF, gz["low"] - ZREF   # 0.5 m


def load(name):
    with open(f"{ROOT}/osm_cache/{name}.json") as f:
        d = json.load(f)
    return d if isinstance(d, list) else d["elements"]


def xy(n):
    return ((n["lon"] + 93.2325) * 111319.5 * math.cos(math.radians(44.9748)), -(n["lat"] - 44.9748) * 111132)


els = load("bridge")
nodes = {e["id"]: xy(e) for e in els if e["type"] == "node"}
ways = {e["id"]: e for e in els if e["type"] == "way"}


def pts(i):
    return [nodes[n] for n in ways[i]["nodes"] if n in nodes]


def ground(x, z):
    return GROUND[((np.asarray(z) - Z0) * 2).astype(int).clip(0, GROUND.shape[0] - 1),
                  ((np.asarray(x) - X0) * 2).astype(int).clip(0, GROUND.shape[1] - 1)]


footprints = [Polygon(b["footprint"], b.get("holes") or []).buffer(0) for b in campus["buildings"]
              if not b.get("minHeight")]
ftree = shapely.STRtree(footprints)
AREA = shapely.box(X0 + 2, Z0 + 2, 1488, 1088)

# --------------------------------------------------------------------------- decks


def fit_grid(poly, step, sample, reach=4):
    """Smooth height grid over a polygon. sample(X, Z) gives raw heights with NaN gaps, on 1 m cells."""
    x0, z0, x1, z1 = poly.bounds
    x0, z0 = math.floor(x0) - step, math.floor(z0) - step
    cols, rows = int((x1 - x0) // step) + 3, int((z1 - z0) // step) + 3
    X, Z = np.meshgrid(np.arange(x0, x0 + cols * step) + .5, np.arange(z0, z0 + rows * step) + .5)
    v = sample(X, Z)
    v[~shapely.contains_xy(poly.buffer(-.4), X, Z)] = np.nan
    ok = np.isfinite(v)
    if not ok.any():
        raise ValueError("no heights")
    # Fit local planes: extrapolates slopes past the edge, which plain smoothing would flatten.
    px, pz, pv = X[ok], Z[ok], v[ok]
    tree = cKDTree(np.c_[px, pz])
    gx, gz_ = np.meshgrid(x0 + np.arange(cols) * step, z0 + np.arange(rows) * step)
    out = np.zeros(gx.shape)
    q = np.c_[gx.ravel(), gz_.ravel()]
    dist, idx = tree.query(q, k=min(90 if reach < 6 else 400, len(px)))
    for k in range(len(q)):
        d, i = dist[k], idx[k]
        s = max(reach, d[0] * 1.2)
        w = np.exp(-(d / s) ** 2) + 1e-9
        A = np.c_[np.ones(len(i)), px[i] - q[k, 0], pz[i] - q[k, 1]]
        reg = np.diag([0, 2.0, 2.0])
        h = pv[i]
        for _ in range(2):
            c = np.linalg.solve(A.T @ (A * w[:, None]) + reg * w.sum() * .05, A.T @ (h * w))
            r = h - A @ c
            w = w * (abs(r) < max(.12, 2 * np.median(abs(r)))) + 1e-9
        out.ravel()[k] = np.clip(c[0], h.min() - .5, h.max() + .5)
    return {"x0": x0, "z0": z0, "step": step, "cols": cols, "rows": rows,
            "h": np.round(out * 100).astype(int).ravel().tolist()}


def by_deck(X, Z):
    v = DECK[(Z - Z0).astype(int).clip(0, DECK.shape[0] - 1), (X - X0).astype(int).clip(0, DECK.shape[1] - 1)].copy()
    return v


def by_top(lo, hi):
    def f(X, Z):
        i = ((Z - Z0) * 2).astype(int).clip(0, TOP.shape[0] - 1), ((X - X0) * 2).astype(int).clip(0, TOP.shape[1] - 1)
        v = by_deck(X, Z)
        for src in (LOW, TOP, GROUND):
            a = src[i]
            v = np.where(np.isfinite(v), v, np.where((a > lo) & (a < hi), a, np.nan))
        return v
    return f


def mask_poly(x0, z0, x1, z1, lo, hi, clear, cut=0):
    """Outline of a raised surface that OpenStreetMap does not have, from the height map."""
    sl = np.s_[int((z0 - Z0) * 2):int((z1 - Z0) * 2), int((x0 - X0) * 2):int((x1 - X0) * 2)]
    t, g = TOP[sl], GROUND[sl]
    m = (t > lo) & (t < hi) & (t - g > clear)
    m = nd.binary_opening(nd.binary_closing(m, iterations=3), iterations=3)
    m = nd.binary_dilation(m)
    cells = [shapely.box(x0 + c / 2, z0 + r / 2, x0 + c / 2 + .5, z0 + r / 2 + .5) for r, c in zip(*np.nonzero(m))]
    p = unary_union(cells).buffer(1.5).buffer(-3).buffer(1.5).simplify(1)
    near = [footprints[i] for i in ftree.query(p)]
    return p.difference(unary_union(near).buffer(.05)) if near else p


decks = []


def ring(r):
    return [[round(x, 2), round(z, 2)] for x, z in list(r.coords)[:-1]]


outlines = [Polygon(pts(i)).buffer(0) for i, e in ways.items() if e.get("tags", {}).get("man_made") == "bridge" and len(pts(i)) > 3]
taken = []


def reach_street(poly):
    """The surveyed deck runs on past the mapped outline until it meets the street; follow it there."""
    x0, z0, x1, z1 = poly.buffer(24).intersection(AREA).bounds
    r0, c0 = int(z0 - Z0), int(x0 - X0)
    m = np.isfinite(DECK[r0:int(z1 - Z0) + 1, c0:int(x1 - X0) + 1])
    m = nd.binary_closing(np.pad(m, 3), iterations=2)[3:-3, 3:-3]
    X, Z = np.meshgrid(np.arange(m.shape[1]) + c0 + X0 + .5, np.arange(m.shape[0]) + r0 + Z0 + .5)
    m &= shapely.contains_xy(poly.buffer(24), X, Z)
    lab, _ = nd.label(m)
    own = np.unique(lab[m & shapely.contains_xy(poly, X, Z)])
    m &= np.isin(lab, own[own > 0])
    grown = unary_union([shapely.box(x - .5, z - .5, x + .5, z + .5) for x, z in zip(X[m], Z[m])]).buffer(-1.5).buffer(1.5).simplify(.8)
    others = [o for o in outlines + taken if o.intersection(poly).area < .5 * min(o.area, poly.area)]
    extra = [g for g in shapely.get_parts(grown.difference(unary_union([poly, *others]))) if g.area > 8 and g.distance(poly) < .5]
    return unary_union([poly, *extra]).buffer(.6, join_style=2).buffer(-.6, join_style=2)


near_earth, earth_at = nd.distance_transform_edt(~np.isfinite(EARTH), return_indices=True)
deck_at = nd.distance_transform_edt(~np.isfinite(DECK), return_distances=False, return_indices=True)
EARTH_NEAR, DECK_NEAR = EARTH[tuple(earth_at)], DECK[tuple(deck_at)]


def apron(poly):
    """The joint strip between a deck and the street has no returns; cover it where the two are level."""
    p = poly.buffer(6)
    x0, z0, x1, z1 = p.intersection(AREA).bounds
    X, Z = np.meshgrid(np.arange(math.floor(x0), x1) + .5, np.arange(math.floor(z0), z1) + .5)
    i = (Z - Z0).astype(int).clip(0, EARTH.shape[0] - 1), (X - X0).astype(int).clip(0, EARTH.shape[1] - 1)
    m = shapely.contains_xy(p, X, Z) & ~shapely.contains_xy(poly, X, Z)
    m &= (abs(EARTH_NEAR[i] - DECK_NEAR[i]) < .7) & (near_earth[i] < 5)
    g = unary_union([shapely.box(x - .5, z - .5, x + .5, z + .5) for x, z in zip(X[m], Z[m])]).buffer(-1).buffer(1.6).simplify(.8)
    return unary_union([q for q in shapely.get_parts(g) if q.area > 15 and q.intersects(poly)] or [Polygon()]).difference(poly)


def tuck(grid, core):
    """Let the grid dip under the street beyond the deck proper."""
    for r in range(grid["rows"]):
        for c in range(grid["cols"]):
            x, z = grid["x0"] + c * grid["step"], grid["z0"] + r * grid["step"]
            d = core.distance(Point(x, z))
            if d < 1.2:
                continue
            i = min(max(int(z - Z0), 0), EARTH.shape[0] - 1), min(max(int(x - X0), 0), EARTH.shape[1] - 1)
            k = r * grid["cols"] + c
            if abs(EARTH_NEAR[i] * 100 - grid["h"][k]) < 90 and near_earth[i] < 5:
                grid["h"][k] = int(round((EARTH_NEAR[i] - .04 - .05 * min(d, 6)) * 100))


def land(grid):
    """Bring the ends of a footbridge level with the paths they join."""
    for r in range(grid["rows"]):
        for c in range(grid["cols"]):
            x, z = grid["x0"] + c * grid["step"], grid["z0"] + r * grid["step"]
            i, j = min(max(int(z - Z0), 0), EARTH.shape[0] - 1), min(max(int(x - X0), 0), EARTH.shape[1] - 1)
            k = r * grid["cols"] + c
            sl = np.s_[max(0, i - 9):i + 10, max(0, j - 9):j + 10]
            e = EARTH[sl]; m = np.isfinite(e) & (abs(e * 100 - grid["h"][k]) < 90)
            if not m.any():
                continue
            gz_, gx_ = np.nonzero(m); d = np.hypot(gx_ + sl[1].start + X0 + .5 - x, gz_ + sl[0].start + Z0 + .5 - z)
            near_ = d < d.min() + 1.5
            w = np.clip(1 - max(0, d.min() - 1) / 6, 0, 1)
            grid["h"][k] = int(round(grid["h"][k] * (1 - w) + w * (float(np.median(e[m][near_])) * 100 + 1)))


def add(name, kind, poly, step=3, sample=by_deck, reach=4, **opt):
    poly = poly.buffer(0).intersection(AREA)
    if sample is by_deck and opt["use"] == "road":
        before = poly.area
        poly = reach_street(poly).intersection(AREA)
        core = poly
        poly = unary_union([poly, apron(poly)]).buffer(.3, join_style=2).buffer(-.3, join_style=2).intersection(AREA)
        poly = unary_union([q for q in shapely.get_parts(poly) if q.intersection(core).area > 12])
        print("   grown by %d m2" % (poly.area - before), end="  ")
        taken.append(poly)
    for k, p in enumerate(q for q in shapely.get_parts(poly) if q.area > 12):
        p = p.simplify(.08)
        d = {"name": name, "kind": kind, "rings": [ring(p.exterior)] + [ring(h) for h in p.interiors if Polygon(h).area > 3],
             "grid": fit_grid(p, step, sample, reach), **opt}
        if sample is by_deck and opt["use"] == "road":
            tuck(d["grid"], core)
        if kind == "foot":
            land(d["grid"])
        decks.append(d)
        h = np.array(d["grid"]["h"]) / 100
        print("%-26s %-10s area %6d  y %.1f..%.1f  verts %d" % (name + ("" if not k else f" {k}"), kind, p.area, h.min(), h.max(),
                                                                len(d["rings"][0])))


P = lambda i: Polygon(pts(i)).buffer(0)
L = lambda i, a, b=None: LineString(pts(i)).buffer(a, cap_style=2, join_style=2) if b is None else \
    unary_union([LineString(pts(i)).buffer(a, cap_style=2, single_sided=True), LineString(pts(i)).buffer(-b, cap_style=2, single_sided=True)])

# Washington Avenue Bridge: upper deck with the plazas at both ends, then the road level below it.
A, B = np.array([-786.55, 243.93]), np.array([-384.7, 144.78])     # centre line of the covered walkway
u = (B - A) / np.hypot(*(B - A))
n = np.array([-u[1], u[0]])
WL = float(np.hypot(*(B - A)))


def upper_y(X, Z):
    """The upper deck, leaving out what the walkway's roof hides."""
    v = by_top(-4.6, -.2)(X, Z)
    along_, across = (X - A[0]) * u[0] + (Z - A[1]) * u[1], (X - A[0]) * n[0] + (Z - A[1]) * n[1]
    v[(along_ > .5) & (along_ < 416) & (abs(across) < 7)] = np.nan
    return v


wash_east = mask_poly(-374, 14, -326, 128, -2.5, -.3, 1.0)
# South edge of West Bank Plaza: s runs east along it, t south from it. Measured in the point cloud: the paving
# goes on to t = 1.75, then steps between cheek walls lead down to the lower square, a metre below, with two
# ramps and the stairwell of the underpass among them.
edge = lambda s, t: (round(-841.3 + .97484 * s + .22293 * t, 2), round(276.8 - .22293 * s + .97484 * t, 2))
quad = lambda s0, t0, s1, t1: Polygon([edge(s0, t0), edge(s1, t0), edge(s1, t1), edge(s0, t1)])
upper = unary_union([P(139902429), P(708074326), wash_east.buffer(.3), quad(.1, -1, 52.6, 1.75)]).buffer(.4).buffer(-.4)
upper = upper.difference(quad(16.8, .4, 24, 3))
add("Washington Avenue Bridge", "wash", upper, 3, upper_y, 9, use="walk")
# Starts and ends a little inside the banks, where road and land are level, so routes step onto it.
low_ring = [A + u * -.9 + n * -11.4, A + u * 330 + n * -11.4, A + u * 428 + n * -15.4, A + u * 428 + n * 12, A + u * -.9 + n * 11.4]
low = Polygon(low_ring)
low_y = lambda s: np.interp(s, [0, 26, 80, 180, 300, 380, 429], [-9.8, -9.7, -9.45, -9.0, -8.35, -7.95, -7.4])
add("Washington Avenue Bridge road", "washroad", low, 4, lambda X, Z: low_y((X - A[0]) * u[0] + (Z - A[1]) * u[1]), use="road")

add("10th Avenue Bridge", "arch", unary_union([P(707118011), L(1505119958, 9)]).buffer(.5).buffer(-.5), 4, use="road")
add("I-35W Saint Anthony Falls Bridge", "box", P(707118010), 5, use="road")
add("Northern Pacific Bridge No. 9", "truss", P(1547279976), 3, use="walk")
add("Dartmouth Bridge", "girder", P(707118012), 5, use="road")
add("19th Avenue South", "over", P(404395761), 3, use="road", fence=2.5)
add("Cedar Avenue South", "over", P(404395762), 3, use="road", fence=1.1)
add("University Avenue over I-35W", "over", P(902051609), 3, use="road", fence=1.1)
add("4th Street over I-35W", "over", P(902051610), 3, use="road", fence=1.1)
add("Cedar Avenue over I-94", "over", P(902051608), 3, use="road", fence=2.4)
add("University Avenue and 14th", "over", P(1486939500), 3, use="road", fence=1.1)
add("4th Street and 15th Avenue", "over", P(1547291739), 3, use="road", fence=1.1)
fifth = unary_union([L(158467068, 7), L(1173199051, 1.3), L(1173199053, 1.5)])
add("5th Street", "over", fifth.buffer(4).buffer(-4), 3, use="road", fence=1.1)
erp = unary_union([L(24111254, 4.5), L(35090926, 2.6), L(1227808613, 1.2)])
add("East River Parkway", "over", erp.buffer(5).buffer(-5), 3, use="road", fence=1.1)
add("27th Avenue", "over", unary_union([L(63514692, 3), L(233194292, 1.8), L(233194293, 1.8)]).buffer(6).buffer(-6), 3, use="road", fence=1.1)
for i, a, b in ((46819251, 3.6, 6), (154078714, 3, 6), (46818442, 4, 5)):
    add("I-94 ramp", "over", L(i, (a + b) / 2), 3, use="road", fence=.9)
add("Rail bridge over Como", "over", P(1540053498), 3, use="rail", fence=1.1)

# Footbridges. The two curved ones carry the mall across Washington Avenue.
add("Washington Avenue footbridge", "foot", L(22915331, 1.9), 2, use="walk")
add("Washington Avenue footbridge", "foot", L(129357626, 1.8), 2, use="walk")
# Its south end does not reach the ground: a short flight leads down to a landing, from where stairs go on to
# the Coffman lawn and to the street. OpenStreetMap has only a stub of this; measured in the point cloud.
d = decks[-1]["grid"]
for k in range(len(d["h"])):    # the railings pulled the end of the deck up
    x, z = d["x0"] + k % d["cols"] * d["step"], d["z0"] + k // d["cols"] * d["step"]
    along = ((x + 187) * -.625 + (z - 142) * .78)
    if along > -3 and z > 137:
        d["h"][k] = round(100 * float(np.interp(along, [-3, 0, 3.2], [3.25, 2.6, 1.97])))
add("Coffman footbridge landing", "terrace", Polygon([
    (-198.3, 145.4), (-190.9, 145.4), (-189.2, 146.9), (-191.9, 150.2), (-192.1, 153.6), (-198.3, 153.6)]), 2,
    lambda X, Z: 1.17 - .02 * (Z - 146), 9, use="walk")
# The walled terrace north of West Bank Plaza, 4 to 5 m above the lawn; stairs wind down from its corner.
# Outline and heights from the point cloud. corner(s, t): along the stairs, across them.
corner = lambda s, t: (round(-797.2 + .7278 * s + .6858 * t, 2), round(214.2 - .6858 * s + .7278 * t, 2))
terrace_ring = [(-847, 222.35), (-840.9, 222.35), (-830.87, 222.85), (-830.87, 224), (-815.8, 224), (-815.7, 222.65), (-807.55, 222.65), (-802.7, 221.5), corner(-9, 2.1), corner(2, 2.1),
                corner(2, -.3), corner(-.9, -.3), (-800.8, 210.5), (-805.4, 206.1), (-813.7, 205.7), (-818.3, 211.1), (-827.9, 211.3), (-827.9, 203.6), (-832, 199.1),
                (-836.5, 199), (-836.5, 195.6), (-844.3, 195.5), (-844.3, 190), (-846.4, 188.5), (-849.5, 183.5), (-851, 179.5), (-866, 180), (-868.5, 183),
                (-840.6, 210.5)]
add("West Bank terrace", "terrace", Polygon(terrace_ring).buffer(0).difference(unary_union([b for b in footprints if b.distance(Point(-830, 205)) < 40 and b.area > 400]).buffer(.02)),
    3, lambda X, Z: np.full(X.shape, -3.51), 9, use="walk", parapet=1)
add("Bruininks Hall walk", "terrace", Polygon([(-400.3, 73.8), (-400.5, 86), (-400.3, 93), (-399.5, 98.9), (-402.6, 100.2), (-402.8, 112.5), (-384, 112.5), (-384, 104), (-392, 73.8)]).difference(
    unary_union([b for b in footprints if b.distance(Point(-390, 90)) < 8]).buffer(.02)), 2, lambda X, Z: np.full(X.shape, -6.38), 9, use="walk", parapet=2)
add("Bruininks Hall stair head", "terrace", Polygon([(-397.7, 58.2), (-394.6, 57.6), (-394.9, 63), (-397.8, 63)]), 2, lambda X, Z: np.full(X.shape, -1.46), 9, use="walk")
add("West Bank terrace landing", "terrace", Polygon([corner(7.1, -.4), corner(9.75, -.4), corner(9.75, 4.9), corner(7.1, 4.9)]), 2, lambda X, Z: np.full(X.shape, -6.09), 9, use="walk")
add("West Bank Plaza ramp", "terrace", quad(36.8, 1.75, 40.5, 8.6), 2,
    lambda X, Z: np.interp((X + 841.3) * .22293 + (Z - 276.8) * .97484, [1.75, 8.6], [-4.05, -4.98]), 9, use="walk")
add("West Bank Plaza ramp", "terrace", Polygon([(-794, 267.6), (-791, 266.95), (-791, 290.5), (-794, 290.5)]), 2, lambda X, Z: -3.98 - .0486 * (Z - 268), 9, use="walk")
add("West Bank underpass landing", "foot", quad(16.9, -1.4, 23.9, 1.05), 2, lambda X, Z: np.full(X.shape, -6.85), 9, use="walk")
add("Gopher Way footbridge", "foot", LineString([(-764.55, 249.9), (-762.8, 268)]).buffer(1.9, cap_style=2), 2,
    lambda X, Z: np.interp(Z, [250, 252, 254, 256, 258, 260, 262, 264, 266], [-3.52, -3.7, -3.94, -4.11, -4.27, -4.47, -4.66, -4.88, -4.96]), 9, use="walk")
add("Rarig footbridge", "foot", L(29079846, 1.9), 2, use="walk")
add("27th Avenue footbridge", "foot", L(79273985, 1.4), 2, by_top(-1.2, .8), use="walk", fence=2.4)
add("Weisman ramp bridge", "foot", unary_union([P(1579871888), shapely.affinity.translate(P(1579871888), .75, .2)]).convex_hull,   # on to the wall it springs from
    2, by_top(-1.6, .4), use="walk")
add("Anderson Hall promenade", "plaza", mask_poly(-800, 266.3, -745, 366, -5.4, -4.4, 1.2).buffer(.1), 3, by_top(-5.4, -4.4), use="walk")
# Walled terraces: outlines traced from the height map and the aerial, floors measured.
add("Coffman Fountain Terrace", "terrace", Polygon([
    (-241, 223.2), (-210.7, 223.2), (-210.7, 237), (-214.6, 237), (-214.6, 244.4), (-210.4, 244.4), (-210.4, 242.8), (-202.4, 242.8), (-202.4, 247),
    (-211, 247), (-211, 250.2), (-216, 250.2), (-216, 246.8), (-233, 246.8), (-233, 250.2), (-240.6, 250.2), (-240.6, 247), (-248.6, 247),
    (-248.6, 242.8), (-241, 242.8), (-241, 244.6), (-236.8, 244.6), (-236.8, 237.4), (-241, 237.4)]), 3, by_top(-.35, .45), 9, use="walk")
add("Crucible terrace", "terrace", Polygon([
    (-2.2, 90.8), (7.6, 90.8), (7.6, 95.4), (15.2, 95.4), (12.8, 105), (6.2, 105), (6.2, 112.2), (-2.2, 112.2), (-2.2, 103.4), (4.8, 103.4),
    (4.8, 97.3), (-2.2, 97.3)]), 2, by_top(1.2, 1.85), 9, use="walk")
for i, y in ((183938409, -31.2), (183938412, -31.2)):
    add("Riverside boardwalk", "board", L(i, 1.4), 3, lambda X, Z, y=y: np.full(X.shape, y), use="walk")

all_decks = [(Polygon(d["rings"][0], d["rings"][1:]), d) for d in decks]


def deck_y(d, x, z):
    g = d["grid"]
    fx, fz = (x - g["x0"]) / g["step"], (z - g["z0"]) / g["step"]
    c, r = min(max(int(fx), 0), g["cols"] - 2), min(max(int(fz), 0), g["rows"] - 2)
    fx, fz, h, k = fx - c, fz - r, g["h"], r * g["cols"] + c
    return (h[k] * (1 - fx) * (1 - fz) + h[k + 1] * fx * (1 - fz) + h[k + g["cols"]] * (1 - fx) * fz + h[k + g["cols"] + 1] * fx * fz) / 100


# --------------------------------------------------------------------------- what holds the decks up

low_ways = [LineString(r["points"]).buffer(r.get("maxHalfWidth") or 1.5) for r in campus["roads"] if not r["bridge"] and len(r["points"]) > 1
            and r["category"] != "path"] + [LineString(r["points"]).buffer(2.6) for r in campus["rail"] if not r["bridge"] and len(r["points"]) > 1]
low_all = unary_union(low_ways).buffer(1)


def centreline(poly, way, step=4, reach=60):
    """Middle and half width of a deck, square to a line that runs along it."""
    line, out = LineString(way), []
    for s in np.arange(0, line.length + .01, step):
        a, b = np.array(line.interpolate(max(0, s - 8)).coords[0]), np.array(line.interpolate(min(line.length, s + 8)).coords[0])
        c = np.array(line.interpolate(s).coords[0])
        d = (b - a) / np.hypot(*(b - a))
        m = np.array([-d[1], d[0]])
        cut = LineString([c - m * reach, c + m * reach]).intersection(poly)
        q = [g for g in shapely.get_parts(cut) if g.length > 2]
        if not q:
            continue
        g = min(q, key=lambda g: g.distance(Point(*c)))
        (x0, z0), (x1, z1) = g.coords[0], g.coords[-1]
        out.append([round((x0 + x1) / 2, 2), round((z0 + z1) / 2, 2), round(g.length / 2, 2)])
    return out


def find(name):
    return next(d for d in decks if d["name"] == name)


for name, chain in (("10th Avenue Bridge", (22911119,)), ("I-35W Saint Anthony Falls Bridge", None), ("Northern Pacific Bridge No. 9", (107701356,)),
                    ("Dartmouth Bridge", (995557655, 995557654, 991966011))):
    d = find(name)
    poly = Polygon(d["rings"][0]).buffer(0)
    if chain:
        way = [p for i in (chain if name[0] != "D" else reversed(chain)) for p in (pts(i) if name[0] != "D" else pts(i)[::-1])]
        way = [p for k, p in enumerate(way) if not k or math.dist(p, way[k - 1]) > .5]
    else:
        way = [(-905, -720), (-945, -590), (-1050, -289)]
    d["axis"] = centreline(poly, way)
    if d["kind"] == "arch":       # parapets and lamp posts left bumps along both sidewalks: the deck is as level across as its middle
        g, mid = d["grid"], np.array(d["axis"])
        s_ = np.r_[0, np.cumsum(np.hypot(*np.diff(mid[:, :2], axis=0).T))]
        line = LineString(mid[:, :2])
        gx, gz_ = np.meshgrid(g["x0"] + np.arange(g["cols"]) * g["step"], g["z0"] + np.arange(g["rows"]) * g["step"])
        pts_ = shapely.points(gx.ravel(), gz_.ravel()); at_, off = shapely.line_locate_point(line, pts_), shapely.distance(line, pts_)
        h_ = np.array(g["h"], float); core = off < 4.5
        grade = np.array([np.median(h_[core & (abs(at_ - v) < 6)]) if (core & (abs(at_ - v) < 6)).any() else np.nan for v in s_])
        ok = np.isfinite(grade); grade = nd.gaussian_filter1d(np.interp(s_, s_[ok], grade[ok]), 1.5)
        near_ = (off < 18) & (at_ > 1) & (at_ < line.length - 1)
        ease = np.clip(np.minimum(at_, line.length - at_) / 12, 0, 1)
        d["grid"]["h"] = np.where(near_, h_ + (np.interp(at_, s_, grade) - h_) * ease, h_).round().astype(int).tolist()
        print("levelled", d["name"], "moved p50 %.0f p99 %.0f cm" % tuple(np.percentile(abs(np.interp(at_, s_, grade) - h_)[near_], [50, 99])))


def spans(d, axis, spacing):
    """Straight crossings: girder lines along the crossing and column bents that miss the road below."""
    p = Polygon(d["rings"][0])
    a = np.array(axis, float) / np.hypot(*axis)
    m = np.array([-a[1], a[0]])
    q = np.array(d["rings"][0])
    s, t = q @ a, q @ m
    cut = lambda o, v, lo, hi, inset: [g for g in shapely.get_parts(LineString([o + v * lo, o + v * hi]).intersection(p.buffer(-inset))) if g.length > 3]
    enc = lambda g: [round(v, 2) for v in (*g.coords[0], *g.coords[-1])]
    k = max(2, round((t.max() - t.min() - 1.6) / 2.7))
    d["girders"] = [enc(g) for v in np.linspace(t.min() + .7, t.max() - .7, k + 1) for g in cut(m * v, a, s.min(), s.max(), .5)]
    length = s.max() - s.min()
    count = max(1, round(length / spacing))
    bents = []
    low_near = low_all.intersection(p.buffer(2))
    for i in range(1, count):
        want = s.min() + length * i / count
        best = min((v for v in np.arange(want - 7, want + 7.1, .5)),
                   key=lambda v: LineString([a * v + m * t.min(), a * v + m * t.max()]).intersection(p).intersection(low_near).length + abs(v - want) * .4)
        bents += [enc(g) for g in cut(a * best, m, t.min(), t.max(), 1)]
    d["bents"] = bents


def along(i):
    q = pts(i)
    return np.subtract(q[-1], q[0])


for name, way, spacing in (("19th Avenue South", 29123943, 24), ("Cedar Avenue South", 40514419, 24), ("University Avenue over I-35W", 22911121, 28),
                           ("4th Street over I-35W", 22911123, 28), ("Cedar Avenue over I-94", 902051608, 26), ("University Avenue and 14th", 24102528, 22),
                           ("4th Street and 15th Avenue", 24102541, 18), ("5th Street", 1173199051, 24), ("East River Parkway", 24111254, 26),
                           ("27th Avenue", 63514692, 26), ("Rail bridge over Como", 1540053502, 14)):
    if way == 902051608:
        spans(find(name), (106.0, 20.0), spacing)
    else:
        spans(find(name), along(way), spacing)
for d in decks:
    if d["name"] == "I-94 ramp":
        q = np.array(d["rings"][0])
        w = np.linalg.svd(q - q.mean(0), full_matrices=False)[2][0]
        spans(d, w, 26)

def columns(d, gap):
    """Column positions on a grid under a raised plaza, clear of roads, tracks and buildings."""
    p = Polygon(d["rings"][0], d["rings"][1:]).buffer(-1.1)
    keep = low_all.buffer(.6)
    out = []
    x0, z0, x1, z1 = p.bounds
    for x in np.arange(x0, x1, 2):
        for z in np.arange(z0, z1, 2):
            q = Point(x, z)
            along_bridge = (x - A[0]) * u[0] + (z - A[1]) * u[1]
            if not p.contains(q) or keep.contains(q) or (d["kind"] == "wash" and -4 < along_bridge < 416 and abs((x - A[0]) * n[0] + (z - A[1]) * n[1]) < 24):
                continue
            if deck_y(d, x, z) - ground(x, z) < 2.6 or any(math.dist((x, z), o) < gap for o in out):
                continue
            if any(footprints[i].distance(q) < .8 for i in ftree.query(q.buffer(1))):
                continue
            out.append([round(float(x), 1), round(float(z), 1)])
    d["posts"] = out
    print(d["name"], len(out), "columns")


for d in decks:
    if d["kind"] in ("wash", "plaza", "foot"):
        columns(d, 9 if d["kind"] != "foot" else 12)

# --------------------------------------------------------------------------- skyways
# name, start x z, end x z, near and far side offsets from that line, underside at start and end,
# roof at start and end (above local ground), floors, look. Read off the LiDAR sections.
SKY = [
    ("Washington Avenue Ramp skyway", 158.5, 60, 193.5, 45, -1.1, 2.6, 6.9, 4.9, 10.5, 10.5, 1, "steel"),
    ("Hasselmo Hall–Jackson Hall skyway", -116.5, 194, -90.5, 201, -1.8, 2.6, 6.9, 7.1, 14.8, 14.8, 1, "vault"),
    ("Jackson Hall–MCB link", -61, 205.5, -36.5, 205.5, -4.4, 6.8, 3.9, 3.9, 14.5, 14.5, 3, "brick"),
    ("MCB–Moos Tower link", 26.4, 185, 49, 185, -8.6, 8.7, 3.9, 3.9, 12.3, 12.3, 2, "glass"),
    ("Kolthoff–Smith link", -301.5, 63.6, -301.5, 86.6, -9, 9, 0, 0, 21.8, 21.8, 5, "brick"),
    ("Mayo–Phillips-Wangensteen skyway", 30.5, 291, 51, 291, -1.4, 3.9, 7.2, 7.2, 12.2, 12.2, 1, "barrel"),
    ("Phillips-Wangensteen–HSEC link", 113, 289, 125.2, 289, -6.4, 8.3, 4.6, 4.6, 13.2, 13.2, 2, "glass"),
    ("Mechanical Engineering–Keller link", -26.6, -15.4, -26.7, -9, -1.6, 1.6, 5.5, 5.5, 9.7, 9.7, 1, "glass"),
    ("Mechanical Engineering–Lind link", -82, -20.6, -82, -2.6, -6, 6, 5.9, 5.9, 14.1, 14.1, 2, "brick"),
    ("Akerman–Shepherd skyway", 12, -105, 12, -88.3, -4, 3.1, 4.5, 4.5, 9.1, 9.1, 1, "metal"),
    ("Cooke Hall–Recreation Center skyway", 186.6, -133.2, 196.6, -127.6, -2.2, .6, 7.2, 7.2, 11, 11, 1, "steel"),
    ("Wallin–Microbiology skyway", 683.5, -405.8, 717, -386.5, -1.8, 2.4, 5.3, 5.3, 10.3, 10.3, 1, "glass"),
    ("West Bank Skyway", -854, 223.4, -854, 292.4, -7.6, 3.6, 5.6, 5.6, 10.8, 10.8, 1, "brick"),
    ("Humphrey–Heller link", -905, 354, -900.6, 354, -1.2, 1.6, 4.9, 4.9, 12.6, 12.6, 2, "glass"),
    ("Heller–Blegen skyway", -873.2, 355, -864.6, 355, -.8, 1.8, 3.4, 3.4, 13.7, 13.7, 3, "glass"),
    ("Blegen–Social Sciences skyway", -841.6, 358, -830.4, 358, -.9, 1.7, 3.4, 3.4, 13.7, 13.7, 3, "glass"),
    ("19th Avenue Ramp–Carlson skyway", -1050, 438.5, -1019.5, 438.5, -1.8, 2.3, 5.1, 5.1, 11, 11, 1, "glass"),
    ("Carlson–Hanson skyway", -950, 518.4, -950, 551, -4, .4, 5.1, 5.1, 15.2, 15.2, 2, "glass"),
    ("Regis Center skyway", -801.5, 612.8, -777.5, 599.2, -.3, 3.7, 5.1, 5.1, 9.7, 9.7, 1, "brick"),
    ("Oren Gateway–Lindell skyway", -716.8, 857.5, -721.5, 872, -2, 2, 4.8, 4.8, 9.1, 9.1, 1, "glass"),
    ("Lindell–Memorial skyway", -703.5, 899.5, -719, 920, -1.9, 1.9, 4.6, 4.6, 8.7, 8.7, 1, "glass"),
    ("Lindell–Sverdrup skyway", -719.8, 918.5, -719.8, 933, -1.9, 1.9, 4.6, 4.6, 8.7, 8.7, 1, "glass"),
    ("Memorial–Anderson Music skyway", -684.5, 951, -640.5, 951, -1.2, 2.1, 6.9, 5.2, 10.8, 8.8, 1, "truss"),
    ("Hagfors–Lindell skyway", -816.5, 887, -764.5, 887, -1, 3.8, 5.2, 5.2, 9.8, 9.8, 1, "truss"),
    ("Fairview skyway", -580, 748.5, -529, 748.5, -2, 2.5, 5.6, 5.6, 10.6, 10.1, 1, "metal"),
    ("Fairview ramp skyway", -470, 857, -448.5, 857, -1, 1.9, 5.8, 5.8, 9.4, 9.4, 1, "metal"),
    ("Fairview east skyway", -307, 763, -266, 767.5, -.8, 3.5, 4.6, 4.6, 8, 8, 1, "metal"),
    ("Dinkytown skyway", 28, -774, 17, -759, -3.6, .6, 4.4, 4.4, 7, 7, 1, "metal"),
    ("Translational Research link", 588, -446.5, 647, -434, -1.2, 3.3, 5.2, 5.2, 9.9, 9.9, 1, "glass"),
    ("Hasselmo Hall–Mayo link", -121, 287, -90.5, 287, -4, 5, 7, 7, 11.2, 11.2, 1, "brick"),
    ("Church Street skyway", -114, 348.2, -79.5, 350.2, -1.4, 2.2, 6.4, 6.4, 10.4, 10.4, 1, "metal"),
]
# Columns seen in the sections, as metres from the start.
POSTS = {"Washington Avenue Ramp skyway": [3, 34.5], "Hasselmo Hall–Jackson Hall skyway": [20], "West Bank Skyway": [3, 36.5],
         "Memorial–Anderson Music skyway": [4.5, 38], "Hagfors–Lindell skyway": [10, 45], "Fairview skyway": [9, 50], "Translational Research link": [40],
         "Fairview east skyway": [17], "Church Street skyway": [11, 24], "Wallin–Microbiology skyway": [19]}
skyways = []
for name, ax, az, bx, bz, lo, hi, b0, b1, r0, r1, floors, look in SKY:
    a, b = np.array([ax, az]), np.array([bx, bz])
    d = (b - a) / np.hypot(*(b - a))
    nn = np.array([-d[1], d[0]])
    mid = (lo + hi) / 2
    a, b = a + nn * mid, b + nn * mid
    g = float(ground(*((a + b) / 2)))
    # Run the ends into the walls they meet, so no gap shows.
    body = LineString([a - d * 6, b + d * 6])
    near = [footprints[i] for i in ftree.query(body)]
    inside = [bool(near) and unary_union(near).buffer(.3).contains(Point(*p)) for p in (a, b)]
    skyways.append({"name": name, "a": [round(v, 2) for v in a.tolist()], "b": [round(v, 2) for v in b.tolist()],
                    "w": round(hi - lo, 2), "base": [round(g + b0, 2), round(g + b1, 2)], "roof": [round(g + r0, 2), round(g + r1, 2)],
                    "floors": floors, "look": look, "posts": POSTS.get(name, [])})
    print("%-38s L %5.1f w %4.1f ground %6.1f  ends in buildings %s" % (name, np.hypot(*(b - a)), hi - lo, g, inside))

# --------------------------------------------------------------------------- light rail


def chain(lines, start):
    """Follow track pieces end to start."""
    out, rest = [], [list(map(tuple, q)) for q in lines]
    end = start
    while True:
        nxt = [q for q in rest if math.dist(q[0], end) < .6]
        if not nxt:
            return out
        q = max(nxt, key=lambda q: LineString(q).length)
        rest.remove(q)
        out += q if not out else q[1:]
        end = q[-1]


green = [r["points"] for r in campus["rail"] if "Green Line" in (r["name"] or "")]
east = chain(green, min((q[0] for q in green), key=lambda p: p[0]))
west = chain(green, max((q[0] for q in green), key=lambda p: p[0]))[::-1]
print("tracks", [(tuple(round(v) for v in t[0]), tuple(round(v) for v in t[-1]), round(LineString(t).length)) for t in (east, west)])


def resample(q, step):
    line = LineString(q)
    n = max(1, round(line.length / step))
    return [[round(v, 2) for v in line.interpolate(i / n, normalized=True).coords[0]] for i in range(n + 1)]


# Masts: narrow tall returns between or beside the tracks. Gaps longer than a span get an even share.
le, lw = LineString(east), LineString(west)
bridge_zone = Polygon(decks[0]["rings"][0]).union(low).buffer(4)
over = unary_union([Polygon(d["rings"][0]) for d in decks if d["kind"] == "over"]).buffer(1.5)
found = []
for s in np.arange(0, le.length, 1.0):
    x, z = le.interpolate(s).coords[0]
    q = lw.interpolate(lw.project(Point(x, z))).coords[0]
    r = np.linspace(0, 1, 13)
    X, Z = x + (q[0] - x) * r, z + (q[1] - z) * r
    i = ((Z - Z0) * 2).astype(int).clip(0, TOP.shape[0] - 1), ((X - X0) * 2).astype(int).clip(0, TOP.shape[1] - 1)
    c = TOP[i] - GROUND[i]
    found.append((s, float(np.nanmax(np.where((c > 7) & (c < 9.2), c, 0)) if np.isfinite(c).any() else 0)))
masts = []
for s, v in found:
    if v and (not masts or s - masts[-1] > 14):
        masts.append(s)
full = [6.0]
for s in masts + [le.length - 4]:
    gap = s - full[-1]
    if gap > 34:
        k = round(gap / 24)
        full += [full[-1] + gap * (i + 1) / k for i in range(k - 1)]
    if s - full[-1] > 10:
        full.append(s)
mast_rows = []
for s in full:
    x, z = le.interpolate(s).coords[0]
    q = lw.interpolate(lw.project(Point(x, z))).coords[0]
    if bridge_zone.contains(Point(x, z)) or over.contains(Point(x, z)):
        continue
    mast_rows.append([round(v, 2) for v in (x, z, q[0], q[1])])
print("masts seen", len(masts), "used", len(mast_rows))
NAMES = {164658710: "west", 164658174: "east", 169511968: "stadium", 169511969: "stadium", 171168286: ""}
ROOFS = (726114933, 726114934, 726114935, 726114936, 726114937, 726114938, 726114939, 726114940, 726114941)
platforms = [{"name": NAMES[i], "ring": [[round(v, 2) for v in p] for p in pts(i)[:-1]]} for i in NAMES]
canopies = []


NAIP = np.asarray(Image.open(ROOT + "/lidar_cache/naip.png"))


def canopy(poly):
    x0, z0, x1, z1 = poly.bounds
    X, Z = np.meshgrid(np.arange(x0, x1, .5), np.arange(z0, z1, .5))
    m = shapely.contains_xy(poly.buffer(-.3), X, Z)
    i = ((Z[m] - Z0) * 2).astype(int), ((X[m] - X0) * 2).astype(int)
    v = TOP[i]
    g = float(np.median(GROUND[i]))
    v = v[np.isfinite(v) & (v > g + 2.4) & (v < g + 8)]
    r = np.array(poly.minimum_rotated_rectangle.exterior.coords)[:4]
    if math.dist(r[0], r[1]) < math.dist(r[1], r[2]):
        r = np.roll(r, -1, axis=0)
    lo, hi = np.percentile(v, [8, 95])
    j = ((Z[m] - Z0) * 2).astype(int), ((X[m] - X0) * 2).astype(int)
    colour = "#%02x%02x%02x" % tuple(np.median(NAIP[j], axis=0).astype(int)[:3])
    canopies.append({"colour": colour, "rect": np.round(r, 2).tolist(), "eave": round(float(lo), 2), "peak": round(float(hi), 2), "ground": round(g, 2)})
    print(colour, "canopy %d,%d  %.1f x %.1f  eave +%.1f peak +%.1f" % (*poly.centroid.coords[0], math.dist(r[0], r[1]), math.dist(r[1], r[2]), lo - g, hi - g))


for i in ROOFS:
    canopy(P(i))
for q in ([(-1104.6, 325.5), (-1093.3, 322.4), (-1091.5, 329.2), (-1102.8, 332.3)], [(-1088, 320.8), (-1066, 314.6), (-1063.9, 321.8), (-1086, 328)]):
    if not any(footprints[i].intersection(Polygon(q)).area > 10 for i in ftree.query(Polygon(q))):
        canopy(Polygon(q))

# --------------------------------------------------------------------------- stairs, walls and fences


def level(x, z, other=None):
    """Ground here, or the deck if the point touches one (and the other end is not already on it)."""
    v = EARTH[int(z - Z0) - 1:int(z - Z0) + 1, int(x - X0) - 1:int(x - X0) + 1]
    best = float(np.nanmedian(v)) if np.isfinite(v).any() else float(ground(x, z))
    for p, d in all_decks:
        if d["use"] == "walk" and p.distance(Point(x, z)) < 1.2:
            y = deck_y(d, x, z)
            if y > best + 1:
                return y
    return best


# Flights whose extent the raw returns show better than the map does: way → line, heights, width.
SURVEYED = {129357623: ([(-188.75, 144.25), (-190.55, 146.55)], (1.97, 1.2), 3.4), 140349852: ([(-198.25, 147.1), (-205, 147.1)], (1.14, -1.76), 3.4),
            29146070: ([(-254.6, -101.35), (-254.6, -106.0)], (.94, 2.69), 5.4), 29146276: ([(-197.05, -101.35), (-197.05, -106.0)], (.93, 2.66), 5.4)}
MEASURED = {997518631, 133145547, 133145549, 139902409, 1579871895, 139902414, 139902418, 164659307, 1425384956, 1425384957}      # West Bank Plaza, below
stairs = []
for i, e in ways.items():
    if i in MEASURED:
        continue
    t = e.get("tags", {})
    if t.get("highway") != "steps" or t.get("indoor") == "yes" or t.get("tunnel") == "yes" or t.get("location") == "underground":
        continue
    q = pts(i)
    if len(q) < 2 or not AREA.contains(LineString(q)):
        continue
    line = LineString(q)
    # Look a little past each end, so the reading is off the flight itself.
    past = lambda p, o: (p[0] + (p[0] - o[0]) / (math.dist(p, o) or 1) * .7, p[1] + (p[1] - o[1]) / (math.dist(p, o) or 1) * .7)
    a, b = level(*past(q[0], q[1])), level(*past(q[-1], q[-2]))
    # Heights along the way, for flights with landings.
    w = float(t.get("width", 0) or 0)
    if not w:
        # Measure how wide the slope is: the same height at the same distance along, to each side.
        w = 2.4
        mid = np.array(line.interpolate(.5, normalized=True).coords[0])
        d = np.subtract(q[-1], q[0]) / (math.dist(q[0], q[-1]) or 1)
        nrm = np.array([-d[1], d[0]])
        for half in np.arange(1.25, 9, .25):
            ok = True
            for sgn in (-1, 1):
                for back in (-1, 1):
                    r = mid + d * back * line.length * .3
                    if abs(float(ground(*(r + nrm * sgn * half))) - float(ground(*r))) > .12:
                        ok = False
            if not ok:
                break
            w = half * 2
        w = min(w, 7)
    inside = any(footprints[k].contains(line.interpolate(.5, normalized=True)) for k in ftree.query(line))
    if inside:
        continue
    count = int(t["step_count"]) if t.get("step_count", "").isdigit() else 0
    if i in SURVEYED:
        q, (a, b), w = SURVEYED[i]
    stairs.append({"p": [[round(v, 2) for v in c] for c in q], "y": [round(a, 2), round(b, 2)], "w": round(w, 1), "n": count,
                   "rail": 0 if t.get("handrail") == "no" else 1, "up": {"up": 1, "down": -1}.get(t.get("incline"), 0)})
stairs.append({"p": [[-195.2, 153.5], [-195.2, 156.1]], "y": [1.02, .2], "w": 5.6, "n": 0, "rail": 1, "up": 0})   # landing to the Coffman lawn, not in OpenStreetMap
flight = lambda a, b, ya, yb, w, rail=1, **o: stairs.append({"p": [list(a), list(b)], "y": [ya, yb], "w": w, "n": 0, "rail": rail, "up": 0, **o})
for s0, s1, k in ((.9, 15.9, 5), (24.7, 36.7, 4), (40.6, 47.3, 2), (50.2, 52.6, 1)):
    for i in range(k):
        p = (s1 - s0) / k; s = s0 + p * (i + .5)
        flight(edge(s, 1.75), edge(s, 5), -4.06, -4.97, round(p - .24, 2), int(i % 2 == 0 or i == k - 1), fixed=1)
flight((-396.55, 62.8), (-398.95, 73.9), -1.46, -6.38, 2.2, solid=1, fixed=1)          # down to the walk beside Bruininks Hall
flight(edge(20.4, 5.1), edge(20.4, 1.05), -5.0, -6.85, 6.7, fixed=1)
flight(edge(23.9, -.35), edge(29.2, -.35), -6.85, -9.8, 1.8, fixed=1)
flight(edge(16.9, -.35), edge(11.6, -.35), -6.85, -9.8, 1.8, fixed=1)
flight(corner(2, .75), corner(7.3, .75), -3.51, -6.09, 1.9, solid=1, fixed=1)
flight(corner(7.15, 3.55), corner(2.2, 3.55), -6.09, -8.5, 2, solid=1, fixed=1)
for t in stairs:                                          # a flight up to a terrace is built against it, with nothing to see beneath
    if any(d["kind"] == "terrace" and q.distance(Point(p)) < 1 for q, d in all_decks for p in (t["p"][0], t["p"][-1])):
        t["solid"] = 1
stairs = [t for t in stairs if .28 < abs(t["y"][1] - t["y"][0]) < 1.1 * sum(math.dist(p, q) for p, q in zip(t["p"], t["p"][1:])) + .4]
for t in sorted(stairs, key=lambda t: -t["n"])[:14]:
    print("  steps", t["n"], "rise", round(abs(t["y"][1] - t["y"][0]), 1), "w", t["w"], "at", [round(v) for v in t["p"][0]])
print("stairs", len(stairs), "rise p50 %.1f max %.1f" % tuple(np.percentile([abs(s["y"][1] - s["y"][0]) for s in stairs], [50, 100])))

furn = load("furn")
fnodes = {e["id"]: xy(e) for e in furn if e["type"] == "node"}
walls = []
no_fence = unary_union([p.buffer(1.8) for p, d in all_decks if d["kind"] != "terrace"] + [Polygon(w["polygon"]).buffer(.6) for w in campus["water"]]
                       # lm_weisman.js and lm_stadium.js draw every wall of these two themselves
                       + [Polygon(b["footprint"]).buffer(4) for b in campus["buildings"] if b.get("name") in ("Weisman Art Museum", "Huntington Bank Stadium")])


def fence_run(q, line, t, kind):
    q = resample(q, 3) if line.length > 4 else q
    rows, tall = [], []
    for k, (x, z) in enumerate(q):
        a, b = q[max(0, k - 1)], q[min(len(q) - 1, k + 1)]
        d = np.subtract(b, a) / (math.dist(a, b) or 1)
        n1, n2 = (x - d[1] * 1.6, z + d[0] * 1.6), (x + d[1] * 1.6, z - d[0] * 1.6)
        g1, g2 = float(ground(*n1)), float(ground(*n2))
        i = int((z - Z0) * 2), int((x - X0) * 2)
        near_top = TOP[max(0, i[0] - 1):i[0] + 2, max(0, i[1] - 1):i[1] + 2]
        tall.append(float(np.nanmin(np.where(np.isfinite(near_top), near_top, 99))) - max(g1, g2))
        rows.append([round(float(x), 2), round(float(z), 2), round(min(g1, g2), 2), round(max(g1, g2), 2)])
    m = [v for v in tall if .4 < v < 4]
    h = float(np.median(m)) if len(m) > len(tall) * .4 else None
    look = "retaining" if kind == "retaining_wall" else "wall" if kind == "wall" else "link" if t.get("fence_type") in ("chain_link", "wire") else "bars"
    h = {"retaining": .25 if h is None else min(h, 1.1), "wall": min(max(h or 1, .5), 3.5), "link": min(max(h or 1.8, 1.2), 3), "bars": min(max(h or 1.2, .9), 2.4)}[look]
    if kind == "guard_rail":
        look, h = "guard", .75
    walls.append({"look": look, "h": round(h, 2), "stone": 1 if t.get("material") == "stone" else 0, "p": rows})


def openings(line):
    """A gate wherever a mapped way crosses a fence."""
    out = [Point()]
    for i in way_tree.query(line, "intersects"):
        r = way_rows[i]; half = 1.5 if r["category"] == "path" else 3
        out += [q.centroid.buffer(half) for q in shapely.get_parts(way_lines[i].intersection(line)) if q.length < 3]
    return unary_union(out)


way_rows = [r for r in campus["roads"] if not r["bridge"] and len(r["points"]) > 1]
way_lines = [LineString(r["points"]) for r in way_rows]
way_tree = shapely.STRtree(way_lines)
for e in furn:
    t = e.get("tags", {})
    kind = t.get("barrier")
    if e["type"] != "way" or kind not in ("wall", "retaining_wall", "fence", "guard_rail"):
        continue
    q = [fnodes[k] for k in e["nodes"] if k in fnodes]
    if len(q) < 2 or not AREA.contains(LineString(q)):
        continue
    line = LineString(q)
    # Decks have their own railings, and nothing stands in the river.
    for part in shapely.get_parts(line.difference(unary_union([no_fence, openings(line)]))):
        if part.length > 1.5:
            fence_run(list(part.coords), part, t, kind)
print("walls", len(walls))

# West Bank Station's stair and lift tower, from Cedar Avenue down to the platform. bridges.js
# draws it in place of the plain building, so walkers need a barrier around it.
towers = []
for i in ("way_164658706",):
    b = next(b for b in campus["buildings"] if b["id"] == i)
    p = Polygon(b["footprint"]).buffer(0)
    r = np.array(p.minimum_rotated_rectangle.exterior.coords)[:4]
    if math.dist(r[0], r[1]) < math.dist(r[1], r[2]):
        r = np.roll(r, -1, axis=0)
    a, c_ = (r[0] + r[3]) / 2, (r[1] + r[2]) / 2
    q, d = min(((q, d) for q, d in all_decks if d["kind"] == "over"), key=lambda k: k[0].distance(p))
    if q.distance(Point(a)) > q.distance(Point(c_)):
        a, c_ = c_, a
    at_ = q.exterior.interpolate(q.exterior.project(Point(a)))
    g = float(np.nanmedian([ground(*(a + (c_ - a) * f)) for f in np.linspace(.1, .9, 9)]))
    towers.append({"id": i, "a": np.round(a, 2).tolist(), "b": np.round(c_, 2).tolist(), "w": round(float(math.dist(r[1], r[2])), 2),
                   "deck": round(deck_y(d, at_.x, at_.y), 2), "ground": round(g, 2), "to": [round(at_.x, 2), round(at_.y, 2)]})
    print("tower", towers[-1])
    ring_ = [[round(float(x), 2), round(float(z), 2), round(g, 2), round(g, 2)] for x, z in list(p.exterior.coords)]
    walls.append({"look": "none", "h": 6, "stone": 0, "p": ring_})

# --------------------------------------------------------------------------- the edge of the Northrop plaza
# Read off the 0.3 m LiDAR returns, the aerial and OSM's ramp:wheelchair ways: a 1 m high stone ledge towards the
# Mall, a pair of ramps climbing behind it to a landing on the axis, planted beds with a 4 m gap, and a second
# pair of ramps out to the plaza. The only stairs are the two flights at the ends.
# slab: r = [x0, z0, x1, z1], y = height at x0 and x1, m = what it is made of. rail: [x0, z, x1, y0, y1].
def northrop_edge():
    C, slabs, rails, stops, beds = -225.5, [], [], [], []
    slab = lambda x0, z0, x1, z1, y0, y1, m: slabs.append({"r": [x0, z0, x1, z1], "y": [y0, y1], "m": m})
    slab(-240.9, -98.4, -210.1, -97.05, 2., 2., "ledge")
    slab(-240.9, -98.95, -210.1, -98.4, 2.12, 2.12, "cope")
    slab(-227.9, -101.55, -223.5, -98.95, 1.98, 1.98, "ramp")
    slab(-227.9, -104.85, -223.5, -101.55, 1.98, 2.05, "ramp")
    for x0, x1, k in ((-249, -227.9, -1), (-223.5, -202, 1)):
        o = lambda a, b: (a, b) if k < 0 else (b, a)                       # (outer value, inner value) in x order
        slab(x0, -101.55, x1, -98.95, *o(.94, 1.98), "ramp")
        bx = (x0, -240.9) if k < 0 else (-210.1, x1)
        slab(bx[0], -98.95, bx[1], -98.6, 1.5, 1.5, "cope"); slab(bx[0], -98.6, bx[1], -97.3, 1.38, 1.38, "bed"); slab(bx[0], -97.3, bx[1], -97.05, 1.45, 1.45, "cope")
        bx = (-240.9, x1) if k < 0 else (x0, -210.1)
        slab(bx[0], -101.85, bx[1], -101.55, 2.72, 2.72, "cope"); slab(bx[0], -103, bx[1], -101.85, 2.64, 2.64, "bed"); slab(bx[0], -103.2, bx[1], -103, 2.72, 2.72, "cope")
        rx = (-239.6, x1) if k < 0 else (x0, -211.4)
        slab(rx[0], -104.85, rx[1], -103.2, *o(2.66, 2.05), "ramp")
        ex = (-240.9, -239.6) if k < 0 else (-211.4, -210.1)                  # level way out on to the plaza
        slab(ex[0], -106, ex[1], -103.2, 2.66, 2.66, "ramp")
        slab(rx[0], -105.1, rx[1], -104.85, 2.78, 2.78, "cope")
        gx = (-250.9, -247) if k < 0 else (-204, -200.1)                     # the raised garden beside it
        slab(gx[0], -112.4, gx[1], -101.55, 3.02, 3.02, "garden")
        gx = (-247, -240.9) if k < 0 else (-210.1, -204)
        slab(gx[0], -107.5, gx[1], -101.55, 3.02, 3.02, "garden")
        rails.append([x0, -101.42, x1, *o(.94, 1.98)]); rails.append([x0, -98.8, x1, *o(.94, 1.98)])
        rails.append([rx[0], -103.32, rx[1], *o(2.66, 2.05)]); rails.append([rx[0], -104.72, rx[1], *o(2.66, 2.05)])
        stops += [[[x0, -98.95], [x1, -98.95], .9, 2.2], [[x0, -101.55], [x1, -101.55], .9, 3.2], [[bx[0], -103.2], [bx[1], -103.2], 1.9, 3.2],
                  [[x1 if k < 0 else x0, -101.55], [x1 if k < 0 else x0, -103.2], 1.9, 3.2], [[rx[0], -104.95], [rx[1], -104.95], 1.9, 3.4],
                  [[x0, -97.05], [x1, -97.05], .5, 2.6], [[x0 if k < 0 else x1, -98.95], [x0 if k < 0 else x1, -97.05], .5, 2.2]]
        a, b = (-250.9, -240.9) if k < 0 else (-200.1, -210.1); m = -247 if k < 0 else -204
        q = [[a, -101.55], [a, -112.4], [m, -112.4], [m, -107.5], [b, -107.5], [b, -103.2]]
        stops += [[p, r, .5, 3.8] for p, r in zip(q, q[1:])]
    stops += [[[-227.9, -104.95], [-223.5, -104.95], 1.9, 3.4], [[-227.9, -98.95], [-223.5, -98.95], .9, 2.2], [[-227.9, -97.05], [-223.5, -97.05], .5, 2.6]]
    slab(-227.9, -105.1, -223.5, -104.85, 2.78, 2.78, "cope"); rails.append([-227.9, -104.72, -223.5, 2.05, 2.05]); rails.append([-227.9, -98.8, -223.5, 1.98, 1.98])
    slab(-237.7, -107.4, -213.3, -106.9, 3.14, 3.14, "seat")
    stops += [[[-237.7, z], [-213.3, z], 2.4, 3.2] for z in (-107.4, -106.9)] + [[[x, -107.4], [x, -106.9], 2.4, 3.2] for x in (-237.7, -213.3)]
    # campus paths that run through here, moved on to the middle of each ramp: [from x, z, to x, z]
    paths = [[-250.1, -101.3, -250.4, -100.2], [-250.2, -100, -250.3, -98.6], [-201.5, -101.4, -200.9, -100.2], [-201.5, -100.2, -200.9, -98.6], [-226.3, -101.2, -225.7, -100.2],
             [-226.5, -104.5, -225.7, -104], [-239.6, -104.4, -240.3, -104], [-239.7, -107.6, -240.4, -108], [-212.1, -104.7, -210.8, -104], [-212, -107.8, -210.8, -108]]
    return {"name": "Northrop plaza edge", "area": [-251.2, -112.7, -199.8, -96.6], "slabs": slabs, "rails": rails, "stops": stops, "paths": paths}


for s in (16.8, 24):                                      # sides of the stairwell; terrain.json "faces" draws them
    walls.append({"look": "none", "h": 1, "stone": 0, "p": [[*edge(s, 1), -7, -4.5], [*edge(s, 5.2), -7, -4.5]]})
from clear_ways import KELLER_FLOOR, KELLER_RIM
for line, lo, hi, rail in ((KELLER_RIM, -.35, .52, 1), (KELLER_FLOOR, -.95, -.35, 0)):     # the sunken garden beside Keller Hall; higher ground on the left
    walls.append({"look": "retaining", "src": 1, "face": "concrete", "h": .12, "rail": rail, "under": 0, "p": [[x, z, lo, hi] for x, z in line[::-1]]})
courts = [northrop_edge()]
courts[0]["paths"].append([-804.2, 224.4, -800.6, 222.4])     # runs along the foot of the West Bank terrace, not over it
walls = [w for w in walls if not any(c["area"][0] < q[0] < c["area"][2] and c["area"][1] < q[1] < c["area"][3] for c in courts for q in w["p"])]
for c in courts:                                          # only stops walkers; bridges.js draws the slabs
    walls += [{"look": "none", "h": 0, "stone": 0, "p": [[*a, lo, hi], [*b, lo, hi]]} for a, b, lo, hi in c["stops"]]

# The roof over both doors of the East River Road Garage, measured.
sheds = [{"r": [-195.6, 317, -182.3, 341.2], "y": [-15.6, -14.3], "ground": -19.6}]

out = {"sheds": sheds, "courts": courts, "towers": towers, "lrt": {"tracks": [resample(east, 6), resample(west, 6)], "masts": mast_rows, "platforms": platforms, "canopies": canopies},
       "stairs": stairs, "walls": walls, "decks": decks, "skyways": skyways, "wash": {"a": A.tolist(), "b": B.tolist(), "len": round(WL, 2), "roof": [1.9, 413.9, 84]}}
with open(ROOT + "/bridges.json", "w") as f:
    json.dump(out, f, separators=(",", ":"))
print(os.path.getsize(ROOT + "/bridges.json") // 1024, "KB")
