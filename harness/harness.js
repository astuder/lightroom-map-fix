/*
 * Lightroom Map module harness: plays the part of Lightroom's Lua side.
 *
 * - provides hosteval() to the map page (via bridge.js) and dispatches the page's
 *   callbacks (myCallback.onInitMap, onMarkerClick, ...) to the handlers below
 * - sends commands into the page the way Lightroom does (callScript / pcallScript /
 *   callScriptWithCallback), using the page's own functions (batchUpdateMarkers,
 *   showLocationPreset, ...) and the google.maps API
 *
 * This file runs in the harness page (modern browser). Code sent INTO the map page
 * must stay ES5, since it has to run in Lightroom's Chromium 51 as well.
 */
"use strict";

const params = new URLSearchParams(location.search);
const cfg = {
	api: params.get("api") || "shim",
	key: params.get("key") || "",
	lat: parseFloat(params.get("lat") || "47.6747"),
	lng: parseFloat(params.get("lng") || "-122.1613"),
	zoom: parseInt(params.get("zoom") || "13", 10),
	mode: params.get("mode") || "hybrid",
	leafletBase: params.get("leafletBase") || "",   // e.g. /shim/vendor/leaflet/ for an offline copy
	v: params.get("v") || "",                       // like config.lua locationModule.api_version
	proxy: params.get("proxy") || "",               // "always": route tiles and geocoding through serve.py's /cache://
};

// The shim URL mimics the patched non-premiere URL that Lightroom builds:
// <shim>?sensor=false&v=3.52[&v=<api_version>]&callback=initialize&region=<language>
const API_URLS = {
	shim: () => "/shim/mapfix-shim.js?sensor=false&v=3.52" + (cfg.v ? "&v=" + cfg.v : "") + "&callback=initialize&region=EN",
	google: () => "https://maps.googleapis.com/maps/api/js?v=weekly&callback=initialize" +
		(cfg.key ? "&key=" + encodeURIComponent(cfg.key) : ""),
	none: () => "",
};

// Callbacks that fire continuously; hidden from the log unless the checkbox is set.
const NOISY = new Set(["onMapMouseMove", "onBoundsChanged", "onCenterChanged", "onTrackMouseMove",
	"onMarkerDrag", "progressCallback", "clearJSResults", "sendJSResults", "onMapMouseDown", "onMapMouseUp"]);

