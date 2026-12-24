#!/usr/bin/env python3
"""Where vehicles and cyclists travel -> traffic.json.

Reads osm_raw.json (tags), campus_data.json (road lines) and street_surfaces.json (measured lane positions;
run build_streets.py first). Trips run between the edges of the map along the painted lanes, legal turns included.
They are chosen one by one so that together they come close to the wanted flow on every street: the flows are
rough guesses from published daily counts, not measurements. Needs numpy and scipy.
"""
import heapq, json, math, os, re
from collections import defaultdict
import numpy as np
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
read = lambda f: json.load(open(f'{HERE}/{f}'))
CLAT, CLON = 44.9748, -93.2325
MLAT, MLON = 111132.0, 111319.5 * math.cos(math.radians(CLAT))
STEP = 2.0
cross = lambda a, b: a[0] * b[1] - a[1] * b[0]
FLOW = [  # daily vehicles, both ways together
    ('Huron', 21000), ('University Avenue|University Ave', 15000), ('4th Street Southeast', 14000), ('Cedar Avenue', 15000), ('Washington', 11000), ('Riverside', 9000), ('15th Avenue', 11000),
    ('Oak Street', 8000), ('19th Avenue', 6000), ('River Parkway|River Road', 6000), ('10th Avenue', 7000), ('Fulton', 5000), ('Harvard|Pleasant|Church|Pillsbury|Delaware|Ontario|Walnut|5th Street|14th Avenue|23rd|25th|27th|Como|8th Street|Franklin|4th Street', 3000), ('', 700)]
LIMIT = {'motorway': 0, 'motorway_link': 0, 'trunk': 0}

raw = read('osm_raw.json')['elements']; osm = {e['id']: e.get('tags', {}) for e in raw if e['type'] == 'way'}
nodes = {e['id']: ((e['lon'] - CLON) * MLON, -(e['lat'] - CLAT) * MLAT) for e in raw if e['type'] == 'node'}
roads = read('campus_data.json')['roads']; streets = read('street_surfaces.json')
strips = [(s[0], int(s[1]), np.array(s[2:]).reshape(-1, 2)) for s in streets['lanes']]
deck_strips = [p for w, f, p in strips if f & 1]
rng = np.random.default_rng(5)


def deck_offsets(p):
    """Lane positions painted on a bridge, read back from the lane strips."""
    L = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]; m = [np.interp(L[-1] / 2, L, p[:, k]) for k in (0, 1)]; i = min(len(p) - 2, int(np.searchsorted(L, L[-1] / 2)) - 1 if len(p) > 2 else 0); i = max(0, i)
    u = (p[i + 1] - p[i]) / max(1e-6, np.hypot(*(p[i + 1] - p[i]))); out = []
    for q in deck_strips:
        d = np.diff(q, axis=0); l2 = (d ** 2).sum(1); t = np.clip(((m - q[:-1]) * d).sum(1) / np.maximum(l2, 1e-9), 0, 1); c = q[:-1] + d * t[:, None]; e = np.hypot(*(c - m).T); k = e.argmin()
        if e[k] < 12 and abs(d[k] @ u) > .95 * math.sqrt(l2[k]): out.append(round(float((c[k] - m) @ [-u[1], u[0]]), 2))
    return sorted(set(out))


# --------------------------------------------------------------------------- the network

edges = defaultdict(dict)       # node -> node -> dict(line, lanes from right to left, name, bridge, oneway group)
bikes = defaultdict(dict)
key = lambda p: (round(p[0], 1), round(p[1], 1))


def link(net, m, n, **e):
    if m != n and (n not in net[m] or e["cost"] < net[m][n]["cost"]): net[m][n] = e


