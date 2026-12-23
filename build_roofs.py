"""Reconstruct building roofs, roof colours and trees from lidar_cache/ (see fetch_lidar.py).

Reads footprints from campus_data.json and writes lidar_roofs.json, which
build_campus_data.py merges back in. Every building gets one of:
  tiers   stacked flat levels, each {height, base, footprint, holes, color}
  prisms  gabled / hipped / mansard / arched roofs over rectangles, on top of the tiers
  skirt   a roof that slopes up from every side of the outline to a flat middle, optionally from an
          attic set back behind the cornice (the Northrop Mall halls)
Needs: numpy scipy shapely pillow
"""
import json
import math
import os
import warnings
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from PIL import Image
from scipy import ndimage as nd
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from shapely.strtree import STRtree

warnings.filterwarnings("ignore", "Mean of empty slice|invalid value", RuntimeWarning)
ROOT = os.path.dirname(os.path.abspath(__file__))
X0, Z0, RES = -1360, -1090, 0.5
CELL = RES * RES
K3 = np.ones((3, 3), bool)
STADIUM = "Huntington Bank Stadium"

_g = np.load(ROOT + "/lidar_cache/grids.npz")
LOW, TOP, GROUND = _g["low"], _g["top"], _g["ground"]
AERIAL_IMG = Image.open(ROOT + "/lidar_cache/naip.png").convert("RGB")
AERIAL = np.asarray(AERIAL_IMG)


def main_axis(poly):
    """Dominant wall direction, folded to a quarter turn."""
    d = np.diff(np.array(poly.exterior.coords), axis=0)
    w, t = (d ** 2).sum(1), 4 * np.arctan2(d[:, 1], d[:, 0])
    return math.atan2((w * np.sin(t)).sum(), (w * np.cos(t)).sum()) / 4


def polygons(g):
    g = g.buffer(0)
    return [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon" and p.area > 1]


def square_up(ring, tol=1.0):
    """Simplify a pixel outline and snap near-axis edges onto the axis."""
    p = max(polygons(Polygon(ring)), key=lambda q: q.area).simplify(tol)
    c = [list(q) for q in p.exterior.coords[:-1]]
    if len(c) < 4:
        return c
    for i in range(len(c)):
        a, b = c[i], c[(i + 1) % len(c)]
        dx, dy = abs(a[0] - b[0]), abs(a[1] - b[1])
        if dx < dy * .25:
            a[0] = b[0] = (a[0] + b[0]) / 2
        elif dy < dx * .25:
            a[1] = b[1] = (a[1] + b[1]) / 2
    return c


def mask_to_polygon(mask, x0, z0):
    runs = []
    for r, row in enumerate(mask):
        d = np.diff(np.concatenate([[0], row.astype(int), [0]]))
        for a, b in zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)):
            runs.append(box(x0 + a * RES, z0 + r * RES, x0 + b * RES, z0 + (r + 1) * RES))
    return unary_union(runs)


def drop_small(mask, within, min_area):
    """Remove specks from a mask and fill its small holes."""
    for target in (True, False):
        lab, n = nd.label((mask if target else ~mask) & within)
        if n:
            size = nd.sum(np.ones_like(lab), lab, range(1, n + 1)) * CELL
            small = np.isin(lab, np.flatnonzero(size < min_area) + 1)
            mask = mask & ~small if target else mask | small
    return mask


def roof_profile(X, Z, rect, kind, across):
    """0 at the eave to 1 at the ridge."""
    x0, z0, x1, z1 = rect
    if across:
        X, Z, x0, z0, x1, z1 = Z, X, z0, x0, z1, x1
    half = (z1 - z0) / 2
    t = 1 - abs(Z - (z0 + z1) / 2) / half
    if kind in ("hipped", "mansard"):
        t = np.minimum(t, np.minimum(X - x0, x1 - X) / half)
    if kind == "mansard":
        t = np.minimum(1, t / .45)
    if kind == "arched":
        t = np.sqrt(np.clip(1 - (1 - t) ** 2, 0, 1))
    return t


def fit_line(t, y):
    a = t - t.mean()
    k = (a * (y - y.mean())).sum() / max(1e-6, (a * a).sum())
    return y.mean() - k * t.mean(), k


def capped(e):
    return np.minimum(abs(e), 2.5)