const $ = (id) => document.getElementById(id);
const frames = { map: $("mapFrame"), navigator: $("navFrame") };
const J = (v) => JSON.stringify(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (v, n = 6) => (typeof v === "number" ? +v.toFixed(n) : v);

// ---------------------------------------------------------------------------
// State that Lightroom's Lua side keeps
// ---------------------------------------------------------------------------

const state = {
	initialized: false,
	errors: 0,
	zoom: cfg.zoom,
	mapType: "google.maps.MapTypeId.HYBRID",
	locked: false,
	wrapped: false,
	markers: new Map(),     // id -> {id, lat, lng, title, isSearch, selected}
	nextId: 1001,
	pending: new Map(),     // callScriptWithCallback id -> {resolve, timer}
	nextCallbackId: 1,
	initTimer: null,
	bounds: null,           // main map bounds from onBoundsChanged: [neLat, neLng, swLat, swLng]
	nav: { initialized: false, syncTimer: null },
};

// ---------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------

// The log collapses repeated messages and keeps at most MAX_LOG_LINES entries, so an error
// that repeats on every animation frame can't freeze the harness.
const MAX_LOG_LINES = 2000;
const logState = { lastKey: null, lastEl: null, count: 0 };

function log(kind, text) {
	const box = $("log");
	const key = kind + "\u0000" + text;
	if (key === logState.lastKey && logState.lastEl && logState.lastEl.parentNode) {
		logState.count++;
		let badge = logState.lastEl.querySelector(".rep");
		if (!badge) {
			badge = document.createElement("b");
			badge.className = "rep";
			logState.lastEl.insertBefore(badge, logState.lastEl.childNodes[1]);
		}
		badge.textContent = `[×${logState.count}] `;
		return;
	}
	const el = document.createElement("div");
	el.className = kind;
	const t = new Date().toISOString().substr(11, 12);
	el.innerHTML = `<span class="t">${t}</span> `;
	el.appendChild(document.createTextNode(text));
	const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
	box.appendChild(el);
	while (box.childNodes.length > MAX_LOG_LINES) box.removeChild(box.firstChild);
	if (atBottom) box.scrollTop = box.scrollHeight;
	logState.lastKey = key;
	logState.lastEl = el;
	logState.count = 1;
}

function fmtArgs(args) {
	return args.map((a) => (typeof a === "string" ? J(a.length > 300 ? a.substr(0, 300) + "…" : a) : String(a))).join(", ");
}

function updateStatus() {
	const sel = [...state.markers.values()].filter((m) => m.selected).length;
	$("status").innerHTML =
		`API <b>${cfg.api}</b>${cfg.leafletBase ? " (Leaflet from " + cfg.leafletBase + ")" : ""}${cfg.proxy ? " · proxy " + cfg.proxy : ""} · initialized <b>${state.initialized}</b> · errors <b>${state.errors}</b> · ` +
		`zoom <b>${state.zoom}</b> · photos <b>${state.markers.size}</b> (selected ${sel}) · ` +
		`locked <b>${state.locked}</b>`;
}

let statusTimer = null;
function scheduleStatus() {
	if (statusTimer) return;
	statusTimer = setTimeout(() => { statusTimer = null; updateStatus(); }, 200);
}

function banner(text) {
	const b = $("banner");
	b.textContent = text;
	b.style.display = text ? "block" : "none";
}

// ---------------------------------------------------------------------------
// Host interface used by bridge.js inside the map page
// ---------------------------------------------------------------------------

window.lrHarness = {
	// the navigator map starts like Lightroom creates it: zoom 0 at 0,0
	init: (view) => (view === "navigator" ? { lat: 0, lng: 0, zoom: 0, modeName: cfg.mode === "satellite" ? "hybrid" : cfg.mode }
		: { lat: cfg.lat, lng: cfg.lng, zoom: cfg.zoom, modeName: cfg.mode }),
	apiUrl: () => API_URLS[cfg.api](),
	shimConfig: () => {
		const c = {};
		if (cfg.leafletBase) {
			const base = cfg.leafletBase.replace(/\/?$/, "/");
			c.leaflet = { js: base + "leaflet.js", jsIntegrity: "", css: base + "leaflet.css", cssIntegrity: "" };
		}
		// like Lightroom on Mac: requests go through the resource proxy (here: serve.py)
		if (cfg.proxy) c.proxy = { mode: cfg.proxy, prefix: location.origin + "/cache://" };
		return Object.keys(c).length ? c : null;
	},
	hosteval(js, view) {
		// js looks like: myCallback.onMapClick( 47.1, -122.3 )
		// Lightroom handles these asynchronously, so do the same to avoid re-entrancy.
		setTimeout(() => {
			try {
				new Function("myCallback", "return (" + js + ");")(view === "navigator" ? navCallback : myCallback);
			} catch (e) {
				log("err", "hosteval could not evaluate: " + js + " -> " + e.message);
			}
		}, 0);
	},
	exception(name, message, stack, view) {
		if (errorStorm("exception:" + message)) return;
		log("err", `${view === "navigator" ? "[nav] " : ""}exception in map page: ${name}: ${message}\n${stack || ""}`);
	},
};

// ---------------------------------------------------------------------------
// Callbacks from the page (what Lightroom's Lua handlers would do)
// ---------------------------------------------------------------------------

const handlers = {
	onInitMap() {
		state.initialized = true;
		clearTimeout(state.initTimer);
		banner("");
		afterInit();
	},
	onError(message, name, line, stack) {
		state.errors++;
		if (errorStorm("onError:" + message)) return;
		log("err", `onError: ${name || ""} ${message || ""}${line ? " (line " + line + ")" : ""}\n${stack || ""}`);
		banner(`JavaScript error reported to Lightroom (${state.errors}). Lightroom would now switch to the offline screen.`);
	},
	sendJSResults(id, ...values) {
		const p = state.pending.get(id);
		if (p) {
			state.pending.delete(id);
			clearTimeout(p.timer);
			if (values[0] === "__error__") p.reject(new Error("script failed: " + values[1]));
			else p.resolve(values);
		}
	},
	onZoomChanged(zoom) { state.zoom = zoom; scheduleNavigatorSync(); },
	onBoundsChanged(neLat, neLng, swLat, swLng) { state.bounds = [ neLat, neLng, swLat, swLng ]; scheduleNavigatorSync(); },
	onMarkerClick(id, x, y, isSearch) { if (!isSearch) selectOnly([id]); },
	onClusterMarkersClick(json) {
		try { selectOnly(JSON.parse(json)); } catch (e) { log("err", "bad cluster JSON: " + json); }
	},
	onMarkerDragEnd(lat, lng, id) {
		// Lightroom writes the new GPS position and then moves the marker.
		const m = state.markers.get(id);
		if (m) { m.lat = lat; m.lng = lng; batch({ move: [{ id, lat, lng }] }); }
	},
	progressCallback(amount, total) {
		if (total > 0 && amount >= total) log("cb", `progressCallback: clustering done (${total} markers)`);
	},
};

// Returns true if this error message was already logged more than 5 times in the last
// 2 seconds; such repeats are only counted (shown once per second as a summary line).
const storms = new Map();
function errorStorm(key) {
	const now = Date.now();
	let s = storms.get(key);
	if (!s || now - s.start > 2000) {
		if (s && s.suppressed) log("err", `… ${s.suppressed} more of: ${key.substr(0, 160)}`);
		s = { start: now, count: 0, suppressed: 0, lastReport: now };
		storms.set(key, s);
	}
	s.count++;
	if (s.count <= 5) return false;
	s.suppressed++;
	if (now - s.lastReport > 1000) {
		s.lastReport = now;
		log("err", `… error repeating: ${s.suppressed} times so far: ${key.substr(0, 160)}`);
		s.suppressed = 0;
	}
	return true;
}

const myCallback = new Proxy(handlers, {
	get(target, name) {
		return (...args) => {
			if (name !== "onError" && ($("logNoisy").checked || !NOISY.has(name))) log("cb", `${String(name)}(${fmtArgs(args)})`);
			if (typeof target[name] === "function") target[name](...args);
			scheduleStatus();
		};
	},
});

// Callbacks from the navigator page (LocationNavigatorView)
const navHandlers = {
	onInitMap() {
		state.nav.initialized = true;
		navSnippets().then((s) => {
			callScript(s.init, true, "navigator");
			scheduleNavigatorSync();
		}).catch((e) => log("err", "[nav] " + e.message));
	},
	onError(message, name, line, stack) {
		state.errors++;
		if (errorStorm("nav onError:" + message)) return;
		log("err", `[nav] onError: ${name || ""} ${message || ""}${line ? " (line " + line + ")" : ""}\n${stack || ""}`);
		banner(`JavaScript error reported to Lightroom (${state.errors}). Lightroom would now switch to the offline screen.`);
	},
	sendJSResults(id, ...values) { handlers.sendJSResults(id, ...values); },
	// clicking the navigator or dropping its zoom box moves the main map there
	onMapClick(lat, lng) { callScript(`setCenter( ${lat}, ${lng}, false );`); },
};

const navCallback = new Proxy(navHandlers, {
	get(target, name) {
		return (...args) => {
			if (name !== "onError" && ($("logNoisy").checked || !NOISY.has(name))) log("cb", `[nav] ${String(name)}(${fmtArgs(args)})`);
			if (typeof target[name] === "function") target[name](...args);
		};
	},
});

let navSnippetCache = null;
function navSnippets() {
	if (!navSnippetCache) navSnippetCache = fetch("build/navigator-snippets.json").then((r) => {
		if (!r.ok) throw new Error("build/navigator-snippets.json missing, run build_harness.py again");
		return r.json();
	});
	return navSnippetCache;
}

// What LocationNavigatorView does when the main map moves: keep the navigator 3 to 6 zoom
// levels further out, centered on the main map, and show the main map's bounds as a box.
function scheduleNavigatorSync() {
	if (!state.nav.initialized || state.nav.syncTimer) return;
	state.nav.syncTimer = setTimeout(() => {
		state.nav.syncTimer = null;
		syncNavigator().catch((e) => log("err", "[nav] sync: " + e.message));
	}, 250);
}

async function syncNavigator() {
	if (!state.nav.initialized || !state.initialized) return;
	if (!state.bounds) {
		// no bounds_changed yet (the map hasn't moved since it was created): ask the map
		state.bounds = await query("var b = map.getBounds(), ne = b.getNorthEast(), sw = b.getSouthWest(); " +
			"RESULT( ne.lat(), ne.lng(), sw.lat(), sw.lng() );");
	}
	const s = await navSnippets();
	const [ neLat, neLng, swLat, swLng ] = state.bounds;
	const [ navZoom, dragging ] = await query("RESULT( map.getZoom(), !!map.dragging );", 3000, "navigator");
	if (dragging) return;
	let offset = state.zoom - navZoom;
	if (offset < 3) offset = 4;
	else if (offset > 6) offset = 5;
	const c = await center();
	callScript(`map.setZoom( ${Math.max(1, state.zoom - offset)} );\n` +
		`map.setCenter( new google.maps.LatLng( ${c.lat}, ${c.lng} ) );`, true, "navigator");
	if (state.zoom <= 3) {
		callScript(s.hide, true, "navigator");
	} else {
		const f = (v) => Number(v).toFixed(6);
		const js = s.update.replace("%f", f(swLng)).replace("%f", f(neLat)).replace("%f", f(neLng))
			.replace("%f", f(swLat)).replace("%s", "false");   // enforceMinimum is off in Lightroom 6.14
		callScript(js, true, "navigator");
	}
}

// ---------------------------------------------------------------------------
// Calling into the page (Lightroom: callScript / pcallScript / callScriptWithCallback)
// ---------------------------------------------------------------------------

function pageEval(code, view = "map") {
	const w = frames[view].contentWindow;
	if (!w) throw new Error(view + " page not loaded");
	return w.eval(code);
}

// Like Lightroom's pcallScript: exceptions are reported to Lua through onError.
function callScript(js, quiet, view = "map") {
	if (!quiet) log("cmd", (view === "navigator" ? "[nav] " : "") + (js.length > 400 ? js.substr(0, 400) + " …" : js));
	const wrapped = "try {\n" + js + "\n} catch ( ex ) {\n" +
		"\tif ( window.__harnessReportException ) __harnessReportException( ex );\n" +
		"\tvar info = getStackTrace( ex );\n" +
		"\tcallCallback( \"onError\", info.message, info.name, info.line, info.stacktrace );\n}";
	try {
		pageEval(wrapped, view);
	} catch (e) {
		log("err", "could not run script in page: " + e.message);
	}
}

// Like callScriptWithCallback: RESULT(a, b, ...) in js sends values back to the harness.
function query(js, timeoutMs = 5000, view = "map") {
	const id = "cb" + state.nextCallbackId++;
	const code = "try {\n" + js.replace(/RESULT\(/g, `callCallback( "sendJSResults", "${id}", `) +
		`\n} catch ( ex ) {\n\tcallCallback( "sendJSResults", "${id}", "__error__", ex.name + ": " + ex.message );\n\tthrow ex;\n}`;
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			state.pending.delete(id);
			reject(new Error("no result within " + timeoutMs + " ms"));
		}, timeoutMs);
		state.pending.set(id, { resolve, reject, timer });
		callScript(code, true, view);
	});
}

