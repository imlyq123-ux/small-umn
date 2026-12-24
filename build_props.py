"""Places lamps, signals, signs, benches, racks and other street furniture → props.json (read by props.js).

Positions come from OpenStreetMap; lamp and pole positions are corrected or completed from the LiDAR
surface grids. Everything is moved clear of carriageways, buildings and water. Heights are not stored:
props.js stands each object on the terrain or on the bridge deck when it loads.
"""
import json, math, re
from collections import defaultdict
from pathlib import Path
import numpy as np
from scipy.ndimage import label, find_objects
from scipy.spatial import cKDTree
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

HERE = Path(__file__).resolve().parent
rng = np.random.default_rng(1851)
load = lambda n: json.loads((HERE / n).read_text())
campus, streets = load('campus_data.json'), load('street_surfaces.json')
furn = load('osm_cache/furn.json')['elements']; art = load('osm_cache/art.json')['elements']
KX = 111319.5 * math.cos(math.radians(44.9748))
xz = lambda e: ((e['lon'] + 93.2325) * KX, -(e['lat'] - 44.9748) * 111132)
nodes = {e['id']: e for e in furn + art if e['type'] == 'node' and 'lat' in e}
raw = load('osm_raw.json')['elements']
for e in raw:
    if e['type'] == 'node' and 'lat' in e: nodes.setdefault(e['id'], e)
tagged = [e for e in furn if e.get('tags')]
B = campus['meta']['bounds']
inside_map = lambda x, z: B['minX'] + 4 < x < B['maxX'] - 4 and B['minZ'] + 4 < z < B['maxZ'] - 4

# ------------------------------------------------------------------ where things may stand

def polys(kind):
    out = []
    for rings in streets['surfaces'].get(kind, []):
        p = Polygon(rings[0], rings[1:]) if len(rings[0]) > 2 else None
        if p is not None: out.append(p if p.is_valid else p.buffer(0))
    return out
drive = [p for k in ('asphalt', 'deck') for p in polys(k)]
if not drive: raise SystemExit('street_surfaces.json has no carriageways')
buildings = [(b, Polygon(b['footprint']).buffer(0)) for b in campus['buildings']]
ground_b = [p for b, p in buildings if (b.get('minHeight') or 0) < 2.6]
water = [Polygon(w['polygon']).buffer(0) for w in campus['water']]
tracks = [LineString(r['points']).buffer(2.0) for r in campus['rail'] if len(r['points']) > 1]
bridges = load('bridges.json')
# Stairs, walls and the plaza ramps take up ground too.
built = [LineString(s['p']).buffer(s['w'] / 2 + .9) for s in bridges['stairs']] + [LineString([q[:2] for q in w['p']]).buffer(.25) for w in bridges['walls'] if len(w['p']) > 1 and w['look'] != 'none']
built += [Polygon([(a, b), (c, b), (c, d), (a, d)]) for q in bridges.get('courts', []) for a, b, c, d in (k['r'] for k in q['slabs'])]
others = water + tracks + built
T_drive, T_b, T_other = STRtree(drive), STRtree(ground_b), STRtree(others)
moved = {int(k): v for k, v in dict(streets.get('movedTrees') or {}).items()} if streets.get('movedTrees') else {}
trunks = [moved.get(i, t[:2]) for i, t in enumerate(campus['trees'])]
T_trunk = cKDTree([t for t in trunks if t])
# Sculptures and the room they need (statues.js).
taken = [(-349, -383, 2.5), (-355.1, -387.3, 3), (-352, -385, 3), (-346, -380.7, 3), (-342.8, -378.3, 3), (-19, -262, 1.8), (-184, 192, 2.8), (146, -93, 1.2), (-54.6, -7.9, 2.8), (-197, -318, 5), (-22, 166, 8), (99.6, -39.6, 2), (118.6, -39.5, 2),
         (-533.7, -361.3, 6), (11, 103.3, 2.8), (861.7, -311, 6), (-778, 157, 2.6), (-968, 197.7, 1.2), (-1005, 552, 5), (-171.8, -358, 1.5), (137, 354.8, 2.8), (146, 355.4, 2.4), (495.5, -223.5, 3),
         (229.5, 73.7, 2.6), (-153.3, 27.8, 2.3), (-224.5, 233.4, 2.2),
         *[(x, z, 3.2) for x in range(-248, -202, 5) for z in range(-126, -96, 5)]] + [(x, z, 1.5) for x, z in ((515.9, -234.8), (511.9, -223.6), (509.2, -212.2), (507.7, -200.7), (507.4, -188.9), (508.4, -177.1), (510.7, -165.8), (514, -154.6), (518.5, -143.8), (525, -132.2), (534.3, -121.2))]

def clear(x, z, r=.3, kerb=.35, wall=.35):
    p = Point(x, z)
    if T_trunk.query([x, z])[0] < r + .45: return False
    if len(T_drive.query(p.buffer(r + kerb), 'intersects')) or len(T_b.query(p.buffer(r + wall), 'intersects')) or len(T_other.query(p.buffer(r), 'intersects')): return False
    return all((x - a) ** 2 + (z - b) ** 2 > (r + c) ** 2 for a, b, c in taken)
def spot(x, z, r=.3, reach=3.5, **k):
    """The given place, or the closest free one within reach, or None."""
    if not inside_map(x, z): return None
    if clear(x, z, r, **k): return x, z
    for d in np.arange(.4, reach + .01, .4):
        for a in np.arange(0, 2 * math.pi, .7 / d):
            q = x + d * math.cos(a), z + d * math.sin(a)
            if clear(*q, r, **k): return q
    return None
def take(x, z, r): taken.append((x, z, r))
R2 = lambda v: round(float(v), 2)

