#!/usr/bin/env python3
"""Car models -> vehicles.bin.gz + vehicles.json.

Each car is two smooth shells (lower body, cabin) built from plan outlines stacked by height. Glass, lamps,
grilles, wheel arches and door gaps are cut into the shells along exact curves, so shading stays smooth and
edges stay crisp. Three levels of detail come from the same description, two more for the distance are reduced
from the third. Generic shapes, no real makes.
Axes: x forward, y up, z right; metres; the origin is on the ground under the middle of the car.
Needs numpy, scipy, shapely and meshoptimizer.
"""
import ctypes, gzip, json, os
import meshoptimizer
import numpy as np
import shapely
from scipy.interpolate import PchipInterpolator

from meshoptimizer._loader import lib as _lib
_z, _p = ctypes.c_size_t, ctypes.c_void_p  # the Python package leaves this out
_lib.meshopt_simplifyWithAttributes.argtypes = [_p, _p, _z, _p, _z, _z, _p, _z, _p, _z, _p, _z, ctypes.c_float, ctypes.c_uint, _p]

HERE = os.path.dirname(os.path.abspath(__file__))
# name: colour (linear), roughness, metalness, share of the paint colour, lamp (0 none, 1 head, 2 tail, 3 turn)
PALETTE = {
    'paint': ([1, 1, 1], .36, .25, 1, 0), 'gloss': ([.006, .006, .007], .12, 0, 0, 0), 'plastic': ([.022, .022, .023], .62, 0, 0, 0),
    'gap': ([.004, .004, .004], .95, 0, 0, 0), 'chrome': ([.62, .63, .64], .16, 1, 0, 0), 'tyre': ([.017, .017, .018], .88, 0, 0, 0),
    'alloy': ([.46, .47, .48], .3, .85, 0, 0), 'darkalloy': ([.05, .05, .055], .35, .7, 0, 0), 'disc': ([.2, .2, .2], .4, .9, 0, 0),
    'head': ([.9, .93, .98], .15, 0, 0, 1), 'housing': ([.05, .052, .055], .25, .5, 0, 0), 'reflector': ([.7, .71, .73], .1, 1, 0, 0),
    'tail': ([.30, .006, .008], .1, 0, 0, 2), 'taildark': ([.09, .003, .004], .1, 0, 0, 0), 'amber': ([.75, .22, .02], .15, 0, 0, 3),
    'plate': ([.42, .47, .53], .4, 0, 0, 0), 'plateink': ([.03, .06, .2], .5, 0, 0, 0), 'seat': ([.035, .034, .034], .85, 0, 0, 0),
    'seat2': ([.13, .115, .095], .8, 0, 0, 0), 'cabin': ([.014, .014, .015], .8, 0, 0, 0), 'liner': ([.2, .195, .185], .9, 0, 0, 0),
    'under': ([.006, .006, .006], .95, 0, 0, 0), 'steel': ([.13, .135, .14], .5, .5, 0, 0), 'mirror': ([.75, .77, .8], .03, 1, 0, 0),
    'glass': ([.012, .016, .016], .03, 0, 0, 0), 'privacy': ([.004, .005, .006], .03, 0, 0, 0), 'cover': ([.02, .02, .02], .03, 0, 0, 0), 'shade': ([0, 0, 0], 1, 0, 0, 0),
}
NAMES = list(PALETTE)
CLEAR = {'glass', 'privacy', 'cover', 'shade'}  # drawn in the see-through pass


class Mesh:
    def __init__(s, V, N, T, A): s.V, s.N, s.T, s.A = V, N, T, A

    def split(s, f):
        """Parts where f < 0 and f >= 0, cut exactly along f = 0."""
        f = np.where(np.abs(f) < 2e-4, 2e-4, f)
        neg = f[s.T] < 0; n = neg.sum(1)
        mix = (n == 1) | (n == 2)
        if not mix.any(): return s.take(n == 3), s.take(n == 0)
        T = s.T[mix]; g = neg[mix]; lone = np.where(n[mix] == 1, g.argmax(1), (~g).argmax(1))
        r = np.arange(len(T)); a, b, c = T[r, lone], T[r, (lone + 1) % 3], T[r, (lone + 2) % 3]
        E = np.sort(np.r_[np.c_[a, b], np.c_[a, c]], 1); U, inv = np.unique(E, axis=0, return_inverse=True); inv = inv.ravel()
        t = (f[U[:, 0]] / (f[U[:, 0]] - f[U[:, 1]]))[:, None]; mid = lambda X: X[U[:, 0]] * (1 - t) + X[U[:, 1]] * t
        k = len(s.V); p, q = k + inv[:len(T)], k + inv[len(T):]
        N = mid(s.N); N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-9
        V, N, A = np.r_[s.V, mid(s.V)], np.r_[s.N, N], np.r_[s.A, mid(s.A)]
        one, two = np.c_[a, p, q], np.r_[np.c_[p, b, c], np.c_[p, c, q]]; ln = g[r, lone]; ln2 = np.r_[ln, ln]
        return (Mesh(V, N, np.r_[s.T[n == 3], one[ln], two[~ln2]], A).tidy(), Mesh(V, N, np.r_[s.T[n == 0], one[~ln], two[ln2]], A).tidy())

    def score(s, *fs):
        """Same surface with edges along each f = 0, so that hair-thin bands can be cut there."""
        m = s
        for f in fs:
            a, b = m.split(f(m))
            if len(a.T) and len(b.T): m = Mesh(np.r_[a.V, b.V], np.r_[a.N, b.N], np.r_[a.T, b.T + len(a.V)], np.r_[a.A, b.A])
        return m

    def take(s, k): return Mesh(s.V, s.N, s.T[k], s.A).tidy()

    def tidy(s):
        u, i = np.unique(s.T, return_inverse=True)
        return Mesh(s.V[u], s.N[u], i.reshape(-1, 3), s.A[u])

    def rim(s):
        """Boundary edges in winding order."""
        e = np.r_[s.T[:, [0, 1]], s.T[:, [1, 2]], s.T[:, [2, 0]]]; k = {(a, b) for a, b in e.tolist()}
        return np.array([x for x in e.tolist() if (x[1], x[0]) not in k], int).reshape(-1, 2)

    def shift(s, d): return Mesh(s.V - s.N * d, s.N, s.T, s.A)