// ---------------------------------------------------------------------------
// Lightroom-side operations
// ---------------------------------------------------------------------------

function batch({ del = [], add = [], move = [], sel = [], desel = [] } = {}) {
	callScript("markerClusterer.setReady_( false );\n" +
		`batchUpdateMarkers( ${state.locked}, ${J(del.map((id) => ({ id })))}, ${J(add)}, ${J(move)}, ${J(sel)}, ${J(desel)} );`);
	updateStatus();
}

function afterInit() {
	// what Lightroom does once the map reports onInitMap
	scheduleNavigatorSync();
	callScript(`markerClusterer.setMapIsWrapped( ${state.wrapped} );`);
	setMapType(state.mapType);
	callScript("checkMaxZoom();");
	addMarkers(150, 3);
}

async function center() {
	try {
		const [lat, lng] = await query("var c = map.getCenter(); RESULT( c.lat(), c.lng() );");
		return { lat, lng };
	} catch (e) {
		return { lat: cfg.lat, lng: cfg.lng };
	}
}

function gauss() {
	return (Math.random() + Math.random() + Math.random() + Math.random() - 2) / 2;
}

async function addMarkers(n, spreadKm = 2) {
	const c = await center();
	const add = [];
	for (let i = 0; i < n; i++) {
		// every 10th photo duplicates the previous position (group clusters)
		const prev = add[add.length - 1];
		const dup = prev && i % 10 === 0;
		const lat = dup ? prev.lat : c.lat + gauss() * spreadKm / 111;
		const lng = dup ? prev.lng : c.lng + gauss() * spreadKm / (111 * Math.cos(c.lat * Math.PI / 180));
		const m = { id: state.nextId++, lat: round(lat), lng: round(lng), title: `IMG_${state.nextId}.jpg`, isSearch: false, selected: false };
		state.markers.set(m.id, m);
		add.push(m);
	}
	batch({ add });
}

