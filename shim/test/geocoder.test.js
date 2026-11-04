/*
 * Tests for the Nominatim-backed Geocoder, with a fake XMLHttpRequest (no network).
 * The sample responses follow Nominatim's format=jsonv2&addressdetails=1 output.
 *
 * Run: node shim/test/geocoder.test.js
 */
"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs");
const vm = require("vm");

const requests = [];
let respond = () => ({ status: 200, body: "[]" });

class FakeXHR {
	open(method, url) { this.url = url; }
	send() {
		requests.push({ url: this.url, time: Date.now() });
		setTimeout(() => {
			const r = respond(this.url);
			this.status = r.status;
			this.responseText = r.body;
			if (r.network) this.onerror();
			else this.onload();
		}, 5);
	}
}

function loadShim(extraConfig) {
	const sandbox = { console, setTimeout, clearTimeout, XMLHttpRequest: FakeXHR, navigator: { language: "en-US" } };
	sandbox.window = sandbox;
	if (extraConfig) sandbox.LR_MAP_SHIM_CONFIG = extraConfig;
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "mapfix-shim.js"), "utf8"), sandbox);
	return sandbox.google.maps;
}

const KIRKLAND_SEARCH = [ {
	place_id: 1, osm_type: "relation", osm_id: 237868, lat: "47.6814875", lon: "-122.2087353",
	category: "boundary", type: "administrative", addresstype: "city", name: "Kirkland",
	display_name: "Kirkland, King County, Washington, United States",
	address: { city: "Kirkland", county: "King County", state: "Washington", "ISO3166-2-lvl4": "US-WA",
		country: "United States", country_code: "us" },
	boundingbox: [ "47.6464000", "47.7363000", "-122.2400000", "-122.1600000" ]
} ];

const REVERSE_RESULT = {
	place_id: 2, osm_type: "way", osm_id: 123, lat: "47.6747000", lon: "-122.1613000",
	category: "highway", type: "residential", addresstype: "road", name: "NE 85th Street",
	display_name: "8500, NE 85th Street, Rose Hill, Kirkland, King County, Washington, 98033, United States",
	address: { house_number: "8500", road: "NE 85th Street", suburb: "Rose Hill", city: "Kirkland",
		county: "King County", state: "Washington", "ISO3166-2-lvl4": "US-WA", postcode: "98033",
		country: "United States", country_code: "us" },
	boundingbox: [ "47.6740", "47.6750", "-122.1620", "-122.1600" ]
};

function geocode(g, request) {
	return new Promise((resolve) => new g.Geocoder().geocode(request, (results, status) => resolve({ results, status })));
}

function find(components, type) {
	return components.find((c) => c.types.indexOf(type) >= 0);
}