class Car:
    def __init__(s): s.V, s.N, s.T, s.M, s.W, s.n = [], [], [], [], [], 0; s.wheel = 0

    def add(s, m, mat):
        if not len(m.T): return
        s.V.append(m.V); s.N.append(m.N); s.T.append(m.T + s.n); s.n += len(m.V)
        s.M.append(np.full(len(m.V), NAMES.index(mat))); s.W.append(np.full(len(m.V), s.wheel))

    def sink(s, m, depth, mat, wall='gap'):
        """The patch pressed in by depth, with side walls."""
        s.add(m.shift(depth), mat)
        e = m.rim()
        if len(e) and depth > .003:
            a, b = m.V[e[:, 0]], m.V[e[:, 1]]; c, d = a - m.N[e[:, 0]] * depth, b - m.N[e[:, 1]] * depth
            s.quads(a, b, d, c, wall)

    def quads(s, a, b, c, d, mat):
        n = np.cross(b - a, d - a); n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-9; k = len(a); i = np.arange(k)
        s.add(Mesh(np.r_[a, b, c, d], np.r_[n, n, n, n], np.r_[np.c_[i, i + k, i + 2 * k], np.c_[i, i + 2 * k, i + 3 * k]], np.zeros((4 * k, 1))), mat)

    def grid(s, P, mat, flip=False): s.add(sheet(P, flip), mat)

    def blob(s, c, r, mat, e=.5, n=(12, 8), pitch=0, both=False):
        """Rounded box (superellipsoid) with half sizes r."""
        for side in ([1, -1] if both else [1]):
            u = np.linspace(0, 2 * np.pi, n[0] + 1); v = np.linspace(-np.pi / 2, np.pi / 2, n[1] + 1); p = lambda q: np.sign(q) * np.abs(q) ** e
            U, Vv = np.meshgrid(u, v); X = np.stack([p(np.cos(Vv)) * p(np.cos(U)), p(np.sin(Vv)), p(np.cos(Vv)) * p(np.sin(U))], -1) * np.array(r)
            if pitch: k, q = np.cos(pitch), np.sin(pitch); X = np.stack([X[..., 0] * k - X[..., 1] * q, X[..., 0] * q + X[..., 1] * k, X[..., 2]], -1)
            s.grid(X + np.array([c[0], c[1], c[2] * side]), mat)

    def box(s, x0, x1, y0, y1, z0, z1, mat):
        c = np.array([[x, y, z] for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)], float)
        f = np.array([[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]])
        s.quads(c[f[:, 0]], c[f[:, 1]], c[f[:, 2]], c[f[:, 3]], mat)


def sheet(P, flip=False, A=None):
    """Smoothly shaded grid of points."""
    r, c = P.shape[:2]; du, dv = np.gradient(P, axis=1), np.gradient(P, axis=0)
    if np.allclose(P[:, 0], P[:, -1]): du[:, 0] = du[:, -1] = (P[:, 1] - P[:, -2]) / 2
    N = np.cross(dv, du)
    for i in (0, r - 1):  # poles
        if np.linalg.norm(N[i]) < 1e-9: N[i] = N[1 if i == 0 else r - 2].mean(0)
    size = np.linalg.norm(N, axis=2, keepdims=True); N /= size + 1e-12
    if size[-1].min() < 1e-6 < size[-2].min():  # columns that meet in one point share its normal
        for j in np.where(size[-1, :, 0] < 1e-6)[0]: N[-1, j] = N[-2, np.linalg.norm(P[-1] - P[-1, j], axis=1) < 1e-6].mean(0)
        N[-1] /= np.linalg.norm(N[-1], axis=1, keepdims=True) + 1e-12
    i = np.arange(r * c).reshape(r, c); a, b, d, e = i[:-1, :-1].ravel(), i[:-1, 1:].ravel(), i[1:, :-1].ravel(), i[1:, 1:].ravel()
    T = np.r_[np.c_[a, d, b], np.c_[b, d, e]]
    if flip: T, N = T[:, ::-1], -N
    V = P.reshape(-1, 3); ar = np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1)
    return Mesh(V, N.reshape(-1, 3), T[ar > 1e-9], A if A is not None else np.zeros((r * c, 1)))


def poly(pts, r=.02):
    """Signed distance (negative inside) to a polygon with rounded corners."""
    g = shapely.Polygon(pts).buffer(-r).buffer(r, 12); edge = g.exterior; shapely.prepare(g)
    def f(a, b):
        p = shapely.points(a, b); d = shapely.distance(edge, p); return np.where(shapely.contains(g, p), -d, d)
    return f


def line(pts, w):
    g = shapely.LineString(pts)
    return lambda a, b: shapely.distance(g, shapely.points(a, b)) - w


def plan(xf, xr, w, af, ar, nf, nr, n):
    """Half outline from the middle of the nose round the side to the middle of the tail."""
    q = np.linspace(0, np.pi / 2, 60); c = lambda a, e: np.cos(a) ** (2 / e); s_ = lambda a, e: np.sin(a) ** (2 / e)
    X = np.r_[xf - af + af * c(q, nf), xr + ar - ar * c(q[::-1], nr)]; Z = np.r_[w * s_(q, nf), w * s_(q[::-1], nr)]
    d = np.r_[0, np.cumsum(np.hypot(np.diff(X), np.diff(Z)))]
    return X, Z, d


