# Testing the shim in Lightroom

This checklist is for testing a patched Lightroom 6.14 before a release. Until a release tag exists, the patch's jsDelivr URL (`@1`) doesn't resolve yet. For testing before the first release, use one of two options:

- **Point the patch at a test URL.** Replace `@1` in the patch file with a test tag, for example `@v1.0.0-rc1`, or with a commit hash.
- **Keep the patch and override it.** Leave the patch as it is, and set `api_version` in `config.lua` to a URL that serves the shim. This tests the `v=` mechanism at the same time.

  This path still needs the patched `@1` URL to load first, so it only works once some `1.x` tag exists.

## Inspecting the map page

With `debugPanel = true` in `config.lua`, the Debug panel's **Run Script** button can run this. It shows the shim and Leaflet versions and the script URLs in a white box over the map:

```js
(function () {
	var d = document.createElement("pre");
	d.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;background:#fff;color:#000;font:12px monospace;padding:6px;";
	var s = [];
	for (var i = 0; i < document.scripts.length; i++) if (document.scripts[i].src) s.push(document.scripts[i].src);
	d.textContent = "shim " + (window.google && google.maps.shimVersion) + "\nLeaflet " + (window.L && L.version) + "\n" + s.join("\n");
	document.body.appendChild(d);
})();
```

The debug panel's **Reload Map** button does nothing in Lightroom 6.14. To remove the box, run this:

```js
(function () {
	var all = document.querySelectorAll("body > *");
	for (var i = 0; i < all.length; i++) {
		if (all[i].style.zIndex === "2147483647") all[i].parentNode.removeChild(all[i]);
	}
})();
```

To get a completely fresh map page, restart Lightroom. Don't use `location.reload()`: the page's address is a placeholder on adobe.com, so a reload would try to load that from adobe.com instead of Lightroom's map page.

## Checklist

**Map**
- [ ] The map appears, with no "Map is offline" screen and no error dialog.
- [ ] All six map styles work: Hybrid, Road, Satellite, Terrain, Light, Dark. Terrain stops zooming in at level 17.
- [ ] Zooming works with the slider, the mouse wheel, double-click, and drag-zoom (Ctrl or Cmd plus drag).
- [ ] Panning works, including across the 180° meridian, for example near Fiji.

**Photos**
- [ ] Pins and clusters appear, and the cluster numbers are correct.
- [ ] Clicking a pin or cluster selects the photos in the filmstrip, and the popups open.
- [ ] Dragging photos from the filmstrip onto the map assigns their location at the drop point.
- [ ] Dragging an existing pin moves the photo. With *Lock markers* on, pins can't be dragged.

**Saved locations and tracklogs**
- [ ] Creating, moving and resizing a saved location (preset) works, and a private location is shown differently.
- [ ] A loaded GPX tracklog draws as a line.

**Navigator panel (left)**
- [ ] The zoom box follows the main map.
- [ ] Dragging the box moves the main map.
- [ ] Clicking elsewhere in the navigator moves the main map there.

**Geocoding**
- [ ] The search field finds places, and the map jumps to them.
- [ ] The address of the selected photo appears on the map.
- [ ] With the catalog setting enabled, city, state and country are filled in for photos with GPS data (reverse geocoding).
- [ ] Geocoding many photos (for example 50 at once) completes. It is expected to take about one second per photo.

**Offline and recovery**
- [ ] With the network disconnected and Lightroom restarted, the Map module shows "Map is offline".
- [ ] After reconnecting: does the map come back by itself, or only after switching modules or restarting Lightroom? Note which.

**Configuration**
- [ ] `api_version = "vX.Y.Z"` loads that release. The script list shows the `@vX.Y.Z` URL.
- [ ] `api_version = "https://…/mapfix-shim.js"` loads the self-hosted copy.
- [ ] A wrong `api_version` URL shows "Map is offline" rather than an empty map.
- [ ] With Nominatim blocked (hosts file: `127.0.0.1 nominatim.openstreetmap.org`), a search from the map's search field writes a line to `LocationViewController.log`. The line starts with `ERROR (mapfix-shim` and includes the reason and the tile servers' state.
- [ ] With one tile server blocked, a message naming that server appears on the map for map styles that use it, and disappears after switching to a style whose tiles load. One way to block a server: an entry like `127.0.0.1 server.arcgisonline.com` in the hosts file.

**Updates (after the first two releases)**
- [ ] After tagging a newer `1.x`, Lightroom picks it up once jsDelivr has refreshed `@1`, as shown by `shim` in the inspector above.

  If Lightroom keeps showing the old version for days, its resource proxy is probably caching the script. That would need a small loader file; see the Phase 3 notes.

## Platforms

- [ ] Windows
- [ ] Mac