paths = [(LineString(r['points']), r) for r in campus['roads'] if r['category'] == 'path' and len(r['points']) > 1]
roads = [(LineString(r['points']), r) for r in campus['roads'] if r['category'] != 'path' and len(r['points']) > 1]
mains = [(l, r) for l, r in roads if r['category'] in ('street', 'major')]
T_path, T_road, T_main = (STRtree([l for l, _ in s]) for s in (paths, roads, mains))
def nearest(tree, lines, x, z):
    p = Point(x, z); i = int(tree.nearest(p)); l, r = lines[i]; s = l.project(p); q = l.interpolate(s)
    a, b = l.interpolate(max(0, s - .5)), l.interpolate(min(l.length, s + .5)); d = np.array([b.x - a.x, b.y - a.y]); d /= max(np.hypot(*d), 1e-9)
    return p.distance(q), (q.x, q.y), d, r
yaw = lambda dx, dz: R2(math.atan2(dx, dz))     # rotation.y that turns +z towards (dx, dz)
def facing(x, z):
    """Turn towards the nearest path or road."""
    a, b = nearest(T_path, paths, x, z), nearest(T_road, roads, x, z)
    d, q, u, _ = a if a[0] < b[0] + 2 else b
    if d < .3: return yaw(-u[1], u[0])
    n = (q[0] - x, q[1] - z); side = -u[1] * n[0] + u[0] * n[1]
    return yaw(-u[1] * np.sign(side), u[0] * np.sign(side))
CAMPUS = unary_union([p.buffer(28) for b, p in buildings if b.get('bldgNum')])
on_campus = lambda x, z: CAMPUS.contains(Point(x, z))

out = {}

# ------------------------------------------------------------------ lamps

grids = np.load(HERE / 'lidar_cache' / 'grids.npz')
rise = grids['top'] - grids['ground']
lab, n = label(rise > 2.6, np.ones((3, 3)))
poles = []
for i, s in enumerate(find_objects(lab)):
    h, w = s[0].stop - s[0].start, s[1].stop - s[1].start
    if h > 3 or w > 3: continue
    m = lab[s] == i + 1; k = int(m.sum())
    if k > 5: continue
    H = float(np.where(m, rise[s], 0).max()); rr, cc = np.nonzero(m)
    poles.append((-1360 + (s[1].start + cc.mean() + .5) * .5, -1090 + (s[0].start + rr.mean() + .5) * .5, H))
poles = np.array(poles)
trees = cKDTree([[t[0], t[1]] for t in campus['trees']])
poles = poles[trees.query(poles[:, :2])[0] > 1.6]
poles = np.array([p for p in poles if not len(T_b.query(Point(p[0], p[1]).buffer(1.0), 'intersects'))])
short, tall = poles[(poles[:, 2] > 3.7) & (poles[:, 2] < 5.8)], poles[(poles[:, 2] > 7.6) & (poles[:, 2] < 11.8)]
print('LiDAR poles', len(poles), 'post-top', len(short), 'street', len(tall))
T_pole = cKDTree(poles[:, :2])
lamps = []                                      # x, z, kind (0 lantern, 1 cobra head), yaw, height
overhead = []                                   # outline and headroom of whatever passes over the ground
for d in bridges['decks']:
    g = d['grid']; p = Polygon(d['rings'][0]).buffer(1.3); overhead.append((p, np.array(g['h']).mean() / 100 if d['kind'] != 'wash' else None, d))
for s in bridges['skyways']: overhead.append((LineString([s['a'], s['b']]).buffer(s['w'] / 2 + .3), 0, None))
def roofed(x, z, H):
    """True where a post of height H would run into a deck or skyway above."""
    p = Point(x, z)
    for poly, y, d in overhead:
        if not poly.contains(p): continue
        if d is None: return True
        g = d['grid']; c, r = int((x - g['x0']) / g['step']), int((z - g['z0']) / g['step'])
        h = g['h'][min(max(r, 0), g['rows'] - 1) * g['cols'] + min(max(c, 0), g['cols'] - 1)] / 100 - (float(grids['ground'][int((z + 1090) * 2), int((x + 1360) * 2)]) - 256.81)
        if 1.5 < h < H + 1 and (H not in (4.6, 9.4) or poly.buffer(-1.4).contains(p) is False): return True   # surveyed on the ground, or beside the deck's edge
    return False
def add_lamp(x, z, kind, H):
    q = spot(x, z, .2, 2.4, kerb=.15)
    if q is not None and roofed(*q, H): return
    if q is None or any((q[0] - a[0]) ** 2 + (q[1] - a[1]) ** 2 < 36 for a in lamps): return
    d, c, u, _ = nearest(T_road, roads, *q)
    lamps.append([R2(q[0]), R2(q[1]), kind, yaw(c[0] - q[0], c[1] - q[1]) if kind else facing(*q), R2(H)]); take(*q, .3)
for e in tagged:
    if e['tags'].get('highway') != 'street_lamp' or e['type'] != 'node': continue
    x, z = xz(e); d, i = T_pole.query([x, z])
    if d < 3 and 3.4 < poles[i][2] < 12.5: x, z, H = poles[i]
    else: H = None
    dr = nearest(T_main, mains, x, z)[0]
    kind = int(H > 6.5) if H else int(dr < 13 and not on_campus(x, z))
    add_lamp(x, z, kind, np.clip(H, 8.2, 11) if kind and H else 9.4 if kind else 4.6)