CARS = {
    'sedan': dict(L=4.86, W=1.845, axles=(1.47, -1.36), R=.337, share=.24, sill=.2,
        belt=[(-2.43, .86), (-2.36, 1.0), (-2.1, 1.075), (-1.3, 1.03), (0, .965), (.95, .955), (1.6, .885), (2.1, .775), (2.36, .69), (2.43, .65)], crown=.055,
        nose=[(.18, -.12), (.3, -.035), (.46, 0), (.6, -.02), (.7, -.075), (.8, -.15)], tail=[(.18, .13), (.33, .035), (.48, .0), (.60, .0), (.66, .03), (.82, .05), (.96, .035), (1.03, .02), (1.1, .05)], af=.95, ar=.8, nf=2.9, nr=3.3,
        base=(1.12, -2.0), top=(.13, -1.14), wb=.80, wr=.575, roof=[(-1.35, 1.37), (-.7, 1.425), (-.1, 1.445), (.35, 1.42)],
        dlo=[(.93, .99), (.05, 1.352), (-.98, 1.345), (-1.70, 1.10), (-1.64, 1.05)], pillars=[(-.28, -.36), (-1.17, -1.13)], doors=[.86, -.33, -1.2],
        lamp=[(.46, .655), (.78, .70), (1.2, .775), (1.27, .755), (.98, .655), (.5, .60)], grille=[(-.40, .655), (.40, .655), (.44, .60), (.30, .54), (-.30, .54), (-.44, .60)], intake=[(-.62, .44), (.62, .44), (.48, .25), (-.48, .25)],
        tailLamp=[(.46, .90), (.8, .92), (1.16, .945), (1.2, .90), (.92, .80), (.46, .81)], spokes=5, seats=2),
    'suv': dict(L=4.64, W=1.87, axles=(1.38, -1.32), R=.368, share=.33, sill=.27,
        belt=[(-2.32, .98), (-2.25, 1.06), (-1.9, 1.1), (-1, 1.09), (.4, 1.055), (1.0, 1.05), (1.6, 1.01), (2.05, .925), (2.26, .84), (2.32, .79)], crown=.05,
        nose=[(.22, -.13), (.36, -.03), (.52, 0), (.75, -.01), (.85, -.05), (.95, -.12)], tail=[(.22, .15), (.38, .03), (.55, 0), (.9, .02), (1.1, .05)], af=.8, ar=.55, nf=3.1, nr=3.6,
        base=(1.2, -2.2), top=(.32, -1.88), wb=.825, wr=.63, roof=[(-2.0, 1.60), (-1.4, 1.66), (-.4, 1.69), (.2, 1.685), (.5, 1.65)],
        dlo=[(.96, 1.085), (.2, 1.575), (-1.42, 1.55), (-1.86, 1.40), (-1.80, 1.17), (-1.1, 1.13)], pillars=[(-.24, -.31), (-1.1, -1.12)], doors=[.86, -.27, -1.17],
        lamp=[(.48, .82), (.8, .86), (1.14, .905), (1.2, .875), (.95, .79), (.5, .755)], grille=[(-.47, .82), (.47, .82), (.43, .62), (-.43, .62)], intake=[(-.6, .50), (.6, .50), (.5, .33), (-.5, .33)],
        tailLamp=[(.52, 1.05), (.8, 1.07), (1.07, 1.06), (1.05, .90), (.8, .88), (.52, .97)], spokes=10, seats=2, clad=.075, rails=True),
    'hatch': dict(L=4.27, W=1.79, axles=(1.265, -1.355), R=.318, share=.15, sill=.2,
        belt=[(-2.135, .9), (-2.08, .98), (-1.7, 1.02), (-.5, .985), (.95, .96), (1.45, .91), (1.85, .82), (2.08, .73), (2.135, .69)], crown=.05,
        nose=[(.18, -.12), (.3, -.035), (.46, 0), (.62, -.015), (.75, -.07), (.85, -.14)], tail=[(.18, .13), (.33, .03), (.5, 0), (.8, .02), (1, .05)], af=.82, ar=.6, nf=2.9, nr=3.4,
        base=(1.17, -2.0), top=(.26, -1.62), wb=.785, wr=.58, roof=[(-1.75, 1.41), (-1.2, 1.465), (-.4, 1.49), (.1, 1.48), (.4, 1.45)],
        dlo=[(.92, .99), (.14, 1.395), (-1.25, 1.36), (-1.66, 1.20), (-1.62, 1.07)], pillars=[(-.27, -.35), (-1.2, -1.2)], doors=[.8, -.31, -1.15],
        lamp=[(.44, .69), (.7, .75), (1.05, .815), (1.12, .79), (.95, .67), (.52, .625)], grille=[(-.40, .685), (.40, .685), (.44, .64), (-.44, .64)], intake=[(-.55, .50), (.55, .50), (.62, .27), (-.62, .27)],
        tailLamp=[(.5, .97), (.8, 1.0), (1.02, .99), (1.02, .84), (.78, .80), (.5, .83)], spokes=6, seats=2),
    'pickup': dict(L=5.88, W=2.03, axles=(1.985, -1.70), R=.408, share=.12, sill=.36,
        belt=[(-2.94, 1.3), (-2.88, 1.34), (-1.2, 1.335), (.2, 1.275), (1.25, 1.265), (2.0, 1.235), (2.6, 1.17), (2.86, 1.1), (2.94, 1.05)], crown=.055,
        nose=[(.3, -.1), (.42, -.02), (.6, 0), (.95, -.01), (1.08, -.05), (1.2, -.11)], tail=[(.3, .1), (.42, .0), (.6, 0), (.65, .05), (1.3, .05)], af=.55, ar=.16, nf=3.8, nr=4,
        base=(1.33, -1.05), top=(.52, -.93), wb=.885, wr=.69, roof=[(-1.1, 1.89), (-.5, 1.935), (.2, 1.95), (.7, 1.9)],
        dlo=[(1.08, 1.31), (.42, 1.84), (-.80, 1.83), (-.86, 1.355)], pillars=[(.08, 0), ], doors=[1.02, .04, -.93], bed=(-1.12, -2.80),
        lamp=[(.60, 1.06), (.86, 1.07), (1.13, 1.08), (1.13, .83), (.86, .79), (.60, .79)], grille=[(-.565, 1.05), (.565, 1.05), (.565, .74), (.5, .69), (-.5, .69), (-.565, .74)], intake=[(-.55, .53), (.55, .53), (.45, .42), (-.45, .42)],
        tailLamp=[(.83, 1.27), (1.08, 1.27), (1.08, .90), (.83, .90)], spokes=6, seats=2, bumper=True, clad=.05),
    'minivan': dict(L=5.16, W=1.99, axles=(1.57, -1.48), R=.352, share=.09, sill=.2,
        belt=[(-2.58, .98), (-2.5, 1.06), (-2.0, 1.09), (-.6, 1.05), (1.1, 1.0), (1.7, .945), (2.2, .84), (2.5, .74), (2.58, .69)], crown=.055,
        nose=[(.18, -.13), (.32, -.035), (.5, 0), (.65, -.02), (.78, -.08), (.9, -.16)], tail=[(.18, .13), (.33, .02), (.5, 0), (.9, .02), (1.1, .05)], af=.95, ar=.5, nf=2.9, nr=3.7,
        base=(1.55, -2.46), top=(.42, -2.2), wb=.88, wr=.69, roof=[(-2.3, 1.67), (-1.6, 1.725), (-.4, 1.745), (.2, 1.73), (.6, 1.69)],
        dlo=[(1.22, 1.04), (.30, 1.615), (-1.9, 1.59), (-2.2, 1.45), (-2.16, 1.15)], pillars=[(-.02, -.11), (-1.28, -1.3)], doors=[1.02, -.06, -1.33],
        lamp=[(.5, .72), (.8, .78), (1.22, .865), (1.29, .84), (1.0, .72), (.56, .67)], grille=[(-.46, .70), (.46, .70), (.55, .50), (-.55, .50)], intake=[(-.66, .42), (.66, .42), (.55, .26), (-.55, .26)],
        tailLamp=[(.6, 1.08), (.85, 1.11), (1.1, 1.10), (1.1, .84), (.85, .82), (.6, .9)], spokes=10, seats=3),
    'van': dict(L=5.6, W=2.04, axles=(1.80, -1.62), R=.352, share=.07, sill=.27,
        belt=[(-2.8, 1.2), (-2.72, 1.22), (0, 1.2), (1.6, 1.17), (2.2, 1.09), (2.6, .97), (2.75, .88), (2.8, .82)], crown=.05,
        nose=[(.22, -.12), (.36, -.03), (.55, 0), (.8, -.02), (.95, -.07), (1.1, -.15)], tail=[(.22, .08), (.36, 0), (1.2, .02)], af=.75, ar=.16, nf=3.2, nr=5,
        base=(2.10, -2.77), top=(1.28, -2.70), wb=.965, wr=.80, roof=[(-2.8, 2.46), (-2, 2.50), (.4, 2.50), (.9, 2.47), (1.3, 2.36)],
        dlo=[(1.80, 1.17), (1.36, 1.86), (.56, 1.86), (.56, 1.17)], pillars=[], doors=[1.62, .46, -.75], slide=True,
        lamp=[(.60, .90), (.85, 1.0), (1.14, 1.10), (1.2, 1.05), (1.02, .84), (.68, .78)], grille=[(-.50, .88), (.50, .88), (.55, .68), (-.55, .68)], intake=[(-.70, .55), (.70, .55), (.62, .32), (-.62, .32)],
        tailLamp=[(.90, 1.55), (1.07, 1.55), (1.07, 1.05), (.90, 1.05)], spokes=0, seats=1, blind=True),
}


