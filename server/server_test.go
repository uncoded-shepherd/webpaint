package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

// TestBodiesAreNeverRead offers bodies in every form and checks how much the
// server took. What the client manages to send only shows the kernel's buffers,
// so the listener counts what the server itself read.
func TestBodiesAreNeverRead(t *testing.T) {
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	read := make(chan int, 1)
	server := newServer(fixtureSite(t), slog.New(slog.DiscardHandler))
	go server.Serve(&countingListener{inner, read})
	defer server.Close()

	const size = 200 << 10
	body := strings.Repeat("x", size)
	for name, request := range map[string]struct {
		head string
		want int
	}{
		"POST with a length":   {"POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 204800\r\n\r\n", 405},
		"POST in chunks":       {"POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n32000\r\n", 405},
		"PUT with a trailer":   {"PUT /x HTTP/1.1\r\nHost: x\r\nTrailer: A\r\nTransfer-Encoding: chunked\r\n\r\n32000\r\n", 405},
		"GET with a length":    {"GET / HTTP/1.1\r\nHost: x\r\nContent-Length: 204800\r\n\r\n", 400},
		"GET in chunks":        {"GET / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n32000\r\n", 400},
		"POST that asks first": {"POST / HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 204800\r\n\r\n", 405},
	} {
		conn, err := net.Dial("tcp", inner.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		conn.SetDeadline(time.Now().Add(5 * time.Second))
		io.WriteString(conn, request.head)
		go io.WriteString(conn, body)
		response, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatalf("%s: the refusal did not arrive: %v", name, err)
		}
		if response.StatusCode != request.want {
			t.Errorf("%s: status %d, want %d", name, response.StatusCode, request.want)
		}
		if !response.Close {
			t.Errorf("%s: the connection stays open with an unread body on it", name)
		}
		wantHeaders(t, name, response.Header)
		io.Copy(io.Discard, response.Body)
		conn.Close()
		// The first read takes the head and whatever arrived with it, at most
		// one 4 KB buffer.
		if got := <-read; got > 4096 {
			t.Errorf("%s: the server read %d bytes", name, got)
		}
	}
}

type countingListener struct {
	net.Listener
	total chan int
}

func (l *countingListener) Accept() (net.Conn, error) {
	conn, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return &countingConn{TCPConn: conn.(*net.TCPConn), total: l.total}, nil
}

type countingConn struct {
	*net.TCPConn
	read   int
	total  chan int
	closed bool
}

func (c *countingConn) Read(b []byte) (int, error) {
	n, err := c.TCPConn.Read(b)
	c.read += n
	return n, err
}

func (c *countingConn) Close() error {
	if !c.closed {
		c.closed = true
		c.total <- c.read
	}
	return c.TCPConn.Close()
}

func TestTimeoutsAndLimits(t *testing.T) {
	s := newServer(fixtureSite(t), slog.New(slog.DiscardHandler))
	if s.ReadHeaderTimeout != 5*time.Second || s.ReadTimeout != 10*time.Second ||
		s.WriteTimeout != 30*time.Second || s.IdleTimeout != 75*time.Second {
		t.Errorf("timeouts changed: %v %v %v %v", s.ReadHeaderTimeout, s.ReadTimeout, s.WriteTimeout, s.IdleTimeout)
	}
	if s.MaxHeaderBytes != 16<<10 {
		t.Errorf("MaxHeaderBytes = %d", s.MaxHeaderBytes)
	}
	if !s.Protocols.HTTP1() || s.Protocols.HTTP2() || s.Protocols.UnencryptedHTTP2() {
		t.Errorf("protocols = %v, want HTTP/1 only", s.Protocols)
	}
}

func TestHugeHeadersAreRefused(t *testing.T) {
	addr, _ := startServer(t, fixtureSite(t))
	r, _ := raw(t, addr, "GET / HTTP/1.1\r\nHost: x\r\nX-Big: "+strings.Repeat("x", 24<<10)+"\r\n\r\n")
	if r.StatusCode != http.StatusRequestHeaderFieldsTooLarge {
		t.Errorf("status %d, want 431", r.StatusCode)
	}
}

