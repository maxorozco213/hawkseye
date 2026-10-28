"""Exercise the production proxy: NGINX_BINARY=/path/to/nginx python3 -m unittest discover -s infra/nginx/tests."""

import collections
import http.server
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request


class ThumbnailCacheTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.nginx = os.environ.get("NGINX_BINARY") or shutil.which("nginx")
        if not cls.nginx:
            raise unittest.SkipTest("Set NGINX_BINARY or install nginx to run proxy integration tests")

    def setUp(self):
        self.featured = True
        self.version = "v1"
        self.denied = False
        self.calls = collections.Counter()
        case = self

        class Backend(http.server.BaseHTTPRequestHandler):
            def do_HEAD(self):
                self.respond(False)

            def do_GET(self):
                self.respond(True)

            def respond(self, body):
                case.calls[(self.command, self.path)] += 1
                status = 200
                if self.headers.get("Cookie") != "session=allowed":
                    status = 401
                elif case.denied:
                    status = 404
                self.send_response(status)
                if status == 200:
                    self.send_header("ETag", f'"{case.version}"')
                    self.send_header("Cache-Control", "private, max-age=31536000, immutable")
                    self.send_header("Content-Type", "image/webp")
                    if case.featured and self.path.startswith("/media/thumbnail/"):
                        self.send_header("X-Portfolio-Thumbnail-Cache", "1")
                contents = case.version.encode() if status == 200 else b"denied"
                self.send_header("Content-Length", str(len(contents)))
                self.end_headers()
                if body:
                    self.wfile.write(contents)

            def log_message(self, *_args):
                pass

        self.backend = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Backend)
        threading.Thread(target=self.backend.serve_forever, daemon=True).start()
        self.addCleanup(self.backend.server_close)
        self.addCleanup(self.backend.shutdown)
        self.directory = tempfile.TemporaryDirectory(prefix="featured-nginx-")
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        production = (Path(__file__).resolve().parents[1] / "default.conf").read_text()
        configuration = production.replace("backend:4000", f"127.0.0.1:{self.backend.server_port}")
        configuration = configuration.replace("astro:4321", f"127.0.0.1:{self.backend.server_port}")
        configuration = configuration.replace("listen 4321;", f"listen 127.0.0.1:{port};")
        configuration = configuration.replace("/var/cache/nginx/featured-thumbnails", str(root / "cache"))
        config = root / "nginx.conf"
        config.write_text(
            f"daemon off; master_process off; pid {root}/nginx.pid;\n"
            f"error_log {root}/error.log; events {{}}\n"
            f"http {{ access_log off; client_body_temp_path {root}/body; "
            f"proxy_temp_path {root}/proxy; fastcgi_temp_path {root}/fastcgi; "
            f"uwsgi_temp_path {root}/uwsgi; scgi_temp_path {root}/scgi; {configuration} }}\n"
        )
        check = subprocess.run([self.nginx, "-t", "-p", str(root), "-c", str(config)], capture_output=True)
        self.assertEqual(check.returncode, 0, check.stderr.decode())
        self.process = subprocess.Popen(
            [self.nginx, "-p", str(root), "-c", str(config)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        self.addCleanup(self.stop_nginx)
        for _ in range(200):
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.1):
                    break
            except OSError:
                if self.process.poll() is not None:
                    self.fail((root / "error.log").read_text())
                time.sleep(0.01)
        else:
            self.fail("Nginx did not start")

    def stop_nginx(self):
        self.process.terminate()
        self.process.wait(timeout=5)

    def request(self, path="/media/thumbnail/photo%20one.webp", cookie="session=allowed", **headers):
        request = urllib.request.Request(self.url + path, headers={"Cookie": cookie, **headers})
        try:
            response = urllib.request.urlopen(request, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.status, response.headers, response.read()

    def test_featured_cache_hit_still_checks_access_and_preserves_encoded_key(self):
        self.assertEqual(self.request()[1]["X-Thumbnail-Cache"], "MISS")
        status, headers, body = self.request()
        self.assertEqual((status, headers["X-Thumbnail-Cache"], body), (200, "HIT", b"v1"))
        self.assertEqual(headers["Cache-Control"], "private, max-age=31536000, immutable")
        self.assertIsNone(headers["X-Portfolio-Thumbnail-Cache"])
        self.assertEqual(self.calls[("GET", "/media/thumbnail/photo%20one.webp")], 1)
        self.assertEqual(self.calls[("HEAD", "/media/thumbnail/photo%20one.webp")], 2)
        self.assertEqual(self.request(cookie="")[0], 401)
        self.denied = True
        self.assertEqual(self.request()[0], 403)

    def test_removing_featured_status_bypasses_existing_cache(self):
        self.request()
        self.featured = False
        for _ in range(2):
            self.assertEqual(self.request()[1]["X-Thumbnail-Cache"], "BYPASS")
        self.assertEqual(self.calls[("GET", "/media/thumbnail/photo%20one.webp")], 3)

    def test_current_etag_invalidates_existing_cache(self):
        self.request()
        self.version = "v2"
        status, headers, body = self.request()
        self.assertEqual((status, headers["X-Thumbnail-Cache"], body), (200, "MISS", b"v2"))
        self.assertEqual(self.request()[1]["X-Thumbnail-Cache"], "HIT")

    def test_conditional_request_does_not_skip_authorization(self):
        self.request()
        status, _, _ = self.request(**{"If-None-Match": '"v1"'})
        self.assertEqual(status, 304)
        self.assertEqual(self.request(cookie="", **{"If-None-Match": '"v1"'})[0], 401)

    def test_originals_are_not_cached(self):
        for _ in range(2):
            status, headers, _ = self.request("/media/original/photo.jpg")
            self.assertEqual(status, 200)
            self.assertIsNone(headers["X-Thumbnail-Cache"])
        self.assertEqual(self.calls[("GET", "/media/original/photo.jpg")], 2)


if __name__ == "__main__":
    unittest.main()
