import json
import math
import os
import re

ROOT = os.path.dirname(os.path.abspath(__file__))
with open(ROOT + "/osm_raw.json") as f:
    raw = json.load(f)

elements = raw["elements"]
nodes = {e["id"]: (e["lat"], e["lon"]) for e in elements if e["type"] == "node"}
ways = {e["id"]: e for e in elements if e["type"] == "way"}
relations = [e for e in elements if e["type"] == "relation"]

CENTER_LAT = 44.9748
CENTER_LON = -93.2325
COS_LAT = math.cos(math.radians(CENTER_LAT))
METERS_PER_DEG_LAT = 111132.0
METERS_PER_DEG_LON = 111319.5 * COS_LAT

# Bounding box in meters around Northrop/Washington Ave
MIN_X, MAX_X = -1350.0, 1480.0
MIN_Z, MAX_Z = -1080.0, 1080.0

def latlon_to_xz(lat, lon):
    x = (lon - CENTER_LON) * METERS_PER_DEG_LON
    z = -(lat - CENTER_LAT) * METERS_PER_DEG_LAT
    return round(x, 1), round(z, 1)

def get_way_coords(way_id):
    w = ways.get(way_id)
    if not w:
        return []
    coords = []
    for nid in w.get("nodes", []):
        if nid in nodes:
            pt = latlon_to_xz(*nodes[nid])
            if not coords or coords[-1] != pt:
                coords.append(pt)
    return coords

def stitch_ways(way_ids):
    segments = []
    for wid in way_ids:
        pts = get_way_coords(wid)
        if len(pts) >= 2:
            segments.append(pts)
    if not segments:
        return []
    rings = []
    while segments:
        curr = list(segments.pop(0))
        changed = True
        while changed:
            changed = False
            for i, seg in enumerate(segments):
                if curr[-1] == seg[0]:
                    curr.extend(seg[1:])
                    segments.pop(i)
                    changed = True
                    break
                elif curr[-1] == seg[-1]:
                    curr.extend(reversed(seg[:-1]))
                    segments.pop(i)
                    changed = True
                    break
                elif curr[0] == seg[-1]:
                    curr = seg[:-1] + curr
                    segments.pop(i)
                    changed = True
                    break
                elif curr[0] == seg[0]:
                    curr = list(reversed(seg[1:])) + curr
                    segments.pop(i)
                    changed = True
                    break
        rings.append(curr)
    return rings

def clip_polygon_to_box(poly, min_x, max_x, min_z, max_z):
    # Sutherland-Hodgman polygon clipping
    def clip_edge(pts, inside_fn, intersect_fn):
        if not pts:
            return []
        out = []
        s = pts[-1]
        for e in pts:
            if inside_fn(e):
                if not inside_fn(s):
                    out.append(intersect_fn(s, e))
                out.append(e)
            elif inside_fn(s):
                out.append(intersect_fn(s, e))
            s = e
        return out

    pts = list(poly)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]

    # Left: x >= min_x
    pts = clip_edge(pts, lambda p: p[0] >= min_x,
                    lambda s, e: (min_x, round(s[1] + (e[1] - s[1]) * (min_x - s[0]) / (e[0] - s[0] or 1e-9), 1)))
    # Right: x <= max_x
    pts = clip_edge(pts, lambda p: p[0] <= max_x,
                    lambda s, e: (max_x, round(s[1] + (e[1] - s[1]) * (max_x - s[0]) / (e[0] - s[0] or 1e-9), 1)))
    # Top: z >= min_z
    pts = clip_edge(pts, lambda p: p[1] >= min_z,
                    lambda s, e: (round(s[0] + (e[0] - s[0]) * (min_z - s[1]) / (e[1] - s[1] or 1e-9), 1), min_z))
    # Bottom: z <= max_z
    pts = clip_edge(pts, lambda p: p[1] <= max_z,
                    lambda s, e: (round(s[0] + (e[0] - s[0]) * (max_z - s[1]) / (e[1] - s[1] or 1e-9), 1), max_z))
    return pts

def poly_area_and_centroid(pts):
    if len(pts) < 3:
        return 0.0, (0.0, 0.0)
    area = 0.0
    cx = 0.0
    cz = 0.0
    n = len(pts)
    for i in range(n):
        x0, z0 = pts[i]
        x1, z1 = pts[(i + 1) % n]
        cross = x0 * z1 - x1 * z0
        area += cross
        cx += (x0 + x1) * cross
        cz += (z0 + z1) * cross
    area *= 0.5
    if abs(area) < 1e-5:
        avg_x = sum(p[0] for p in pts) / n
        avg_z = sum(p[1] for p in pts) / n
        return 0.0, (round(avg_x, 1), round(avg_z, 1))
    cx /= (6.0 * area)
    cz /= (6.0 * area)
    return abs(area), (round(cx, 1), round(cz, 1))

def pt_in_ring(x, z, ring):
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if ((zi > z) != (zj > z)) and (x < (xj - xi) * (z - zi) / (zj - zi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside

def dist_to_ring_edges(x, z, ring):
    best = 1e9
    n = len(ring)
    for i in range(n):
        ax, az = ring[i]
        bx, bz = ring[(i + 1) % n]
        dx, dz = bx - ax, bz - az
        l2 = dx * dx + dz * dz or 1e-9
        t = max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz) / l2))
        d = math.hypot(x - (ax + t * dx), z - (az + t * dz))
        if d < best:
            best = d
    return best

def find_interior_pole(outer_ring, holes):
    # Pole of inaccessibility: finds the point strictly inside outer_ring (and outside all holes)
    # that maximizes clearance from all walls, along with its maximum inscribed radius.
    min_x = min(p[0] for p in outer_ring)
    max_x = max(p[0] for p in outer_ring)
    min_z = min(p[1] for p in outer_ring)
    max_z = max(p[1] for p in outer_ring)

    best_pt = None
    best_clear = -1.0

    # First check the geometric centroid
    _, (cx, cz) = poly_area_and_centroid(outer_ring)
    if pt_in_ring(cx, cz, outer_ring) and not any(pt_in_ring(cx, cz, h) for h in holes):
        c = dist_to_ring_edges(cx, cz, outer_ring)
        for h in holes:
            c = min(c, dist_to_ring_edges(cx, cz, h))
        best_pt = [cx, cz]
        best_clear = c

    # Sample a 9x9 grid over the polygon bounding box to find the deepest interior point (essential for U/L/C/courtyard buildings)
    steps = 10
    for ix in range(1, steps):
        px = min_x + (max_x - min_x) * (ix / steps)
        for iz in range(1, steps):
            pz = min_z + (max_z - min_z) * (iz / steps)
            if not pt_in_ring(px, pz, outer_ring):
                continue
            if any(pt_in_ring(px, pz, h) for h in holes):
                continue
            c = dist_to_ring_edges(px, pz, outer_ring)
            for h in holes:
                c = min(c, dist_to_ring_edges(px, pz, h))
            if c > best_clear:
                best_clear = c
                best_pt = [round(px, 1), round(pz, 1)]

    if best_pt is None:
        # Fallback to midpoint of longest edge nudged inward
        best_pt = [cx, cz]
        best_clear = 0.0

    return best_pt, round(max(0.0, best_clear), 2)