// TestConnectionLimit fills the server through the same path main uses.
func TestConnectionLimit(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() {
		serve(ctx, endpoint{listener, newServer(fixtureSite(t), slog.New(slog.DiscardHandler)), maxConns, nil})
		close(stopped)
	}()

	// A held connection has been answered once, so its place is taken.
	hold := func() net.Conn {
		conn, err := net.Dial("tcp", listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		io.WriteString(conn, "GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
		return conn
	}
	answered := func(conn net.Conn, wait time.Duration) bool {
		conn.SetReadDeadline(time.Now().Add(wait))
		_, err := conn.Read(make([]byte, 1))
		return err == nil
	}
	var held []net.Conn
	defer func() {
		for _, conn := range held {
			conn.Close()
		}
		stop()
		<-stopped
	}()
	for i := range maxConns {
		held = append(held, hold())
		if !answered(held[i], 5*time.Second) {
			t.Fatalf("connection %d was not served", i+1)
		}
	}
	extra := hold()
	defer extra.Close()
	if answered(extra, 300*time.Millisecond) {
		t.Fatalf("connection %d was served, past the limit", maxConns+1)
	}
	held[0].Close()
	if !answered(extra, 5*time.Second) {
		t.Fatal("closing a connection did not free its place")
	}
}

// TestStalledReadersAreCheap asks for a large file, never reads it, and counts
// what the server managed to hand to the kernel.
func TestStalledReadersAreCheap(t *testing.T) {
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	written := &atomic.Int64{}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		chunk := make([]byte, 4096)
		for {
			if _, err := w.Write(chunk); err != nil {
				return
			}
			written.Add(int64(len(chunk)))
		}
	})}
	go server.Serve(limitConns(inner, maxConns))
	defer server.Close()

	// The receiving side is kept small, so what is counted is the sender's.
	conn, err := net.Dial("tcp", inner.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.(*net.TCPConn).SetReadBuffer(4096)
	io.WriteString(conn, "GET / HTTP/1.1\r\nHost: x\r\n\r\n")
	last := int64(-1)
	for now := written.Load(); now != last || now == 0; now = written.Load() {
		last = now
		time.Sleep(200 * time.Millisecond)
	}
	if last > 512<<10 {
		t.Errorf("one stalled reader holds %d KB", last>>10)
	}
}

