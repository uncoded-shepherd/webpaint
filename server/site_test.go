package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

const script = "console.log('the same line, many times over');\n"

func gz(t *testing.T, body string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	w := gzip.NewWriter(&buffer)
	io.WriteString(w, body)
	w.Close()
	return buffer.Bytes()
}

// fixture is a small dist with one of everything the server treats specially.
func fixture(t *testing.T) fstest.MapFS {
	body := strings.Repeat(script, 50)
	return fstest.MapFS{
		"index.html":              {Data: []byte("<!doctype html><title>app</title>")},
		"404.html":                {Data: []byte("<!doctype html><title>not found</title>")},
		"_headers":                {Data: []byte("/*\n  X-Test: 1\n")},
		".keep":                   {Data: []byte("placeholder")},
		"sw.js":                   {Data: []byte("self.oninstall = null;")},
		"manifest.webmanifest":    {Data: []byte("{}")},
		"icons/icon-192.png":      {Data: []byte("\x89PNG")},
		"assets/app-1a2b.js":      {Data: []byte(body)},
		"assets/app-1a2b.js.br":   {Data: []byte("stand-in for brotli bytes")},
		"assets/app-1a2b.js.gz":   {Data: gz(t, body)},
		"assets/codec-3c4d.wasm":  {Data: []byte("\x00asm")},
		"assets/style-5e6f.css":   {Data: []byte("body{}")},
		"assets/inter-7a8b.woff2": {Data: []byte("wOF2")},
	}
}