def merged_coords(values, spacing):
    out = []
    for v in sorted(values):
        if not out or v - out[-1] > spacing:
            out.append(v)
    return out


def fit_tiers(H, X, Z, inside, full, loc, x0, z0):
    min_area = max(9, min(40, .012 * loc.area))
    lo, hi = np.percentile(H[inside], [1, 99.7])
    bins = np.arange(lo - 1, hi + 1, .25)
    hist = nd.gaussian_filter1d(np.histogram(H[inside], bins)[0].astype(float), 1.6)
    levels = []
    for i, c in enumerate((bins[:-1] + bins[1:]) / 2):
        if hist[i] * CELL <= min_area * .12 or hist[i] != hist[max(0, i - 4):i + 5].max():
            continue
        s = H[inside & (abs(H - c) < .8)]
        if s.size * CELL >= min_area:
            m = float(np.median(s))
            if not levels or m - levels[-1] > 1.1:
                levels.append(m)
    levels = levels or [float(np.median(H[inside]))]
    while len(levels) > 7:
        levels.pop(int(np.argmin(np.diff(levels))))

    tiers, model = [], np.full(H.shape, levels[0])
    for below, level in zip(levels, levels[1:]):
        m = nd.binary_opening(H > (below + level) / 2, K3, iterations=2)
        m = drop_small(nd.binary_closing(m, K3, iterations=2), full, min_area)
        if not (m & full).any():
            continue
        parts = []
        for p in polygons(mask_to_polygon(m, x0, z0)):
            holes = [square_up(r.coords) for r in p.interiors if Polygon(r).area > min_area]
            parts += polygons(Polygon(square_up(p.exterior.coords), holes))
        # Opening removes slivers beside the outer wall.
        u = unary_union(parts).intersection(loc).buffer(-.7, join_style=2).buffer(.7, join_style=2)
        u = u.intersection(tiers[-1][2] if tiers else loc)
        keep = [p for p in polygons(u) if p.area >= min_area * .7]
        if keep:
            tiers.append((level, tiers[-1][0] if tiers else levels[0], unary_union(keep)))
            model[shapely.contains_xy(tiers[-1][2], X, Z)] = level
    return levels[0], tiers, model


def candidate_rects(loc, full, x0, z0, x1, z1):
    pts = np.array([c for r in [loc.exterior, *loc.interiors] for c in r.coords])
    xs = merged_coords(pts[:, 0], max(1., (x1 - x0) / 28))
    zs = merged_coords(pts[:, 1], max(1., (z1 - z0) / 28))
    cover = np.cumsum(np.cumsum(np.pad(full.astype(float), ((1, 0), (1, 0))), 0), 1)
    out = []
    for i, a in enumerate(xs):
        for c in (v for v in xs[i + 1:] if v - a >= 3):
            for j, b in enumerate(zs):
                for d in (v for v in zs[j + 1:] if v - b >= 3):
                    i0, i1, j0, j1 = (int(round(q / RES)) for q in (a - x0, c - x0, b - z0, d - z0))
                    s = cover[j1, i1] - cover[j0, i1] - cover[j1, i0] + cover[j0, i0]
                    if s > .9 * (i1 - i0) * (j1 - j0):
                        out.append(((a, b, c, d), (slice(j0, j1), slice(i0, i1))))
    out.sort(key=lambda r: -(r[0][2] - r[0][0]) * (r[0][3] - r[0][1]))
    return out[:260]


def fit_prisms(H, X, Z, inside, area, base, rects):
    """Greedily add the pitched roof that removes the most remaining error."""
    model, prisms = base.copy(), []
    for _ in range(10):
        err, best = capped(H - model) * inside, None
        for rect, win in rects:
            I = inside[win]
            before = err[win].sum()
            if I.sum() < 20 or before * CELL < 4:
                continue
            h = H[win]
            for across in (0, 1):
                w, length = rect[3] - rect[1], rect[2] - rect[0]
                if across:
                    w, length = length, w
                for kind in ("gabled", "hipped", "mansard", "arched"):
                    if kind == "arched":
                        if not 14 <= w <= 95 or area < 900:
                            continue
                    elif w > 45 or (kind == "mansard" and w < 9) or (kind != "gabled" and length < .9 * w):
                        continue
                    t = roof_profile(X[win], Z[win], rect, kind, across)
                    T, y = t[I], h[I]
                    eave, rise = fit_line(T, y)
                    r = abs(y - eave - rise * T)
                    q = r <= max(.4, np.percentile(r, 80))      # refit without outliers
                    eave, rise = fit_line(T[q], y[q])
                    if not max(1, w * .08) <= rise <= w * 1.1:
                        continue
                    surface = np.maximum(model[win], eave + rise * t)
                    gain = before - (capped(h - surface) * I).sum()
                    if best is None or gain > best[0]:
                        best = gain, rect, kind, across, eave, eave + rise, win, surface
        if not best or best[0] * CELL < max(6, .025 * area):
            break
        model[best[6]] = best[7]
        prisms.append(best[1:6])
    return prisms, float(capped(H - model)[inside].mean()) + .012 * len(prisms)


