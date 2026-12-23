# Small UMN

An interactive 3D isometric map of the **University of Minnesota Twin Cities** (Minneapolis campus), inspired by [Small SF](https://smallsf.com/) and [Isometric SF](https://isometricsf.com/).

**Live Demo:** [**https://imlyq123-ux.github.io/small-umn/**](https://imlyq123-ux.github.io/small-umn/)

## Features

- **3D Campus Architecture:** 1,270+ buildings across East Bank, West Bank, Northrop Mall, Historic Knoll, Dinkytown, and Stadium Village. Heights, stepped roofs, gables, and arena vaults are measured from LiDAR, roof colors come from aerial imagery, and façades follow each building's real materials. Includes 23 landmarks (Northrop, Keller Hall, Weisman Art Museum, Huntington Bank Stadium, Williams Arena, Coffman Union, Moos Tower, and more).
- **Real Terrain:** The Mississippi gorge, bluffs, and slopes come from LiDAR. The Washington Avenue Bridge has both of its decks; skyways, footbridges, stairs, retaining walls, and the Green Line's stations and overhead wires are modeled too.
- **Street View:** Drag the yellow walker onto the map to explore at eye level: over and under bridges, up stairs, past statues, lamps, signals, and signs, with grass, buses, trains, and people. Walls, railings, fences, trees, and water stop you. Sharing copies a link to exactly where you are standing.
- **Trees and Shrubs:** About 16,000 trees and 6,500 shrubs at measured positions, heights, and crown widths. Species are guesses from size, shape, and aerial color.
- **Mapped Streets:** Merged roads with rounded curbs, lane lines, crosswalks and stop lines from OpenStreetMap, striped parking lots, and paved ground read from aerial imagery.
- **Live Transit & River Traffic:** Animated METRO Green Line LRT trains, UMN campus shuttles (Routes 121, 122, 123), Mississippi River boats, street traffic, and clickable transit stops with 3D turntable previews.
- **Dynamic Time & Weather:** The sun follows its early-September path over Minneapolis, with sky, haze, and shadows to match, plus night lighting, snowfall, rain, and river fog.

## Quick Start

Run a local static HTTP server from the project root:

```bash
python3 -m http.server 3000
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## Rebuilding the data

All generated files are included, so this is only needed to refresh them. Run the steps in order. The path in `fetch_osm.py` is absolute. `osm_cache/` (`art.json`, `furn.json`, `bridge.json`: extra OpenStreetMap extracts for sculptures, street furniture, and bridges) is not committed and has no fetch script yet.

```bash
pip install numpy scipy shapely pillow 'laspy[lazrs]' scikit-image fast-simplification
python3 fetch_osm.py            # OpenStreetMap → osm_raw.json
python3 fetch_lidar.py          # USGS LiDAR + NAIP imagery → lidar_cache/ (not committed)
python3 build_roofs.py          # → lidar_roofs.json, textures/stadium.jpg
python3 build_campus_data.py    # → campus_data.json
python3 build_terrain.py        # → terrain.bin.gz, terrain.json
python3 build_streets.py        # → street_surfaces.json, textures/ground_macro.png
python3 build_bridges.py        # → bridges.json (decks, skyways, stairs, walls, Green Line)
python3 build_props.py          # → props.json (lamps, signals, signs, benches…)
python3 build_foliage.py        # → foliage.json (trees and shrubs)
python3 build_statues.py        # → statues.bin.gz, statues.json
```

| File | Draws |
|---|---|
| `terrain.js`, `streets.js`, `cars.js` | land and river, streets and pavements, parked cars |
| `buildings.js`, `facades.js`, `landmarks.js` | buildings, their materials and windows, individual landmarks |
| `bridges.js`, `props.js`, `statues.js` | bridges, skyways, stairs and walls; street furniture; sculptures |
| `foliage.js`, `actors.js`, `atmosphere.js` | plants; vehicles and people; sun, sky, shadows and the final image |
| `walk.js`, `app.js` | street view; the map and its interface |

To correct a building's material or window pattern, edit its entry in `facades.js`. Render resolution drops automatically on slow machines and recovers when there is headroom. `?quality=full` turns that off, `?post=off` skips contact shading and bloom, and `?debug` exposes the scene as `window.umn`.

## Controls

- **Pan:** Left-click + drag (or drag on the minimap)
- **Zoom:** Scroll wheel or `+` / `−`
- **Rotate 90°:** `Q` / `E` or the top-right rotate button
- **Street view:** Drag the walker by the minimap onto the map (or click it, then click a spot). Drag to look, `W A S D` or click the ground to walk, `Shift` to run, `Esc` to return
- **Search:** Press `/`
- **Inspect / Track:** Click any building, landmark pin, transit stop, or moving vehicle

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Inspired by [Small SF](https://smallsf.com/) and [Isometric SF](https://isometricsf.com/).

Building heights, roof shapes, and tree positions were estimated from the public-domain USGS 3DEP 2022 Central Mississippi River work unit 4 point cloud. Roof elevations are relative to nearby ground, and the roof outlines simplify breaks visible in the point cloud. Buildings missing from the survey keep estimated heights. Roof colors and the stadium seating and field come from public-domain USGS NAIP aerial imagery. [Point cloud](https://s3-us-west-2.amazonaws.com/usgs-lidar-public/MN_CentralMissRiver_4_B22/ept.json) · [Project metadata](https://www.fisheries.noaa.gov/inport/item/73145) · [3DEP reuse terms](https://catalog.data.gov/dataset/lidar-point-cloud-usgs-national-map-3dep-downloadable-data-collection)

Weisman’s steel façade and canopy and Coffman’s Fountain Terrace use architectural references. Façade materials and window patterns are approximations; most are based on building type, with individual entries for major campus buildings. Unmeasured buildings use OpenStreetMap roof tags with estimated pitches. [Weisman architecture](https://wam.umn.edu/about) · [Coffman terrace](https://med.umn.edu/nsc/events/annual-symposium) · [OSM roof tags](https://wiki.openstreetmap.org/wiki/Simple_3D_Buildings)

Leaf and bark photographs: [ambientCG](https://ambientcg.com) (CC0).
