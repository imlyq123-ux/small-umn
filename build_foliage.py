"""Measure every tree and shrub from lidar_cache/ (see fetch_lidar.py) → foliage.bin.gz (layout: write() below).

trees:  [x, z, height, crown radius, height of the lowest leaves, kind, colour]
shrubs: [x, z, height, radius, colour]
brush:  [x, z, height, radius, kind, colour, lean x, lean z, turn]   undergrowth of the gorge woods and the river's edge,
        and what is planted along walls, walks and in beds (turn, radians, is given for hedges and logs only)
Metres, relative to the ground at the plant. colour is 0xRGB, 4 bits each, relative to the campus
average (8 = average). kind indexes KINDS; it is a guess from size, shape and aerial colour.
"""
import gzip
import json
import os

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from scipy.spatial import cKDTree

ROOT = os.path.dirname(os.path.abspath(__file__))
X0, Z0, STEP, ZREF = -1360.0, -1090.0, 0.5, 256.81
KINDS = ["elm", "oak", "maple", "linden", "locust", "spruce", "pine", "ornamental", "shrub", "shrub", "thicket", "willow", "cottonwood", "birch", "hedge", "reed", "herb", "flowers", "log"]


def path(name):
    return os.path.join(ROOT, name)



def write(trees, shrubs, brush):
    """foliage.bin.gz: the counts of trees, shrubs and brush (three uint32), then one row of int16 for every plant, a
    column at a time and as differences: x and z (dm), height, radius and base (cm), kind, colour, lean x and z (cm),
    turn (mrad, 32767: any). Plants are ordered along a grid, so neighbours are alike and compress."""
    def grid(p):
        return sorted(p, key=lambda q: (int(q[0] // 32), int(q[1] // 32), q[5] if len(q) == 7 else q[4], q[0]))
    trees, shrubs, brush = grid(trees), grid(shrubs), grid(brush)
    any_ = 32767
    rows = [[x * 10, z * 10, h * 100, r * 100, b * 100, k, c, 0, 0, any_] for x, z, h, r, b, k, c in trees]
    rows += [[x * 10, z * 10, h * 100, r * 100, 0, 8 + abs(int(x // 9) + int(z // 9)) % 2, c, 0, 0, any_] for x, z, h, r, c in shrubs]
    rows += [[x * 10, z * 10, h * 100, r * 100, 0, k, c, lx * 100, lz * 100, turn[0] * 1000 if turn else any_] for x, z, h, r, k, c, lx, lz, *turn in brush]
    a = np.round(np.array(rows, np.float64)).astype(np.int16)
    a = np.diff(a, axis=0, prepend=np.zeros((1, a.shape[1]), np.int16)).T.astype("<i2")
    with open(path("foliage.bin.gz"), "wb") as f:
        f.write(gzip.compress(np.array([len(trees), len(shrubs), len(brush)], "<u4").tobytes() + a.tobytes(), 9, mtime=0))


grids = np.load(path("lidar_cache/grids.npz"))
top, low = grids["top"], grids["low"]
rows, cols = top.shape
earth = np.load(path("lidar_cache/terrain.npz"))["earth"].repeat(2, 0).repeat(2, 1)[:rows, :cols]
Image.MAX_IMAGE_PIXELS = None
rgb = np.asarray(Image.open(path("lidar_cache/naip.png")).convert("RGB")).astype(np.float32)
data = json.load(open(path("campus_data.json")))
surfaces = json.load(open(path("street_surfaces.json")))
bridges = json.load(open(path("bridges.json")))


def mask(polygons, grow=0.0):
    im = Image.new("L", (cols, rows))
    d = ImageDraw.Draw(im)
    for rings in polygons:
        for i, ring in enumerate(rings):
            if len(ring) > 2:
                d.polygon([((x - X0) / STEP, (z - Z0) / STEP) for x, z in ring], fill=0 if i else 1)
    m = np.asarray(im).astype(bool)
    return ndi.binary_dilation(m, iterations=int(round(grow / STEP))) if grow else m


built = mask([[b["footprint"], *(b.get("holes") or [])] for b in data["buildings"]])
water = mask([[w["polygon"]] for w in data["water"]])
hard = mask([r for k in ("apron", "asphalt", "concrete", "walk", "brick") for r in surfaces["surfaces"].get(k, [])])
fine = mask([r for k in ("asphalt", "concrete", "walk", "brick") for r in surfaces["surfaces"].get(k, [])], 0.5)


def around(points, r):
    """Cells within r metres of any of the points."""
    m = np.zeros((rows, cols), bool)
    for x, z in points:
        c, q = int((x - X0) / STEP), int((z - Z0) / STEP)
        if 0 <= c < cols and 0 <= q < rows:
            m[q, c] = True
    return ndi.distance_transform_edt(~m) * STEP < r


def strip(a, b, w):
    """A band w wide from a to b."""
    a, b = np.array(a, float), np.array(b, float)
    d = (b - a) / np.hypot(*(b - a))
    n = np.array([-d[1], d[0]]) * w / 2
    a, b = a - d * 0.5, b + d * 0.5
    return [[(a + n).tolist(), (b + n).tolist(), (b - n).tolist(), (a - n).tolist()]]


# Things a crown must keep out of: walls, skyways, stairs and raised decks.
walls = mask([[b["footprint"], *(b.get("holes") or [])] for b in data["buildings"] if b.get("height", 9) > 3 and (b.get("minHeight") or 0) < 3])
# The Weisman's steel swells out beyond its footprint.
walls |= mask([[b["footprint"]] for b in data["buildings"] if "Weisman" in (b.get("name") or "")], 2.5)
over = mask([strip(s["a"], s["b"], s["w"]) for s in bridges["skyways"]] + [strip(s["p"][0], s["p"][-1], s["w"]) for s in bridges["stairs"]])
decks = mask([d["rings"] for d in bridges["decks"]]) & ~walls
pitch = mask([[g["polygon"]] for g in data["greens"] if g["type"] == "pitch"])

chm = np.nan_to_num(top - earth, nan=0.0)
r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
soft = lambda a: ndi.uniform_filter(a, 5)
green = soft(2 * g - r - b) / (soft(r + g + b) + 1)
veg = (green > 0.035) & ~ndi.binary_dilation(built, iterations=1) & ~water

# --- Trees: the mapped ones, plus canopy nobody has claimed yet (mostly the wooded gorge).
moved = surfaces.get("movedTrees", {})
seeds = []
for i, (x, z, h) in enumerate(data["trees"]):
    spot = moved.get(str(i), (x, z))
    if spot:
        seeds.append((spot[0], spot[1], h))
canopy = np.where(veg, ndi.gaussian_filter(np.where(veg, chm, 0), 1.6), 0)
peak = (canopy == ndi.maximum_filter(canopy, 9)) & (canopy > 3.2) & (canopy < 34) & ~hard
pz, px = np.nonzero(peak)
extra = np.column_stack([X0 + (px + 0.5) * STEP, Z0 + (pz + 0.5) * STEP, chm[pz, px]])
known = cKDTree([s[:2] for s in seeds])
extra = extra[known.query(extra[:, :2])[0] > 3.4]
taken = []
for e in extra[np.argsort(-extra[:, 2])]:
    if not taken or np.min(np.hypot(*(np.array(taken)[:, :2] - e[:2]).T)) > 3.4:
        taken.append(e)
seeds = np.array(seeds + [tuple(e) for e in taken])
print(len(known.data), "mapped trees,", len(taken), "more from the canopy")

# Each canopy cell belongs to the tree whose crown most plausibly reaches it.
cz, cx = np.nonzero((chm > 2.0) & (veg | (soft(chm) > 2.0)) & ~built)
cells = np.column_stack([X0 + (cx + 0.5) * STEP, Z0 + (cz + 0.5) * STEP])
dist, near = cKDTree(seeds[:, :2]).query(cells, k=4, distance_upper_bound=11)
near_h = np.append(seeds[:, 2], 1)[near]
score = dist / (2 + near_h * 0.3)
score[(chm[cz, cx][:, None] > near_h * 1.12)] += 5
best = np.argmin(score, 1)
owner = near[np.arange(len(near)), best]
ok = (score[np.arange(len(near)), best] < 1.25) & (owner < len(seeds))
owner, od = owner[ok], dist[np.arange(len(near)), best][ok]
ch, cl = chm[cz, cx][ok], (low - earth)[cz, cx][ok]
col = np.column_stack([a[cz, cx][ok] for a in (r, g, b)])

n = len(seeds)
area = np.bincount(owner, minlength=n) * STEP * STEP
order = np.argsort(owner, kind="stable")
splits = np.split(order, np.searchsorted(owner[order], np.arange(1, n)))
base, cone, colour = np.zeros(n), np.zeros(n), np.zeros((n, 3))
for i, idx in enumerate(splits):
    h = seeds[i, 2]
    if len(idx) < 6:
        base[i], cone[i], colour[i] = h * 0.25, 0, np.nan
        continue
    v = cl[idx]
    v = v[(v > 0.8) & (v < h * 0.8)]
    base[i] = np.percentile(v, 30) if len(v) > 4 else h * 0.25
    rim = od[idx] > np.percentile(od[idx], 60)
    cone[i] = 1 - np.median(ch[idx][rim]) / max(h, 1)  # how far the outer crown sits below the tip
    lit = ch[idx] > np.percentile(ch[idx], 40)
    colour[i] = np.median(col[idx][lit], 0)
radius = np.sqrt(area / np.pi) * 1.06
H = seeds[:, 2]
radius = np.where(area < 2, 0.9 + H * 0.24, np.clip(radius, 0.9 + H * 0.07, 1.6 + H * 0.5))
mean = np.nanmedian(colour, 0)
colour = np.where(np.isnan(colour), mean, colour) / mean
luma = colour @ [0.3, 0.59, 0.11]
blue = colour[:, 2] / colour[:, 0]

def pack(c):
    q = np.clip(np.round(np.asarray(c) * 8), 0, 15).astype(int)
    return int(q[0] << 8 | q[1] << 4 | q[2])


# --- Keep clear of what is built. A mapped tree beside a wall often has the roof's height, so its
# height comes from its own green cells; then it steps away from the wall and its crown fits the gap.
solid = walls | over | decks
gap, (iz, ix) = ndi.distance_transform_edt(~solid, return_indices=True)
gap *= STEP
keep = np.ones(n, bool)
moved_count = cut_count = 0
for i, idx in enumerate(splits):
    x, z = seeds[i, :2]
    for _ in range(12):
        c, q = int((x - X0) / STEP), int((z - Z0) / STEP)
        if not (0 <= c < cols and 0 <= q < rows):
            break
        near_wall = gap[q, c]
        want = 2.6 if H[i] > 9 else 1.9 if H[i] > 5 else 1.3
        if near_wall >= want:
            break
        if near_wall == 0:
            keep[i] = False  # stands in a building, under a skyway or through a deck
            break
        d = np.array([c - ix[q, c], q - iz[q, c]], float)
        d /= np.hypot(*d)
        x, z = x + d[0] * 0.4, z + d[1] * 0.4
    if not (0 <= c < cols and 0 <= q < rows) or not keep[i]:
        continue
    if gap[q, c] < 1.1 or fine[q, c] and (x, z) != tuple(seeds[i, :2]):
        keep[i] = False
        continue
    moved_count += (x, z) != tuple(seeds[i, :2])
    if gap[q, c] < 6:
        own = idx[(col[idx, 1] > col[idx, 0] * 1.02)] if len(idx) else idx
        tall = np.percentile(ch[own], 92) if len(own) > 8 else min(H[i], 2.5 + gap[q, c] * 2.2)
        H[i] = min(H[i], max(3.2, tall), 4 + gap[q, c] * 3.2)
        cut_count += 1
    radius[i] = min(radius[i], gap[q, c] - 0.25)
    seeds[i, 0], seeds[i, 1] = x, z
print("beside something built:", cut_count, "stepped away:", moved_count, "removed:", int((~keep).sum()))

kinds = []
for i in range(n):
    x, z = seeds[i, :2]
    slim = radius[i] / H[i]
    # Rows along a street are usually one species, so neighbours share the draw.
    cell = abs(np.sin(np.floor(x / 45) * 12.99 + np.floor(z / 45) * 78.2) * 43758.5) % 1
    own = abs(np.sin(x * 3.17 + z * 7.31) * 9631.7) % 1
    draw = cell if own < 0.72 else own
    if H[i] > 5 and cone[i] > 0.42 and slim < 0.27 and luma[i] < 1.02:
        k = 6 if own > 0.7 else 5
    elif H[i] < 6.5:
        k = 7
    elif slim > 0.42:
        k = 1 if draw < 0.45 else 4 if draw > 0.85 else 0
    elif slim > 0.27:
        k = 2 if draw < 0.35 else 0 if draw < 0.6 else 4 if draw < 0.75 else 1 if draw < 0.88 else 3
    else:
        k = 3 if draw < 0.6 else 2
    kinds.append(k)
kinds = np.array(kinds)


# Benches, seat walls, signs and racks are knee high and stand on grass: the survey sees "shrubs" there.
props = json.load(open(path("props.json")))
items = [(q[0], q[1]) for k, v in props.items() if isinstance(v, list) for q in v if isinstance(q, list) and len(q) > 1 and all(isinstance(t, (int, float)) for t in q[:2])]
rails = [(x + (u - x) * t, z + (v - z) * t) for w in bridges["walls"] for (x, z, *_), (u, v, *_) in zip(w["p"], w["p"][1:]) for t in np.arange(0, 1, 0.5 / max(0.5, np.hypot(u - x, v - z)))]
used = around(items, 1.7) | around([b[:2] for b in props["benches"]], 3.6) | around(rails, 0.9)

# --- Woods: unmown ground under closed canopy, mostly the gorge.
cover = ndi.uniform_filter(((chm > 3.0) & veg).astype(np.float32), 31)
slope = np.hypot(*np.gradient(ndi.gaussian_filter(np.nan_to_num(earth), 3), STEP))
mown = mask([[g["polygon"]] for g in data["greens"] if g["type"] in ("park", "lawn", "garden", "grass", "pitch")]) & (slope < 0.22)
to_water = ndi.distance_transform_edt(~water) * STEP
paved = ndi.binary_dilation(hard, iterations=2)
level = np.nan_to_num(earth) - ZREF
hill = np.hypot(*np.gradient(ndi.gaussian_filter(level, 10), STEP))  # the lie of the land, without kerbs and berms
steep = (cover > 0.35) & (hill > 0.24) & (gap > 3)
floor = (cover > 0.5) & (level < -16) & (gap > 7)
woods = (steep | floor | (cover > 0.3) & (to_water < 16)) & ~mown & ~water & ~paved & (gap > 1.6)
woods = ndi.uniform_filter(woods.astype(np.float32), 13) > 0.5
woods &= ~water & ~paved & (gap > 1.6) & ~used & (level < -3)
patch, _ = ndi.label(ndi.binary_dilation(woods, iterations=8))
big = np.bincount(patch.ravel(), weights=woods.ravel()) * STEP * STEP > 4000
big[0] = False
woods &= big[patch] | (to_water < 16)  # a planted bank on campus is not a wood
# The canopy runs on to the water's edge and up to the road.
canopied = ndi.uniform_filter(((chm > 2.5) & veg).astype(np.float32), 9) > 0.4
woods |= ndi.binary_dilation(woods, iterations=22) & canopied & ~mown & ~water & ~paved & (gap > 1.6) & ~used & (level < -2.5)
# Its trees stand close: wherever the survey left a hole in the canopy, another one fills it.
rng = np.random.default_rng(11)
near_wood = ndi.binary_dilation(woods, iterations=16) & (level < -2.5)
stood = cKDTree(seeds[keep][:, :2])
fill, claimed = [], np.zeros((rows, cols), bool)
spots = np.argwhere(woods)
for q, c in spots[rng.integers(len(spots), size=60000)]:
    p = (X0 + (c + rng.random()) * STEP, Z0 + (q + rng.random()) * STEP)
    if gap[q, c] < 3 or claimed[q, c] or stood.query(p)[0] < 4.0:
        continue
    claimed[max(0, q - 8):q + 9, max(0, c - 8):c + 9] = True
    fill.append((*p, float(np.clip(chm[max(0, q - 4):q + 5, max(0, c - 4):c + 5].max(), 7, 22)) * rng.uniform(0.75, 1.0)))
print(len(fill), "trees fill holes in the woods")
more = len(fill)
seeds = np.vstack([seeds, fill]); H = np.append(H, [f[2] for f in fill]); n += more
radius = np.append(radius, [0.9 + f[2] * 0.2 for f in fill]); base = np.append(base, [f[2] * 0.3 for f in fill])
colour = np.vstack([colour, np.ones((more, 3))]); kinds = np.append(kinds, np.zeros(more, int)); keep = np.append(keep, np.ones(more, bool))
wild = np.array([bool(near_wood[int((z - Z0) / STEP), int((x - X0) / STEP)]) if 0 <= z - Z0 < rows * STEP and 0 <= x - X0 < cols * STEP else False for x, z in seeds[:, :2]])
print("woods %.1f ha," % (woods.sum() * STEP * STEP / 1e4), int(wild.sum()), "trees in them")
for i in np.nonzero(wild)[0]:
    # Forest trees crowd: thin poles between broad ones, and never in the planted grid of a street.
    H[i] *= rng.uniform(0.85, 1.12)
    radius[i] = min(max(radius[i], 0.5 + H[i] * 0.17) * rng.uniform(0.95, 1.45), max(1.2, gap[int((seeds[i, 1] - Z0) / STEP), int((seeds[i, 0] - X0) / STEP)] - 0.25))
    seeds[i, :2] += rng.uniform(-0.7, 0.7, 2)
    damp = level[min(rows - 1, max(0, int((seeds[i, 1] - Z0) / STEP))), min(cols - 1, max(0, int((seeds[i, 0] - X0) / STEP)))] < -24
    if kinds[i] in (5, 6) and rng.random() < 0.04:
        continue  # a stray cedar or pine; everything else down here is broadleaved
    # elm, box elder and cottonwood below, oak, elm and ash above
    kinds[i] = 10 if H[i] < 5.5 else rng.choice([0, 2, 10, 13], p=[0.36, 0.32, 0.26, 0.06]) if H[i] < 9 else rng.choice([12, 0, 2, 4], p=[0.45, 0.32, 0.16, 0.07]) if damp else rng.choice([0, 1, 2, 12, 3], p=[0.34, 0.24, 0.16, 0.18, 0.08])

brush = []


def scatter(where, spacing, make):
    """Poisson-like points: uneven, never closer than about the spacing."""
    pz, px = np.nonzero(where)
    pick = rng.permutation(len(pz))[: int(len(pz) * STEP * STEP / spacing ** 2 * 3)]
    p = np.column_stack([X0 + (px[pick] + rng.random(len(pick))) * STEP, Z0 + (pz[pick] + rng.random(len(pick))) * STEP])
    free = np.ones(len(p), bool)
    t = cKDTree(p)
    for i in range(len(p)):
        if free[i]:
            free[t.query_ball_point(p[i], spacing * rng.uniform(0.6, 1.5))] = False
            make(p[i, 0], p[i, 1])


down = np.gradient(ndi.gaussian_filter(to_water, 4))


def plant(x, z, h, r, kind, lean=0.0, turn=None):
    q, c = int((z - Z0) / STEP), int((x - X0) / STEP)
    r = min(r, gap[q, c] - 0.2)
    d = np.array([-down[1][q, c], -down[0][q, c]])
    d = d / (np.hypot(*d) + 1e-6) * lean
    tone = np.clip(rng.normal(8, 1.0) + rng.normal(0, 0.6, 3), 5, 11)
    if kind == 18:  # lies along the slope it fell on
        gz, gx = (np.gradient(level[max(0, q - 3):q + 4, max(0, c - 3):c + 4], STEP)[k].mean() for k in (0, 1))
        d = -np.array([gx, gz])
        if np.hypot(*d) > 0.9:
            return  # the water's edge, or a cliff
    brush.append([round(x, 1), round(z, 1), round(h, 2), round(r, 2), kind, pack(tone / 8), round(float(d[0]), 2), round(float(d[1]), 2)] + ([] if turn is None else [round(turn, 2)]))


clump = ndi.zoom(rng.random((rows // 24 + 2, cols // 24 + 2)).astype(np.float32), 24, order=3)[:rows, :cols]
scatter(woods & (clump > 0.36), 4.6, lambda x, z: plant(x, z, rng.uniform(2.6, 6.2), rng.uniform(1.4, 2.7), 10, rng.uniform(0, 0.12)))
scatter(woods & (clump > 0.25), 3.0, lambda x, z: plant(x, z, rng.uniform(0.9, 2.3), rng.uniform(0.9, 1.9), int(rng.choice([8, 9, 10], p=[0.4, 0.35, 0.25]))))
# The bank: willows and dogwood reaching out over the water, thinning where the bank is mown or walled.
bank = ~used & (to_water > 0.4) & (to_water < 5.5) & ~paved & (gap > 1.2) & (level < -29.5) & (ndi.uniform_filter((chm > 1.2).astype(np.float32), 21) > 0.12)
scatter(bank & (clump > 0.4), 2.6, lambda x, z: plant(x, z, rng.uniform(1.4, 3.4), rng.uniform(1.3, 2.6), 11, rng.uniform(0.15, 0.5)))
scatter(woods & (clump > 0.3), 2.7, lambda x, z: plant(x, z, rng.uniform(0.5, 1.2), rng.uniform(0.65, 1.2), 16))  # nettles, buckthorn seedlings, raspberry
# The wood's edge is leafy to the ground: young growth crowds towards the light.
scatter(woods & (gap > 3) & (clump > 0.47) & ((to_water < 16) | (ndi.uniform_filter(woods.astype(np.float32), 25) < 0.75)), 3.4, lambda x, z: plant(x, z, rng.uniform(3.0, 6.5), rng.uniform(1.7, 3.0), 10, rng.uniform(0, 0.15)))
scatter(woods & (gap > 5), 15.0, lambda x, z: plant(x, z, rng.uniform(0.6, 1.2), rng.uniform(2.2, 4.2), 18, turn=rng.uniform(0, 6.28)))
wet = ~used & (to_water > 0.2) & (to_water < 3.2) & ~paved & (gap > 1.5) & (level < -31.6)
scatter(wet & (clump > 0.52), 0.95, lambda x, z: plant(x, z, rng.uniform(1.0, 2.0), rng.uniform(0.5, 0.95), 15))
print(len(brush), "undergrowth", np.bincount([b[4] for b in brush], minlength=len(KINDS)))

# --- Planted: foundation shrubs, hedges and flowers. The aerial shows where the ground beside a wall is
# green; what grows there, and which yards have a hedge, is a guess.
soil = mask([r for k in ("planter",) for r in surfaces["surfaces"].get(k, [])])
hard_near = ndi.distance_transform_edt(~hard) * STEP
doors = [e[:2] for b in data["buildings"] for e in (b.get("entrances") or [])]
door = cKDTree(doors)
trunks = cKDTree(seeds[keep][:, :2])
planted = np.zeros((rows, cols), bool)
start = len(brush)
at = lambda x, z: (int((z - Z0) / STEP), int((x - X0) / STEP))


def free_spot(x, z, r, wall=0.7):
    q, c = at(x, z)
    return 2 < q < rows - 3 and 2 < c < cols - 3 and not (hard[q, c] or water[q, c] or used[q, c] or woods[q, c] or planted[q, c] or pitch[q, c]) and gap[q, c] > wall and hard_near[q, c] > r and trunks.query((x, z))[0] > 0.9


def put(x, z, h, r, kind, turn=None):
    plant(x, z, h, r, kind, turn=turn)
    q, c = at(x, z)
    k = max(1, int(r / STEP))
    planted[q - k:q + k + 1, c - k:c + k + 1] = True


for b in data["buildings"]:
    if (b.get("minHeight") or 0) > 1 or b.get("height", 9) < 3.5 or b["area"] < 45 or b["style"] == "parking_concrete":
        continue
    ring = b["footprint"]
    house = b["style"] == "residential_wood" or "ratern" in (b.get("name") or "") or "oror" in (b.get("name") or "") or (b["area"] < 420 and b["height"] < 15 and b["style"] != "urban_commercial")
    turn_sign = np.sign(sum(x0 * z1 - x1 * z0 for (x0, z0), (x1, z1) in zip(ring, ring[1:] + ring[:1])))
    front = None
    taste = rng.random()
    for (x0, z0), (x1, z1) in zip(ring, ring[1:] + ring[:1]):
        L = np.hypot(x1 - x0, z1 - z0)
        if L < 2.2:
            continue
        dx, dz = (x1 - x0) / L, (z1 - z0) / L
        nx, nz = dz * turn_sign, -dx * turn_sign
        # the foundation bed, in runs with gaps between them
        s, bed = 0.8, rng.random() < (0.75 if house else 0.6)
        species, left = int(rng.choice([8, 9, 14, 17, 16], p=[0.34, 0.26, 0.2, 0.12, 0.08])), rng.uniform(4, 11)
        while s < L - 0.6:
            if left < 0:
                bed, left = rng.random() < 0.62, rng.uniform(3, 10)
                species = int(rng.choice([8, 9, 14, 17, 16], p=[0.34, 0.26, 0.2, 0.12, 0.08]))
            step = {8: 1.35, 9: 1.5, 14: 0.95, 17: 0.85, 16: 0.85}[species]
            off = 1.05 if species in (14, 17, 16) else 1.35
            x, z = x0 + dx * s + nx * off, z0 + dz * s + nz * off
            if bed and door.query((x, z))[0] > 2.1 and free_spot(x, z, 0.4):
                if species == 14:
                    put(x, z, 0.8 + 0.1 * taste, 0.62, 14, turn=float(np.arctan2(dz, dx)))
                else:
                    h = {8: rng.uniform(0.75, 1.3), 9: rng.uniform(0.9, 1.6), 17: rng.uniform(0.4, 0.62), 16: rng.uniform(0.5, 0.8)}[species]
                    put(x, z, h, {8: 0.75, 9: 0.85, 17: 0.55, 16: 0.6}[species], species)
                    if species in (8, 9) and taste > 0.45 and free_spot(x + nx * 1.1, z + nz * 1.1, 0.4):
                        put(x + nx * 1.1, z + nz * 1.1, rng.uniform(0.35, 0.55), 0.42, 17)
            s += step; left -= step
        if house and L > 5:  # how deep is the yard on this side?
            mx, mz = (x0 + x1) / 2, (z0 + z1) / 2
            deep = next((t for t in np.arange(1.5, 12, 0.5) if hard[at(mx + nx * t, mz + nz * t)]), None) if 20 < at(mx, mz)[0] < rows - 40 and 40 < at(mx, mz)[1] < cols - 40 else None
            if deep and deep > 3.5 and (front is None or door.query((mx, mz))[0] < front[0]):
                front = (door.query((mx, mz))[0], x0, z0, dx, dz, nx, nz, L, deep)
    if house and front and taste > 0.4:  # a clipped hedge along the front walk, open in the middle
        _, x0, z0, dx, dz, nx, nz, L, deep = front
        for s in np.arange(-0.5, L + 0.5, 0.95):
            x, z = x0 + dx * s + nx * (deep - 0.95), z0 + dz * s + nz * (deep - 0.95)
            if abs(s - L / 2) > 1.2 and free_spot(x, z, 0.35, 1.5):
                put(x, z, 0.75 + 0.3 * taste, 0.62, 14, turn=float(np.arctan2(dz, dx)))
for q, c in np.argwhere(soil & (gap > 0.6) & (hard_near > 0.35)):  # the beds along the transit mall
    if not planted[q, c] and rng.random() < 0.3:
        k = 17 if clump[q, c] > 0.5 else 16
        put(X0 + (c + 0.5) * STEP, Z0 + (q + 0.5) * STEP, rng.uniform(0.35, 0.6), 0.6, k)
print(len(brush) - start, "planted beside walls, walks and in beds")

trees = [[round(float(seeds[i, 0]), 1), round(float(seeds[i, 1]), 1), round(float(H[i]), 1), round(float(radius[i]), 1),
          round(float(min(base[i], H[i] * 0.55)), 1), int(kinds[i]), pack(colour[i])] for i in range(n) if keep[i]]

# --- Shrubs: green, knee to head high, and not on anything paved.
bush = (chm > 0.55) & (chm < 3.0) & (green > 0.03) & ~hard & ~pitch & ~water & ~woods & ~bank & (gap > 0.9)
bush &= ndi.uniform_filter(bush.astype(np.float32), 5) > 0.45
bush &= ndi.maximum_filter(chm, 9) < 9  # skirts of taller trees are not shrubs
bush &= ~used & ~ndi.binary_dilation(planted, iterations=1) & ((ndi.uniform_filter(bush.astype(np.float32), 13) > 0.14) | (gap < 7))  # a lone bump on a lawn is a person or a bin
bz, bx = np.nonzero(bush)
pts = np.column_stack([X0 + (bx + 0.5) * STEP, Z0 + (bz + 0.5) * STEP])
rng = np.random.default_rng(7)
free = np.ones(len(pts), bool)
tree = cKDTree(pts)
shrubs = []
for i in rng.permutation(len(pts)):
    if not free[i]:
        continue
    h = float(np.clip(chm[bz[i], bx[i]], 0.5, 3))
    rad = float(np.clip(0.45 + h * 0.4, 0.6, 1.5))
    free[tree.query_ball_point(pts[i], rad * 1.25)] = False
    shrubs.append([round(float(pts[i, 0]), 1), round(float(pts[i, 1]), 1), round(h, 1), round(rad, 1), pack(rgb[bz[i], bx[i]] / mean)])
print(len(shrubs), "shrubs;", dict(zip(KINDS, np.bincount(kinds, minlength=len(KINDS)).tolist())))
print("radius", np.percentile(radius, [5, 25, 50, 75, 95]).round(1), "base", np.percentile(base, [5, 25, 50, 75, 95]).round(1),
      "cone", np.percentile(cone, [5, 25, 50, 75, 95]).round(2), "mean colour", mean)
# The plaza between Keller Hall and the parking ramp: one closed canopy to the scan, and grey in the aerial. Read off
# the point cloud by hand: x, z, height, crown radius, kind.
KELLER_TREES = [(37.5, 77.5, 8.5, 3.6, 2), (37.4, 84, 9.8, 4.5, 2), (38, 90, 7.5, 4, 2), (37.5, 96, 7.5, 4.2, 2), (37.8, 102.3, 7, 4, 2), (38, 108, 7, 3.8, 2),
                (40.8, 54.2, 10.9, 3.4, 0), (41.3, 59, 11.5, 3.6, 0), (41.2, 64, 12.8, 3.9, 0), (45.1, 92.2, 5.8, 2.5, 4), (45.2, 100.2, 6.2, 2.6, 4), (45.2, 107.6, 5.2, 2.3, 4),
                (56.2, 57.2, 4.3, 2.2, 4), (54.6, 92.2, 2.8, 1.1, 7), (54.6, 99.8, 2.8, 1, 7), (54.6, 107.2, 2.8, 1.1, 7), (56.2, 27.8, 8, 3.4, 4), (56.2, 34.8, 7.2, 3.3, 4), (56.2, 41.8, 7.1, 3.3, 4)]
trees = [t for t in trees if not (32 < t[0] < 48 and 48 < t[1] < 112 or 52 < t[0] < 60 and 24 < t[1] < 60)]
for x, z, h, r, k in KELLER_TREES:                       # square pits in the paving, where the green cells of the aerial had made one strip of grass
    if x > 44 and z > 88 and not any(abs(p[0] - x) + abs(p[1] - z) < 2 for p in surfaces["pits"]):
        surfaces["pits"].append([x, z, 0])
for key in ("apron", "walk"):
    surfaces["surfaces"][key] = [[r[0], *[q for q in r[1:] if not all(40 < x < 48 and 88 < z < 112 for x, z in q)]] for r in surfaces["surfaces"][key]]
from clear_ways import KELLER_PATHS
from shapely.geometry import LineString, Polygon
floors = [[[[round(x, 2), round(z, 2)] for x, z in Polygon(s["ring"]).buffer(.6, join_style=2).exterior.coords[:-1]]] for b in data["buildings"] if "open" in b for s in b["open"]["spaces"]]     # under every porch, arcade and overhang
floors += [[[[round(x, 2), round(z, 2)] for x, z in LineString(KELLER_PATHS[0][11:]).buffer(1.5, join_style=1).exterior.coords[:-1]]]]
for f in floors:                                         # the floor of the passage, and the walk from the court to Mechanical Engineering
    if f not in surfaces["surfaces"]["flushConcrete"]:
        surfaces["surfaces"]["flushConcrete"].append(f)
trees += [[x, z, h, r, round(h * .3, 1), k, 0x888] for x, z, h, r, k in KELLER_TREES]
from clear_ways import KELLER_FLOOR, KELLER_RIM
for (ax, az), (bx, bz), (cx_, cz_), (dx_, dz_) in zip(KELLER_RIM, KELLER_RIM[1:], KELLER_FLOOR, KELLER_FLOOR[1:]):     # shrubs on the step of the sunken garden
    for f in np.arange(.15, 1, .9 / max(1, np.hypot(bx - ax, bz - az))):
        brush.append([round((ax + (bx - ax) * f + cx_ + (dx_ - cx_) * f) / 2, 1), round((az + (bz - az) * f + cz_ + (dz_ - cz_) * f) / 2, 1), round(float(rng.uniform(.8, 1.5)), 2), .6, 8, 0x888, 0, 0])

# Nobody plants a tree in the middle of a path: a trunk mapped there stands beside it.
from clear_ways import Ways
ways, counts = Ways(data), [0, 0]
pit_tree = cKDTree(np.array([p[:2] for p in surfaces["pits"]]))              # a street tree takes its pit along
from shapely import STRtree
from shapely.geometry import Point, Polygon
lanes = [Polygon(r[0], r[1:]).buffer(0) for r in surfaces["surfaces"]["asphalt"]]
lane_tree = STRtree(lanes)
in_lane = lambda x, z: bool(len(lane_tree.query(Point(x, z).buffer(.5), "intersects")))
carried = []
def beside(rows, small):
    out = []
    for p in rows:
        q = ways.aside(p[0], p[1], .7 if small else 1.1, 1.6 if small else 2.4, 3.0, in_lane)
        if q is None and not small and ways.tight(p[0], p[1], .45, 2.4) is None:
            q = p[0], p[1]
        near_pit, which = pit_tree.query(p[:2])
        if q and not small and near_pit < 1 and q != (p[0], p[1]):
            surfaces["pits"][which][:2] = q
            carried.append(which)
        counts[0] += q != (p[0], p[1])
        if q is None or (small and q != (p[0], p[1])):
            counts[1] += 1
            continue
        out.append([q[0], q[1], *p[2:]])
    return out
trees, shrubs = beside(trees, False), beside(shrubs, True)
brush = beside([b for b in brush if b[2] > 3], False) + beside([b for b in brush if b[2] <= 3], True)
# A pit without its tree is just a hole in the pavement.
import pack_streets
standing = cKDTree(np.array([p[:2] for p in trees]))
pits = [p for p in surfaces["pits"] if standing.query(p[:2])[0] < 1.2]
print("tree pits", len(surfaces["pits"]), "with a tree", len(pits))
if carried or KELLER_TREES or len(pits) < len(surfaces["pits"]):
    surfaces["pits"] = pits
    with open(path("street_surfaces.json"), "w") as f:
        json.dump(surfaces, f, separators=(",", ":"), ensure_ascii=False)
    pack_streets.write(surfaces, path("streets.bin.gz"))
print("plants on a way", counts[0], "of which left out", counts[1])
write(trees, shrubs, brush)
