package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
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
		s.WriteTimeout != 30*time.Second || s.IdleTimeout != 60*time.Second {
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
		serve(ctx, listener, newServer(fixtureSite(t), slog.New(slog.DiscardHandler)))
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
	go func() { stopped <- serve(ctx, listener, server) }()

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
	if code := run([]string{"-healthcheck", "-addr", addr}, &out, &out); code != 0 {
		t.Errorf("-healthcheck: exit %d, want 0: %s", code, out.String())
	}

	other, _ := net.Listen("tcp", "127.0.0.1:0")
	defer other.Close()
	go http.Serve(other, http.NotFoundHandler())
	if code := run([]string{"-healthcheck", "-addr", other.Addr().String()}, &out, &out); code != 1 {
		t.Errorf("-healthcheck against a broken server: exit %d, want 1", code)
	}
	dead, _ := net.Listen("tcp", "127.0.0.1:0")
	deadAddr := dead.Addr().String()
	dead.Close()
	if code := run([]string{"-healthcheck", "-addr", deadAddr}, &out, &out); code != 1 {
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