func TestShutdownFinishesAndStops(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	started, finish := make(chan struct{}), make(chan struct{})
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-finish
		io.WriteString(w, "done")
	})}
	ctx, stop := context.WithCancel(context.Background())
	stopped := make(chan error, 1)
	go func() { stopped <- serve(ctx, endpoint{listener, server, maxConns, nil}) }()

	answer := make(chan string, 1)
	go func() {
		response, err := http.Get("http://" + listener.Addr().String())
		if err != nil {
			answer <- err.Error()
			return
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		answer <- string(body)
	}()
	<-started
	stop()
	time.Sleep(50 * time.Millisecond)
	close(finish)
	if got := <-answer; got != "done" {
		t.Errorf("a request in progress was cut off: %s", got)
	}
	select {
	case err := <-stopped:
		if err != nil {
			t.Errorf("shutdown: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the server did not stop")
	}
}

func TestHealthEndpointAndCheck(t *testing.T) {
	addr, _ := startServer(t, fixtureSite(t))
	r, body := raw(t, addr, "GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
	if r.StatusCode != 200 || body != "ok" {
		t.Errorf("healthz: %d %q", r.StatusCode, body)
	}
	if err := checkHealth(addr); err != nil {
		t.Errorf("a healthy server is reported as unhealthy: %v", err)
	}
	// A proxy in the environment must not be asked.
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	t.Setenv("http_proxy", "http://127.0.0.1:1")
	var out strings.Builder
	if code := run([]string{"-healthcheck", "-health-addr", addr}, &out, &out); code != 0 {
		t.Errorf("-healthcheck: exit %d, want 0: %s", code, out.String())
	}

	other, _ := net.Listen("tcp", "127.0.0.1:0")
	defer other.Close()
	go http.Serve(other, http.NotFoundHandler())
	if code := run([]string{"-healthcheck", "-health-addr", other.Addr().String()}, &out, &out); code != 1 {
		t.Errorf("-healthcheck against a broken server: exit %d, want 1", code)
	}
	dead, _ := net.Listen("tcp", "127.0.0.1:0")
	deadAddr := dead.Addr().String()
	dead.Close()
	if code := run([]string{"-healthcheck", "-health-addr", deadAddr}, &out, &out); code != 1 {
		t.Errorf("-healthcheck with nothing listening: exit %d, want 1", code)
	}
}

func TestLogLineLeavesOutWhatIsPrivate(t *testing.T) {
	addr, log := startServer(t, fixtureSite(t))
	raw(t, addr, "GET /sw.js?token=SECRETQUERY HTTP/1.1\r\nHost: SECRETHOST\r\n"+
		"Cookie: SECRETCOOKIE\r\nUser-Agent: SECRETAGENT\r\nReferer: http://SECRETREFERER/\r\nConnection: close\r\n\r\n")
	raw(t, addr, "GET /a%0a%22forged%22 HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
	raw(t, addr, "GET /"+strings.Repeat("y", 5000)+" HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")

	var lines []string
	for range 100 {
		lines = strings.Split(strings.TrimSpace(log.String()), "\n")
		if len(lines) >= 3 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(lines) != 3 {
		t.Fatalf("%d log lines for 3 requests:\n%s", len(lines), log.String())
	}
	if strings.Contains(log.String(), "SECRET") {
		t.Errorf("the log has part of the query or the headers:\n%s", log.String())
	}
	if len(lines[2]) > 600 {
		t.Errorf("one request wrote %d bytes of log", len(lines[2]))
	}
	var entry map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &entry); err != nil {
		t.Fatal(err)
	}
	if entry["method"] != "GET" || entry["path"] != "/sw.js" || entry["status"] != 200.0 || entry["bytes"] != 22.0 {
		t.Errorf("log line: %s", lines[0])
	}
	if _, ok := entry["duration_ms"].(float64); !ok {
		t.Errorf("no duration: %s", lines[0])
	}
	if len(entry) != 8 {
		t.Errorf("the log line has extra fields: %s", lines[0])
	}
}

func TestBadFlags(t *testing.T) {
	var out strings.Builder
	for _, args := range [][]string{{"-root", "/"}, {"extra"}} {
		if code := run(args, &out, &out); code != 2 {
			t.Errorf("%v: exit %d, want 2", args, code)
		}
	}
}

// startBoth runs the two ports the way main does.
func startBoth(t *testing.T, s *site) (addr, healthAddr string) {
	t.Helper()
	main, err := listen("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	health, err := listen("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.DiscardHandler)
	ctx, stop := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() {
		serve(ctx, endpoint{main, newServer(s, log), maxConns, s}, endpoint{health, newHealthServer(s, log), healthConns, nil})
		close(stopped)
	}()
	t.Cleanup(func() { stop(); <-stopped })
	return main.Addr().String(), health.Addr().String()
}

// The numbers in main.go are only a bound if they add up to less than the
// container has. The kernel keeps twice what is asked for.
func TestTheWorstCaseFitsTheContainer(t *testing.T) {
	const container = 128 << 20
	sockets := (maxConns + healthConns) * 2 * (sendBuffer + receiveBuffer)
	if spare := container - sockets - memoryLimit; spare < 16<<20 {
		t.Errorf("sockets %d MB + heap target %d MB leave %d MB of 128", sockets>>20, memoryLimit>>20, spare>>20)
	}
	if receiveBuffer < 16<<10 {
		t.Errorf("a %d byte receive buffer is smaller than the largest request head", receiveBuffer)
	}
}

// A probe must get its answer while one client holds every place on the main
// port. Without a port of its own it would wait behind them and time out.
func TestHealthAnswersWhileEveryPlaceIsTaken(t *testing.T) {
	addr, healthAddr := startBoth(t, fixtureSite(t))
	for i := range maxConns {
		conn, err := net.Dial("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		io.WriteString(conn, "GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		if _, err := conn.Read(make([]byte, 1)); err != nil {
			t.Fatalf("connection %d was not served", i+1)
		}
	}
	late, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer late.Close()
	io.WriteString(late, "GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
	late.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	if _, err := late.Read(make([]byte, 1)); err == nil {
		t.Fatal("the main port is not full, so this test proves nothing")
	}

	r, body := raw(t, healthAddr, "GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
	if r.StatusCode != 200 || body != "ok" {
		t.Errorf("health port: %d %q", r.StatusCode, body)
	}
	if err := checkHealth(healthAddr); err != nil {
		t.Errorf("the check fails while the main port is full: %v", err)
	}
}

func TestHealthPortServesNothingElse(t *testing.T) {
	_, healthAddr := startBoth(t, fixtureSite(t))
	for request, want := range map[string]int{
		"GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n":                       200,
		"HEAD /healthz HTTP/1.1\r\nHost: x\r\n\r\n":                      200,
		"GET / HTTP/1.1\r\nHost: x\r\n\r\n":                              404,
		"GET /index.html HTTP/1.1\r\nHost: x\r\n\r\n":                    404,
		"GET /assets/app-1a2b.js HTTP/1.1\r\nHost: x\r\n\r\n":            404,
		"GET /healthz/ HTTP/1.1\r\nHost: x\r\n\r\n":                      404,
		"POST /healthz HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n": 405,
		"GET /healthz HTTP/1.1\r\nHost: x\r\nContent-Length: 1\r\n\r\nx": 400,
	} {
		r, body := raw(t, healthAddr, request)
		if r.StatusCode != want {
			t.Errorf("%.30q: status %d, want %d", request, r.StatusCode, want)
		}
		if strings.Contains(body, "app") {
			t.Errorf("%.30q: the health port sent part of the app", request)
		}
		wantHeaders(t, request, r.Header)
		if !r.Close {
			t.Errorf("%.30q: the health port kept the connection", request)
		}
	}
}

// Idle connections cannot hold the health port either: each is dropped after
// two seconds without a request.
func TestHealthPortFreesItsPlaces(t *testing.T) {
	_, healthAddr := startBoth(t, fixtureSite(t))
	s := newHealthServer(fixtureSite(t), slog.New(slog.DiscardHandler))
	if s.ReadHeaderTimeout != 2*time.Second || s.ReadTimeout != 2*time.Second || s.WriteTimeout != 2*time.Second || s.MaxHeaderBytes != 4<<10 {
		t.Errorf("health limits changed: %v %v %v %d", s.ReadHeaderTimeout, s.ReadTimeout, s.WriteTimeout, s.MaxHeaderBytes)
	}
	for range healthConns {
		conn, err := net.Dial("tcp", healthAddr)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
	}
	start := time.Now()
	r, _ := raw(t, healthAddr, "GET /healthz HTTP/1.1\r\nHost: x\r\n\r\n")
	if r.StatusCode != 200 {
		t.Errorf("status %d", r.StatusCode)
	}
	if waited := time.Since(start); waited < time.Second {
		t.Errorf("answered after %v: the health port has no limit of its own", waited)
	}
}

// bigFS is a dist with one large file that exists nowhere: its bytes are made
// up as they are read. Whatever the server keeps of it is the server's copy.
type bigFS struct {
	fstest.MapFS
	size int64
}

type bigFile struct {
	size, at int64
}

func (f bigFS) Open(name string) (fs.File, error) {
	if name == "assets/big-0000.wasm" {
		return &bigFile{size: f.size}, nil
	}
	return f.MapFS.Open(name)
}

func (f *bigFile) Stat() (fs.FileInfo, error) { return f, nil }
func (f *bigFile) Close() error               { return nil }
func (f *bigFile) Read(b []byte) (int, error) {
	n, err := f.ReadAt(b, f.at)
	f.at += int64(n)
	return n, err
}
func (f *bigFile) ReadAt(b []byte, at int64) (int, error) {
	if at >= f.size {
		return 0, io.EOF
	}
	n := int(min(int64(len(b)), f.size-at))
	for i := range n {
		b[i] = byte(at + int64(i))
	}
	return n, nil
}
func (f *bigFile) Name() string       { return "big-0000.wasm" }
func (f *bigFile) Size() int64        { return f.size }
func (f *bigFile) Mode() fs.FileMode  { return 0o444 }
func (f *bigFile) ModTime() time.Time { return time.Time{} }
func (f *bigFile) IsDir() bool        { return false }
func (f *bigFile) Sys() any           { return nil }

func bigSite(t *testing.T, size int64) *site {
	t.Helper()
	files := fixture(t)
	files["assets/big-0000.wasm"] = &fstest.MapFile{}
	s, err := newSite(bigFS{files, size}, headersJSON)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// Every megabyte of the app that the server copies is a megabyte the
// container can never get back. The files are sent from where they are.
func TestFilesAreServedWithoutACopy(t *testing.T) {
	const size = 32 << 20
	heap := func() uint64 {
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return m.HeapAlloc
	}
	before := heap()
	s := bigSite(t, size)
	if grew := int64(heap()) - int64(before); grew > 1<<20 {
		t.Errorf("loading a %d MB file kept %d KB", size>>20, grew>>10)
	}

	addr, _ := startServer(t, s)
	response, err := http.Get("http://" + addr + "/assets/big-0000.wasm")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.ContentLength != size {
		t.Errorf("Content-Length %d", response.ContentLength)
	}
	got, wrong := int64(0), false
	buffer := make([]byte, 64<<10)
	for {
		n, err := response.Body.Read(buffer)
		for i := range n {
			wrong = wrong || buffer[i] != byte(got+int64(i))
		}
		got += int64(n)
		if err != nil {
			break
		}
	}
	if got != size || wrong {
		t.Errorf("received %d bytes of %d, damaged: %v", got, size, wrong)
	}
	if grew := int64(heap()) - int64(before); grew > 1<<20 {
		t.Errorf("serving a %d MB file kept %d KB", size>>20, grew>>10)
	}
	runtime.KeepAlive(s)

	// The app itself, as the compiler stored it, must be readable in place.
	// Any file will do: a real build has no placeholder, a bare checkout has
	// nothing else.
	name := ""
	fs.WalkDir(embedded, "dist", func(path string, entry fs.DirEntry, err error) error {
		if err == nil && !entry.IsDir() && name == "" {
			name = path
		}
		return err
	})
	opened, err := embedded.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := opened.(io.ReaderAt); !ok {
		t.Error("embedded files can no longer be read in place: every file would be copied at startup")
	}
}

// A client that asks for a large file and takes none of it holds a place. It
// must lose it after the stall timeout, not after the whole write timeout.
func TestAStalledDownloadLosesItsPlace(t *testing.T) {
	if stallTimeout >= writeTimeout || stallTimeout > 5*time.Second {
		t.Errorf("stallTimeout %v does not free a place early", stallTimeout)
	}
	s := bigSite(t, 32<<20)
	s.stall = 300 * time.Millisecond
	listener, err := listen("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := newServer(s, slog.New(slog.DiscardHandler))
	// One place: whoever has it makes the port crowded.
	limited := limitConns(listener, 1)
	s.crowded = limited.crowded
	go server.Serve(limited)
	defer server.Close()

	stalled, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer stalled.Close()
	stalled.(*net.TCPConn).SetReadBuffer(4096)
	io.WriteString(stalled, "GET /assets/big-0000.wasm HTTP/1.1\r\nHost: x\r\n\r\n")

	start := time.Now()
	r, body := raw(t, listener.Addr().String(), "GET /sw.js HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
	if r.StatusCode != 200 || body == "" {
		t.Errorf("the visitor behind a stalled download got %d", r.StatusCode)
	}
	if waited := time.Since(start); waited < 200*time.Millisecond {
		t.Errorf("served after %v: the stalled download held no place, so this test proves nothing", waited)
	}

	// A download that keeps moving is not cut off, however long the file.
	response, err := http.Get("http://" + listener.Addr().String() + "/assets/big-0000.wasm")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	got := int64(0)
	buffer := make([]byte, 256<<10)
	for {
		n, err := response.Body.Read(buffer)
		got += int64(n)
		if err != nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got != 32<<20 {
		t.Errorf("a slow but steady download got %d bytes of %d", got, 32<<20)
	}
}

// A phone on a weak connection takes nothing for seconds at a time. While the
// server has room, that must not cost it the download: a cut file starts again
// from zero, and a cut script means no app.
func TestASlowVisitorIsNotCutOffWhileThereIsRoom(t *testing.T) {
	if calmStallTimeout < 15*time.Second || calmStallTimeout >= writeTimeout {
		t.Errorf("calmStallTimeout %v", calmStallTimeout)
	}
	t.Parallel()
	const size = 1 << 20
	addr, _ := startBoth(t, bigSite(t, size))
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	// A window small enough that the server's buffer fills and it has to
	// wait, and large enough that the rest arrives well inside the write
	// timeout once the pause is over.
	conn.(*net.TCPConn).SetReadBuffer(32 << 10)
	io.WriteString(conn, "GET /assets/big-0000.wasm HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if _, err := io.ReadFull(response.Body, make([]byte, 64<<10)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(6 * time.Second)
	rest, err := io.Copy(io.Discard, response.Body)
	if got := rest + 64<<10; err != nil || got != size {
		t.Errorf("after a pause of 6 seconds the download ended at %d bytes of %d: %v", got, size, err)
	}
}
