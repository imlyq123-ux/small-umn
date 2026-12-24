#!/usr/bin/env python3
"""People -> people.bin.gz, people.json and textures/actor_*.webp.

Usage: build_people.py MAKEHUMAN_DATA ASSET_PACK
  MAKEHUMAN_DATA  the folder makehuman/data of https://github.com/makehumancommunity/makehuman
  ASSET_PACK      unpacked makehuman_system_assets_cc0.zip from files.makehumancommunity.org
Both are CC0. The people are invented: average faces mixed from several sources, nobody in particular.
Bodies get fitted clothes, hair, shoes, a backpack and a phone; bones are reduced to 22; walking follows
textbook joint-angle curves and every clip is stored as bone transforms. Needs numpy, scipy, opencv, meshoptimizer.
"""
import ctypes, glob, gzip, json, os, re, sys
import cv2
import meshoptimizer
import numpy as np
from scipy.spatial import ConvexHull, cKDTree
from scipy.spatial.transform import Rotation as Rot

_z, _p = ctypes.c_size_t, ctypes.c_void_p  # the Python package leaves these out
from meshoptimizer._loader import lib as _lib
_lib.meshopt_simplifyWithAttributes.argtypes = [_p, _p, _z, _p, _z, _z, _p, _z, _p, _z, _p, _z, ctypes.c_float, ctypes.c_uint, _p]
_lib.meshopt_simplifySloppy.argtypes = [_p, _p, _z, _p, _z, _z, _z, ctypes.c_float, _p]

HERE = os.path.dirname(os.path.abspath(__file__)); MH, PACK = (sys.argv + ['', ''])[1:3]
SIZE = 1024
# Atlas areas in pixels: x, y, w, h; and which part of the source picture (u0, v0, u1, v1 from the top left) goes there
AREA = {'cloth': (0, 0, 640, 640), 'head': (640, 0, 384, 704), 'hair': (0, 640, 448, 384), 'shoes': (448, 640, 192, 192), 'torso': (448, 832, 192, 192), 'hands': (640, 704, 192, 160), 'legs': (832, 704, 192, 160), 'eye': (640, 864, 64, 64), 'plain': (720, 880, 32, 32), 'canvas': (768, 864, 160, 160)}
CROP = {'head': (.63, .17, 1, .86), 'torso': (0, 0, .76, .46), 'hands': (.35, .79, .77, 1), 'legs': (.1, .44, .66, .87)}
WEAR = {'skin': 0, 'top': 1, 'legs': 2, 'hair': 3, 'shoes': 4, 'bag': 5, 'phone': 6, 'eye': 7, 'hand': 8, 'coat': 9, 'hat': 10, 'umbrella': 11, 'metal': 6}
# When a part shows. 1-9: only while that thing is worn or carried; 16 + n: only while thing n is not.
BAG, PHONE, COAT, HAT, SCARF, HOOD, UMBRELLA, BOOTS, WARM = range(1, 10); WITHOUT = 16

PEOPLE = [  # race mix (african, asian, caucasian), skin picture, clothes, shoes, hair, build
    dict(id='f1', sex='female', race=(0, .1, .9), skin='young_caucasian_female', suit='female_casualsuit01', shoes='shoes05', hair='long01', height=.5, tall=1.68, flat=True),
    dict(id='f2', sex='female', race=(0, 1, 0), skin='young_asian_female', suit='female_casualsuit02', shoes='shoes06', hair='ponytail01', height=.5, tall=1.6, flat=True),
    dict(id='f3', sex='female', race=(.85, 0, .15), skin='young_african_female', suit='male_casualsuit02', shoes='shoes05', hair='braid01', height=.5, tall=1.7, flat=True),
    dict(id='f4', sex='female', race=(.1, .2, .7), skin='young_caucasian_female2', suit='male_casualsuit05', shoes='shoes01', hair='long01', height=.5, tall=1.65),
    dict(id='f5', sex='female', race=(.35, .35, .3), skin='middleage_asian_female', suit='male_casualsuit04', shoes='shoes05', hair='ponytail01', height=.5, tall=1.63, flat=True),
    dict(id='m1', sex='male', race=(0, 0, 1), skin='young_caucasian_male', suit='male_casualsuit04', shoes='shoes05', hair='short02', height=.5, tall=1.8, flat=True),
    dict(id='m2', sex='male', race=(.9, 0, .1), skin='young_african_male', suit='male_casualsuit02', shoes='shoes06', hair='short04', height=.5, tall=1.84, flat=True),
    dict(id='m3', sex='male', race=(0, 1, 0), skin='young_asian_male', suit='male_casualsuit05', shoes='shoes05', hair='short04', height=.5, tall=1.73),
    dict(id='m4', sex='male', race=(.35, .25, .4), skin='middleage_asian_male', suit='male_casualsuit03', shoes='shoes01', hair='short01', height=.5, tall=1.77),
    dict(id='m5', sex='male', race=(0, .05, .95), skin='middleage_caucasian_male', suit='male_casualsuit01', shoes='shoes04', hair='short02', height=.5, tall=1.79),
]

# --------------------------------------------------------------------------- MakeHuman files

def obj(path):
    V, T, F, g = [], [], [], ''
    for l in open(path):
        p = l.split()
        if not p: continue
        if p[0] == 'v': V.append([float(q) for q in p[1:4]])
        elif p[0] == 'vt': T.append([float(q) for q in p[1:3]])
        elif p[0] == 'g': g = p[1]
        elif p[0] == 'f': F.append((g, [[int(q or 1) - 1 for q in c.split('/')[:2]] for c in p[1:]]))
    return np.array(V), np.array(T), F

def target(path):
    d = np.array([[float(q) for q in l.split()] for l in open(path) if l.strip() and l[0] != '#']).reshape(-1, 4); return d[:, 0].astype(int), d[:, 1:4]

def shape(p):
    V = BASE.copy(); T = f'{MH}/targets/macrodetails'; s = p['sex']
    def add(f, k):
        if k: i, d = target(f'{T}/{f}.target'); V[i] += d * k
    for r, k in zip(('african', 'asian', 'caucasian'), p['race']): add(f'{r}-{s}-young', k)
    add(f'universal-{s}-young-averagemuscle-averageweight', 1); add(f'proportions/{s}-young-averagemuscle-averageweight-idealproportions', .5)
    h = p['height'] * 2 - 1; add(f'height/{s}-young-averagemuscle-averageweight-{"max" if h > 0 else "min"}height', abs(h) * .8)
    return V

def fitted(folder, body):
    """A garment laid on the body: positions, and the body vertices and shares that carry each point."""
    f = glob.glob(f'{folder}/*.mhclo')[0]; scale = {}; ref, mode, dead = [], '', set(); objf = None
    for l in open(f):
        q = l.split()
        if not q or q[0] == '#': continue
        if q[0] in ('x_scale', 'y_scale', 'z_scale'): scale[q[0][0]] = (int(q[1]), int(q[2]), float(q[3])); continue
        if q[0] == 'obj_file': objf = q[1]; continue
        if q[0] == 'verts': mode = 'v'; continue
        if q[0] == 'delete_verts': mode = 'd'; q = q[1:]
        elif not re.match(r'^-?[\d.]', q[0]): continue
        if mode == 'v': ref.append([float(z) for z in q] if len(q) > 1 else [float(q[0])] * 3 + [1, 0, 0, 0, 0, 0])
        elif mode == 'd':
            k = 0
            while k < len(q):
                if k + 2 < len(q) and q[k + 1] == '-': dead.update(range(int(q[k]), int(q[k + 2]) + 1)); k += 3
                else: dead.add(int(q[k])); k += 1
    r = np.array(ref); i, w, o = r[:, :3].astype(int), r[:, 3:6], r[:, 6:9]
    k = np.array([abs(body[scale[a][0], j] - body[scale[a][1], j]) / scale[a][2] if a in scale else 1 for j, a in enumerate('xyz')])
    return (body[i] * w[..., None]).sum(1) + o * k, i, w, obj(f'{folder}/{objf}'), dead

# --------------------------------------------------------------------------- skeleton

