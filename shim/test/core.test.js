/*
 * Unit tests for the parts of mapfix-shim.js that don't need Leaflet or a browser:
 * value types, events, MVCObject, MVCArray, MapTypeRegistry, and the OverlayView
 * inheritance pattern used by Lightroom's MarkerClusterer.
 *
 * Run: node shim/test/core.test.js
 */
"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs");
const vm = require("vm");

// Load the shim in a fresh context without a DOM (window = sandbox, no document).
function loadShim() {
	const sandbox = { console };
	sandbox.window = sandbox;
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "mapfix-shim.js"), "utf8"), sandbox);
	return sandbox.google.maps;
}

const g = loadShim();
let passed = 0;
const failures = [];

function test(name, fn) {
	try {
		fn();
		passed++;
	} catch (e) {
		failures.push(name + ": " + e.message);
	}
}

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// --- LatLng ---------------------------------------------------------------------------------

test("LatLng basics", () => {
	const p = new g.LatLng(47.5, -122.25);
	assert.strictEqual(p.lat(), 47.5);
	assert.strictEqual(p.lng(), -122.25);
	assert.strictEqual(p.toString(), "(47.5, -122.25)");
	assert.strictEqual(p.toUrlValue(2), "47.5,-122.25");
	assert.ok(p.equals(new g.LatLng(47.5, -122.25)));
});

test("LatLng wraps longitude and clamps latitude", () => {
	near(new g.LatLng(0, 190).lng(), -170);
	near(new g.LatLng(0, -190).lng(), 170);
	near(Math.abs(new g.LatLng(0, 540).lng()), 180);
	assert.strictEqual(new g.LatLng(0, 180).lng(), 180);
	assert.strictEqual(new g.LatLng(0, -180).lng(), -180);
	assert.strictEqual(new g.LatLng(95, 0).lat(), 90);
	assert.strictEqual(new g.LatLng(95, 190, true).lat(), 95);
	assert.strictEqual(new g.LatLng(95, 190, true).lng(), 190);
});

test("LatLng accepts strings and literals", () => {
	const p = new g.LatLng("47.1", "-122.2");
	assert.strictEqual(p.lat(), 47.1);
	assert.strictEqual(new g.LatLng({ lat: 1, lng: 2 }).lng(), 2);
});

test("LatLng internals are not enumerable", () => {
	assert.deepStrictEqual(Object.keys(new g.LatLng(1, 2)), []);
});

// --- LatLngBounds -----------------------------------------------------------------------------

test("LatLngBounds contains / center", () => {
	const b = new g.LatLngBounds(new g.LatLng(10, 20), new g.LatLng(30, 40));
	assert.ok(b.contains(new g.LatLng(20, 30)));
	assert.ok(!b.contains(new g.LatLng(5, 30)));
	assert.ok(!b.contains(new g.LatLng(20, 45)));
	near(b.getCenter().lat(), 20);
	near(b.getCenter().lng(), 30);
});

test("LatLngBounds across the antimeridian", () => {
	const b = new g.LatLngBounds(new g.LatLng(-10, 170), new g.LatLng(10, -170));
	assert.ok(b.contains(new g.LatLng(0, 179)));
	assert.ok(b.contains(new g.LatLng(0, -179)));
	assert.ok(!b.contains(new g.LatLng(0, 0)));
	near(Math.abs(b.getCenter().lng()), 180);
	near(b.toSpan().lng(), 20);
});

test("LatLngBounds empty and extend", () => {
	const b = new g.LatLngBounds();
	assert.ok(b.isEmpty());
	assert.ok(!b.contains(new g.LatLng(0, 0)));
	b.extend(new g.LatLng(1, 2));
	assert.ok(!b.isEmpty());
	assert.ok(b.contains(new g.LatLng(1, 2)));
	b.extend(new g.LatLng(3, 5));
	near(b.getSouthWest().lat(), 1);
	near(b.getSouthWest().lng(), 2);
	near(b.getNorthEast().lat(), 3);
	near(b.getNorthEast().lng(), 5);
});

test("LatLngBounds(p, p) then extend (MarkerClusterer pattern)", () => {
	const p = new g.LatLng(47, -122);
	const b = new g.LatLngBounds(p, p);
	assert.ok(b.contains(p));
	b.extend(new g.LatLng(48, -121));
	assert.ok(b.contains(new g.LatLng(47.5, -121.5)));
});

test("LatLngBounds extend picks the shorter way around", () => {
	const b = new g.LatLngBounds(new g.LatLng(0, 170), new g.LatLng(0, 175));
	b.extend(new g.LatLng(0, -175));      // 10 degrees east across 180, not 345 west
	assert.ok(b.contains(new g.LatLng(0, 179)));
	assert.ok(!b.contains(new g.LatLng(0, 0)));
});

