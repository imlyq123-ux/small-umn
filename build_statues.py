"""Models the campus sculptures → statues.bin.gz + statues.json (read by statues.js).

Organic pieces are signed-distance fields blended from limbs, cloth and hair, meshed with marching
cubes, reduced, and given normals and occlusion from the field itself. Units are metres, y up,
z towards the viewer standing in front of the piece.

  pip install numpy scipy scikit-image fast-simplification shapely
"""
import gzip, json, sys
from pathlib import Path
import numpy as np
from scipy.ndimage import map_coordinates, gaussian_filter
from skimage.measure import marching_cubes, find_contours
import fast_simplification
from shapely.geometry import Polygon

HERE = Path(__file__).resolve().parent
rng = np.random.default_rng(1851)
V = lambda *a: np.array(a, dtype=np.float32)

# ------------------------------------------------------------------ field primitives

def length(v): return np.sqrt((v * v).sum(-1))

def ell(c, r, rot=None):
    c, r = V(*c), V(*r)
    R = None if rot is None else rotation(*rot)
    def f(p):
        q = p - c
        if R is not None: q = q @ R
        a = length(q / r); b = length(q / (r * r))
        return a * (a - 1) / np.maximum(b, 1e-6)
    return f

def cone(a, b, ra, rb):
    """Capsule whose radius runs from ra to rb."""
    a, b = V(*a), V(*b); d = b - a; L = float(d @ d)
    def f(p):
        h = np.clip(((p - a) @ d) / L, 0, 1)
        return length(p - a - h[..., None] * d) - (ra + (rb - ra) * h)
    return f

def box(c, half, r=0.01, rot=None):
    c, half = V(*c), V(*half) - r
    R = None if rot is None else rotation(*rot)
    def f(p):
        q = p - c
        if R is not None: q = q @ R
        q = np.abs(q) - half
        return length(np.maximum(q, 0)) + np.minimum(q.max(-1), 0) - r
    return f

def chain(points, radii):
    fs = [cone(points[i], points[i + 1], radii[i], radii[i + 1]) for i in range(len(points) - 1)]
    return lambda p: np.min([f(p) for f in fs], 0)

def torus(c, R, r, rot=None):
    c = V(*c); M = None if rot is None else rotation(*rot)
    def f(p):
        q = p - c
        if M is not None: q = q @ M
        return np.hypot(np.hypot(q[..., 0], q[..., 2]) - R, q[..., 1]) - r
    return f

def rotation(x=0, y=0, z=0):
    x, y, z = np.radians([x, y, z]); c, s = np.cos, np.sin
    return (np.array([[c(y), 0, s(y)], [0, 1, 0], [-s(y), 0, c(y)]]) @ np.array([[1, 0, 0], [0, c(x), -s(x)], [0, s(x), c(x)]])
            @ np.array([[c(z), -s(z), 0], [s(z), c(z), 0], [0, 0, 1]])).astype(np.float32)

def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.minimum(a, b) - h * h * k * 0.25
def smax(a, b, k): return -smin(-a, -b, k)

NOISE = gaussian_filter(rng.standard_normal((64, 64, 64)).astype(np.float32), 1.1, mode='wrap')
NOISE /= NOISE.std()
def noise(p, freq):
    """Smooth noise, about -2…2; freq in features per metre (scalar or per axis)."""
    q = np.moveaxis(p * np.asarray(freq, np.float32) * 3, -1, 0)
    return map_coordinates(NOISE, q.reshape(3, -1), order=1, mode='grid-wrap').reshape(p.shape[:-1])

class Sdf:
    """Parts added in order; each is blended with what is already there."""
    def __init__(self): self.ops = []
    def add(self, f, k=0.02): self.ops.append(('+', f, k)); return self
    def cut(self, f, k=0.01): self.ops.append(('-', f, k)); return self
    def warp(self, f): self.ops.append(('d', f, 0)); return self
    def __call__(self, p):
        d = np.full(p.shape[:-1], 9.0, np.float32)
        for op, f, k in self.ops:
            if op == '+': d = smin(d, f(p), k)
            elif op == '-': d = smax(d, -f(p), k)
            else: d = d + f(p)
        return d

# ------------------------------------------------------------------ meshing

def mesh(f, lo, hi, h, tris):
    """Marching cubes over the blocks near the surface, reduced to about `tris` triangles."""
    lo, hi = V(*lo), V(*hi); B = 24
    n = np.ceil((hi - lo) / h / B).astype(int)
    vol = np.full(n * B + 1, 1.0, np.float32)
    ax = np.arange(B + 1) * h
    local = np.stack(np.meshgrid(ax, ax, ax, indexing='ij'), -1).astype(np.float32)
    ctr = np.stack(np.meshgrid(*[(np.arange(m) + 0.5) * B * h for m in n], indexing='ij'), -1).astype(np.float32) + lo
    near = f(ctr); reach = B * h * 0.87 * 1.6 + 0.05
    for i, j, k in np.argwhere(np.abs(near) < reach):
        o = lo + V(i, j, k) * B * h
        vol[i * B:(i + 1) * B + 1, j * B:(j + 1) * B + 1, k * B:(k + 1) * B + 1] = f(local + o)
    inside = np.argwhere(near <= -reach)
    for i, j, k in inside: vol[i * B:(i + 1) * B + 1, j * B:(j + 1) * B + 1, k * B:(k + 1) * B + 1] = -1.0
    v, t, _, _ = marching_cubes(vol, 0, spacing=(h, h, h))
    v = (v + lo).astype(np.float32)
    if len(t) > tris: v, t = fast_simplification.simplify(v, t.astype(np.int32), target_count=tris, agg=3)
    return finish(f, v, t, h)

def finish(f, v, t, h):
    v = v.astype(np.float32); e = h * 0.8
    g = np.stack([f(v + V(*(e * np.eye(3)[a]))) - f(v - V(*(e * np.eye(3)[a]))) for a in range(3)], -1)
    g /= np.maximum(length(g), 1e-6)[:, None]
    a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
    face = np.cross(b - a, c - a)
    flip = (face * (g[t[:, 0]] + g[t[:, 1]] + g[t[:, 2]])).sum(-1) < 0
    if flip.mean() > 0.5: t = t[:, ::-1]
    size = float(np.ptp(v, 0).max())
    # Occlusion in folds and creases, sampled along the normal.
    ao = np.ones(len(v), np.float32)
    for s, w in ((0.008, .25), (0.02, .3), (0.05, .3), (0.11, .25)):
        s = s * size / 1.8
        ao -= w * np.clip(1 - f(v + g * s) / s, 0, 1)
    return v, g, np.clip(ao, 0, 1), t

def loft(rings, close=True):
    """Stack of equal-length rings (m, n, 3) → smooth mesh with capped ends."""
    m, n = rings.shape[:2]; v = rings.reshape(-1, 3)
    i, j = np.meshgrid(np.arange(m - 1), np.arange(n), indexing='ij'); k = (j + 1) % n
    a, b, c, d = i * n + j, i * n + k, (i + 1) * n + k, (i + 1) * n + j
    t = np.concatenate([np.stack([a, d, c], -1).reshape(-1, 3), np.stack([a, c, b], -1).reshape(-1, 3)])
    v = np.concatenate([v, rings[0].mean(0)[None], rings[-1].mean(0)[None]])
    q = np.arange(n); r = (q + 1) % n; e = (m - 1) * n
    t = np.concatenate([t, np.stack([np.full(n, m * n), q, r], -1), np.stack([np.full(n, m * n + 1), e + r, e + q], -1)])
    fn = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    g = np.zeros_like(v)
    for a in range(3): np.add.at(g, t[:, a], fn)
    g /= np.maximum(length(g), 1e-9)[:, None]
    if (g * (v - v.mean(0))).sum() < 0: g, t = -g, t[:, ::-1]
    return v.astype(np.float32), g.astype(np.float32), np.ones(len(v), np.float32), t