osm_lamps = len(lamps)
def rhythm(pts, reach):                          # lamps come in rows of equal height; stray posts do not
    t = cKDTree(pts[:, :2]); out_ = []
    for p in pts:
        d = sorted(math.dist(pts[j][:2], p[:2]) for j in t.query_ball_point(p[:2], reach) if abs(pts[j][2] - p[2]) < .35)[1:]
        out_.append(len(d) if d and d[0] > 9.5 else 0)       # closer rows are railway fittings and fence posts
    return out_
for (x, z, H), k in zip(short, rhythm(short, 38)):
    if k >= 2 and nearest(T_path, paths, x, z)[0] < 6 and (on_campus(x, z) or k >= 4): add_lamp(x, z, 0, H)
for (x, z, H), k in zip(tall, rhythm(tall, 62)):
    if k >= 1 and nearest(T_main, mains, x, z)[0] < 16: add_lamp(x, z, 1, H)
measured = len(lamps)
# Tree crowns hide lamps from the survey: carry the usual 26 m spacing along campus walks that have none.
for l, r in sorted(paths, key=lambda q: -q[0].length):
    if r['bridge'] or l.length < 24: continue
    for k, s in enumerate(np.arange(9, l.length - 5, 26)):
        p, e = l.interpolate(s), l.interpolate(s + .5)
        if not on_campus(p.x, p.y) or any((p.x - a[0]) ** 2 + (p.y - a[1]) ** 2 < 23 ** 2 for a in lamps): continue
        u = np.array([e.x - p.x, e.y - p.y]) * 2; f = (1 if k % 2 else -1) * 2.3
        x, z = p.x - u[1] * f, p.y + u[0] * f
        if nearest(T_path, paths, x, z)[0] > 1.7: add_lamp(x, z, 0, 4.6)
print('measured', measured, 'inferred', len(lamps) - measured)
out['lamps'] = lamps
# Maroon banners hang from the lanterns of the Mall and from the posts along Washington Avenue.
wash = unary_union([l for l, r in roads if 'Washington Avenue' in (r['name'] or '')])
out['banners'] = [[*l[:2], l[3], l[4], l[2]] for l in lamps if on_campus(*l[:2]) and (-268 < l[0] < -184 and -100 < l[1] < 200 or wash.distance(Point(l[0], l[1])) < 13)]
print('lamps', len(lamps), 'from OSM', osm_lamps, 'lanterns', sum(l[2] == 0 for l in lamps))

# ------------------------------------------------------------------ traffic signals, one set per junction

sig = [xz(e) for e in tagged if e['tags'].get('highway') == 'traffic_signals' and e['type'] == 'node']
sig = [p for p in sig if inside_map(*p)]
groups = []
for p in sig:                                    # nodes on each approach of a junction belong together
    g = next((g for g in groups if min(math.dist(p, q) for q in g) < 34), None)
    g.append(p) if g else groups.append([p])
def width_at(x, z, n):
    """Distance from a point on the carriageway to its edge along n."""
    ray = LineString([(x, z), (x + n[0] * 24, z + n[1] * 24)]); near = [drive[i] for i in T_drive.query(ray, 'intersects')]
    c = unary_union(near).intersection(ray) if near else None
    if c is None or c.is_empty: return 4.0
    c = min((g for g in getattr(c, 'geoms', [c])), key=lambda g: g.distance(Point(x, z))); return max(2.5, min(16, c.length))
signals, cabinets = [], []
for gi, g in enumerate(groups):
    C = np.mean(g, 0); arms = {}
    for l, r in mains:
        if l.distance(Point(C)) > 24: continue
        for end, inner in ((l.coords[0], l.interpolate(min(l.length, 14))), (l.coords[-1], l.interpolate(max(0, l.length - 14)))):
            pass
        s = l.project(Point(C))
        for sgn in (-1, 1):                      # every direction in which the street leaves the junction
            t = s + sgn * 30
            if not (0 <= t <= l.length): t = l.length if sgn > 0 else 0
            if abs(t - s) < 12: continue
            q = l.interpolate(t); d = np.array([q.x - C[0], q.y - C[1]]); L = np.hypot(*d)
            if L < 12: continue
            d /= L; a = math.degrees(math.atan2(d[1], d[0]))
            if all(abs((a - b + 180) % 360 - 180) > 38 for b in arms): arms[a] = (d, r)
    base = min(arms) if arms else 0
    for a, (d, r) in arms.items():               # traffic arrives along -d; its signal stands on the far right
        u = -d; right = np.array([-u[1], u[0]])
        far = width_at(*C, u); half = width_at(*(C + u * (far + 4)), right)
        for back in (2.0, 3.5, 5.0):
            q = spot(*(C + u * (far + back) + right * (half + 1.2)), .25, 3.6, kerb=.4)
            if q: break
        if q is None or nearest(T_main, mains, *q)[0] > 17: continue
        reach = float(np.clip(np.dot(C + u * far - np.array(q), -right) + 2.2, 0, 10.5))
        phase = int(round(((a - base) % 180) / 90)) % 2
        signals.append([R2(q[0]), R2(q[1]), yaw(-u[0], -u[1]), R2(reach if reach > 4 else 0), gi, phase]); take(*q, .4)
    if signals and arms:
        q = spot(signals[-1][0] + 2.4, signals[-1][1] + 1.8, .5, 5)
        if q: cabinets.append([R2(q[0]), R2(q[1]), facing(*q)]); take(*q, .7)
out['signals'], out['cabinets'] = signals, cabinets
print('signals', len(signals), 'at', len(groups), 'junctions')

# ------------------------------------------------------------------ stop signs, street names, parking signs

