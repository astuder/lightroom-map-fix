# Map module test harness

This harness runs Lightroom 6.14's real Map page in a normal browser, outside Lightroom. It is used to develop the `google.maps` shim (`/shim/mapfix-shim.js`) without patching Lightroom and restarting it for every change.

The harness consists of a control page (`index.html`) and the reconstructed map page, which runs in an iframe. The control page plays the part of Lightroom's Lua side in three ways:

- It receives the page's callbacks (`hosteval` → `myCallback.*`), logs them and reacts the way Lightroom would. For example, clicking a photo selects it, and dragging a photo updates its position.
- It sends commands into the page the way Lightroom does (`callScript`, `pcallScript`, `callScriptWithCallback`). The commands use the page's own functions (`batchUpdateMarkers`, `showLocationPreset`, `drawArrow`, …) and the `google.maps` API.
- It runs a smoke test that exercises the API surface listed in [shim/api-inventory.md](../shim/api-inventory.md) and reports PASS or FAIL for each step.

## Nothing from Adobe is in this folder

The map page, `markerclusterer.js`, `keydragzoom.js`, `json.js` and the PNG artwork are Adobe's. `build_harness.py` generates them into `build/` from **your own** copy of `Location.lrmodule`. `build/` is in `.gitignore` and must never be committed.

## Setup

1. Extract the following from your `Location.lrmodule`:
   - The **Lua files**, decompiled with unluac. Only `LOCATIONMAPVIEW.LUA.txt` and `LOCATIONNAVIGATORVIEW.LUA.txt` are needed. See `notes.md` for how to extract and decompile.
   - The **JavaScript resources** `MARKERCLUSTERER.JS`, `KEYDRAGZOOM.JS` and `JSON.JS`.
   - Optionally, the **PNG resources** as a `.res` file. In Resource Hacker, right-click the `PNG` folder and choose *Save \*.res file*. Without this file, the build generates placeholder images that mark each image's anchor point with a red crosshair.
2. Build the harness:

   ```
   python3 build_harness.py --lua <lua folder> --js <js folder> --res <file.res>
   ```

3. Start the local server and open the harness:

   ```
   python3 serve.py
   ```

   Then open http://localhost:8000/harness/index.html in Chrome or Chromium.

The server only listens on 127.0.0.1. It resolves paths below `/harness/build/` case-insensitively, the same way Lightroom's resource server does.

## Choosing the maps API

| URL | Loads |
|---|---|
| `index.html?api=shim` (default) | `/shim/mapfix-shim.js`. The shim does not exist until Phase 2, so for now the map stays dark grey, just as in Lightroom today. |
| `index.html?api=google&key=YOUR_KEY` | Google's current Maps JavaScript API, for comparison. Adobe's code is expected to fail against it, and the harness shows where and why. |
| `index.html?api=none` | No maps API. Useful for checking the page plumbing only. |

Other parameters: `lat`, `lng`, `zoom` set the start position, and `mode` the start map type. `mode` takes `hybrid`, `roadmap`, `satellite`, `terrain`, `lrLight` or `lrDark`.

`v=` passes a value the way `locationModule.api_version` in Lightroom's `config.lua` does. For example, `?v=v1.0.0` tests loading a release, and `?v=http://localhost:8000/shim/mapfix-shim.js` tests loading a self-hosted copy. The shim URL in the harness has the same form as the one in patched Lightroom: `…/mapfix-shim.js?sensor=false&v=3.52[&v=…]&callback=initialize&region=EN`.

`proxy=always` makes the shim send tiles and geocoding through `serve.py`'s `/cache://` endpoint, the way it does on Lightroom for Mac. `serve.py` then fetches the URLs, so it needs network access.

`leafletBase=/some/path/` makes the shim load `leaflet.js` and `leaflet.css` from that folder instead of the CDN, without integrity checks. There are two uses for it:

- **Working offline with real Leaflet:** put a copy of Leaflet 1.9.4 in, for example, `/shim/vendor/leaflet/`.
- **Offline integration tests:** `/shim/test/fake-leaflet/` is a fake Leaflet that renders nothing but keeps the view state, so Lightroom's page logic can run against the shim without network access.

## Reading the results

- **Blue lines** are callbacks from the page to Lightroom. Purple lines are commands sent to the page.
- **Red lines** are errors.
  - `onError` is what Lightroom receives, and it makes Lightroom switch to the offline screen.
  - `exception in map page` lines also show the full JavaScript stack. These are captured by `bridge.js`, which Lightroom doesn't have.
- **Probe API** reports the two root-cause candidates from the inventory: whether `OverlayView`'s methods are enumerable, and whether `map.mapTypes[id]` works.
- **Projection check** verifies the pixel↔location conversion that drag-and-drop and photo popups depend on. It checks that the map center maps to the center pixel, that the round trip returns the same location, and that the bounds corner maps to the corner pixel.

## Limits

- **Browser engine.** The harness runs in your current browser, not in Chromium 51. Code that has to work in Lightroom, meaning the shim and the snippets the harness sends into the page, must stay ES5. Final checks still need to happen in Lightroom.
- **Navigator map simplified.** The navigator map in the top left corner is Lightroom's real navigator page, built from the same Lua with `fixed_view`. The harness runs Lightroom's own zoom box scripts in it, and imitates how `LocationNavigatorView` keeps it 3 to 6 zoom levels further out than the main map. One simplification: the navigator is always centered on the main map.
- **Simplified Lua side.** The harness implements the parts of Lightroom's Lua logic that the map page depends on, not all of it. Photo popups, the filmstrip, metadata writing and reverse geocoding of photos are not simulated.