# ------------------------------------------------------------------ the human figure (1.80 m)

def head(s, at, tilt=(0, 0, 0), hair='short', beard=None, female=False, detail=1.0):
    """at = centre of the skull. Face looks along +z before tilt."""
    R = rotation(*tilt); o = V(*at)
    w = lambda *q: tuple(o + R @ V(*q))
    E = lambda c, r, rot=(0, 0, 0): ell(w(*c), r, None) if rot == (0, 0, 0) and tilt == (0, 0, 0) else _ellr(w(*c), r, R @ rotation(*rot))
    j = 0.93 if female else 1.0
    s.add(E((0, .030, -.012), (.077, .092, .097)), .03)                      # cranium
    s.add(E((0, -.030, .022), (.061 * j, .075, .072)), .03)                  # face
    s.add(E((0, -.083, .046), (.034 * j, .026, .034)), .025)                 # chin
    for x in (-1, 1):
        s.add(E((x * .046 * j, -.058, .010), (.018, .034, .040), (20, 0, 0)), .025)  # jaw angle
        s.add(E((x * .043, -.018, .062), (.020, .014, .020)), .02)           # cheekbone
    s.add(E((0, .026, .077), (.052, .010, .016)), .018)                      # brow
    for x in (-1, 1):
        s.cut(E((x * .031, .007, .099), (.018, .011, .013)), .016)           # eye socket
        s.add(E((x * .031, .006, .0755), (.0135, .0115, .0135)), .003)        # eyeball under its lid
        s.add(E((x * .031, .0145, .0815), (.0165, .0036, .0085)), .003)      # upper lid
        s.add(E((x * .031, -.0045, .0800), (.0155, .0028, .0080)), .003)     # lower lid
        s.add(E((x * .032, .029, .0865), (.019, .0042, .008), (0, x * 14, x * -6)), .006)
    s.add(cone(w(0, .024, .086), w(0, -.020, .105), .0075, .0115), .014)     # nose
    for x in (-1, 1): s.add(E((x * .0105, -.026, .098), (.0075, .0070, .0095)), .006)
    s.add(E((0, -.0475, .088), (.021, .0050, .0100)), .006)                  # lips
    s.add(E((0, -.0570, .087), (.018, .0055, .0095)), .005)
    s.cut(E((0, -.0520, .099), (.020, .0014, .008)), .003)
    for x in (-1, 1):
        s.add(E((x * .077, .000, -.006), (.008, .031, .018), (12, x * 20, 0)), .008)
        s.cut(E((x * .086, .003, .000), (.006, .018, .009)), .005)
    if hair == 'short':
        s.add(lambda p, f=E((0, .046, -.024), (.087, .090, .101)): f(p) + .0032 * np.sin(noise(p, (10, 3, 6)) * 5) * detail
              + .02 * np.clip((((p - o) @ R)[..., 2] - .050 - .5 * np.maximum(((p - o) @ R)[..., 1] - .07, 0)) / .025, 0, 1), .006)
    if beard:
        s.add(lambda p, f=E((0, -.088 - beard * .3, .050), (.050, .040 + beard, .040)): f(p) + .0035 * np.sin(noise(p, (14, 4, 14)) * 4) * detail, .015)
        for x in (-1, 1):
            s.add(E((x * .055, -.045, .030), (.018, .040, .030)), .012)
            s.add(E((x * .014, -.036, .098), (.019, .0075, .010), (0, x * 20, x * -18)), .005)
    return w

def _ellr(c, r, M):
    c, r = V(*c), V(*r)
    def f(p):
        q = (p - c) @ M; a = length(q / r); b = length(q / (r * r))
        return a * (a - 1) / np.maximum(b, 1e-6)
    return f

def hand(s, wrist, direction, palm, side=1, curl=.5, size=1.0, spread=.5):
    """direction = wrist→fingers, palm = way the palm faces."""
    d = V(*direction); d /= np.linalg.norm(d); n = V(*palm); n = n - d * (n @ d); n /= np.linalg.norm(n); u = np.cross(d, n) * side
    o = V(*wrist); z = size
    P = lambda a, b, c: tuple(o + (d * a + u * b + n * c) * z)
    for b in (-.024, -.008, .008, .024): s.add(cone(P(.01, b * .7, 0), P(.085, b * 1.15, .002), .013 * z, .0105 * z), .014)
    for i, (b, L) in enumerate(((-.028, .060), (-.0095, .074), (.0095, .080), (.028, .072))):
        a1 = curl * 1.2; x1 = .088 + np.cos(a1) * L * .5; y1 = np.sin(a1) * L * .5; a2 = curl * 2.6
        k = b * (1 + .15 * spread)
        s.add(cone(P(.085, b * 1.1, 0), P(x1, k * 1.15, y1), .0098 * z, .0088 * z), .004)
        s.add(cone(P(x1, k * 1.15, y1), P(x1 + np.cos(a2) * L * .55, k * 1.15, y1 + np.sin(a2) * L * .55), .0088 * z, .0068 * z), .003)
    s.add(cone(P(.015, .026, .005), P(.055, .050, .022), .0135 * z, .0105 * z), .012)
    s.add(cone(P(.055, .050, .022), P(.088, .046, .034 + .02 * curl), .0100 * z, .0075 * z), .003)

def shoe(s, ankle, toe, heel=.02, height=.045, k=.02):
    a, t = V(*ankle), V(*toe); d = t - a; d[1] = 0; L = np.linalg.norm(d); d /= L
    y = t[1]
    back = a - d * .055; back[1] = y + .035
    s.add(chain([back, a * V(1, 0, 1) + V(0, y + .045, 0) + d * .03, t * V(1, 0, 1) + V(0, y + .034, 0) - d * .05, t * V(1, 0, 1) + V(0, y + .026, 0)], [.036, .043, .046, .030]), k)
    s.add(cone(a, back, .042, .036), .03)

def fold(points, freq=(14, 5, 14), amp=.007, reach=.12):
    """Cloth creases: rounded folds with narrow valleys, gathered around the joints."""
    pts = [V(*q) for q in points]
    def f(p):
        m = np.max([np.exp(-((p - q) ** 2).sum(-1) / (reach * reach)) for q in pts], 0)
        q = p + .05 * np.stack([noise(p + 1.7, 3), noise(p + 5.1, 3), noise(p + 8.3, 3)], -1)
        n = noise(q + .3, np.asarray(freq, np.float32) * .42)
        return amp * m * (np.exp(-(n / .22) ** 2) * 1.5 - .35)
    return f

def flat_base(y): return lambda p: p[..., 1] - y   # negative below y, so cut() removes it

# ------------------------------------------------------------------ people in bronze

