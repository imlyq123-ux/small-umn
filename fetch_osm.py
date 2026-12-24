import os
import urllib.request
import urllib.parse
import json

# Bounding box for UMN Twin Cities Minneapolis Campus
# Covers West Bank, Mississippi River & Bridges, East Bank (Northrop, Knoll, Health Sciences, Superblock), Dinkytown, Stadium Village (Huntington Bank Stadium, Williams Arena, Mariucci)
# South: 44.9660, West: -93.2490, North: 44.9850, East: -93.2140
bbox = "44.9660,-93.2490,44.9850,-93.2140"

overpass_query = f"""
[out:json][timeout:60];
(
  way["building"]({bbox});
  relation["building"]({bbox});
  way["highway"]({bbox});
  way["railway"="light_rail"]({bbox});
  way["waterway"]({bbox});
  way["natural"="water"]({bbox});
  relation["natural"="water"]({bbox});
  way["leisure"~"park|pitch|stadium|garden|playground"]({bbox});
  way["landuse"~"grass|recreation_ground|meadow|forest"]({bbox});
  way["amenity"="parking"]({bbox});
  node["natural"="tree"]({bbox});
);
out body;
>;
out skel qt;
"""

url = "https://overpass-api.de/api/interpreter"
data = urllib.parse.urlencode({"data": overpass_query}).encode("utf-8")
req = urllib.request.Request(url, data=data, headers={"User-Agent": "SmallUMN-IsometricMap/1.0"})

print("Fetching from Overpass API...")
with urllib.request.urlopen(req, timeout=90) as resp:
    raw = resp.read().decode("utf-8")
    parsed = json.loads(raw)
    print(f"Fetched {len(parsed.get('elements', []))} elements!")
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "osm_raw.json"), "w") as f:
        f.write(raw)
print("Saved osm_raw.json")


# Street furniture, artworks, bridges and stairs for build_props.py and build_bridges.py. Three small
# queries, because one large one times out.
import time

DETAIL = {
    "art": 'nwr["tourism"="artwork"]({b});nwr["historic"]({b});nwr["man_made"]({b});nwr["amenity"~"fountain|clock"]({b});',
    "furn": 'node["highway"~"street_lamp|traffic_signals|stop|bus_stop|crossing|give_way"]({b});'
            'nwr["amenity"~"bench|waste_basket|bicycle_parking|shelter|bicycle_rental|post_box"]({b});node["entrance"]({b});'
            'node["emergency"="fire_hydrant"]({b});node["power"]({b});nwr["barrier"]({b});',
    "bridge": 'way["bridge"]({b});nwr["building:part"]({b});nwr["railway"]({b});nwr["natural"="cliff"]({b});'
              'way["building"~"bridge|roof"]({b});way["highway"="steps"]({b});way["highway"="corridor"]({b});'
              'way["tunnel"]({b});way["man_made"="bridge"]({b});',
}
cache = os.path.join(os.path.dirname(os.path.abspath(__file__)), "osm_cache")
os.makedirs(cache, exist_ok=True)
for name, parts in DETAIL.items():
    q = f"[out:json][timeout:60];({parts.replace('{b}', bbox)});out body;>;out skel qt;"
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, data=urllib.parse.urlencode({"data": q}).encode("utf-8"),
                                         headers={"User-Agent": "SmallUMN-IsometricMap/1.0"})
            body = urllib.request.urlopen(req, timeout=90).read()
            break
        except Exception as error:
            print(name, "retrying after", error)
            time.sleep(10 * (attempt + 1))
    else:
        raise SystemExit(f"Could not fetch {name}")
    with open(os.path.join(cache, f"{name}.json"), "wb") as f:
        f.write(body)
    print(f"Saved osm_cache/{name}.json")
