#!/usr/bin/env python3
"""
Build the Lightroom Map module test harness from YOUR OWN copy of Location.lrmodule.

This script reconstructs the HTML page that Lightroom 6.14 generates for the Map
view (LocationMapView.lua) and copies the module's own JavaScript and PNG resources
next to it. Nothing produced by this script may be committed to the repository:
it is Adobe's code and artwork. The output goes to harness/build/, which is ignored by git.

Inputs:
  --lua DIR    folder with unluac output, must contain LOCATIONMAPVIEW.LUA.txt and
               LOCATIONNAVIGATORVIEW.LUA.txt
  --js DIR     folder with MARKERCLUSTERER.JS, KEYDRAGZOOM.JS, JSON.JS
               (extracted from Location.lrmodule)
  --res FILE   optional: PNG resources exported from Location.lrmodule as a .res file
               (Resource Hacker: right-click PNG folder > Save *.res file).
               Without it, placeholder images with visible anchor points are generated.

Usage:
  python3 build_harness.py --lua ../Location --js ../Location-js --res location-PNG.res
"""

import argparse
import json
import os
import re
import struct
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "build")
BASE_URL = "/harness/build"          # becomes the page's baseURL (resource server root)
BRIDGE_TAG = '<script type="text/javascript" src="/harness/bridge.js"></script>'

# ---------------------------------------------------------------------------
# Lua string helpers
# ---------------------------------------------------------------------------

LONG_RE = r'\[(?P<eq>=*)\[(?P<body>.*?)\](?P=eq)\]'
SHORT_RE = r'"(?:[^"\\]|\\.)*"'


def lua_long(body):
    # Lua drops a newline directly after the opening long bracket
    if body.startswith("\n"):
        body = body[1:]
    return body


def lua_short(lit):
    s = lit[1:-1]
    out, i = [], 0
    esc = {"n": "\n", "t": "\t", "r": "\r", "a": "\a", "b": "\b", "f": "\f",
           "v": "\v", "\\": "\\", '"': '"', "'": "'", "\n": "\n"}
    while i < len(s):
        c = s[i]
        if c == "\\" and i + 1 < len(s):
            n = s[i + 1]
            if n.isdigit():
                m = re.match(r"\d{1,3}", s[i + 1:])
                out.append(chr(int(m.group(0))))
                i += 1 + len(m.group(0))
                continue
            out.append(esc.get(n, n))
            i += 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


def parse_assignments(body):
    """Return list of (var, kind, value) in source order. kind: 'long', 'short', 'expr'."""
    pat = re.compile(r'^\s*(L\d+_\d+) = (' + LONG_RE + r'|' + SHORT_RE + r'|[^\n]*)', re.S | re.M)
    result = []
    for m in pat.finditer(body):
        var, rhs = m.group(1), m.group(2)
        if rhs.startswith("[") and re.match(LONG_RE, rhs, re.S):
            mm = re.match(LONG_RE, rhs, re.S)
            result.append((var, "long", lua_long(mm.group("body"))))
        elif rhs.startswith('"'):
            result.append((var, "short", lua_short(rhs)))
        else:
            result.append((var, "expr", rhs.strip()))
    return result


# ---------------------------------------------------------------------------
# Page reconstruction
# ---------------------------------------------------------------------------

def module_literal(src, var):
    m = re.search(r'^' + re.escape(var) + r' = ' + LONG_RE, src, re.S | re.M)
    if not m:
        sys.exit("ERROR: module-level literal %s not found" % var)
    return lua_long(m.group("body"))


def find_page_function(src):
    idx = src.find("<!DOCTYPE html>")
    if idx < 0:
        sys.exit("ERROR: page template not found in LOCATIONMAPVIEW")
    start = src.rfind("\nfunction ", 0, idx)
    end = src.find("\n  return L6_2\nend", idx)
    if start < 0 or end < 0:
        sys.exit("ERROR: could not delimit page generator function")
    return src[start:end]