def wheel(car, x, r, side, half, style, lod):
    n = (32, 14, 8)[lod]; a = np.linspace(0, 2 * np.pi, n + 1); w = .225 if r < .39 else .27; rim = r * .69
    out = half - .012
    def turn(prof, mat, flip=False):  # prof: radius, distance in from the outer face
        P = np.array([[[x + q * np.cos(t), r + q * np.sin(t), side * (out - d)] for t in a] for q, d in prof]); car.grid(P, mat, flip ^ (side > 0))
    if lod == 2:
        turn([(r, w), (r, .012), (rim, 0)], 'tyre'); turn([(rim, .006), (.001, .02)], 'steel' if style == 0 else 'alloy'); return
    turn([(rim, w), (r - .02, w), (r, w - .025), (r, .03), (r - .006, .014), (r - .022, .003), (r * .84, 0), (rim + .012, .004), (rim, .012)], 'tyre')
    if lod == 0:  # tread grooves
        for d in (.06, .11, .16): turn([(r + .0015, d + .005), (r + .0015, d - .005)], 'gap')
    turn([(rim, .012), (rim - .014, .012), (rim - .02, .03), (rim - .03, w * .8)], 'alloy' if style else 'steel')
    turn([(rim - .02, .12), (.03, .12)], 'gap')
    if lod == 0: turn([(rim * .74, .085), (rim * .70, .08), (rim * .3, .08), (.02, .08)], 'disc')
    # Wheel face: a dished disc with openings cut between the spokes
    rr = np.linspace(.0008, rim - .012, (7, 4)[lod]); th = np.linspace(0, 2 * np.pi, (61, 31)[lod])
    R_, H = np.meshgrid(rr, th, indexing='ij'); dish = lambda q: .022 + .022 * np.sin(np.clip(q / rim, 0, 1) * np.pi) ** 1 * (1 if style else 1.6)
    P = np.stack([x + R_ * np.cos(H), r + R_ * np.sin(H), side * (out - dish(R_))], -1)
    m = sheet(P, side < 0, np.stack([R_.ravel(), H.ravel()], 1)); q, h = m.A.T
    if style == 0: gapw = np.maximum(np.abs(((h * 12 / (2 * np.pi)) % 1) - .5) * 2 * np.pi / 12 * q - .018, np.abs(q - rim * .78) - .018)
    else:
        k = 2 * np.pi / style; off = np.abs((h % k) - k / 2); wide = rim * {5: .105, 6: .10, 10: .06}[style] * (1.25 - .45 * q / rim)
        gapw = np.maximum(np.maximum(wide - (k / 2 - off) * q, rim * .27 - q), q - (rim - .032))
        if style == 5: gapw = np.minimum(gapw, np.maximum(np.maximum(off * 0 + (k / 2 - off) * q - rim * .028, rim * .42 - q), q - (rim - .04)))  # split spokes
    hole, face = m.split(gapw)
    car.add(face, 'alloy' if style else 'steel')
    if lod == 0:
        e = face.rim(); inner = np.linalg.norm(face.V[e[:, 0], :2] - [x, r], axis=1) < rim - .02; e = e[inner]
        d = np.array([0, 0, -side * .028]); car.quads(face.V[e[:, 1]], face.V[e[:, 0]], face.V[e[:, 0]] + d, face.V[e[:, 1]] + d, 'alloy' if style else 'steel')
        for i in range(5): t = i * 2 * np.pi / 5 + .3; car.blob((x + rim * .19 * np.cos(t), r + rim * .19 * np.sin(t), side * (out - .032)), (.011, .011, .008), 'darkalloy', 1, (6, 4))
        car.blob((x, r, side * (out - .024)), (.032, .032, .01), 'darkalloy', .8, (12, 4))