def pillsbury():
    """French, 1900, after photographs: overcoat worn open over a buttoned double-breasted coat, right fist at the chest, left hand low with a curling sheet."""
    s = Sdf()
    hip = [(-.095, .93, 0), (.095, .93, 0)]; knee = [(-.108, .50, .012), (.108, .51, .040)]; ank = [(-.118, .085, -.015), (.122, .085, .040)]
    for h, k_, a in zip(hip, knee, ank):
        s.add(chain([h, k_, a], [.098, .072, .062]), .05)
        s.add(cone(a, (a[0], .05, a[2] + .015), .066, .074), .02)
    s.warp(fold([knee[0], knee[1], ank[0], ank[1], (0, .86, .08)], (12, 7, 12), .007, .13))
    # waistcoat and shirt
    s.add(ell((0, 1.02, .005), (.158, .17, .122)), .05); s.add(ell((0, 1.17, .012), (.155, .17, .120)), .05); s.add(ell((0, 1.34, -.005), (.172, .15, .108)), .05)
    s.cut(chain([(0, 1.40, .130), (0, 1.18, .150), (0, .93, .145)], [.004, .0035, .0035]), .004)
    for y in (.98, 1.07, 1.16):
        for x in (-.052, .052): s.add(ell((x, y, .128), (.012, .012, .009)), .002)
    # shoulders and arms: the right fist grips the coat edge, the left forearm reaches forward
    shR, elR, wrR = (-.195, 1.45, -.01), (-.305, 1.185, -.030), (-.125, 1.265, .150)
    shL, elL, wrL = (.195, 1.45, -.01), (.275, 1.165, -.045), (.285, 1.030, .170)
    s.add(chain([(-.09, 1.505, -.015), shR, elR, wrR], [.070, .080, .068, .052]), .045)
    s.add(chain([(.09, 1.505, -.015), shL, elL, wrL], [.070, .080, .068, .052]), .045)
    # the coat: a shell hung from the shoulders, open in front
    def coat(p):
        y = p[..., 1]; t = np.clip((1.48 - y) / .95, 0, 1)
        rx = .188 - .030 * np.exp(-((y - 1.14) / .14) ** 2) + .075 * np.clip((1.05 - y) / .5, 0, 1)
        rz = .128 + .060 * np.clip((1.05 - y) / .5, 0, 1)
        x, z = p[..., 0], p[..., 2] + .012
        ang = np.arctan2(x, z)
        flute = .014 * np.clip((1.0 - y) / .4, 0, 1) * np.sin(ang * 9 + noise(p, (1, .5, 1)) * 1.2)
        r = np.sqrt((x / rx) ** 2 + (z / rz) ** 2)
        d = (r - 1) * np.minimum(rx, rz) - flute
        d = np.abs(d + .004) - .011
        open_ = .30 + .62 * np.clip((1.25 - y) / .75, 0, 1) + .25 * np.clip((y - 1.25) / .2, 0, 1) * 0
        d = smax(d, (open_ - np.abs(ang)) * np.sqrt(x * x + z * z) * .9, .012)
        d = smax(d, .60 + .03 * np.sin(ang * 5) - y, .012)
        return smax(d, y - 1.50, .03)
    s.add(coat, .012)
    for x in (-1, 1):  # lapels
        s.add(_ellr((x * .068, 1.36, .118), (.036, .115, .011), rotation(-6, x * 26, x * 16)), .010)
        s.cut(box((x * .100, 1.395, .128), (.022, .003, .02), .001, (0, 0, x * -35)), .003)
        s.add(box((x * .200, .985, .070), (.040, .013, .012), .006, (0, x * 58, 0)), .006)
    s.warp(fold([elR, elL, wrR, wrL, shR, shL, (0, 1.12, -.12)], (11, 8, 11), .0075, .11))
    for w_, e_ in ((wrR, elR), (wrL, elL)):
        w_, e_ = V(*w_), V(*e_); u = (w_ - e_) / np.linalg.norm(w_ - e_)
        s.add(cone(w_ - u * .012, w_ + u * .008, .057, .055), .004); s.add(cone(w_ + u * .008, w_ + u * .022, .040, .039), .003)
    # neck, collar, bow tie
    s.add(cone((0, 1.47, -.005), (0, 1.60, .008), .062, .057), .02)
    s.add(torus((0, 1.515, .002), .062, .013, (12, 0, 0)), .004); s.add(torus((0, 1.532, -.018), .079, .020, (22, 0, 0)), .012)
    for x in (-1, 1): s.add(_ellr((x * .026, 1.497, .074), (.026, .014, .009), rotation(0, 0, x * 12)), .003)
    head(s, (0, 1.692, .015), (2, 6, 0), beard=.010)
    hand(s, V(*wrR) + V(.012, .006, .004), (.92, .30, .10), (0, -.2, -1), 1, 1.15)
    hand(s, V(*wrL) + V(0, -.004, .012), (.05, -.25, 1), (0, -1, -.2), 1, .75)
    def sheet(p):                                                            # a stiff paper, curling down at its far end
        q = p - V(.290, .965, .330); y = q[..., 1] + 1.3 * np.maximum(q[..., 2], 0) ** 2 + .10 * q[..., 2]
        return np.max([np.abs(y) - .0075, np.abs(q[..., 0]) - .085, np.abs(q[..., 2]) - .165], 0)
    s.add(sheet, .003)
    shoe(s, (-.118, .075, -.010), (-.158, 0, .170)); shoe(s, (.122, .075, .045), (.180, 0, .218))
    s.add(box((0, -.03, .04), (.33, .035, .27), .01), .004)
    s.cut(flat_base(-.065), .001)
    return mesh(s, (-.40, -.08, -.32), (.44, 1.90, .54), .0068, 40000)

