/*
 * FAKE Leaflet for offline integration tests only. It renders nothing; it implements just
 * enough of Leaflet's API (view state, events, bounds) for the shim's Map to run.
 * Load it in the harness with ?leafletBase=/shim/test/fake-leaflet/
 */
(function (window) {
	function LatLng(lat, lng) { this.lat = lat; this.lng = lng; }
	function Bounds(sw, ne) { this.sw = sw; this.ne = ne; }
	Bounds.prototype.getSouthWest = function () { return this.sw; };
	Bounds.prototype.getNorthEast = function () { return this.ne; };
	function latLng(a, b) { return a instanceof LatLng ? a : (a instanceof Array ? new LatLng(a[0], a[1]) : new LatLng(a, b)); }
	function project(ll, z) {
		var s = 256 * Math.pow(2, z), siny = Math.sin(ll.lat * Math.PI / 180);
		return { x: (ll.lng + 180) / 360 * s, y: (0.5 - Math.log((1 + siny) / (1 - siny)) / (4 * Math.PI)) * s };
	}
	function unproject(p, z) {
		var s = 256 * Math.pow(2, z), n = Math.PI - 2 * Math.PI * p.y / s;
		return new LatLng(180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), p.x / s * 360 - 180);
	}
	function Handler() { this.on = true; }
	Handler.prototype.enable = function () { this.on = true; };
	Handler.prototype.disable = function () { this.on = false; };
	function FakeMap(el, opts) {
		this.el = el; this.options = opts || {}; this.handlers = {}; this._zoom = 0; this._center = new LatLng(0, 0);
		this.attributionControl = { setPrefix: function () {} };
		this.dragging = new Handler(); this.scrollWheelZoom = new Handler(); this.doubleClickZoom = new Handler(); this.keyboard = new Handler();
		window.__fakeLeafletMaps = (window.__fakeLeafletMaps || []).concat([ this ]);
	}
	FakeMap.prototype = {
		on: function (n, f) { var names = n.split(" "); for (var i = 0; i < names.length; i++) (this.handlers[names[i]] = this.handlers[names[i]] || []).push(f); return this; },
		fire: function (n, d) { var l = this.handlers[n] || []; for (var i = 0; i < l.length; i++) l[i].call(this, d || {}); return this; },
		size: function () { return { x: this.el.offsetWidth || 800, y: this.el.offsetHeight || 600 }; },
		setView: function (c, z) {
			var zoomChanged = z !== this._zoom;
			this._center = latLng(c); this._zoom = Math.max(this.options.minZoom || 0, Math.min(this.options.maxZoom || 19, z));
			this.fire("move"); if (zoomChanged) this.fire("zoomend"); this.fire("moveend"); return this;
		},
		getCenter: function () { return this._center; },
		getZoom: function () { return this._zoom; },
		setZoom: function (z) { return this.setView(this._center, z); },
		setMaxZoom: function (z) { this.options.maxZoom = z; if (this._zoom > z) this.setZoom(z); return this; },
		setMinZoom: function (z) { this.options.minZoom = z; return this; },
		panTo: function (c) { return this.setView(c, this._zoom); },
		panBy: function (o) { var p = project(this._center, this._zoom); p.x += o[0]; p.y += o[1]; return this.setView(unproject(p, this._zoom), this._zoom); },
		getBounds: function () {
			var c = project(this._center, this._zoom), s = this.size();
			return new Bounds(unproject({ x: c.x - s.x / 2, y: c.y + s.y / 2 }, this._zoom), unproject({ x: c.x + s.x / 2, y: c.y - s.y / 2 }, this._zoom));
		},
		fitBounds: function (b) {
			var sw = b.getSouthWest(), ne = b.getNorthEast(), s = this.size(), z = this.options.maxZoom || 19;
			while (z > 0) { var a = project(sw, z), c = project(ne, z); if (Math.abs(c.x - a.x) <= s.x && Math.abs(a.y - c.y) <= s.y) break; z--; }
			return this.setView(new LatLng((sw.lat + ne.lat) / 2, (sw.lng + ne.lng) / 2), z);
		},
		removeLayer: function () { return this; },
		invalidateSize: function () { this.fire("resize"); return this; },
		latLngToContainerPoint: function (ll) { var c = project(this._center, this._zoom), p = project(latLng(ll), this._zoom), s = this.size(); return { x: p.x - c.x + s.x / 2, y: p.y - c.y + s.y / 2 }; },
		containerPointToLatLng: function (pt) { var c = project(this._center, this._zoom), s = this.size(); return unproject({ x: c.x + (pt.x !== undefined ? pt.x : pt[0]) - s.x / 2, y: c.y + (pt.y !== undefined ? pt.y : pt[1]) - s.y / 2 }, this._zoom); }
	};
	function Layer() {}
	Layer.prototype.addTo = function (m) { return this; };
	Layer.prototype.addLayer = function () { return this; };
	window.L = {
		version: "fake",
		map: function (el, o) { return new FakeMap(el, o); },
		latLng: latLng,
		latLngBounds: function (a, b) { return new Bounds(latLng(a), latLng(b)); },
		tileLayer: function () { return new Layer(); },
		layerGroup: function () { return new Layer(); },
		control: { scale: function () { return new Layer(); } }
	};
})(window);
