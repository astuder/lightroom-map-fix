-- Lightroom config.lua for the mapfix shim (see README section "mapfix shim").
-- If you already have a config.lua, add the locationModule entries to it.

locationModule = {
	-- Look up addresses of photos (reverse geocoding) through the shim and OpenStreetMap's
	-- Nominatim service, instead of Adobe's Google geocoding service, which no longer works.
	enablePremiereLicense = false,

	-- Needed with enablePremiereLicense = false: without it, Lightroom shows addresses on the map
	-- but never fills in City, State/Province and Country of photos (Lightroom 6.14 checks this
	-- switch for an explicit "true" on that path).
	enableReverseGeocodeService = true,

	-- Optional: use a specific release of the shim instead of the latest 1.x ...
	-- api_version = "v1.0.0",
	-- ... or your own copy (the URL must not contain "?" or "&").
	-- api_version = "https://example.org/lightroom/mapfix-shim.js",
}