def hiker():
    """T. A. R. Kitson's 'Hiker': campaign hat, rolled sleeves, rifle held level across the thighs."""
    s = Sdf()
    hip = [(-.095, .93, 0), (.095, .93, 0)]; knee = [(-.150, .50, .05), (.140, .50, .015)]; ank = [(-.215, .10, -.01), (.200, .10, -.04)]
    for h, k_, a in zip(hip, knee, ank):
        s.add(chain([h, V(*h) * .45 + V(*k_) * .55, k_], [.100, .092, .070]), .05)
        mid = V(*k_) * .62 + V(*a) * .38
        s.add(chain([k_, mid, a], [.063, .064, .047]), .015)                 # leggings
        for f in (.12, .30, .48, .66, .84):
            q = V(*k_) * (1 - f) + V(*a) * f; s.add(ell((q[0] * 1.02 + np.sign(q[0]) * .052, q[1], q[2]), (.010, .012, .012)), .003)
        q = V(*k_) * .93 + V(*a) * .07; s.add(cone(q, q - V(0, .018, 0), .071, .070), .004)
    s.warp(fold([knee[0], knee[1], hip[0], hip[1], (0, .86, .08)], (10, 7, 10), .010, .15))
    s.add(ell((0, 1.00, 0), (.160, .13, .115)), .05); s.add(ell((0, 1.17, .008), (.155, .17, .112)), .05); s.add(ell((0, 1.36, .002), (.182, .15, .118)), .05)
    shR, elR, wrR = (-.200, 1.45, -.01), (-.300, 1.18, -.055), (-.185, 1.005, .130)
    shL, elL, wrL = (.200, 1.45, -.01), (.305, 1.20, .010), (.170, 1.060, .215)
    for sh, el, wr in ((shR, elR, wrR), (shL, elL, wrL)):
        x = np.sign(sh[0]); mid = V(*sh) * .35 + V(*el) * .65
        s.add(chain([(x * .09, 1.505, -.012), sh, mid], [.066, .076, .066]), .045)
        s.add(chain([mid, el], [.069, .062]), .012)                          # rolled cuff
        s.add(chain([el, V(*el) * .65 + V(*wr) * .35, wr], [.044, .047, .029]), .010)
    s.warp(fold([elR, elL, shR, shL, (0, 1.10, .1), (.1, 1.12, -.1), (-.1, 1.12, -.1), (0, 1.3, .12)], (9, 7, 9), .011, .13))
    s.cut(chain([(0, 1.46, .110), (.004, 1.30, .128), (0, 1.12, .125)], [.005, .004, .004]), .005)
    for x in (-1, 1):
        s.add(box((x * .085, 1.325, .112), (.044, .046, .010), .008, (4, x * 20, 0)), .008)
        s.add(box((x * .083, 1.362, .120), (.046, .014, .008), .006, (4, x * 20, 0)), .003)
        s.add(_ellr((x * .040, 1.485, .072), (.036, .020, .012), rotation(24, x * 24, x * -26)), .006)
    # cartridge belt
    def belt(p):
        q = np.stack([p[..., 0] / .172, p[..., 2] / .130], -1); r = np.sqrt((q * q).sum(-1)); a = np.arctan2(p[..., 0], p[..., 2])
        return np.maximum((r - 1) * .13 - .012 - .006 * np.abs(np.sin(a * 22)) , np.abs(p[..., 1] - 1.025 + .02 * np.cos(a)) - .033)
    s.add(belt, .006); s.add(box((0, 1.005, .142), (.028, .026, .008), .005), .002)
    s.add(cone((0, 1.47, 0), (0, 1.60, .012), .058, .055), .02)
    w = head(s, (0, 1.692, .018), (2, 24, 0))
    # campaign hat with dented crown and wavy brim
    R = rotation(-6, 24, 0); o = V(0, 1.755, .005)
    def hat(p):
        q = (p - o) @ R; r = np.hypot(q[..., 0], q[..., 2] * .93); a = np.arctan2(q[..., 0], q[..., 2])
        crown = length(np.stack([q[..., 0], np.maximum(np.abs(q[..., 1] - .040) - .036, 0) * 1.0, q[..., 2] * .9], -1)) - (.088 - .10 * np.clip(q[..., 1], 0, .1))
        crown = smax(crown, q[..., 1] - .098 + .020 * np.exp(-(q[..., 0] / .022) ** 2), .015)
        brim = np.maximum(np.abs(q[..., 1] - .006 - .020 * np.cos(2 * a + .4) * np.clip(r / .17, 0, 1) ** 2) - .006, r - .172)
        return smin(crown, brim, .014)
    s.add(hat, .004); s.add(lambda p: np.maximum(np.abs(np.hypot(((p - o) @ R)[..., 0], ((p - o) @ R)[..., 2] * .92) - .090) - .004, np.abs(((p - o) @ R)[..., 1] - .022) - .010), .002)
    # Krag rifle, butt at his right hip, muzzle to his left
    A, B = V(-.40, .925, .055), V(.60, 1.090, .275); L = lambda t: A * (1 - t) + B * t
    n = V(0, -1, 0)
    s.add(chain([L(0) + n * .035, L(.12) + n * .030, L(.27)], [.030, .029, .020]), .010); s.add(cone(L(0) + n * .01, L(0) + n * .060, .022, .022), .012)
    s.add(cone(L(.25), L(.80), .021, .015), .010); s.add(cone(L(.70) - n * .008, L(1.02) - n * .008, .0095, .0085), .003)
    s.add(cone(L(.30) - n * .02, L(.42) - n * .02, .013, .012), .006); s.add(cone(L(.33) - n * .02, L(.33) - n * .02 + V(-.01, -.02, .055), .007, .009), .003)
    s.add(torus(L(.31) + n * .035, .022, .004, (90, 12, 0)), .002)
    s.add(chain([L(.10) + n * .055, L(.32) + n * .115 + V(0, 0, .015), L(.55) + n * .100 + V(0, 0, .015), L(.72) + n * .018], [.006] * 4), .002)
    hand(s, V(*wrR), V(.35, -.55, .55), (.5, .5, -.3), 1, 1.0); hand(s, V(*wrL), V(-.5, .15, .45), (0, 1, .3), -1, 1.0)
    for k_ in range(4):
        q = L(.265 + k_ * .020); s.add(torus(tuple(q), .025, .009, (0, 12, 80)), .004)
        q = L(.615 + k_ * .020); s.add(torus(tuple(q), .023, .009, (0, 12, 80)), .004)
    shoe(s, (-.215, .085, -.01), (-.300, 0, .160)); shoe(s, (.200, .085, -.04), (.275, 0, .140))
    s.add(box((0, -.03, .03), (.40, .035, .25), .01), .004); s.cut(flat_base(-.065), .001)
    return mesh(s, (-.50, -.08, -.30), (.68, 1.94, .40), .0068, 44000)

def gopher(lean=True):
    """Goldy: broad cheeks, buck teeth, ribbed sweater with a block M. Leaning on the M, ankles crossed."""
    s = Sdf(); T = 9 if lean else 0          # degrees of lean towards the M (his right, -x)
    R = rotation(0, 0, T); W = lambda x, y, z: tuple(R @ V(x, y, z)) if lean else (x, y, z)
    fur = lambda a: (lambda p: a * np.sin(noise(p, (10, 4, 10)) * 5))
    if lean:
        hip = [W(-.085, .60, 0), W(.095, .60, 0)]
        s.add(chain([hip[0], (.13, .36, .06), (.300, .10, .110)], [.125, .088, .058]), .06)      # crossed in front
        s.add(chain([hip[1], (.06, .34, -.01), (.120, .10, -.020)], [.125, .090, .060]), .05)
        feet = [((.300, .09, .110), (.420, 0, .245)), ((.120, .09, -.02), (.165, 0, .150))]
    else:
        hip = [(-.10, .60, 0), (.10, .60, 0)]
        for x in (-1, 1): s.add(chain([(x * .10, .60, 0), (x * .13, .36, .01), (x * .135, .10, 0)], [.125, .092, .066]), .05)
        feet = [((-.135, .09, 0), (-.185, 0, .165)), ((.135, .09, 0), (.185, 0, .165))]
    for a, t in feet:
        shoe(s, a, t, k=.03); s.add(ell((t[0], .045, t[2] - .04), (.070, .048, .095)), .03)
        for d in (-.032, 0, .032): s.add(ell((t[0] + d, .034, t[2] + .045), (.017, .026, .030)), .008)
    s.warp(fur(.0035))
    # sweater
    s.add(_ellr(W(0, .80, .01), (.205, .23, .170), R), .06); s.add(_ellr(W(0, 1.02, .0), (.215, .20, .165), R), .08)
    band = lambda c, r, h, n=60: (lambda p: _band(p, c, r, h, n, R))
    s.add(band(W(0, .615, .01), (.198, .165), .042), .010)
    ch = W(0, 1.12, 0)
    if lean:
        armR = [W(-.17, 1.10, .0), W(-.40, 1.10, .03), W(-.60, 1.105, .10)]         # resting along the top of the M
        armL = [W(.18, 1.08, 0), W(.355, .87, -.02), W(.215, .70, .13)]              # fist on hip
    else:
        armR = [(-.18, 1.08, 0), (-.37, .90, .05), (-.30, 1.12, .22)]; armL = [(.18, 1.08, 0), (.36, .88, -.01), (.22, .70, .13)]
    for arm in (armR, armL):
        s.add(chain(arm, [.098, .082, .066]), .05)
        a, b = V(*arm[1]), V(*arm[2]); u = (b - a) / np.linalg.norm(b - a)
        s.add(cone(b - u * .03, b + u * .015, .070, .066), .006)
        c = b + u * .070
        s.warp(fold([a], (9, 7, 9), .009, .13))
        s.add(ell(tuple(c), (.062, .055, .062)), .02)
        side = np.cross(u, V(0, 0, 1) if abs(u[2]) < .8 else V(0, 1, 0)); side /= np.linalg.norm(side)
        for q in (-.036, -.012, .012, .036): s.add(cone(c + side * q + u * .02, c + side * q * 1.05 + u * .062 + V(0, -.014, .018), .017, .014), .005)
        s.add(cone(c + V(0, .02, .03), c + u * .035 + V(0, .036, .052), .018, .014), .006)
    s.warp(fold([W(0, .74, .12), W(.1, .8, -.1)], (6, 9, 6), .008, .16))
    M = [(-.105, -.085), (-.105, .085), (-.045, .085), (0, .015), (.045, .085), (.105, .085), (.105, -.085)]
    def letter(p):
        q = (p - V(*W(0, .92, .165))) @ R
        d = np.full(p.shape[:-1], 9., np.float32)
        for (a, b), (c, e), r in ((M[1], M[0], .021), (M[5], M[6], .021), ((-.085, .085), (0, -.03), .021), ((.085, .085), (0, -.03), .021)):
            ax, ay = np.float32(a), np.float32(b); vx, vy = c - a, e - b
            h = np.clip(((q[..., 0] - ax) * vx + (q[..., 1] - ay) * vy) / (vx * vx + vy * vy), 0, 1)
            d = np.minimum(d, np.maximum(np.abs(q[..., 0] - ax - h * vx), np.abs(q[..., 1] - ay - h * vy) * .9) - r)
        for x in (-.098, .098): d = np.minimum(d, np.maximum(np.abs(q[..., 0] - x) - .038, np.abs(q[..., 1] + .088) - .014))
        return np.maximum(d, np.abs(q[..., 2] + .35 * q[..., 0] ** 2 * 6) - .026)
    s.add(letter, .003)
    s.add(band(W(0, 1.205, .005), (.115, .110), .030, 44), .012)
    # head, slightly turned to the viewer
    hd = V(*W(0, 1.455, .03)); H = rotation(-3, -10 if lean else 0, 3 if lean else 0) * 1.0
    HS = 1.24                                 # the mascot's head is oversized
    s.add(chain([W(0, 1.12, 0), W(0, 1.36, .01)], [.115, .120]), .03)
    w = lambda x, y, z: tuple(hd + H @ V(x, y, z) * HS); E = lambda c, r, rot=(0, 0, 0): _ellr(w(*c), tuple(q * HS for q in r), H @ rotation(*rot))
    hs = Sdf()
    hs.add(E((0, .055, -.02), (.150, .165, .150)), .05)
    for x in (-1, 1):
        hs.add(E((x * .098, -.055, .035), (.098, .092, .105)), .05)          # cheeks
        hs.add(E((x * .118, .200, -.03), (.048, .052, .024)), .015); hs.cut(E((x * .120, .204, .000), (.028, .032, .014)), .008)
    hs.warp(fur(.0040))
    hs.add(E((0, -.028, .130), (.082, .056, .070)), .03)                     # muzzle
    hs.add(E((0, .012, .200), (.036, .026, .024)), .006)                     # nose
    hs.cut(chain([w(-.128, -.030, .110), w(-.075, -.078, .155), w(0, -.098, .182), w(.075, -.078, .155), w(.128, -.030, .110)], [.006, .013, .018, .013, .006]), .006)
    hs.add(E((0, -.135, .105), (.070, .032, .058)), .02)                     # chin under the grin
    for x in (-1, 1):
        hs.add(box(w(x * .0175, -.104, .190), (.0195, .032, .011), .006, None), .002)
        hs.add(E((x * .046, .078, .118), (.034, .050, .028)), .004)          # eyes
        hs.cut(E((x * .040, .070, .150), (.013, .021, .008)), .003)
        hs.add(E((x * .058, .150, .108), (.040, .012, .020), (0, x * 14, x * -3)), .006)
    s.add(hs, .020)
    # tail
    s.add(chain([W(.02, .62, -.15), (.06, .42, -.26), (.10, .22, -.27)], [.050, .045, .030]), .03)
    if not lean: s.add(lambda p: np.maximum(np.hypot(p[..., 0], p[..., 2]) - .30 - .012 * np.sin(np.arctan2(p[..., 0], p[..., 2]) * 7), np.abs(p[..., 1] + .10) - .10), .015); s.cut(flat_base(-.2), .002)
    else: s.cut(flat_base(0), .001)
    return mesh(s, (-1.0, -.24, -.40), (.56, 1.92, .44), .0085, 34000)

