# Small UMN

**An illustrated, live isometric map of the University of Minnesota Twin Cities (Minneapolis Campus).**

Inspired by [**Small SF**](https://smallsf.com/) by Ari Dutilh and [**Isometric SF**](https://isometricsf.com/) by Justin Chavez, **Small UMN** brings the University of Minnesota's East Bank, West Bank, Northrop Mall, Historic Knoll, Dinkytown, Stadium Village, and the Mississippi River gorge to life as an interactive, pen-and-ink illustrated miniature world.

---

## ✨ Features

### 🏛️ Illustrated 3D Campus Architecture & Pen-and-Ink Linework
- **1,300+ Real Building Footprints:** Extracted from OpenStreetMap and UMN Twin Cities campus records, extruded to real floor levels and heights.
- **Architectural Pen-and-Ink Outlines:** Every building, rooftop penthouse, and bridge is outlined with crisp dark charcoal ink lines (`#2b2621`) over warm hand-painted parchment, limestone, sandstone, and Gopher Maroon color washes.
- **Procedural Mullioned Windows & Rooftop Superstructures:** High-resolution procedural facades render recessed window frames, stone sills, cross-mullions, pilaster ribs, cornice belts, rooftop mechanical penthouses, HVAC chillers, glass skylights, and pitched/hipped roofs.
- **22 Curated UMN Landmarks with Sculptural Crowns:**
  - **Northrop Mall & Riverfront:** Northrop Auditorium (neoclassical stepped crown & south colonnade), Walter Library, Tate Laboratory of Physics, Coffman Memorial Union, Robert H. Bruininks Hall, and Frank Gehry's brushed-steel **Weisman Art Museum**.
  - **Stadium Village & Athletics:** **Huntington Bank Stadium** (open-air horseshoe bowl with striped turf field, Maroon endzones, yard lines, gold midfield `"M"`, and video scoreboard), **Williams Arena ("The Barn")**, **3M Arena at Mariucci**, and **McNamara Alumni Center**.
  - **West Bank & Arts Quarter:** O. Meredith Wilson Library, Carlson School of Management, Rarig Center, Ted Mann Concert Hall, Heller Hall, Social Sciences Building, and Walter F. Mondale Hall.
  - **Historic Knoll & Health Sciences:** Pillsbury Hall, Folwell Hall, the Armory, Kenneth H. Keller Hall, and the 17-story **Moos Health Sciences Tower**.
- **Double-Ring Selection Wireframe:** Clicking any building draws Small SF's signature 2D architectural selection outline (translucent roof wash, crisp white-and-ink roof ring, ground footprint ring, and vertical silhouette corner lines) and opens an editorial metadata card.

### 🚋 Live Campus Transit, Boats, Street Traffic & 3D Turntable Previews
- **Multi-Block 2D Canvas Vehicle Engine:** Vehicles are constructed from 3D block parts (wheels, bogies, liveries, tinted windows, windscreens, rooftop HVAC pods, and overhead pantographs) projected into 2D screen space with directional face shading and dark ink outlines:
  - **METRO Green Line LRT:** 2-car articulated light-rail trains running along Washington Ave, University Ave, and across the Washington Avenue Bridge.
  - **UMN Gopher Campus Shuttles:** **Route 121 Campus Connector** (articulated buses with center accordion joint), **Route 122 University Ave Circulator**, and **Route 123 4th St & Superblock Circulator**.
  - **Mississippi River Vessels:** The *Minneapolis Queen* sternwheeler excursion boat (with red stern paddlewheel), Upper Mississippi grain barge, and UMN Women's Rowing shells/coaching launches—each trailing animated V-shaped white foam wakes.
  - **Street Traffic, Autonomous Robotaxis & Walking Students:** Simulated cars navigating real OpenStreetMap streets (including an autonomous UMN MnCAV research shuttle with a roof LiDAR dome) plus animated students strolling along Northrop Mall and Scholar's Walk.
- **3D Building Occlusion:** A spatial ray-marching occlusion grid hides cars, transit stops, and pedestrians when they pass behind taller buildings along the camera's line of sight.
- **Spinning 3D Turntable Preview & Follow Mode:** Clicking any bus, train, boat, or robotaxi opens its card with a live **3D turntable canvas** rocking the vehicle back and forth beneath the title, highlights its full route across campus, and smoothly tracks the vehicle across the map.
- **Clickable Transit Stops:** White stop circles at East Bank, West Bank, Stadium Village, Coffman Union, Blegen Hall, Jones-Eddy Circle, Dinkytown, Superblock, and Williams Arena display upcoming departure boards when clicked.

### 🌉 High-Contrast Streets, Crosswalks & Double-Decker Bridges
- **Layered Street Network:** Major roads and campus streets render with dark ink outer curb edges, raised warm-cream sidewalk aprons, deep slate-charcoal asphalt, golden-yellow center dividers, dashed white lane markings, and white zebra crosswalks at major intersections.
- **Washington Avenue Double-Deck Bridge:** Custom 3D bridge across the Mississippi River gorge featuring the lower transit/LRT deck, 16 side steel Warren truss girders, upper pedestrian deck, iconic blue-and-maroon enclosed campus skyway gallery, and 4 concrete river piers.
- **10th Avenue SE Bridge:** Historic open-spandrel concrete arch bridge spanning the northern river bend.

### 🌤️ Dynamic Sun, Night Lights, Minnesota Weather & Editorial UI
- **Sun & Time of Day:** Scrub the time slider or jump between **Morning**, **High Day**, **Golden Hour**, **Blue Hour**, and **Night Lights**—dynamically shifting sun shadows, atmospheric multiply/soft-light sky tints, glowing building windows, vehicle headlights/taillights, and campus streetlights.
- **Minnesota Weather:** Toggle between **Clear sky**, **Snowfall** (blanketing the campus ground and lawns in winter snow), **Rain showers**, and drifting **River fog**.
- **Small SF Editorial Paper & Coral Interface:** Crafted with warm parchment (`#F6F1E7`), charcoal ink (`#23201c`), and coral (`#D94E3B`) using *Cormorant Garamond* and *Inter*, complete with an interactive bottom-right **Minimap** and Small SF's **parting cumulus clouds fly-in intro**.

---

## 🚀 Quick Start

No build step or external Node bundler is required to run the app—Three.js is vendored locally in [`vendor/`](file:///home/alan/d8/vendor).

### 1. Start a local HTTP server
From the project root (`/home/alan/d8`), run:

```bash
python3 -m http.server 3000 --bind 0.0.0.0 --directory /home/alan/d8
```

### 2. Open in your browser
- **Local browser:** [http://localhost:3000](http://localhost:3000)
- **WSL2 on Windows:** If `localhost` forwarding is disabled in WSL2, find your WSL2 IP with `hostname -I` and open `http://<WSL2_IP>:3000` (or run `explorer.exe http://localhost:3000`).
- **Skip the cloud fly-in intro (optional):** Append `?nointro` to the URL (`http://localhost:3000/?nointro`).
- **Deep-link to a specific view:** Use the **Share** button in the top bar (generates a URL like `?at=-225,-186,2.35`).

---

## 🎮 Controls & Shortcuts

| Action | Control |
| :--- | :--- |
| **Pan around campus** | Left-Click + Drag (or drag the viewport box on the bottom-right **Minimap**) |
| **Zoom in / out** | Mouse Scroll Wheel, Trackpad Pinch, or top-right **`+`** / **`−`** buttons |
| **Rotate isometric view 90°** | Press **`Q`** / **`E`**, or click the top-right **Rotate** / **Compass** buttons |
| **Search buildings** | Press **`/`** or click **Search** in the top bar |
| **Inspect a building** | Click any 3D building or paper landmark tag |
| **Track a bus, train, or boat** | Click any moving vehicle on the map to open its 3D turntable card & follow it |
| **Check stop departures** | Zoom in and click any white transit stop circle |
| **Random landmark tour** | Click **Surprise** in the top bar |
| **Close active card / menu** | Press **`Escape`** or click the **`×`** button |

---

## 📂 Project Structure

- [`index.html`](file:///home/alan/d8/index.html) — Main HTML shell, editorial top bar, dropdown panels (`Search`, `Places`, `Layers`, `Sky & Time`, `About`), bottom status line, top-right square controls/compass, and minimap container.
- [`styles.css`](file:///home/alan/d8/styles.css) — Small SF paper-and-coral editorial stylesheet, dark-mode theme variables, paper landmark pins with stems, and responsive layout rules.
- [`app.js`](file:///home/alan/d8/app.js) — Core application engine:
  - Three.js orthographic isometric 3D renderer, procedural architectural window/facade generator, ink edge linework, and custom landmark crowns.
  - 2D high-DPI canvas overlay renderer for multi-block vehicles, boats, wakes, route polylines, stop circles, building selection wireframes, and 3D turntable previews.
  - Spatial 2D/3D building occlusion ray-marcher.
  - Atmospheric sky multiply/glow shader, Minnesota weather particle engine, parting-clouds intro, and interactive minimap.
- [`campus_data.json`](file:///home/alan/d8/campus_data.json) — Processed geospatial dataset containing 1,300 building footprints, 335 named UMN buildings, 22 landmarks, Mississippi River polygons, campus green spaces, 3,444 road/path segments, 35 Green Line light-rail segments, 1,289 trees, and shortest-path transit routes.
- [`fetch_osm.py`](file:///home/alan/d8/fetch_osm.py) & [`build_campus_data.py`](file:///home/alan/d8/build_campus_data.py) — Python scripts used to fetch raw OpenStreetMap geometry via the Overpass API (`osm_raw.json`) and compile the projected meter-space `campus_data.json` dataset.
- [`vendor/`](file:///home/alan/d8/vendor) — Local ES module builds of `three.module.js`, `MapControls.js`, and `OrbitControls.js`.

---

## 🛠️ Rebuilding the Geospatial Dataset (Optional)

If you ever want to re-fetch or customize the OpenStreetMap bounding box, landmarks, or transit routes:

```bash
# 1. Fetch fresh raw OSM data from Overpass API (saves to osm_raw.json)
python3 fetch_osm.py

# 2. Process footprints, heights, architectural styles, and transit routes into campus_data.json
python3 build_campus_data.py
```

---

## 📜 Credits & Inspiration

- **Map & Building Data:** © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors & University of Minnesota Twin Cities campus building records.
- **Design & Technical Inspiration:** [**Small SF**](https://smallsf.com/) by Ari Dutilh and [**Isometric SF**](https://isometricsf.com/) by Justin Chavez.