stops = []
for e in tagged:
    if e['tags'].get('highway') != 'stop' or e['type'] != 'node': continue
    x, z = xz(e)
    if not inside_map(x, z): continue
    d, c, u, r = nearest(T_road, roads, x, z)
    ways = [u, -u] if e['tags'].get('direction') == 'both' else [-u if e['tags'].get('direction') == 'backward' else u]
    if 'direction' not in e['tags']:             # heads for the nearer end of its street
        l = next(l for l, q in roads if q is r); ways = [u if l.project(Point(x, z)) > l.length / 2 else -u]
    for u in ways:
        right = np.array([-u[1], u[0]]); w = width_at(x, z, right)
        q = spot(x + right[0] * (w + .9), z + right[1] * (w + .9), .15, 2.4, kerb=.4)
        if q: stops.append([R2(q[0]), R2(q[1]), yaw(-u[0], -u[1])]); take(*q, .3)
out['stops'] = stops

def short_name(n):
    n = re.sub(r'^(Southeast|South|Northeast|North) (.+)$', r'\2 \1', n)
    for a, b in (('Southeast', 'SE'), ('Northeast', 'NE'), ('South', 'S'), ('North', 'N'), ('Avenue', 'Av'), ('Street', 'St'), ('Boulevard', 'Blvd'), ('Parkway', 'Pkwy'), ('Drive', 'Dr'), ('Road', 'Rd'), ('Place', 'Pl'), ('Lane', 'La')): n = re.sub(rf'\b{a}\b', b, n)
    return n
names = []
named = [(l, r) for l, r in roads if r['name'] and r['category'] in ('street', 'major', 'service') and 'Transitway' not in r['name'] and 'Ramp' not in r['name']]
T_named = STRtree([l for l, _ in named]); seen = []
for i, (l, r) in enumerate(named):
    for j in T_named.query(l, 'intersects'):
        m, s = named[j]
        if j <= i or short_name(s['name']) == short_name(r['name']) or r['bridge'] or s['bridge']: continue
        for p in getattr(l.intersection(m), 'geoms', [l.intersection(m)]):
            p = p.centroid; key = tuple(sorted((short_name(r['name']), short_name(s['name']))))
            if any(k == key and math.dist((p.x, p.y), q) < 45 for k, q in seen): continue
            _, _, a, _ = nearest(STRtree([l]), [(l, r)], p.x, p.y); _, _, b, _ = nearest(STRtree([m]), [(m, s)], p.x, p.y)
            if abs(np.dot(a, b)) > .9: continue
            seen.append((key, (p.x, p.y))); placed = 0
            for sa, sb in ((1, 1), (-1, -1)):
                w1, w2 = width_at(p.x + b[0] * sb * 9, p.y + b[1] * sb * 9, a * sa), width_at(p.x + a[0] * sa * 9, p.y + a[1] * sa * 9, b * sb)
                q = spot(p.x + a[0] * sa * (w1 + 1.3) + b[0] * sb * (w2 + 1.3), p.y + a[1] * sa * (w1 + 1.3) + b[1] * sb * (w2 + 1.3), .15, 3.0)
                if q and placed < 2: names.append([R2(q[0]), R2(q[1]), short_name(r['name']), yaw(-a[1], a[0]), short_name(s['name']), yaw(-b[1], b[0])]); take(*q, .3); placed += 1
out['names'] = names
parking = []
for l, r in mains:
    if r['bridge'] or r['category'] == 'major' or l.length < 40: continue
    for s in np.arange(22, l.length - 15, 46):
        q = l.interpolate(s); e = l.interpolate(s + .5); u = np.array([e.x - q.x, e.y - q.y]) * 2; side = 1 if int(s / 46) % 2 else -1; nrm = np.array([-u[1], u[0]]) * side
        w = width_at(q.x, q.y, nrm); p = spot(q.x + nrm[0] * (w + .8), q.y + nrm[1] * (w + .8), .12, 1.6)
        if p: parking.append([R2(p[0]), R2(p[1]), yaw(*(-u * side * -1)), int(rng.integers(0, 3))]); take(*p, .3)
out['parking'] = parking

# ------------------------------------------------------------------ buses

stopsB = []
for e in tagged:
    if e['tags'].get('highway') != 'bus_stop' or e['type'] != 'node': continue
    t = e['tags']; q = spot(*xz(e), .2, 3.0)
    if q: stopsB.append([R2(q[0]), R2(q[1]), facing(*q), t.get('name', ''), t.get('ref', t.get('metcouncil:site_id', '')), ' '.join((t.get('route_ref') or t.get('metcouncil:routes') or '').replace(';', ' ').split())]); take(*q, .4)
out['busStops'] = stopsB
bus_xy = cKDTree([s[:2] for s in stopsB])
shelters = []
canopies = bridges['lrt']['canopies']
solid = STRtree([p for _, p in buildings])
for e in tagged:
    if e['tags'].get('amenity') != 'shelter' or e['tags'].get('shelter_type') == 'picnic_shelter': continue
    if e['type'] == 'node': x, z = xz(e); L, W, ang = 3.8, 1.7, None
    else:
        pts = [(xz(nodes[n]) if isinstance(n, int) else xz(n)) for n in (e.get('geometry') or [n for n in e['nodes'] if n in nodes])]
        if len(pts) < 4: continue
        r = np.array(Polygon(pts).minimum_rotated_rectangle.exterior.coords); a, b = r[1] - r[0], r[2] - r[1]; x, z = r[:4].mean(0)
        if np.hypot(*a) < np.hypot(*b): a, b = b, a
        L, W, ang = np.hypot(*a), np.hypot(*b), a / np.hypot(*a)
    if not inside_map(x, z) or L > 16 or len(T_drive.query(Point(x, z).buffer(.9), 'intersects')): continue
    if any(math.dist(np.mean(c['rect'], 0), (x, z)) < 4 for c in canopies): continue                 # bridges.js draws the station roofs
    if any(math.dist(np.mean(c['rect'], 0), (x, z)) < 9 for c in canopies): W -= 1.5                  # leave a gap to the roof beside it
    i, j = int((z + 1090) * 2), int((x + 1360) * 2); top = float(np.nanpercentile(rise[i - 4:i + 5, j - 4:j + 5], 60)) if W > 4 else 2.5
    d, c, u, _ = nearest(T_road, roads, x, z); u = u if ang is None else ang; nrm = np.array([-u[1], u[0]]); nrm *= np.sign(np.dot(nrm, np.array(c) - (x, z))) or 1
    shelters.append([R2(x), R2(z), yaw(*nrm), R2(np.clip(L, 2.4, 15)), R2(np.clip(W, 1.3, 8)), int(e['tags'].get('bench') != 'no'), R2(np.clip(top, 2.5, 4.3))]); take(x, z, L / 2)
