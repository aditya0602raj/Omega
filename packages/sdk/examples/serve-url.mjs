// The URL `omega serve --port 0` prints once it listens, for the example tests here.
//
// The tests used to pick a free port, close it and start serve on it. node --test runs these files in parallel, so
// another file's server could take that port in between and serve exited with EADDRINUSE. Serve now binds port 0
// itself and the tests read the bound URL from its start banner, then wait for /health as before.

/** Serve's start line, "  URL     http://127.0.0.1:N  (health: ...)"; the space after the port means the whole port arrived. */
const LISTEN_URL = /^ {2}URL {5}(http:\/\/127\.0\.0\.1:\d+) /m;

/** The URL in serve's output so far, or "" until the start line has been printed. */
export function serveUrl(log) {
  return LISTEN_URL.exec(log)?.[1] ?? "";
}
