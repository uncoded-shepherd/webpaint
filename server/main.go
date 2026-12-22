// Command server serves the built app, and nothing else.
//
// Every byte it can send is compiled into the binary. It never opens a file,
// never reads a request body and keeps no state, so there is nothing on the
// server for a visitor to reach, change or leave behind.
package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"syscall"
	"time"
)

//go:embed all:dist
var embedded embed.FS

//go:embed headers.json
var headersJSON []byte

const (
	defaultAddr       = ":8080"
	defaultHealthAddr = ":8081"

	// maxConns, sendBuffer and receiveBuffer bound memory together. Left
	// alone, the kernel grows both buffers of each connection to megabytes
	// and charges them to the container: 150 clients that ask for a large
	// file and never read it, or that keep sending and are never read, are
	// enough to get the process killed at 128 MB.
	//
	// The kernel keeps twice the size asked for, so the worst case is
	// 256 x 2 x (64 + 16) KB = 40 MB of sockets. The process itself adds
	// about 50 KB per connection (stack, net/http's buffers, one chunk) and
	// no copy of the app, which is served from the binary's own pages.
	maxConns      = 256
	sendBuffer    = 64 << 10
	receiveBuffer = 16 << 10

	// healthConns is the health port's own allowance. Nothing but a probe has
	// a reason to be there, and an answer takes a moment.
	healthConns = 8

	// memoryLimit makes the garbage collector work harder before the
	// container limit is reached. It is a target, not a hard cap. With the
	// sockets at their worst it leaves 24 MB of the 128.
	memoryLimit = 64 << 20

	// writeTimeout is the longest one answer may take. A download may also
	// not stand still for long, so a place held by someone who never reads
	// comes free well before that: stallTimeout while more than half the
	// places are taken, calmStallTimeout otherwise. The short one alone cut
	// off slow phones: with a full buffer the kernel reports progress only
	// after a third of it has drained, and a weak connection pauses for
	// longer than 5 seconds without being hostile.
	writeTimeout     = 30 * time.Second
	stallTimeout     = 5 * time.Second
	calmStallTimeout = 15 * time.Second

	// idleTimeout is longer than the 60 seconds common load balancers keep an
	// unused connection, so the proxy is the one to close it. The other way
	// round, the proxy now and then sends a request into a connection that
	// has just gone. Idle connections cannot starve the health check, which
	// has a port of its own.
	idleTimeout = 75 * time.Second

	// shutdownGrace stays under the 10 seconds "docker stop" waits.
	shutdownGrace = 8 * time.Second
)

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("server", flag.ContinueOnError)
	flags.SetOutput(stderr)
	addr := flags.String("addr", defaultAddr, "address to listen on")
	healthAddr := flags.String("health-addr", defaultHealthAddr, "address that answers /healthz and nothing else")
	healthcheck := flags.Bool("healthcheck", false, "ask the running server if it is healthy, then exit 0 or 1")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() > 0 {
		io.WriteString(stderr, "unexpected argument\n")
		return 2
	}

	if *healthcheck {
		if err := checkHealth(*healthAddr); err != nil {
			io.WriteString(stderr, "unhealthy: "+err.Error()+"\n")
			return 1
		}
		return 0
	}

	debug.SetMemoryLimit(memoryLimit)
	log := slog.New(slog.NewJSONHandler(stdout, nil))

	dist, err := fs.Sub(embedded, "dist")
	if err != nil {
		log.Error("cannot start", "error", err.Error())
		return 1
	}
	site, err := newSite(dist, headersJSON)
	if err != nil {
		log.Error("cannot start", "error", err.Error())
		return 1
	}

	listener, err := listen(*addr)
	if err != nil {
		log.Error("cannot listen", "error", err.Error())
		return 1
	}
	healthListener, err := listen(*healthAddr)
	if err != nil {
		listener.Close()
		log.Error("cannot listen", "error", err.Error())
		return 1
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()

	log.Info("listening", "addr", listener.Addr().String(), "health", healthListener.Addr().String(), "files", len(site.files))
	err = serve(ctx,
		endpoint{listener, newServer(site, log), maxConns, site},
		endpoint{healthListener, newHealthServer(site, log), healthConns, nil},
	)
	if err != nil {
		log.Error("server failed", "error", err.Error())
		return 1
	}
	log.Info("stopped")
	return 0
}

func newServer(site *site, log *slog.Logger) *http.Server {
	// HTTP/1.1 only. The load balancer in front speaks HTTP/2 to browsers;
	// cleartext HTTP/2 here would only be more surface.
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)

	return &http.Server{
		Handler:           logRequests(log, site),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       idleTimeout,
		MaxHeaderBytes:    16 << 10,
		Protocols:         protocols,
		// Otherwise net/http answers "OPTIONS *" itself with a 200, before
		// our method check and without our headers.
		DisableGeneralOptionsHandler: true,
		ErrorLog:                     slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
}

// newHealthServer answers /healthz on a port of its own. On the main port a
// probe has to queue with everyone else, so one client that holds every place
// there would also make the server look dead and get it restarted or taken out
// of rotation. This port is not published, which leaves nobody to fill it.
//
// Probes are not logged: they say nothing, every few seconds.
func newHealthServer(site *site, log *slog.Logger) *http.Server {
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)

	server := &http.Server{
		Handler:                      http.HandlerFunc(site.serveHealth),
		ReadHeaderTimeout:            2 * time.Second,
		ReadTimeout:                  2 * time.Second,
		WriteTimeout:                 2 * time.Second,
		MaxHeaderBytes:               4 << 10,
		Protocols:                    protocols,
		DisableGeneralOptionsHandler: true,
		ErrorLog:                     slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
	// One question, one answer, and the place is free again.
	server.SetKeepAlivesEnabled(false)
	return server
}

// endpoint is one port: what answers on it, and how many connections it holds.
// A site named here is told when the port is crowded.
type endpoint struct {
	listener net.Listener
	server   *http.Server
	maxConns int
	site     *site
}

// serve runs until ctx ends or a port fails, then lets requests in progress
// finish.
func serve(ctx context.Context, endpoints ...endpoint) error {
	failed := make(chan error, len(endpoints))
	for _, e := range endpoints {
		limited := limitConns(e.listener, e.maxConns)
		if e.site != nil {
			e.site.crowded = limited.crowded
		}
		go func() { failed <- e.server.Serve(limited) }()
	}

	var result error
	select {
	case result = <-failed:
	case <-ctx.Done():
	}

	grace, cancel := context.WithTimeout(context.Background(), shutdownGrace)
	defer cancel()
	for _, e := range endpoints {
		err := e.server.Shutdown(grace)
		// Slow downloads outlived the grace period. That is still a clean stop.
		if errors.Is(err, context.DeadlineExceeded) {
			err = e.server.Close()
		}
		if result == nil {
			result = err
		}
	}
	return result
}