for s in list(stopsB):                            # tagged shelter=yes without a mapped shelter
    pass
out['shelters'] = shelters

# ------------------------------------------------------------------ seats, racks, bins, hydrants, boxes

benches = []
for e in tagged:
    if e['tags'].get('amenity') != 'bench' or e['type'] != 'node': continue
    t = e['tags']; q = spot(*xz(e), .55, 2.4)
    if q: benches.append([R2(q[0]), R2(q[1]), facing(*q), 1 if t.get('material') == 'stone' or t.get('backrest') == 'no' or (96 < q[0] < 121 and -45 < q[1] < -34) else 0]); take(*q, 1.0)   # the last: granite seats between the Spannungsfeld figures
out['benches'] = benches
racks = []
def add_rack(x, z, cap, u=None):
    n = int(np.clip(round(cap / 2), 1, 14)); L = n * .92
    q = spot(x, z, min(.8, L / 2), 2.6)
    if q is None: return
    if u is None:
        i = int(T_b.nearest(Point(q))); p = ground_b[i]; d = p.exterior.distance(Point(q))
        if d < 9:                                  # racks run along the wall beside them
            s = p.exterior.project(Point(q)); a, b = p.exterior.interpolate(s - .6), p.exterior.interpolate(s + .6); u = np.array([b.x - a.x, b.y - a.y])
        else: u = min((nearest(T_path, paths, *q), nearest(T_road, roads, *q)), key=lambda r: r[0])[2]
        u = u / max(np.hypot(*u), 1e-9)
    if any(q[0] - 6 < o[0] < q[0] + 6 and math.dist(q, o[:2]) < 1.7 for o in racks): return
    while n > 1 and not all(clear(q[0] + u[0] * f, q[1] + u[1] * f, .5) for f in np.arange(-(n - 1) * .46, n * .46, .92)): n -= 1
    bikes = [int(rng.integers(1, 6)) if rng.random() < (.66 if on_campus(x, z) else .45) else 0 for _ in range(n)]
    racks.append([R2(q[0]), R2(q[1]), yaw(-u[1], u[0]), n, ''.join(map(str, bikes))])
    for f in np.linspace(-1, 1, max(2, n)): take(q[0] + u[0] * f * n * .46, q[1] + u[1] * f * n * .46, .85)
for e in tagged:
    if e['tags'].get('amenity') != 'bicycle_parking': continue
    cap = re.match(r'\d+', e['tags'].get('capacity', '')); cap = int(cap[0]) if cap else 8
    if e['type'] == 'node': add_rack(*xz(e), cap)
    else:
        pts = [xz(nodes[n]) for n in e.get('nodes', []) if n in nodes]
        if len(pts) < 2: continue
        r = LineString(pts); c = r.centroid; a = np.array(pts[1]) - pts[0]
        if len(pts) > 3:
            k = np.array(r.minimum_rotated_rectangle.exterior.coords) if r.minimum_rotated_rectangle.geom_type == 'Polygon' else np.array(pts + pts); a = max((k[1] - k[0], k[2] - k[1]), key=lambda v: np.hypot(*v))
        add_rack(c.x, c.y, min(cap, 2 * np.hypot(*a) / .9), a / max(np.hypot(*a), 1e-9))
out['racks'] = racks
for key, test, r in (('bins', ('amenity', 'waste_basket'), .3), ('hydrants', ('emergency', 'fire_hydrant'), .2), ('mail', ('amenity', 'post_box'), .35), ('bollards', ('barrier', 'bollard'), .12)):
    L = []
    for e in tagged:
        if e['tags'].get(test[0]) != test[1] or e['type'] != 'node': continue
        x, z = xz(e); q = (x, z) if key == 'bollards' and inside_map(x, z) and not len(T_b.query(Point(x, z), 'intersects')) else spot(x, z, r, 3)
        if q: L.append([R2(q[0]), R2(q[1]), facing(*q)]); take(*q, r)
    out[key] = L
# Paper boxes stand beside the busier Dinkytown and Stadium Village stops, planters and litter bins on the malls.
boxes = []
for i, s in enumerate(stopsB):
    if i % (5 if on_campus(*s[:2]) else 2): continue
    c, n = math.cos(s[2]), math.sin(s[2]); q = spot(s[0] + c * 3, s[1] - n * 3, .5, 2.2)
    if q: boxes.append([R2(q[0]), R2(q[1]), s[2]]); take(*q, .8)
out['boxes'] = boxes

# ------------------------------------------------------------------ building signs, phones, map kiosks