BONES = ['root', 'spine1', 'spine2', 'chest', 'neck', 'head'] + [b + s for s in 'LR' for b in ('clav', 'arm', 'fore', 'hand', 'thigh', 'shin', 'foot', 'toe')]
PARENT = {'root': None, 'spine1': 'root', 'spine2': 'spine1', 'chest': 'spine2', 'neck': 'chest', 'head': 'neck', **{f'{b}{s}': (f'{p}{s}' if p in ('clav', 'arm', 'fore', 'thigh', 'shin', 'foot') else p) for s in 'LR' for b, p in (('clav', 'chest'), ('arm', 'clav'), ('fore', 'arm'), ('hand', 'fore'), ('thigh', 'root'), ('shin', 'thigh'), ('foot', 'shin'), ('toe', 'foot'))}}
HEADS = {'root': 'root', 'spine1': 'spine04', 'spine2': 'spine03', 'chest': 'spine01', 'neck': 'neck01', 'head': 'head', 'clav': 'clavicle', 'arm': 'upperarm01', 'fore': 'lowerarm01', 'hand': 'wrist', 'thigh': 'upperleg01', 'shin': 'lowerleg01', 'foot': 'foot', 'toe': 'toe1-1'}

def slot(name):
    s = name[-1] if name[-2:] in ('.L', '.R') else ''; n = name.split('.')[0]
    if n.startswith(('finger', 'metacarpal', 'wrist')): return 'hand' + s
    if n.startswith('toe'): return 'toe' + s
    for k, v in (('upperarm', 'arm'), ('lowerarm', 'fore'), ('upperleg', 'thigh'), ('lowerleg', 'shin'), ('foot', 'foot'), ('clavicle', 'clav'), ('shoulder', 'clav')):
        if n.startswith(k): return v + s
    if n in ('root', 'pelvis'): return 'root'
    if n in ('spine05', 'spine04'): return 'spine1'
    if n in ('spine03', ): return 'spine2'
    if n in ('spine02', 'spine01', 'breast'): return 'chest'
    return 'neck' if n.startswith('neck') else 'head'

unit = lambda v: v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-12)
def basis(u, h):
    u = unit(np.asarray(u, float)); h = unit(h - (h @ u) * u); return np.stack([u, h, np.cross(u, h)], 1)

# --------------------------------------------------------------------------- movement

pc = np.linspace(0, 1, 21)
from scipy.interpolate import CubicSpline
cyc = lambda v: CubicSpline(np.linspace(0, 1, len(v)), v, bc_type='periodic')
# Sagittal joint angles through one stride from heel strike, degrees (normal walking, after Winter)
HIP = cyc([28, 27, 24, 19, 14, 9, 4, -1, -5, -9, -11, -8, 1, 12, 21, 27, 31, 32, 31, 29, 28])
KNEE = cyc([5, 13, 18, 18, 15, 12, 8, 6, 7, 12, 22, 37, 52, 60, 59, 51, 37, 20, 7, 3, 5])
ANKLE = cyc([0, -5, -2, 2, 5, 7, 9, 10, 9, 3, -9, -18, -14, -6, -1, 2, 2, 1, 0, 0, 0])
TOE = cyc([12, 3, 0, 0, 0, 0, 0, 2, 9, 20, 29, 24, 10, 3, 2, 4, 8, 11, 13, 14, 12])
d2r = np.pi / 180; S = lambda t, p=0, n=1: np.sin(2 * np.pi * (n * t + p))
X = lambda a: Rot.from_euler('x', a, degrees=True).as_matrix(); YXZ = lambda y, x, z: Rot.from_euler('YXZ', [y, x, z], degrees=True).as_matrix()

def swingArm(sd, fwd, bend, out=8, inn=6):
    a, b = fwd * d2r, (fwd + bend) * d2r; return (sd * np.sin(out * d2r), -np.cos(a), np.sin(a)), (sd * np.sin((out - inn - 4) * d2r), -np.cos(b), np.sin(b)), 0

def walk(t, stride=1.0, sway=1.0, arms='swing', lean=2, head=0, swing=1.0):
    q = {'pelvis': YXZ(4.5 * sway * S(t, .25), lean * .4, 3.2 * sway * S(t, .06)), 'shift': (.017 * sway * S(t, -.0), 0, 0), 'spine1': YXZ(-2.5 * sway * S(t, .25), lean * .3, -2.6 * sway * S(t, .06)), 'spine2': YXZ(-3.0 * S(t, .25), lean * .2, -1.6 * sway * S(t, .06)),
         'chest': YXZ(-2.5 * S(t, .25), 0, -.8 * sway * S(t, .06)), 'neck': YXZ(2.0 * S(t, .25), head * .35, .4 * S(t, .06)), 'head': YXZ(1.5 * S(t, .25) + 1.5 * S(t, .3), head * .65 - lean * .5 + .8 * S(t, .1, 2), 0), 'legs': {}, 'arms': {}, 'ground': True}
    for s, p, sd in (('L', 0, 1), ('R', .5, -1)):
        k = (t + p) % 1; q['legs'][s] = (HIP(k) * stride + 1, KNEE(k) * (.55 + .45 * stride), ANKLE(k), TOE(k), 1.5)
        sw = -np.cos(2 * np.pi * (k - .02)) * swing  # opposite to the leg
        if arms in ('swing', 'phone') and not (arms == 'phone' and s == 'R'): q['arms'][s] = swingArm(sd, -3 + 17 * sw, 20 + 9 * max(sw, -.6), 9)
        elif arms == 'phone': q['arms'][s] = ((-.20, -.93, .30), (.42, .52 + .01 * S(t, 0, 2), .74), 25)
        elif arms == 'hold': q['arms'][s] = HOLD(t) if s == 'R' else swingArm(sd, -3 + 17 * sw, 20 + 9 * max(sw, -.6), 9)
        elif arms == 'pockets': q['arms'][s] = ((sd * .30, -.95, -.06 + .05 * sw), (-sd * .10, -.86, .50 + .05 * sw), 10 * sd)
        elif arms == 'straps': q['arms'][s] = ((sd * .34, -.90, .10 + .015 * S(t, 0, 2)), (-sd * .36, .80, .52), 60 * sd)
    return q

def stand(t, arms, weight=.6, head=(0, 0, 0), twist=0, lean=1):
    b = S(t, 0, 1); q = {'pelvis': YXZ(twist * .4 + 1.2 * S(t, .1), 0, 2.4 * weight + .7 * b), 'shift': (.028 * weight + .010 * b, 0, .004 * S(t, .2)), 'spine1': YXZ(twist * .2, lean, -2.0 * weight - .6 * b), 'spine2': YXZ(twist * .2, lean * .5 + .5 * S(t, 0, 2), -1.2 * weight),
         'chest': YXZ(twist * .2, .5 * S(t, .05, 2), .5 * weight), 'neck': YXZ(head[0] * .4, head[1] * .4, head[2] * .4), 'head': YXZ(head[0] * .6 + 2 * S(t, .3), head[1] * .6 + .8 * S(t, .2, 2), head[2] * .6), 'legs': 'plant', 'arms': arms, 'ground': True, 'relax': weight}
    return q

def hang(sd, t, e=14): return swingArm(sd, 1 + 1.2 * S(t, .1 * sd), e, 7)

def sit(t, arms, head=(0, 0, 0), lean=4):
    legs = {'L': (82, 84, 0, 0, 5), 'R': (84, 76, 0, 0, 6)}
    return {'pelvis': YXZ(0, -8, 0), 'shift': (0, 0, 0), 'spine1': YXZ(0, lean + 5, 0), 'spine2': YXZ(0, lean + 3 + .6 * S(t, 0, 2), 0), 'chest': YXZ(1.5 * S(t, .1), lean, 0), 'neck': YXZ(head[0] * .4, head[1] * .4, 0), 'head': YXZ(head[0] * .6 + 3 * S(t, .3), head[1] * .6 + S(t, .2, 2), head[2]), 'legs': legs, 'arms': arms, 'seat': .455}

def row(t):
    # One stroke: 0 the blade goes in, knees up and arms straight; about 0.4 it comes out, legs flat, hands at the ribs
    k = .5 - .5 * np.cos(2 * np.pi * t) if t < .5 else .5 + .5 * np.cos(2 * np.pi * (t - .5)); arm = np.clip((k - .55) / .45, 0, 1); reach = 26 - 46 * k; a = (1 - arm)
    arms = {s: ((sd * (.12 + .25 * arm), -.55 * a - .80 * arm, .82 * a - .50 * arm), (-sd * .10, -.45 * a + .10 * arm, .88), 0) for s, sd in (('L', 1), ('R', -1))}
    return {'pelvis': YXZ(0, reach * .55, 0), 'shift': (0, 0, 0), 'spine1': YXZ(0, reach * .25, 0), 'spine2': YXZ(0, reach * .2, 0), 'chest': np.eye(3), 'neck': YXZ(0, -reach * .4, 0), 'head': YXZ(0, -reach * .5, 0), 'legs': {s: (118 - 34 * k, 112 - 100 * k, 0, 0, 5) for s in 'LR'}, 'arms': arms, 'row': True}