for r in roads:
    t = osm.get(r.get('way'), {}); hw = t.get('highway', ''); p = np.array(r['points'], float); name = r['name'] or ''
    if t.get('layer', '0').startswith('-') and t.get('tunnel') == 'yes' or len(p) < 2: continue
    if r['category'] in ('major', 'street') and hw not in LIMIT:
        tag = t.get('lanes', ''); one = t.get('oneway') in ('yes', '1', '-1') or t.get('junction') == 'roundabout'
        n = max(1 if one else 2, int(tag) if tag.isdecimal() and int(tag) else (4 if r['category'] == 'major' and not one else 2))
        lanes = streets['laneOffsets'].get('%d:%g,%g' % (r.get('way', 0), *r['points'][0])) or (deck_offsets(p) if r['bridge'] else None)
        if not lanes or len(lanes) != n: lanes = [(i - (n - 1) / 2) * 3.2 for i in range(n)]
        fwd = n if one else min(n - 1, int(t.get('lanes:forward', '0') or 0) or max(1, n // 2))
        ways = [(1, lanes[n - fwd:][::-1])] + ([] if one else [(-1, [-x for x in lanes[:n - fwd]])])
        if t.get('oneway') == '-1': ways = [(-1, [-x for x in lanes])]
        shut = t.get('motor_vehicle') == 'no' or t.get('access') in ('no', 'private')
        gap = abs(lanes[1] - lanes[0]) if n > 1 else 3.2
        flow = next(f for s, f in FLOW if re.search(s, name)) / 2 * (1 if not one or not re.search('University|4th Street S', name) else 1.6)
        for d, off in ways:
            q = p[::d]; side = {1: 'right', -1: 'left'}[d]
            lane = any(str(t.get(k, '')).startswith(('lane', 'track')) for k in ('cycleway', 'cycleway:both', f'cycleway:{side}'))
            separate = 'separate' in (t.get('cycleway', ''), t.get('cycleway:both', ''), t.get(f'cycleway:{side}', ''))
            for a, b in zip(q, q[1:]):
                L = float(np.hypot(*(b - a)))
                if L < .05: continue
                if not shut: link(edges, key(a), key(b), a=a, b=b, L=L, off=off, name=name, bridge=bool(r['bridge']), cost=L * (1 if r['category'] == 'major' or flow > 2500 else 1.7), flow=flow / len(off), slow=flow < 1000)
                if hw not in ('trunk',) and not separate: link(bikes, key(a), key(b), a=a, b=b, L=L, off=[max(off[0], .4) + (gap / 2 + .85 if lane else .9)], name=name, bridge=bool(r['bridge']), cost=L * (.55 if lane else 1.6 if flow < 1000 else 3), flow=1 if lane else .12, slow=True)
for w in raw:  # paths open to bicycles
    t = w.get('tags', {}); hw = t.get('highway', ''); name = t.get('name', '')
    if w['type'] != 'way' or not (hw == 'cycleway' or t.get('bicycle') in ('designated', 'yes') and hw in ('path', 'footway', 'pedestrian')) or 'Gopher Way' in name or t.get('level', '0') not in ('0', '') or t.get('tunnel') == 'yes' or t.get('indoor') == 'yes': continue
    p = np.array([nodes[n] for n in w['nodes'] if n in nodes]); one = t.get('oneway') == 'yes'; flow = 1.0 if hw == 'cycleway' else .5
    for a, b in zip(p, p[1:]):
        L = float(np.hypot(*(b - a)))
        for d, (s, e) in enumerate(((a, b), (b, a))):
            if L > .05 and not (one and d): link(bikes, key(s), key(e), a=s, b=e, L=L, off=[.05 if one else .75], name=name, bridge=t.get('bridge') == 'yes', cost=L * (.6 if hw == 'cycleway' else .9), flow=flow, slow=True)

# --------------------------------------------------------------------------- trips


def care(p):
    """How much a street matters: most on campus and in Dinkytown, little at the far edges of the map."""
    d = math.hypot(max(0, -1150 - p[0], p[0] - 650), max(0, -700 - p[1], p[1] - 420)); return max(.06, 1 - d / 260)


def shortest(net, start):
    """Cheapest ways from start, searched over directed links so that U-turns and hairpins can be refused."""
    dist, prev, heap, best = {}, {}, [(0, (None, start))], {}
    while heap:
        c, s = heapq.heappop(heap)
        if s in best: continue
        best[s] = c; a, b = s
        for n, e in net[b].items():
            if a is not None:
                p = net[a][b]; cs = ((p['b'] - p['a']) @ (e['b'] - e['a'])) / (p['L'] * e['L'])
                if cs < -.45: continue
                extra = 0 if cs > .75 else 25
            else: extra = 0
            q = (b, n); k = c + e['cost'] + extra
            if q not in best and k < dist.get(q, 1e18): dist[q] = k; prev[q] = s; heapq.heappush(heap, (k, q))
    return best, prev


def walk_back(prev, s):
    out = [s]
    while s in prev: s = prev[s]; out.append(s)
    return [q for q in out[::-1] if q[0] is not None]


def choose(net, gates, budget, minimum):
    """Trips that best fill what is still missing on the network, one after another."""
    trips = []; ends = {}
    for g in gates:
        best, prev = shortest(net, g)
        for h in gates:
            if h == g: continue
            c = [(best[s], s) for s in best if s[1] == h]
            if c:
                path = walk_back(prev, min(c)[1]); L = sum(net[a][b]['L'] for a, b in path)
                if L > minimum: trips.append((path, L))
    left = {(a, b): net[a][b]['flow'] * len(net[a][b]['off']) * care(a) for a in net for b in net[a]}; out = []
    for _ in range(budget):
        score = [sum(max(0, left[e]) * net[e[0]][e[1]]['L'] for e in p) / L ** .9 for p, L in trips]
        if not score: break
        k = int(np.argmax(score)); p, L = trips[k]; f = float(np.percentile([net[a][b]['flow'] for a, b in p], 60)); out.append((p, L, f))
        for e in p: left[e] -= f
    return out


T_ = read('terrain.json'); BOX = (T_['x0'] + 4, T_['z0'] + 4, T_['x0'] + (T_['cols'] - 1) * T_['step'] - 4, T_['z0'] + (T_['rows'] - 1) * T_['step'] - 4)
def surveyed(P, B, S):
    """Only inside the survey is the height of the ground known."""
    ok = (P[:, 0] > BOX[0]) & (P[:, 1] > BOX[1]) & (P[:, 0] < BOX[2]) & (P[:, 1] < BOX[3]); i = np.flatnonzero(ok); a, b = i[0], i[-1] + 1
    return P[a:b], B[a:b], S[a:b]


def polyline(net, path, pick):
    """Follow the lanes: right lane before a right turn, left lane before a left turn, otherwise the trip's own habit."""
    E = [net[a][b] for a, b in path]; u = [(e['b'] - e['a']) / e['L'] for e in E]; runs = [[0]]
    for i in range(1, len(E)):
        # A turn is a bend of more than about 35 degrees into another street
        c = float(cross(u[i - 1], u[i])); runs.append([i]) if u[i - 1] @ u[i] < .82 and (E[i]['name'] != E[i - 1]['name'] or u[i - 1] @ u[i] < .5) else runs[-1].append(i)
    bend = [0] + [float(np.sign(cross(u[r[0] - 1], u[r[0]]))) for r in runs[1:]] + [0]; lines = []
    for k, r in enumerate(runs):
        P, O, B, S = [], [], [], []; s = 0; total = sum(E[i]['L'] for i in r)
        for i in r:
            e = E[i]; n = max(1, round(e['L'] / STEP)); m = len(e['off'])
            for j in range(n):
                to_go = total - s; want = pick * (m - 1)
                if to_go < 85 and bend[k + 1]: want = 0 if bend[k + 1] > 0 else m - 1  # y points south, so + turns right
                elif s < 30 and bend[k]: want = 0 if bend[k] > 0 else m - 1
                P.append(e['a'] + (e['b'] - e['a']) * j / n); O.append(e['off'][int(round(want))]); B.append(e['bridge']); S.append(e['slow']); s += e['L'] / n
        P.append(E[r[-1]]['b']); O.append(O[-1]); B.append(B[-1]); S.append(S[-1]); P, O = np.array(P), np.array(O, float)
        w = np.hanning(17)[1:-1]; w /= w.sum()  # change lanes over some 30 m
        O = np.convolve(np.pad(O, 7, 'edge'), w, 'valid'); T = np.gradient(P, axis=0) if len(P) > 1 else np.array([u[r[0]]]); T /= np.maximum(np.hypot(*T.T), 1e-6)[:, None]
        lines.append((P + np.c_[-T[:, 1], T[:, 0]] * O[:, None], np.array(B), np.array(S)))
    P, B, S = lines[0]
    for (Q, B2, S2), b in zip(lines[1:], bend[1:]):
        # Leave the lane before the corner, join the next one after it, and round what lies between
        def cut(line, d):
            s = np.r_[0, np.cumsum(np.hypot(*np.diff(line, axis=0).T))]; return max(1, min(len(line) - 1, int(np.searchsorted(s, d))))
        i = P[-1] - P[-2] if len(P) > 1 else Q[0] - P[-1]; o = Q[1] - Q[0]; i /= np.hypot(*i) + 1e-9; o /= np.hypot(*o) + 1e-9; den = float(cross(i, o)); r = 7.0 if b > 0 else 10.0
        X = P[-1] + i * (float(cross(Q[0] - P[-1], o)) / den) if abs(den) > .3 else (P[-1] + Q[0]) / 2
        ka, kb = cut(P[::-1], r + max(0, (P[-1] - X) @ i)), cut(Q, r + max(0, (X - Q[0]) @ o)); A, C = P[:-ka], Q[kb:]
        if len(A) < 2 or len(C) < 2: P = np.r_[P, Q]; B = np.r_[B, B2]; S = np.r_[S, S2]; continue
        n = max(3, int(np.hypot(*(C[0] - A[-1])) / 1.6)); t = np.linspace(0, 1, n + 1)[1:-1, None]; Z = (1 - t) ** 2 * A[-1] + 2 * t * (1 - t) * X + t ** 2 * C[0]
        P = np.r_[A, Z, C]; B = np.r_[B[:-ka], np.repeat(B2[0], len(Z)), B2[kb:]]; S = np.r_[S[:-ka], np.repeat(S2[0], len(Z)), S2[kb:]]
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(P, axis=0).T))]; ok = np.r_[True, np.diff(s) > 1e-6]; P, B, S, s = P[ok], B[ok], S[ok], s[ok]
    g = np.linspace(0, s[-1], max(3, round(s[-1] / STEP) + 1)); out = np.c_[np.interp(g, s, P[:, 0]), np.interp(g, s, P[:, 1])]; near = np.clip(np.searchsorted(s, g), 0, len(s) - 1)
    for _ in range(3): out[1:-1] = (out[:-2] + 2 * out[1:-1] + out[2:]) / 4
    return surveyed(out, B[near], S[near])