def inset_ring(ring, d):
    """Same mitred offset as insetRing in buildings.js; None if the outline is too tight."""
    p = np.array(ring)
    a, c = p - np.roll(p, 1, 0), np.roll(p, -1, 0) - p
    a, c = (v / np.hypot(v[:, 0], v[:, 1])[:, None] for v in (a, c))
    n1, n2 = (np.stack([v[:, 1], -v[:, 0]], 1) for v in (a, c))
    q = p - (n1 + n2) * (d / np.maximum(.35, 1 + (n1 * n2).sum(1)))[:, None]
    return q if (((np.roll(p, -1, 0) - p) * (np.roll(q, -1, 0) - q)).sum(1) > 0).all() else None


def tidy(poly):
    """Drop bays and notches a sloping roof would pass over."""
    p = poly.buffer(-1.6, join_style=2).buffer(3.2, join_style=2).buffer(-1.6, join_style=2)
    p = max(polygons(p), key=lambda q: q.area, default=None)
    if p is None:
        return None
    p = p.simplify(.8)
    return Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area > 25])


def fit_slope(H, flat, m, d, poly, base, courts, best):
    """Best (setback, slope) for one outline; returns whichever of this and `best` gains more."""
    if d.max() < 4.5:
        return best
    h, dist, old = H[m], d[m], capped(H[m] - flat[m]).mean()
    bins = np.arange(0, d.max(), .5)
    which = np.digitize(dist, bins) - 1
    prof = np.array([np.median(h[which == i]) if (which == i).sum() > 5 else np.nan for i in range(len(bins))])
    mid, size = bins + .25, np.bincount(which, minlength=len(bins))
    for d0 in [0, *np.arange(1, 6.5, .5)]:
        low = float(np.median(h[dist < d0])) if d0 else 0
        for d1 in np.arange(d0 + 3, d.max() + 1, 1):
            k = (mid > d0 + (.3 if d0 else 1)) & (mid < d1) & np.isfinite(prof)
            if k.sum() < 4:
                continue
            y0, slope = fit_line(mid[k], prof[k])
            eave, top = y0 + slope * d0, y0 + slope * min(d1, d.max())
            if not .2 <= slope <= 1.5 or top - eave < 1.3 or (d0 and eave < low - .4):
                continue
            model = np.clip(y0 + slope * dist, None, top)
            if d0:
                model = np.where(dist < d0, low, model)
            sloping = (dist > d0 + .5) & (dist < d1)
            if np.mean(abs(h - model)[sloping] < .6) < .6:
                continue
            gain = (old - capped(h - model).mean()) * poly.area
            if best is None or gain > best[0]:
                best = gain, poly, base, float(d0), low, eave, float(min(d1, d.max() - .4)), top, m, model, courts
    return best