# Curated architectural overrides & rich UMN campus lore for key landmarks
LANDMARK_METADATA = {
    "Northrop": {
        "height": 26, "levels": 5, "style": "classical_mall", "roof": "columned_crown",
        "district": "Northrop Mall", "year": "1929",
        "department": "Performances, Lectures & Ceremonies",
        "description": "The neoclassical crown jewel of Northrop Mall, designed by Cass Gilbert's master plan. Home to historic concerts, convocations, and a 4,000-pipe Aeolian-Skinner organ.",
        "is_landmark": True
    },
    "Walter Library": {
        "height": 24, "levels": 5, "style": "classical_mall", "roof": "flat_cornice",
        "district": "Northrop Mall", "year": "1924",
        "department": "Science & Engineering Library / Smart Learning Commons",
        "description": "Named after University Librarian Frank Keller Walter, featuring grand limestone colonnades, the Great Hall reading room, and the Toaster Innovation Hub.",
        "is_landmark": True
    },
    "Coffman Memorial Union": {
        "height": 25, "levels": 6, "style": "classical_mall", "roof": "stepped",
        "district": "East Bank Riverfront", "year": "1940",
        "department": "Student Union & Campus Life",
        "description": "Anchoring the south end of Northrop Mall overlooking the Mississippi River, Coffman Union is the vibrant student center of the Twin Cities campus.",
        "is_landmark": True
    },
    "Weisman Art Museum": {
        "height": 22, "levels": 4, "style": "weisman_silver", "roof": "sculptural",
        "district": "East Bank Riverfront", "year": "1993",
        "department": "Frederick R. Weisman Art Museum",
        "description": "Designed by renowned architect Frank Gehry, its iconic brushed stainless-steel curves shimmer above the Mississippi River cliffs along the Washington Avenue Bridge.",
        "is_landmark": True
    },
    "Huntington Bank Stadium": {
        "height": 34, "levels": 6, "style": "stadium_maroon", "roof": "stadium_bowl",
        "district": "Stadium Village", "year": "2009",
        "department": "Gopher Football Athletics",
        "description": "A 50,805-seat open-air horseshoe stadium where the Minnesota Golden Gophers play Big Ten football. Built to showcase panoramic views of the Minneapolis skyline.",
        "is_landmark": True
    },
    "Williams Arena": {
        "height": 26, "levels": 5, "style": "athletics_brick", "roof": "arched_barn",
        "district": "Stadium Village", "year": "1928",
        "department": "Gopher Basketball & Maturi Pavilion",
        "description": "Affectionately known as 'The Barn', featuring its famous raised court floor and historic arched steel roof trusses.",
        "is_landmark": True
    },
    "3M Arena": {
        "height": 23, "levels": 4, "style": "athletics_brick", "roof": "arched_arena",
        "district": "Stadium Village", "year": "1993",
        "department": "Gopher Men's Ice Hockey (3M Arena at Mariucci)",
        "description": "Named after legendary godfather of Minnesota hockey John Mariucci, hosting Olympic-sized ice and Championship banners.",
        "is_landmark": True
    },
    "Pillsbury Hall": {
        "height": 21, "levels": 4, "style": "historic_knoll", "roof": "gabled_tower",
        "district": "Historic Knoll District", "year": "1889",
        "department": "Department of English & Creative Writing",
        "description": "One of the oldest standing buildings on campus, crafted in Richardsonian Romanesque style with distinctive red sandstone and limestone.",
        "is_landmark": True
    },
    "Armory": {
        "height": 22, "levels": 4, "style": "historic_castle", "roof": "battlement",
        "district": "Historic Knoll District", "year": "1896",
        "department": "ROTC & Military Science",
        "description": "A Norman castle-inspired fortress on Church Street that once hosted campus commencements, basketball games, and theatrical productions.",
        "is_landmark": True
    },
    "O. Meredith Wilson Library": {
        "height": 24, "levels": 6, "style": "brutalist_brick", "roof": "flat",
        "district": "West Bank", "year": "1968",
        "department": "Humanities & Social Sciences Library",
        "description": "The flagship library on the West Bank campus, housing the John R. Borchert Map Library and extensive East Asian and special collections.",
        "is_landmark": True
    },
    "Rarig Center": {
        "height": 25, "levels": 5, "style": "brutalist_concrete", "roof": "sculptural",
        "district": "West Bank Arts Quarter", "year": "1972",
        "department": "Theatre Arts & Dance / Xperimental Theatre",
        "description": "A striking Brutalist performing arts complex housing four distinct theaters (Thrust, Proscenium, Arena, and Xperimental).",
        "is_landmark": True
    },
    "Carlson School of Management": {
        "height": 24, "levels": 5, "style": "modern_glass_brick", "roof": "atrium_glass",
        "district": "West Bank", "year": "1997",
        "department": "Carlson School of Management",
        "description": "Features a soaring multi-story sunlit glass atrium anchoring the West Bank business and economics plaza.",
        "is_landmark": True
    },
    "Moos Health Sciences Tower": {
        "height": 64, "levels": 17, "style": "brutalist_tower", "roof": "mechanical_penthouse",
        "district": "Health Sciences", "year": "1974",
        "department": "School of Dentistry & Academic Health Center",
        "description": "Malcolm Moos Health Sciences Tower is the tallest academic building on the East Bank, rising 17 stories above Washington Avenue.",
        "is_landmark": True
    },
    "Heller Hall": {
        "height": 44, "levels": 12, "style": "brutalist_tower", "roof": "flat",
        "district": "West Bank", "year": "1963",
        "department": "Department of Economics & Social Sciences",
        "description": "Part of the iconic West Bank high-rise trio alongside Blegen Hall and Social Sciences overlooking the West Bank Plaza.",
        "is_landmark": True
    },
    "Kenneth H Keller Hall": {
        "height": 22, "levels": 6, "style": "keller_brick", "roof": "atrium_skylight",
        "district": "Science & Engineering", "year": "1986",
        "department": "Computer Science & Electrical Engineering",
        "description": "Heart of computing and electrical engineering along Washington Avenue and Scholar's Walk, featuring a 6-story red-brick atrium, the glass Wall of Discovery, and diagonal stepped terraces overlooking the sunken Keller–Lind courtyard.",
        "is_landmark": True
    },
    "Tate Laboratory of Physics": {
        "height": 22, "levels": 5, "style": "classical_mall", "roof": "observatory",
        "district": "Northrop Mall", "year": "1926",
        "department": "School of Physics & Astronomy",
        "description": "Historic Northrop Mall laboratory recently restored with modern quantum and astrophysics facilities and rooftop observatory domes.",
        "is_landmark": True
    },
    "McNamara Alumni Center": {
        "height": 25, "levels": 5, "style": "mcnamara_copper", "roof": "sculptural",
        "district": "Stadium Village", "year": "2000",
        "department": "UMN Alumni Association & Memorial Hall",
        "description": "Designed by Antoine Predock, featuring a striking copper-clad geode and pink granite boulders celebrating Minnesota's geological heritage.",
        "is_landmark": True
    },
    "Folwell Hall": {
        "height": 22, "levels": 4, "style": "historic_knoll", "roof": "gabled_tower",
        "district": "Historic Knoll District", "year": "1907",
        "department": "College of Liberal Arts Languages & Literature",
        "description": "An ornate Jacobean Revival landmark featuring decorative chimneys, steeply pitched roofs, and historic classrooms along University Avenue.",
        "is_landmark": True
    },
    "Ted Mann Concert Hall": {
        "height": 22, "levels": 4, "style": "modern_glass_brick", "roof": "sloped_glass",
        "district": "West Bank Arts Quarter", "year": "1993",
        "department": "School of Music & Performing Arts",
        "description": "A 1,100-seat acoustically acclaimed concert hall perched on the West Bank bluff overlooking the Mississippi River.",
        "is_landmark": True
    },
    "Walter F. Mondale Hall": {
        "height": 22, "levels": 5, "style": "westbank_brick", "roof": "stepped",
        "district": "West Bank", "year": "1978",
        "department": "University of Minnesota Law School",
        "description": "Home to the UMN Law School and one of the largest academic law libraries in the United States.",
        "is_landmark": True
    },
    "Social Sciences Building": {
        "height": 44, "levels": 12, "style": "brutalist_tower", "roof": "flat",
        "district": "West Bank", "year": "1964",
        "department": "Sociology, Political Science & Geography",
        "description": "Twelve-story modernist tower anchoring the north edge of the West Bank Plaza near the Washington Avenue Bridge.",
        "is_landmark": True
    },
    "Robert H. Bruininks Hall": {
        "height": 24, "levels": 6, "style": "modern_glass_gold", "roof": "sloped_glass",
        "district": "East Bank Riverfront", "year": "2010",
        "department": "Active Learning Center & Student Services",
        "description": "A curving glass-and-steel active-learning classroom building perched on the East Bank bluff overlooking the Washington Avenue Bridge.",
        "is_landmark": True
    },
    "3M Arena at Mariucci": {
        "height": 23, "levels": 4, "style": "athletics_brick", "roof": "arched_arena",
        "district": "Stadium Village", "year": "1993",
        "department": "Gopher Men's Ice Hockey (3M Arena at Mariucci)",
        "description": "Named after legendary godfather of Minnesota hockey John Mariucci, hosting Olympic-sized ice and Championship banners.",
        "is_landmark": True
    },
    "Mayo Memorial Building": {
        "height": 22, "levels": 5, "style": "health_modern", "roof": "tower_podium",
        "district": "Health Sciences & Superblock", "year": "1954",
        "department": "Medical School & Academic Health Center",
        "description": "Historic medical complex surrounding three landscaped courtyards, crowned by its 14-story central tower and the Mayo Auditorium.",
        "is_landmark": True
    },
    "Smith Hall": {
        "height": 21, "levels": 5, "style": "classical_mall", "roof": "flat_cornice",
        "district": "Northrop Mall", "year": "1913",
        "department": "Department of Chemistry",
        "description": "Monumental Cass Gilbert neoclassical chemistry laboratory framing the west promenade of Northrop Mall."
    },
    "Vincent Hall": {
        "height": 20, "levels": 5, "style": "classical_mall", "roof": "flat_cornice",
        "district": "Northrop Mall", "year": "1938",
        "department": "School of Mathematics"
    },
    "Johnston Hall": {
        "height": 18.5, "levels": 4, "style": "classical_mall", "roof": "flat_cornice",
        "district": "Northrop Mall", "year": "1950",
        "department": "College of Liberal Arts & Graduate School"
    },
    "Morrill Hall": {
        "height": 18.5, "levels": 4, "style": "classical_mall", "roof": "flat_cornice",
        "district": "Northrop Mall", "year": "1924",
        "department": "University Administration & President's Office"
    },
    "Ralph Rapson Hall": {
        "height": 17.5, "levels": 4, "style": "keller_brick", "roof": "flat",
        "district": "Science & Engineering", "year": "1958",
        "department": "College of Design & School of Architecture"
    },
    "Physics and Nanotechnology Building": {
        "height": 20.5, "levels": 5, "style": "keller_brick", "roof": "flat",
        "district": "Science & Engineering", "year": "2014",
        "department": "School of Physics & Astronomy / Minnesota Nano Center"
    },
    "Nicholson Hall": {
        "height": 17.0, "levels": 4, "style": "historic_knoll", "roof": "gabled",
        "district": "Historic Knoll District", "year": "1890",
        "department": "College of Liberal Arts"
    },
    "Williamson Hall": {
        "height": 4.5, "levels": 1, "style": "brutalist_concrete", "roof": "flat",
        "district": "Historic Knoll District", "year": "1975",
        "department": "One Stop Student Services & University Bookstore"
    },
    "Elmer L. Andersen Library": {
        "height": 20.0, "levels": 5, "style": "westbank_brick", "roof": "flat",
        "district": "West Bank", "year": "1999",
        "department": "Archives & Special Collections Library"
    },
    "Herbert M. Hanson Jr. Hall": {
        "height": 20.5, "levels": 5, "style": "modern_glass_brick", "roof": "flat",
        "district": "West Bank", "year": "2008",
        "department": "Carlson School of Management Undergraduate Center"
    }
}