def read_lua(lua_dir, name):
    path = os.path.join(lua_dir, name + ".LUA.txt")
    if not os.path.exists(path):
        sys.exit("ERROR: %s not found" % path)
    return open(path, encoding="latin-1").read().replace("\r", "")


def build_page(lua_dir, navigator=False):
    """Reconstruct the map page. navigator=True builds the small navigator map of the left
    panel, which LocationNavigatorView creates with fixed_view, no drag zoom and no scale."""
    src = read_lua(lua_dir, "LOCATIONMAPVIEW")
    fn = find_page_function(src)

    concat = re.search(r'^\s*L6_2 = (L6_2(?: \.\. L\d+_2)+)\s*$', fn, re.M)
    if not concat:
        sys.exit("ERROR: concatenation line not found")
    order = [v.strip() for v in concat.group(1).split("..")]
    assigns = parse_assignments(fn[:concat.start()])
    last = {}
    first = {}
    for var, kind, value in assigns:
        last[var] = (kind, value)
        if kind == "long":
            first.setdefault(var, (kind, value))

    # options for fixed_view maps: "clickable: <x>" followed by this literal (first L8_2)
    fixed_kind, fixed_options = first.get("L8_2", (None, None))
    if navigator and fixed_kind not in ("long", "short"):
        sys.exit("ERROR: fixed_view map options not found; module structure differs")

    js_errors = module_literal(src, "L55_1")      # window.onerror -> callCallback("onError")
    call_callback = module_literal(src, "L54_1")  # callCallback() -> hosteval()

    # Values Lightroom computes at runtime. Key: variable, value: (expected rhs, replacement)
    # The expected rhs is a sanity check that this module has the same structure.
    computed = {
        "L7_2":  (None,     "NavigatorMap" if navigator else "MapView"),
        "L9_2":  (None,     ""),
        "L11_2": ("L19_1",  BASE_URL + "/location/markerclusterer.js"),
        "L13_2": ("L17_1",  BASE_URL),
        "L15_2": (None,     js_errors),
        "L17_2": ("L17_1",  BASE_URL),
        "L19_2": (None,     "85.5"),
        "L21_2": (None,     "false"),                 # pointySinglePin
        "L23_2": (None,     "false"),                 # streetViewControlEnabled
        "L25_2": (None,     "false"),                 # streetViewEnabled
        "L27_2": (None,     "10000"),                 # kMaxLocationPresetRadius
        "L29_2": ("L54_1",  call_callback),
        "L31_2": (None,     "\t\tvar latlng = new google.maps.LatLng( window.__harnessInit.lat, window.__harnessInit.lng );"),
        "L33_2": ("L5_2",   ("\t\t\tclickable: true" + fixed_options) if navigator else ""),
        "L35_2": (None,     "\t\tzoom: window.__harnessInit.zoom,"),
        "L37_2": (None,     "false" if navigator else "true"),   # scaleControl
        "L41_2": ("L3_2",   "1" if navigator else "2"),          # minZoom
        "L43_2": ("L2_2",   "window.__harnessInit.mode"),
        "L45_2": ("L24_1",  "1"),
        "L47_2": ("L26_1",  "3"),
        "L49_2": ("L28_1",  "5"),
        "L51_2": ("L31_1",  "8"),
        "L53_2": ("L31_1",  "8"),
        "L55_2": ("L30_1",  "7"),
        "L57_2": ("L29_1",  "6"),
        "L59_2": (None,     '" + window.__harnessApiUrl + "'),   # maps API script URL
        "L61_2": ("L4_2",   "false" if navigator else "true"),   # enable_drag_zoom
    }

    parts = []
    for var in order:
        if var in computed:
            expected, value = computed[var]
            if expected is not None:
                kind, rhs = last.get(var, (None, None))
                if kind != "expr" or rhs != expected:
                    print("WARNING: %s = %r, expected %s; module structure may differ" % (var, rhs, expected))
            parts.append(value)
            continue
        kind, value = last.get(var, (None, None))
        if kind not in ("long", "short"):
            sys.exit("ERROR: %s is not a string literal (%s %r); module structure differs" % (var, kind, value))
        parts.append(value)

    page = "".join(parts)
    if "<head>" not in page:
        sys.exit("ERROR: <head> not found in reconstructed page")
    page = page.replace("<head>", "<head>\n\t" + BRIDGE_TAG, 1)

    for anchor in ("var initialize = function", "new MarkerClusterer( map, clusterOptions )",
                   "var batchUpdateMarkers", "window.onload = loadScript", 'id="map_canvas"'):
        if anchor not in page:
            sys.exit("ERROR: sanity check failed, missing: " + anchor)
    return page


