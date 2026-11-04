# Phase 0: Google Maps API inventory for Location.lrmodule

This inventory lists every part of the Google Maps JavaScript API that Lightroom 6.14's Map module uses. It is the specification for a `google.maps` compatibility shim. It was built from the unluac output of all 34 Lua files in `Location.lrmodule`. Line numbers refer to the decompiled `*.LUA.txt` files.

The input appears to be an already patched module, not a pristine one. It requests API `v=3.52` (the original is `3.12`), and the `administrative.neighborhood` style line has been removed. String patches should therefore be written against both variants.

## 1. Key findings

1. **The API surface is small.** About 20 classes and constants plus a few services are used. The full list is in section 3.

2. **The three bundled JavaScript files have been analyzed** (section 6).
   - `markerclusterer.js` is Luke Mahe's MarkerClusterer v1.0 (Apache 2.0), heavily modified by Adobe.
   - `keydragzoom.js` is the stock KeyDragZoom v2.0.5 (Apache 2.0).
   - `json.js` is Crockford's json2.js and has no Google dependency.
   - The clusterer's way of inheriting from `OverlayView` gives two strong candidates for the root cause of the March 2023 breakage (section 6.1).

3. **All Google access happens in five places**, listed in section 2.
   - The map page builds its Google script URL and loads it at `window.onload` through Lightroom's resource server. The URL has the form `<resourceBase>/cache://<escaped URL>`. Google then calls back `initialize`.
   - The fallback geocoder page loads the Google script synchronously in a `<script>` tag with no callback and calls `initialize()` from `body onload`.
   - The shim must therefore work in both loading modes. It must define `google.maps` synchronously and call `window.initialize` when `callback=initialize` is present.

4. **The online check depends on Google.** `LocationViewController` decides online or offline by doing an HTTP GET of `https://maps.google.com/maps/api/js?sensor=false`, which happens to return JavaScript. If that string isn't redirected too, the module still depends on google.com.

5. **Any uncaught JavaScript error switches the map to the offline screen.** The `onError` callback calls `setMapServerOfflineStatus(true)` (`LOCATIONMAPVIEW` ~4048). The error dialog only appears when `reportJSErrors` is set. This probably explains the change from a blank page to the offline screen that was reported in the issue in December 2023.

6. **There are undocumented configuration switches**, read from `AgConfiguration.locationModule.*`. If `config.lua` populates this table, which is not yet verified, several Phase 1–4 problems become much easier:

   | Key | Effect |
   |---|---|
   | `reportJSErrors = true` | Uses the full `window.onerror` and stack-trace handler. JS exceptions show a "JavaScript Error" dialog with message, line and stack. This is the top item on the `notes.md` wishlist. |
   | `debugPanel = true` | Shows `LocationDebugPanel`, which has API version and language overrides. |
   | `api_version = "x.yy"` | Overrides the requested Maps API version without patching. The `LocationModule_api_version` preference does the same. |
   | `enablePremiereLicense = false` | **This is the most important switch.** The map page uses the keyless `http://maps.google.com/maps/api/js?sensor=false&v=…&callback=initialize&region=…`. Reverse geocoding switches from the signed HTTP service (`AgReverseGeocodeService`) to the JS fallback page (`ReverseGeocodeServiceFallback`), which uses `google.maps.Geocoder`. All geocoding would then go through the shim, and Phase 4 would need neither a proxy nor the `nature`→`street` signature patch. |
   | `enableReverseGeocodeService = false` | Disables address lookup entirely. |
   | `logGeocodeRequests`, `debugReverseGeocodeResponse` | Logging. |
   | `enableStreetView`, `enableAerialView` | Off by default. These gate street view and tilt/heading in the toolbar. |
   | `hideBranding`, `pointySinglePin`, `enableTracklogs`, `enableTimeshifting`, `enableSearchAsYouType`, `metadataPanelMode`, `enablePlopupTraversal`, `enableAddressSuggestionColumn` | UI variants. |
   | `clustererPath` | Loads the clusterer from a local file. Only honored when the `DEBUG` global is set, so probably not usable in the release build. |

   **Status: unverified.** A first test with `locationModule = { reportJSErrors = true, debugPanel = true }` showed neither the dialog nor the debug panel. That result does not settle the question, for two reasons. First, the offline screen is probably produced by the HTTP online check before the map page loads, so no JS error ever happens. Second, `AgConfiguration` is defined outside `Location.lrmodule`, so it is unknown whether it is the same object as `KrConfiguration`, which reads `config.lua`. Section 7 describes the next diagnostic step.

