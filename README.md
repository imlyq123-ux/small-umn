# Small UMN

An interactive 3D isometric map of the **University of Minnesota Twin Cities** (Minneapolis campus), inspired by [Small SF](https://smallsf.com/) and [Isometric SF](https://isometricsf.com/).

**Live Demo:** [**https://imlyq123-ux.github.io/small-umn/**](https://imlyq123-ux.github.io/small-umn/)

## Features

- **3D Campus Architecture:** 1,270+ OpenStreetMap building models across East Bank, West Bank, Northrop Mall, Historic Knoll, Dinkytown, and Stadium Village, with pen-and-ink outlines and 23 custom landmarks (Northrop, Keller Hall, Weisman Art Museum, Huntington Bank Stadium, Williams Arena, Coffman Union, Moos Tower, and more).
- **Live Transit & River Traffic:** Animated METRO Green Line LRT trains, UMN campus shuttles (Routes 121, 122, 123), Mississippi River boats, street traffic, and clickable transit stops with 3D turntable previews.
- **Dynamic Time & Weather:** Adjustable sun time-of-day slider, night lighting, snowfall, rain, and river fog.

## Quick Start

Run a local static HTTP server from the project root:

```bash
python3 -m http.server 3000
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## Controls

- **Pan:** Left-click + drag (or drag on the minimap)
- **Zoom:** Scroll wheel or `+` / `−`
- **Rotate 90°:** `Q` / `E` or the top-right rotate button
- **Search:** Press `/`
- **Inspect / Track:** Click any building, landmark pin, transit stop, or moving vehicle

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Inspired by [Small SF](https://smallsf.com/) and [Isometric SF](https://isometricsf.com/).

The roof heights for Northrop, Walter Library, Coffman Memorial Union, Ford Hall, Smith Hall, Vincent Hall, and the Weisman Art Museum were estimated from the public-domain USGS 3DEP 2022 Central Mississippi River work unit 4 point cloud. Roof elevations are relative to nearby ground, and the roof outlines simplify breaks visible in the point cloud. [Point cloud](https://s3-us-west-2.amazonaws.com/usgs-lidar-public/MN_CentralMissRiver_4_B22/ept.json) · [Project metadata](https://www.fisheries.noaa.gov/inport/item/73145) · [3DEP reuse terms](https://catalog.data.gov/dataset/lidar-point-cloud-usgs-national-map-3dep-downloadable-data-collection)

Weisman’s steel façade and canopy and Coffman’s Fountain Terrace use architectural references. Ordinary buildings with near-rectangular footprints use OpenStreetMap’s gabled, hipped, pyramidal, and gambrel roof tags with estimated pitches. [Weisman architecture](https://wam.umn.edu/about) · [Coffman terrace](https://med.umn.edu/nsc/events/annual-symposium) · [OSM roof tags](https://wiki.openstreetmap.org/wiki/Simple_3D_Buildings)