def _band(p, c, r, h, n, R):
    q = (p - V(*c)) @ R; a = np.arctan2(q[..., 0], q[..., 2])
    d = (np.sqrt((q[..., 0] / r[0]) ** 2 + (q[..., 2] / r[1]) ** 2) - 1) * min(r)
    return np.maximum(d - .006 - .004 * np.abs(np.sin(a * n / 2)), np.abs(q[..., 1]) - h)

def quixote():
    """Gaunt welded-bronze knight with lance and round shield."""
    s = Sdf()
    s.add(chain([(-.06, .98, 0), (-.10, .52, .05), (-.12, .04, -.02)], [.040, .030, .024]), .03)
    s.add(chain([(.06, .98, 0), (.12, .53, .03), (.18, .04, .06)], [.040, .030, .024]), .03)
    for x, z in ((-.12, -.02), (.18, .06)): s.add(chain([(x, .035, z - .04), (x * 1.15, .022, z + .15)], [.030, .016]), .02)
    s.add(chain([(0, .98, 0), (.01, 1.22, -.02), (0, 1.48, .01)], [.055, .045, .070]), .04)
    for i in range(6): s.add(torus((0, 1.20 + i * .045, -.002), .070 + .008 * i - .001 * i * i, .010, (10, 0, 4 * (i % 2) - 2)), .008)
    s.add(chain([(-.17, 1.50, 0), (0, 1.53, .0), (.17, 1.49, 0)], [.040, .045, .040]), .03)
    s.add(chain([(-.17, 1.50, 0), (-.32, 1.24, .02), (-.27, 1.13, .22)], [.032, .024, .020]), .02)
    s.add(chain([(.17, 1.49, 0), (.29, 1.24, .06), (.20, 1.10, .20)], [.032, .024, .020]), .02)
    s.add(chain([(0, 1.53, 0), (.01, 1.68, .02)], [.030, .026]), .02)
    s.add(ell((.012, 1.77, .03), (.055, .098, .070)), .02); s.add(chain([(.012, 1.78, .09), (.012, 1.75, .125)], [.010, .012]), .008)
    s.add(chain([(.012, 1.70, .08), (.02, 1.54, .13)], [.030, .006]), .012)
    for x in (-1, 1): s.cut(ell((.012 + x * .024, 1.785, .092), (.013, .010, .014)), .006); s.add(chain([(.012, 1.733, .10), (.012 + x * .055, 1.735, .10)], [.007, .003]), .004)
    s.add(lambda p: np.maximum(np.abs(np.hypot(p[..., 0] - .012, p[..., 2] - .02) - .11 * np.clip((1.88 - p[..., 1]) / .05, .55, 1)) - .010, np.abs(p[..., 1] - 1.855) - .012), .015)
    s.add(ell((.012, 1.865, .02), (.066, .050, .078)), .012)
    s.add(_ellr((.235, 1.07, .235), (.200, .200, .030), rotation(-8, 24, 0)), .010); s.add(ell((.243, 1.07, .262), (.038, .038, .030)), .015)
    s.warp(lambda p: .0034 * noise(p, 16) + .0022 * noise(p, 34))            # weld beads
    s.add(chain([(-.285, .02, .27), (-.265, 1.2, .235), (-.230, 2.45, .17)], [.014, .017, .009]), .008); s.add(cone((-.266, 1.02, .24), (-.264, 1.12, .238), .045, .018), .006)
    s.add(box((.02, -.02, .05), (.33, .03, .27), .008), .004); s.cut(flat_base(-.045), .001)
    return mesh(s, (-.44, -.06, -.30), (.50, 2.50, .42), .0095, 18000)