# Edges of the map: where a street leaves the model
P = np.array([p for r in roads for p in r['points']]); X0, Z0 = P.min(0); X1, Z1 = P.max(0)
def neat(p):
    """Every other point, as differences in centimetres."""
    q = np.round(np.r_[p[:-1:2], p[-1:]] * 100).astype(int); return [int(v) for v in np.diff(q, axis=0, prepend=[[0, 0]]).ravel()]
def frontier(net, margin, spread):
    """Points on the outermost streets in both directions, so that one-way pairs are found too."""
    deg = defaultdict(set)
    for a in net:
        for b in net[a]: deg[a].add(b); deg[b].add(a)
    ends = [n for n in deg if len(deg[n]) == 1]; got = []
    for n in sorted(ends):
        if min(n[0] - X0, X1 - n[0], n[1] - Z0, Z1 - n[1]) < margin and all(math.dist(n, m) > spread for m in got): got.append(n)
    return got

out = {'cars': [], 'bikes': []}; info = defaultdict(float)
gates = frontier(edges, 560, 6); print('gates', len(gates))
def usual(net, p): t = defaultdict(float); [t.__setitem__(net[a][b]['name'], t[net[a][b]['name']] + net[a][b]['L']) for a, b in p]; return max(t, key=t.get)
for k, (p, L, f) in enumerate(choose(edges, gates, 64, 350)):
    line, B, S = polyline(edges, p, [0, 1, .5][k % 3]); name = usual(edges, p)
    for a, b in p: info[edges[a][b]['name']] += f * edges[a][b]['L']
    out['cars'].append(dict(name=name, flow=round(f), points=line, bridge=B, slow=S))