test("LatLngBounds full world", () => {
	const b = new g.LatLngBounds(new g.LatLng(-85, -180), new g.LatLng(85, 180));
	assert.ok(b.contains(new g.LatLng(0, 0)));
	assert.ok(b.contains(new g.LatLng(0, 179.9)));
	assert.ok(b.contains(new g.LatLng(0, -179.9)));
});

test("LatLngBounds union / intersects", () => {
	const a = new g.LatLngBounds(new g.LatLng(0, 0), new g.LatLng(10, 10));
	const b = new g.LatLngBounds(new g.LatLng(5, 5), new g.LatLng(20, 20));
	const c = new g.LatLngBounds(new g.LatLng(30, 30), new g.LatLng(40, 40));
	assert.ok(a.intersects(b));
	assert.ok(!a.intersects(c));
	a.union(c);
	assert.ok(a.contains(new g.LatLng(35, 35)));
});

// --- Point / Size / MarkerImage -------------------------------------------------------------

test("Point, Size, MarkerImage", () => {
	const pt = new g.Point(3, 4);
	assert.strictEqual(pt.x, 3);
	assert.ok(pt.equals(new g.Point(3, 4)));
	const s = new g.Size(31, 27);
	assert.strictEqual(s.width, 31);
	const img = new g.MarkerImage("a.png", s, new g.Point(0, 0), new g.Point(15, 26));
	assert.strictEqual(img.url, "a.png");
	assert.strictEqual(img.anchor.y, 26);
});

// --- events ---------------------------------------------------------------------------------

test("event on plain objects with arguments", () => {
	const obj = {};
	let got = null, self = null;
	g.event.addListener(obj, "clusterclick", function (clusters) { got = clusters; self = this; });
	g.event.trigger(obj, "clusterclick", [ 1, 2 ]);
	assert.deepStrictEqual(got, [ 1, 2 ]);
	assert.strictEqual(self, obj);
	assert.deepStrictEqual(Object.keys(obj), [], "listener storage must not be enumerable");
});

test("event removeListener / listener.remove / once / clear", () => {
	const obj = {};
	let n = 0;
	const l = g.event.addListener(obj, "x", () => n++);
	g.event.trigger(obj, "x");
	g.event.removeListener(l);
	g.event.trigger(obj, "x");
	assert.strictEqual(n, 1);
	g.event.addListenerOnce(obj, "y", () => n++);
	g.event.trigger(obj, "y");
	g.event.trigger(obj, "y");
	assert.strictEqual(n, 2);
	g.event.addListener(obj, "z", () => n++);
	g.event.addListener(obj, "z", () => n++);
	g.event.clearListeners(obj, "z");
	g.event.trigger(obj, "z");
	assert.strictEqual(n, 2);
});

test("event: removing a listener during trigger is safe", () => {
	const obj = {};
	const calls = [];
	const a = g.event.addListener(obj, "e", () => { calls.push("a"); b.remove(); });
	const b = g.event.addListener(obj, "e", () => calls.push("b"));
	g.event.trigger(obj, "e");
	assert.deepStrictEqual(calls, [ "a" ]);
	void a;
});

test("event.addDomListener with a fake element", () => {
	const handlers = {};
	const el = {
		addEventListener: (n, f) => { handlers[n] = f; },
		removeEventListener: (n) => { delete handlers[n]; }
	};
	let self = null;
	const l = g.event.addDomListener(el, "click", function () { self = this; });
	handlers.click({});
	assert.strictEqual(self, el);
	g.event.removeListener(l);
	assert.ok(!handlers.click);
});

// --- MVCObject ------------------------------------------------------------------------------

test("MVCObject get/set stores plain properties and fires key_changed", () => {
	const o = new g.MVCObject();
	let fired = 0;
	g.event.addListener(o, "mapsize_changed", () => fired++);
	o.set("mapSize", 5);
	assert.strictEqual(o.get("mapSize"), 5);
	assert.strictEqual(o.mapSize, 5);
	assert.strictEqual(fired, 1);
});

test("MVCObject calls key_changed method, else changed(key)", () => {
	const o = new g.MVCObject();
	const seen = [];
	o.foo_changed = () => seen.push("foo_changed");
	o.changed = (key) => seen.push("changed:" + key);
	o.set("foo", 1);
	o.set("bar", 2);
	assert.deepStrictEqual(seen, [ "foo_changed", "changed:bar" ]);
});

test("MVCObject setValues uses setters", () => {
	const o = new g.MVCObject();
	let viaSetter = null;
	o.setTitle = (t) => { viaSetter = t; };
	o.setValues({ title: "x", other: 3 });
	assert.strictEqual(viaSetter, "x");
	assert.strictEqual(o.get("other"), 3);
});

