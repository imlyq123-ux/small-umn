# Small UMN

An interactive 3D isometric map of the **University of Minnesota Twin Cities** (Minneapolis campus), inspired by [Small SF](https://smallsf.com/) and [Isometric SF](https://isometricsf.com/).

**Live Demo:** [**https://imlyq123-ux.github.io/small-umn/**](https://imlyq123-ux.github.io/small-umn/)

## Features

- **3D Campus Architecture:** 1,270+ buildings across East Bank, West Bank, Northrop Mall, Historic Knoll, Dinkytown, and Stadium Village. Heights, stepped roofs, gables, and arena vaults are measured from LiDAR, roof colors come from aerial imagery, and façades follow each building's real materials. Includes 23 landmarks (Northrop, Keller Hall, Weisman Art Museum, Huntington Bank Stadium, Williams Arena, Coffman Union, Moos Tower, and more).
- **Real Terrain:** The Mississippi gorge, bluffs, and slopes come from LiDAR. The Washington Avenue Bridge has both of its decks; skyways, footbridges, stairs, retaining walls, and the Green Line's stations and overhead wires are modeled too.
- **Street View:** Drag the yellow walker onto the map to explore at eye level: over and under bridges, up stairs, past statues, lamps, signals, and signs, with grass, buses, trains, and people. Walls, railings, fences, trees, and water stop you. Sharing copies a link to exactly where you are standing.
- **Trees and Shrubs:** About 20,000 trees, with hedges, shrubs, and riverbank plants. Most trees stand at measured positions, heights, and crown widths. Species are guesses from size, shape, and aerial color.
- **Mapped Streets:** Merged roads with rounded curbs, lane lines, crosswalks and stop lines from OpenStreetMap, striped parking lots, and paved ground read from aerial imagery.
- **Quality Levels:** The Sky panel offers Automatic, High, Medium, and Low. Automatic starts from the graphics card's name and corrects itself from measured frame times.
- **Live Transit & River Traffic:** Animated METRO Green Line LRT trains, UMN campus shuttles (Routes 121, 122, 123), Mississippi River boats, street traffic, and clickable transit stops with 3D turntable previews.
- **Dynamic Time & Weather:** The sun follows its mid-September path over Minneapolis, with sky, haze, and shadows to match, plus night lighting, snowfall, rain, and river fog.

## Quick Start

Run a local static HTTP server from the project root:

```bash
python3 -m http.server 3000
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## Rebuilding the data

All generated files are included, so this is only needed to refresh them. Run the steps in order; `lidar_cache/`, `osm_cache/`, and `osm_raw.json` are not committed.

```bash
pip install numpy scipy shapely pillow 'laspy[lazrs]' scikit-image fast-simplification playwright
python3 fetch_osm.py            # OpenStreetMap → osm_raw.json, osm_cache/
python3 fetch_lidar.py          # USGS LiDAR + NAIP imagery → lidar_cache/
python3 build_roofs.py          # → lidar_roofs.json
python3 build_campus_data.py    # → campus_data.json
python3 build_open.py           # open ground floors from open_ground.json → campus_data.json (build_campus_data.py runs it too)
python3 build_shops.py          # shop names and fronts → campus_data.json
python3 build_terrain.py        # → terrain.bin.gz, terrain.json
python3 build_streets.py        # → street_surfaces.json
python3 pack_streets.py         # → streets.bin.gz, the file the page loads
python3 build_bridges.py        # → bridges.json
python3 build_walls.py          # retaining walls → terrain_walls.bin.gz
python3 build_props.py          # → props.json
python3 build_statues.py        # → statues.bin.gz, statues.json
python3 build_foliage.py        # → foliage.bin.gz
python3 build_traffic.py        # → traffic.json
python3 build_crowd.py http://localhost:3000    # people's places → crowd.json.gz (needs the site running)
python3 build_preload.py .      # preload list in index.html
```

Each step reads the results of earlier ones, so after changing terrain or streets, run everything below them again. The land also meets the bridges and terraces it finds in `bridges.json`: after changing those, run `build_bridges.py`, `build_walls.py`, `build_terrain.py`, `build_bridges.py`, `build_walls.py`, then the steps below them. `open_ground.json` lists the buildings you can walk under (porches, passages, set-back ground floors), with the evidence for each; add to it, then run `build_open.py` and `build_props.py` with the steps below it. `clear_ways.py` holds the rule that keeps trunks, posts, and parked cars off the middle of paths and streets. `build_leaves.py`, `build_rooms.py`, `build_people.py`, and `build_vehicles.py` make the leaf, room, character, and vehicle assets.

| File | Draws |
|---|---|
| `terrain.js`, `streets.js`, `ground_paint.js` | land and river, streets and pavements |
| `buildings.js`, `facades.js`, `shopfronts.js`, `houses.js`, `landmarks.js`, `lm_*.js` | buildings, their materials and windows, shops, houses, landmarks |
| `bridges.js`, `props.js`, `scatter.js`, `statues.js` | bridges, skyways, stairs and walls; street furniture; sculptures |
| `foliage.js`, `actors.js`, `crowd.js`, `people.js`, `traffic.js`, `vehicles.js`, `cars.js` | plants, people, traffic, parked cars |
| `atmosphere.js`, `skylight.js`, `shadows.js`, `lamplight.js`, `weather.js` | sun, sky, shadows, night lamps, rain and snow, the final image |
| `quality.js`, `warmup.js` | quality levels, preparing materials while loading |
| `walk.js`, `obstacles.js`, `app.js` | street view and what blocks the walker; the map and its interface |

To correct a building's material or window pattern, edit its entry in `facades.js`. Render resolution drops automatically on slow machines and recovers when there is headroom. `?quality=high`, `medium`, or `low` pins a level, `?quality=full` pins high at full resolution, `?post=off` skips contact shading and bloom, and `?debug` exposes the scene as `window.umn`.

## Controls

- **Pan:** Left-click + drag (or drag on the minimap)
- **Zoom:** Scroll wheel or `+` / `−`
- **Rotate 90°:** `Q` / `E` or the top-right rotate button
- **Street view:** Drag the walker by the minimap onto the map (or click it, then click a spot). Drag to look, `W A S D` or click the ground to walk, `Shift` to run, `Esc` to return
- **Search:** Press `/`
- **Inspect / Track:** Click any building, landmark pin, transit stop, or moving vehicle

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Inspired by [Small SF](https://smallsf.com/) and [Isometric SF](https://isometricsf.com/).

Building heights, roof shapes, and tree positions were estimated from the public-domain USGS 3DEP 2022 Central Mississippi River work unit 4 point cloud. Roof elevations are relative to nearby ground, and the roof outlines simplify breaks visible in the point cloud. Buildings missing from the survey keep estimated heights. Roof colors come from public-domain USGS NAIP aerial imagery. [Point cloud](https://s3-us-west-2.amazonaws.com/usgs-lidar-public/MN_CentralMissRiver_4_B22/ept.json) · [Project metadata](https://www.fisheries.noaa.gov/inport/item/73145) · [3DEP reuse terms](https://catalog.data.gov/dataset/lidar-point-cloud-usgs-national-map-3dep-downloadable-data-collection)

Weisman’s steel façade and canopy and Coffman’s Fountain Terrace use architectural references. Façade materials and window patterns are approximations; most are based on building type, with individual entries for major campus buildings. Unmeasured buildings use OpenStreetMap roof tags with estimated pitches. [Weisman architecture](https://wam.umn.edu/about) · [Coffman terrace](https://med.umn.edu/nsc/events/annual-symposium) · [OSM roof tags](https://wiki.openstreetmap.org/wiki/Simple_3D_Buildings)

Textures and scans: [ambientCG](https://ambientcg.com) and [Poly Haven](https://polyhaven.com) (CC0). People: [MakeHuman](http://www.makehumancommunity.org) base and system assets (CC0).
