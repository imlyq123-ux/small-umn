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