PHONE = lambda t: ((-.18, -.92, .30), (.44, .50 + .006 * S(t, 0, 2), .74), 25)
POCKET = lambda sd: ((sd * .30, -.95, -.10), (-sd * .06, -.93, .36), 20 * sd)
def chat(sd, t, p):
    a = .5 + .5 * S(t, p); b = .5 + .5 * S(t, p + .15, 2); return (sd * .22, -.95, .10 + .12 * a), (-sd * (.05 + .22 * b), -.35 + .55 * a, .82), 35 * sd * a

HOLD = lambda t: ((-.14, -.93, .28), (.10, .80 + .008 * S(t, 0, 2), .60), 0)
def ride(t):
    # Feet on the pedals of the bicycle in actors.js; at 0 the left foot is at the top
    feet = {s: np.array([sd * .12, .28 + .17 * np.cos(2 * np.pi * t) * sd * -1, -.07 + .17 * np.sin(2 * np.pi * t) * sd * -1]) for s, sd in (('L', 1), ('R', -1))}
    q = {'pelvis': YXZ(2.0 * S(t, .25), 24, 2.0 * S(t)), 'shift': (0, 0, 0), 'spine1': YXZ(0, 9, 0), 'spine2': YXZ(0, 7, 0), 'chest': YXZ(0, 4, -1.0 * S(t)), 'neck': YXZ(0, -12, 0), 'head': YXZ(0, -20, 0), 'legs': 'reach', 'feet': feet, 'hips': (0, .985, -.25), 'arms': {s: ((sd * .22, -.80, .62), (-sd * .02, -.52, .85), 0) for s, sd in (('L', 1), ('R', -1))}}
    q['hands'] = {'L': np.array([.26, 1.06, .30]), 'R': np.array([-.26, 1.06, .30])}; return q
def scoot(t):
    q = stand(t, {}, 0, (6 * S(t, .1), 0, 0), 0, 3); q['legs'] = 'reach'; q['feet'] = {'L': np.array([.05, .075, .12]), 'R': np.array([-.04, .075, -.20])}; q['ankle'] = True; q['hips'] = None
    q['arms'] = {s: ((sd * .25, -.85, .45), (0, -.1, 1), 0) for s, sd in (('L', 1), ('R', -1))}; q['hands'] = {'L': np.array([.21, .955, .42]), 'R': np.array([-.21, .955, .42])}; return q

CLIPS = [  # name, seconds (0: a stride), pose at t
    ('walkA', 0, lambda t: walk(t)), ('walkB', 0, lambda t: walk(t, .94, 1.45, lean=1, swing=.85)), ('walkPhone', 0, lambda t: walk(t, .84, .9, 'phone', 3, 24)), ('walkStraps', 0, lambda t: walk(t, .95, .9, 'straps', 4)),
    ('idle', 7, lambda t: stand(t, {'L': hang(1, t), 'R': hang(-1, t)}, .7, (8 * S(t, .1), 0, 0))), ('pockets', 8, lambda t: stand(t, {'L': POCKET(1), 'R': POCKET(-1)}, -.6, (-10 + 6 * S(t), 2, 0))),
    ('phone', 6, lambda t: stand(t, {'L': hang(1, t, 20), 'R': PHONE(t)}, .5, (-4, 26, 0), 0, 3)), ('talk', 5, lambda t: stand(t, {'L': chat(1, t, .0), 'R': chat(-1, t, .35)}, -.4, (6 * S(t, .2), 3 * S(t, 0, 2), 3 * S(t, .4)), 4 * S(t))),
    ('listen', 6, lambda t: stand(t, {'L': ((.34, -.90, .10), (-.36, .80, .52), 60), 'R': hang(-1, t, 24)}, .8, (5 + 2 * S(t), 2 + 4 * S(t, 0, 2), 4))),
    ('sit', 7, lambda t: sit(t, {s: ((sd * .16, -.93, .34), (-sd * .22, -.34, .90), 0) for s, sd in (('L', 1), ('R', -1))}, (14 * S(t, .1), 2, 0))), ('sitPhone', 6, lambda t: sit(t, {'L': ((.16, -.92, .36), (-.34, .16, .92), 20), 'R': ((-.16, -.90, .40), (.36, .34, .86), 25)}, (-3, 30, 0), 7)),
    ('row', 0, lambda t: row(t)),
    ('cycle', 0, lambda t: ride(t)), ('scoot', 6, lambda t: scoot(t)),
    ('walkHold', 0, lambda t: walk(t, .92, .9, 'hold', 3)), ('hold', 7, lambda t: stand(t, {'L': hang(1, t), 'R': HOLD(t)}, .6, (6 * S(t, .1), 0, 0))),
    ('walkPockets', 0, lambda t: walk(t, .93, 1.1, 'pockets', 4, 6)), ('walkC', 0, lambda t: walk(t, 1.07, .8, lean=4, swing=1.25)),
    ('crossed', 8, lambda t: stand(t, {'L': ((.26, -.93, .30), (-.86, .10 + .02 * S(t, 0, 2), .46), 0), 'R': ((-.26, -.93, .34), (.84, .02 + .02 * S(t, 0, 2), .55), 0)}, .9, (12 * S(t, .1), 3, 0))),
]
FRAMES = 32

def pose(q, J, rest, sole):
    if 'seat' not in q: return bend(q, J, rest, sole)
    lo, hi = 66, 96  # seated: tilt the thighs until the shoes rest on the ground
    for _ in range(9):
        a = (lo + hi) / 2; q['legs'] = {s: (a + k, a + k - o, 0, 0, ab) for s, k, o, ab in (('L', 0, -3, 5), ('R', 1, 9, 6))}; R, P = bend(q, J, rest, sole); low = min((R[b][1] @ (v - J[b]).T + P[b][1]).min() for b, v in sole.items())
        lo, hi = (lo, a) if low > 0 else (a, hi)
    return R, P