def navigator_snippets(lua_dir):
    """The scripts LocationNavigatorView sends to the navigator page: the zoom box setup, and
    the update of the zoom box to the main map's bounds (a string.format template)."""
    src = read_lua(lua_dir, "LOCATIONNAVIGATORVIEW")
    found = {}
    for var, kind, value in parse_assignments(src):
        if kind != "long":
            continue
        if "map.zoomBoxOuter = new google.maps.Rectangle" in value:
            found["init"] = value
        elif "var swLng = %f;" in value and "setBounds( latLngBounds )" in value:
            found["update"] = value
        elif "map.zoomBoxOuter.setMap( null )" in value and "var swLng" not in value:
            found["hide"] = value
    for key in ("init", "update", "hide"):
        if key not in found:
            sys.exit("ERROR: navigator script '%s' not found in LOCATIONNAVIGATORVIEW" % key)
    return found


# ---------------------------------------------------------------------------
# Resources
# ---------------------------------------------------------------------------

def copy_js(js_dir, out_dir):
    wanted = {"markerclusterer.js", "keydragzoom.js", "json.js"}
    found = set()
    for name in os.listdir(js_dir):
        if name.lower() in wanted:
            data = open(os.path.join(js_dir, name), "rb").read()
            open(os.path.join(out_dir, name.lower()), "wb").write(data)
            found.add(name.lower())
    missing = wanted - found
    if missing:
        sys.exit("ERROR: missing JS resources in %s: %s" % (js_dir, ", ".join(sorted(missing))))


def read_res(path):
    """Yield (type, name, data) from a Win32 .res file."""
    d = open(path, "rb").read()

    def rd_id(o):
        if struct.unpack_from("<H", d, o)[0] == 0xFFFF:
            return "#%d" % struct.unpack_from("<H", d, o + 2)[0], o + 4
        chars = []
        while True:
            c = struct.unpack_from("<H", d, o)[0]
            o += 2
            if c == 0:
                break
            chars.append(chr(c))
        return "".join(chars), o

    off = 0
    while off + 8 <= len(d):
        size, hsize = struct.unpack_from("<II", d, off)
        rtype, o = rd_id(off + 8)
        name, o = rd_id(o)
        if size:
            yield rtype, name, d[off + hsize: off + hsize + size]
        off = (off + hsize + size + 3) & ~3


def png(width, height, pixels):
    """pixels: function (x, y) -> (r, g, b, a)"""
    raw = b"".join(b"\x00" + b"".join(bytes(pixels(x, y)) for x in range(width)) for y in range(height))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)) +
            chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