7. **Attribution links are a navigation hazard.** `LocationView` intercepts navigation to `^http://maps.google.com/maps%?`, `…/maps/place%?cid=` and `…/terms_maps%.html`, probably to open them externally (~line 554). Clicking OSM or Leaflet attribution links would navigate the embedded view away from the map. The shim should open them with `target="_blank"` or suppress navigation. Removing the attribution is not an option.

## 2. Integration points (string patch targets)

| File : line | String | Role |
|---|---|---|
| LOCATIONMAPVIEW 59 | `/cache://` | Resource-server proxy prefix for the remote script. |
| LOCATIONMAPVIEW 62 | `/location/markerclusterer.js` | Loaded from module resources. |
| LOCATIONMAPVIEW 145 | `3.52` (`last_stable`) | Default API version. |
| LOCATIONMAPVIEW 205 | `https://maps.google.com/maps/api/js?key=…_TESTING_INVALID&…` | Test-license branch. |
| LOCATIONMAPVIEW 228 | `https://maps-api-ssl.google.com/maps/api/js?%skey=…&sensor=false&v=3.52&callback=initialize&language=%s&region=%s&channel=%s` | Premiere-license branch, the default. |
| LOCATIONMAPVIEW 244 | `http://maps.google.com/maps/api/js?sensor=false&v=3.52` (+ `&callback=initialize&region=`) | Non-premiere branch. |
| LOCATIONMAPVIEW 6812 | `loadScript()` inserts the URL above as `script.src` | Dynamic load at `window.onload`. |
| LOCATIONMAPVIEW 6843 | `baseURL + "/location/keydragzoom.js"` | Loaded after init when `enable_drag_zoom`. |
| REVERSEGEOCODESERVICEFALLBACK 39 | `http://maps.google.com/maps/api/js?sensor=false` | Synchronous load in the hidden geocoder page. Resource base is `http://app-storage:51000`. |
| AGREVERSEGEOCODESERVICE 62 | `https://maps.googleapis.com/maps/api/geocode/json?key=…&sensor=false&language=%s&channel=%s` (+ `%s&latlng=%f,%f`) | HTTP reverse geocoder, premiere only. URL signed via `LocationModule.debugLog`. |
| LOCATIONVIEWCONTROLLER 5039 | `https://maps.google.com/maps/api/js?sensor=false` | Online check (HTTP GET, nil means offline). |
| LOCATIONVIEWCONTROLLER ~5079 | `AgServiceStatus.check{ pluginId = "google-map" }` | Adobe kill switch (currently returns `ok`). |
| LOCATIONVIEW 554–556 | Google URL patterns | Link interception (see finding 7). |
| LOCATIONNAVIGATORVIEW 489 | CSS hiding `a[href^="http://maps.google.com/maps"]`, `.gmnoprint` | Hides Google branding. Irrelevant to the shim. |

## 3. API inventory

Tiers:
- **R (required):** used unconditionally. A missing member throws an error and sends the map offline.
- **O (optional):** guarded by an existence check, so it can be omitted in a first version.
- **S (stub):** must exist so references don't throw, but needs no behavior.

### Namespaces and constants

| Member | Tier | Notes |
|---|---|---|
| `google.maps.MapTypeId.ROADMAP / SATELLITE / HYBRID / TERRAIN` | R | Lua passes these as JS expressions in `map.setMapTypeId( %s )`. Default is `HYBRID`. |
| Custom map type ids `"lrLight"`, `"lrDark"` | R | Registered through `map.mapTypes.set`. |
| `google.maps.ControlPosition.BOTTOM` | S | Only inside `mapTypeControlOptions`, and the control is disabled. |
| `google.maps.Animation.BOUNCE` | O | Guarded by `google.maps.Animation &&` and `marker.setAnimation`. |
| `google.maps.SymbolPath.FORWARD_CLOSED_ARROW` | R | Arrow head on the drag-target polyline (`drawArrow`). |
| `google.maps.GeocoderStatus.OK` | R | Results are passed to Lua as a `status` string, so other values are also seen. |
| `google.maps.ElevationStatus.OK` | O | With `ElevationService`. |
| `google.maps.MaxZoomStatus.OK` | O | With `MaxZoomService`. |
| `google.maps.visualRefresh = true` | S | Plain assignment. |

### Value types

