# mapfix-shim

`mapfix-shim.js` is a `google.maps` compatibility layer built on [Leaflet](https://leafletjs.com) 1.9.4. It lets the Map module of Lightroom 6 / Lightroom CC 2015 run without Google Maps and without an API key. Tiles come from OpenStreetMap, OpenTopoMap and Esri.

It implements only the parts of the Google Maps JavaScript API v3 that Lightroom's map page, MarkerClusterer and KeyDragZoom use. That subset is documented in [api-inventory.md](api-inventory.md).

## Status

All parts of the API that Lightroom's main map uses are implemented:

| Part | Notes |
|---|---|
| `LatLng`, `LatLngBounds`, `Point`, `Size`, `MarkerImage` | `LatLngBounds` handles bounds that cross the antimeridian. |
| `event`, `MVCObject`, `MVCArray` | Listeners work on any object. Errors in listeners called from Leaflet are rethrown asynchronously, so Leaflet's own state (such as animations) stays intact. |
| `Map` | View state, map events, map types and tiles, `mapTypes[id]`, `StyledMapType`, and a Street View stub that is never visible. |
| `OverlayView` | Panes as Leaflet panes, `MapCanvasProjection` (div and container pixels, not rounded), and asynchronous `onAdd`. `draw()` is called after zoom and view resets. |
| `Marker` | `L.marker` with `MarkerImage` icons and shadows, zIndex, dragging (with `latLng`), and the BOUNCE and DROP animations. Icon swaps during hover and drag update the existing image instead of replacing it. |
| `Circle`, `Polyline`, `Rectangle` | Leaflet SVG paths with Google's default styles and zIndex order. Arrow symbols are supported on polylines. Mouse events on them don't also fire on the map. |
| `Geocoder` | Nominatim, with at most one request per second (configurable), a cache, and results converted to Google's format. |
| `MaxZoomService`, `ElevationService` | Absent on purpose. Lightroom checks whether they exist. |

Not supported: Street View, 45° imagery (`setTilt` is accepted but does nothing), Google's style arrays, sprite origins in icons, editable or draggable vector shapes.

## Rules for changes

- **ES5 only.** The code must run in Lightroom's embedded Chromium 51. To check:

  ```
  node -e "require('acorn').parse(require('fs').readFileSync('shim/mapfix-shim.js','utf8'),{ecmaVersion:5})"
  ```

- **Prototype methods stay enumerable.** Adobe's MarkerClusterer copies `OverlayView.prototype` with `for…in`.
- **No `onAdd`, `draw` or `onRemove` on `OverlayView.prototype`.** Copying the prototype would otherwise overwrite Adobe's own implementations.
- **Internal state is non-enumerable and created lazily.** Objects can receive shim methods without the shim's constructor ever running.

## Loading

Lightroom loads the shim like Google's API: `mapfix-shim.js?…&callback=initialize`.

The shim defines `google.maps` right away, loads Leaflet, then calls the callback. Without a `callback` parameter, it only defines `google.maps`. This is the case on Lightroom's hidden reverse-geocoding page, which doesn't need Leaflet.

The last `v=` parameter in the URL can select another shim. Lightroom fills it from `locationModule.api_version` in `config.lua`, and uses `3.52` if that isn't set.

| `v=` | Effect |
|---|---|
| `v1.2.3` or `1.2.3` | Load that release from jsDelivr (`RELEASE_URL`). |
| `https://…/mapfix-shim.js` | Load that file. The URL must not contain `?` or `&`. |
| anything else, for example `3.52` | Use this file. |

If the shim or Leaflet can't be loaded, or Leaflet doesn't load within 30 seconds, the shim throws an error. Lightroom then shows "Map is offline".

Maps narrower than 400 px, such as Lightroom's navigator, get a one-line short attribution.

The map shows a notice naming the tile server in two cases:
- a tile layer has 4 failed tiles in a row;
- tiles were requested, but none loaded or failed for 20 seconds, which means the server isn't responding.

Failed tiles are not JavaScript errors, so Lightroom itself doesn't notice them. The notice disappears when tiles load again, or when the user switches map styles. It is not shown on small maps. It can be configured or turned off in `DEFAULT_CONFIG.tileErrorNotice`.

## Lightroom on Mac: requests through Lightroom's proxy

Lightroom 6 on Mac embeds Chromium 29, which predates TLS 1.2. The tile servers and Nominatim only accept TLS 1.2 or newer, so the browser can't connect to them directly.

In browsers older than Chromium 30, the shim therefore sends these requests through Lightroom's own resource proxy, which uses the operating system's networking: `http://app-storage:51000/cache://https%3A//…`. Tiles become proxied image URLs, and geocoding becomes JSONP (`json_callback=`) through the proxy. The proxy's responses can be loaded as scripts, but not read with XMLHttpRequest.

If loading Leaflet directly fails, the shim retries through the proxy too.

`DEFAULT_CONFIG.proxy.mode` is `"auto"` (old Chromium only), `"always"` or `"never"`. In the harness, `?proxy=always` routes the requests through `serve.py`'s `/cache://` endpoint, which works like Lightroom's proxy.

## Diagnostics in Lightroom's log

The shim can't write to Lightroom's logs directly. Lightroom does log the status of failed geocoding requests verbatim, though, so the shim puts details into that status. With `loggers["LocationViewController"]` enabled in `config.lua`, `LocationViewController.log` then contains lines like:

```
Map is going offline, because of reverse geocoding response status 	 ERROR (mapfix-shim 1.0.3: no response from nominatim.openstreetmap.org (connection, certificate or blocked request); Chrome/51.0.2704.103)
```

The line contains:
- the shim version;
- the reason, which is one of: no response, timeout, an HTTP status, or an unreadable response;
- the embedded browser's version;
- for searches from the map page, also the state of each tile server, as loaded, failed and waiting tiles.

Lightroom doesn't recognize these statuses, so it treats them like its own `ERROR`: the map goes offline until the next online check.

## Configuration

Set `window.LR_MAP_SHIM_CONFIG` before the shim loads to override the defaults. Keys set there are merged into the defaults. Examples:

```js
// load Leaflet from a local copy
window.LR_MAP_SHIM_CONFIG = { leaflet: { js: "/vendor/leaflet.js", jsIntegrity: "", css: "/vendor/leaflet.css", cssIntegrity: "" } };

// identify yourself to Nominatim, or use another Nominatim server
window.LR_MAP_SHIM_CONFIG = { geocoder: { email: "you@example.org" } };

// use another tile server for the road map
window.LR_MAP_SHIM_CONFIG = { mapTypes: { roadmap: { layers: [ { url: "https://tiles.example.org/{z}/{x}/{y}.png", attribution: "© OpenStreetMap contributors" } ] } } };
```

## Tests

- `node shim/test/core.test.js` runs the unit tests for value types, events, MVC, map-type registry and the MarkerClusterer inheritance pattern. These need no browser.
- `node shim/test/geocoder.test.js` tests the Nominatim geocoder with a fake XMLHttpRequest. It covers the result format, error statuses, rate limiting and the cache.
- The **harness** (`/harness`) runs Lightroom's real map page against the shim. Use `?api=shim` for real Leaflet from the CDN, or `?api=shim&leafletBase=/shim/test/fake-leaflet/` for an offline run with the fake Leaflet in `test/fake-leaflet/`, which renders nothing.

## Releases

Lightroom loads the shim from jsDelivr, through the `@1` alias in the patch: `https://cdn.jsdelivr.net/gh/astuder/lightroom-map-fix@1/shim/mapfix-shim.js`. jsDelivr resolves `@1` to the newest tag `v1.x.y`. A new tag therefore reaches every patched Lightroom without patching again, and Lightroom doesn't keep old copies.

The same `@1` URL is used for the map page, for the hidden reverse geocoding page, and for Lightroom's online check.

To release a new version:

1. **Test in the harness** (`harness/README.md`).
   - The smoke test must pass completely in Chrome, in normal mode and with `?proxy=always`, which is the Mac route.
   - Run the unit tests too: `node shim/test/core.test.js` and `node shim/test/geocoder.test.js`.
   - Check that the shim is still ES5 (see [Rules for changes](#rules-for-changes)).
2. **Set `SHIM_VERSION`** at the top of `shim/mapfix-shim.js`, and commit.
3. **Tag the commit** `vX.Y.Z` and push the tag.
   - Use a plain version like `v1.0.5`, without a suffix like `-rc1`. jsDelivr ignores pre-release versions when it resolves `@1`.
   - Tags that look like `1.x` versions but don't contain the shim would also be picked up by `@1`. The repository must not have any.
4. **Check jsDelivr.**
   - Check that `https://cdn.jsdelivr.net/gh/astuder/lightroom-map-fix@vX.Y.Z/shim/mapfix-shim.js` shows the new version.
   - `@1` follows once jsDelivr refreshes its cache, which can take a day or two. Opening the same path on `purge.jsdelivr.net` instead of `cdn.jsdelivr.net` speeds this up.
5. **Test in Lightroom** with [TESTING-lightroom.md](TESTING-lightroom.md). Before `@1` has updated, set `api_version = "vX.Y.Z"` in `config.lua` to test the map page with the new version. The hidden reverse geocoding page only uses the new version once `@1` has moved.

A bad release reaches everyone automatically. If that happens, tag a new version with the fix, or with the previous code.

**Changes that need a new patch** go into a new major version (`v2.0.0`). Examples are changing the shim's file name or path, or how the patch calls it. The patch then has to point to `@2`, and users only get the new version when they patch again.