entr = [xz(nodes[e['id']]) for e in tagged if e['tags'].get('entrance') in ('yes', 'main', 'entrance') and e['type'] == 'node']
T_e = cKDTree(entr) if entr else None
halls, done = [], set()
UMN = re.compile(r'\b(Hall|Laborator|Library|Center|Building|Museum|Tower|Armory|Union|Northrop|Arena|School of|Sciences|Engineering|Stadium)\b')
NOT = re.compile(r'Apartment|Fraternity|Sorority|Church|Hillel|Hilton|Inn\b|Court|Varsity|Office Park|Red Cross|Fire|Elementary|Riverside Plaza|Ramp|Parking|Hub|Mall|Augsburg|Theatre|Cube|Fairview|Coffeehouse|Ronald|Cedar|Lutheran|Hiawatha|Community|Village|Anderson Music|Augsburg')
for b, p in buildings:
    nm = b.get('name') or ''
    if not nm or nm in done or NOT.search(nm) or not (b.get('bldgNum') or (UMN.search(nm) and b['district'] in ('Northrop Mall & Engineering', 'Northrop Mall', 'Historic Knoll District', 'Health Sciences & Superblock', 'Health Sciences', 'Science & Engineering', 'East Bank Riverfront', 'West Bank Arts Quarter'))): continue
    if p.area < 250: continue
    door = [entr[i] for i in T_e.query_ball_point([p.centroid.x, p.centroid.y], 110) if p.exterior.distance(Point(entr[i])) < 1.5]
    if door: a = min(door, key=lambda q: nearest(T_path, paths, *q)[0]); a = Point(a)
    else:
        i = min(range(len(paths)), key=lambda i: p.distance(paths[i][0]) if paths[i][1]['points'] else 9e9); s = paths[i][0]; a = p.exterior.interpolate(p.exterior.project(s.interpolate(s.project(p.centroid))))
    s = p.exterior.project(a); e1, e2 = p.exterior.interpolate(s - .5), p.exterior.interpolate(s + .5); u = np.array([e2.x - e1.x, e2.y - e1.y]); u /= max(np.hypot(*u), 1e-9); nrm = np.array([-u[1], u[0]])
    if p.contains(Point(a.x + nrm[0] * .5, a.y + nrm[1] * .5)): nrm = -nrm
    for out_ in (5.5, 4, 7.5, 3):
        q = spot(a.x + nrm[0] * out_ + u[0] * 4.2, a.y + nrm[1] * out_ + u[1] * 4.2, .8, 2.4, kerb=.5)
        if q: break
    if q is None: continue
    if nearest(T_path, paths, *q)[0] < 1.6: q = spot(q[0] + u[0] * 2.2, q[1] + u[1] * 2.2, .8, 2.0) or q
    halls.append([R2(q[0]), R2(q[1]), yaw(*nrm), nm, b.get('address') or '']); take(*q, 1.1); done.add(nm)
out['halls'] = halls
phones = []
for x, z, kind, a, H in lamps:                    # blue-light phones: known to exist, exact places are not published
    if kind or not on_campus(x, z) or any(math.dist((x, z), p[:2]) < 135 for p in phones): continue
    q = spot(x + 1.6, z + 1.2, .3, 2.4)
    if q: phones.append([R2(q[0]), R2(q[1]), facing(*q)]); take(*q, .5)
out['phones'] = phones
kiosks = []
for x, z in ((-196, -120), (-257, 78), (-214, 128), (155, -16), (-330, -330), (-705, 330), (-850, 395), (300, 60)):
    q = spot(x, z, .8, 9)
    if q: kiosks.append([R2(q[0]), R2(q[1]), facing(*q)]); take(*q, 1.2)
out['kiosks'] = kiosks

# ------------------------------------------------------------------ flags, gates, tables seen from the air, Scholars Walk

flags = []
for e in art:
    t = e.get('tags') or {}
    if t.get('man_made') != 'flagpole' or e['type'] != 'node': continue
    x, z = xz(e); nm = t.get('flag:name', '')
    kind = 0 if t.get('country') == 'US' else 1 if nm == 'Minnesota' else 2 if t.get('flag:colour') == 'maroon' else 3
    i, j = int((z + 1090) * 2), int((x + 1360) * 2); roof = t.get('location') == 'roof'
    top = float(np.nanmax(grids['top'][i - 2:i + 3, j - 2:j + 3])) - 256.81     # tip of the pole
    flags.append([R2(x), R2(z), kind, int(roof), int('POW' in nm), R2(top)])
out['flags'] = flags
gates = []
for e in tagged:
    if e['tags'].get('barrier') not in ('lift_gate',) or e['type'] != 'node': continue
    x, z = xz(e)
    if not inside_map(x, z): continue
    d, c, u, r = nearest(T_road, roads, x, z); right = np.array([-u[1], u[0]]); w = width_at(*c, right)
    if w < 9: gates.append([R2(c[0] + right[0] * (w + .5)), R2(c[1] + right[1] * (w + .5)), yaw(*u), R2(min(w * 2, 6))])
out['gates'] = gates
# Umbrella tables on the McNamara lawn (NAIP aerial: white and red canopies).
out['tables'] = [[328.5, 26.8, 0], [331.5, 35.6, 0], [334.6, 29.8, 1], [325.0, 35.2, 1], [343.4, 41.0, 1]]
# Coffman's Fountain Terrace: six 2 m umbrellas around the fountain (LiDAR).
out['tables'] += [[-231.0, 231.4, 2], [-230.9, 236.0, 2], [-230.5, 242.2, 2], [-217.3, 231.2, 2], [-217.2, 235.7, 2], [-217.2, 242.2, 2]]
# Northrop plaza: cafe tables where the aerial shows them (kind 3: steel table and chairs, 4: with a parasol).
NORTHROP = [(610, 175), (705, 165), (825, 222), (445, 230), (1075, 212), (1185, 135), (910, 262), (597, 275), (735, 290), (1190, 262), (1015, 322), (355, 340), (600, 405), (730, 390),
            (895, 408), (1072, 400), (1172, 398), (330, 440), (482, 460), (597, 520), (663, 508), (850, 522), (1020, 525), (1190, 525), (472, 552), (1100, 325), (985, 210), (800, 310)]