def bend(q, J, rest, sole):
    """World rotation and position of every bone for one frame."""
    R, P = {}, {}; rel = {b: J[b] - (J[PARENT[b]] if PARENT[b] else 0) for b in BONES}; z = np.array([0, 0, 1.]); up = np.array([0, 1., 0])
    root = J['root'] + np.array(q['shift'])
    if q.get('hips'): root = np.array(q['hips']) + J['root'] - (J['thighL'] + J['thighR']) / 2
    reach = lambda a, b, l1, l2, pole: (lambda d: (lambda D, u: (lambda c, sd_: u * c + sd_ * np.sqrt(max(0, 1 - c * c)))((l1 * l1 + D * D - l2 * l2) / (2 * l1 * D), unit(pole - (pole @ u) * u)))(min(np.linalg.norm(d), (l1 + l2) * .9995), unit(d)))(b - a)
    R['root'] = q['pelvis']; P['root'] = root
    for b in ('spine1', 'spine2', 'chest', 'neck', 'head'): a = PARENT[b]; P[b] = P[a] + R[a] @ rel[b]; R[b] = R[a] @ q[b]
    for s, sd in (('L', 1), ('R', -1)):
        a = 'clav' + s; P[a] = P['chest'] + R['chest'] @ rel[a]; R[a] = R['chest'].copy(); C = R['chest']
        U, F, tw = q['arms'][s]; U, F = unit(np.array(U)), unit(np.array(F)); h0 = np.cross(rest['U' + s], z); h = np.cross(U, F) + .12 * np.cross(U, z)
        P['arm' + s] = P[a] + R[a] @ rel['arm' + s]
        if 'hands' in q:  # on the handlebars, elbows out and down
            A_, G = P['arm' + s], q['hands'][s] - np.array([0, 0, .06]); la, lf = np.linalg.norm(rel['fore' + s]), np.linalg.norm(rel['hand' + s]); U = reach(A_, G, la, lf, np.array([sd * .8, -1, -.1])); F = unit(G - (A_ + U * la)); U, F = C.T @ U, C.T @ F; h = np.cross(U, F) + .12 * np.cross(U, z)
        R['arm' + s] = C @ basis(U, h) @ basis(rest['U' + s], h0).T
        P['fore' + s] = P['arm' + s] + R['arm' + s] @ rel['fore' + s]; R['fore' + s] = C @ Rot.from_rotvec(F * tw * d2r * -1).as_matrix() @ basis(F, h) @ basis(rest['F' + s], h0).T
        P['hand' + s] = P['fore' + s] + R['fore' + s] @ rel['hand' + s]; R['hand' + s] = R['fore' + s]
        P['thigh' + s] = P['root'] + R['root'] @ rel['thigh' + s]; hx = np.array([-1., 0, 0]); l1, l2 = np.linalg.norm(rel['shin' + s]), np.linalg.norm(rel['foot' + s])
        if q['legs'] == 'reach':
            foot = q['feet'][s] + np.array([0, .085, -.10]); T = reach(P['thigh' + s], foot, l1, l2, np.array([sd * .10, .3, 1])); K = P['thigh' + s] + T * l1; N = unit(foot - K); Fo = YXZ(sd * 4, 8, 0) if 'ankle' not in q else YXZ(sd * 10, 0, 0); To = Fo
        elif q['legs'] == 'plant':  # feet stay where they are, one knee softer than the other
            w = q['relax'] * sd; foot = J['foot' + s] * [0, 1, 1] + np.array([sd * .088, 0, .06 if w < 0 else 0]); P['root'][1] = P['root'][1]
            d = foot - P['thigh' + s]; D = min(np.linalg.norm(d), (l1 + l2) * .9995); u = unit(d); c = (l1 * l1 + D * D - l2 * l2) / (2 * l1 * D); side = unit(z - (z @ u) * u); T = u * c + side * np.sqrt(max(0, 1 - c * c)); K = P['thigh' + s] + T * l1; N = unit(foot - K); Fo = YXZ(sd * (14 if w < 0 else 7), 0, 0); To = np.eye(3)
        else:
            hip, knee, ank, toe, abd = q['legs'][s]; hr, kr = hip * d2r, (hip - knee) * d2r; T = R['root'] * 0 + R['root']; T = unit(np.array([sd * np.sin(abd * d2r) * (1 if 'seat' in q else .4), -np.cos(hr), np.sin(hr)])); N = unit(np.array([sd * np.sin(abd * d2r) * .2, -np.cos(kr), np.sin(kr)]))
            pitch = (hip - knee + ank) if 'seat' not in q else 0; pitch = 50 if 'row' in q else pitch; Fo = YXZ(sd * 6, -pitch, 0); To = Fo @ X(-toe if 'seat' not in q else 0)
        R['thigh' + s] = basis(T, hx) @ basis(rest['T' + s], hx).T; P['shin' + s] = P['thigh' + s] + R['thigh' + s] @ rel['shin' + s]
        R['shin' + s] = basis(N, hx) @ basis(rest['N' + s], hx).T; P['foot' + s] = P['shin' + s] + R['shin' + s] @ rel['foot' + s]; R['foot' + s] = Fo
        P['toe' + s] = P['foot' + s] + Fo @ rel['toe' + s]; R['toe' + s] = To if q['legs'] not in ('plant', 'reach') else Fo
    # Lowest point of the shoes on the ground, or the seat under the thighs
    if q.get('hips') or 'ankle' in q: return R, P
    if 'row' in q:  # the feet are strapped in and the seat slides
        o = np.array([0, .30 - P['thighL'][1], .60 - P['footL'][2]])
        for b in BONES: P[b] = P[b] + o
        return R, P
    if 'seat' in q: dy = q['seat'] + .075 - P['thighL'][1]
    else: dy = -min((R[b][1] @ (v - J[b]).T + P[b][1]).min() for b, v in sole.items())
    for b in BONES: P[b] = P[b] + up * dy
    return R, P

# --------------------------------------------------------------------------- pictures

def picture(folder, kind='diffuse'):
    f = [x for x in glob.glob(f'{folder}/*.png') if kind in os.path.basename(x)]; return cv2.imread(f[0], cv2.IMREAD_UNCHANGED).astype(np.float32) / 255 if f else None

def place(A, area, im, crop=(0, 0, 1, 1)):
    x, y, w, h = AREA[area]; H, W = im.shape[:2]; im = im[int(crop[1] * H):int(crop[3] * H), int(crop[0] * W):int(crop[2] * W)]; im = cv2.resize(im, (w, h), interpolation=cv2.INTER_AREA)
    if im.ndim == 2: im = np.repeat(im[..., None], 3, 2)
    A[y:y + h, x:x + w, :3] = im[..., :3]
    if im.shape[2] == 4: A[y:y + h, x:x + w, 3] = im[..., 3]

def grey(im, mean, mask=None, k=1.0):
    g = im[..., :3] @ np.array([.114, .587, .299], np.float32); m = g[mask].mean() if mask is not None and mask.any() else g.mean(); return np.clip(mean + (g / max(m, 1e-3) - 1) * mean * k, 0, 1)

def bleed(im, a):
    """Colour carried outwards under transparent pixels, so edges do not turn dark."""
    out, w = im[..., :3] * a[..., None], a.copy()
    for r in (3, 9, 27, 81): b, bw = cv2.blur(out, (r, r)), cv2.blur(w, (r, r)); hole = w < .05; out[hole] = b[hole]; w[hole] = bw[hole]
    return out / np.maximum(w, 1e-3)[..., None]

# --------------------------------------------------------------------------- putting a person together

