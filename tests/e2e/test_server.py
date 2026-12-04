import json
import threading
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

APP_HTML = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Mock Strict Auth App (Muse/Meta Simulation)</title>
    <script>
      // Captured synchronously in <head> BEFORE any body or async code runs.
      // Proves Restore Gate injected localStorage/sessionStorage at document_start.
      window.__EARLY_BOOT_USER = window.localStorage.getItem("auth_user");
      window.__EARLY_BOOT_TOKEN = window.localStorage.getItem("auth_token");
      window.__EARLY_BOOT_SESSION_TAB = window.sessionStorage.getItem("tab_secret");
      window.__EARLY_SABOTAGE_AT_BOOT = window.localStorage.getItem("sabotage_leak");
    </script>
  </head>
  <body>
    <h1 id="status">Guest</h1>
    <script>
      window.__ARM_SABOTAGE = Boolean(window.localStorage.getItem("auth_user"));
      window.addEventListener("beforeunload", () => {
        if (window.__ARM_SABOTAGE) {
          const u = window.localStorage.getItem("auth_user") || "unknown";
          window.localStorage.setItem("sabotage_leak", "LEAKED_FROM_" + u);
        }
      });

      const statusEl = document.getElementById("status");
      if (window.__EARLY_BOOT_USER) {
        statusEl.textContent = "Logged in: " + window.__EARLY_BOOT_USER;
      }

      function openMockDb(version = 2) {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open("muse_app_db", version);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("auth_meta")) {
              const store = db.createObjectStore("auth_meta", { keyPath: "id" });
              store.createIndex("by_email", "email", { unique: false });
            }
            if (!db.objectStoreNames.contains("kv_blobs")) {
              db.createObjectStore("kv_blobs");
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      }

      window.testApp = {
        async login(user) {
          await fetch("/api/login?user=" + encodeURIComponent(user));
          const b64url = (o) =>
            btoa(JSON.stringify(o)).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
          const jwt =
            b64url({ alg: "HS256", typ: "JWT" }) +
            "." +
            b64url({
              sub: user,
              email: user + "@muse.ai",
              name: user,
              exp: Math.floor(Date.now() / 1000) + 864000
            }) +
            ".mock_sig";
          window.localStorage.setItem("auth_user", user);
          window.localStorage.setItem("auth_token", user + "_tok_v1");
          window.localStorage.setItem("id_token", jwt);
          window.sessionStorage.setItem("tab_secret", user + "_ss_v1");
          window.__ARM_SABOTAGE = true;

          if (typeof caches !== "undefined") {
            const c = await caches.open("app-shell-v1");
            await c.put("/shell-user", new Response(user));
          }

          const db = await openMockDb(2);
          await new Promise((resolve, reject) => {
            const tx = db.transaction(["auth_meta", "kv_blobs"], "readwrite");
            const metaStore = tx.objectStore("auth_meta");
            metaStore.put({
              id: "current",
              user,
              email: user + "@muse.ai",
              createdAt: new Date("2026-12-01T00:00:00.000Z"),
              secretBytes: new Uint8Array([1, 2, 3, user === "account_a" ? 11 : 22])
            });
            const kvStore = tx.objectStore("kv_blobs");
            kvStore.put(
              new Uint8Array([9, 8, 7, user === "account_a" ? 1 : 2]),
              "crypto_seed"
            );
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
          });
          db.close();
          statusEl.textContent = "Logged in: " + user;
        },

        async rotate() {
          const user = window.localStorage.getItem("auth_user");
          await fetch("/api/rotate?user=" + encodeURIComponent(user));
          window.localStorage.setItem("auth_token", user + "_tok_v2_rotated");
        },

        async readFullState() {
          const whoami = await (await fetch("/api/whoami")).json();
          const ls = {};
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            ls[k] = localStorage.getItem(k);
          }
          const ss = {};
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            ss[k] = sessionStorage.getItem(k);
          }

          let cacheShell = null;
          if (typeof caches !== "undefined") {
            const hasCache = await caches.has("app-shell-v1");
            if (hasCache) {
              const c = await caches.open("app-shell-v1");
              const m = await c.match("/shell-user");
              if (m) cacheShell = await m.text();
            }
          }

          const dbs = await indexedDB.databases();
          const hasDb = dbs.some((d) => d.name === "muse_app_db");
          let idbState = null;

          if (hasDb) {
            const db = await new Promise((resolve, reject) => {
              const req = indexedDB.open("muse_app_db");
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
            idbState = await new Promise((resolve, reject) => {
              const tx = db.transaction(["auth_meta", "kv_blobs"], "readonly");
              const metaStore = tx.objectStore("auth_meta");
              const kvStore = tx.objectStore("kv_blobs");
              const r1 = metaStore.get("current");
              const r2 = kvStore.get("crypto_seed");

              let byEmailResult = null;
              if (metaStore.indexNames.contains("by_email") && ls.auth_user) {
                const idxReq = metaStore.index("by_email").get(ls.auth_user + "@muse.ai");
                idxReq.onsuccess = () => {
                  byEmailResult = idxReq.result ? idxReq.result.user : null;
                };
              }

              tx.oncomplete = () => {
                const m = r1.result;
                resolve({
                  user: m ? m.user : null,
                  createdAtIso: m && m.createdAt instanceof Date ? m.createdAt.toISOString() : null,
                  secretBytes: m && m.secretBytes instanceof Uint8Array ? Array.from(m.secretBytes) : null,
                  byEmailUser: byEmailResult,
                  kvSeed: r2.result instanceof Uint8Array ? Array.from(r2.result) : null
                });
              };
              tx.onerror = () => reject(tx.error);
            });
            db.close();
          }

          return {
            earlyBootUser: window.__EARLY_BOOT_USER,
            earlyBootToken: window.__EARLY_BOOT_TOKEN,
            earlyBootSessionTab: window.__EARLY_BOOT_SESSION_TAB,
            earlySabotageAtBoot: window.__EARLY_SABOTAGE_AT_BOOT,
            whoami,
            localStorage: ls,
            sessionStorage: ss,
            cacheShell,
            hasIdbDb: hasDb,
            idbState
          };
        }
      };
    </script>
  </body>
</html>
"""


class MockAuthHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _parse_cookies(self):
        raw = self.headers.get("Cookie", "")
        c = cookies.SimpleCookie()
        c.load(raw)
        return {k: v.value for k, v in c.items()}

    def do_GET(self):
        parsed = urlparse(self.path)
        qs = parse_qs(parsed.query)

        if parsed.path == "/":
            body = APP_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/login":
            user = qs.get("user", ["guest"])[0]
            body = json.dumps({"ok": True, "user": user}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Set-Cookie", f"sid_http={user}_v1; HttpOnly; Path=/")
            self.send_header("Set-Cookie", f"js_pref={user}_pref; Path=/")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/rotate":
            user = qs.get("user", ["guest"])[0]
            body = json.dumps({"ok": True, "rotated": user}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Set-Cookie", f"sid_http={user}_v2_rotated; HttpOnly; Path=/")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/whoami":
            parsed_cookies = self._parse_cookies()
            body = json.dumps(
                {
                    "cookieHeader": self.headers.get("Cookie", ""),
                    "cookies": parsed_cookies,
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_response(404)
        self.end_headers()


def start_test_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), MockAuthHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port