async function addGroup(n = 6) {
	const c = await center();
	const add = [];
	for (let i = 0; i < n; i++) {
		const m = { id: state.nextId++, lat: round(c.lat), lng: round(c.lng), title: `GROUP_${i}.jpg`, isSearch: false, selected: false };
		state.markers.set(m.id, m);
		add.push(m);
	}
	batch({ add });
}

function photoIds() {
	return [...state.markers.values()].filter((m) => !m.isSearch).map((m) => m.id);
}

function pick(arr, n) {
	const copy = arr.slice();
	const out = [];
	while (copy.length && out.length < n) out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0]);
	return out;
}

function selectOnly(ids) {
	const want = new Set(ids);
	const sel = [], desel = [];
	for (const m of state.markers.values()) {
		if (want.has(m.id) && !m.selected) { m.selected = true; sel.push(m.id); }
		else if (!want.has(m.id) && m.selected) { m.selected = false; desel.push(m.id); }
	}
	if (sel.length || desel.length) batch({ sel, desel });
}

function moveRandom(n = 3) {
	const move = pick(photoIds(), n).map((id) => {
		const m = state.markers.get(id);
		m.lat = round(m.lat + gauss() * 0.004);
		m.lng = round(m.lng + gauss() * 0.006);
		return { id, lat: m.lat, lng: m.lng };
	});
	batch({ move });
}

function deleteIds(ids) {
	ids.forEach((id) => state.markers.delete(id));
	batch({ del: ids });
}

function toggleLock() {
	state.locked = !state.locked;
	callScript(`(function () {
		var locked = ${state.locked};
		for ( var imageId in markersMap ) {
			var marker = markersMap[ imageId ];
			if ( marker != null ) {
				marker.setDraggable( !locked );
				marker.locked = locked;
				if ( marker.selected )
					marker.overIcon = locked ? selectedMarkerImageOverReadOnly : selectedMarkerImageOver;
				else
					marker.overIcon = locked ? normalMarkerImageOverReadOnly : normalMarkerImageOver;
			}
		}
		markerClusterer.updateClustersAsNeeded( true );
	})();`);
	updateStatus();
}

function clearViaClusterer() {
	state.markers.clear();
	callScript(`markerClusterer.clearMarkers();
		for ( var imageId in markersMap ) {
			var marker = markersMap[ imageId ];
			if ( marker != null ) { marker.setVisible( false ); marker.setMap( null ); }
			markersMap[ imageId ] = null;
		}
		markersMap = new Array();
		clickedCluster = null;
		dragDropTargetCluster = null;`);
	updateStatus();
}

function setMapType(expr) {
	state.mapType = expr;
	$("mapType").value = expr;
	callScript(`map.setMapTypeId( ${expr} );\nconfigureDragZoom();`);
	return query("RESULT( getMaxZoom() );").then(([z]) => { log("info", `max zoom for ${expr}: ${z}`); return z; });
}

async function zoomBy(delta) {
	const [z] = await query("RESULT( map.getZoom() );");
	callScript(`map.setZoom( ${z + delta} );`);
}

