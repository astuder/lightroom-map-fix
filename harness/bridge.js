/*
 * Harness bridge, injected at the top of the reconstructed map page (build/map.html).
 * Plays the part of Lightroom's CEF host inside the page:
 *  - hosteval(js): the native function the page uses to call back into Lua
 *  - window.__harnessInit: initial position, zoom and map type that Lua would bake into the page
 *  - window.__harnessApiUrl: URL of the maps API script (Google, or the shim)
 *
 * Runs inside the page, so it must stay ES5 (Lightroom's CEF is Chromium 51).
 */
(function () {
	var host = null;
	try {
		if (window.parent && window.parent !== window) host = window.parent.lrHarness || null;
	} catch (e) {
		host = null;
	}

	// which of Lightroom's map views this page is: the main map or the navigator map
	var view = /navigator\.html/.test(window.location.pathname) ? "navigator" : "map";

	var init = host ? host.init(view) : { lat: 47.6747, lng: -122.1613, zoom: 13, modeName: "hybrid" };
	var modeName = init.modeName;
	var standardIds = { roadmap: "ROADMAP", satellite: "SATELLITE", hybrid: "HYBRID", terrain: "TERRAIN" };

	window.__harnessInit = { lat: init.lat, lng: init.lng, zoom: init.zoom };
	// evaluated by the page after the maps API has loaded, so google.maps exists by then
	Object.defineProperty(window.__harnessInit, "mode", {
		get: function () {
			return standardIds[modeName] ? google.maps.MapTypeId[standardIds[modeName]] : modeName;
		}
	});

	window.__harnessApiUrl = host ? host.apiUrl(view) : "";

	// optional settings for the shim, e.g. a local Leaflet copy (?leafletBase=...)
	var shimConfig = host && host.shimConfig ? host.shimConfig() : null;
	// copied with JSON so that the objects belong to this page (instanceof checks work)
	if (shimConfig) window.LR_MAP_SHIM_CONFIG = JSON.parse(JSON.stringify(shimConfig));

	window.hosteval = function (js) {
		if (host) host.hosteval(js, view);
		else if (window.console) console.log("hosteval: " + js);
	};

	window.__harnessReportException = function (ex) {
		if (host && ex) host.exception(ex.name, ex.message, ex.stack, view);
	};

	// Adobe's window.onerror only reports the message. This listener also captures the stack.
	window.addEventListener("error", function (e) {
		if (!host) return;
		var err = e.error;
		host.exception(err ? err.name : "Error", e.message,
			(err && err.stack) || ((e.filename || "?") + ":" + (e.lineno || "?")), view);
	});
})();