# name: (width, height, anchorX, anchorY, rgb) -- sizes and anchors as used by the map page
PLACEHOLDERS = {
    "pin.s_n.png": (31, 27, 15, 26, (230, 230, 230)),
    "pin.s_o.png": (31, 27, 15, 26, (255, 255, 255)),
    "pin.s_o_readonly.png": (31, 27, 15, 26, (180, 180, 180)),
    "pin.s_p.png": (31, 27, 15, 26, (251, 166, 55)),
    "pin.s_p_over.png": (31, 27, 15, 26, (255, 200, 120)),
    "pin.single_n.png": (13, 32, 6, 31, (230, 230, 230)),
    "pin.single_o.png": (13, 32, 6, 31, (255, 255, 255)),
    "pin.single_p.png": (13, 32, 6, 31, (251, 166, 55)),
    "pins.s.png": (31, 27, 16, 26, (0, 0, 0)),
    "pins.single.png": (31, 24, 6, 23, (0, 0, 0)),
    "target_p.png": (31, 27, 15, 26, (4, 89, 200)),
    "preset_icon.png": (23, 19, 11, 9, (255, 255, 255)),
    "private_preset_icon.png": (23, 19, 11, 9, (60, 60, 60)),
    "cluster.m_n.png": (45, 27, 22, 13, (90, 90, 90)),
    "cluster.m_o.png": (45, 27, 22, 13, (130, 130, 130)),
    "cluster.m_p.png": (45, 27, 22, 13, (251, 166, 55)),
    "pin.m_n.png": (45, 27, 22, 13, (70, 70, 120)),
    "pin.m_o.png": (45, 27, 22, 13, (110, 110, 170)),
    "pin.m_p.png": (45, 27, 22, 13, (251, 166, 55)),
}


def write_placeholders(out_dir):
    for name, (w, h, ax, ay, rgb) in PLACEHOLDERS.items():
        alpha = 90 if rgb == (0, 0, 0) else 200

        def px(x, y, w=w, h=h, ax=ax, ay=ay, rgb=rgb, alpha=alpha):
            if x == ax or y == ay:
                return (255, 0, 0, 255)       # red crosshair marks the anchor point
            if x in (0, w - 1) or y in (0, h - 1):
                return (0, 0, 0, 255)
            return rgb + (alpha,)
        open(os.path.join(out_dir, name), "wb").write(png(w, h, px))


# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lua", required=True, help="folder with unluac output (LOCATIONMAPVIEW.LUA.txt)")
    ap.add_argument("--js", required=True, help="folder with MARKERCLUSTERER.JS, KEYDRAGZOOM.JS, JSON.JS")
    ap.add_argument("--res", help="optional .res file with the module's PNG resources")
    args = ap.parse_args()

    loc_dir = os.path.join(OUT, "location")
    os.makedirs(loc_dir, exist_ok=True)

    page = build_page(args.lua)
    with open(os.path.join(OUT, "map.html"), "w", encoding="utf-8", newline="\n") as f:
        f.write(page)
    print("wrote build/map.html (%d bytes)" % len(page))

    nav = build_page(args.lua, navigator=True)
    with open(os.path.join(OUT, "navigator.html"), "w", encoding="utf-8", newline="\n") as f:
        f.write(nav)
    snippets = navigator_snippets(args.lua)
    with open(os.path.join(OUT, "navigator-snippets.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(snippets, f, indent=1)
    print("wrote build/navigator.html (%d bytes) and navigator-snippets.json" % len(nav))

    copy_js(args.js, loc_dir)
    print("copied markerclusterer.js, keydragzoom.js, json.js")

    if args.res:
        n = 0
        for rtype, name, data in read_res(args.res):
            if rtype.upper() == "PNG":
                open(os.path.join(loc_dir, name.lower()), "wb").write(data)
                n += 1
        print("extracted %d PNG resources" % n)
        missing = [p for p in PLACEHOLDERS if not os.path.exists(os.path.join(loc_dir, p))]
        if missing:
            print("WARNING: images used by the page but not in .res: " + ", ".join(missing))
    else:
        write_placeholders(loc_dir)
        print("no --res given: wrote %d placeholder images (red crosshair = anchor)" % len(PLACEHOLDERS))

    print("\nDone. Start the server with:  python3 serve.py\n"
          "then open http://localhost:8000/harness/index.html")


if __name__ == "__main__":
    main()