async function addTrack(points = 60) {
	const c = await center();
	const path = [];
	let lat = c.lat, lng = c.lng;
	for (let i = 0; i < points; i++) {
		lat += gauss() * 0.0015 + 0.0004;
		lng += gauss() * 0.0015 + 0.0006;
		path.push(`new google.maps.LatLng( ${round(lat)}, ${round(lng)} )`);
	}
	callScript(trackScript(`new google.maps.Polyline( { path: [ ${path.join(", ")} ], geodesic: true, strokeColor: COLOR, strokeOpacity: OPACITY, strokeWeight: WEIGHT, zIndex: Z } )`));
}

async function addPointTrack() {
	const c = await center();
	callScript(trackScript(`new google.maps.Circle( { center: new google.maps.LatLng( ${round(c.lat)}, ${round(c.lng)} ), radius: 0.5, geodesic: true, fillOpacity: 0, strokeColor: COLOR, strokeOpacity: OPACITY, strokeWeight: WEIGHT, zIndex: Z } )`));
}

// A tracklog is a shadow line plus the colored line, both with mouse listeners (as in Lightroom).
function trackScript(ctor) {
	const make = (color, opacity, weight, z) => ctor.replace("COLOR", J(color)).replace("OPACITY", opacity)
		.replace("WEIGHT", weight).replace("Z", z);
	return `(function () {
		if ( tracks == null ) tracks = [];
		var shadow = ${make("#000000", 0.3, 6, 1)};
		var track = ${make("#0459c8", 0.9, 4, 2)};
		var lines = [ shadow, track ];
		for ( var i = 0; i < lines.length; i++ ) {
			(function ( line ) {
				google.maps.event.addListener( line, 'mouseover', function ( e ) { callCallback( "onTrackMouseOver", e.latLng.lat(), e.latLng.lng() ); } );
				google.maps.event.addListener( line, 'mousemove', function ( e ) { callCallback( "onTrackMouseMove", e.latLng.lat(), e.latLng.lng() ); } );
				google.maps.event.addListener( line, 'mouseout', function ( e ) { callCallback( "onTrackMouseOut", e.latLng.lat(), e.latLng.lng() ); } );
				google.maps.event.addListener( line, 'rightclick', function ( e ) { callCallback( "onTrackRightClick", e.latLng.lat(), e.latLng.lng() ); } );
				line.setMap( map );
				tracks.push( line );
			})( lines[ i ] );
		}
	})();`;
}

function clearTracks() {
	callScript(`if ( tracks != null ) {
		for ( var i = 0; i < tracks.length; i++ ) tracks[ i ].setMap( null );
	}
	tracks = null;`);
}

async function showPreset(readOnly, isPrivate) {
	const c = await center();
	callScript(`showLocationPreset( ${c.lat}, ${c.lng}, 400, ${readOnly}, false, ${isPrivate} );`);
}

async function dragZoom(on) {
	callScript(`if ( map != null && map.getDragZoomObject != null ) {
		var controller = map.getDragZoomObject();
		if ( controller != null ) {
			controller.hotKeyDown_ = ${on};
			google.maps.event.trigger( controller, ${on} ? "activate" : "deactivate" );
			controller.onMouseMove_( { pageX: 1, pageY: 1 } );
		}
	}`);
}

async function dropAtCenter() {
	// simulates dragging a photo from the filmstrip onto the map center
	const [lat, lng, target] = await query(`var w = document.getElementById( "map_canvas" ).offsetWidth;
		var h = document.getElementById( "map_canvas" ).offsetHeight;
		var ll = viewPointToLocation( new google.maps.Point( w / 2, h / 2 ) );
		dragDropTargetCluster = markerClusterer.canAcceptMarkerDropImp( ll, false, null );
		var t = dragDropTargetCluster ? dragDropTargetCluster.getCenter() : null;
		dragDropTargetCluster = null;
		RESULT( (t || ll).lat(), (t || ll).lng(), t != null );`);
	log("info", `drop at ${round(lat)}, ${round(lng)}${target ? " (snapped to cluster)" : ""}`);
	const m = { id: state.nextId++, lat: round(lat), lng: round(lng), title: "DROPPED.jpg", isSearch: false, selected: true };
	for (const o of state.markers.values()) o.selected = false;
	state.markers.set(m.id, m);
	batch({ add: [m] });
}

async function projectionCheck() {
	const [lat, lng, px, py, blat, blng, w, h, nex, ney] = await query(`var c = map.getCenter();
		var p = locationToViewPoint( c );
		var back = p ? viewPointToLocation( p ) : null;
		var b = map.getBounds();
		var ne = b ? locationToViewPoint( b.getNorthEast() ) : null;
		var el = document.getElementById( "map_canvas" );
		RESULT( c.lat(), c.lng(), p ? p.x : null, p ? p.y : null, back ? back.lat() : null, back ? back.lng() : null,
			el.offsetWidth, el.offsetHeight, ne ? ne.x : null, ne ? ne.y : null );`);
	const problems = [];
	if (px == null) problems.push("locationToViewPoint returned nothing");
	else {
		if (Math.abs(px - w / 2) > 1 || Math.abs(py - h / 2) > 1) problems.push(`center maps to (${round(px, 1)}, ${round(py, 1)}), expected (${w / 2}, ${h / 2})`);
		if (blat == null || Math.abs(blat - lat) > 1e-6 || Math.abs(blng - lng) > 1e-6) problems.push(`round trip gives ${blat}, ${blng} instead of ${lat}, ${lng}`);
		if (nex == null || Math.abs(nex - w) > 2 || Math.abs(ney) > 2) problems.push(`bounds NE maps to (${nex}, ${ney}), expected (${w}, 0)`);
	}
	log(problems.length ? "err" : "ok", "projection check: " + (problems.length ? problems.join("; ") : "OK"));
	return problems.length === 0;
}