def person(p):
    body = shape(p); parts = []  # each: V, UV, Tris, carrier (i, w), wear, prop, budget
    dead = set(); D = lambda k, n: f'{PACK}/{k}/{n}'
    def use(area, uv, crop=None):
        x, y, w, h = AREA[area]; c = crop or (0, 0, 1, 1); u = np.clip((uv[:, 0] - c[0]) / (c[2] - c[0]), 0, 1); v = np.clip(((1 - uv[:, 1]) - c[1]) / (c[3] - c[1]), 0, 1); return np.stack([(x + 1.5 + u * (w - 3)) / SIZE, (y + 1.5 + v * (h - 3)) / SIZE], 1)
    def mesh(V, VT, F, carrier, wear, area, crop=None, prop=0):
        pair = {}; T = []
        for f in F:
            i = [pair.setdefault(tuple(c), len(pair)) for c in f]; T += [[i[0], i[k], i[k + 1]] for k in range(1, len(i) - 1)]
        k = np.array(list(pair)); parts.append(dict(V=V[k[:, 0]], src=k[:, 0], UV=use(area, VT[k[:, 1]], crop), T=np.array(T), ci=carrier[0][k[:, 0]], cw=carrier[1][k[:, 0]], wear=wear, prop=prop, area=area))
    A = np.ones((SIZE, SIZE, 4), np.float32) * .5; A[..., 3] = 1
    # Clothes
    V, i, w, (_, VT, F), d = fitted(D('clothes', p['suit']), body); dead |= d; F = [f for _, f in F]
    comp = np.arange(len(V))  # connected pieces: shirt, trousers, buttons
    for _ in range(200):
        c0 = comp.copy()
        for n in (3, 4):
            q = np.array([[c[0] for c in f] for f in F if len(f) == n])
            if len(q): m = comp[q].min(1); np.minimum.at(comp, q.ravel(), np.repeat(m, n))
        comp = comp[comp]
        if (comp == c0).all(): break
    legs = {c for c in np.unique(comp) if V[comp == c, 1].min() < (-1.5 if p['suit'] != 'female_casualsuit02' else -.6) and V[comp == c, 1].max() < 3.5 + 0}
    fl = [f for f in F if comp[f[0][0]] in legs]; ft = [f for f in F if comp[f[0][0]] not in legs]
    if not fl:  # one piece: divide at the waist
        waist = 1.0; fl = [f for f in F if np.mean([V[c[0], 1] for c in f]) < waist]; ft = [f for f in F if np.mean([V[c[0], 1] for c in f]) >= waist]
    p['pieces'] = (len(ft), len(fl))
    short = V[sorted({c[0] for f in fl for c in f}), 1].min() > -6.2; p['short'] = short; mesh(V, VT, ft, (i, w), 'top', 'cloth', prop=WITHOUT + COAT); mesh(V, VT, fl, (i, w), 'legs', 'cloth', prop=WITHOUT + WARM if short else 0); clothV = V; clothC = (i, w)
    dif, ao, nm = (picture(D('clothes', p['suit']), k) for k in ('diffuse', '_ao', 'normal')); n = 1024; dif, ao, nm = (cv2.resize(q, (n, n), interpolation=cv2.INTER_AREA) for q in (dif, ao, nm))
    mk = {}
    for k, fs in (('top', ft), ('legs', fl)):
        m = np.zeros((n, n), np.uint8); [cv2.fillPoly(m, [(VT[[c[1] for c in f]] * [n, -n] + [0, n]).astype(np.int32)], 1) for f in fs]; mk[k] = cv2.dilate(m, np.ones((7, 7))) > 0
    # Folds: light from above falling on the cloth's own relief
    ao = ao if ao.ndim == 2 else ao[..., 0]; relief = np.clip(1 + (nm[..., 1] - .5) * .75 + (nm[..., 2] - .5) * .25, .5, 1.5) * (.35 + .65 * ao ** 1.2)
    rng = np.random.default_rng(1); weave = 1 + .05 * cv2.GaussianBlur(rng.standard_normal((n, n)).astype(np.float32), (0, 0), .8) * 2
    top = (.62 * relief if p.get('flat') else grey(dif, .55, mk['top'], .9) * (.55 + .45 * relief)) * weave; leg = grey(dif, .55, mk['legs'], .95) * (.6 + .4 * relief)
    place(A, 'cloth', np.where(mk['top'], top, leg).astype(np.float32))
    # Shoes, hair
    V, i, w, (_, VT, F), d = fitted(D('clothes', p['shoes']), body); dead |= d; hem = V[:, 1].min() + (9 if p['suit'] == 'female_casualsuit02' else 1.05); mesh(V, VT, [f for _, f in F if max(V[c[0], 1] for c in f) < hem], (i, w), 'shoes', 'shoes'); place(A, 'shoes', picture(D('clothes', p['shoes']))); shoeV = V
    V, i, w, (_, VT, F), d = fitted(D('hair', p['hair']), body); brow = body[[c[0] for g, f in BODY for c in f if .735 < BASET[c[1]][0] and .17 < 1 - BASET[c[1]][1] < .86]]; crown = body[:13380, 1].max(); line = crown - .92
    over = lambda f: np.mean([V[c[0], 1] for c in f]) > line; mesh(V, VT, [f for _, f in F if not over(f)], (i, w), 'hair', 'hair'); mesh(V, VT, [f for _, f in F if over(f)], (i, w), 'hair', 'hair', prop=WITHOUT + HAT)
    im = picture(D('hair', p['hair'])); al = im[..., 3] if im.shape[2] == 4 else np.ones(im.shape[:2], np.float32); g = bleed(im, al) @ np.array([.114, .587, .299], np.float32); m = g[al > .5].mean(); g = np.clip(.5 + (g / m - 1) * .42, .08, 1); place(A, 'hair', np.dstack([g, g, g, al]).astype(np.float32))
    # Skin: what the clothes leave bare
    sk = picture(D('skins', p['skin'])); [place(A, a, sk[..., :3], c) for a, c in CROP.items()]
    groups = {'scalp': [], 'head': [], 'torso': [], 'hands': [], 'legs': []}
    for g, f in BODY:
        if all(c[0] in dead for c in f): continue
        u, v = BASET[[c[1] for c in f]].mean(0); v = 1 - v
        if u > .63 and .17 < v < .86: groups['scalp' if u < .735 and body[f[0][0], 1] > body[:13380, 1].max() - 3 else 'head'].append(f)
        elif v < .46 and not (u < .16 and v > .35) and u < .77: groups['torso'].append(f)
        elif v > .79 and .35 < u < .77: groups['hands'].append(f)
        elif v < .88 and .1 < u < .66: groups['legs'].append(f)
    own = (np.repeat(np.arange(len(body))[:, None], 3, 1), np.tile([1., 0, 0], (len(body), 1)))
    for k, fs in groups.items():
        if fs and k == 'scalp': mesh(body, BASET * 0 + .5, fs, own, 'hair', 'plain')  # so that gaps in thinned hair do not show
        elif fs: mesh(body, BASET, fs, own, 'hand' if k == 'hands' else 'skin', k, CROP[k])
    V, i, w, (_, VT, F), _ = fitted(D('eyes', 'low-poly'), body); mesh(V, VT, [f for _, f in F], (i, w), 'eye', 'eye'); place(A, 'eye', cv2.imread(f'{PACK}/eyes/materials/{"brown" if p["race"][2] < .6 else ("blue" if p["id"] in ("f1", "m5") else "brownlight")}_eye.png').astype(np.float32) / 255)
    # --- bones
    J163 = {k: body[v].mean(0) for k, v in SKEL['joints'].items()}; W163 = {b: dict(v) for b, v in WEIGHTS.items()}
    names = list(W163); full = np.zeros((len(body), len(BONES))); fing = {}
    for b, v in W163.items():
        v = np.array(list(v.items())); np.add.at(full[:, BONES.index(slot(b))], v[:, 0].astype(int), v[:, 1])
    full /= full.sum(1, keepdims=True) + 1e-9
    J = {b: J163[SKEL['bones'][HEADS[b[:-1] if b[-1] in 'LR' and b not in HEADS else b] + ('.' + b[-1] if b[-1] in 'LR' and b not in HEADS else '')]['head']] for b in BONES}
    # Relaxed fingers: curl each joint towards the palm
    palm = {}
    for s in 'LR':
        d = unit(J163[SKEL['bones'][f'finger3-1.{s}']['head']] - J['hand' + s]); acr = J163[SKEL['bones'][f'finger2-1.{s}']['head']] - J163[SKEL['bones'][f'finger5-1.{s}']['head']]; n = unit(np.cross(d, acr)); n = n if n @ np.array([-1 if s == 'L' else 1, -.6, 0]) > 0 else -n; palm[s] = (d, n)
        for fi in range(1, 6):
            Rm, off = np.eye(3), np.zeros(3)
            if fi > 1:  # fingers together
                bn = SKEL['bones'][f'finger{fi}-1.{s}']; h = J163[bn['head']]; dr = unit(J163[bn['tail']] - h); flat = lambda v: unit(v - (v @ n) * n); a_ = np.arctan2(np.cross(flat(dr), flat(d)) @ n, flat(dr) @ flat(d)) * .85; Rm = Rot.from_rotvec(n * a_).as_matrix(); off = h - Rm @ h
            for seg, a in zip((1, 2, 3), (18 + 3 * fi, 30, 18) if fi > 1 else (6, 10, 14)):
                bn = SKEL['bones'][f'finger{fi}-{seg}.{s}']; h = J163[bn['head']]; dr = unit(J163[bn['tail']] - h); ax = unit(np.cross(dr, Rm.T @ n)); Rs = Rm @ Rot.from_rotvec(ax * a * d2r).as_matrix(); h2 = Rm @ h + off; Rm, off = Rs, h2 - Rs @ h; fing[f'finger{fi}-{seg}.{s}'] = (Rm.copy(), off.copy())
    bent = body.copy()
    for b, (Rm, off) in fing.items():
        v = np.array([[k, x] for k, x in W163[b].items()]); i = v[:, 0].astype(int); bent[i] += (body[i] @ Rm.T + off - body[i]) * v[:, 1:]
    for q in parts:
        if q['area'] in ('hands', 'torso'): q['V'] = bent[q['src']]
        q['W'] = (full[q['ci']] * q['cw'][..., None]).sum(1); q['W'] = np.maximum(q['W'], 0)
        if q['wear'] == 'hair':  # long hair hangs from head and back, it does not follow the arms
            m = [k for k, b in enumerate(BONES) if b[:-1] in ('clav', 'arm', 'fore', 'hand')]; q['W'][:, BONES.index('chest')] += q['W'][:, m].sum(1); q['W'][:, m] = 0
    # --- outdoor clothes: shells laid round the slices of the dressed body
    soft = np.concatenate([bent, clothV]); hold = np.concatenate([full, (full[clothC[0]] * clothC[1][..., None]).sum(1)]); boss = np.array([BONES[k] for k in hold.argmax(1)]); near = cKDTree(soft)
    def outer(P2, c, th):  # how far the hull of a slice reaches in each direction
        if len(P2) < 6: return None
        H = ConvexHull(P2).equations; u = np.stack([np.cos(th), np.sin(th)], 1); q = H[:, :2] @ u.T; k = -(H[:, :2] @ c + H[:, 2])[:, None]; return np.where(q > 1e-6, k / np.maximum(q, 1e-6), 1e9).min(0)
    def rings(axis, frame, pick, thick, n=26, half=.35):
        """axis: centres; frame(i): two directions across; thick(i, th): cloth and air. Returns a tube of points."""
        th = np.linspace(0, 2 * np.pi, n + 1); src = soft[pick]; out = []; last = None
        for i, a in enumerate(axis):
            e1, e2 = frame(i); ax = np.cross(e1, e2); m = np.abs((src - a) @ ax) < half; r = outer(np.stack([(src[m] - a) @ e1, (src[m] - a) @ e2], 1), np.zeros(2), th)
            if r is None or r.max() > 50 or r.min() < 0: r = last
            last = r; out.append(r)
        Rr = np.array(out); Rr = np.stack([np.convolve(np.pad(Rr[:, k], 1, 'edge'), [.25, .5, .25], 'valid') for k in range(Rr.shape[1])], 1)
        return np.stack([a + ((Rr[i] + thick(i, th)) * np.cos(th))[:, None] * frame(i)[0] + ((Rr[i] + thick(i, th)) * np.sin(th))[:, None] * frame(i)[1] for i, a in enumerate(axis)])
    def lay(G, wear, flag, area, bone=None, k=14, leg=None):
        a, b = G.shape[:2]; P = G.reshape(-1, 3); T = np.array([t for i in range(a - 1) for j in range(b - 1) for t in ([i * b + j, (i + 1) * b + j, i * b + j + 1], [i * b + j + 1, (i + 1) * b + j, (i + 1) * b + j + 1])])
        if bone: Wt = np.zeros((len(P), len(BONES))); Wt[:, BONES.index(bone)] = 1
        else: d, i = near.query(P, k); g = 1 / (d + .15) ** 2; Wt = (hold[i] * g[..., None]).sum(1); Wt[:, [i for i, n in enumerate(BONES) if leg and n.endswith({'L': 'R', 'R': 'L'}[leg])]] = 0; Wt /= Wt.sum(1, keepdims=True)
        x, y, w_, h_ = AREA['plain']; parts.append(dict(V=P, UV=np.full((len(P), 2), [(x + w_ / 2) / SIZE, (y + h_ / 2) / SIZE]), T=T, W=Wt, wear=wear, prop=flag, area=area))
    X_, Y_, Z_ = np.eye(3); trunk_ = np.isin(boss, ['root', 'spine1', 'spine2', 'chest', 'clavL', 'clavR', 'thighL', 'thighR', 'neck']); crotch = J['thighL'][1]
    hem, top_ = crotch - 1.55, J['neck'][1] + .42; ys_ = np.r_[hem, np.linspace(hem + .02, top_, 30)]; cz = np.array([soft[trunk_ & (np.abs(soft[:, 1] - y) < .4)][:, 2].mean() for y in ys_]); cz = np.convolve(np.pad(cz, 2, 'edge'), np.ones(5) / 5, 'valid')
    fold = lambda y, th: .05 * np.sin(3 * th + y * 1.7) + .03 * np.sin(5 * th - y * 2.9)
    body_t = lambda i, th: (.02 if i == 0 else .30 + .10 * np.clip((crotch + 1 - ys_[i]) / 2.5, 0, 1) - .10 * (ys_[i] > J['neck'][1] - .4)) + fold(ys_[i], th) * (i > 0)
    lay(rings([np.array([0, y, c]) for y, c in zip(ys_, cz)], lambda i: (X_, -Z_), trunk_, body_t, 34), 'coat', COAT, 'coat')
    for s, sd in (('L', 1), ('R', -1)):
        a, b, c = J['arm' + s], J['fore' + s], J['hand' + s]; a = a + unit(a - b) * .25; pick = np.isin(boss, [x + s for x in ('arm', 'fore', 'clav')]) & (sd * soft[:, 0] > sd * a[0] - .5); t = np.linspace(0, 1, 11); ax = np.r_[a + (b - a) * t[:-1, None], b + (c + unit(c - b) * .05 - b) * t[:, None]]; ax = np.r_[ax, ax[-1:]]
        def fr(i, ax=ax, a=a, b=b, c=c): u = unit(unit(b - a) * np.clip((13 - i) / 6, 0, 1) + unit(c - b) * np.clip((i - 7) / 6, 0, 1)); e = unit(np.cross(u, Z_)); return e, np.cross(u, e)
        lay(rings(ax, fr, pick, lambda i, th, n=len(ax): (-.12 if i == n - 1 else .24 + .06 * np.sin(i * 1.9 + 2 * th) - .05 * (i > n - 4)), 16, .3), 'coat', COAT, 'sleeve')
        k0, k1 = J['shin' + s], J['foot' + s]; leg = np.isin(boss, ['thigh' + s, 'shin' + s, 'foot' + s]) & (soft[:, 1] > k1[1] - .2)
        up = np.linspace(.0, .46, 9); G = rings([k1 + (k0 - k1) * u - [0, .25, 0] for u in np.r_[up, .46]], lambda i: (X_, -Z_), leg, lambda i, th: .03 if i in (0, 9) else .07 + .02 * np.sin(i * 2.4 + th), 16, .25); lay(G, 'shoes', BOOTS, 'boot', leg=s)  # the feet stand so close that a boot would also follow the other one
        if p['short']:
            hp = J['thigh' + s]; pts = [k1 + [0, .1, 0]] + [k1 + (k0 - k1) * u for u in np.linspace(.12, 1, 7)] + [k0 + (hp - k0) * u for u in np.linspace(.15, 1.12, 7)]; lay(rings(pts, lambda i: (X_, -Z_), leg, lambda i, th: .10 + .03 * np.sin(i * 1.7 + 2 * th), 16, .3), 'legs', WARM, 'warm')
    # Head: a knitted hat with a turned-up edge, a hood, a scarf
    skull = body[[k for k in range(13380) if full[k, BONES.index('head')] > .5]]; hc = np.array([0, crown - .95, skull[:, 2].mean() - .05]); HH = ConvexHull(skull).equations
    def cap(el, az, thick):
        u = np.stack([np.cos(el) * np.sin(az), np.sin(el), np.cos(el) * np.cos(az)], -1); q = u @ HH[:, :3].T; k = -(HH[:, :3] @ hc + HH[:, 3]); r = np.where(q > 1e-6, k / np.maximum(q, 1e-6), 1e9).min(-1); return hc + u * (r + thick)[..., None]
    az = np.linspace(0, 2 * np.pi, 25); lift = .20 * np.cos(az)  # lower at the nape than on the brow
    el = np.array([.02, .0, .10, .26, .30, .31, .5, .75, 1.0, 1.25, 1.5]); th = np.array([.04, .22, .27, .25, .22, .15, .17, .20, .24, .27, .28]); EL = np.minimum(1.55, el[:, None] + lift * np.clip(1.2 - el[:, None], 0, 1)); lay(cap(EL, np.tile(az, (len(el), 1)), np.tile(th[:, None], (1, 25)) + .012 * np.cos(az * 24)), 'hat', HAT, 'hat', 'head')
    az2 = np.linspace(.72, 2 * np.pi - .72, 23); el2 = np.linspace(-1.05, 1.5, 12); G = cap(np.tile(el2[:, None], (1, 23)), np.tile(az2, (12, 1)) * 1.0, np.tile(.34 + .10 * np.sin(np.linspace(0, np.pi, 23)), (12, 1))); f = np.clip((el2 - .45) / .6, 0, 1)[:, None, None]; full_az = np.pi + (az2 - np.pi) * (np.pi / (np.pi - .72)); G2 = cap(np.tile(el2[:, None], (1, 23)), np.tile(full_az, (12, 1)), np.full((12, 23), .36)); lay(G * (1 - f) + G2 * f, 'coat', HOOD, 'hood', 'head')
    nk = np.isin(boss, ['neck', 'chest', 'head']) & (soft[:, 1] > J['neck'][1] - .3) & (soft[:, 1] < J['neck'][1] + 1.2) & (np.abs(soft[:, 0]) < 1.0); yy = np.array([.05, .12, .32, .52, .60, .72, .92, 1.02]); G = rings([np.array([0, J['neck'][1] + y, J['neck'][2] + .15 + y * .25]) for y in yy], lambda i: (X_, -Z_), nk, lambda i, th: np.array([.25, .52, .60, .48, .40, .50, .42, .15])[i] + .05 * np.sin(4 * th + i), 20, .3); lay(G, 'hat', SCARF, 'scarf', 'neck')
    fz = soft[trunk_ & (np.abs(soft[:, 0]) < .8)]; hang_ = np.linspace(J['neck'][1] + .3, J['neck'][1] - 2.4, 8); zz = np.array([fz[np.abs(fz[:, 1] - min(y, J['neck'][1] - .1)) < .35][:, 2].max() for y in hang_]) + .42; lay(np.stack([np.stack([[x, y, z_ + (.03 if 0 < j < 3 else -.06)] for j, x in enumerate((.15, .25, .62, .72))]) for y, z_ in zip(hang_, zz)])[:, ::-1], 'hat', SCARF, 'scarf', 'chest')
    # --- backpack with straps, phone
    def prop(P, T, wear, bone, flag, uv='plain'):
        x, y, w, h = AREA[uv]; q = np.zeros((len(P), len(BONES))); q[:, BONES.index(bone)] = 1
        U = np.full((len(P), 2), [(x + w / 2) / SIZE, (y + h / 2) / SIZE]) if uv == 'plain' else np.stack([(x + 2 + (w - 4) * (.5 + (P[:, 0] - P[:, 0].mean()) / 6)) / SIZE, (y + 2 + (h - 4) * (.5 - (P[:, 1] - P[:, 1].mean()) / 6)) / SIZE], 1)
        parts.append(dict(V=P, UV=np.clip(U, 0, 1), T=T, W=q, wear=wear, prop=flag, area=uv))
    def lump(c, r, e, n=(16, 10)):
        u, v = np.meshgrid(np.linspace(0, 2 * np.pi, n[0] + 1), np.linspace(-np.pi / 2, np.pi / 2, n[1] + 1)); k = lambda q: np.sign(q) * np.abs(q) ** e
        P = np.stack([k(np.cos(v)) * k(np.cos(u)) * r[0], k(np.sin(v)) * r[1], k(np.cos(v)) * k(np.sin(u)) * r[2]], -1).reshape(-1, 3) + c; m = n[0] + 1; T = [t for a in range(n[1]) for b in range(n[0]) for t in ([a * m + b, a * m + m + b, a * m + b + 1], [a * m + b + 1, a * m + m + b, a * m + m + b + 1])]; return P, np.array(T)
    A[AREA['plain'][1]:AREA['plain'][1] + 32, AREA['plain'][0]:AREA['plain'][0] + 32, :3] = .40
    x, y, w, h = AREA['canvas']; cv = np.full((h, w), .5, np.float32) * (1 + .07 * rng.standard_normal((h, w)).astype(np.float32)); cv2.rectangle(cv, (30, 82), (130, 138), .36, 2); cv2.line(cv, (30, 92), (130, 92), .22, 3); cv2.ellipse(cv, (80, 70), (62, 56), 0, 180, 360, .24, 3); cv2.line(cv, (18, 70), (18, 150), .24, 3); cv2.line(cv, (142, 70), (142, 150), .24, 3); A[y:y + h, x:x + w, :3] = cv[..., None]
    trunk = clothV[(np.abs(clothV[:, 0]) < 1.5)]; ys = J['chest'][1]; back = trunk[(trunk[:, 1] > ys - 2) & (trunk[:, 1] < ys + .6)][:, 2].min(); c = np.array([0, ys - 1.15, back - .48])
    for ce, r, e in ((c, (1.42, 2.15, .72), .55), (c + [0, -.75, -.62], (1.12, 1.05, .34), .5)): P, T = lump(ce, r, e); prop(P, T, 'bag', 'chest', 1, 'canvas')
    for sd in (1, -1):
        cut = clothV[(np.abs(clothV[:, 0] - sd * .85) < .16) & (clothV[:, 1] > ys - 2.6)]; hull = cut[ConvexHull(cut[:, 1:]).vertices][:, 1:]; e_ = np.linspace(0, 1, 12)[:-1, None]; hull = np.concatenate([a_ * (1 - e_) + b_ * e_ for a_, b_ in zip(hull, np.roll(hull, -1, 0))]); ang = np.arctan2(hull[:, 1], hull[:, 0] - (ys - .8)); hull = hull[np.argsort(ang)]
        g = np.linspace(-2.35, 2.2, 22); r = np.interp(g, np.sort(ang), np.hypot(hull[:, 0] - (ys - .8), hull[:, 1])[np.arange(len(hull))]) + .07; line = np.stack([ys - .8 + np.cos(g) * r, np.sin(g) * r], 1); line = line[:18]; line = np.stack([np.convolve(np.pad(line[:, k], 1, 'edge'), [.25, .5, .25], 'valid') for k in (0, 1)], 1)
        path = np.c_[sd * (.86 + .10 * np.linspace(0, 1, len(line))), line]; wide = np.tile([[.27, 0, 0]], (len(line), 1))
        # then round the ribs under the arm to the foot of the bag
        ye = line[-1, 0]; cut = clothV[(np.abs(clothV[:, 1] - ye) < .25) & (np.abs(clothV[:, 0]) < 2.1)][:, [0, 2]]; hull = cut[ConvexHull(cut).vertices]; hull = np.concatenate([a_ * (1 - e_) + b_ * e_ for a_, b_ in zip(hull, np.roll(hull, -1, 0))]); hull = hull[hull[:, 0] * sd > 0]; an = np.arctan2(hull[:, 0] * sd, hull[:, 1]); o = np.argsort(an)
        g = np.linspace(np.arctan2(abs(path[-1, 0]), path[-1, 2]) + .07, 2.5, 9); r = np.interp(g, an[o], np.hypot(*hull[o].T)) + .07; path = np.r_[path, np.stack([sd * np.sin(g) * r, ye - .16 - 1.15 * np.linspace(0, 1, 9) ** .8, np.cos(g) * r], 1)]; wide = np.r_[wide, np.tile([[0, .13, 0]], (9, 1)) + np.linspace(1, 0, 9)[:, None] ** 2 * [.22, -.05, 0]]
        P = np.r_[path - wide, path + wide]; m = len(path); T = [t for k in range(m - 1) for t in ([k, k + 1, m + k], [k + 1, m + k + 1, m + k])]; prop(P, np.array(T), 'bag', 'chest', 1)
    d, n = palm['R']; e = np.cross(d, n); c = J['handR'] + d * .98 + n * .42; B = np.stack([e, d, n], 1); P, T = lump(np.zeros(3), (.37, .76, .045), .22, (12, 6)); prop(P @ B.T + c, T, 'phone', 'handR', 2)
    # --- movement
    parts = [q for q in parts if len(q['T'])]
    down = shoeV[:, 1].min(); k = p['tall'] / (body[:13380, 1].max() - down); Jm = {b: (v - [0, down, 0]) * k for b, v in J.items()}
    for q in parts: q['V'] = (q['V'] - [0, down, 0]) * k
    rest = {f'{a}{s}': unit(Jm[c + s] - Jm[b + s]) for s in 'LR' for a, b, c in (('U', 'arm', 'fore'), ('F', 'fore', 'hand'), ('T', 'thigh', 'shin'), ('N', 'shin', 'foot'))}
    shoe = [q for q in parts if q['area'] == 'shoes'][0]; sole = {b: shoe['V'][(shoe['W'].argmax(1) == BONES.index(b)) & (shoe['V'][:, 1] < .05)] for b in ('footL', 'toeL', 'footR', 'toeR')}; sole = {b: v for b, v in sole.items() if len(v)}
    C = np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0]], float); anim, strides = [], []
    for name, sec, fn in CLIPS:
        fr = [pose(fn(f / FRAMES), Jm, rest, sole) for f in range(FRAMES)]
        if name.startswith('walk'):  # stride: how far the planted foot travels back under the body
            zz = np.array([f[1]['footL'][2] for f in fr]); a, b = int(.12 * FRAMES), int(.42 * FRAMES); strides.append(round(float((zz[a] - zz[b]) / ((b - a) / FRAMES)), 3))
        else: strides.append(0)
        for R, P in fr:
            row = []
            for b in BONES: M = C @ R[b] @ C.T; o = C @ (P[b] - R[b] @ Jm[b]); row.append(np.r_[Rot.from_matrix(M).as_quat(), o])
            anim.append(row)
        if name == 'walkHold':  # an umbrella upright over the hand; it moves with the hips so that it stays upright
            R, P = fr[0]; at = P['handR'] + R['handR'] @ (palm['R'][0] * .08 * 1.0); G = [[at[0] + .16 + r * np.cos(a) , at[1] + h, at[2] + .02 + r * np.sin(a)] for r, h in ((.001, .86), (.16, .845), (.32, .79), (.45, .70), (.53, .60)) for a in np.linspace(0, 2 * np.pi, 17)]
            G = np.array(G); rib = np.tile(np.arange(17) % 2, 5); G[68:, 1] += .035 * rib[68:]; bz = lambda V: (V - P['root']) @ R['root'] + Jm['root']; tri = lambda a, b: np.array([t for i in range(a - 1) for j in range(b - 1) for t in ([i * b + j, i * b + j + 1, (i + 1) * b + j], [i * b + j + 1, (i + 1) * b + j + 1, (i + 1) * b + j])])
            def rigid(V, T, wear): x, y, w_, h_ = AREA['plain']; q = np.zeros((len(V), len(BONES))); q[:, 0] = 1; parts.append(dict(V=bz(V), UV=np.full((len(V), 2), [(x + w_ / 2) / SIZE, (y + h_ / 2) / SIZE]), T=T, W=q, wear=wear, prop=UMBRELLA, area='umbrella'))
            rigid(G, tri(5, 17), 'umbrella'); lo, hi = at + [0, -.12, 0], at + [.16, .90, .02]; rigid(np.array([c + [.008 * np.cos(a), 0, .008 * np.sin(a)] for c in (lo, hi) for a in np.linspace(0, 2 * np.pi, 7)]), tri(2, 7), 'phone')
    anim = np.array(anim)
    for b in range(1, len(anim)): f = (anim[b, :, :4] * anim[b - 1, :, :4]).sum(1) < 0; anim[b, f, :4] *= -1
    for q in parts: q['V'] = q['V'] @ C.T
    return parts, A, anim, strides, max(q['V'][:, 1].max() for q in parts if q['prop'] == 0)