def kneeling(female):
    """Voss-Andreae's Spannungsfeld figure, seated on its heels, hands resting on the thighs."""
    s = Sdf(); f = female
    sw = .172 if f else .205; hw = .100 if f else .092
    for x in (-1, 1):
        s.add(chain([(x * hw, .245, -.115), (x * (hw + .055), .215, .120), (x * (hw + .080), .110, .315)], [.112 if f else .105, .098, .070]), .05)
        s.add(chain([(x * (hw + .080), .070, .320), (x * (hw + .035), .075, .040), (x * (hw - .010), .070, -.230)], [.064, .068, .042]), .03)
        s.add(chain([(x * (hw - .010), .060, -.230), (x * (hw - .025), .030, -.330)], [.040, .028]), .03)
        s.add(chain([(x * .05, .855, -.015), (x * sw, .825, -.015), (x * (sw + .035), .600, -.030)], [.055, .066 if f else .078, .047 if f else .056]), .05)
        s.add(chain([(x * (sw + .035), .600, -.030), (x * (sw + .030), .500, .060), (x * (sw - .02), .335, .165)], [.046, .045, .029]), .03)
        hand(s, (x * (sw - .02), .335, .165), (-x * .15, -.18, 1), (0, -1, 0), x, .25, .95)
        s.add(ell((x * .068, .725, .075), (.068, .062, .058) if f else (.085, .062, .045)), .03)
    s.add(ell((0, .270, -.080), (.172 if f else .160, .125, .130)), .06); s.add(ell((0, .465, -.010), (.128 if f else .142, .16, .098)), .06)
    s.add(ell((0, .690, -.012), (.150 if f else .182, .165, .110)), .06)
    s.cut(chain([(0, .82, -.150), (0, .60, -.140), (0, .36, -.150)], [.016, .020, .014]), .04)
    s.add(cone((0, .84, -.012), (0, .985, .008), .050 if f else .060, .047 if f else .056), .03)
    head(s, (0, 1.075, .015), (0, 0, 0), hair='short', female=f, detail=0)
    s.cut(flat_base(0), .001)
    return s

def slabs(s, scale, count):
    """The figure cut by `count` parallel plates; each plate is a set of outlines in (z, y)."""
    h = .006; z = np.arange(-.42, .46, h); y = np.arange(-.03, 1.25, h); out = []
    lim = .30; pitch = 2 * lim / count
    G = np.stack(np.meshgrid(z, y, indexing='ij'), -1)
    for i in range(count):
        x = -lim + (i + .5) * pitch
        p = np.concatenate([np.full(G.shape[:2] + (1,), x), G[..., 1:], G[..., :1]], -1).astype(np.float32)
        d = np.pad(s(p), 1, constant_values=1.)
        polys = [Polygon(np.c_[(c[:, 0] - 1) * h + z[0], (c[:, 1] - 1) * h + y[0]]) for c in find_contours(d, 0) if len(c) > 8]
        polys = sorted((q.buffer(0).simplify(.0016) for q in polys), key=lambda q: -q.area)
        rings = []
        for q in polys:
            if q.is_empty or q.area < 2e-4 or q.geom_type != 'Polygon': continue
            host = next((r for r in rings if Polygon(r[0]).contains(q.representative_point())), None)
            c = [[round(a * scale, 3), round(b * scale, 3)] for a, b in q.exterior.coords[:-1]]
            c0 = q.exterior.coords[:-1]
            if host: host.append(c0)
            else: rings.append([c0])
        rings = [[[[round(a * scale, 3), round(b * scale, 3)] for a, b in c] for c in r] for r in rings]
        if rings: out.append({'x': round(x * scale, 4), 'parts': rings})
    return out

# ------------------------------------------------------------------ abstract pieces

def cragg():
    """David (2013): stacked ellipses that slide and twist as they rise, 2.7 m of polished dark bronze."""
    m, n = 170, 84; t = np.linspace(0, 1, m); a = np.linspace(0, 2 * np.pi, n, endpoint=False); H = 2.72
    knots = np.array([  # height, half-width, half-depth, offset x, offset z, twist (deg): read off the photograph
        [0, .27, .21, .00, 0, 0], [.06, .20, .17, -.02, .02, 15], [.12, .37, .24, -.02, .02, 35], [.18, .25, .21, .05, -.03, 60], [.25, .40, .25, .04, .02, 85],
        [.31, .27, .21, -.02, .05, 110], [.38, .38, .24, -.06, -.02, 140], [.45, .27, .20, .00, .00, 165], [.53, .37, .22, .10, .03, 190], [.61, .43, .24, .12, .02, 205],
        [.69, .31, .22, .02, -.03, 230], [.77, .42, .26, -.10, .00, 250], [.86, .47, .30, -.12, .02, 262], [.93, .40, .27, -.05, .02, 270], [.98, .22, .16, .00, .01, 275], [1, .04, .03, .02, .0, 276]])
    from scipy.interpolate import PchipInterpolator, CubicSpline
    k = np.stack([(PchipInterpolator if c in (1, 2) else CubicSpline)(knots[:, 0], knots[:, c])(t) for c in range(1, 6)], -1)
    r = np.zeros((m, n, 3))
    for i in range(m):
        tw = np.radians(k[i, 4]); lobe = 1 + .10 * np.cos(3 * a + tw * 2)
        x, z = k[i, 0] * np.cos(a) * lobe, k[i, 1] * np.sin(a) * lobe
        r[i] = np.c_[k[i, 2] + x * np.cos(tw) - z * np.sin(tw), np.full(n, t[i] * H) + .10 * np.sin(a + tw) * np.sin(np.pi * t[i]), k[i, 3] + x * np.sin(tw) + z * np.cos(tw)]
    r[0, :, 1] = 0
    return loft(r)

def flame():
    """Centrepiece of The Ribs of Humanity: pink granite, stepped ribs below, flame tongues above."""
    s = Sdf()
    def body(p):
        y = p[..., 1]; tw = .25 * y
        x = p[..., 0] - .10 * np.sin(y * 1.7); z = p[..., 2]
        w = .60 - .10 * y + .10 * np.exp(-((y - 1.9) / .5) ** 2)
        d = length(np.stack([np.maximum(np.abs(x) - w + .18, 0), np.maximum(np.abs(z) - .20, 0)], -1)) - .18
        return np.maximum(d, y - 2.25) * .8
    s.add(body, .05)
    for x, y, z, w, h, rz, ry in ((-.18, 2.02, .06, .44, .48, 16, 18), (.22, 2.22, .02, .36, .56, -22, -16), (.02, 2.46, -.05, .27, .46, 4, 30),
                              (.58, 2.50, .02, .17, .50, -40, 8)):
        s.add(_ellr((x, y, z), (w, h, .15), rotation(0, ry, rz)), .06)        # overlapping flame leaves
        s.cut(_ellr((x + .06, y + .12, z + .17), (w * .55, h * .62, .06), rotation(0, ry, rz + 8)), .04)
    # carved steps up one side and flowing grooves on the other
    s.warp(lambda p: .045 * np.clip(np.sin(p[..., 1] * 21) * 3, -1, 1) * np.clip((p[..., 0] + .02) / .12, 0, 1) * np.clip((1.35 - p[..., 1]) / .1, 0, 1)
           + .022 * np.sin(p[..., 0] * 26 + 3.2 * np.sin(p[..., 1] * 2.6)) * np.clip((p[..., 1] - 1.2) / .4, 0, 1) + .010 * noise(p, 4) + .004 * noise(p, 13))
    s.cut(flat_base(0), .001)
    return mesh(s, (-.95, -.02, -.50), (1.0, 3.1, .55), .020, 16000)

def standing_stone(seed, w, d, h):
    r = np.random.default_rng(seed); s = Sdf(); lean = r.uniform(-.07, .07, 2); o = r.uniform(0, 9, 3).astype(np.float32); waist = r.uniform(.3, .75) * h
    def f(p):
        y = p[..., 1]; x, z = p[..., 0] - lean[0] * y - .05 * np.sin(y * 3 + seed), p[..., 2] - lean[1] * y
        k = 1 - .22 * np.exp(-((y - waist) / (.18 * h)) ** 2) - .25 * np.clip((y - .8 * h) / (.25 * h), 0, 1)
        q = np.stack([np.abs(x) - w * k + .05, np.abs(y - h / 2) - h / 2 + .05, np.abs(z) - d * k + .05], -1)
        return length(np.maximum(q, 0)) + np.minimum(q.max(-1), 0) - .05 + .028 * noise(p + o, (3, 1.6, 3)) + .010 * noise(p + o, 11)
    s.add(f); s.cut(flat_base(0), .001)
    return mesh(s, (-w - .3, -.02, -d - .3), (w + .3, h + .15, d + .3), .022, 3200)