| Class | Tier | Used API |
|---|---|---|
| `LatLng(lat, lng)` | R | `lat()`, `lng()`. Also built as JS source text by Lua (`new google.maps.LatLng( %f, %f )`). |
| `LatLngBounds(sw, ne)` | R | `getNorthEast()`, `getSouthWest()`, `getCenter()`, `contains(latLng)`. |
| `Point(x, y)` | R | `.x`, `.y`. |
| `Size(w, h)` | R | Only passed to `MarkerImage`. |
| `MarkerImage(url, size, origin, anchor)` | R | Legacy icon type. Icons are `baseURL + "/location/*.png"`, served by Lightroom's resource server. |

### `Map`

`new google.maps.Map(div, options)` is required.

- **Options:** `center`, `zoom`, `mapTypeId`, `backgroundColor`, `minZoom`, `scrollwheel`, `tilt`. These can be ignored or stubbed: `scaleControl`, `navigationControl`, `rotateControl`, `panControl`, `zoomControl`, `streetViewControl`, `mapTypeControl`, `overviewMapControl`, `mapTypeControlOptions`. The navigator map (`fixed_view`) also passes `clickable`, `draggable: false`, `disableDoubleClickZoom: true`, `keyboardShortcuts: false` and `scrollwheel: false`.
- **Methods (R):** `getCenter`, `setCenter`, `panTo`, `panBy(dx, dy)`, `panToBounds`, `fitBounds`, `getBounds`, `getZoom`, `setZoom`, `getMapTypeId`, `setMapTypeId`.
- **Map type registry (R):** `map.mapTypes.set(id, mapType)` and `map.mapTypes.get(id)`. Reads `mapType.maxZoom`, which `getMaxZoom()` sends back to Lua, and `mapType.projection`, used only in disabled code.
- **Street view (S/O):** `getStreetView()` returns a panorama with `getVisible`, `setVisible` and `setPosition`, plus a `visible_changed` event. Only used when `enableStreetView` is set. A stub that is never visible is enough.
- **Tilt and heading (S):** `setTilt(n)` and `setHeading(n)` are called from Lua (LocationView, LocationViewController). No-ops are fine.
- **Events:** `click`, `dblclick`, `rightclick`, `mousedown`, `mousemove`, `mouseup`, `mouseout`. Each receives `event.latLng`. Also `zoom_changed`, `center_changed` and `bounds_changed`, which have no arguments; the handler reads the map state.

### `StyledMapType(styles, { name })` (R)

Used only to create `lrLight` and `lrDark`. The style arrays can be ignored. The shim should map these ids to light and dark tile sources, such as CARTO Positron and Dark Matter. Each needs a `maxZoom` property.

### `OverlayView` (R)

Adobe's own code uses it only as a projection helper:

```js
overlay = new google.maps.OverlayView(); overlay.draw = function(){}; overlay.setMap(map);
overlay.getProjection().fromLatLngToContainerPixel(latLng)   // locationToViewPoint
overlay.getProjection().fromContainerPixelToLatLng(point)    // viewPointToLocation
```

`getProjection()` may return null before the first draw, and the callers handle this. The clusterer and KeyDragZoom need much more of this class; see section 6.

### `Marker` (R)

- **Options:** `position`, `map`, `title`, `icon` (MarkerImage), `shape` (`{type:'poly', coord:[…]}`, the hit area), `shadow` (MarkerImage, can be ignored), `clickable`, `draggable`, `visible`, `raiseOnDrag`, `zIndex`. It also takes custom properties `id` and `locked`, which must end up as properties on the marker instance.
- **Methods:** `getPosition`, `setPosition`, `setMap`, `setVisible`, `setIcon`, `setDraggable`, `setAnimation`.
- **Events:** `click`, `rightclick`, `mouseover`, `mouseout`, `dragstart`, `drag`, `dragend`. The drag events receive `mouseEvent.latLng`.
- **Quirk:** Adobe sets `marker.draggable = …` directly in the mouseover handler instead of calling `setDraggable`. Real Google Maps ignores this, so the shim may too.
- **Other properties** set on markers by Adobe and the clusterer: `selected`, `isOver`, `normalIcon`, `overIcon`, `hookup`.

### `Circle` (R)

- **Options:** `center`, `radius` (meters), `map`, `geodesic`, `clickable`, `fillColor`, `fillOpacity`, `strokeColor`, `strokeOpacity`, `strokeWeight`, `zIndex`.
- **Methods:** `setCenter`, `getCenter`, `setRadius`, `getRadius`, `setMap`.
- **Events:** `mouseover`, `mousemove`, `mouseout`, `rightclick`, with `latLng`.
- **Uses:** a single-point tracklog is drawn as a 0.5 m circle. Location presets are drawn as three stacked circles.