out['tables'] += [[R2(-252 + u / 32), R2(-130 + v / 32), 4 if k % 5 == 2 else 3] for k, (u, v) in enumerate(NORTHROP)]
# Monuments along Scholars Walk; the walk is mapped, their spacing is not.
walk = [l for l, r in paths if r['name'] == "Scholar's Walk"]; monuments = []
for l in walk:
    for k, s in enumerate(np.arange(12, l.length - 8, 26)):
        p = l.interpolate(s); q = l.interpolate(s + .5); u = np.array([q.x - p.x, q.y - p.y]) * 2; side = 1 if k % 2 else -1
        if -52 < p.x < 44 or -246 < p.x < -184: continue      # Wall of Discovery; open lawn of the mall
        g = spot(p.x - u[1] * side * 2.9, p.y + u[0] * side * 2.9, .4, 1.2)
        if g: monuments.append([R2(g[0]), R2(g[1]), yaw(u[1] * side, -u[0] * side), k % 3]); take(*g, .6)
out['monuments'] = monuments

# ------------------------------------------------------------------ what else stands about (drawn by statues.js)
# Kinds and streets are what this part of Minneapolis has; the exact spots are inferred, not surveyed.

extras = {k: [] for k in ('pay', 'space', 'planter', 'utility', 'barrel', 'barricade', 'cone', 'dumpster', 'scooter', 'bistro')}
def put(kind, x, z, a, r, reach=1.6, **k):
    q = spot(x, z, r, reach, **k)
    if q: extras[kind].append([R2(q[0]), R2(q[1]), a]); take(*q, r + .1)
    return q
# Metered kerbs: numbered posts by the bays and a pay station for each block side.
METERED = re.compile(r'Washington Avenue|University Avenue|4th Street|5th Street|14th Avenue|15th Avenue|13th Avenue|Oak Street|Harvard|Delaware|Church Street|Pleasant|Ontario|Huron|Fulton|Essex|Cedar Avenue|19th Avenue|Riverside|Erie|Walnut|Beacon|Union Street|Pillsbury')
bays = [(x, z) for x, z, a in streets['curbside'] if inside_map(x, z) and METERED.search(nearest(T_road, roads, x, z)[3]['name'] or '')]
stations = []
for x, z in bays:
    d, c, u, r = nearest(T_road, roads, x, z)
    n = np.array([x - c[0], z - c[1]]); n /= max(np.hypot(*n), 1e-9)
    w = width_at(x, z, n); turn = yaw(-n[0], -n[1])
    q = put('space', x + n[0] * (w + .55) + u[0] * 2.6, z + n[1] * (w + .55) + u[1] * 2.6, turn, .08, .8, kerb=.25)
    if q and all(math.dist(q, s) > 62 for s in stations) and put('pay', q[0] + u[0] * 2.4 + n[0] * .3, q[1] + u[1] * 2.4 + n[1] * .3, turn, .3, 1.6): stations.append(q)
# Bins by the main doors and at bus stops; two to a set, litter and recycling.
for x, z, a, *_ in halls + stopsB:
    if any(math.dist((x, z), b[:2]) < 24 for b in out['bins']): continue
    q = spot(x + math.cos(a) * 2.6, z - math.sin(a) * 2.6, .55, 2.6)
    if q: out['bins'].append([R2(q[0]), R2(q[1]), a]); take(*q, .7)
# Planters in front of shops and on the paved forecourts.
paved = STRtree(hard := [p for k in ('walk', 'concrete', 'brick') for p in polys(k)])
for b, p in buildings:
    near_shops = b['district'] in ('Dinkytown', 'Stadium Village') and not b.get('bldgNum')
    if (b.get('minHeight') or 0) > 1 or not (near_shops or b.get('isLandmark')) or p.area < 180: continue
    for x, z, *_ in (b.get('entrances') or [])[:2]:
        pt = Point(x, z); s = p.exterior.project(pt); e1, e2 = p.exterior.interpolate(s - .5), p.exterior.interpolate(s + .5); u = np.array([e2.x - e1.x, e2.y - e1.y]); u /= max(np.hypot(*u), 1e-9)
        if nearest(T_road if near_shops else T_path, roads if near_shops else paths, x, z)[0] > 16: continue
        nrm = np.array([-u[1], u[0]]); nrm = -nrm if p.contains(Point(x + nrm[0] * .5, z + nrm[1] * .5)) else nrm
        for side in (-1, 1):
            q = (x + nrm[0] * .95 + u[0] * side * 2.1, z + nrm[1] * .95 + u[1] * side * 2.1)
            if len(paved.query(Point(q), 'intersects')): put('planter', *q, yaw(*nrm), .42, .8, wall=.05)
# Pad-mounted transformers at the backs of larger buildings.
for b, p in sorted(buildings, key=lambda q: -q[1].area):
    if len(extras['utility']) >= 70: break
    if (b.get('minHeight') or 0) > 1 or p.area < 700: continue
    best = None
    for s in np.arange(3, p.exterior.length, 7):
        a_, c = p.exterior.interpolate(s), p.exterior.interpolate(s + .5); u = np.array([c.x - a_.x, c.y - a_.y]) * 2; n = np.array([-u[1], u[0]])
        if p.contains(Point(a_.x + n[0], a_.y + n[1])): n = -n
        x, z = a_.x + n[0] * 2.2, a_.y + n[1] * 2.2
        if not inside_map(x, z) or not clear(x, z, 1.0) or nearest(T_path, paths, x, z)[0] < 3.5: continue
        score = abs(nearest(T_road, roads, x, z)[0] - 11)
        if best is None or score < best[0]: best = (score, x, z, yaw(*n))
    if best and best[0] < 9: put('utility', best[1], best[2], best[3], 1.0, .5)
