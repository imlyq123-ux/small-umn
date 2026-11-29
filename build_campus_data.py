import json
import math
import re

with open("/home/alan/d8/osm_raw.json") as f:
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

            roads_out.append({
                "name": name,
                "category": category,
                "bridge": is_bridge,
                "maxHalfWidth": round(max(1.2, min(default_max_half, min_clear - 0.35)), 2),
                "points": s_pts
            })

# Trees from OSM (filtered so no tree ever spawns inside a building)
trees_out = []
for e in elements:
    if e["type"] == "node" and e.get("tags", {}).get("natural") == "tree":
        x, z = latlon_to_xz(e["lat"], e["lon"])
        if MIN_X <= x <= MAX_X and MIN_Z <= z <= MAX_Z:
            if not point_inside_any_ground_building(x, z):
                trees_out.append([x, z])

print(f"OSM explicit tree nodes: {len(trees_out)}")

# Remove temp _bbox key from buildings_out before serializing
for b in buildings_out:
    b.pop("_bbox", None)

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

# Build road graph for transit & traffic routes
graph = defaultdict(list)
nodes_set = set()
for r in roads_out:
    if r["category"] in ("major", "street", "service"):
        pts = r["points"]
        for i in range(len(pts) - 1):
            u = (pts[i][0], pts[i][1])
            v = (pts[i+1][0], pts[i+1][1])
            dist = math.hypot(v[0] - u[0], v[1] - u[1])
            if dist > 0:
                weight = dist * (1.0 if r["category"] == "major" else 1.15 if r["category"] == "street" else 2.6)
                graph[u].append((v, weight))
                graph[v].append((u, weight))
                nodes_set.add(u)
                nodes_set.add(v)

def nearest_node(target):
    tx, tz = target
    best = None
    best_d = 1e9
    for (nx, nz) in nodes_set:
        dist = math.hypot(nx - tx, nz - tz)
        if dist < best_d:
            best_d = dist
            best = (nx, nz)
    return best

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
        for v, w in graph[u]:
            nd = d_curr + w
            if nd < dist.get(v, 1e18):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(pq, (nd, v))
    if t not in prev and s != t:
        return [list(s), list(t)]
    path = []
    curr = t
    while curr != s:
        path.append(list(curr))
        curr = prev[curr]
    path.append(list(s))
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
    return full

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
    {
        "id": "bus_121",
        "name": "Route 121 Campus Connector",
        "type": "campus_bus",
        "color": "#7a0019",
        "accent": "#ffcc33",
        "points": build_route([
            [-1080, 350], [-850, 260], [-380, 145], [-180, 130],
            [120, 125], [400, 110], [460, -80], [802.9, -123.1], [974.9, -29.3], [1400, 200]
        ])
    },
    {
        "id": "bus_122",
        "name": "Route 122 University Ave Circulator",
        "type": "campus_bus",
        "color": "#8b0023",
        "accent": "#ffcc33",
        "points": build_route([
            [-880, 440], [-850, 260], [-380, 145], [-250, -80],
            [-120, -320], [280, -120], [520, 10], [250, -280],
            [-220, -490], [-400, -380]
        ])
    },
    {
        "id": "bus_123",
        "name": "Route 123 4th St & Superblock Circulator",
        "type": "campus_bus",
        "color": "#9e0b22",
        "accent": "#ffcc33",
        "points": build_route([
            [-450, -520], [-180, -480], [320, -200], [680, -90],
            [400, 110], [220, 270], [-40, 270], [-180, 130]
        ])
    },
    {
        "id": "traffic_uni_ave",
        "name": "University Ave SE Corridor",
        "type": "traffic",
        "points": build_route([[-450, -420], [-120, -320], [350, -90], [950, 180]])
    },
    {
        "id": "traffic_4th_st",
        "name": "4th Street SE & 10th Ave Bridge",
        "type": "traffic",
        "points": build_route([[850, 80], [320, -200], [-180, -480], [-480, -540], [-880, -220]])
    },
    {
        "id": "traffic_cedar_wb",
        "name": "West Bank Cedar & 19th Ave",
        "type": "traffic",
        "points": build_route([[-1050, 850], [-1020, 350], [-850, 260], [-860, -100]])
    },
    {
        "id": "traffic_river_pkwy",
        "name": "East River Parkway",
        "type": "traffic",
        "points": build_route([[-450, -120], [-380, 145], [-240, 290], [50, 480], [180, 880]])
    },
    {
        "id": "traffic_oak_15th",
        "name": "Oak St & 15th Ave SE",
        "type": "traffic",
        "points": build_route([[-150, -680], [-120, -320], [-160, 110], [220, 270], [400, 110], [460, -280]])
    }
]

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

with open("/home/alan/d8/campus_data.json", "w") as f:
    json.dump(output_data, f, separators=(",", ":"))

import os
print(f"Saved /home/alan/d8/campus_data.json ({os.path.getsize('/home/alan/d8/campus_data.json') / 1024:.1f} KB)")