### `Polyline` (R)

- **Options:** `path` (array of LatLng), `map`, `geodesic`, `strokeColor`, `strokeOpacity`, `strokeWeight`, `zIndex`, `fillColor`, `fillOpacity`, and `icons: [{ icon: { path: SymbolPath.FORWARD_CLOSED_ARROW }, offset: '100%' }]`.
- **Methods:** `setMap`, `setVisible`.
- **Events:** the same mouse events as `Circle`.
- **Uses:** GPS tracklogs, drawn as a shadow plus a line, and the drag arrow. The path is generated as JS source text by `LocationViewController` (~5493).

### `Rectangle` (R, navigator map only)

- **Options:** `bounds`, `map`, `strokeColor`, `strokeOpacity`, `strokeWeight`, `fillOpacity`, `clickable`, `draggable`.
- **Methods:** `getBounds`, `setBounds`, `setMap`.
- **Events:** `mousedown`, `mousemove`, `mouseup`, with `latLng`.

### `google.maps.event` (R)

- `addListener(obj, name, fn)` is used 45 times. It must work on **arbitrary JS objects** as well as shim classes. The clusterer and keydragzoom raise events such as `clusterclick`, `clusterdoubleclick`, `clusterrightclick`, `clustermouseover`, `clustermouseout`, `activate` and `deactivate`.
- `trigger(obj, name, …args)` must work on the same objects.
- The bundled files also need `addDomListener` and `removeListener` (section 6).

### Services

| Service | Tier | Contract |
|---|---|---|
| `Geocoder().geocode(request, cb(results, status))` | R | Constructed unconditionally on both pages. The request has `language`, plus `address` (with `bounds` = map bounds) or `latLng`. Each result needs `formatted_address`, `address_components[]` with `long_name` and `types[]` (`sublocality`, `locality`, `administrative_area_level_1/2/3`, `country`), `geometry.location` (LatLng), and `geometry.viewport` or `geometry.bounds` (LatLngBounds). The fallback page needs `bounds` or `viewport` and dereferences them without a null check, so they are effectively required. |
| `ElevationService().getElevationForLocations({locations:[LatLng]}, cb(results, status))` | O | `results[0].elevation`. Used to write altitude when a photo is dropped or dragged. Could later be backed by a keyless elevation API. |
| `MaxZoomService().getMaxZoomAtLatLng(latLng, cb({status, zoom}))` | O | Only for satellite and hybrid. Can be omitted, in which case `mapType.maxZoom` is used. |

### HTTP reverse geocoder (premiere path only)

`AgReverseGeocodeService` parses the JSON in Lua. It reads only `status` (`OK` or `ZERO_RESULTS`), `results[].address_components[].types[]`, `long_name` (falling back to `short_name`), and the `short_name` of the `country` component, which becomes the ISO country code.

It maps the components as follows:
- `locality` or `administrative_area_level_3` → city
- `administrative_area_level_1` or `administrative_area_level_2` → state
- `country` → country

This is only relevant if the `enablePremiereLicense = false` route from finding 6 doesn't work.

## 4. Lua↔JS contract

The shim does not touch this contract, but the Phase 1 test harness must stub it.

**JS → Lua** goes through `hosteval("myCallback.<name>( … )")`, using these names:

- **Map page:** `onInitMap`, `onError`, `AgDebugPrint`, `sendJSResults`, `clearJSResults`, `geocodeCallback`, `progressCallback`.
- **Map events:** `onMapClick`, `onMapRightClick`, `onMapDoubleClick`, `onMapMouseDown`, `onMapMouseMove`, `onMapMouseUp`, `onMapMouseOut`, `onMapDrag`, `onZoomChanged`, `onMaxZoomChanged`, `onCenterChanged`, `onBoundsChanged`, `onStreetViewVisibleChanged`.
- **Markers:** `onMarkerClick`, `onMarkerRightClick`, `onMarkerMouseover`, `onMarkerMouseout`, `onMarkerDragStart`, `onMarkerDrag`, `onMarkerDragEnd`.
- **Clusters:** `onClusterMarkersClick`, `onClusterClick`, `onClusterDoubleClick`, `onClusterMoved`, `onClusterRightClick`, `onClusterMouseOver`, `onClusterMouseOut`.
- **Tracks:** `onTrackMouseOver`, `onTrackMouseMove`, `onTrackMouseOut`, `onTrackRightClick`.
- **Presets:** `onPresetOverlayDrag`, `onPresetOverlayResize`, `onPresetOverlayRightClick`.
- **Fallback geocoder page:** `initCallback`, `geocodeCallback(requestId, status, json)`.