(async () => {
	const failures = [];
	let passed = 0;
	async function test(name, fn) {
		try {
			await fn();
			passed++;
		} catch (e) {
			failures.push(name + ": " + e.message);
		}
	}

	await test("forward search: URL and result shape", async () => {
		const g = loadShim();
		respond = () => ({ status: 200, body: JSON.stringify(KIRKLAND_SEARCH) });
		requests.length = 0;
		const bounds = new g.LatLngBounds(new g.LatLng(47.6, -122.3), new g.LatLng(47.7, -122.1));
		const { results, status } = await geocode(g, { address: "Kirkland", bounds, language: "de" });
		assert.strictEqual(status, "OK");
		const url = requests[0].url;
		assert.ok(url.startsWith("https://nominatim.openstreetmap.org/search?"), url);
		assert.ok(/[?&]q=Kirkland(&|$)/.test(url), url);
		assert.ok(/accept-language=de/.test(url), url);
		assert.ok(/viewbox=-122\.3,47\.7,-122\.1,47\.6/.test(url), url);
		assert.ok(/bounded=0/.test(url), url);
		const r = results[0];
		assert.strictEqual(r.formatted_address, "Kirkland, King County, Washington, United States");
		assert.ok(Math.abs(r.geometry.location.lat() - 47.6814875) < 1e-9);
		assert.ok(r.geometry.viewport.contains(new g.LatLng(47.68, -122.2)));
		assert.ok(r.geometry.bounds, "bounds present (Lightroom's fallback geocoder reads bounds or viewport)");
		assert.strictEqual(find(r.address_components, "locality").long_name, "Kirkland");
		assert.strictEqual(find(r.address_components, "administrative_area_level_2").long_name, "King County");
		const state = find(r.address_components, "administrative_area_level_1");
		assert.strictEqual(state.long_name, "Washington");
		assert.strictEqual(state.short_name, "WA");
		const country = find(r.address_components, "country");
		assert.strictEqual(country.long_name, "United States");
		assert.strictEqual(country.short_name, "US");
	});

	await test("reverse geocode: single object response, components", async () => {
		const g = loadShim();
		respond = () => ({ status: 200, body: JSON.stringify(REVERSE_RESULT) });
		requests.length = 0;
		const { results, status } = await geocode(g, { latLng: new g.LatLng(47.6747, -122.1613) });
		assert.strictEqual(status, "OK");
		assert.ok(/\/reverse\?/.test(requests[0].url));
		assert.ok(/lat=47\.6747&lon=-122\.1613/.test(requests[0].url), requests[0].url);
		const c = results[0].address_components;
		assert.strictEqual(find(c, "street_number").long_name, "8500");
		assert.strictEqual(find(c, "route").long_name, "NE 85th Street");
		assert.strictEqual(find(c, "sublocality").long_name, "Rose Hill");
		assert.strictEqual(find(c, "locality").long_name, "Kirkland");
		assert.strictEqual(find(c, "postal_code").long_name, "98033");
		assert.strictEqual(results[0].geometry.location_type, "ROOFTOP");
	});

	await test("reverse geocode with nothing found", async () => {
		const g = loadShim();
		respond = () => ({ status: 200, body: JSON.stringify({ error: "Unable to geocode" }) });
		const { results, status } = await geocode(g, { latLng: new g.LatLng(0, -140) });
		assert.strictEqual(status, "ZERO_RESULTS");
		assert.strictEqual(results.length, 0);
	});

	await test("HTTP and network errors map to Google statuses", async () => {
		const g = loadShim({ geocoder: { minInterval: 0 } });
		respond = () => ({ status: 429, body: "" });
		assert.strictEqual((await geocode(g, { address: "a" })).status, "OVER_QUERY_LIMIT");
		// generic errors carry details, which Lightroom writes to LocationViewController.log
		respond = () => ({ status: 500, body: "" });
		const http = (await geocode(g, { address: "b" })).status;
		assert.ok(/^ERROR \(mapfix-shim \d+\.\d+\.\d+: HTTP 500 from nominatim\.openstreetmap\.org/.test(http), http);
		respond = () => ({ network: true });
		const net = (await geocode(g, { address: "c" })).status;
		assert.ok(/^ERROR \(mapfix-shim [\d.]+: no response from nominatim\.openstreetmap\.org/.test(net), net);
		respond = () => ({ status: 200, body: "<html>" });
		const bad = (await geocode(g, { address: "d" })).status;
		assert.ok(/unreadable response/.test(bad), bad);
		assert.ok(!/[\r\n]/.test(net), "single line");
		assert.strictEqual((await geocode(g, {})).status, "INVALID_REQUEST");
	});

	await test("requests are spaced at least minInterval apart (Nominatim usage policy)", async () => {
		const g = loadShim({ geocoder: { minInterval: 200 } });
		respond = () => ({ status: 200, body: "[]" });
		requests.length = 0;
		await Promise.all([ geocode(g, { address: "x1" }), geocode(g, { address: "x2" }), geocode(g, { address: "x3" }) ]);
		assert.strictEqual(requests.length, 3);
		for (let i = 1; i < requests.length; i++) {
			assert.ok(requests[i].time - requests[i - 1].time >= 190, "gap " + (requests[i].time - requests[i - 1].time));
		}
	});

	await test("identical requests are answered from the cache", async () => {
		const g = loadShim({ geocoder: { minInterval: 0 } });
		respond = () => ({ status: 200, body: JSON.stringify(KIRKLAND_SEARCH) });
		requests.length = 0;
		await geocode(g, { address: "Kirkland" });
		await geocode(g, { address: "Kirkland" });
		assert.strictEqual(requests.length, 1);
	});

	await test("email parameter is sent when configured", async () => {
		const g = loadShim({ geocoder: { email: "me@example.org", minInterval: 0 } });
		respond = () => ({ status: 200, body: "[]" });
		requests.length = 0;
		await geocode(g, { address: "y" });
		assert.ok(/email=me%40example\.org/.test(requests[0].url), requests[0].url);
	});

	await test("Chromium 29 (Lightroom on Mac): geocoding goes through Lightroom's proxy as JSONP", async () => {
		const scripts = [];
		const document = {
			createElement: () => ({}),
			head: { appendChild: (el) => scripts.push(el) },
			getElementsByTagName: () => [],
		};
		const sandbox = { console, setTimeout, clearTimeout, XMLHttpRequest: FakeXHR, document,
			navigator: { language: "fr", userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/29.0.1547.80 Safari/537.36" },
			location: { protocol: "http:", host: "app-storage:51000" } };
		sandbox.window = sandbox;
		vm.createContext(sandbox);
		vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "mapfix-shim.js"), "utf8"), sandbox);
		const g = sandbox.google.maps;
		requests.length = 0;
		const pending = geocode(g, { address: "New York, NY" });
		await new Promise((r) => setTimeout(r, 20));
		assert.strictEqual(requests.length, 0, "no XMLHttpRequest");
		assert.strictEqual(scripts.length, 1);
		const src = scripts[0].src;
		const prefix = "http://app-storage:51000/cache://";
		assert.ok(src.startsWith(prefix + "https%3A//nominatim.openstreetmap.org/search%3F"), src);
		// what the proxy fetches after decoding once: the original, still encoded URL
		const fetched = decodeURIComponent(src.substr(prefix.length));
		assert.ok(fetched.startsWith("https://nominatim.openstreetmap.org/search?"), fetched);
		assert.ok(/[?&]q=New%20York%2C%20NY(&|$)/.test(fetched), fetched);
		const name = /json_callback=([A-Za-z0-9_]+)/.exec(fetched)[1];
		sandbox[name](KIRKLAND_SEARCH);           // the proxy's response calls the callback
		const { results, status } = await pending;
		assert.strictEqual(status, "OK");
		assert.strictEqual(results[0].formatted_address, "Kirkland, King County, Washington, United States");
		// a failing request reports the proxy in Lightroom's log line
		const failed = geocode(g, { latLng: new g.LatLng(1, 2) });
		await new Promise((r) => setTimeout(r, 1200));
		scripts[1].onerror();
		const f = await failed;
		assert.ok(/via Lightroom's proxy/.test(f.status) && /Chrome\/29/.test(f.status), f.status);
	});

	if (failures.length) {
		console.log(`${passed} passed, ${failures.length} FAILED`);
		failures.forEach((f) => console.log("  FAIL " + f));
		process.exit(1);
	}
	console.log(`all ${passed} geocoder tests passed`);
})();