BUDGET = [{'head': 2600, 'torso': 700, 'hands': 1300, 'legs': 500, 'cloth': 2500, 'shoes': 700, 'hair': 1500, 'eye': 120, 'plain': 700, 'canvas': 500, 'coat': 1500, 'sleeve': 1000, 'boot': 300, 'warm': 500, 'hat': 420, 'hood': 420, 'scarf': 360, 'umbrella': 160}, {'head': 420, 'torso': 120, 'hands': 160, 'legs': 100, 'cloth': 900, 'shoes': 160, 'hair': 620, 'eye': 0, 'plain': 150, 'canvas': 110, 'coat': 420, 'sleeve': 300, 'boot': 120, 'warm': 180, 'hat': 130, 'hood': 130, 'scarf': 110, 'umbrella': 160}, {'head': 90, 'torso': 30, 'hands': 40, 'legs': 40, 'cloth': 330, 'shoes': 40, 'hair': 130, 'eye': 0, 'plain': 50, 'canvas': 40, 'coat': 90, 'sleeve': 70, 'boot': 40, 'warm': 50, 'hat': 24, 'hood': 24, 'scarf': 20, 'umbrella': 90},
    {'head': 22, 'torso': 8, 'hands': 10, 'legs': 12, 'cloth': 120, 'shoes': 16, 'hair': 34, 'eye': 0, 'plain': 14, 'canvas': 14, 'coat': 44, 'sleeve': 32, 'boot': 16, 'warm': 18, 'hat': 10, 'hood': 10, 'scarf': 8, 'umbrella': 32}]

