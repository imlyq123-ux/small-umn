"""Download USGS 3DEP LiDAR and NAIP imagery (both public domain) for campus and
rasterise them at 0.5 m into lidar_cache/. Needs: numpy scipy pillow laspy[lazrs]
"""
import io, json, math, os, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

import laspy
import numpy as np
from PIL import Image
from scipy import ndimage as nd

CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lidar_cache")
EPT = "https://s3-us-west-2.amazonaws.com/usgs-lidar-public/MN_CentralMissRiver_4_B22/"
NAIP = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage?"
CLAT, CLON = 44.9748, -93.2325          # same local frame as build_campus_data.py
MLAT, MLON = 111132.0, 111319.5 * math.cos(math.radians(CLAT))
X0, Z0, W, H, RES = -1360, -1090, 5700, 4360, 0.5
X1, Z1 = X0 + W * RES, Z0 + H * RES
MAX_DEPTH = 10                          # about 8 points per square metre
R = 6378137.0


def merc(x, z):
    lat, lon = CLAT - z / MLAT, CLON + x / MLON
    return math.radians(lon) * R, R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def get(url, tries=8, timeout=60):
    for i in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                return r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(1 + i)


def fetch_points():
    b = json.loads(get(EPT + "ept.json"))["bounds"]
    size = b[3] - b[0]
    (mx0, my0), (mx1, my1) = merc(X0, Z1), merc(X1, Z0)

    def overlaps(k):
        s = size / 2 ** k[0]
        x, y = b[0] + k[1] * s, b[1] + k[2] * s
        return x < mx1 and x + s > mx0 and y < my1 and y + s > my0

    def load(k):
        las = laspy.read(io.BytesIO(get(EPT + "ept-data/%d-%d-%d-%d.laz" % k)))
        x, y = np.asarray(las.x), np.asarray(las.y)
        m = (x > mx0) & (x < mx1) & (y > my0) & (y < my1)
        lon = np.degrees(x[m] / R)
        lat = np.degrees(2 * np.arctan(np.exp(y[m] / R)) - math.pi / 2)
        return (np.stack([(lon - CLON) * MLON, -(lat - CLAT) * MLAT, np.asarray(las.z)[m]], 1).astype("f4"),
                np.asarray(las.classification)[m].astype("u1"))

    nodes, front = [], [(0, 0, 0, 0)]
    with ThreadPoolExecutor(24) as ex:
        while front:
            pages, front = front, []
            for page in ex.map(lambda k: json.loads(get(EPT + "ept-hierarchy/%d-%d-%d-%d.json" % k)), pages):
                for key, count in page.items():
                    k = tuple(map(int, key.split("-")))
                    if k[0] <= MAX_DEPTH and overlaps(k) and count:
                        (front if count == -1 else nodes).append(k)
        parts = list(ex.map(load, nodes))
    return np.concatenate([p[0] for p in parts]), np.concatenate([p[1] for p in parts])


def raster(p, highest):
    i = ((p[:, 1] - Z0) / RES).astype(int).clip(0, H - 1) * W + ((p[:, 0] - X0) / RES).astype(int).clip(0, W - 1)
    order = np.argsort(p[:, 2] if highest else -p[:, 2], kind="stable")
    g = np.full(W * H, np.nan, "f4")
    g[i[order]] = p[order, 2]           # last write wins
    return g.reshape(H, W)


def terrain_grids(p, c):
    """1 m grids for build_terrain.py: bare earth, bridge decks and water level."""
    w, h = W // 2, H // 2

    def cells(kind, op):
        q = p[c == kind]
        i = (q[:, 1] - Z0).astype(int).clip(0, h - 1) * w + (q[:, 0] - X0).astype(int).clip(0, w - 1)
        g = np.full(w * h, np.nan, "f4")
        order = np.lexsort((q[:, 2], i))
        i, z = i[order], q[order, 2]
        start = np.flatnonzero(np.diff(i, prepend=-1))
        count = np.diff(np.append(start, len(i)))
        g[i[start]] = z[start + (count // 2 if op == "median" else count - 1)]
        return g.reshape(h, w)

    np.savez(os.path.join(CACHE, "terrain.npz"), earth=cells(2, "median"), deck=cells(17, "max"), water=cells(9, "median"))


def fetch_imagery():
    # Web Mercator keeps pixels square; a lat/lon box gets padded and shifts the image.
    def tile(t):
        x, z = X0 + t[0] * 570, Z0 + t[1] * 545
        (a, b), (c, d) = merc(x, z + 545), merc(x + 570, z)
        q = urllib.parse.urlencode({"bbox": f"{a},{b},{c},{d}", "bboxSR": 3857, "imageSR": 3857,
                                    "size": "1140,1090", "format": "png", "f": "image", "bandIds": "0,1,2"})
        return t, Image.open(io.BytesIO(get(NAIP + q, timeout=40))).convert("RGB")

    im = Image.new("RGB", (W, H))
    with ThreadPoolExecutor(5) as ex:
        for (i, j), t in ex.map(tile, [(i, j) for i in range(5) for j in range(4)]):
            im.paste(t, (i * 1140, j * 1090))
    im.save(os.path.join(CACHE, "naip.png"), compress_level=1)


if __name__ == "__main__":
    os.makedirs(CACHE, exist_ok=True)
    p, c = fetch_points()
    print(f"{len(p):,} LiDAR points")
    ground = raster(p[c == 2], False)
    i = nd.distance_transform_edt(np.isnan(ground), return_distances=False, return_indices=True)
    ground = nd.minimum_filter(ground[tuple(i)], 5)[::4, ::4]
    ground = nd.zoom(nd.gaussian_filter(ground, 2), 4, order=1)[:H, :W]
    np.savez(os.path.join(CACHE, "grids.npz"), ground=ground.astype("f4"),
             top=raster(p[(c == 1) | (c == 2) | (c == 17)], True),
             low=raster(p[c == 1], False))   # lowest non-ground return sees roofs through branches
    np.save(os.path.join(CACHE, "ground.npy"), p[c == 2])   # build_streets.py finds the kerbs in these
    terrain_grids(p, c)
    fetch_imagery()