**Lua → JS** goes through `callScript` and `callScriptWithCallback`. The script text is wrapped in `try { … } catch → onError`. Lua calls:

- **Adobe globals:** `setCenter`, `getMaxZoom`, `checkMaxZoom`, `configureDragZoom`, `getClickedClusterCount`, `getClickedClusterImageId`, `selectAllPhotosInClickedCluster`, `revealPhotosInClickedCluster`, `showLocationPreset`, `hideLocationPreset`, `showLocationPresetHandles`, `showTrackDropTarget`, `hideTrackDropTarget`, `drawArrow`, `hideArrow`, `batchUpdateMarkers`, `locationToViewPoint`, `viewPointToLocation`.
- **Direct `map.*` calls:** `setZoom`, `getZoom`, `setMapTypeId`, `fitBounds`, `panToBounds`, `panBy`, `getBounds`, `getCenter`, `getStreetView`, `setTilt`, `setHeading`.
- **Clusterer:** `markerClusterer.setGridSize`, `resetViewport`, `redraw`, `setMapIsWrapped`.
- **Navigator map:** `map.cancelDrag`, `map.handleMouseUp`, `map.centerRectAtLocation`.

## 5. Behaviors the shim must reproduce

1. **Mouse events carry the location.** Every map or overlay mouse event passes an object with `latLng`. Map `mouseout` is also read for `latLng`.
2. **Event ordering.** `center_changed` and `bounds_changed` fire during pans and zooms, and Lua throttles them. `getBounds()` must be non-null by the time `onInitMap` reaches Lua, and setting a map type must not throw.
3. **Container pixels.** `fromLatLngToContainerPixel` and `fromContainerPixelToLatLng` must use map-container coordinates. Plopup positioning, cluster click positions and drag-and-drop from the filmstrip (`viewPointToLocation`) depend on them.
4. **Latitude clamp.** Markers are clamped to ±85.5° (`MAX_LATITUDE`), which matches Web Mercator. The navigator's zoom box is a draggable `Rectangle` that is moved by pixel math.
5. **Map wrapping.** When `setMapIsWrapped(true)` is set, the clusterer ignores longitude in its bounds test. The shim's `getBounds()` must therefore behave sensibly when the view spans more than 360° of longitude, which is the case at low zoom levels.
6. **Engine version.** Embedded CEF is Chromium ~51, so the shim must be ES5.

## 6. Bundled JavaScript files

### 6.1 `markerclusterer.js`, Adobe-modified

**How it inherits from `OverlayView`.** Both `MarkerClusterer` and `ClusterIcon` do the following in their constructors:

```js
this.extend(MarkerClusterer, google.maps.OverlayView);   // and ClusterIcon
// extend = for (property in OverlayView.prototype) Target.prototype[property] = OverlayView.prototype[property];
```

This means:

- The methods on `OverlayView.prototype` and its inherited `MVCObject` methods must be **enumerable**. A `for…in` loop does not see ES6 class methods. The loop also uses an undeclared global `property`, so this code cannot run in strict mode.
- The copy happens at construction time, after Adobe's own prototype methods are defined. It therefore **overwrites** Adobe's `MarkerClusterer.prototype.setMap` and `getMap` with the `OverlayView` versions. This is how the clusterer ends up attached to the map at all.
- `OverlayView.prototype` must **not** define `onAdd`, `draw` or `onRemove`. If it did, Adobe's implementations would be overwritten by no-ops.

**Two root-cause candidates for the March 2023 (v3.52) breakage.** Both can be checked in a few minutes in a browser against the current API.

1. If Google turned `OverlayView` and `MVCObject` into ES6 classes, `extend` copies nothing. `ClusterIcon` then has no `setMap`, so `new Cluster()` throws, `onError` fires, and the map goes offline. The `MarkerClusterer` instance would also keep Adobe's no-op `setMap`, and `getExtendedBounds` would call a missing `getProjection`. Test: `for (p in google.maps.OverlayView.prototype) console.log(p)` on the current API.
2. The clusterer reads `map.mapTypes[map.getMapTypeId()].maxZoom` by direct property access, not `mapTypes.get(id)`. It does this in the `zoom_changed` listener and in `getMaxZoom()`, which `Cluster.updateIcon()` calls for every cluster. This only works if the `MapTypeRegistry` stores entries as own properties.