def build(name, lod):
    c = CARS[name]; car = Car(); L, W = c['L'] / 2, c['W'] / 2; R = c['R']; arch = R + .052; belt = PchipInterpolator(*zip(*c['belt'])); B = lambda x: belt(np.clip(x, -L, L))
    nose, tail = (PchipInterpolator(*zip(*c[k])) for k in ('nose', 'tail')); roof = PchipInterpolator(*zip(*c['roof']))
    clampf = lambda f, k, y: f(np.clip(y, c[k][0][0], c[k][-1][0]))
    nu = (96, 36, 20)[lod]; hs = [np.r_[np.linspace(0, .5, 9), np.linspace(.58, .72, 4), np.linspace(.76, 1, 7)], np.array([0, .1, .3, .5, .68, .8, .92, 1]), np.array([0, .35, .8, 1])][lod]
    side = PchipInterpolator([0, .06, .2, .48, .66, .78, .84, .95, 1], [.93, .955, .978, .997, .987, .994, 1.0, .978, .955] if not c.get('blind') else [.95, .965, .98, 1, .985, .99, 1, .985, .97])
    cs = [np.array([.012, .035, .075, .14, .24, .4, .6, .8, 1]), np.array([.05, .16, .45, 1]), np.array([.12, 1])][lod]
    # Columns: the same share of the outline at every height, closer together round the corners
    u = np.linspace(0, 1, nu + 1)
    def ring(y, w):
        X, Z, d = plan(L + clampf(nose, 'nose', y), -L + clampf(tail, 'tail', y), w, c['af'], c['ar'], c['nf'], c['nr'], nu); t = u * d[-1]
        return np.interp(t, d, X), np.interp(t, d, Z), t
    x0, z0, s0 = ring(.6, W); y1 = B(x0)
    rows = []
    sill = c['sill'] + .10 * np.clip((np.abs(x0) - L + .55) / .55, 0, 1) ** 2
    for h in hs:
        y = sill + (y1 - sill) * h; P = np.array([ring(v, W * side(h)) for v in y]); i = np.arange(nu + 1); X, Z = P[i, 0, i], P[i, 1, i]
        for ax in c['axles']: Z = Z + .016 * np.exp(-((X - ax) / .42) ** 2) * np.sin(np.pi * np.clip(h, 0, 1)) * (np.abs(X) < L - .3)
        rows.append(np.stack([X, y, Z, s0], -1))
    top = rows[-1]
    for k in cs:
        X = top[:, 0] + (np.clip(top[:, 0], -L + .35, L - .55) - top[:, 0]) * k; Z = top[:, 2] * (1 - k)
        rows.append(np.stack([X, B(X) + (0 if c.get('bed') else 1) * c['crown'] * (1 - (1 - k) ** 2.6) + (c['crown'] * (1 - (1 - k) ** 2.6) * np.clip((X - .9) / .4, 0, 1) if c.get('bed') else 0), Z, s0], -1))
    G = np.array(rows); capped = np.r_[np.zeros(len(hs)), np.ones(len(cs))][:, None] * np.ones(nu + 1)
    halves = []
    for sg in (1, -1):
        P = G[..., :3] * [1, 1, sg]; A = np.stack([G[..., 3] * sg, P[..., 1], capped], -1).reshape(-1, 3); m = sheet(P, sg < 0, A)
        # On the centre line the two halves must share a normal
        mid = np.abs(m.V[:, 2]) < 1e-6; m.N[mid, 2] = 0; m.N /= np.linalg.norm(m.N, axis=1, keepdims=True) + 1e-9
        halves.append(m)
    S = s0[-1]  # outline length: distance from the tail is S - |s|
    xb0, xb1 = c['base']; wb, wr = c['wb'], c['wr']
    def sideZ(x, y):
        """Half width of the body at a point on its side."""
        h = np.clip((y - c['sill']) / (B(x) - c['sill']), 0, 1); X, Z, d = plan(L + clampf(nose, 'nose', y), -L + clampf(tail, 'tail', y), W * side(h), c['af'], c['ar'], c['nf'], c['nr'], nu)
        z = np.interp(-x, -X, Z)
        for ax in c['axles']: z += .016 * np.exp(-((x - ax) / .42) ** 2) * np.sin(np.pi * h)
        return float(z)
    # --- lower body
    lamp, tl, gr, it = poly(c['lamp'], .015), poly(c['tailLamp'], .02), poly(c['grille'], .03), poly(c['intake'], .04)
    for m in halves:
        sg = np.sign(m.V[:, 2].sum())
        for ax in c['axles']:
            _, m = m.split(np.where((m.A[:, 2] < .5), np.hypot(m.V[:, 0] - ax, m.V[:, 1] - R) - arch, 1))
        # Open the top where the cabin (and a pickup's bed) stands
        f = np.maximum(np.maximum(m.V[:, 0] - xb0 + .10, xb1 + .08 - m.V[:, 0]), np.abs(m.V[:, 2]) - wb + .05); f = np.where(m.A[:, 2] > .5, f, 1); hole, m = m.split(f)
        if c.get('bed'):
            f = np.maximum(np.maximum(m.V[:, 0] - c['bed'][0], c['bed'][1] - m.V[:, 0]), np.abs(m.V[:, 2]) - W + .13); _, m = m.split(np.where(m.A[:, 2] > .5, f, 1))
        front = lambda m, fn: np.where(m.V[:, 0] > 0, fn(np.abs(m.A[:, 0]), m.V[:, 1]), 1)
        rear = lambda m, fn: np.where(m.V[:, 0] < 0, fn(S - np.abs(m.A[:, 0]), m.V[:, 1]), 1)
        # Head lamps: a clear cover over a dark housing with projector lenses and a daytime strip
        l, m = m.split(front(m, lamp))
        if lod < 2:
            car.add(l, 'cover'); car.sink(l, .045, 'housing', 'housing')
            ls = np.array(c['lamp']); lo, hi = ls.min(0), ls.max(0); cen = ls.mean(0)
            strip, _ = l.shift(.012).split(np.abs(front(l, lamp) + .013) - .006); car.add(strip.split(strip.V[:, 1] - np.interp(np.abs(strip.A[:, 0]), [lo[0], hi[0]], [cen[1] + .01, hi[1] - .03]))[0], 'head')
            for q in (.3, .58):
                a = lo[0] + (hi[0] - lo[0]) * q; b = np.mean([p for p in np.linspace(lo[1], hi[1], 40) if lamp(np.array([a]), np.array([p]))[0] < 0] or [cen[1]])
                rad = min(.036, -.8 * lamp(np.array([a]), np.array([b]))[0])
                if rad > .012:
                    i = np.argmin((np.abs(l.A[:, 0]) - a) ** 2 + (l.V[:, 1] - b) ** 2); p = l.V[i] - l.N[i] * .03
                    n = (14, 8) if lod == 0 else (8, 4); car.blob(p, (rad * 1.12, rad * 1.12, rad * 1.12), 'reflector', 1, n); car.blob(p + l.N[i] * .012, (rad, rad * .9, rad), 'head', 1, n)
        else: car.add(l, 'head')
        l, m = m.split(rear(m, tl))
        if lod == 0:
            d = rear(l, tl); a, b = l.split(d + .012); car.sink(a, .004, 'tail', 'taildark'); car.add(b, 'taildark')
        else: car.add(l, 'tail')
        # Grille with slats, lower intake
        g, m = m.split(front(m, gr))
        if lod < 2:
            if lod == 0:
                edge, g2 = g.split(-(front(g, gr) + .013)); car.add(edge.shift(-.004), 'chrome' if name in ('sedan', 'pickup', 'minivan') else 'gloss')
                bars, back = g2.split(np.abs(((g2.V[:, 1] / (.043 if name != 'pickup' else .07)) % 1) - .5) * (.043 if name != 'pickup' else .07) - .009); car.sink(back, .035, 'gap'); car.sink(bars, .008, 'gloss' if name != 'pickup' else 'chrome', 'gloss')
            else: car.sink(g, .02, 'gloss')
        else: car.add(g, 'plastic')
        g, m = m.split(front(m, it))
        if lod == 0:
            bars, back = g.split(np.abs(((g.V[:, 1] / .05) % 1) - .5) * .05 - .006); car.sink(back, .05, 'gap'); car.add(bars.shift(.02), 'plastic')
        else: car.add(g, 'plastic')
        if lod < 2 and not c.get('bumper'):
            g, m = m.split(rear(m, poly([(-.62, c['sill'] + .16), (.62, c['sill'] + .16), (.74, 0), (-.74, 0)], .03))); car.add(g, 'plastic')  # rear valance
        if c.get('bumper'):  # a pickup's separate steel bumpers
            for e in (1, -1):
                g, m = m.split(np.where(m.A[:, 2] < .5, np.maximum(np.where(m.V[:, 0] * e > 0, np.maximum(m.V[:, 1] - (.64 if e > 0 else .67), L - .42 - m.V[:, 0] * e), 1), -1), 1)); car.add(g.shift(-.012), 'chrome')
                r_ = g.rim(); car.quads(g.V[r_[:, 0]], g.V[r_[:, 1]], g.V[r_[:, 1]] + g.N[r_[:, 1]] * .012, g.V[r_[:, 0]] + g.N[r_[:, 0]] * .012, 'gap') if lod == 0 and len(r_) else None
        # Lower trim and cladding round the arches
        f = np.minimum(m.V[:, 1] - c['sill'] - (.10 if c.get('clad') else .045), 1)
        if c.get('clad'):
            for ax in c['axles']: f = np.minimum(f, np.hypot(m.V[:, 0] - ax, m.V[:, 1] - R) - arch - c['clad'])
        lo_, m = m.split(np.where(m.A[:, 2] < .5, f, 1)); car.add(lo_, 'plastic')
        if lod < 2:  # panel gaps: doors, bonnet, boot
            gw = .0032 if lod == 0 else .006; d1, d2, d3 = c['doors']; low = c['sill'] + .13
            sag = lambda x, k: [(x, 9), (x + .02 * k, B(x) - .2), (x - .015 * k, B(x) - .45), (x - .05 * k, low)]
            lines = [sag(d1, 1), sag(d2, .5), [(d1 - .06, low), (d3 + (.1 if d3 > c['axles'][1] + .3 else .34), low)]]
            ra = c['axles'][1]; lines.append([(d3, 9), (d3, B(d3) - .12), (d3 + .02, B(d3) - .3), (max(d3 + .06, ra + arch * .82), R + arch * .75), (ra + arch + .06, low)] if d3 - ra < arch + .05 else sag(d3, -.4))
            m = m.score(*[lambda m, q=np.array(sorted(q, key=lambda v: v[1])): np.where(m.A[:, 2] < .5, m.V[:, 0] - np.interp(m.V[:, 1], q[:, 1], q[:, 0]), 1) for i, q in enumerate(lines) if i != 2], lambda m: np.where(m.A[:, 2] < .5, m.V[:, 1] - low, 1))
            fs = np.min([line(q, gw)(m.V[:, 0], m.V[:, 1]) for q in lines], 0); g, m = m.split(np.where(m.A[:, 2] < .5, fs, 1)); car.add(g.shift(.006 if lod == 0 else 0), 'gap')
            # Bonnet and boot shut lines follow the shell
            edge_h = lambda m: np.abs(m.V[:, 2]) - np.interp(m.V[:, 0], [xb0 - .1, L - .35, L - .1], [W * .80, W * .72, W * .5]); edge_n = lambda m: m.V[:, 0] - L + .16 + .12 * (m.V[:, 2] / W) ** 2
            m = m.score(*[lambda m, f=f: np.where((m.A[:, 2] > .5) & (m.V[:, 0] > xb0 - .4), f(m), 1) for f in (edge_h, edge_n)])
            zz = np.abs(m.V[:, 2]); hood = np.abs(edge_h(m)) - gw; hood = np.where((m.V[:, 0] > xb0 - .25) & (m.V[:, 0] < L - .16), hood, 1)
            hood = np.minimum(hood, np.where(zz < W * .62, np.abs(edge_n(m)) - gw, 1)); g, m = m.split(np.where(m.A[:, 2] > .5, hood, 1)); car.add(g.shift(.006 if lod == 0 else 0), 'gap')
            yb = .74 if name in ('sedan',) else c['sill'] + .32; bw = .80 if c.get('bed') else .88 if c.get('blind') else .72
            m = m.score(*[lambda m, f=f: np.where((m.V[:, 0] < -L + .45) & (m.A[:, 2] < .5), f(m), 1) for f in (lambda m: S - np.abs(m.A[:, 0]) - bw, lambda m: m.V[:, 1] - (yb if bw == .72 else .68 if c.get('bed') else .5))]); a = S - np.abs(m.A[:, 0])
            if c.get('bed'): bt = np.maximum(np.minimum(np.abs(a - .80), np.abs(m.V[:, 1] - .68)) - gw, np.maximum(.68 - gw - m.V[:, 1], a - .80 - gw))
            elif c.get('blind'): bt = np.minimum(a - gw, np.maximum(np.abs(a - .88) - gw, .5 - m.V[:, 1]))
            else: bt = np.minimum(np.maximum(np.abs(a - .72) - gw, yb - m.V[:, 1]), np.maximum(np.abs(m.V[:, 1] - yb) - gw, a - .72))
            g, m = m.split(np.where((m.V[:, 0] < -L + .45) & (m.A[:, 2] < .5), bt, 1)); car.add(g.shift(.006 if lod == 0 else 0), 'gap')
            if lod == 0 and sg > 0:  # fuel door
                fx = c['axles'][1] - .02; fy = min(B(fx) - .13, R + arch + .14); fd = poly([(fx - .09, fy - .07), (fx + .09, fy - .07), (fx + .09, fy + .07), (fx - .09, fy + .07)], .03); m = m.score(lambda m: np.where(m.A[:, 2] < .5, fd(m.V[:, 0], m.V[:, 1]), 1)); g, m = m.split(np.where(m.A[:, 2] < .5, np.abs(fd(m.V[:, 0], m.V[:, 1])) - .002, 1)); car.add(g.shift(.004), 'gap')
        car.add(m, 'paint')
    # --- cabin
    ng = (80, 30, 20)[lod]; uu = np.linspace(0, 1, ng + 1); ks = [np.linspace(0, 1, 13), np.linspace(0, 1, 5), np.array([0, .14, .5, .84, 1])][lod]; xt0, xt1 = c['top']
    hatchback = name not in ('sedan',); af0, af1, ar0 = .42, .38, .34 if hatchback else .4
    if c.get('blind'): ar0 = .12
    if c.get('bed'): ar0 = .16
    def cring(k):
        w = wb + (wr - wb) * (k ** 1.35 if not c.get('blind') else k ** 1.7); xf = xb0 + (xt0 - xb0) * (k + .10 * k * (1 - k)); xr = xb1 + (xt1 - xb1) * (k - .06 * k * (1 - k))
        X, Z, d = plan(xf, xr, w, af0, ar0, 3.2, 3.6 if not c.get('blind') else 6, ng); t = uu * d[-1]; return np.interp(t, d, X), np.interp(t, d, Z), t
    rf = lambda x: roof(np.clip(x, c['roof'][0][0], c['roof'][-1][0]))
    rows = []
    for k in ks:
        X, Z, t = cring(k); lo_ = B(np.clip(X, xb1, xb0)) - .025 + (0 if c.get('bed') else .0); hi_ = rf(X) - .075; rows.append(np.stack([X, lo_ + (hi_ - lo_) * k, Z, t, 0 * X + k], -1))
    e = rows[-1]
    for k in cs:
        X = e[:, 0] + (np.clip(e[:, 0], xt1 + .3, xt0 - .3) - e[:, 0]) * k; rows.append(np.stack([X, rf(X) - .075 + .075 * (1 - (1 - k) ** 3.2), e[:, 2] * (1 - k), e[:, 3], 0 * X + 1 + k], -1))
    G = np.array(rows); dlo = c['dlo']; win = poly(dlo, .035)
    corner = uu[np.searchsorted(cring(.5)[0] * -1, -(cring(.5)[0][0] - .20))]  # where the windscreen ends round the corner
    back = 1 - uu[np.searchsorted(cring(.5)[0] * -1, -(cring(.5)[0][-1] + (.14 if not c.get('blind') else .02)))]
    for sg in (1, -1):
        P = G[..., :3] * [1, 1, sg]; U = np.broadcast_to(uu, G.shape[:2]); m = sheet(P, sg < 0, np.stack([U, G[..., 4], G[..., 3]], -1).reshape(-1, 3))
        mid = np.abs(m.V[:, 2]) < 1e-6; m.N[mid, 2] = 0; m.N /= np.linalg.norm(m.N, axis=1, keepdims=True) + 1e-9
        # windscreen and rear window in (outline share, height share), each with a black band
        def screen(m, uc, k0, k1, mat, flipu=False):
            f = lambda m: np.maximum(np.maximum((((1 - m.A[:, 0]) if flipu else m.A[:, 0]) - uc) * 3.6, (k0 - m.A[:, 1]) * .55), (m.A[:, 1] - k1) * .55)
            g, m = m.split(f(m))
            if lod == 2: car.add(g, 'gloss'); return m
            a, b = g.split(f(g) + (.03 if not flipu else .02)); car.add(a, mat); car.add(b, 'gloss'); return m
        m = screen(m, corner, .02, .70 if c.get('blind') else 1.0, 'glass')
        if not c.get('blind'): m = screen(m, back, .16 if hatchback and not c.get('bed') else .06, .94, 'privacy' if hatchback else 'glass', True)
        f = np.where((m.A[:, 1] < .999) & (m.A[:, 0] > corner * .8) & (m.A[:, 0] < 1 - back * .5), win(m.V[:, 0], m.V[:, 1]), 1); g, m = m.split(f)
        if lod == 2: car.add(g, 'gloss')
        else:
            a, tr = g.split(win(g.V[:, 0], g.V[:, 1]) + (.012 if lod == 0 else .008)); car.add(tr, 'chrome' if name in ('sedan', 'minivan') and lod == 0 else 'gloss')
            for i, p in enumerate(c['pillars']):
                t = np.interp(a.V[:, 1], [dlo[0][1], dlo[1][1]], [p[0], p[1]]); b, a = a.split(np.abs(a.V[:, 0] - t) - (.036 if i == 0 else .02)); car.add(b, 'gloss')
            if hatchback and len(c['pillars']): dark, a = a.split(a.V[:, 0] - c['pillars'][0][1] + .02); car.add(dark.shift(.003), 'privacy'); car.add(a.shift(.003), 'glass')
            else: car.add(a.shift(.003), 'glass')
        if lod < 2 and c.get('blind'):  # sliding and rear doors
            m = m.score(*[lambda m, k=k: np.where(m.A[:, 1] < .999, m.V[:, 0] - k, 1) for k in c['doors'][1:]], lambda m: m.V[:, 1] - 2.02, lambda m: m.V[:, 1] - 2.25, lambda m: np.where(m.A[:, 0] > 1 - back * 1.2, np.abs(m.V[:, 2]) - .72, 1))
            fs = np.min([line(q, .004)(m.V[:, 0], m.V[:, 1]) for q in ([(c['doors'][1], 0), (c['doors'][1], 2.25)], [(c['doors'][2], 0), (c['doors'][2], 2.25)], [(c['doors'][1], 2.25), (c['doors'][2], 2.25)], [(1.02, 2.02), (c['doors'][1], 2.02)])], 0)
            fs = np.where((m.A[:, 1] < .999), fs, 1); fs = np.minimum(fs, np.where((m.A[:, 0] > 1 - back * 1.2) & (m.A[:, 1] < 1), np.minimum(np.abs(m.V[:, 2]) - .004, np.abs(np.abs(m.V[:, 2]) - .72) - .004), 1)); g, m = m.split(fs); car.add(g.shift(.006 if lod == 0 else 0), 'gap')
        car.add(m, 'paint')
        if lod == 0:  # headlining: the inside of the roof and posts
            inner = Mesh(m.V - m.N * .02, -m.N, m.T[:, ::-1], m.A); car.add(inner, 'liner')
    # --- arches, floor and underside
    for ax in c['axles']:
        for sg in (1, -1):
            t = np.linspace(-.35, np.pi + .35, (30, 12, 7)[lod]); xx, yy = ax + arch * np.cos(t), np.maximum(R + arch * np.sin(t), c['sill'])
            z = np.array([sideZ(a, min(b, B(a) - .02)) for a, b in zip(xx, yy)])
            loops = [np.stack([xx, yy, sg * z], 1), np.stack([xx, yy, sg * (z - .025)], 1), np.stack([xx, yy, sg * (z - .33)], 1)]
            if lod == 0: car.grid(np.array(loops[:2]), 'plastic' if c.get('clad') else 'paint', sg > 0)
            car.grid(np.array([loops[0 if lod else 1], loops[2]]), 'under', sg > 0)
            i = len(xx) - 1; car.quads(np.repeat([[ax, R, sg * (W - .34)]], i, 0), *(lambda a, b: (a, b, b) if sg > 0 else (b, a, a))(loops[2][:-1] * [1, 1, 0] + [0, 0, sg * (W - .34)], loops[2][1:] * [1, 1, 0] + [0, 0, sg * (W - .34)]), 'under')
    gx = c['axles'][0] - arch, c['axles'][1] + arch
    car.box(-L + .5, L - .55, c['sill'] - .02, c['sill'] + .04, -W * .60, W * .60, 'under'); car.box(gx[1], gx[0], c['sill'] - .02, c['sill'] + .04, -W * .925, W * .925, 'under')
    # --- wheels
    for i, ax in enumerate(c['axles']):
        car.wheel = i + 1
        for sg in (1, -1): wheel(car, ax, R, sg, W - .01, c['spokes'], lod)
    car.wheel = 0
    # --- number plates, mirrors, handles, seats
    if lod < 2:
        for e in (1, -1):
            y = (.40 if e > 0 else {'sedan': .62, 'pickup': .55}.get(name, .80)); f, k = (nose, 'nose') if e > 0 else (tail, 'tail'); lx = e * L + float(clampf(f, k, y)); tilt = e * float(clampf(f, k, y + .06) - clampf(f, k, y - .06)) * e
            o = e * .012
            car.box(*sorted((lx - e * .03, lx + o)), y - .076, y + .076, -.152, .152, 'plate')
            if lod == 0:
                q = lx + o + e * .001; car.box(*sorted((q, q + e * .001)), y + .046, y + .060, -.08, .08, 'plateink')
                for i, zz in enumerate(np.linspace(-.115, .115, 7)):
                    if i != 3: car.box(*sorted((q, q + e * .001)), y - .034, y + .020, zz - .009, zz + .009, 'plateink')
        mx, my = c['dlo'][0][0] - .10, B(c['dlo'][0][0]) + .085; mz = wb + .10; big = 1.25 if name in ('pickup', 'van') else 1; n = (16, 10) if lod == 0 else (8, 5)
        car.blob((mx, my, mz), (.07 * big, .062 * big, .10), 'paint', .62, n, both=True); car.blob((mx + .01, my - .062, wb + .02), (.045, .02, .09), 'plastic', .7, (8, 4), both=True)
        if lod == 0:
            for sg in (1, -1): zc = sg * mz; car.quads(*[np.array([[mx - .072 * big, my + b * .044 * big, zc + a * .078 * sg]]) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))][::1 if sg > 0 else -1], 'mirror')
        for d in c['doors'][1:3 if not c.get('blind') else 2]:
            hx = d + .16; hy = B(hx) - .125; hz = sideZ(hx, hy); car.blob((hx, hy, hz + .014), (.095, .014, .014), 'paint', .6, (10, 6) if lod == 0 else (6, 4), both=True)
            if lod == 0: car.blob((hx, hy - .002, hz + .0), (.075, .026, .004), 'gap', .8, (10, 4), both=True)
        floor = c['sill'] + .1; hip = floor + (.24 if name in ('sedan', 'hatch') else .32); sx = c['doors'][1] + .02; car.box(xb1 + .15, xb0 - .25, floor, floor + .02, -W * .85, W * .85, 'cabin')
        n = (10, 6) if lod == 0 else (6, 4); mt = 'seat2' if name in ('minivan', 'suv') else 'seat'
        for r_ in range(c['seats']):
            x = sx - r_ * (.72 if name in ('sedan', 'pickup') else .90 if c['seats'] < 3 else .86); low_ = .18 if r_ and name in ('sedan', 'hatch', 'pickup') else 0
            for z in ((.36,) if r_ == 0 else (.38,)):
                car.blob((x + .1, hip, z), (.27, .11, .25), mt, .5, n, both=True); car.blob((x - .22, hip + .33 - low_ / 2, z), (.075, .34 - low_ / 2, .23), mt, .5, n, .22, both=True); car.blob((x - .33, hip + .74 - low_, z), (.05, .085, .125), mt, .6, n, .2, both=True)
        car.blob((xb0 - .52, B(xb0) - .10, 0), (.36, .10, wb * .95), 'cabin', .5, (12, 6)); car.box(xb0 - .62, xb0 - .2, floor, B(xb0) - .1, -wb * .92, wb * .92, 'cabin')
        for sg in (1, -1): car.box(gx[1] - (.3 if not c.get('bed') else -.2), xb0 - .3, floor, B(0) - .035, *sorted((sg * W * .88, sg * W * .83)), 'cabin')  # door cards
        if lod == 0:
            t = np.linspace(0, 2 * np.pi, 22); q = np.linspace(0, 2 * np.pi, 7); T_, Q = np.meshgrid(t, q); rr = .175 + .014 * np.cos(Q); X = np.stack([.014 * np.sin(Q), rr * np.cos(T_), rr * np.sin(T_)], -1); a = .42
            X = np.stack([X[..., 0] * np.cos(a) - X[..., 1] * np.sin(a), X[..., 0] * np.sin(a) + X[..., 1] * np.cos(a), X[..., 2]], -1); car.grid(X + [xb0 - .92, B(0) + .02, -.37], 'cabin'); car.blob((xb0 - .90, B(0) + .015, -.37), (.03, .05, .10), 'cabin', .7)
            for z in (.18, -.42):  # wipers
                P = np.array([[xb0 - .03, B(xb0) + .035, z], [xb0 - .13, B(xb0) + .075, z + .30]]); car.box(P[1][0], P[0][0] + .03, P[0][1] - .012, P[0][1] + .004, z - .25, z + .28, 'plastic')
            car.blob((0, rf(xb0 * 0) - .16, 0), (.02, .035, .12), 'cabin', .6)
            if name in ('sedan', 'hatch', 'suv', 'minivan'): fx = xt1 + .32; car.blob((fx, rf(fx) + .012, 0), (.085, .038, .018), 'paint', .8, (10, 6), .18)
        if c.get('rails'):
            xs = np.linspace(xt1 + .25, xt0 - .28, 14); 
            for sg in (1, -1): car.grid(np.array([[[x, rf(x) - .012 + .036 * np.sin(np.pi * np.clip((i / 13) * 6, 0, .5)) + .014 * np.sin(a), sg * (wr - .075) + .014 * np.cos(a)] for i, x in enumerate(xs)] for a in np.linspace(0, 2 * np.pi, 7)]), 'gloss')
        if name in ('sedan', 'suv', 'pickup') and lod == 0: car.blob((-L + .20, c['sill'] + .055, .55), (.10, .03, .045), 'chrome', .9, (12, 6))
    if c.get('bed'):  # load bed
        a, b = c['bed'][1], c['bed'][0]; z = W - .13; y0, y1_ = .86, float(B(-2)) + (0.0); f = lambda *p: [np.array([q], float) for q in p]
        car.quads(*f([a, y0, -z], [a, y0, z], [b, y0, z], [b, y0, -z]), 'plastic')
        for sg in (1, -1): car.quads(*(lambda q: q if sg < 0 else q[::-1])(f([a, y0, sg * z], [b, y0, sg * z], [b, y1_, sg * z], [a, y1_, sg * z])), 'paint'); 
        car.quads(*f([a, y0, z], [a, y0, -z], [a, y1_, -z], [a, y1_, z]), 'paint'); car.quads(*f([b, y0, -z], [b, y0, z], [b, y1_, z], [b, y1_, -z]), 'paint')
        for sg in (1, -1):
            for e in (0,): car.box(c['axles'][1] - .42, c['axles'][1] + .42, y0, y0 + .22, *sorted((sg * z, sg * (z - .19))), 'plastic')
    if os.environ.get('STATS') and lod < 2:
        from collections import Counter; q = Counter()
        for t, m_ in zip(car.T, car.M): q[NAMES[m_[0]]] += len(t)
        print(name, lod, q.most_common(12))
    # Soft contact shadow, faded in the shader by the normal's x
    g = np.linspace(-1, 1, 7); X, Z = np.meshgrid(g, g); P = np.stack([X * (L + .28), 0 * X + .018, Z * (W + .28)], -1); m = sheet(P); k = np.clip(np.minimum((1 - np.abs(X)) * 2.4, (1 - np.abs(Z)) * 1.6), 0, 1).ravel(); m.N = np.stack([k, 0 * k, 0 * k], 1)
    if lod < 2: car.add(m, 'shade')
    return car