def fit_skirt(H, inside, X, Z, flat, tiers, first, loc):
    """Height as a function of distance from the wall: ledge, attic wall, slope, flat top."""
    best = None
    for poly, base in [(loc, 0)] + [(p, below) for _, below, g in tiers for p in polygons(g)]:
        if poly.area < max(250, .3 * loc.area):
            continue
        poly = tidy(poly)
        if poly is None or poly.area < 200:
            continue
        m = shapely.contains_xy(poly, X, Z)
        # Courtyards either have slopes of their own or cut straight through the flat middle.
        for courts in ([True, False] if poly.interiors else [True]):
            d = nd.distance_transform_edt(m if courts else shapely.contains_xy(Polygon(poly.exterior), X, Z)) * RES
            best = fit_slope(H, flat, m, d, poly, base, courts, best)
    if best is None or best[0] < .02 * best[1].area:
        return None
    _, poly, base, d0, low, eave, d1, top, m, model, courts = best
    rings = [cw(poly.exterior.coords[:-1], True)] + [cw(r.coords[:-1], False) for r in poly.interiors if courts]
    while any(inset_ring(r, d1) is None for r in rings):
        d1 -= .5
        if d1 < d0 + 2:
            return None
        top -= .5 * (top - eave) / (d1 + .5 - d0)
    surface = flat.copy()
    surface[m] = model
    kept = []
    for level, below, g in tiers:
        for p in polygons(g):
            t = shapely.contains_xy(p, X, Z)
            if level <= base + .1 or not (t & m).sum() > .5 * t.sum():
                kept.append((level, below, p))
            elif np.median((H - surface)[t]) > 1.2 and p.area < .5 * poly.area:
                kept.append((level, float(surface[t].min()), p))
                surface[t] = np.maximum(surface[t], level)
    return {"poly": poly, "base": base, "setback": d0, "ledge": low if d0 else eave, "eave": eave,
            "inset": d1, "top": top, "courts": courts, "mask": m}, kept, float(capped(H - surface)[inside].mean())


def cw(ring, clockwise):
    r = [list(p) for p in ring]
    area = sum(r[i][0] * r[(i + 1) % len(r)][1] - r[(i + 1) % len(r)][0] * r[i][1] for i in range(len(r)))
    return r if (area > 0) == clockwise else r[::-1]