function geocodeScript(requestJs) {
	return `var request = ${requestJs};
		geocoder.geocode( request, function ( results, status ) {
			var out = [];
			for ( var i = 0; results && i < results.length && i < 3; i++ ) {
				var r = results[ i ], types = [];
				for ( var c = 0; c < r.address_components.length; c++ )
					types.push( r.address_components[ c ].types.join( "/" ) + "=" + r.address_components[ c ].long_name );
				var g = r.geometry, vp = g.viewport || g.bounds;
				out.push( { address: r.formatted_address, lat: g.location.lat(), lng: g.location.lng(),
					viewport: vp ? [ vp.getSouthWest().lat(), vp.getSouthWest().lng(), vp.getNorthEast().lat(), vp.getNorthEast().lng() ] : null,
					components: types } );
			}
			RESULT( status, JSON.stringify( out ) );
		} );`;
}

async function geocode(reverse) {
	const js = reverse ? "{ latLng: map.getCenter(), language: 'en' }"
		: `{ address: ${J($("geoText").value)}, bounds: map.getBounds(), language: 'en' }`;
	const [status, json] = await query(geocodeScript(js), 15000);
	log(status === "OK" ? "ok" : "err", `geocode status ${status}\n${JSON.stringify(JSON.parse(json || "[]"), null, 1)}`);
	return status;
}

async function probe() {
	const [forIn, own, idx, get, version] = await query(`var p = [];
		for ( var k in google.maps.OverlayView.prototype ) p.push( k );
		var id = map ? map.getMapTypeId() : null;
		RESULT( p.join( "," ), Object.getOwnPropertyNames( google.maps.OverlayView.prototype ).join( "," ),
			map ? typeof map.mapTypes[ id ] : "no map", map ? typeof map.mapTypes.get( id ) : "no map",
			String( google.maps.version ) );`);
	log("info", `google.maps.version: ${version}\nOverlayView for-in: [${forIn}]\nOverlayView own: [${own}]\n` +
		`map.mapTypes[id]: ${idx}, map.mapTypes.get(id): ${get}`);
	const ok = /setMap/.test(forIn) && /getProjection/.test(forIn) && idx === "object";
	log(ok ? "ok" : "err", ok ? "probe: Adobe's MarkerClusterer can inherit from OverlayView and read mapTypes[id]"
		: "probe: at least one root-cause candidate applies (see above)");
	return ok;
}

function reloadMap() {
	for (const p of state.pending.values()) clearTimeout(p.timer);
	Object.assign(state, { initialized: false, errors: 0, locked: false, pending: new Map(), bounds: null });
	clearTimeout(state.nav.syncTimer);
	state.nav = { initialized: false, syncTimer: null };
	state.markers.clear();
	banner("");
	log("info", `loading map page, API: ${cfg.api} (${API_URLS[cfg.api]() || "no script"})`);
	frames.map.src = "build/map.html?" + Date.now();
	frames.navigator.src = "build/navigator.html?" + Date.now();
	clearTimeout(state.initTimer);
	state.initTimer = setTimeout(() => {
		if (!state.initialized) {
			const hint = cfg.api === "shim" ? " The shim (/shim/mapfix-shim.js) is only added in Phase 2." : "";
			banner("No onInitMap after 15 s: the maps API script did not load or initialize() failed." + hint);
		}
	}, 15000);
	updateStatus();
}

// ---------------------------------------------------------------------------
// Smoke test
// ---------------------------------------------------------------------------