def slim(car, error):
    """Fewer triangles where a surface is flat or gently curved; nothing moves by more than about error metres."""
    V, N, T, M, Wh = (np.concatenate(getattr(car, k)) for k in 'VNTMW')
    key = np.c_[np.round(V * 20000), np.round(N * 100), M, Wh].astype(np.int64); u, first, i = np.unique(key, axis=0, return_index=True, return_inverse=True); T = i.ravel()[T]; V, N, M, Wh = V[first], N[first], M[first], Wh[first]
    T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])]
    out = np.zeros(T.size, np.uint32); P = np.ascontiguousarray(V, np.float32); keep = M[T[:, 0]] == NAMES.index('shade')
    n = meshoptimizer.simplify_with_attributes(out, np.ascontiguousarray(T[~keep], np.uint32).ravel(), P, np.ascontiguousarray(N, np.float32), np.full(3, .05, np.float32), target_index_count=300, target_error=error / np.ptp(V, 0).max())
    slimmer = Car(); slimmer.V, slimmer.N, slimmer.T, slimmer.M, slimmer.W = [V], [N], [np.r_[out[:n].reshape(-1, 3).astype(int), T[keep]]], [M], [Wh]
    return slimmer


def reduce(car, tris):
    """The same car in about that many triangles, for far away: collapses that would move a colour edge cost most."""
    V, N, T, M, Wh = (np.concatenate(getattr(car, k)) for k in 'VNTMW')
    T = T[M[T[:, 0]] != NAMES.index('under')]  # nobody sees into the arches from there
    T = T[(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]) ** 2).sum(1) > 1e-12]
    key = np.c_[np.round(V * 1000), M].astype(np.int64); u, first, i = np.unique(key, axis=0, return_index=True, return_inverse=True); T = i.ravel()[T]; V, M, Wh = V[first], M[first], Wh[first]
    N = np.zeros_like(V); n = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]); [np.add.at(N, T[:, c], n) for c in range(3)]; N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
    look = np.array([[.5 if PALETTE[k][3] else np.sqrt(PALETTE[k][0]).mean(), np.sqrt(PALETTE[k][0][0]) - np.sqrt(PALETTE[k][0][1])] for k in NAMES])[M]
    at = np.ascontiguousarray(np.c_[N * .35, look], np.float32); out = np.zeros(T.size, np.uint32); T = np.ascontiguousarray(T, np.uint32); P = np.ascontiguousarray(V, np.float32)
    n = meshoptimizer.simplify_with_attributes(out, T.ravel(), P, at, np.array([.5, .5, .5, 1, 1], np.float32), target_index_count=tris * 3, target_error=1.0)
    T = out[:n].reshape(-1, 3).astype(int); car = Car(); car.V, car.N, car.T, car.M, car.W = [V], [N], [T], [M], [Wh]
    return car