# Dumpsters by the service lanes behind buildings, two-seat tables outside shops, hired scooters by busy stops.
lanes = [l for l, r in roads if r['category'] == 'service']; T_lane = STRtree(lanes)
for b, p in sorted(buildings, key=lambda q: -q[1].area):
    if len(extras['dumpster']) >= 46: break
    if (b.get('minHeight') or 0) > 1 or p.area < 350: continue
    best = None
    for s in np.arange(2, p.exterior.length, 5):
        a_, c = p.exterior.interpolate(s), p.exterior.interpolate(s + .5); u = np.array([c.x - a_.x, c.y - a_.y]) * 2; n = np.array([-u[1], u[0]])
        if p.contains(Point(a_.x + n[0], a_.y + n[1])): n = -n
        x, z = a_.x + n[0] * 1.5, a_.y + n[1] * 1.5; q = Point(x, z); near_ = lanes[int(T_lane.nearest(q))].distance(q)
        if near_ > 9 or not inside_map(x, z) or not clear(x, z, .95, wall=.2) or nearest(T_main, mains, x, z)[0] < 20 or nearest(T_path, paths, x, z)[0] < 3: continue
        if best is None or near_ < best[0]: best = (near_, x, z, yaw(*n))
    if best: put('dumpster', *best[1:], .9, .4, wall=.2)
for b, p in buildings:
    if (b.get('minHeight') or 0) > 1 or b['district'] not in ('Dinkytown', 'Stadium Village') or b.get('bldgNum') or not any(b.get(k) for k in ('shops', 'shop', 'entrances')): continue
    for x, z, *_ in (b.get('entrances') or [])[:1]:
        pt = Point(x, z); s = p.exterior.project(pt); e1, e2 = p.exterior.interpolate(s - .5), p.exterior.interpolate(s + .5); u = np.array([e2.x - e1.x, e2.y - e1.y]); u /= max(np.hypot(*u), 1e-9)
        nrm = np.array([-u[1], u[0]]); nrm = -nrm if p.contains(Point(x + nrm[0] * .5, z + nrm[1] * .5)) else nrm
        if nearest(T_road, roads, x, z)[0] > 15 or len(extras['bistro']) > 60: continue
        for k in (3.6, 5.7):
            q = (x + nrm[0] * 1.15 + u[0] * k, z + nrm[1] * 1.15 + u[1] * k)
            if len(paved.query(Point(q), 'intersects')): put('bistro', *q, yaw(*nrm), .6, .3, wall=.1)
busy = sorted(stopsB, key=lambda s: -len(s[5].split()))[:9] + [[-262, 60, 0], [-190, -60, 0], [-140, -500, 0], [310, -60, 0], [-60, 20, 0]]
for s in busy:
    c, n = math.cos(s[2]), math.sin(s[2])
    for k in range(4): put('scooter', s[0] - c * (3.2 + k * .55), s[1] + n * (3.2 + k * .55), R2(s[2] + .12 * (k % 3 - 1)), .16, .5)
# Two small sidewalk repairs: barricades at the ends, barrels and cones along the edge (invented places).
for x, z, a in ((-283, -575, 1.0), (300, 188, 0)):
    d, c, u, r = nearest(T_road, roads, x, z); n = np.array([x - c[0], z - c[1]]); n /= max(np.hypot(*n), 1e-9); w = width_at(*c, n)
    for k in range(6): put('barrel' if k % 2 == 0 else 'cone', c[0] + n[0] * (w + .7) + u[0] * k * 1.9, c[1] + n[1] * (w + .7) + u[1] * k * 1.9, 0, .28, .6, kerb=.1)
    for k in (-1.2, 11): put('barricade', c[0] + n[0] * (w + 1.6) + u[0] * k, c[1] + n[1] * (w + 1.6) + u[1] * k, yaw(*u), .5, 1.2, kerb=.1)
out['extras'] = extras
print('extras', {k: len(v) for k, v in extras.items()})

in_road = lambda q: bool(len(T_drive.query(Point(q[0], q[1]), 'intersects')))
for key in ('bollards', 'gates'): out[key] = [q for q in out[key] if not in_road(q)]
# Posts and bins stand beside a walk, never in the middle of it.
from clear_ways import Ways
ways, moved, gone = Ways(campus), 0, 0
for key in ('lamps', 'banners', 'signals', 'cabinets', 'stops', 'names', 'parking', 'busStops', 'benches', 'bins', 'hydrants', 'mail', 'boxes', 'phones', 'tables', 'flags'):
    kept = []
    for q in out[key]:
        rest = q[2:] if not isinstance(q, dict) else None
        p = ways.aside(q[0], q[1], .75, 2.0, 2.0, lambda x, z: bool(len(T_drive.query(Point(x, z), 'intersects'))))
        if p is None: gone += 1; p = q[0], q[1]
        moved += p != (q[0], q[1]); kept.append([*p, *rest])
    out[key] = kept
print('moved off the ways', moved, 'no better place for', gone)
for k, v in out.items(): print(f'{k:10s} {len(v)}')
(HERE / 'props.json').write_text(json.dumps(out, separators=(',', ':'), ensure_ascii=False))
print('props.json', (HERE / 'props.json').stat().st_size)