def determine_district(cx, cz):
    if cx < -430:
        return "West Bank"
    if cz < -430 and cx < 300:
        return "Dinkytown"
    if cx > 480 and cz < 180:
        return "Stadium Village"
    if cz > 180 and cx > -200:
        return "Health Sciences & Superblock"
    # Historic Knoll is strictly north/west of Northrop Mall (cz < -200, or cx < -240 and cz < -140)
    if (-360 <= cx <= 40 and -430 <= cz <= -200) or (-360 <= cx <= -240 and -200 < cz <= -140):
        return "Historic Knoll District"
    return "Northrop Mall & Engineering"

def classify_building(tags, area, cx, cz):
    name = (tags.get("name") or tags.get("old_name") or tags.get("official_name") or "").strip()
    btype = tags.get("building", "yes")
    
    # Check if Huntington Bank Stadium multipolygon (sometimes unnamed on outer or named on relation)
    if btype == "stadium" or "Stadium" in name or (cx > 650 and -350 < cz < -50 and area > 12000):
        if not name:
            name = "Huntington Bank Stadium"
    if "Mariucci" in name:
        name = "3M Arena at Mariucci"
    if "Northrop" in name and ("Auditorium" in name or name == "Northrop"):
        name = "Northrop"
    if "Moos" in name and "Tower" in name:
        name = "Moos Health Sciences Tower"

    meta = LANDMARK_METADATA.get(name, {})

    # Determine levels and height
    levels = meta.get("levels")
    height = meta.get("height")
    
    if not height and "height" in tags:
        m = re.search(r"([\d.]+)", str(tags["height"]))
        if m:
            height = float(m.group(1))
    if not levels and "building:levels" in tags:
        m = re.search(r"(\d+)", str(tags["building:levels"]))
        if m:
            levels = int(m.group(1))

    levels_guessed = not levels
    if not levels:
        if btype == "dormitory":
            levels = 6
        elif btype == "apartments":
            levels = 5 if area > 800 else 3
        elif btype == "parking":
            levels = 6
        elif btype == "university" or "umn:BuildingNumber" in tags:
            levels = 4 if area > 900 else 3
        elif btype in ("house", "detached", "residential", "terrace"):
            levels = 2
        elif btype in ("garage", "shed", "roof"):
            levels = 1
        else:
            levels = 3 if area > 600 else 2

    if not height:
        floor_h = 4.1 if (btype == "university" or "umn:BuildingNumber" in tags) else 3.4
        height = round(levels * floor_h, 1)

    # Determine minHeight for elevated skyways, bridge buildings, and canopies so they don't block roads below
    min_height = 0.0
    is_skyway_or_canopy = (
        btype in ("bridge", "roof") or
        tags.get("bridge") == "yes" or
        tags.get("man_made") == "bridge" or
        "Skyway" in name
    )
    if is_skyway_or_canopy:
        if "min_height" in tags:
            m = re.search(r"([\d.]+)", str(tags["min_height"]))
            if m:
                min_height = float(m.group(1))
        elif "building:min_level" in tags:
            m = re.search(r"(\d+)", str(tags["building:min_level"]))
            if m:
                min_lvl = int(m.group(1))
                if min_lvl > 0:
                    min_height = round(min_lvl * 3.8, 1)
        if min_height == 0.0:
            min_height = 5.4
        if height <= min_height + 2.5:
            height = min_height + 3.8
        elif height > min_height + 5.2:
            height = round(min_height + 4.5, 1)

    district = meta.get("district") or determine_district(cx, cz)
    style = meta.get("style")
    if not style:
        if "Weisman" in name:
            style = "weisman_silver"
        elif btype == "stadium" or name == "Huntington Bank Stadium":
            style = "stadium_maroon"
        elif name in ("Williams Arena", "3M Arena at Mariucci") or "Arena" in name or "Pavilion" in name or "Rec" in name:
            style = "athletics_brick"
        elif btype == "parking" or "Ramp" in name or "Garage" in name:
            style = "parking_concrete"
        elif btype == "dormitory" or name in ("Territorial Hall", "Pioneer Hall", "Centennial Hall", "Frontier Hall", "Sanford Hall", "Comstock Hall", "Middlebrook Hall", "Yudof Hall", "17th Avenue Residence Hall", "Bailey Hall"):
            style = "dorm_brick"
        elif district in ("Northrop Mall", "Northrop Mall & Engineering") and ("umn:BuildingNumber" in tags or btype == "university"):
            style = "classical_mall"
        elif name in ("Mechanical Engineering", "Akerman Hall", "Shepherd Laboratories", "Ralph Rapson Hall", "Physics and Nanotechnology Building"):
            style = "keller_brick" if name == "Physics and Nanotechnology Building" else "classical_mall"
        elif district == "Historic Knoll District":
            style = "historic_knoll"
        elif district == "West Bank" and ("umn:BuildingNumber" in tags or btype == "university"):
            style = "westbank_brick"
        elif district == "Health Sciences & Superblock" and ("umn:BuildingNumber" in tags or btype == "university" or btype == "hospital"):
            style = "health_modern"
        elif btype in ("apartments", "commercial", "retail", "hotel"):
            style = "urban_commercial"
        elif btype in ("house", "detached", "residential"):
            style = "residential_wood"
        else:
            style = "campus_brick"

    year = meta.get("year") or tags.get("start_date") or ""
    bldg_num = tags.get("umn:BuildingNumber", "")
    addr = f"{tags.get('addr:housenumber', '')} {tags.get('addr:street', '')}".strip()
    dept = meta.get("department") or tags.get("faculty") or tags.get("operator") or (
        "University of Minnesota Building" if ("umn:BuildingNumber" in tags or btype == "university") else
        "Campus Residence Hall" if btype == "dormitory" else
        "Dinkytown / Campus Housing" if btype == "apartments" else
        "Campus Facility"
    )
    desc = meta.get("description") or ""
    roof = meta.get("roof") or tags.get("roof:shape") or ("gabled" if style in ("historic_knoll", "residential_wood") else "flat")
    is_landmark = bool(meta.get("is_landmark", False))

    return {
        "name": name,
        "height": height,
        "minHeight": min_height,
        "levels": levels,
        "levelsGuessed": levels_guessed,
        "style": style,
        "roof": roof,
        "district": district,
        "year": str(year),
        "bldgNum": str(bldg_num),
        "address": addr,
        "department": dept,
        "description": desc,
        "isLandmark": is_landmark
    }

