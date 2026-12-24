"""Keeps trunks, posts and parked cars off the middle of every mapped way (used by the build_*.py scripts)."""
import math

import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon


class Ways:
    def __init__(self, campus):
        rows = [(LineString(r["points"]), r["category"]) for r in campus["roads"] if not r["bridge"] and len(r["points"]) > 1]
        self.lines, self.kinds = [l for l, _ in rows], [k for _, k in rows]
        self.tree = STRtree(self.lines)
        self.houses = [Polygon(b["footprint"]).buffer(.3) for b in campus["buildings"] if not b.get("minHeight")]
        self.house_tree = STRtree(self.houses)

    def tight(self, x, z, path, lane):
        """The way whose middle is too close to a point: (missing metres, unit vector away from it)."""
        p, worst = Point(x, z), None
        for i in self.tree.query(p.buffer(max(path, lane + 1.8))):
            line, keep = self.lines[i], {"path": path, "service": lane}.get(self.kinds[i], lane + 1.8)
            d = line.distance(p)
            if d >= keep - 1e-6 or (worst and keep - d <= worst[0]):
                continue
            s = line.project(p)
            c, a, b = line.interpolate(s), line.interpolate(max(0, s - .5)), line.interpolate(min(line.length, s + .5))
            v = np.array([x - c.x, z - c.y]) if d > .05 else np.array([-(b.y - a.y), b.x - a.x])
            self.reach = keep
            worst = keep - d, v / max(math.hypot(*v), 1e-9)
        return worst

    def aside(self, x, z, path=1.35, lane=2.2, most=3.0, avoid=lambda x, z: False):
        """The point itself if it is clear of every way, else the nearest clear one beside it, or None.
        avoid(x, z) names places where it may not stand either."""
        first = self.tight(x, z, path, lane)
        if not first:
            return x, z
        for sign in (1, -1):
            px, pz = x, z
            for step in range(5):
                t = self.tight(px, pz, path, lane)
                if not t:
                    break
                v = t[1] * (sign if step == 0 else 1)
                go = t[0] if step or sign > 0 else 2 * self.reach - t[0]
                px, pz = px + v[0] * (go + .02), pz + v[1] * (go + .02)
            else:
                continue
            if math.hypot(px - x, pz - z) <= most and not avoid(px, pz) and not len(self.house_tree.query(Point(px, pz), "intersects")):
                return round(px, 2), round(pz, 2)
        return None

    def across(self, x, z, angle, half_length=2.3, half_width=.85):
        """Does a parked car stand across the middle of a driveway or street?"""
        c, s = math.cos(angle), math.sin(angle)
        car = Polygon([(x + c * u - s * v, z + s * u + c * v) for u, v in ((half_length, half_width), (half_length, -half_width), (-half_length, -half_width), (-half_length, half_width))])
        return any(self.kinds[i] != "path" for i in self.tree.query(car.buffer(.35), "intersects"))


# Washington Avenue under West Bank Plaza, where the aerial shows only the plaza: no planting beds there.
PLAZA_ROAD = [(-842, 236), (-781, 226), (-752, 218), (-746, 246), (-776, 257), (-842, 276)]


# The sunken garden in Keller Hall's court, read off the point cloud: a planted step at -0.35 behind the upper wall,
# the floor at -0.95 behind the lower one. Both lines run from the north-west corner to the south-east one.
KELLER_RIM = [(-17.4, 20.2), (-14.5, 24.2), (-12.8, 26), (-8, 27), (-6, 28.6), (-4.6, 31), (-4.4, 35), (-2.8, 36.2), (-.5, 37), (1.4, 38.4), (3.3, 40.4)]
KELLER_FLOOR = [(-15.9, 20.2), (-12.5, 23.6), (-7.8, 24.4), (-5.2, 25.8), (-3.6, 27.8), (-2.9, 31), (-2.9, 34.4), (-1.5, 35.2), (.6, 36.4), (2.6, 38), (4.2, 39.4)]
KELLER_WALLS = [(4.3, 40.4), (4.3, 17.2), (-17.4, 17.2)]


# The covered passage through Keller Hall, under the white fin: from the plaza by the light rail into the court, and
# on to the south door of Mechanical Engineering. OpenStreetMap way 157974653; both mouths are open in the scan.
KELLER_PATHS = [[[49.3, 111.2], [33, 110.8], [30.6, 104], [25.5, 80], [15.5, 74.5], [14.5, 65], [9.3, 59], [8.4, 54], [3, 46], [0, 42.4], [-3.2, 38.8], [-26.1, 19.2], [-43.9, .7], [-49.3, -5], [-50.4, -9.4],
                 [-52.8, -13], [-56.4, -14.6], [-58.4, -16.6]]]


def open_keller(campus):
    """The path from the light rail through Keller Hall to Mechanical Engineering (build_open.py opens the building)."""
    campus["roads"] = [r for r in campus["roads"] if r.get("way") not in (157974653, "keller")]
    campus["roads"] += [{"name": "", "category": "path", "bridge": False, "maxHalfWidth": 1.5, "points": p, "way": 157974653} for p in KELLER_PATHS]