async function smokeTest() {
	log("info", "=== smoke test ===");
	const results = [];
	async function step(name, fn, settleMs = 700) {
		const before = state.errors;
		let ok = true, note = "";
		try {
			const r = await fn();
			if (r === false) { ok = false; note = "check failed"; }
		} catch (e) {
			ok = false; note = e.message;
		}
		await sleep(settleMs);
		if (state.errors > before) { ok = false; note += (note ? "; " : "") + `${state.errors - before} onError`; }
		results.push({ name, ok, note });
		log(ok ? "ok" : "err", `${ok ? "PASS" : "FAIL"} ${name}${note ? " – " + note : ""}`);
	}

	if (!state.initialized) {
		await step("map initializes (onInitMap)", async () => {
			for (let i = 0; i < 40 && !state.initialized; i++) await sleep(500);
			if (!state.initialized) throw new Error("no onInitMap after 20 s");
		}, 0);
		if (!state.initialized) { log("err", "smoke test aborted"); return; }
		await sleep(1500);
	}
	await step("probe google.maps", probe);
	for (const t of ["google.maps.MapTypeId.ROADMAP", "google.maps.MapTypeId.SATELLITE", "google.maps.MapTypeId.TERRAIN",
		"\"lrLight\"", "\"lrDark\"", "google.maps.MapTypeId.HYBRID"]) {
		await step(`map type ${t}`, async () => typeof (await setMapType(t)) === "number");
	}
	await step("zoom in", () => zoomBy(1));
	await step("zoom out", () => zoomBy(-1));
	await step("add 300 photos", () => addMarkers(300, 4), 2500);
	await step("clusters were built", async () => {
		const [clusters, markers] = await query("RESULT( markerClusterer.clusters_.length, markerClusterer.markers_.length );");
		log("info", `clusters: ${clusters}, markers in clusterer: ${markers}`);
		return clusters > 0 && markers > 0;
	});
	await step("add group (identical location)", () => addGroup(6), 1500);
	await step("select 5 photos", () => selectOnly(pick(photoIds(), 5)));
	await step("deselect all", () => selectOnly([]));
	await step("move 3 photos", () => moveRandom(3), 1200);
	await step("lock", toggleLock);
	await step("unlock", toggleLock);
	await step("bounce a photo", () => callScript(`var m = markersMap[ ${pick(photoIds(), 1)[0]} ]; if ( m && m.setAnimation ) m.setAnimation( google.maps.Animation.BOUNCE );`));
	await step("search result marker", async () => {
		const c = await center();
		const m = { id: state.nextId++, lat: c.lat, lng: c.lng, title: "Search", isSearch: true, selected: false };
		state.markers.set(m.id, m);
		batch({ add: [m] });
		await sleep(500);
		deleteIds([m.id]);
	});
	await step("location preset (editable)", () => showPreset(false, false));
	await step("location preset (read-only)", () => showPreset(true, false));
	await step("location preset (private)", () => showPreset(false, true));
	await step("hide preset", () => callScript("hideLocationPreset();"));
	await step("tracklog", () => addTrack());
	await step("one-point tracklog", () => addPointTrack());
	await step("clear tracks", clearTracks);
	await step("track drop target", async () => { const c = await center(); callScript(`showTrackDropTarget( ${c.lat}, ${c.lng} );`); });
	await step("hide drop target", () => callScript("hideTrackDropTarget();"));
	await step("arrow", async () => { const c = await center(); callScript(`drawArrow( ${c.lat}, ${c.lng}, ${c.lat + 0.01}, ${c.lng + 0.02}, "#fba637", 3 );`); });
	await step("hide arrow", () => callScript("hideArrow();"));
	await step("projection round trip", projectionCheck);
	await step("drop photo at map center", dropAtCenter, 1500);
	await step("pan by 150 px", () => callScript("map.panBy( 150, 0 );"), 1200);
	await step("drag-zoom on/off", async () => { await dragZoom(true); await sleep(300); await dragZoom(false); });
	await step("navigator initializes", async () => {
		for (let i = 0; i < 20 && !state.nav.initialized; i++) await sleep(250);
		if (!state.nav.initialized) throw new Error("no onInitMap from the navigator page");
	}, 1500);
	await step("navigator zoom box shows the main map", async () => {
		await syncNavigator();
		await sleep(800);
		const c = await center();
		const [ onMap, contains, navZoom ] = await query(`var b = map.zoomBoxInner.getBounds();
			RESULT( map.zoomBoxInner.getMap() != null, b != null && b.contains( new google.maps.LatLng( ${c.lat}, ${c.lng} ) ), map.getZoom() );`, 3000, "navigator");
		log("info", `navigator zoom ${navZoom}, zoom box on map: ${onMap}, contains main map center: ${contains}`);
		return onMap && contains;
	});
	await step("dragging the navigator zoom box moves the main map", async () => {
		const before = await center();
		// the same events a mouse drag produces on the navigator: mousedown on the box,
		// mousemove and mouseup on the map
		callScript(`(function () {
			var b = map.zoomBoxInner.getBounds(), c = b.getCenter();
			var dLat = ( b.getNorthEast().lat() - b.getSouthWest().lat() ) * 2;
			var target = new google.maps.LatLng( c.lat() + dLat, c.lng() + dLat * 2 );
			google.maps.event.trigger( map.zoomBoxInner, "mousedown", { latLng: c } );
			google.maps.event.trigger( map, "mousemove", { latLng: target } );
			google.maps.event.trigger( map, "mouseup", { latLng: target } );
		})();`, false, "navigator");
		await sleep(1500);
		const after = await center();
		log("info", `main map center ${round(before.lat, 4)}, ${round(before.lng, 4)} -> ${round(after.lat, 4)}, ${round(after.lng, 4)}`);
		return after.lat > before.lat && after.lng > before.lng;
	}, 1500);
	await step("delete all photos", () => deleteIds(photoIds()), 1500);

	const failed = results.filter((r) => !r.ok);
	log(failed.length ? "err" : "ok", `=== smoke test: ${results.length - failed.length}/${results.length} passed ===`);
}

// ---------------------------------------------------------------------------
// UI wiring
// ---------------------------------------------------------------------------