def corten_block():
    """Weathered-steel drum block with a bored eye, beside Adjacent Possible."""
    s = Sdf()
    s.add(lambda p: box((0, .55, 0), (.75, .55, .48), .10)(p) + .035 * noise(p, 2.2) + .010 * noise(p, 8), .01)
    s.cut(lambda p: np.hypot(p[..., 0] + .12, p[..., 1] - .62) - .34 + .008 * noise(p, 6), .03); s.cut(flat_base(0), .001)
    return mesh(s, (-1.0, -.02, -.75), (1.0, 1.35, .75), .022, 5000)

def taconite(seed, w, h, d, slab=False):
    """Quarried taconite: bedded, broken along the layers. A slab has one face cut flat (its mirror is added in statues.js)."""
    r = np.random.default_rng(seed); s = Sdf(); o = r.uniform(0, 9, 3).astype(np.float32); planes = []
    for _ in range(9):                                                       # broken faces
        a = r.uniform(0, 2 * np.pi); n = V(np.cos(a), r.uniform(-.25, .45), np.sin(a)); n /= np.linalg.norm(n)
        planes.append((n, float(np.hypot(n[0] * w, n[2] * d)) * r.uniform(.72, .95)))
    tilt = r.uniform(-.14, .14, 2)
    def f(p):
        y = p[..., 1]; q = p + .10 * np.stack([noise(p + o, 1.1), 0 * y, noise(p + o + 4, 1.1)], -1)
        d_ = y - h * (1 + tilt[0] * p[..., 0] / w + tilt[1] * p[..., 2] / d) - .05 * noise(p + o, (1.4, .1, 1.4))
        for n, k in planes: d_ = smax(d_, q @ n - k - (n[1] * h * .5), .05)
        bed = y * 9 + noise(p + o, (.8, .4, .8)) * .8                        # layers stand out by turns
        step = np.floor(bed); g = np.sin(step * 12.9 + seed) * .5 + .5; u = bed - step
        d_ = d_ - .045 * g * np.minimum(1, np.minimum(u, 1 - u) * 6) + .016 * noise(p + o, (4, 9, 4)) + .006 * noise(p, 15)
        return d_ * .8
    s.add(f)
    if slab: s.cut(lambda p: d * .35 - p[..., 2] , .003)
    s.cut(flat_base(0), .001)
    return mesh(s, (-w * 1.4, -.02, -d * 1.4), (w * 1.4, h * 1.35, d * 1.4), .022, 9000)

def crucible():
    """The Crucible: a riveted steel bowl of curved plates, broken rim, 4.2 m across, 1.9 m high."""
    n, m = 150, 26; a = np.linspace(0, 2 * np.pi, n, endpoint=False); plates = 6
    edge = np.zeros(n); r_ = np.random.default_rng(4)
    lv = [1.0, .80, .97, .74, .93, .84]; sl = [-.10, .12, -.16, .10, .05, -.12]
    for i, q in enumerate(a):
        k = q / (2 * np.pi) * plates; j = int(k); u = k - j - .5
        edge[i] = lv[j] + sl[j] * u * 2 + .035 * np.sin(q * 23) + .025 * np.sin(q * 41 + 1)
    phi = np.linspace(.10, 1, m)[:, None] * (edge * 86)[None]      # degrees up from the bottom of the sphere
    phi = np.radians(phi); R, squash = 2.10, .93
    def shell(rad): return np.stack([rad * np.sin(phi) * np.cos(a), (R - rad * np.cos(phi)) * squash + .10, rad * np.sin(phi) * np.sin(a)], -1)
    o, i_ = shell(R), shell(R - .035)
    rings = np.concatenate([i_, o[::-1]])
    v = rings.reshape(-1, 3); M = len(rings); i, j = np.meshgrid(np.arange(M - 1), np.arange(n), indexing='ij'); k = (j + 1) % n
    A, B, C, D = i * n + j, i * n + k, (i + 1) * n + k, (i + 1) * n + j
    t = np.concatenate([np.stack([A, B, C], -1).reshape(-1, 3), np.stack([A, C, D], -1).reshape(-1, 3)])
    ctr = V(0, R * squash + .10, 0); g = (v - ctr) / np.linalg.norm(v - ctr, axis=1)[:, None]; g[:m * n] *= -1
    fn = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]])
    if (fn * g[t[:, 0]]).sum() < 0: t = t[:, ::-1]
    inside = np.zeros(len(v)); inside[:m * n] = 1
    return v.astype(np.float32), g.astype(np.float32), (1 - inside * .85).astype(np.float32), t   # shade channel marks the green inside

def adjacent():
    """Adjacent Possible: the bent rods traced through the LiDAR returns (tubes are swept in statues.js)."""
    return [  # local x (east), y, z (south); read from the point cloud, with the crossings from the photograph
        [(-2.6, 0, 1.0), (-3.2, 1.4, .4), (-3.4, 3.0, -.2), (-3.0, 4.6, -.8), (-2.3, 5.6, -1.4), (-1.9, 7.2, -2.0), (-2.1, 8.6, -2.2), (-1.7, 9.6, -2.4), (-1.8, 11.2, -2.6)],
        [(-1.7, 9.7, -2.4), (-2.4, 9.5, -2.7), (-3.1, 9.4, -2.9)],
        [(-2.0, 7.4, -1.9), (-1.0, 8.6, -1.0), (.0, 9.3, -.2), (1.0, 9.2, .8), (1.9, 8.1, 2.2), (2.7, 6.7, 3.6), (3.4, 6.2, 4.6), (4.0, 6.4, 5.5)],
        [(-1.2, 0, 2.2), (-1.0, 1.8, 1.4), (-.6, 3.4, .4), (.2, 4.9, -.2), (.6, 6.4, -.9), (.4, 7.8, -1.4), (-.5, 8.0, -1.3), (-1.4, 7.0, -.9), (-2.2, 5.6, -.5)],
        [(1.8, 0, .8), (1.5, 1.6, .2), (1.6, 3.2, -.7), (1.2, 4.8, -1.6), (1.4, 6.3, -2.0), (.6, 7.2, -1.9), (-.2, 6.6, -1.2), (-.6, 5.0, -.4), (-1.6, 3.8, .2), (-2.8, 3.2, .1)],
        [(-3.4, 3.1, -.1), (-2.2, 2.6, .6), (-.9, 3.3, .5), (.4, 3.0, .2), (1.6, 3.3, -.6)],
        [(.4, 0, -1.4), (-.2, 1.6, -1.0), (-1.2, 2.7, -.6), (-1.6, 4.4, -.6), (-1.0, 5.9, -.9), (.5, 6.4, -.9), (1.4, 6.2, -1.9)],
        [(1.6, 3.2, -.7), (2.2, 3.6, 1.4), (2.6, 3.0, 2.8), (3.0, 1.8, 4.4), (3.5, 0, 5.6)],
        [(.1, 4.8, -.1), (.1, 3.9, 1.6), (-.4, 3.0, 3.2), (-1.2, 1.4, 4.6), (-1.9, 0, 5.6)],
        [(-2.4, 5.5, -1.3), (-1.4, 5.0, -1.8), (-.2, 4.9, -2.0), (1.2, 4.8, -1.6)],
        [(.6, 6.4, -.9), (.9, 5.0, .6), (.4, 3.8, 1.7), (.8, 2.0, 2.2), (.6, 0, 2.6)],
        [(-3.0, 4.6, -.8), (-1.7, 4.3, -.6), (-.6, 3.4, .4), (.6, 2.0, .6), (.9, 0, .3)]]