gates = frontier(bikes, 1200, 45); rng.shuffle(gates); gates = gates[:130]; print('bike gates', len(gates))
for k, (p, L, f) in enumerate(choose(bikes, [tuple(g) for g in gates], 40, 350)):
    line, B, S = polyline(bikes, p, 0); out['bikes'].append(dict(name=usual(bikes, p), points=line, bridge=B, slow=S))

# Where trips cross or merge: [distance along this trip, other trip, distance along that one]
R = out['cars']; pts = np.concatenate([np.array(r['points']) for r in R]); who = np.concatenate([np.full(len(r['points']), i) for i, r in enumerate(R)]); idx = np.concatenate([np.arange(len(r['points'])) for r in R]); br = np.concatenate([r['bridge'] for r in R])
hd = np.concatenate([np.gradient(np.array(r['points']), axis=0) for r in R]); hd /= np.maximum(np.hypot(*hd.T), 1e-6)[:, None]
pairs = cKDTree(pts).query_pairs(1.7, output_type='ndarray'); a, b = pairs.T; ok = (who[a] != who[b]) & (br[a] == br[b]) & ((hd[a] * hd[b]).sum(1) < .93); a, b = a[ok], b[ok]; crosses = defaultdict(list)
for i, j in zip(a, b): crosses[int(who[i]), int(who[j])].append((int(idx[i]), int(idx[j])))
for r in R: r['cross'] = []; q = np.array(r['points']); r['step'] = float(np.hypot(*np.diff(q, axis=0).T).sum() / (len(q) - 1))
for (i, j), l in crosses.items():
    l.sort(); group = [l[0]]
    for q in l[1:] + [(1e9, 0)]:
        if q[0] - group[-1][0] > 6:
            m = group[len(group) // 2]; x, y = round(m[0] * R[i]['step'], 1), round(m[1] * R[j]['step'], 1); R[i]['cross'].append([x, j, y]); R[j]['cross'].append([y, i, x]); group = []
        group.append(q)
def runs(f):  # [first, last] stretches of true points
    e = np.flatnonzero(np.diff(np.r_[0, np.asarray(f, int), 0])); return [int(v) for v in e]
for r in out['cars'] + out['bikes']: r['bridge'], r['slow'] = runs(r['bridge']), runs(r['slow']); r['points'] = neat(r['points']); r.pop('step', 0); r.get('cross', []).sort()
json.dump(out, open(f'{HERE}/traffic.json', 'w'), separators=(',', ':'))
print('cars', len(R), 'km %.1f' % (sum(len(r['points']) for r in R) * STEP / 1000), 'conflicts', sum(len(r['cross']) for r in R), 'bikes', len(out['bikes']), os.path.getsize(f'{HERE}/traffic.json'))
print(sorted(((r['name'], r['flow']) for r in R)))
print([r['name'] for r in out['bikes']])