func fixtureSite(t *testing.T) *site {
	t.Helper()
	s, err := newSite(fixture(t), headersJSON)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func ask(s http.Handler, method, target string, headers ...string) *http.Response {
	r := httptest.NewRequest(method, target, nil)
	for i := 0; i < len(headers); i += 2 {
		r.Header.Add(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w.Result()
}

func text(t *testing.T, r *http.Response) string {
	t.Helper()
	body, err := io.ReadAll(r.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

// logBuffer is written by the server while a test reads it.
type logBuffer struct {
	mu   sync.Mutex
	text strings.Builder
}

func (b *logBuffer) Write(line []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.text.Write(line)
}

func (b *logBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.text.String()
}

// startServer runs the real http.Server, because the rules about bodies,
// methods and odd request lines are partly net/http's to break.
func startServer(t *testing.T, s *site) (addr string, log *logBuffer) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	log = &logBuffer{}
	server := newServer(s, slog.New(slog.NewJSONHandler(log, nil)))
	done := make(chan struct{})
	go func() { server.Serve(limitConns(listener, maxConns)); close(done) }()
	t.Cleanup(func() { server.Close(); <-done })
	return listener.Addr().String(), log
}

// raw sends bytes exactly as written: Go's client would tidy them first.
func raw(t *testing.T, addr, request string) (*http.Response, string) {
	t.Helper()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := io.WriteString(conn, request); err != nil {
		t.Fatal(err)
	}
	method, _, _ := strings.Cut(request, " ")
	response, err := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: method})
	if err != nil {
		t.Fatalf("%.60q: %v", request, err)
	}
	return response, text(t, response)
}

func wantHeaders(t *testing.T, what string, got http.Header) {
	t.Helper()
	p, err := parsePolicy(headersJSON)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range p.Headers {
		if values := got.Values(name); len(values) != 1 || values[0] != value {
			t.Errorf("%s: %s = %q, want exactly %q", what, name, values, value)
		}
	}
}

func TestEveryFileHasTheRightTypeAndCacheHeader(t *testing.T) {
	const (
		revalidate = "no-cache"
		forever    = "public, max-age=31536000, immutable"
		hour       = "public, max-age=3600"
	)
	want := map[string][2]string{
		"/":                        {"text/html; charset=utf-8", revalidate},
		"/index.html":              {"text/html; charset=utf-8", revalidate},
		"/sw.js":                   {"text/javascript; charset=utf-8", revalidate},
		"/manifest.webmanifest":    {"application/manifest+json", revalidate},
		"/icons/icon-192.png":      {"image/png", hour},
		"/assets/app-1a2b.js":      {"text/javascript; charset=utf-8", forever},
		"/assets/codec-3c4d.wasm":  {"application/wasm", forever},
		"/assets/style-5e6f.css":   {"text/css; charset=utf-8", forever},
		"/assets/inter-7a8b.woff2": {"font/woff2", forever},
	}
	s := fixtureSite(t)
	if len(s.files) != len(want) {
		t.Errorf("%d paths are served, want %d", len(s.files), len(want))
	}
	dist := fixture(t)
	for target, expected := range want {
		r := ask(s, "GET", target)
		if r.StatusCode != 200 {
			t.Errorf("%s: status %d", target, r.StatusCode)
			continue
		}
		if got := r.Header.Get("Content-Type"); got != expected[0] {
			t.Errorf("%s: type %q, want %q", target, got, expected[0])
		}
		if got := r.Header.Get("Cache-Control"); got != expected[1] {
			t.Errorf("%s: cache %q, want %q", target, got, expected[1])
		}
		name := strings.TrimPrefix(target, "/")
		if name == "" {
			name = "index.html"
		}
		if text(t, r) != string(dist[name].Data) {
			t.Errorf("%s: the bytes differ from the file", target)
		}
	}
}

// TestEmbeddedApp runs the same checks on the app compiled into this binary.
// The image build sets the variable, so a real release is always covered.
func TestEmbeddedApp(t *testing.T) {
	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		t.Fatal(err)
	}
	s, err := newSite(dist, headersJSON)
	if err != nil {
		if os.Getenv("REQUIRE_DIST") != "" {
			t.Fatal(err)
		}
		t.Skip("no built app in server/dist: ", err)
	}
	// The licenses of what the app carries ask for their notices in every copy.
	if r := ask(s, "GET", "/notices.txt"); r.StatusCode != 200 || len(text(t, r)) < 1000 ||
		!strings.HasPrefix(r.Header.Get("Content-Type"), "text/plain") {
		t.Errorf("notices.txt: status %d, type %q: the third-party notices are not in this build",
			r.StatusCode, r.Header.Get("Content-Type"))
	}
	err = fs.WalkDir(dist, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if r := ask(s, "GET", "/"+name); name != "." && r.StatusCode != 404 {
				t.Errorf("folder %s: status %d", name, r.StatusCode)
			}
			return nil
		}
		original, isVariant := strings.CutSuffix(strings.TrimSuffix(name, ".br"), ".gz")
		isVariant = isVariant || original != name
		private := name == keepFile || name == pagesFile || name == notFoundFile || isVariant
		r := ask(s, "GET", "/"+name)
		wantHeaders(t, name, r.Header)
		if private {
			if r.StatusCode != 404 {
				t.Errorf("%s: status %d, want 404", name, r.StatusCode)
			}
			return nil
		}
		body, _ := fs.ReadFile(dist, name)
		if r.StatusCode != 200 || text(t, r) != string(body) {
			t.Errorf("%s: not served as embedded (status %d)", name, r.StatusCode)
		}
		if r.Header.Get("Content-Type") == "" || r.Header.Get("Cache-Control") != s.policy.cacheFor("/"+name) {
			t.Errorf("%s: wrong type or cache header: %v", name, r.Header)
		}
		// Brotli needs a decoder the standard library lacks. The build script
		// checks that one; gzip is checked here as well.
		if zipped, err := fs.ReadFile(dist, name+".gz"); err == nil {
			reader, err := gzip.NewReader(bytes.NewReader(zipped))
			if err != nil {
				t.Errorf("%s.gz: %v", name, err)
				return nil
			}
			if plain, err := io.ReadAll(reader); err != nil || !bytes.Equal(plain, body) {
				t.Errorf("%s.gz does not unpack to %s", name, name)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestOnlyGetAndHead(t *testing.T) {
	addr, _ := startServer(t, fixtureSite(t))
	for _, method := range []string{"POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT", "PROPFIND", "get"} {
		for _, target := range []string{"/", "/index.html", "/healthz", "/missing", "*"} {
			if method == "CONNECT" && target == "*" {
				continue
			}
			r, _ := raw(t, addr, method+" "+target+" HTTP/1.1\r\nHost: x\r\n\r\n")
			if r.StatusCode != 405 {
				t.Errorf("%s %s: status %d, want 405", method, target, r.StatusCode)
			}
			if got := r.Header.Get("Allow"); got != "GET, HEAD" {
				t.Errorf("%s %s: Allow %q", method, target, got)
			}
			wantHeaders(t, method+" "+target, r.Header)
		}
	}
}

func TestHeadMatchesGetWithoutABody(t *testing.T) {
	s := fixtureSite(t)
	for _, target := range []string{"/", "/assets/app-1a2b.js", "/healthz", "/missing"} {
		get, head := ask(s, "GET", target), ask(s, "HEAD", target)
		if body := text(t, head); body != "" {
			t.Errorf("HEAD %s sent a body: %q", target, body)
		}
		if get.StatusCode != head.StatusCode || fmt.Sprint(get.Header) != fmt.Sprint(head.Header) {
			t.Errorf("HEAD %s differs from GET:\n%d %v\n%d %v", target, head.StatusCode, head.Header, get.StatusCode, get.Header)
		}
	}
}

func TestTraversalNeverEscapes(t *testing.T) {
	addr, _ := startServer(t, fixtureSite(t))
	for _, target := range []string{
		"/../etc/passwd",
		"/../../../../etc/passwd",
		"/assets/../index.html",
		"/assets/../../etc/passwd",
		"/./index.html",
		"/index.html/.",
		"/index.html/",
		"/%2e%2e/",
		"/%2e%2e/etc/passwd",
		"/%2e%2e%2fetc%2fpasswd",
		"/..%2f..%2fetc%2fpasswd",
		"/assets%2fapp-1a2b.js",
		"/assets/%2e%2e/index.html",
		"/%252e%252e/etc/passwd",
		"//",
		"//index.html",
		"//etc/passwd",
		"/assets//app-1a2b.js",
		"/..\\..\\etc\\passwd",
		"/..%5c..%5cetc%5cpasswd",
		"/assets\\app-1a2b.js",
		"/assets%5capp-1a2b.js",
		"/%69ndex.html",
		"/index.html%00",
		"/index.html%00.png",
		"/index.html;x",
		"/INDEX.HTML",
		"/etc/passwd",
		"/proc/self/environ",
		"http://x/../etc/passwd",
		"http://x",
	} {
		r, body := raw(t, addr, "GET "+target+" HTTP/1.1\r\nHost: x\r\n\r\n")
		if r.StatusCode != 404 {
			t.Errorf("%s: status %d, want 404", target, r.StatusCode)
		}
		if !strings.Contains(body, "not found") {
			t.Errorf("%s: unexpected body %q", target, body)
		}
		wantHeaders(t, target, r.Header)
	}
}

func TestFoldersAndPrivateFilesDoNotExist(t *testing.T) {
	s := fixtureSite(t)
	for _, target := range []string{
		"/assets", "/assets/", "/icons", "/icons/", "/dist", "/dist/index.html",
		"/_headers", "/.keep", "/404.html", "/headers.json", "/missing",
		"/assets/app-1a2b.js.br", "/assets/app-1a2b.js.gz",
	} {
		r := ask(s, "GET", target)
		if r.StatusCode != 404 {
			t.Errorf("%s: status %d, want 404", target, r.StatusCode)
		}
		if got := r.Header.Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: a 404 may be cached: %q", target, got)
		}
		if body := text(t, r); strings.Contains(body, "app-1a2b") {
			t.Errorf("%s: the answer lists files: %q", target, body)
		}
	}
}

func TestEveryAnswerCarriesEveryHeader(t *testing.T) {
	s := fixtureSite(t)
	etag := ask(s, "GET", "/").Header.Get("ETag")
	for _, c := range []struct {
		method, target string
		status         int
		headers        []string
	}{
		{"GET", "/", 200, nil},
		{"HEAD", "/", 200, nil},
		{"GET", "/assets/app-1a2b.js", 200, []string{"Accept-Encoding", "br"}},
		{"GET", "/", 304, []string{"If-None-Match", etag}},
		{"GET", "/missing", 404, nil},
		{"POST", "/", 405, nil},
		{"GET", "/healthz", 200, nil},
	} {
		r := ask(s, c.method, c.target, c.headers...)
		if r.StatusCode != c.status {
			t.Errorf("%s %s: status %d, want %d", c.method, c.target, r.StatusCode, c.status)
		}
		wantHeaders(t, fmt.Sprintf("%s %s (%d)", c.method, c.target, c.status), r.Header)
	}
}

func TestCompressionIsNegotiated(t *testing.T) {
	s := fixtureSite(t)
	dist := fixture(t)
	const target = "/assets/app-1a2b.js"
	for accept, want := range map[string]string{
		"":                         "",
		"br":                       "br",
		"BR":                       "br",
		"gzip":                     "gzip",
		"gzip, deflate, br, zstd":  "br",
		"gzip, br;q=0":             "gzip",
		"gzip;q=0, br;q=0":         "",
		"br ; q=0.0, gzip ; q=0.5": "gzip",
		"*":                        "br",
		"*, br;q=0":                "gzip",
		"*;q=0":                    "",
		"identity":                 "",
		"deflate":                  "",
		"brotli":                   "",
		"br;q=nonsense":            "",
	} {
		r := ask(s, "GET", target, "Accept-Encoding", accept)
		if got := r.Header.Get("Content-Encoding"); got != want {
			t.Errorf("Accept-Encoding %q: got %q, want %q", accept, got, want)
		}
		if got := r.Header.Get("Vary"); got != "Accept-Encoding" {
			t.Errorf("Accept-Encoding %q: Vary %q", accept, got)
		}
		if got := r.Header.Get("Content-Type"); got != "text/javascript; charset=utf-8" {
			t.Errorf("Accept-Encoding %q: type %q", accept, got)
		}
		name := "assets/app-1a2b.js" + map[string]string{"": "", "br": ".br", "gzip": ".gz"}[want]
		if text(t, r) != string(dist[name].Data) {
			t.Errorf("Accept-Encoding %q: the body is not %s", accept, name)
		}
	}
	if r := ask(s, "GET", target, "Accept-Encoding", "gzip;q=0", "Accept-Encoding", "br"); r.Header.Get("Content-Encoding") != "br" {
		t.Error("a second Accept-Encoding line is ignored")
	}
}

func TestNotModified(t *testing.T) {
	s := fixtureSite(t)
	const target = "/assets/app-1a2b.js"
	seen := map[string]string{}
	for _, encoding := range []string{"identity", "gzip", "br"} {
		first := ask(s, "GET", target, "Accept-Encoding", encoding)
		etag := first.Header.Get("ETag")
		if !strings.HasPrefix(etag, `"`) || !strings.HasSuffix(etag, `"`) {
			t.Fatalf("%s: %q is not a strong ETag", encoding, etag)
		}
		if other, dup := seen[etag]; dup {
			t.Errorf("%s and %s share an ETag but not their bytes", encoding, other)
		}
		seen[etag] = encoding
		for _, value := range []string{etag, "W/" + etag, `"other", ` + etag, "*"} {
			r := ask(s, "GET", target, "Accept-Encoding", encoding, "If-None-Match", value)
			if r.StatusCode != 304 {
				t.Errorf("%s, If-None-Match %s: status %d, want 304", encoding, value, r.StatusCode)
			}
			if body := text(t, r); body != "" {
				t.Errorf("a 304 has a body: %q", body)
			}
			for _, name := range []string{"ETag", "Cache-Control", "Vary"} {
				if r.Header.Get(name) != first.Header.Get(name) {
					t.Errorf("304 %s is %q, want %q", name, r.Header.Get(name), first.Header.Get(name))
				}
			}
		}
		if r := ask(s, "GET", target, "Accept-Encoding", encoding, "If-None-Match", `"other"`); r.StatusCode != 200 {
			t.Errorf("%s: a stale ETag got %d, want 200", encoding, r.StatusCode)
		}
	}
}

func TestADamagedBuildDoesNotStart(t *testing.T) {
	for name, change := range map[string]func(fstest.MapFS){
		"no index.html":           func(d fstest.MapFS) { delete(d, "index.html") },
		"unknown type":            func(d fstest.MapFS) { d["assets/tool.exe"] = &fstest.MapFile{} },
		"no extension":            func(d fstest.MapFS) { d["Makefile"] = &fstest.MapFile{} },
		"hidden file":             func(d fstest.MapFS) { d[".env"] = &fstest.MapFile{} },
		"hidden folder":           func(d fstest.MapFS) { d[".git/config.txt"] = &fstest.MapFile{} },
		"variant without a file":  func(d fstest.MapFS) { d["assets/gone.js.br"] = &fstest.MapFile{} },
		"compressed file by name": func(d fstest.MapFS) { d["backup.tar.gz"] = &fstest.MapFile{} },
	} {
		dist := fixture(t)
		change(dist)
		if _, err := newSite(dist, headersJSON); err == nil {
			t.Errorf("%s: the server would start", name)
		}
	}
}