Whichever one it is, the `NEIGHBORHOOD` style change discussed in the issue is probably not the real cause.

**What the shim must provide for the clusterer:**

| Area | Requirement |
|---|---|
| OverlayView lifecycle | `setMap(map)` calls `onAdd()` asynchronously once a projection exists, then calls `draw()`. `draw()` must run again on every pan and zoom. `setMap(null)` calls `onRemove()`. `getMap()` must work. The `MarkerClusterer` instance has a no-op `draw`. |
| Panes | `getPanes().overlayImage`, a DOM node that moves with the map. Cluster icons are absolutely positioned DIVs placed in it. |
| Projection | `fromLatLngToDivPixel` and `fromDivPixelToLatLng`. These are *div* coordinates relative to the pane origin, not container coordinates. Both are used to grow bounds by `gridSize` pixels. `fromLatLngToContainerPixel` and `fromContainerPixelToLatLng` are still needed for Adobe's page and KeyDragZoom. |
| Scale | One `OverlayView` per visible cluster, possibly hundreds of them, each recreated by `resetViewport` on zoom. Overlays must be cheap to create and remove. |
| Events | `event.trigger(clusterer, 'clusterclick', [cluster])`. The listener receives the array as its first argument. Also `event.addDomListener(div, 'click' / 'dblclick' / 'contextmenu' / 'mouseover' / 'mouseout', fn)` and `event.removeListener(handle)`. The `dblclick` handler calls `stopPropagation()` and must keep a double-click on a cluster from zooming the map. |
| Map | `getZoom`, `getMapTypeId`, `getBounds`, `panTo`, `fitBounds`, `mapTypes[id].maxZoom`, plus the `zoom_changed` and `bounds_changed` events. |
| LatLngBounds | `new LatLngBounds(sw, ne)`, `new LatLngBounds(p, p)`, `extend(latLng)`, `contains(latLng)`, `getSouthWest`, `getNorthEast`. |
| Marker | `getPosition`, `setMap(map/null)`, `setVisible`, `getDraggable`. Markers are attached and detached constantly as clusters change, so these calls must be cheap. Ad-hoc properties `isAdded`, `isOver`, `selected` and `id` are stored on the instance. |
| Misc | `google.maps.Animation.BOUNCE` (inside a commented-out block). `setInterval("MarkerClusterer.stepper()", 10)` uses string eval, so the page must allow it. Clustering is spread over time slices, and `progressCallback` reports progress to Lua. |

Two Adobe behaviors that are easy to break by accident:

- When `mapIsWrapped` is set, `isMarkerInBounds_` ignores longitude completely, to handle a world that repeats horizontally.
- A cluster's center is its first marker's position, not the average of its markers.

### 6.2 `keydragzoom.js`, stock v2.0.5

| Area | Requirement |
|---|---|
| Prototype patching | At load time it adds `enableKeyDragZoom`, `disableKeyDragZoom`, `keyDragZoomEnabled` and `getDragZoomObject` to `google.maps.Map.prototype`. The shim's `Map` must be a real constructor whose instances inherit from `google.maps.Map.prototype`. |
| OverlayView | `new google.maps.OverlayView()` with `onAdd`, `draw` and `onRemove` assigned on the instance. Initialization happens in `onAdd`. |
| Projection | `fromContainerPixelToLatLng` and `fromLatLngToContainerPixel`. |
| Map | `getDiv()`, `getZoom`, `setZoom`, `fitBounds`. `map.controls[pos]` is only used when `visualEnabled`, which Adobe doesn't set. |
| DOM layering | Veil and box DIVs are appended to `map.getDiv()` with `position:absolute` and **no z-index**. `getDiv()` must return an outer container, with the map rendered in an inner child that forms its own stacking context (`position:absolute; inset:0; z-index:0`). Otherwise Leaflet's z-indexed panes would cover the veil. |
| Events | `addDomListener` on `document`, `window` and DIVs, `addListener`, `removeListener` (on handles from both), and `trigger(dragZoomObj, 'activate' / 'deactivate' / 'dragstart' / 'drag' / 'dragend', …)` on a plain object. |
| Constants | `ControlPosition.LEFT_TOP`, `Size`, `Point`, `LatLngBounds`. |