def normals(V, T):
    k = np.unique(np.round(V, 5), axis=0, return_inverse=True)[1].ravel(); n = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]); N = np.zeros((k.max() + 1, 3)); [np.add.at(N, k[T[:, c]], n) for c in range(3)]; return unit(N)[k]

def simplify(q, tris):
    T = q['T'].astype(np.uint32)
    if tris >= len(T): return T
    V = q['V'].astype(np.float32).copy(); at = np.c_[q['N'] * .25, q['UV'] * 1.5].astype(np.float32); out = np.zeros(T.size, np.uint32); W = np.ones(5, np.float32) * (1 if tris > 200 else .3); V = np.ascontiguousarray(V)
    n = meshoptimizer.simplify_with_attributes(out, np.ascontiguousarray(T.ravel()), V, np.ascontiguousarray(at), W, target_index_count=int(tris * 3), target_error=1.0); r = out[:n]
    return r.reshape(-1, 3)

def plain(q):
    """For far away: one skin without texture seams, each part in one flat colour."""
    k, i = np.unique(np.round(q['V'], 4), axis=0, return_inverse=True); i = i.ravel(); f = np.empty(len(k), int); f[i[::-1]] = np.arange(len(i))[::-1]; T = i[q['T']]; T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])]
    a = {'skin': ('head', .78, .30), 'hand': ('head', .78, .30), 'shoes': ('shoes', .3, .3)}.get(q['wear'], ('plain', .5, .5)); x, y, w, h = AREA[a[0]]; uv = [(x + w * a[1]) / SIZE, (y + h * a[2]) / SIZE]
    return {**q, 'V': q['V'][f], 'N': normals(q['V'][f], T), 'UV': np.tile(uv, (len(f), 1)), 'W': q['W'][f], 'T': T}