# ------------------------------------------------------------------ packing

STEP = .0005   # positions are kept to half a millimetre

def shell_normals(v, t):
    """Area-weighted vertex normals; statues.js computes the same and adds the stored difference."""
    f = np.cross(v[t[:, 1]] - v[t[:, 0]], v[t[:, 2]] - v[t[:, 0]]); n = np.zeros((len(v), 3))
    for k in range(3):
        for c in range(3): n[:, c] += np.bincount(t[:, k], f[:, c], len(v))
    return n / np.maximum(np.linalg.norm(n, axis=1), 1e-12)[:, None]

def walk(t):
    """The triangles in an order where nearly every one shares an edge with a recent one."""
    T, edge, done, out = t.tolist(), {}, bytearray(len(t)), []
    for i, (a, b, c) in enumerate(T):
        for e in ((a, b), (b, c), (c, a)): edge.setdefault(e, []).append(i)
    for s in range(len(T)):
        if done[s]: continue
        done[s] = 1; a, b, c = T[s]; out.append((a, b, c)); open_ = [(a, b), (b, c), (c, a)]
        while open_:
            a, b = open_.pop(); n = next((i for i in edge.get((b, a), ()) if not done[i]), None)
            if n is None: continue
            done[n] = 1; x = T[n]; c = x[(x.index(b) + 2) % 3]
            out.append((b, a, c)); open_ += [(c, b), (a, c)]
    return out

def encode(v, n, ao, t):
    """One byte per triangle: which of the last 15 edges it grows from, and which vertex it adds (0 = a new one).
    New vertices are stored as the difference from the middle of that edge. Read by unpack() in statues.js."""
    lo = v.min(0); q = np.round((v - lo) / STEP).astype(np.int64); edges, recent = [], []
    codes, extra, seq, num, guess, tris = bytearray(), bytearray(), [], {}, [], []
    def number(x):
        while x > 127: extra.append(x & 127 | 128); x >>= 7
        extra.append(x)
    def new(x, p): num[x] = len(seq); seq.append(x); guess.append(p)
    for tri in walk(t):
        hit = next(((edges.index(e), r) for r in range(3) if (e := (tri[r], tri[(r + 1) % 3])) in edges), None)
        if hit:
            A, B, C = (tri[(hit[1] + i) % 3] for i in range(3))
            if C not in num: k = 0; new(C, (num[A], num[B]))
            elif C in recent: k = recent.index(C) + 1
            else: k = 15; number(len(seq) - num[C])
            codes.append(hit[0] << 4 | k); edges = [(C, B), (A, C)] + edges[:13]
            if k in (0, 15): recent = [C] + recent[:13]
        else:
            A, B, C = tri; codes.append(0xF0)
            for x in tri:
                if x in num: number(len(seq) - num[x])
                else: extra.append(0); new(x, None)
            edges = [(B, A), (C, B), (A, C)] + edges[:12]; recent = [C, B, A] + recent[:11]
        tris.append((num[A], num[B], num[C]))
    seq, Q = np.array(seq), q[np.array(seq)]
    P = np.array([(0, 0, 0) if p is None and not i else Q[i - 1] if p is None else (Q[p[0]] + Q[p[1]]) >> 1 for i, p in enumerate(guess)])
    d = Q - P; d = np.where(d < 0, -2 * d - 1, 2 * d); assert d.max() < 65536
    own = n / np.maximum(np.linalg.norm(n, axis=1), 1e-9)[:, None]
    bend = np.clip(np.round((own[seq] - shell_normals(Q.astype(float), np.array(tris))) * 12), -127, 127).astype(np.int8)
    shade = np.diff(np.round(ao[seq] * 63).astype(int), prepend=0).astype(np.int8)
    return lo, bytes(codes), bytes(extra), b''.join(x.T.tobytes() for x in ((d & 255).astype(np.uint8), (d >> 8).astype(np.uint8), bend, shade))

def far(v, n, ao, t, cell=.1):
    """The version for the distance: vertices that share a cell joined, apart from those that face another way."""
    k = np.floor(v / cell).astype(np.int64) + 512; k = k[:, 0] * 1048576 + k[:, 1] * 1024 + k[:, 2]
    _, c = np.unique(k, return_inverse=True); big = np.abs(n).argmax(1); side = big * 2 + (n[np.arange(len(n)), big] > 0)
    u, w = np.unique(c * 6 + side, return_inverse=True); own = u // 6
    mean = lambda a, by, m: np.stack([np.bincount(by, a[:, i], m) for i in range(a.shape[1])], -1) / np.maximum(np.bincount(by, minlength=m), 1)[:, None]
    p = mean(v.astype(float), c, c.max() + 1)[own]; q = mean(n.astype(float), w, len(u)); shade = mean(ao[:, None].astype(float), w, len(u))[:, 0]
    whole = (c[t[:, 0]] != c[t[:, 1]]) & (c[t[:, 1]] != c[t[:, 2]]) & (c[t[:, 0]] != c[t[:, 2]]); t = w[t[whole]]
    used, t = np.unique(t, return_inverse=True)
    return p[used], q[used], shade[used], t.reshape(-1, 3)

def pack(items):
    blob, meta = bytearray(), {}
    for name, m in items.items():
        lo, codes, extra, rest = encode(*m)
        meta[name] = {'v': len(m[0]), 't': len(codes), 'x': len(extra), 'at': len(blob), 'lo': [round(float(x), 5) for x in lo]}
        blob += codes + extra + rest; print(f'{name:14s} {len(m[0]):6d} v {len(codes):6d} t')
    return bytes(blob), meta

if __name__ == '__main__':
    makers = {'pillsbury': pillsbury, 'hiker': hiker, 'goldy': lambda: gopher(True), 'goldyWood': lambda: gopher(False), 'quixote': quixote, 'cragg': cragg,
              'flame': flame, 'corten': corten_block, 'rock0': lambda: taconite(3, 1.25, 1.05, 1.0), 'rock1': lambda: taconite(8, 1.35, .80, .95), 'rock2': lambda: taconite(21, 1.3, .85, .85), 'mirror': lambda: taconite(5, .80, 1.85, .40, True), 'crucible': crucible,
              'stone0': lambda: standing_stone(3, .26, .20, 1.9), 'stone1': lambda: standing_stone(8, .22, .17, 1.6), 'stone2': lambda: standing_stone(15, .20, .18, 2.2), 'stone3': lambda: standing_stone(22, .30, .24, 1.2)}
    only = sys.argv[1:]
    if only:                      # preview: build a few and dump them for inspection
        for k in only: np.savez(f'/tmp/statue_{k}.npz', *makers[k]())
        sys.exit()
    items = {k: f() for k, f in makers.items()}
    blob, meta = pack({**items, **{'~' + k: far(*m) for k, m in items.items()}})
    away = {k[1:]: meta.pop(k) for k in list(meta) if k[0] == '~'}
    out = {'step': STEP, 'meshes': meta, 'far': away, 'rods': adjacent(), 'slabs': {'man': slabs(kneeling(False), 2.50, 31), 'woman': slabs(kneeling(True), 2.45, 29)}}
    (HERE / 'statues.bin.gz').write_bytes(gzip.compress(blob, 9, mtime=0))
    (HERE / 'statues.json').write_text(json.dumps(out, separators=(',', ':')))
    print('bin', (HERE / 'statues.bin.gz').stat().st_size, 'json', (HERE / 'statues.json').stat().st_size)