test("MVCObject bindTo / unbind", () => {
	const a = new g.MVCObject(), b = new g.MVCObject();
	b.set("zoom", 3);
	a.bindTo("level", b, "zoom");
	assert.strictEqual(a.get("level"), 3);
	let changes = 0;
	g.event.addListener(a, "level_changed", () => changes++);
	b.set("zoom", 4);
	assert.strictEqual(a.get("level"), 4);
	assert.strictEqual(changes, 1);
	a.set("level", 7);
	assert.strictEqual(b.get("zoom"), 7);
	a.unbind("level");
	b.set("zoom", 9);
	assert.strictEqual(a.get("level"), 7);
});

test("MVCArray", () => {
	const arr = new g.MVCArray([ 1, 2 ]);
	const events = [];
	g.event.addListener(arr, "insert_at", (i) => events.push("insert " + i));
	g.event.addListener(arr, "remove_at", (i) => events.push("remove " + i));
	arr.push(3);
	assert.strictEqual(arr.getLength(), 3);
	assert.strictEqual(arr.getAt(2), 3);
	arr.removeAt(0);
	assert.deepStrictEqual(arr.getArray(), [ 2, 3 ]);
	assert.deepStrictEqual(events, [ "insert 2", "remove 0" ]);
});

// --- map types --------------------------------------------------------------------------------

test("MapTypeRegistry supports get(id) and [id] (Lightroom's MarkerClusterer uses [id])", () => {
	const reg = new g.MapTypeRegistry();
	const t = new g.StyledMapType([], { name: "Light" });
	reg.set("lrLight", t);
	assert.strictEqual(reg.get("lrLight"), t);
	assert.strictEqual(reg["lrLight"], t);
	assert.strictEqual(typeof reg["lrLight"].maxZoom, "number");
});

test("constants exist", () => {
	assert.strictEqual(g.MapTypeId.HYBRID, "hybrid");
	assert.ok(g.ControlPosition.BOTTOM);
	assert.ok(g.ControlPosition.LEFT_TOP);
	assert.ok(g.Animation.BOUNCE);
	assert.ok(g.SymbolPath.FORWARD_CLOSED_ARROW);
	assert.strictEqual(g.GeocoderStatus.OK, "OK");
	assert.strictEqual(g.MapTypeControlStyle.DROPDOWN_MENU, 2);
	assert.ok(g.ZoomControlStyle && g.NavigationControlStyle && g.ScaleControlStyle);
	assert.strictEqual(g.MaxZoomService, undefined, "Lightroom checks for existence; must stay absent until implemented");
	assert.strictEqual(g.ElevationService, undefined);
});

test("Map prototype is extendable (KeyDragZoom adds methods to it)", () => {
	g.Map.prototype.enableKeyDragZoom = function () { return "ok"; };
	assert.strictEqual(typeof g.Map.prototype.enableKeyDragZoom, "function");
	delete g.Map.prototype.enableKeyDragZoom;
});

// --- MarkerClusterer's inheritance pattern -----------------------------------------------------

// Same copy loop as MarkerClusterer.prototype.extend (Apache-2.0 MarkerClusterer v1.0)
function copyPrototype(target, source) {
	for (const property in source.prototype) target.prototype[property] = source.prototype[property];
}

test("OverlayView prototype methods are enumerable (for...in copy)", () => {
	function Clusterer() {}
	Clusterer.prototype.onAdd = function () { return "adobe onAdd"; };
	Clusterer.prototype.draw = function () { return "adobe draw"; };
	Clusterer.prototype.setMap = function () { return "adobe setMap"; };
	copyPrototype(Clusterer, g.OverlayView);
	const p = Clusterer.prototype;
	for (const name of [ "setMap", "getMap", "getPanes", "getProjection", "get", "set", "notify", "bindTo", "unbind", "setValues" ]) {
		assert.strictEqual(typeof p[name], "function", name + " was not copied");
	}
	assert.notStrictEqual(p.setMap(), "adobe setMap", "OverlayView.setMap must replace the clusterer's own setMap");
});

test("OverlayView copy keeps Adobe's onAdd/draw/onRemove and constructor", () => {
	function Clusterer() {}
	Clusterer.prototype.onAdd = function () { return "adobe onAdd"; };
	Clusterer.prototype.draw = function () { return "adobe draw"; };
	copyPrototype(Clusterer, g.OverlayView);
	assert.strictEqual(Clusterer.prototype.onAdd(), "adobe onAdd");
	assert.strictEqual(Clusterer.prototype.draw(), "adobe draw");
	assert.strictEqual(Clusterer.prototype.constructor, Clusterer);
});

test("copied OverlayView methods work on objects never constructed by OverlayView", () => {
	function Clusterer() {}
	copyPrototype(Clusterer, g.OverlayView);
	const c = new Clusterer();
	const fakeMap = {};
	c.setMap(fakeMap);
	assert.strictEqual(c.getMap(), fakeMap);
});

// ------------------------------------------------------------------------------------------------

if (failures.length) {
	console.log(`${passed} passed, ${failures.length} FAILED`);
	failures.forEach((f) => console.log("  FAIL " + f));
	process.exit(1);
}
console.log(`all ${passed} tests passed`);