def apply_osm_pitched_roof(info, footprint, holes, tags):
    roof = tags.get("roof:shape")
    if (roof not in ("gabled", "hipped", "pyramidal", "gambrel") or roof != info["roof"]
            or info["isLandmark"] or info["minHeight"] or holes or len(footprint) != 4):
        return

    sides = [(bx - ax, bz - az) for (ax, az), (bx, bz) in zip(footprint, footprint[1:] + footprint[:1])]
    lengths = [math.hypot(dx, dz) for dx, dz in sides]
    if min(lengths) < 2:
        return
    for i, (dx, dz) in enumerate(sides):
        j = (i + 1) % 4
        nx, nz = sides[j]
        if abs(dx * nx + dz * nz) > 0.22 * lengths[i] * lengths[j]:
            return

    width = min((lengths[0] + lengths[2]) / 2, (lengths[1] + lengths[3]) / 2)
    rise = round(min(width * 0.28, 4.8), 1)
    if "height" in tags:
        # Explicit OSM height includes the roof. Retain at least 2 m for the walls.
        info["bodyHeight"] = round(max(2, info["height"] - rise), 1)
        if info["bodyHeight"] >= info["height"]:
            del info["bodyHeight"]
            return
    else:
        info["bodyHeight"] = info["height"]
        info["height"] = round(info["height"] + rise, 1)
    info["osmPitchedRoof"] = True


# Collect buildings
buildings_out = []
used_way_ids = set()

# Process building relations first
for r in relations:
    t = r.get("tags", {})
    if "building" in t:
        outers = [m["ref"] for m in r["members"] if m["role"] == "outer" and m["type"] == "way"]
        inners = [m["ref"] for m in r["members"] if m["role"] == "inner" and m["type"] == "way"]
        for wid in outers:
            used_way_ids.add(wid)
        outer_rings = stitch_ways(outers)
        inner_rings = stitch_ways(inners)
        for idx_r, ring in enumerate(outer_rings):
            clipped = clip_polygon_to_box(ring, MIN_X, MAX_X, MIN_Z, MAX_Z)
            if len(clipped) < 3:
                continue
            area, (cx, cz) = poly_area_and_centroid(clipped)
            if area < 15:
                continue
            info = classify_building(t, area, cx, cz)
            # Mechanical Engineering north connector wing (way_39187235) is a 2-story laboratory link to Rapson Hall
            if r["id"] == 16122796 and area < 600:
                info["height"] = 10.5
                info["levels"] = 2
            holes = [clip_polygon_to_box(ir, MIN_X, MAX_X, MIN_Z, MAX_Z) for ir in inner_rings if len(ir) >= 3]
            holes = [h for h in holes if len(h) >= 3]
            apply_osm_pitched_roof(info, clipped, holes, t)
            roof_center, roof_radius = find_interior_pole(clipped, holes)
            b_id = f"rel_{r['id']}" if idx_r == 0 else f"rel_{r['id']}_{idx_r}"
            buildings_out.append({
                "id": b_id,
                "footprint": clipped,
                "holes": holes,
                "center": [cx, cz],
                "roofCenter": roof_center,
                "roofRadius": roof_radius,
                "area": round(area, 1),
                **info
            })

# Process building ways
for wid, w in ways.items():
    if wid in used_way_ids or wid in (287798023, 197082146):
        continue
    t = w.get("tags", {})
    if "building" in t:
        # Skip purely underground garages/structures (layer < 0 or location=underground) except Williamson Hall's surface entry pavilion
        if (t.get("location") == "underground" or t.get("layer", "0").startswith("-")) and t.get("name") != "Williamson Hall":
            continue
        # Skip small floating roof canopies / solar carports / transit shelter roofs that clutter building silhouettes
        if t.get("building") == "roof" and "name" not in t:
            continue
        pts = get_way_coords(wid)
        clipped = clip_polygon_to_box(pts, MIN_X, MAX_X, MIN_Z, MAX_Z)
        if len(clipped) < 3:
            continue
        area, (cx, cz) = poly_area_and_centroid(clipped)
        if area < 12:
            continue
        info = classify_building(t, area, cx, cz)
        apply_osm_pitched_roof(info, clipped, [], t)
        roof_center, roof_radius = find_interior_pole(clipped, [])
        buildings_out.append({
            "id": f"way_{wid}",
            "footprint": clipped,
            "holes": [],
            "center": [cx, cz],
            "roofCenter": roof_center,
            "roofRadius": roof_radius,
            "area": round(area, 1),
            **info
        })

print(f"Processed {len(buildings_out)} buildings ({sum(1 for b in buildings_out if b['isLandmark'])} landmarks, {sum(1 for b in buildings_out if b['name'])} named)")

# Deduplicate / elevate nested building footprints (e.g., Mayo Meditation Space inside Mayo Memorial Building)
for i in range(len(buildings_out)):
    b1 = buildings_out[i]
    pts1 = b1["footprint"]
    b1["_bbox"] = (min(p[0] for p in pts1), max(p[0] for p in pts1), min(p[1] for p in pts1), max(p[1] for p in pts1))