def solve(b):
    if b["minHeight"] > 0:
        return None
    fp = max(polygons(Polygon(b["footprint"], b["holes"])), key=lambda q: q.area, default=None)
    if fp is None or fp.area < 20:
        return None
    th = main_axis(fp)
    cs, sn = math.cos(th), math.sin(th)
    loc = affinity.affine_transform(fp, [cs, sn, -sn, cs, 0, 0])
    x0, z0, x1, z1 = (v + s for v, s in zip(loc.bounds, (-2, -2, 2, 2)))
    X, Z = np.meshgrid(np.arange(x0 + RES / 2, x1, RES), np.arange(z0 + RES / 2, z1, RES))
    ix = ((cs * X - sn * Z - X0) / RES).astype(int).clip(0, LOW.shape[1] - 1)
    iz = ((sn * X + cs * Z - Z0) / RES).astype(int).clip(0, LOW.shape[0] - 1)

    inside = shapely.contains_xy(loc.buffer(-.4), X, Z)
    full = shapely.contains_xy(loc, X, Z)
    rim = shapely.contains_xy(loc.buffer(3), X, Z) & ~shapely.contains_xy(loc.buffer(.8), X, Z)
    g = GROUND[iz, ix]
    ground = float(np.median(g[rim] if rim.any() else g))
    h = LOW[iz, ix] - ground
    ok = inside & np.isfinite(h) & (h > 1.2)
    if ok.sum() < max(20, .35 * inside.sum()) or np.median(h[ok]) < 2:
        return None                                  # demolished, or built after the survey
    near = nd.distance_transform_edt(~ok, return_distances=False, return_indices=True)
    H = nd.median_filter(np.where(ok, h, 0)[tuple(near)], 5 if fp.area > 250 else 3)
    H = np.minimum(H, np.percentile(H[inside], 99.5))

    C = AERIAL[iz, ix].astype(float)

    def colour(mask):
        c = C[mask & inside]
        if len(c) < 8:
            c = C[inside]
        roof = c[(c[:, 1] < c[:, 0] * 1.04) | (c[:, 1] < c[:, 2] * 1.02)]     # skip foliage
        if len(roof) < .12 * len(c):
            return None
        lum = roof.sum(1)
        return "#%02x%02x%02x" % tuple(np.median(roof[lum >= np.percentile(lum, 35)], 0).astype(int))

    def world(p):
        return [round(cs * p[0] - sn * p[1], 2), round(sn * p[0] + cs * p[1], 2)]

    def ring(r):
        return [world(p) for p in list(r.coords)[:-1]]

    first, tiers, flat = fit_tiers(H, X, Z, inside, full, loc, x0, z0)
    err_flat = float(capped(H - flat)[inside].mean()) + .02 * len(tiers)

    best = None
    core = nd.binary_erosion(inside, K3, iterations=2)
    gz, gx = np.gradient(nd.gaussian_filter(H, 1), RES)
    slope = np.hypot(gx, gz)[core]
    if slope.size and ((slope > .2) & (slope < 2.2)).mean() > .33 and fp.area < 20000:
        eave = float(np.percentile(H[inside & ~nd.binary_erosion(inside, K3, iterations=3)], 25))
        rects = candidate_rects(loc, full, x0, z0, x1, z1)
        for base, penalty, hybrid in ((np.full(H.shape, eave), 0, False), (flat, .02 * len(tiers), True)):
            prisms, err = fit_prisms(H, X, Z, inside, fp.area, base, rects)
            if prisms and (best is None or err + penalty < best[0]):
                best = err + penalty, prisms, hybrid

    skirt = fit_skirt(H, inside, X, Z, flat, tiers, first, loc) if fp.area > 350 else None
    if skirt and skirt[2] + .02 * len(skirt[1]) - .1 < min(err_flat, best[0] if best else 9):
        skirt, tiers, _ = skirt
        best = None
    else:
        skirt = None

    tier_out = [{"height": round(t, 1), "base": round(b_, 1),
                 "color": colour(shapely.contains_xy(p, X, Z) & (H < t + 1)),
                 "footprint": ring(p.exterior), "holes": [ring(r) for r in p.interiors]}
                for t, b_, g_ in tiers for p in polygons(g_)]
    out = {"roofColor": colour(H < first + 1 if tiers else inside), "tiers": tier_out, "prisms": [],
           "bodyHeight": round(first, 1), "height": round(tiers[-1][0] if tiers else first, 1)}
    if skirt:
        whole = skirt["base"] == 0
        out["skirt"] = {
            "footprint": ring(skirt["poly"].exterior), "holes": [ring(r) for r in skirt["poly"].interiors],
            **{k: round(float(skirt[k]), 1) for k in ("base", "setback", "ledge", "eave", "inset", "top")},
            "courts": skirt["courts"],
            "color": colour(skirt["mask"] & (H > skirt["eave"] + .5))}
        if whole:
            out["bodyHeight"] = round(skirt["ledge"], 1)
        out["height"] = round(max([skirt["top"]] + [t["height"] for t in tier_out]), 1)
    if best and best[0] < err_flat + (-.05 if best[2] else .1):
        _, prisms, hybrid = best
        if not hybrid:
            out["tiers"] = []
            out["bodyHeight"] = round(max(2.2, min(eave, prisms[0][3]) if len(prisms) == 1 else eave), 1)
        for (a, b_, c, d), kind, across, low, high in prisms:
            out["prisms"].append({
                "corners": [world(p) for p in ((a, b_), (c, b_), (c, d), (a, d))], "kind": kind,
                "across": across, "eave": round(low, 1), "peak": round(high, 1),
                "color": colour((X > a) & (X < c) & (Z > b_) & (Z < d))})
        out["height"] = round(max([p["peak"] for p in out["prisms"]] + [t["height"] for t in out["tiers"]]), 1)
    return out


def solve_item(b):
    return b["id"], solve(b)


