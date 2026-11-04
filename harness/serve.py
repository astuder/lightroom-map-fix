#!/usr/bin/env python3
"""
Minimal local web server for the harness.

Serves the repository root on http://localhost:8000 (127.0.0.1 only).
Requests below /harness/build/ are resolved case-insensitively, because the map page
requests e.g. "Pin.S_N.png" while the module resources are named "PIN.S_N.PNG".
Lightroom's own resource server is case-insensitive as well.

/cache://<escaped URL> works like Lightroom's resource proxy: it fetches the URL and returns the
response. The harness uses it with ?proxy=always, which is how the shim works on Lightroom for Mac.

Usage: python3 serve.py [port]
"""

import http.server
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BUILD = os.path.join(HERE, "build")
BUILD_PREFIX = "/harness/build/"
PROXY_PREFIX = "/cache://"


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_GET(self):
        # Lightroom's resource proxy: /cache://https%3A//host/path%3Fquery fetches that URL
        if self.path.startswith(PROXY_PREFIX):
            return self.proxy(urllib.parse.unquote(self.path[len(PROXY_PREFIX):]))
        return super().do_GET()

    def proxy(self, url):
        if not url.startswith(("http://", "https://")):
            self.send_error(400, "not a URL: " + url)
            return
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "mapfix-shim harness proxy"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = resp.read()
                status, ctype = resp.status, resp.headers.get("Content-Type", "application/octet-stream")
        except urllib.error.HTTPError as e:
            body, status, ctype = e.read(), e.code, e.headers.get("Content-Type", "text/plain")
        except Exception as e:
            self.send_error(502, "proxy could not fetch %s: %s" % (url, e))
            return
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def translate_path(self, path):
        url_path = urllib.parse.urlparse(path).path
        if url_path.lower().startswith(BUILD_PREFIX):
            rel = urllib.parse.unquote(url_path[len(BUILD_PREFIX):]).lower()
            full = os.path.normpath(os.path.join(BUILD, rel))
            if full.startswith(BUILD + os.sep):
                return full
            return os.path.join(BUILD, "__forbidden__")
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        # keep the console readable: only log errors
        if len(args) > 1 and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    if not os.path.exists(os.path.join(BUILD, "map.html")):
        print("WARNING: harness/build/map.html not found, run build_harness.py first")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("Serving %s on http://localhost:%d/harness/index.html  (Ctrl+C to stop)" % (ROOT, port))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