def pt_in_ring(x, z, ring):
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if ((zi > z) != (zj > z)) and (x < (xj - xi) * (z - zi) / (zj - zi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside

filtered_buildings = []
for i, b1 in enumerate(buildings_out):
    cx1, cz1 = b1["center"]
    x0, x1, z0, z1 = b1["_bbox"]
    drop = False
    for j, b2 in enumerate(buildings_out):
        if i == j or b1["area"] >= b2["area"]:
            continue
        bx0, bx1, bz0, bz1 = b2["_bbox"]
        if x0 >= bx0 - 1 and x1 <= bx1 + 1 and z0 >= bz0 - 1 and z1 <= bz1 + 1:
            if pt_in_ring(cx1, cz1, b2["footprint"]):
                # Make sure it's not inside an open courtyard hole of b2
                in_hole = any(pt_in_ring(cx1, cz1, h) for h in b2.get("holes", []))
                if not in_hole:
                    # If b1 is an unnamed sub-part or lower than b2, drop it to avoid z-fighting collision
                    if not b1["name"] or b1["height"] <= b2["height"]:
                        drop = True
                        break
    if not drop:
        filtered_buildings.append(b1)

buildings_out = filtered_buildings
print(f"After nested building deduplication: {len(buildings_out)} buildings")

# Roof elevations in meters above local ground from the USGS 3DEP Central Mississippi
# River work unit 4 point cloud. Roof polygons simplify the observed elevation breaks.
lidar_building_overrides = {
    "way_255808964": {  # Northrop
        "height": 36.7,
        "bodyHeight": 14.0,
        "roofSections": [
            {"height": 16.3, "footprint": [[-240, -226], [-212, -226], [-212, -219.5], [-240, -219.5]]},
            {"height": 26.0, "ridge": 32.5, "ridgeAcross": True, "footprint": [
                [-246.4, -219.5], [-205.5, -219.5], [-205.5, -206.6], [-246.4, -206.6],
            ]},
            {"height": 29.0, "ridge": 36.7, "footprint": [
                [-248.5, -206.6], [-203.7, -206.6], [-203.7, -152.5], [-248.5, -152.5],
            ]},
            {"height": 24.5, "footprint": [[-257.7, -197], [-248.5, -197], [-248.5, -161.6], [-257.7, -161.6]]},
            {"height": 24.0, "footprint": [[-203.7, -197], [-194, -197], [-194, -161.7], [-203.7, -161.7]]},
            {"height": 21.2, "footprint": [[-243.4, -152.5], [-208.2, -152.5], [-208.2, -146.6], [-243.4, -146.6]]},
        ],
    },
    "way_23014165": {  # Walter Library
        "height": 27.8,
        "bodyHeight": 15.6,
        "roofSections": [
            {"height": 19.0, "footprint": [[-330.2, -72], [-322.5, -72], [-322.5, -33.4], [-330.1, -33.4]]},
            {"height": 18.7, "footprint": [[-299.2, -62.8], [-293.7, -62.8], [-293.7, -44.1], [-299.2, -44.1]]},
            {"height": 27.8, "base": 22.6, "footprint": [
                [-308.7, -62.3], [-300.8, -62.3], [-300.8, -43.9], [-308.7, -43.9],
            ]},
        ],
        # Cornice ledge, attic set back 3.6 m, then a tiled slope to a flat middle.
        "skirt": {"footprint": [[-322.6, -84.3], [-267, -84.6], [-266.8, -22.3], [-322, -22]],
                  "holes": [[[-300.5, -67.5], [-285.4, -67.5], [-285.4, -37.9], [-300.5, -37.9]]], "courts": False,
                  "base": 15.6, "setback": 3.6, "ledge": 15.6, "eave": 19.3, "inset": 10, "top": 22.6, "color": "#6a5b52"},
    },
    "way_30056874": {  # Coffman Memorial Union
        "height": 30.9,
        "bodyHeight": 5.8,
        "roofSections": [
            {"height": 8.8, "footprint": [[-197, 220.5], [-178.7, 220.5], [-178.5, 242.7], [-197, 242.7]]},
            {"height": 13.7, "footprint": [[-266.7, 200.4], [-182.7, 200.4], [-182.7, 215.4], [-266.7, 215.4]]},
            {"height": 13.1, "footprint": [[-241.4, 189.8], [-206.1, 189.8], [-206.1, 199.7], [-241.4, 199.7]]},
            {"height": 17.3, "footprint": [
                [-251.5, 192.6], [-197, 192.7], [-197, 242.6], [-208.7, 242.6],
                [-208.7, 222.7], [-240, 222.7], [-240, 242.6], [-253.8, 242.6],
                [-253.8, 202.1], [-251.5, 202.1],
            ]},
            {"height": 20.9, "base": 17.3, "footprint": [[-249, 199.3], [-200.6, 199.3], [-200.6, 219.2], [-249, 219.2]]},
            {"height": 24.8, "base": 20.9, "footprint": [[-247.3, 201.2], [-202.1, 201.2], [-202.1, 215.5], [-247.3, 215.5]]},
            {"height": 30.9, "base": 24.8, "footprint": [[-246.6, 204.5], [-237.1, 204.5], [-237.1, 211], [-246.6, 211]]},
            {"height": 30.9, "base": 24.8, "footprint": [[-212.7, 204.1], [-202.7, 204.1], [-202.7, 210], [-212.7, 210]]},
        ],
    },
    "way_29120161": {  # Ford Hall
        "height": 20.6,
        "bodyHeight": 16.4,
        "roofSections": [
            {"height": 20.6, "footprint": [[-180, 93.5], [-162, 93.5], [-162, 101], [-180, 101]]},
            {"height": 20.6, "footprint": [[-143, 92.5], [-127, 92.5], [-127, 100], [-143, 100]]},
        ],
    },
    "way_174392151": {  # Vincent Hall
        "height": 24.1,
        "bodyHeight": 15.8,
        "roofSections": [
            {"height": 24.1, "footprint": [
                [-177, 8], [-164.8, 8], [-164.8, 6.3], [-146.6, 6.3],
                [-146.6, 15.8], [-166.5, 15.8], [-166.5, 48.5],
                [-164.4, 48.5], [-164.4, 47.5], [-146.6, 47.5], [-146.6, 57.5],
                [-164.4, 57.5], [-164.4, 56.9], [-166.5, 56.9], [-166.5, 58], [-176.5, 58],
            ]},
        ],
    },
    "way_24039199": {  # Smith Hall
        "height": 22.8,
        "bodyHeight": 7.6,
        "roofSections": [
            {"height": 15.8, "footprint": [[-266.4, 2.6], [-266.1, 63.2], [-321.3, 63.4], [-321.5, 2.8]], "holes": [[
                [-306.8, 21.3], [-300, 21.3], [-300, 17.8], [-290.5, 17.8],
                [-290.5, 21.3], [-284.8, 21.3], [-284.8, 43.5], [-290.5, 43.5],
                [-290.5, 47.5], [-299.8, 47.5], [-299.8, 43.5], [-306.8, 43.5],
            ]]},
        ],
        "skirt": {"footprint": [[-266.4, 2.6], [-266.1, 63.2], [-321.3, 63.4], [-321.5, 2.8]], "holes": [[
                [-306.8, 21.3], [-300, 21.3], [-300, 17.8], [-290.5, 17.8],
                [-290.5, 21.3], [-284.8, 21.3], [-284.8, 43.5], [-290.5, 43.5],
                [-290.5, 47.5], [-299.8, 47.5], [-299.8, 43.5], [-306.8, 43.5],
            ]],
                  "courts": False, "base": 15.8, "setback": 3.3, "ledge": 15.8, "eave": 19.6, "inset": 9, "top": 22.6, "color": "#4d5352"},
    },
    "way_35091113": {"height": 29.0, "bodyHeight": 8.0},  # Weisman Art Museum
}
def ring_area(ring):
    return abs(sum(ax * bz - bx * az for (ax, az), (bx, bz) in zip(ring, ring[1:] + ring[:1]))) / 2

def folwell_roof():
    """Steep tiled roof with a taller cross-gabled pavilion at each end (axis 29.5 degrees)."""
    c, s = math.cos(math.radians(29.5)), math.sin(math.radians(29.5))
    def rect(u0, v0, u1, v1):
        return [[round(c * u - s * v, 2), round(s * u + c * v, 2)] for u, v in ((u0, v0), (u1, v0), (u1, v1), (u0, v1))]
    return [
        {"corners": rect(-356, -269, -290, -250.5), "kind": "gabled", "across": 0, "eave": 16.4, "peak": 22},
        {"corners": rect(-370, -269, -354.5, -250.5), "kind": "gabled", "across": 1, "eave": 17, "peak": 23.3},
        {"corners": rect(-292, -274.8, -278, -249.8), "kind": "gabled", "across": 1, "eave": 17, "peak": 23.6},
    ]

# Measured roofs for every other building (build_roofs.py). Hand-checked entries above win.
with open(ROOT + "/lidar_roofs.json") as f:
    lidar = json.load(f)

for b in buildings_out:
    measured = lidar["roofs"].get(b["id"])
    manual = lidar_building_overrides.get(b["id"])
    if manual:
        b.update({k: v for k, v in manual.items() if k != "roofSections"})
        b["roofColor"] = measured and measured["roofColor"]
        b["tiers"], b["prisms"] = [], []
        for s in manual.get("roofSections", []):
            b["tiers"].append({"height": s["height"], "base": s.get("base", b["bodyHeight"]),
                               "footprint": s["footprint"], "holes": s.get("holes", [])})
            if "ridge" in s:
                b["prisms"].append({"corners": s["footprint"], "kind": "gabled",
                                    "across": int(s.get("ridgeAcross", False) != (
                                        math.dist(*s["footprint"][:2]) < math.dist(*s["footprint"][1:3]))),
                                    "eave": s["height"], "peak": s["ridge"]})
    elif measured:
        b.pop("osmPitchedRoof", None)
        b.update(measured)
        if b["name"] == "Folwell Hall":
            b.update(bodyHeight=16.4, height=23.6, tiers=[], prisms=folwell_roof())
        elif b["name"] == "McNamara Alumni Center":
            # Copper office block read off the point cloud; buildings.js adds the granite geode.
            b["bodyHeight"] = 6.4
            b["tiers"] = [
                {"height": 17.8, "base": 6.4, "footprint": [
                    [315.2, -23.4], [324.5, -41], [328.5, -38.8], [364.9, -103.6], [384.1, -92.6],
                    [352, -40], [346, -26], [344, -7.4], [336.1, -11.8]]},
                {"height": 25, "base": 6.4, "footprint": [[379, -90], [392, -82], [378, -55], [363, -62]]},
                {"height": 21, "base": 6.4, "footprint": [
                    [387.6, -98], [390.6, -102.7], [407, -93.4], [397.9, -78.4], [384, -86]]},
            ]
    elif b.pop("osmPitchedRoof", False):
        b["prisms"] = [{"corners": b["footprint"], "kind": b["roof"], "across": int(
            math.dist(*b["footprint"][:2]) < math.dist(*b["footprint"][1:3])),
            "eave": b["bodyHeight"], "peak": b["height"]}]

    b["measured"] = bool(manual or measured)
    if b.pop("levelsGuessed") and b["measured"]:
        eave = max([b["bodyHeight"], *(t["height"] for t in b["tiers"]), *(p["eave"] for p in b["prisms"])]) if "tiers" in b else b["height"]
        b["levels"] = max(1, round(eave / (4.1 if b["bldgNum"] else 3.3)))
    tiers = b.get("tiers", [])
    if tiers:
        # Largest visible deck sets the storey height; small low boxes on top are plant rooms.
        exposed = [ring_area(t["footprint"]) - sum(ring_area(u["footprint"]) for u in tiers if u["base"] >= t["height"] - .05)
                   for t in tiers]
        tiers[exposed.index(max(exposed))]["main"] = 1
        for t in tiers:
            if (t["height"] - t["base"] < 6.5 and ring_area(t["footprint"]) < .2 * b["area"] and "main" not in t
                    and not manual and b["style"] not in ("historic_knoll", "historic_castle", "residential_wood")
                    and t["base"] > .6 * b["height"]):
                t["mechanical"] = 1
    for part in [b, *tiers, *b.get("prisms", [])]:
        for key in ("color", "roofColor", "holes"):
            if key in part and part[key] in (None, []) and part is not b:
                del part[key]

# Spatial index of ground-level buildings (minHeight == 0) to prevent roads/service/paths from colliding with buildings
CELL_SZ = 50.0
ground_bldg_grid = {}
for b in buildings_out:
    if b.get("minHeight", 0) > 0:
        continue
    bx0, bx1, bz0, bz1 = b["_bbox"]
    for cx in range(int(math.floor(bx0 / CELL_SZ)), int(math.floor(bx1 / CELL_SZ)) + 1):
        for cz in range(int(math.floor(bz0 / CELL_SZ)), int(math.floor(bz1 / CELL_SZ)) + 1):
            ground_bldg_grid.setdefault((cx, cz), []).append(b)

def point_inside_any_ground_building(x, z):
    cx = int(math.floor(x / CELL_SZ))
    cz = int(math.floor(z / CELL_SZ))
    for b in ground_bldg_grid.get((cx, cz), []):
        bx0, bx1, bz0, bz1 = b["_bbox"]
        if bx0 <= x <= bx1 and bz0 <= z <= bz1:
            if pt_in_ring(x, z, b["footprint"]):
                # Make sure it's not inside an inner courtyard hole
                in_hole = any(pt_in_ring(x, z, h) for h in b.get("holes", []))
                if not in_hole:
                    return True
    return False

def seg_clearance_to_buildings(p0, p1, max_search_dist=9.0):
    mx, mz = (p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5
    if (point_inside_any_ground_building(p0[0], p0[1]) or
        point_inside_any_ground_building(p1[0], p1[1]) or
        point_inside_any_ground_building(mx, mz)):
        return 0.0
    min_x = min(p0[0], p1[0]) - max_search_dist
    max_x = max(p0[0], p1[0]) + max_search_dist
    min_z = min(p0[1], p1[1]) - max_search_dist
    max_z = max(p0[1], p1[1]) + max_search_dist
    best = max_search_dist
    checked = set()
    dx_s, dz_s = p1[0] - p0[0], p1[1] - p0[1]
    l2_s = dx_s * dx_s + dz_s * dz_s or 1e-9

    for cx in range(int(math.floor(min_x / CELL_SZ)), int(math.floor(max_x / CELL_SZ)) + 1):
        for cz in range(int(math.floor(min_z / CELL_SZ)), int(math.floor(max_z / CELL_SZ)) + 1):
            for b in ground_bldg_grid.get((cx, cz), []):
                if b["id"] in checked:
                    continue
                checked.add(b["id"])
                bx0, bx1, bz0, bz1 = b["_bbox"]
                if max_x < bx0 or min_x > bx1 or max_z < bz0 or min_z > bz1:
                    continue
                ring = b["footprint"]
                # Distance from segment sample points to building edges
                for px, pz in (p0, p1, (mx, mz)):
                    for i in range(len(ring)):
                        ax, az = ring[i]
                        bx, bz = ring[(i + 1) % len(ring)]
                        dx, dz = bx - ax, bz - az
                        l2 = dx * dx + dz * dz or 1e-9
                        t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
                        dist = math.hypot(px - (ax + t * dx), pz - (az + t * dz))
                        if dist < best:
                            best = dist
                # Distance from building vertices to road segment
                for vx, vz in ring:
                    t = max(0.0, min(1.0, ((vx - p0[0]) * dx_s + (vz - p0[1]) * dz_s) / l2_s))
                    dist = math.hypot(vx - (p0[0] + t * dx_s), vz - (p0[1] + t * dz_s))
                    if dist < best:
                        best = dist
    return best

def split_way_outside_buildings(pts):
    # Splits a polyline into sub-polylines that do not pass inside any ground-level building
    out_lines = []
    curr = []
    for i in range(len(pts)):
        p = pts[i]
        inside = point_inside_any_ground_building(p[0], p[1])
        if inside:
            if len(curr) >= 2:
                out_lines.append(curr)
            curr = []
        else:
            if curr:
                # Also check midpoint between curr[-1] and p
                prev = curr[-1]
                if point_inside_any_ground_building((prev[0] + p[0]) * 0.5, (prev[1] + p[1]) * 0.5):
                    if len(curr) >= 2:
                        out_lines.append(curr)
                    curr = [p]
                else:
                    curr.append(p)
            else:
                curr.append(p)
    if len(curr) >= 2:
        out_lines.append(curr)
    return out_lines

# Water polygons (Mississippi River & ponds)
water_out = []
for r in relations:
    t = r.get("tags", {})
    if t.get("natural") == "water":
        outers = [m["ref"] for m in r["members"] if m["role"] == "outer" and m["type"] == "way"]
        rings = stitch_ways(outers)
        for ring in rings:
            clipped = clip_polygon_to_box(ring, MIN_X - 150, MAX_X + 150, MIN_Z - 150, MAX_Z + 150)
            if len(clipped) >= 3:
                area, _ = poly_area_and_centroid(clipped)
                if area > 100:
                    water_out.append({
                        "name": t.get("name", "Mississippi River"),
                        "polygon": clipped
                    })

print(f"Water polygons: {len(water_out)}")

# Parks, malls, athletics pitches, and paved campus courtyard plazas
greens_out = []
for wid, w in ways.items():
    t = w.get("tags", {})
    leisure = t.get("leisure", "")
    landuse = t.get("landuse", "")
    is_plaza = t.get("area") == "yes" and t.get("highway") in ("pedestrian", "footway")
    if leisure in ("park", "pitch", "garden", "playground", "track") or landuse in ("grass", "recreation_ground", "meadow", "forest") or is_plaza:
        pts = get_way_coords(wid)
        clipped = clip_polygon_to_box(pts, MIN_X, MAX_X, MIN_Z, MAX_Z)
        if len(clipped) >= 3:
            area, _ = poly_area_and_centroid(clipped)
            if 30 < area < 250000:
                gtype = "plaza" if is_plaza else "pitch" if leisure in ("pitch", "track") else "park"
                greens_out.append({
                    "name": t.get("name", ""),
                    "type": gtype,
                    "polygon": clipped
                })

print(f"Green spaces & pitches: {len(greens_out)}")

# Roads, pathways, bridges, and Green Line light rail
roads_out = []
rail_out = []
bridges_out = []
traffic_corridors = {
    "Southeast University Avenue": "university",
    "4th Street Southeast": "fourth",
    "Southeast 10th Avenue": "tenth",
    "Cedar Avenue South": "cedar",
    "19th Avenue South": "nineteenth",
    "East River Parkway": "river",
    "Southeast 15th Avenue": "fifteenth",
    "Southeast Oak Street": "oak",
}
traffic_roads = []
bus_roads = []

def tags_restrict_traffic(tags, keys=("motorcar", "motor_vehicle", "vehicle", "access")):
    for key in keys:
        if key in tags:
            return tags[key] in ("no", "private", "destination", "customers", "delivery", "permit")
    return False

def road_direction(tag):
    return {"yes": 1, "1": 1, "true": 1, "-1": -1}.get(tag, 0)

for wid, w in ways.items():
    t = w.get("tags", {})
    pts = get_way_coords(wid)
    # filter points within extended bounds
    pts = [p for p in pts if (MIN_X - 100 <= p[0] <= MAX_X + 100 and MIN_Z - 100 <= p[1] <= MAX_Z + 100)]
    if len(pts) < 2:
        continue

    is_bridge = t.get("bridge") == "yes"
    name = t.get("name", "")

    if t.get("railway") == "light_rail":
        rail_out.append({
            "name": name or "METRO Green Line",
            "bridge": is_bridge,
            "points": pts
        })
        continue

    hw = t.get("highway")
    if not hw:
        continue

    if hw in ("motorway", "motorway_link", "primary", "secondary", "secondary_link", "tertiary", "tertiary_link", "residential", "unclassified", "service", "pedestrian", "footway", "cycleway", "path"):
        # Skip area=yes polygons here (they are rendered as paved plaza polygons in greens_out, not ribbon outlines)
        if t.get("area") == "yes":
            continue
        # Skip indoor corridors or underground tunnel footways, but keep covered streets/bridges and outdoor covered breezeways (like Keller Hall SE breezeway & Vincent-Murphy arches)
        if t.get("indoor") == "yes" or t.get("tunnel") in ("yes", "building_passage"):
            continue
        if t.get("covered") == "yes" and hw in ("footway", "path", "corridor", "steps") and not is_bridge and wid not in (157974653, 174391906, 174392423, 159934679):
            continue
        if t.get("layer", "0").startswith("-") and hw in ("footway", "path", "service", "corridor"):
            continue

        category = (
            "major" if hw in ("motorway", "primary", "secondary") else
            "street" if hw in ("tertiary", "residential", "unclassified", "motorway_link", "secondary_link", "tertiary_link") else
            "service" if hw == "service" else
            "path"
        )

        # Split service roads and footpaths so they never cut inside ground-level building footprints
        sub_lines = [pts] if (is_bridge or category == "major") else split_way_outside_buildings(pts)
        for s_pts in sub_lines:
            if len(s_pts) < 2:
                continue
            if category == "path" and len(s_pts) == 2:
                dist = math.hypot(s_pts[1][0] - s_pts[0][0], s_pts[1][1] - s_pts[0][1])
                if dist < 12:
                    continue

            # Compute minimum clearance from road centerline to nearest ground building so the renderer never overlaps sidewalks into walls
            default_max_half = 8.6 if category == "major" else 5.8 if category == "street" else 2.8 if category == "service" else 1.8
            min_clear = default_max_half
            if not is_bridge:
                for i in range(len(s_pts) - 1):
                    c = seg_clearance_to_buildings(s_pts[i], s_pts[i + 1], default_max_half + 0.5)
                    if c < min_clear:
                        min_clear = c
                # If a service driveway or path is squeezed too tightly against a wall (< 1.1m), skip it unless it is an explicit breezeway path
                if category in ("service", "path") and min_clear < 1.1 and wid not in (157974653, 174391906, 174392423, 159934679):
                    continue

            road = {
                "name": name,
                "category": category,
                "bridge": is_bridge,
                "maxHalfWidth": round(max(1.2, min(default_max_half, min_clear - 0.35)), 2),
                "points": s_pts
            }
            if category != "path":
                road["way"] = wid  # build_streets.py looks up surface and marking tags
            roads_out.append(road)
            oneway_tag = t.get("oneway", "yes" if t.get("junction") == "roundabout" else "")
            one_way = road_direction(oneway_tag)
            lane_tag = t.get("lanes", "")
            lanes = int(lane_tag) if lane_tag.isdecimal() and int(lane_tag) > 0 else (
                1 if category == "service" or (one_way and category == "street") else
                4 if category == "major" else 2)
            if category != "path" and not tags_restrict_traffic(
                    t, ("bus", "psv", "motor_vehicle", "vehicle", "access")):
                bus_direction = road_direction(t.get("oneway:bus", t.get("oneway:psv", oneway_tag)))
                bus_roads.append((road, bus_direction, lanes))
            if category in ("major", "street") and (name in traffic_corridors or name == "Southeast Washington Avenue"):
                if tags_restrict_traffic(t):
                    continue
                road["lanes"] = lanes if lane_tag.isdecimal() and int(lane_tag) > 0 else (4 if category == "major" else 2)
                if one_way:
                    road["oneway"] = one_way
                elif t.get("lanes:forward", "").isdigit():
                    road["forwardLanes"] = int(t["lanes:forward"])
                if name in traffic_corridors:
                    traffic_roads.append(road)

# Trees from OSM (filtered so no tree ever spawns inside a building)
# Tree tops measured from the LiDAR canopy: [x, z, height]. OSM only maps about a tenth of them.
trees_out = lidar["trees"]
print(f"LiDAR trees: {len(trees_out)}")

import heapq
from collections import defaultdict

def stitch_polylines(segs):
    lines = [list(s["points"]) for s in segs if len(s["points"]) >= 2]
    changed = True
    while changed:
        changed = False
        for i in range(len(lines)):
            for j in range(i + 1, len(lines)):
                a, b = lines[i], lines[j]
                if a[-1] == b[0]:
                    lines[i] = a + b[1:]
                    lines.pop(j)
                    changed = True
                    break
                elif b[-1] == a[0]:
                    lines[i] = b + a[1:]
                    lines.pop(j)
                    changed = True
                    break
            if changed:
                break
    return sorted(lines, key=lambda l: len(l), reverse=True)

rail_lines = stitch_polylines(rail_out)

def road_lane_offset(road, lanes, oneway, half_vehicle):
    max_width = 16.0 if road["bridge"] else 2 * road["maxHalfWidth"]
    category = road["category"]
    if category == "major":
        width = min(12.2, min(14.6, max_width) * 0.85)
    elif category == "street":
        width = min(8.2, min(9.8, max_width) * 0.84)
    else:
        width = min(4.4, max_width)
    lanes = max(lanes, 1 if oneway else 2)
    return max(0, width / 2 - max(width / (2 * lanes), half_vehicle))


def lane_polyline(path, offsets):
    normals = []
    for a, b, offset in zip(path, path[1:], offsets):
        scale = offset / math.dist(a, b)
        normals.append((-(b[1] - a[1]) * scale, (b[0] - a[0]) * scale))
    points = []
    for i, (x, z) in enumerate(path):
        incoming = normals[max(0, i - 1)]
        outgoing = normals[min(i, len(normals) - 1)]
        points.append([round(x + (incoming[0] + outgoing[0]) / 2, 2),
                       round(z + (incoming[1] + outgoing[1]) / 2, 2)])
    return points


# Route buses along OSM ways in their allowed direction, including bus-only streets.
graph = defaultdict(dict)
for road, direction, lanes in bus_roads:
    pts = list(map(tuple, road["points"]))
    offset = road_lane_offset(road, lanes, direction, 1.4)
    factor = {"major": 1.0, "street": 1.15, "service": 2.6}[road["category"]]
    for u, v in zip(pts, pts[1:]):
        dist = math.dist(u, v)
        if not dist:
            continue
        if direction != -1:
            graph[u][v] = (dist * factor, offset)
        if direction != 1:
            graph[v][u] = (dist * factor, offset)

reverse_graph = defaultdict(list)
for u, edges in graph.items():
    for v in edges:
        reverse_graph[v].append(u)


def reachable_nodes(edges, start):
    reached = {start}
    pending = [start]
    while pending:
        for node in edges.get(pending.pop(), ()):
            if node not in reached:
                reached.add(node)
                pending.append(node)
    return reached


# Snap both trips to the connected network around Washington Avenue Bridge.
bridge_node = min(graph, key=lambda node: math.dist(node, (-785, 250)))
nodes_set = reachable_nodes(graph, bridge_node) & reachable_nodes(reverse_graph, bridge_node)

def nearest_node(target):
    return min(nodes_set, key=lambda node: (math.dist(node, target), node))

def shortest_path(start_pt, end_pt):
    s = nearest_node(start_pt)
    t = nearest_node(end_pt)
    pq = [(0.0, s)]
    dist = {s: 0.0}
    prev = {}
    while pq:
        d_curr, u = heapq.heappop(pq)
        if u == t:
            break
        if d_curr > dist.get(u, 1e18):
            continue
        for v, (w, _) in graph.get(u, {}).items():
            nd = d_curr + w
            if nd < dist.get(v, 1e18):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(pq, (nd, v))
    if t not in prev and s != t:
        raise ValueError(f"No bus route from {start_pt} to {end_pt}")
    path = []
    curr = t
    while curr != s:
        path.append(curr)
        curr = prev[curr]
    path.append(s)
    path.reverse()
    return path

def build_route(waypoints):
    full = []
    for i in range(len(waypoints) - 1):
        seg = shortest_path(waypoints[i], waypoints[i+1])
        if full:
            full.extend(seg[1:])
        else:
            full.extend(seg)
    offsets = [graph[a][b][1] for a, b in zip(full, full[1:])]
    return lane_polyline(full, offsets)


def build_traffic_routes():
    routes = []
    for name, corridor in traffic_corridors.items():
        outgoing = defaultdict(dict)
        adjacent = defaultdict(set)
        for road in traffic_roads:
            if road["name"] != name:
                continue
            oneway = road.get("oneway", 0)
            edge_offset = road_lane_offset(road, road["lanes"], oneway, 1.10)
            for a, b in zip(road["points"], road["points"][1:]):
                a, b = tuple(a), tuple(b)
                length = math.dist(a, b)
                if not length:
                    continue
                for direction, start, end in ((1, a, b), (-1, b, a)):
                    if oneway and direction != oneway:
                        continue
                    if road["bridge"]:
                        dx = -(end[1] - start[1]) * edge_offset / length
                        dz = (end[0] - start[0]) * edge_offset / length
                        lane_start, lane_end = (start[0] + dx, start[1] + dz), (end[0] + dx, end[1] + dz)
                        # The renderer uses flat bridge decks. Skip lanes that intersect a ground building.
                        if seg_clearance_to_buildings(lane_start, lane_end, 1.2) < 1.1:
                            continue
                    adjacent[start].add(end)
                    adjacent[end].add(start)
                    outgoing[start][end] = (length, edge_offset)

        incoming = {b for links in outgoing.values() for b in links}
        starts = sorted(a for a, links in adjacent.items() if len(links) == 1 or a not in incoming)
        candidates = []
        for start in starts:
            queue = [(0, start)]
            distances = {start: 0}
            previous = {}
            while queue:
                dist, a = heapq.heappop(queue)
                if dist > distances[a]:
                    continue
                for b, (length, _) in outgoing.get(a, {}).items():
                    if a in previous:
                        p = previous[a]
                        alignment = (a[0] - p[0]) * (b[0] - a[0]) + (a[1] - p[1]) * (b[1] - a[1])
                        if alignment < -0.5 * math.dist(p, a) * length:
                            continue
                    next_dist = dist + length
                    if next_dist < distances.get(b, math.inf):
                        distances[b] = next_dist
                        previous[b] = a
                        heapq.heappush(queue, (next_dist, b))
            end = max(distances, key=distances.get)
            if distances[end] < 75:
                continue
            path = [end]
            while path[-1] != start:
                path.append(previous[path[-1]])
            candidates.append((distances[end], path[::-1]))

        used_edges = set()
        for length, path in sorted(candidates, reverse=True):
            edges = list(zip(path, path[1:]))
            if any(edge in used_edges for edge in edges):
                continue
            used_edges.update(edges)
            points = lane_polyline(path, [outgoing[a][b][1] for a, b in edges])
            routes.append({
                "id": f"traffic_{corridor}_{len(routes)}",
                "name": name,
                "type": "traffic",
                "cars": max(1, round(length / 330)),
                "points": points,
            })
    return routes

transit_routes = [
    {
        "id": "green_line_eb",
        "name": "METRO Green Line (Eastbound to St. Paul)",
        "type": "light_rail",
        "color": "#3b82f6",
        "accent": "#facc15",
        "points": rail_lines[1] if len(rail_lines) > 1 else []
    },
    {
        "id": "green_line_wb",
        "name": "METRO Green Line (Westbound to Mpls)",
        "type": "light_rail",
        "color": "#3b82f6",
        "accent": "#facc15",
        "points": rail_lines[0] if len(rail_lines) > 0 else []
    },
]

# Use direction-specific waypoints where Washington Avenue has separate carriageways.
connector_east = [[460, -80], [802.9, -123.1], [974.9, -29.3], [1400, 200]]
superblock = [[-450, -520], [-180, -480], [320, -200], [680, -90], [400, 110], [220, 270], [-40, 270]]
bus_routes = [
    ("121", "Campus Connector", "#7a0019",
     [[-1080, 350], [-106.5, 134.8], [164.8, 132.9], [410.5, 132.4]] + connector_east,
     ([[-1080, 350], [-106.5, 117.2], [164.2, 115.7], [410.2, 118.8]] + connector_east)[::-1]),
    ("122", "University Ave Circulator", "#8b0023", [
        [-880, 440], [-250, -80], [-120, -320], [280, -120],
        [520, 10], [250, -280], [-220, -490], [-400, -380],
    ], None),
    ("123", "4th St & Superblock Circulator", "#9e0b22",
     superblock + [[-106.5, 117.2]], [[-106.5, 134.8]] + superblock[::-1]),
]
for number, name, color, waypoints, return_waypoints in bus_routes:
    transit_routes.append({
        "id": f"bus_{number}",
        "name": f"Route {number} {name}",
        "type": "campus_bus",
        "color": color,
        "accent": "#ffcc33",
        "points": build_route(waypoints),
        "returnPoints": build_route(return_waypoints or waypoints[::-1]),
    })

transit_routes.extend(build_traffic_routes())

# Williamson Hall is underground. Only its entry pavilion and a long glazed wedge stand above the
# plaza, so only those are solid; landmarks.js draws them and the sunken court between.
hall = next(b for b in buildings_out if b["name"] == "Williamson Hall")
aerial = lambda *pts: [[round(-215 + x / 8, 1), round(-360 + y / 8, 1)] for x, y in pts]
hall.update(footprint=aerial((452, 187), (598, 150), (622, 141), (541, 284), (499, 264), (458, 338), (475, 403), (376, 573), (337, 470), (332, 412)),
            height=3.7, bodyHeight=3.7, tiers=[], prisms=[], area=560.0, center=[-154.5, -323.0],
            roofCenter=[-160.0, -318.0], roofRadius=6.0)
buildings_out.append({**hall, "id": hall["id"] + "_1", "partOf": hall["id"], "height": 3.4, "bodyHeight": 2.5,
                      "footprint": aerial((195, 105), (163, 183), (206, 424), (290, 462)), "area": 310.0,
                      "center": [-188.0, -325.0], "roofCenter": [-188.0, -325.0], "roofRadius": 4.0})

# Doors: [x, z, kind] with kind 0 main, 1 other, 2 service. OpenStreetMap maps about 300; every other
# building gets one on the wall that best faces a street or path.
def outer_edges(b):
    ring = b["footprint"]
    ccw = sum(ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1] for i in range(len(ring))) > 0
    for i, q in enumerate(ring):
        p = ring[i - 1]
        length = math.hypot(q[0] - p[0], q[1] - p[1])
        if length > .5:
            n = ((q[1] - p[1]) / length, -(q[0] - p[0]) / length)
            yield p, q, length, n if ccw else (-n[0], -n[1])


def add_entrances():
    with open(ROOT + "/osm_cache/furn.json") as f:
        nodes = [e for e in json.load(f)["elements"] if "entrance" in e.get("tags", {})]
    solid = [b for b in buildings_out if not b["minHeight"] and "partOf" not in b]
    for e in nodes:
        x, z = (round(v, 2) for v in latlon_to_xz(e["lat"], e["lon"]))
        best = None
        for b in solid:
            if abs(b["center"][0] - x) > 200 or abs(b["center"][1] - z) > 200:
                continue
            for p, q, length, n in outer_edges(b):
                t = min(1, max(0, ((x - p[0]) * (q[0] - p[0]) + (z - p[1]) * (q[1] - p[1])) / length ** 2))
                d = math.hypot(p[0] + (q[0] - p[0]) * t - x, p[1] + (q[1] - p[1]) * t - z)
                if d < 5 and (best is None or d < best[0]):
                    best = d, b
        if best:
            tag = e["tags"]["entrance"]
            best[1].setdefault("entrances", []).append(
                [x, z, 0 if tag == "main" else 2 if tag in ("service", "emergency", "exit", "staircase") else 1])
    lanes = defaultdict(list)
    for r in roads_out:
        walk = r["category"] in ("path", "footway", "pedestrian", "steps", "service")
        pts = r["points"]
        for a, c in zip(pts, pts[1:]):
            n = max(1, int(math.hypot(c[0] - a[0], c[1] - a[1]) / 4))
            for i in range(n + 1):
                x, z = a[0] + (c[0] - a[0]) * i / n, a[1] + (c[1] - a[1]) * i / n
                lanes[int(x // 30), int(z // 30)].append((x, z, walk))
    for b in solid:
        have = b.setdefault("entrances", [])
        if have:
            if all(h[2] for h in have) and any(h[2] == 1 for h in have):
                next(h for h in have if h[2] == 1)[2] = 0
            continue
        house = b["style"] == "residential_wood" or b["area"] < 330
        options = []
        for p, q, length, n in outer_edges(b):
            if length < 2.4:
                continue
            mx, mz = (p[0] + q[0]) / 2, (p[1] + q[1]) / 2
            best = 1e9
            for i in range(int(mx // 30) - 1, int(mx // 30) + 2):
                for j in range(int(mz // 30) - 1, int(mz // 30) + 2):
                    for x, z, walk in lanes[i, j]:
                        dx, dz = x - mx, z - mz
                        d = math.hypot(dx, dz)
                        if d > .5 and (dx * n[0] + dz * n[1]) / d > .5:
                            best = min(best, d + (18 if walk and house else 0) - min(length, 14) * .6)
            if best < 1e9:
                options.append((best, round(mx, 2), round(mz, 2), n))
        options.sort()
        for best, x, z, n in options:
            if not have or (len(have) < 2 and b["area"] > 1500 and n[0] * first[0] + n[1] * first[1] < .3):
                if not have:
                    first = n
                have.append([x, z, 1 if have else 0])


add_entrances()

# Street walls and the shops on them.
from build_shops import add_fronts

add_fronts(buildings_out, roads_out)

# Remove what only this script needs.
for b in buildings_out:
    for key in ("_bbox", "roofCenter", "roofRadius"):
        b.pop(key, None)

output_data = {
    "meta": {
        "centerLat": CENTER_LAT,
        "centerLon": CENTER_LON,
        "bounds": {"minX": MIN_X, "maxX": MAX_X, "minZ": MIN_Z, "maxZ": MAX_Z}
    },
    "buildings": buildings_out,
    "water": water_out,
    "greens": greens_out,
    "roads": roads_out,
    "rail": rail_out,
    "trees": trees_out,
    "transitRoutes": transit_routes
}

from build_open import open_ground
from clear_ways import open_keller
open_keller(output_data)
open_ground(output_data)
with open(ROOT + "/campus_data.json", "w") as f:
    json.dump(output_data, f, separators=(",", ":"))

print(f"Saved campus_data.json ({os.path.getsize(ROOT + '/campus_data.json') / 1024:.1f} KB)")
