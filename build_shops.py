"""Street frontages and shops for buildings.js, added to campus_data.json by build_campus_data.py.

Every building at ground level gets
  walls   one character per footprint edge i (corner i to i+1): 's' faces a street, 'a' an alley, car
          park or path, 'r' neither, 'p' is covered by a neighbour (party wall)
  shops   [edge, metres along it, name, kind], from OpenStreetMap shop, food and office nodes
Run on its own it updates campus_data.json in place. Needs: shapely, and network access once.
"""
import json
import math
import os
import urllib.parse
import urllib.request

from shapely.geometry import LineString, Point, Polygon
from shapely.strtree import STRtree

ROOT = os.path.dirname(os.path.abspath(__file__))
CACHE = ROOT + "/osm_cache/shops.json"
LAT, LON = 44.9748, -93.2325
KX, KZ = 111319.5 * math.cos(math.radians(LAT)), 111132.0
# Buildings whose cafés and shops are indoors, behind a university or hospital front.
INDOORS = {"classical_mall", "historic_knoll", "historic_castle", "keller_brick", "westbank_brick", "health_modern", "dorm_brick",
           "brutalist_tower", "brutalist_concrete", "brutalist_brick", "modern_glass_brick", "modern_glass_gold", "parking_concrete",
           "stadium_maroon", "athletics_brick", "weisman_silver", "mcnamara_copper"}
KIND = {
    "cafe": "cafe", "bakery": "cafe", "pastry": "cafe", "tea": "cafe", "restaurant": "cafe", "fast_food": "fastfood", "food_court": "fastfood",
    "pub": "bar", "bar": "bar", "nightclub": "bar", "alcohol": "grocery", "convenience": "grocery", "tobacco": "grocery", "cannabis": "grocery",
    "pharmacy": "grocery", "chemist": "grocery", "department_store": "grocery", "clothes": "clothes", "sports": "clothes", "fabric": "clothes",
    "books": "bookshop", "video": "bookshop", "library": "bookshop", "hairdresser": "salon", "beauty": "salon", "optician": "salon", "tattoo": "salon",
}
SKIP = {"parking", "parking_entrance", "atm", "post_box", "charging_station", "car_sharing", "place_of_worship", "school", "university", "research",
        "hospital", "stadium", "garden", "swimming_pool", "boat_rental", "guide", "association", "government", "childcare", "kindergarten"}
# Built after the 2018 LiDAR flight: storeys from OpenStreetMap instead. The tower's outline is a guess.
NEW = {"way_973282093": 6, "way_1156056637": 17}


def fetch():
    if not os.path.exists(CACHE):
        box = "44.9660,-93.2490,44.9850,-93.2140"
        parts = ['nwr["shop"]', 'nwr["amenity"]["name"]', 'nwr["leisure"]["name"]["leisure"!~"park|pitch"]', 'nwr["office"]["name"]',
                 'nwr["tourism"="hotel"]', 'nwr["craft"]']
        q = "[out:json][timeout:60];(" + "".join(f"{p}({box});" for p in parts) + ");out center tags;"
        req = urllib.request.Request("https://overpass-api.de/api/interpreter", data=urllib.parse.urlencode({"data": q}).encode(),
                                     headers={"User-Agent": "map-build-script/1.0"})
        with urllib.request.urlopen(req, timeout=90) as r, open(CACHE, "wb") as f:
            f.write(r.read())
    with open(CACHE) as f:
        return json.load(f)["elements"]


def outward(ring):
    area = sum(ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1] for i in range(len(ring)))
    sign = 1 if area > 0 else -1
    for i, a in enumerate(ring):
        b = ring[(i + 1) % len(ring)]
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        yield i, a, b, length, (sign * (b[1] - a[1]) / max(length, 1e-6), -sign * (b[0] - a[0]) / max(length, 1e-6))