Adobe's page also reaches into its internals. It sets `controller.hotKeyDown_`, calls `controller.onMouseMove_({pageX, pageY})`, and triggers `activate`/`deactivate` itself. `configureDragZoom()` calls `enableKeyDragZoom` again on every map-type change without disabling first, so veil DIVs pile up. This is an existing harmless Adobe bug, but the shim should tolerate it.

### 6.3 `json.js`

This is json2.js (2010-08-25). It only defines `JSON` when no native `JSON` exists, so it does nothing in Chromium. There are no shim requirements.

### 6.4 Additions to the API inventory in section 3

- `google.maps.OverlayView` needs enumerable prototype methods: `setMap`, `getMap`, `getPanes`, `getProjection`, and the `MVCObject` methods `get`, `set`, `notify`, `setValues`, `bindTo`, `unbind`, `unbindAll`, `changed`.
- The projection needs `fromLatLngToDivPixel` and `fromDivPixelToLatLng`.
- `google.maps.event` needs `addDomListener` and `removeListener`.
- `google.maps.Map` needs `getDiv()`, `map.mapTypes[id]` with direct property access alongside `get`/`set`, and a prototype that can be extended.
- `Marker` needs `getDraggable()`.
- `LatLngBounds` needs `extend()`.
- `google.maps.ControlPosition.LEFT_TOP`.
- `google.maps.MapCanvasProjection` is only mentioned in comments.

## 7. Open items

1. **Diagnose the offline screen with logging.** `loggers[...]` in `config.lua` is known to work, so this does not depend on `AgConfiguration`:

   ```lua
   locationModule = { reportJSErrors = true, debugPanel = true }
   loggers["LocationViewController"] = { logLevel = 'trace', action = 'logfile' }
   loggers["LocationView"]           = { logLevel = 'trace', action = 'logfile' }
   loggers["LocationMapView"]        = { logLevel = 'trace', action = 'logfile' }
   ```

   In `LocationViewController.log`, `Checking online status...` followed by `Map is going OFFLINE` means the HTTP check against `https://maps.google.com/maps/api/js?sensor=false` failed, or the kill switch fired. The map page was then never loaded. If the map page loads, `LocationMapView.log` shows `CALLBACK: onInitMap`, or `Map is going offline` after a JS error.

2. **Find out what `AgConfiguration` is.** It is not in `Location.lrmodule`. Search the other Lightroom binaries for an `AGCONFIGURATION.LUA` resource: `AgKernel.dll` and `LightroomSDK.dll` first, then the other DLLs in the program folder. The result settles whether `locationModule.*` can be set from `config.lua`.

3. **Look for the debug panel properly.** It would be a panel titled "Debug" in the Map module's right-hand panel group, which may be collapsed or hidden. Right-click a panel header to see which panels are enabled.

4. **Test the two root-cause candidates in section 6.1** in any browser against the current Maps API.

## 8. Runtime test results (Windows, Lightroom 6.14, installed module patched to v3.51)

These tests ran in the live map page, using the debug panel's **Run Script** button with output written into the page DOM.

**Configuration**
- `config.lua` does populate `AgConfiguration`. Setting `locationModule.debugPanel = true` shows the Debug panel in the left panel group, so the other `locationModule.*` switches should work too.
- The error dialog that `reportJSErrors` should show never appears, although the map does switch to offline when an error is reported. The dialog therefore can't be used as a debugging channel. Writing output into the page DOM works instead.
- The **Offline** checkbox in the debug panel overrides the offline state. Unchecking it shows the map page.

**Environment**
- The user agent is Chrome/51.0.2704.103 on Windows NT 6.2, so the shim must be ES5.
- The page URL is `http://adobe.com/lightroom_blank.html`. Module resources are served from `http://app-storage:51000/location/…`.
- `#map_canvas` fills the view. `MarkerClusterer` and `initialize` are defined, but `map` is `null`.

**Why the map is blank or offline**
- `google` is undefined. The Google script is requested through the proxy as `http://app-storage:51000/cache://https%3A//maps-api-ssl.google.com/maps/api/js%3Fv=3.51&key=<Adobe key>&…&signature=…`. The request succeeds (onload fires) but the response defines nothing. Calling `initialize()` by hand throws `ReferenceError: google is not defined`.
- Loading the current Google API directly (`https://maps.googleapis.com/maps/api/js?v=weekly`) throws a script error, and `google` stays undefined. **The current Google Maps JS API does not run in Chromium 51.** Since Google serves the current version when a retired one is requested, no version pin or API key can bring the Google path back. This is the decisive argument for the shim.

**Loading paths available to the shim**