const commands = {
	smokeTest, reloadMap, probe,
	zoomIn: () => zoomBy(1),
	zoomOut: () => zoomBy(-1),
	jumpTo: () => callScript(`setCenter( ${$("gotoLat").value}, ${$("gotoLng").value}, true );`),
	panTo: () => callScript(`setCenter( ${$("gotoLat").value}, ${$("gotoLng").value}, false );`),
	panBy: () => callScript("map.panBy( 150, 0 );"),
	fitMarkers: () => {
		const ms = [...state.markers.values()];
		if (!ms.length) return;
		const lats = ms.map((m) => m.lat), lngs = ms.map((m) => m.lng);
		callScript(`map.fitBounds( new google.maps.LatLngBounds( new google.maps.LatLng( ${Math.min(...lats)}, ${Math.min(...lngs)} ), ` +
			`new google.maps.LatLng( ${Math.max(...lats)}, ${Math.max(...lngs)} ) ) );`);
	},
	dragZoomOn: () => dragZoom(true),
	dragZoomOff: () => dragZoom(false),
	wrapped: () => { state.wrapped = !state.wrapped; callScript(`markerClusterer.setMapIsWrapped( ${state.wrapped} ); markerClusterer.redraw();`); },
	addMarkers: () => addMarkers(parseInt($("addCount").value, 10) || 100),
	addGroup: () => addGroup(6),
	addSearch: async () => {
		const c = await center();
		const m = { id: state.nextId++, lat: c.lat, lng: c.lng, title: "Search result", isSearch: true, selected: false };
		state.markers.set(m.id, m);
		batch({ add: [m] });
	},
	selectRandom: () => selectOnly(pick(photoIds(), 3)),
	deselectAll: () => selectOnly([]),
	moveRandom: () => moveRandom(3),
	deleteRandom: () => deleteIds(pick(photoIds(), 5)),
	toggleLock,
	bounce: () => callScript(`var m = markersMap[ ${pick(photoIds(), 1)[0]} ]; if ( m && m.setAnimation ) m.setAnimation( google.maps.Animation.BOUNCE );`),
	clearAll: () => deleteIds([...state.markers.keys()]),
	clearClusterer: clearViaClusterer,
	dropAtCenter,
	presetEdit: () => showPreset(false, false),
	presetReadOnly: () => showPreset(true, false),
	presetPrivate: () => showPreset(false, true),
	presetHide: () => callScript("hideLocationPreset();"),
	trackAdd: () => addTrack(),
	trackPoint: addPointTrack,
	trackClear: clearTracks,
	dropTargetShow: async () => { const c = await center(); callScript(`showTrackDropTarget( ${c.lat}, ${c.lng} );`); },
	dropTargetHide: () => callScript("hideTrackDropTarget();"),
	arrowShow: async () => { const c = await center(); callScript(`drawArrow( ${c.lat}, ${c.lng}, ${c.lat + 0.01}, ${c.lng + 0.02}, "#fba637", 3 );`); },
	arrowHide: () => callScript("hideArrow();"),
	qCenter: async () => log("info", "center: " + J(await center())),
	qBounds: async () => log("info", "bounds (ne, sw): " + J(await query("var b = map.getBounds(); RESULT( b.getNorthEast().lat(), b.getNorthEast().lng(), b.getSouthWest().lat(), b.getSouthWest().lng() );"))),
	qZoom: async () => log("info", "zoom: " + (await query("RESULT( map.getZoom() );"))[0]),
	qMaxZoom: async () => log("info", "max zoom: " + (await query("RESULT( getMaxZoom() );"))[0]),
	qClusters: async () => {
		const [c, m, visible] = await query(`var v = 0;
			for ( var i = 0, cl; cl = markerClusterer.clusters_[ i ]; i++ ) if ( cl.clusterIcon_ && cl.clusterIcon_.visible_ ) v++;
			RESULT( markerClusterer.clusters_.length, markerClusterer.markers_.length, v );`);
		log("info", `clusters: ${c} (${visible} with visible cluster icon), markers in clusterer: ${m}`);
	},
	qProjection: projectionCheck,
	geocode: () => geocode(false),
	reverseGeocode: () => geocode(true),
	runJs: async () => {
		const js = $("jsInput").value;
		if (/RESULT\(/.test(js)) log("info", "result: " + J(await query(js)));
		else callScript(js);
	},
};

document.addEventListener("click", async (e) => {
	const btn = e.target.closest("button[data-cmd]");
	if (!btn) return;
	const name = btn.dataset.cmd;
	if (!state.initialized && !["reloadMap", "smokeTest", "runJs"].includes(name)) {
		log("err", "map not initialized yet (no onInitMap)");
		return;
	}
	try {
		await commands[name]();
	} catch (err) {
		log("err", `${name}: ${err.message}`);
	}
	updateStatus();
});

$("mapType").addEventListener("change", (e) => { if (state.initialized) setMapType(e.target.value).catch((err) => log("err", err.message)); });
$("logClear").addEventListener("click", () => { $("log").textContent = ""; });
$("cfgApi").value = cfg.api;
$("cfgKey").value = cfg.key;
$("cfgApply").addEventListener("click", () => {
	params.set("api", $("cfgApi").value);
	if ($("cfgKey").value) params.set("key", $("cfgKey").value); else params.delete("key");
	location.search = params.toString();
});

reloadMap();