def stadium_bowl(b):
    """Sample the seating along rays from midfield; each row is one ray, inner to outer."""
    fp = Polygon(b["footprint"], b["holes"])
    hole = Polygon(b["holes"][0])
    cx, cz = hole.centroid.x, hole.centroid.y
    ground = float(np.median(GROUND[int((cz - Z0) / RES), int((cx - X0) / RES)]))
    smooth = nd.median_filter(np.nan_to_num(LOW[1000:2400, 3600:4400] - ground), 5)
    rays, n = [], 14
    for i in range(192):
        a = i / 192 * 2 * math.pi
        dx, dz = math.cos(a), math.sin(a)
        cut = LineString([(cx, cz), (cx + dx * 300, cz + dz * 300)]).intersection(fp)
        if cut.is_empty:
            rays.append(None)
            continue
        r = [math.hypot(p[0] - cx, p[1] - cz) for g in getattr(cut, "geoms", [cut]) for p in g.coords]
        r0, r1 = min(r), max(r)
        row = []
        for k in range(n):
            q = r0 + (r1 - r0) * k / (n - 1)
            s = min(max(q, r0 + 1), r1 - 1.5)
            v = smooth[int((cz + dz * s - Z0) / RES) - 1000, int((cx + dx * s - X0) / RES) - 3600]
            row.append([round(cx + dx * q, 1), round(cz + dz * q, 1), round(max(.6, float(v)), 1)])
        row[-1][2] = max(p[2] for p in row[-4:])       # rim samples can fall just outside the wall
        rays.append(row)
    # Smooth each ring around the bowl to drop light poles and gaps between returns.
    heights = np.array([[p[2] for p in row] if row else [np.nan] * n for row in rays])
    for i, row in enumerate(rays):
        if row:
            near = heights[[(i + k) % len(rays) for k in range(-2, 3)]]
            for p, h in zip(row, np.nanmedian(near, 0)):
                p[2] = round(float(h), 1)
            # The rim is level for long stretches; stair towers and gates would leave notches in it.
            wide = heights[[(i + k) % len(rays) for k in range(-6, 7)]]
            for p, h in zip(row[-4:], np.nanmedian(wide, 0)[-4:]):
                p[2] = round(float(h), 1)
    x0, z0, x1, z1 = (round(v) for v in fp.buffer(4).bounds)
    crop = AERIAL_IMG.crop([int((v - o) / RES) for v, o in ((x0, X0), (z0, Z0), (x1, X0), (z1, Z0))])
    os.makedirs(ROOT + "/textures", exist_ok=True)
    crop.save(ROOT + "/textures/stadium.jpg", quality=86)
    return {"rays": rays, "bounds": [x0, z0, x1, z1], "field": [round(cx, 1), round(cz, 1)]}


def find_trees(data):
    """Crown tops: local maxima of the canopy that are green from the air and clear of buildings/roads."""
    canopy = np.nan_to_num(TOP - GROUND)
    rgb = AERIAL.astype("f4")
    green = nd.uniform_filter(rgb[..., 1] - np.maximum(rgb[..., 0], rgb[..., 2] * .98), 7) > 3
    canopy = nd.grey_opening(np.where(canopy > 40, 0, canopy), 4)   # removes poles and wires
    s = nd.gaussian_filter(canopy, 1.6)
    peak = (s == nd.maximum_filter(s, 13)) & (s > 3) & green
    iz, ix = np.nonzero(peak)
    solids = [Polygon(b["footprint"]).buffer(0) for b in data["buildings"]]
    roads = [LineString(r["points"]).buffer(max(1.2, r.get("maxHalfWidth", 2) - 1)) for r in data["roads"]
             if len(r["points"]) > 1 and r["category"] not in ("path", "footway", "pedestrian", "steps")]
    water = [Polygon(w["polygon"]).buffer(0) for w in data["water"]]
    tree = STRtree(solids + roads + water)
    pts = [Point(X0 + (x + .5) * RES, Z0 + (z + .5) * RES) for x, z in zip(ix, iz)]
    blocked = set(tree.query(pts, predicate="intersects")[0].tolist())
    out = []
    for i, p in enumerate(pts):
        if i not in blocked:
            out.append([round(p.x, 1), round(p.y, 1), round(float(canopy[iz[i], ix[i]]), 1)])
    return out


if __name__ == "__main__":
    with open(ROOT + "/campus_data.json") as f:
        data = json.load(f)
    blds = sorted(data["buildings"], key=lambda b: -b["area"])
    with ProcessPoolExecutor(min(12, os.cpu_count() or 1)) as ex:
        roofs = {i: r for i, r in ex.map(solve_item, blds, chunksize=4) if r}
    stadium = next(b for b in blds if b["name"] == STADIUM)
    roofs[stadium["id"]] = {"height": roofs[stadium["id"]]["height"], "bowl": stadium_bowl(stadium)}
    trees = find_trees(data)
    with open(ROOT + "/lidar_roofs.json", "w") as f:
        json.dump({"roofs": roofs, "trees": trees}, f, separators=(",", ":"), sort_keys=True)
    print(len(roofs), "of", len(blds), "buildings measured;", len(trees), "trees;",
          sum(len(r.get("tiers", [])) for r in roofs.values()), "tiers;", sum("skirt" in r for r in roofs.values()), "skirts;",
          Counter(p["kind"] for r in roofs.values() for p in r.get("prisms", [])))
