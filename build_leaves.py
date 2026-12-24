"""Paint the leaf-spray and bare-twig cards → textures/foliage_*.webp, and the bark.

usage: python build_leaves.py DIR     DIR holds unpacked ambientCG sets (CC0): LeafSet002 010 014 016 024, Bark007
Each sheet is 4 x 4 square cells, one spray per cell (see the end; foliage.js picks them by number), stem at the
bottom centre. A cell is 1.1 m of branch. Twigs and leaves are laid out in depth and painted back to front.
  foliage_X.webp    colour + alpha, full size
  foliage_X_m.webp  its smaller mips, stacked: averaging a spray turns it into a solid oval at a distance,
                    so every level is cut out again with the same share of sky as the full picture
  foliage_X_n.webp  each leaf's own tilt (red, green) and how open to the light it is (blue)
  foliage_cards.json  for every cell a tight outline of what is painted there in any season (see outlines())
"""
import json
import math
import os
import random
import sys
from multiprocessing import Pool

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from scipy.spatial import ConvexHull

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1]
CELL, BIG, METRES, GRID = 640, 1280, 1.1, 4
PX = BIG / METRES
STICK = (92, 82, 66)


def cut(name, minpx=1500):
    """Single leaves from a scanned sheet, tip up."""
    c = np.asarray(Image.open(f"{SRC}/{name}/{name}_1K-JPG_Color.jpg").convert("RGB"))
    o = np.asarray(Image.open(f"{SRC}/{name}/{name}_1K-JPG_Opacity.jpg").convert("L").resize(c.shape[1::-1]))
    lab, _ = ndi.label(ndi.binary_closing(o > 100, iterations=3))
    out = []
    for i, sl in enumerate(ndi.find_objects(lab)):
        m = lab[sl] == i + 1
        if m.sum() < minpx:
            continue
        a = np.where(m, o[sl], 0)
        rgb = c[sl].astype(float)
        idx = ndi.distance_transform_edt(ndi.binary_erosion(a > 200, iterations=2) == 0, return_distances=False, return_indices=True)
        rgb = rgb[idx[0], idx[1]]  # drop the scanner's edge halo
        luma = rgb.mean(2, keepdims=True)
        rgb = luma + (rgb - luma) * 0.55  # the scans are far more vivid than a leaf outdoors
        out.append(Image.fromarray(np.dstack([rgb, a]).astype(np.uint8), "RGBA"))
    px = np.concatenate([np.asarray(i)[..., :3][np.asarray(i)[..., 3] > 128] for i in out]).astype(float)
    k = np.array([122, 136, 92]) / px.mean(0)  # one average for every species; foliage.js tints them
    r = []
    for i in out:
        a = np.asarray(i).astype(float)
        a[..., :3] = np.clip(a[..., :3] * k, 0, 255)
        i = Image.fromarray(a.astype(np.uint8), "RGBA")
        r.append(i.resize((max(1, i.width * 160 // i.height), 160), Image.LANCZOS))
    return r


class Card:
    def __init__(self):
        self.rgb = np.zeros((BIG, BIG, 3), np.float32)
        self.a = np.zeros((BIG, BIG), np.float32)
        self.n = np.zeros((BIG, BIG, 2), np.float32)
        self.open = np.ones((BIG, BIG), np.float32)

    def lay(self, rgb, a, n, x, y, shadow=0.0):
        h, w = a.shape
        x0, y0 = int(round(x)), int(round(y))
        sx, sy, ex, ey = max(0, -x0), max(0, -y0), min(w, BIG - x0), min(h, BIG - y0)
        if ex <= sx or ey <= sy:
            return
        t, k = (slice(y0 + sy, y0 + ey), slice(x0 + sx, x0 + ex)), (slice(sy, ey), slice(sx, ex))
        al = a[k][..., None]
        if shadow:  # what lies behind a leaf gets less light, a little beyond its outline too
            m = 14
            soft = ndi.gaussian_filter(np.pad(a, m), 6)[max(0, m - y0):, max(0, m - x0):]
            ty, tx = max(0, y0 - m), max(0, x0 - m)
            reg = self.open[ty:ty + soft.shape[0], tx:tx + soft.shape[1]]
            reg *= 1 - shadow * soft[:reg.shape[0], :reg.shape[1]]
        self.rgb[t] = self.rgb[t] * (1 - al) + rgb[k] * al
        self.n[t] = self.n[t] * (1 - al) + n[k] * al
        self.open[t] = self.open[t] * (1 - al[..., 0]) + al[..., 0]
        self.a[t] = self.a[t] * (1 - al[..., 0]) + al[..., 0]

    def line(self, p, q, w0, w1, col, lift=1.0):
        """A round stick, lit through its normals."""
        m = int(max(w0, w1)) + 3
        x0, y0 = int(min(p[0], q[0])) - m, int(min(p[1], q[1])) - m
        w, h = int(abs(p[0] - q[0])) + 2 * m + 2, int(abs(p[1] - q[1])) + 2 * m + 2
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        xx += x0; yy += y0
        dx, dy = q[0] - p[0], q[1] - p[1]
        L = max(1e-3, math.hypot(dx, dy))
        t = np.clip(((xx - p[0]) * dx + (yy - p[1]) * dy) / (L * L), 0, 1)
        off = ((xx - p[0]) * -dy + (yy - p[1]) * dx) / L
        dist = np.hypot(xx - p[0] - t * dx, yy - p[1] - t * dy)
        r = (w0 + (w1 - w0) * t) / 2
        a = np.clip(r - dist + 0.5, 0, 1)
        u = np.clip(off / np.maximum(r, 0.5), -1, 1) * lift
        self.lay(np.broadcast_to(np.array(col, np.float32), (h, w, 3)), a, np.dstack([u * -dy / L, -u * dx / L]), x0, y0)

    def done(self):
        z = (CELL, BIG // CELL, CELL, BIG // CELL)
        self.a[:4] = 0; self.a[:, :4] = self.a[:, -4:] = 0; self.a[-2:] = 0  # cells must not touch
        a = self.a.reshape(z).mean((1, 3))
        w = np.maximum(a, 1e-4)[..., None]
        box = lambda v: (v * self.a[..., None]).reshape(*z, -1).mean((1, 3)) / w
        rgb, n, o = box(self.rgb), box(self.n), box(self.open[..., None])
        near = ndi.distance_transform_edt(a < 0.5, return_distances=False, return_indices=True)
        out = a < 0.5
        for v in (rgb, n, o):
            v[out] = v[near[0], near[1]][out]
        # Far from any leaf, the average, so small mips stay the right colour.
        far = np.clip(ndi.distance_transform_edt(out) / 40, 0, 1)[..., None]
        rgb = rgb * (1 - far) + np.average(rgb.reshape(-1, 3), 0, a.ravel() + 1e-6) * far
        return rgb, a, n * (1 - far), np.clip(o[..., 0], 0, 1)


def skeleton(rnd, side=15, sub=10, spread=1.0, curl=0.08, up=0.80):
    """Stem, twigs and twiglets as [points (x, y, depth), level]."""
    out = []

    def grow(x, y, z, a, L, level, n, dz):
        pts = [(x, y, z)]
        for _ in range(n):
            a += rnd.gauss(0, curl)
            x += math.sin(a) * L / n; y -= math.cos(a) * L / n; z += dz * L / n
            pts.append((x, y, z))
        out.append((pts, level))
        return pts

    def at(pts, t):
        i = int(t * (len(pts) - 1))
        p, q = pts[max(0, i - 1)], pts[min(len(pts) - 1, i + 1)]
        return pts[i], math.atan2(q[0] - p[0], p[1] - q[1])

    main = grow(BIG / 2, BIG - 2, 0, rnd.uniform(-0.05, 0.05), BIG * up, 0, 18, 0)
    for k in range(side):
        t = 0.12 + 0.86 * k / (side - 1)
        s = -1 if k % 2 else 1
        p, a = at(main, t)
        # Widest about a third of the way up; every so often a twig is short, which leaves a notch.
        L = BIG * (0.47 - 0.34 * abs(t - 0.4) - 0.12 * t) * rnd.choice((0.45, 0.8, 0.95, 1.05, 1.15)) * spread
        twig = grow(*p, a + s * (1.2 - 0.75 * t) * rnd.uniform(0.7, 1.2), L, 1, 10, rnd.uniform(-0.8, 0.8))
        m = max(2, round(sub * L / (BIG * 0.4)))
        for j in range(m):
            q, b = at(twig, 0.16 + 0.8 * j / (m - 1))
            grow(*q, b + (-1 if j % 2 else 1) * rnd.uniform(0.5, 1.05), L * (0.44 - 0.2 * j / m) * rnd.uniform(0.6, 1.25), 2, 5, rnd.uniform(-0.8, 0.8))
    return out


def lay_leaf(card, rnd, im, x, y, a, L, wide, hang, b, fold=0.35):
    yaw, tip = rnd.gauss(0, 0.6), rnd.gauss(hang * 0.5, 0.5)  # turned about its midrib, tip up or down
    yaw, tip = max(-1.2, min(1.2, yaw)), max(-1.05, min(1.05, tip))
    w, h = max(3, int(im.width / im.height * L * wide * math.cos(yaw))), max(4, int(L * math.cos(tip)))
    im = im.resize((w, h), Image.LANCZOS)
    c = h + w
    pad = Image.new("RGBA", (2 * c, 2 * c))
    pad.paste(im, (c - w // 2, c - h))
    arr = np.asarray(pad.rotate(-math.degrees(a), Image.BICUBIC)).astype(np.float32)
    ys, xs = np.nonzero(arr[..., 3] > 4)
    if not len(ys):
        return
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    if x - c + x0 < 6 or x - c + x1 > BIG - 6 or y - c + y0 < 6 or y - c + y1 > BIG - 2:
        return  # would be cut by the edge of the card
    arr = arr[y0:y1, x0:x1]
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    ca, sa = math.cos(a), math.sin(a)
    across = np.clip(((xx - c) * ca + (yy - c) * sa) / (w / 2 + 1), -1, 1)  # -1..1 over the blade
    along = ((xx - c) * sa - (yy - c) * ca) / h
    nx, ny = math.sin(yaw) + across * fold, math.sin(tip) * 0.8 + (along - 0.5) * 0.5
    b *= rnd.uniform(0.84, 1.14)
    warm = rnd.gauss(0, 0.045)
    rgb = np.clip(arr[..., :3] * np.array([b * (1 + warm), b, b * (1 - warm * 1.5)]), 0, 255)
    # image y runs down; the card's own up is +y
    card.lay(rgb, arr[..., 3] / 255, np.dstack([nx * ca + ny * sa, -nx * sa + ny * ca]), x - c + x0, y - c + y0, 0.5)


def leaf_card(leaves, seed, size, gap, side=15, sub=10, spread=1.0, wide=1.0, hang=0.5, curl=0.08):
    """size: leaf length in metres; gap: metres between leaves along a twig."""
    rnd = random.Random(seed)
    card = Card()
    work = []  # (depth, kind, what)
    for pts, level in skeleton(rnd, side, sub, spread, curl):
        w = (0.010, 0.0055, 0.0026)[level] * PX
        for k in range(len(pts) - 1):
            work.append((pts[k][2], "line", (pts[k], pts[k + 1], w * (1 - 0.6 * k / len(pts)), w * (1 - 0.6 * (k + 1) / len(pts)))))
        run, need = 0, rnd.uniform(0, gap)
        for i in range(1, len(pts)):
            (x0, y0, z0), (x1, y1, z1) = pts[i - 1], pts[i]
            L = math.hypot(x1 - x0, y1 - y0) / PX
            while run + L > need:
                f = (need - run) / L
                if level or i > 6:
                    turn = rnd.choice((-1, 1)) * rnd.uniform(0.35, 1.35)
                    work.append((z0 + (z1 - z0) * f + rnd.gauss(0, 24), "leaf", (x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, math.atan2(x1 - x0, y0 - y1) + turn)))
                need += gap * rnd.uniform(0.6, 1.4) * (1.6 if level == 0 else 1)
            run += L
        work.append((pts[-1][2] + 6, "leaf", (pts[-1][0], pts[-1][1], math.atan2(pts[-1][0] - pts[-2][0], pts[-2][1] - pts[-1][1]))))
    work.sort(key=lambda w: w[0])
    for i, (_, kind, v) in enumerate(work):
        depth = i / len(work)
        if kind == "line":
            card.line(*v, tuple(c * (0.6 + 0.5 * depth) for c in STICK))
        else:
            lay_leaf(card, rnd, rnd.choice(leaves), *v, size * PX * rnd.uniform(0.6, 1.15), wide, hang, 0.78 + 0.26 * depth)
    print(f"  leaves {sum(w[1] == 'leaf' for w in work)} cover {card.a.mean():.2f} open {card.open[card.a > 0.5].mean():.2f}", flush=True)
    return card.done()


def twig_card(seed, spread=1.0, col=(100, 93, 86), sub=7, side=11, curl=0.13):
    """The same spray in winter."""
    rnd = random.Random(seed)
    card = Card()
    for pts, level in skeleton(rnd, side, sub, spread, curl):
        n = len(pts) - 1
        w0 = (0.012, 0.007, 0.0045)[level] * PX
        for k in range(n):
            w = lambda t: w0 * (1 - 0.6 * t)
            b = rnd.uniform(0.85, 1.12)
            card.line(pts[k], pts[k + 1], w(k / n), w((k + 1) / n), tuple(c * b for c in col), 0.95)
            if k and level:  # spurs with buds
                a = math.atan2(pts[k + 1][0] - pts[k][0], pts[k][1] - pts[k + 1][1]) + (-1 if k % 2 else 1) * rnd.uniform(0.5, 1.1)
                L = rnd.uniform(0.02, 0.09) * PX
                e = (pts[k][0] + math.sin(a) * L, pts[k][1] - math.cos(a) * L)
                card.line(pts[k], e, 0.0042 * PX, 0.003 * PX, tuple(c * b for c in col), 0.95)
                card.line(e, (e[0] + math.sin(a) * 5, e[1] - math.cos(a) * 5), 6, 3, (120, 92, 74), 0.9)
    print(f"  twigs cover {card.a.mean():.2f}", flush=True)
    return card.done()


def needle_card(seed, spruce):
    rnd = random.Random(seed)
    card = Card()
    green = (94, 118, 96) if spruce else (112, 132, 88)
    bones = skeleton(rnd, 30, 13, 0.78, 0.05) if spruce else skeleton(rnd, 17, 8, 0.85, 0.09)
    for pts, level in sorted(bones, key=lambda b: b[0][-1][2]):
        shade = rnd.uniform(0.66, 1.12)
        step, reach = (0.0050, 0.017) if spruce else (0.0062, 0.062)
        for k in range(len(pts) - 1):
            (x0, y0, _), (x1, y1, _) = pts[k], pts[k + 1]
            card.line(pts[k], pts[k + 1], (0.012, 0.006, 0.004)[level] * PX, (0.011, 0.005, 0.003)[level] * PX, (104, 86, 66))
            if not spruce and (level == 0 and k < 9 or k < len(pts) * 0.4):
                continue  # pines are bare inside, tufted at the ends
            a = math.atan2(x1 - x0, y0 - y1)
            L = math.hypot(x1 - x0, y1 - y0) / PX
            for j in range(int(L / step)):
                f = rnd.random()
                x, y = x0 + (x1 - x0) * f, y0 + (y1 - y0) * f
                for s in (-1, 1):
                    b = a + s * (rnd.uniform(0.35, 1.1) if spruce else rnd.uniform(0.1, 0.9))
                    r = reach * PX * rnd.uniform(0.7, 1.15)
                    v = shade * rnd.uniform(0.72, 1.2)
                    card.line((x, y), (x + math.sin(b) * r, y - math.cos(b) * r), 3.6 if spruce else 2.9, 1.8, tuple(min(255, c * v) for c in green), 0.7)
    print(f"  needles cover {card.a.mean():.2f}", flush=True)
    return card.done()


def blade(card, rnd, x, h, lean, w, col, tone):
    """A grass or reed leaf from the ground up, bending over."""
    n, px, py, a = 14, x, BIG - 2.0, rnd.gauss(0, 0.10)
    bend = lean * rnd.uniform(0.4, 1.3)
    for k in range(n):
        t = k / n
        a += bend / n * (0.4 + 1.6 * t)
        qx, qy = px + math.sin(a) * h / n, py - math.cos(a) * h / n
        v = tone * (0.55 + 0.5 * t)
        card.line((px, py), (qx, qy), w * (1 - t ** 3 * 0.8), w * (1 - (t + 1 / n) ** 3 * 0.8), tuple(c * v for c in col), 0.8)
        px, py = qx, qy
    return px, py, a


def reed_card(seed, dry=False):
    rnd = random.Random(seed)
    card = Card()
    for i in range(95):
        col = (150, 128, 88) if dry or rnd.random() < 0.10 else (112, 132, 82)
        blade(card, rnd, BIG * rnd.triangular(0.14, 0.86, 0.5), BIG * rnd.uniform(0.45, 0.97), rnd.gauss(0, 0.75), rnd.uniform(7, 13), col, 0.62 + 0.42 * i / 95)
        if i % 48 == 20:  # cattail heads
            x, y, a = blade(card, rnd, BIG * rnd.uniform(0.25, 0.75), BIG * rnd.uniform(0.72, 0.86), rnd.gauss(0, 0.12), 6, col, 0.8)
            card.line((x, y), (x + math.sin(a) * 120, y - math.cos(a) * 120), 19, 17, (70, 50, 36), 0.95)
            card.line((x + math.sin(a) * 120, y - math.cos(a) * 120), (x + math.sin(a) * 165, y - math.cos(a) * 165), 5, 3, (130, 112, 80))
    print(f"  reeds cover {card.a.mean():.2f}", flush=True)
    return card.done()


def herb_card(seed, leaves, size, flowers=None, dry=False):
    """Upright stems with leaves in pairs: nettle, goldenrod, bedding plants."""
    rnd = random.Random(seed)
    card = Card()
    for i in range(24 if flowers else 20):
        h = BIG * rnd.uniform(0.35, 0.9) * (0.85 if flowers else 1)
        x, y, a = BIG * rnd.triangular(0.16, 0.84, 0.5), BIG - 2.0, rnd.gauss(0, 0.16)
        col = (118, 100, 74) if dry else (96, 112, 66)
        n = 15
        for k in range(n):
            a += rnd.gauss(0, 0.05)
            qx, qy = x + math.sin(a) * h / n, y - math.cos(a) * h / n
            card.line((x, y), (qx, qy), 6, 5, tuple(c * (0.5 + 0.4 * k / n) for c in col))
            if not dry:
                for s in (-1, 1):
                    if rnd.random() < 0.9:
                        lay_leaf(card, rnd, rnd.choice(leaves), qx, qy, a + s * rnd.uniform(0.8, 1.6), size * PX * (1.25 - 0.7 * k / n) * rnd.uniform(0.7, 1.2), 0.72, 0.4, (0.5 + 0.5 * k / n) * (0.8 + 0.0125 * i))
            x, y = qx, qy
        if dry:
            for _ in range(14):
                b, r = a + rnd.gauss(0, 0.9), rnd.uniform(20, 60)
                card.line((x, y), (x + math.sin(b) * r, y - math.cos(b) * r), 4, 3, (140, 118, 86))
        elif flowers:
            c = rnd.choice(flowers)
            for _ in range(rnd.choice((1, 1, 2))):
                r = rnd.uniform(15, 23)
                px, py = x + rnd.uniform(-20, 20), y + rnd.uniform(-14, 14)
                flat = rnd.uniform(0.45, 0.95)  # seen half from the side
                for p in range(11):
                    b = p * 2 * math.pi / 11
                    card.line((px, py), (px + math.cos(b) * r, py + math.sin(b) * r * flat), 9, 8, tuple(v * rnd.uniform(0.85, 1.08) for v in c), 0.5)
                card.line((px, py - 1), (px, py + 1), 13, 13, (96, 66, 34), 0.8)
    print(f"  herbs cover {card.a.mean():.2f}", flush=True)
    return card.done()


def halve(v, w):
    s = v.shape[0] // 2
    f = lambda q: q.reshape(s, 2, s, 2, -1).mean((1, 3))
    k = f(w[..., None])
    return f(v * w[..., None]) / np.maximum(k, 1e-5), k[..., 0]


def mips(rgb, a):
    """Colour and alpha of each smaller level. Alpha is spread out again so a texel is leaf or sky, not a grey in between."""
    rng = np.random.default_rng(3)
    share = (a > 0.45).mean()
    out, soft = [], a
    while soft.shape[0] > 5:
        rgb, soft = halve(rgb, soft + 1e-4)
        n = soft.shape[0]
        rough = soft + rng.normal(0, 0.10, soft.shape) * (soft > 0.06)
        cut_at = np.quantile(rough, 1 - share)
        steep = 3.2 if n > 24 else 2.2
        out.append((rgb, np.clip((rough - cut_at) * steep + 0.45, 0, 1) * (soft > 0.03)))
    return out


def sheet(cells, name):
    top = [np.zeros((GRID * CELL, GRID * CELL, 4)), np.zeros((GRID * CELL, GRID * CELL, 3))]
    small = [mips(c[0], c[1]) for c in cells]
    sizes = [m[1].shape[0] for m in small[0]]
    tall = np.zeros((sum(sizes) * GRID, sizes[0] * GRID, 4))
    for i, (rgb, a, n, o) in enumerate(cells):
        r, c = i // GRID, i % GRID
        t = (slice(r * CELL, r * CELL + CELL), slice(c * CELL, c * CELL + CELL))
        top[0][t] = np.dstack([rgb, a * 255])
        top[1][t] = np.dstack([n * 0.5 + 0.5, o]) * 255
        y = 0
        for s, (mr, ma) in zip(sizes, small[i]):
            tall[y + r * s:y + r * s + s, c * s:c * s + s] = np.dstack([mr, ma * 255])
            y += s * GRID
    im = Image.fromarray(np.clip(top[0], 0, 255).astype(np.uint8), "RGBA")
    im.save(f"{ROOT}/textures/foliage_{name}.webp", quality=66, alpha_quality=70, method=6, exact=True)
    m = Image.fromarray(np.clip(tall, 0, 255).astype(np.uint8), "RGBA")
    m.save(f"{ROOT}/textures/foliage_{name}_m.webp", quality=72, alpha_quality=80, method=6, exact=True)
    Image.fromarray(np.clip(top[1], 0, 255).astype(np.uint8)).resize((GRID * CELL // 2,) * 2, Image.BOX).save(f"{ROOT}/textures/foliage_{name}_n.webp", quality=74, method=6)
    for q, tail in ((im, ""), (m, "_m")):
        bg = Image.new("RGBA", q.size, (150, 180, 220, 255)); bg.alpha_composite(q); bg.convert("RGB").save(f"{SRC}/prev_{name}{tail}.jpg")


def outlines():
    """For every cell the smallest hexagon found around what is painted there in any season: [u, v], u from -1 (left) to 1,
    v from 0 (foot of the stem) to 1. Drawn as full squares, almost half of the cards would be drawn for nothing."""
    alpha = np.max([np.asarray(Image.open(f"{ROOT}/textures/foliage_{n}.webp"))[..., 3] for n in ("summer", "winter")], 0) > 90
    c, out = alpha.shape[0] // GRID, []
    for i in range(GRID * GRID):
        a = ndi.binary_opening(alpha[i // GRID * c:(i // GRID + 1) * c, i % GRID * c:(i % GRID + 1) * c][::-1])
        v, u = np.nonzero(a)
        pts = np.r_[np.c_[u, v], np.c_[u + 1, v], np.c_[u, v + 1], np.c_[u + 1, v + 1]] / c
        p = pts[ConvexHull(pts).vertices]
        p = [tuple(np.clip(q + (q - p.mean(0)) * 0.015, 0, 1)) for q in p]  # the smaller mips are a little wider
        while len(p) > 6:  # drop the edge whose neighbours, run on until they meet, add least
            best = None
            for k in range(len(p)):
                a0, a1, b1, b0 = (np.array(p[(k + d) % len(p)]) for d in (-1, 0, 1, 2))
                d, e = a1 - a0, b1 - b0
                m = d[0] * e[1] - d[1] * e[0]
                if abs(m) < 1e-9: continue
                t = ((b0[0] - a0[0]) * e[1] - (b0[1] - a0[1]) * e[0]) / m
                x = a0 + d * t
                if t < 1 or (x < -1e-6).any() or (x > 1 + 1e-6).any(): continue
                size = abs((b1[0] - a1[0]) * (x[1] - a1[1]) - (b1[1] - a1[1]) * (x[0] - a1[0]))
                if best is None or size < best[0]: best = (size, k, tuple(x))
            if best is None:  # nothing can be run on inside the cell: give up the bluntest corner's point
                break
            k = best[1]; j = (k + 1) % len(p)
            p[k] = best[2]; del p[j]
        out.append([[round(x * 2 - 1, 3), round(y, 3)] for x, y in p])
    json.dump(out, open(f"{ROOT}/foliage_cards.json", "w"), separators=(",", ":"))


def bark():
    """One furrowed grey bark for every tree; foliage.js tints it."""
    p = f"{SRC}/Bark007/Bark007_1K-JPG_"
    c = np.asarray(Image.open(p + "Color.jpg").convert("RGB")).astype(float)
    ao = np.asarray(Image.open(p + "AmbientOcclusion.jpg").convert("L")).astype(float)[..., None] / 255
    d = np.asarray(Image.open(p + "Displacement.jpg").convert("L")).astype(float)
    d = np.clip((d - ndi.gaussian_filter(d, 60)) / 40 + 0.6, 0.25, 1.2)[..., None]
    luma = c.mean(2, keepdims=True)
    c = (luma + (c - luma) * 0.6) * (0.35 + 0.65 * ao) * (0.55 + 0.45 * d)
    c *= 132 / c.mean()
    Image.fromarray(np.clip(c, 0, 255).astype(np.uint8)).save(f"{ROOT}/textures/foliage_bark.jpg", quality=80)
    Image.open(p + "NormalGL.jpg").convert("RGB").resize((768, 768), Image.LANCZOS).save(f"{ROOT}/textures/foliage_bark_n.jpg", quality=80)


if __name__ == "__main__":
    elm, oak, maple, linden, locust = (cut(n) for n in ("LeafSet014", "LeafSet016", "LeafSet010", "LeafSet024", "LeafSet002"))
    blooms = [(226, 178, 40), (214, 150, 32), (150, 40, 52), (236, 232, 222), (150, 96, 168)]
    L, T, N = leaf_card, twig_card, needle_card
    summer = [
        (L, (elm, 1, 0.050, 0.0155), {}), (L, (elm, 21, 0.048, 0.015), dict(side=16, spread=0.95, curl=0.1)),
        (L, (oak, 2, 0.062, 0.021), dict(curl=0.12)), (L, (maple, 3, 0.056, 0.020), {}),
        (L, (linden, 4, 0.046, 0.0165), {}), (L, (locust, 5, 0.062, 0.021), dict(hang=0.8, side=16)),
        (L, (linden, 6, 0.050, 0.0185), dict(hang=0.9, curl=0.1)), (L, (linden, 8, 0.034, 0.0125), dict(side=16)),
        (N, (6, True), {}), (N, (7, False), {}),
        (L, (elm, 10, 0.075, 0.015), dict(wide=0.34, hang=0.7, side=14, sub=8, spread=0.8)), (L, (linden, 11, 0.024, 0.0068), dict(side=17, sub=10, spread=0.95)),
        (reed_card, (12,), {}), (herb_card, (13, linden, 0.085), {}), (herb_card, (14, linden, 0.050, blooms), {}), (L, (oak, 22, 0.058, 0.020), dict(side=14, spread=1.05, curl=0.14))]
    red = (110, 88, 78)
    winter = [
        (T, (1,), {}), (T, (21,), dict(side=16, spread=0.95)), (T, (2,), {}), (T, (3,), {}), (T, (4,), {}), (T, (5,), dict(side=16)), (T, (6,), {}), (T, (8,), dict(col=red, side=16)),
        None, None, (T, (10,), dict(col=(136, 98, 66), side=14, sub=8, spread=0.8)), None, (reed_card, (12, True), {}), (herb_card, (13, linden, 0.08), dict(dry=True)), (herb_card, (14, linden, 0.05), dict(dry=True)), (T, (22,), dict(side=14, spread=1.05))]
    with Pool(5) as pool:
        go = lambda jobs: [j and pool.apply_async(j[0], j[1], j[2]) for j in jobs]
        s, w = go(summer), go(winter)
        s = [j.get() for j in s]
        w = [j.get() if j else s[i] for i, j in enumerate(w)]
    sheet(s, "summer")
    sheet(w, "winter")
    outlines()
    bark()