| Path | Result |
|---|---|
| Script through Lightroom's proxy (`http://app-storage:51000/cache://https%3A//cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js`) | Loads, and Leaflet 1.9.4 evaluates. |
| Script loaded directly from the CDN (`https://cdn.jsdelivr.net/...`) | Loads, and Leaflet 1.9.4 evaluates. |
| XHR from the page to the proxy | Blocked, since the page origin is `adobe.com` and the proxy is `app-storage:51000`. This is not needed. |

Consequence for Phase 3: a single string patch that replaces the Google script URL with the shim URL is enough, through the proxy or directly. Leaflet 1.9.x runs in this engine.

**Leaflet rendering test (script D)**
- Leaflet 1.9.4 renders inside the map view. Dragging, mouse-wheel zoom, double-click zoom and click events, including `latlng`, all work in Lightroom's CEF view.
- Tile sources tested without a key:

  | Source | Result |
  |---|---|
  | OSM standard | Works. |
  | Esri World Imagery | Works. |
  | OpenTopoMap | Works. Native zoom stops at 17, so the shim must set `maxNativeZoom`, or report `maxZoom = 17` for the terrain map type. |
  | CARTO light/dark | **Unusable.** The tiles load with no errors but show an "API key required" placeholder. Leaflet's `tileload`/`tileerror` events can't detect this. |

- Leaflet's default marker icon appeared broken. This happens because its image path is detected from `leaflet.css`, which had not finished loading. It doesn't matter for the shim, which will inline the CSS and use Adobe's own pin images.
- **The navigation hazard is confirmed.** Clicking an attribution link navigated the whole map view to leafletjs.com, and **Reload Map** did not recover it.
  - Fix, from `LocationView` ~line 1913: the CEF view's `navigate` hook returns `"AgBrowseInExternalBrowser"` for URLs matching the Lua patterns at line 554–556, such as `^http://maps.google.com/maps%?`.
  - Patching one of those pattern strings to `^https://` should send every HTTPS link to the system browser. The map page itself is `http://adobe.com/…` and would not be affected.
  - This assumes `navigate` only fires for top-level navigations, which needs checking.
  - As a fallback, the shim can render the attribution as plain text.
- **Risk:** every Lightroom user's tile requests carry the same `Referer: http://adobe.com/lightroom_blank.html`. If usage grew, OSM's tile servers could block that referer as a single heavy application. The shim should therefore make tile URLs configurable.

## 9. Tile source mapping (decided after script E)

All of the sources below work without a key in Lightroom's CEF view.

| Lightroom map type | Primary source | Max zoom | Fallback |
|---|---|---|---|
| `ROADMAP` | OSM standard `tile.openstreetmap.org` | 19 | — |
| `SATELLITE` | Esri `World_Imagery` | 19 | — |
| `HYBRID` (the Lightroom default) | Esri `World_Imagery` with `Reference/World_Transportation` and `Reference/World_Boundaries_and_Places` overlays | 19 | Imagery without labels |
| `TERRAIN` | OpenTopoMap | 17 | OSM standard |
| `lrLight` | OSM standard with a CSS filter (`-webkit-filter: grayscale(.85) brightness(1.08) contrast(.9)`) | 19 | Esri `Canvas/World_Light_Gray_Base` (native zoom 16) |
| `lrDark` | OSM standard with a CSS filter (`-webkit-filter: invert(1) hue-rotate(180deg) grayscale(.7) brightness(.85) contrast(.9)`) | 19 | Esri `Canvas/World_Dark_Gray_Base` (native zoom 16) |

Notes:

- **Why CSS-filtered OSM for Light and Dark:** Esri's grey canvases only go to native zoom 16, which is not enough detail for geotagging at street level. The filtered OSM tiles keep full detail to zoom 19. They also reuse the same OSM tiles as `ROADMAP`, so they don't add another provider. The filter values are a first guess and can be tuned in the harness. Chromium 51 needs the `-webkit-filter` prefix.
- **Dependence on Esri:** because `HYBRID` is the default, most traffic will go to Esri. Esri's terms of use for these services need to be checked before release.
- **Configurable sources:** all tile URLs should live in a single configuration table inside the shim, so users can switch providers. If OSM ever blocks the shared Referer, or Esri tightens its terms, that is then a one-line change.
- **Attribution:** use plain text or links that open in the external browser (see section 8). Required wording:
  - OSM-based layers: "© OpenStreetMap contributors".
  - Esri layers: "Esri" plus the source credits.
  - OpenTopoMap: "© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)".