def add_fronts(buildings, roads):
    for b in buildings:
        if b["id"] == "way_38898382":  # the Dinkydome's glass dome is drawn by shopfronts.js, not as a flat tier
            b["tiers"] = [t for t in b["tiers"] if t["height"] < 18]
        if b["id"] == "way_125437530":  # a roof unit read as a ridge; the aerial shows a flat shop roof in the row
            b.update(tiers=[], prisms=[], height=5.4, bodyHeight=5.4)
        levels = NEW.get(b["id"])
        if not levels:
            continue
        podium = min(levels, 6)
        b.update(levels=levels, height=round(levels * 3.2 + 1, 1), bodyHeight=round(podium * 3.2 + 1, 1), tiers=[], prisms=[])
        if levels > podium:
            a, p, q, d = (b["footprint"] + b["footprint"])[:4]
            at = lambda s, t: [round(a[k] + (p[k] - a[k]) * s + (d[k] - a[k]) * t, 1) for k in (0, 1)]
            b["tiers"] = [{"footprint": [at(.06, .08), at(.44, .08), at(.44, .92), at(.06, .92)], "holes": [], "base": b["bodyHeight"],
                           "height": b["height"], "main": True, "color": "#a7a49d"}]
    solid = [b for b in buildings if not b["minHeight"] and "partOf" not in b and len(b["footprint"]) > 2]
    shapes = [Polygon(b["footprint"]).buffer(0) for b in solid]
    near = STRtree(shapes)
    lanes, kinds = [], []
    for r in roads:
        if len(r["points"]) > 1:
            lanes.append(LineString(r["points"]))
            kinds.append(r["category"])
    lane_tree = STRtree(lanes)

    for index, b in enumerate(solid):
        walls = ""
        for i, a, q, length, n in outward(b["footprint"]):
            if length < .3:
                walls += "r"
                continue
            votes = []
            for t in ((.5,) if length < 6 else (.2, .5, .8)):
                x, z = a[0] + (q[0] - a[0]) * t, a[1] + (q[1] - a[1]) * t
                probe = Point(x + n[0] * .9, z + n[1] * .9)
                if any(j != index and solid[j]["height"] > .6 * b["height"] - 1 for j in near.query(probe, "intersects")):
                    votes.append("p")
                    continue
                found = "r"
                for turn in (0, .35, -.35):
                    c, s = math.cos(turn), math.sin(turn)
                    d = (n[0] * c - n[1] * s, n[0] * s + n[1] * c)
                    ray = LineString([(x + d[0] * .3, z + d[1] * .3), (x + d[0] * 34, z + d[1] * 34)])
                    walls_hit = min((ray.project(Point(g.coords[0])) for j in near.query(ray, "intersects") if j != index
                                     for g in [shapes[j].intersection(ray)] if g.geom_type == "LineString" and not g.is_empty), default=99)
                    for j in lane_tree.query(ray, "intersects"):
                        hit = ray.project(ray.intersection(lanes[j]).centroid)
                        if hit > walls_hit:
                            continue
                        if kinds[j] in ("street", "major"):
                            if turn == 0 or hit < 26:
                                found = "s"
                        elif found == "r" and hit < 16:
                            found = "a"
                votes.append(found)
            walls += "s" if "s" in votes else max(set(votes), key=votes.count)
        b["walls"] = walls
        b.pop("shops", None)

    seen = set()
    for e in fetch():
        tags = e["tags"]
        what = tags.get("shop") or tags.get("amenity") or tags.get("leisure") or tags.get("office") or tags.get("craft") or tags.get("tourism")
        name = tags.get("name", "")
        c = e.get("center", e)
        if not name or not what or what in SKIP or "Finance" in name or "University of Minnesota" in name or tags.get("level", "0") not in ("0", "1") or ";" in name:
            continue
        x, z = (c["lon"] - LON) * KX, -(c["lat"] - LAT) * KZ
        spot = Point(x, z)
        index = near.nearest(spot)
        b = solid[index]
        if shapes[index].distance(spot) > 9 or b["style"] in INDOORS or (b["id"], name) in seen:
            continue
        best = None
        for i, a, q, length, n in outward(b["footprint"]):
            if b["walls"][i] not in "sa" or length < 3.5:
                continue
            t = min(1, max(0, ((x - a[0]) * (q[0] - a[0]) + (z - a[1]) * (q[1] - a[1])) / length ** 2))
            d = math.hypot(a[0] + (q[0] - a[0]) * t - x, a[1] + (q[1] - a[1]) * t - z) + (0 if b["walls"][i] == "s" else 14)
            # The address names the street the shop faces.
            if best is None or d < best[0]:
                best = d, i, round(t * length, 1)
        if best:
            seen.add((b["id"], name))
            b.setdefault("shops", []).append([best[1], best[2], name.split(" - ")[0], KIND.get(what, "lobby")])


    # Neighbours of shops in the same row are commercial too, though nobody has mapped what is in them.
    spots = [(b["center"], b["footprint"]) for b in solid if b.get("shops") and b["style"] in ("urban_commercial", "campus_brick")]
    rows, block = (STRtree([Polygon(f).buffer(r) for _, f in spots]) for r in (14, 55))
    for index, b in enumerate(solid):
        b.pop("front", None)
        plain = b["style"] == "urban_commercial" or (b["style"] == "campus_brick" and not b["name"] and not b["bldgNum"])
        if plain and not b.get("prisms") and b["height"] < 11.5 and "s" in b["walls"] and len(
                (block if b["style"] == "urban_commercial" else rows).query(shapes[index], "intersects")):
            b["front"] = 1


if __name__ == "__main__":
    with open(ROOT + "/campus_data.json") as f:
        data = json.load(f)
    add_fronts(data["buildings"], data["roads"])
    with open(ROOT + "/campus_data.json", "w") as f:
        json.dump(data, f, separators=(",", ":"))
    shops = [b for b in data["buildings"] if b.get("shops")]
    print(f"{sum(len(b['shops']) for b in shops)} shops in {len(shops)} buildings, "
          f"{sum(b.get('walls', '').count('s') for b in data['buildings'])} street walls")
