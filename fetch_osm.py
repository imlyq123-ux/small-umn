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
    with open("/home/alan/d8/osm_raw.json", "w") as f:
        f.write(raw)
print("Saved to /home/alan/d8/osm_raw.json")