def main():
    blob = bytearray(); os.makedirs(f'{HERE}/textures', exist_ok=True)
    def put(a, delta=0):  # planar, then differences along rows (0) or frames
        a = a.reshape(len(a), -1); a = np.diff(a, axis=0, prepend=np.zeros((1, a.shape[1]), a.dtype)).T.copy()
        while len(blob) % 4: blob.append(0)
        o = len(blob); blob.extend(a.tobytes()); return o
    head = dict(bones=len(BONES), frames=FRAMES, clips=[[n, s] for n, s, _ in CLIPS], scale=1 / 8000, people=[])
    for p in PEOPLE:
        parts, A, anim, strides, tall = person(p)
        for q in parts: q['N'] = normals(q['V'], q['T'])
        lods = []
        for bud in BUDGET:
            P, N, U, B, Wt, M, T, n = [], [], [], [], [], [], [], 0; share = {}
            for q in parts: share[q['area']] = share.get(q['area'], 0) + len(q['T'])
            for q in parts:
                want = int(bud[q['area']] * len(q['T']) / share[q['area']])
                if want < 4: continue
                if bud in BUDGET[2:]: q = plain(q)
                t = simplify(q, want); u, i = np.unique(t, return_inverse=True); w = q['W'][u]; o = np.argsort(-w, 1)[:, :4]; w = np.take_along_axis(w, o, 1); w /= w.sum(1, keepdims=True); w8 = np.round(w * 255).astype(int); w8[:, 0] += 255 - w8.sum(1)
                P.append(q['V'][u]); N.append(q['N'][u]); U.append(q['UV'][u]); B.append(o); Wt.append(w8); M.append(np.tile([WEAR[q['wear']], q['prop']], (len(u), 1))); T.append(i.reshape(-1, 3) + n); n += len(u)
            P, N, U, B, Wt, M, T = map(np.concatenate, (P, N, U, B, Wt, M, T)); f, first = np.unique(T.ravel(), return_index=True); order = f[np.argsort(first)]; inv = np.empty(len(P), int); inv[order] = np.arange(len(order)); T = inv[T]; P, N, U, B, Wt, M = (a[order] for a in (P, N, U, B, Wt, M))
            lods.append(dict(v=len(P), t=len(T), pos=put(np.round(P * 8000).astype('<i2')), nrm=put(np.round(N * 127).astype('i1')), uv=put(np.round(U * 32767).astype('<i2')), bone=put(B.astype('u1')), weight=put(Wt.astype('u1')), kind=put(M.astype('u1')), idx=put(T.ravel().astype('<u2'))))
        an = put(np.round(np.concatenate([anim[..., :4] * 12000, anim[..., 4:] * 8000], -1)).astype('<i2'))
        cv2.imwrite(f'{HERE}/textures/actor_{p["id"]}.webp', np.clip(A * 255, 0, 255).astype(np.uint8), [cv2.IMWRITE_WEBP_QUALITY, 82])
        head['people'].append(dict(id=p['id'], sex=p['sex'][0], tall=round(float(tall), 3), stride=strides, anim=an, lods=lods)); print(p['id'], 'tall %.2f' % tall, p['pieces'], strides[:4], [(l['v'], l['t']) for l in lods], os.path.getsize(f'{HERE}/textures/actor_{p["id"]}.webp'))
    open(f'{HERE}/people.bin.gz', 'wb').write(gzip.compress(bytes(blob), 9, mtime=0)); json.dump(head, open(f'{HERE}/people.json', 'w'), separators=(',', ':')); print('bytes', os.path.getsize(f'{HERE}/people.bin.gz'))

if __name__ == '__main__':
    BASE, BASET, F = obj(f'{MH}/3dobjs/base.obj'); BODY = [f for f in F if f[0] == 'body']; SKEL = json.load(open(f'{MH}/rigs/default.mhskel')); WEIGHTS = json.load(open(f'{MH}/rigs/default_weights.mhw'))['weights']; main()