def pack():
    blob, head = bytearray(), {'palette': [[*(round(v, 4) for v in PALETTE[n][0]), *PALETTE[n][1:]] for n in NAMES], 'names': NAMES, 'scale': 1 / 4000, 'cars': {}}
    def put(a):  # differences between neighbours, one column after another: compresses to about half
        a = a.reshape(len(a), -1); a = np.diff(a, axis=0, prepend=np.zeros((1, a.shape[1]), a.dtype)).T.copy()
        while len(blob) % 4: blob.append(0)
        o = len(blob); blob.extend(a.tobytes()); return o
    for name, c in CARS.items():
        lods = []
        for lod in range(5):
            car = slim(build(name, lod), (.0012, .0025)[lod]) if lod < 2 else build(name, 2) if lod == 2 else reduce(car, (520, 130)[lod - 3]); V, N, T, M, Wh = (np.concatenate(getattr(car, k)) for k in 'VNTMW'); clear = np.isin(M, [NAMES.index(n) for n in CLEAR]); parts = []
            for want in (False, True):
                t = T[clear[T[:, 0]] == want]
                if not len(t): parts.append(None); continue
                key = np.c_[np.round(V * 4000), np.round(N * 127), M, Wh].astype(np.int32); u, i = np.unique(t, return_inverse=True); K, j = np.unique(key[u], axis=0, return_inverse=True); t = j.ravel()[i.ravel()].reshape(-1, 3)
                t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]; assert len(K) < 65536
                # Order of first use, so neighbours compress together
                f, first = np.unique(t.ravel(), return_index=True); order = f[np.argsort(first)]; inv = np.empty(len(K), int); inv[order] = np.arange(len(order)); K = K[order]; t = inv[t]
                parts.append(dict(v=len(K), t=len(t), pos=put(K[:, :3].astype('<i2')), nrm=put(K[:, 3:6].astype('i1')), mat=put(np.c_[K[:, 6], K[:, 7]].astype('u1')), idx=put(t.ravel().astype('<u2'))))
            print(name, lod, [p and (p['v'], p['t']) for p in parts]); lods.append(parts)
        head['cars'][name] = dict(L=c['L'], W=c['W'], H=max(y for _, y in c['roof']), R=c['R'], axles=c['axles'], share=c['share'], blind=bool(c.get('blind')), lods=lods)
    with open(os.path.join(HERE, 'vehicles.bin.gz'), 'wb') as f: f.write(gzip.compress(bytes(blob), 9, mtime=0))
    json.dump(head, open(os.path.join(HERE, 'vehicles.json'), 'w'), separators=(',', ':')); print('bytes', os.path.getsize(os.path.join(HERE, 'vehicles.bin.gz')))


if __name__ == '__main__': pack()
