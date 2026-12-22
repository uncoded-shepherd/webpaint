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
	defaultAddr = ":8080"

	// maxConns and sendBuffer bound memory together. Left alone, the kernel
	// grows the send buffer of each connection to megabytes and charges it to
	// the container, so 150 clients that ask for a large file and never read
	// it are enough to get the process killed at 128 MB.
	maxConns   = 512
	sendBuffer = 64 << 10

	// memoryLimit makes the garbage collector work harder before the
	// container limit is reached. It is a target, not a hard cap.
	memoryLimit = 96 << 20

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
	healthcheck := flags.Bool("healthcheck", false, "ask the running server if it is healthy, then exit 0 or 1")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() > 0 {
		io.WriteString(stderr, "unexpected argument\n")
		return 2
	}

	if *healthcheck {
		if err := checkHealth(*addr); err != nil {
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

	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Error("cannot listen", "error", err.Error())
		return 1
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()

	log.Info("listening", "addr", listener.Addr().String(), "files", len(site.files))
	if err := serve(ctx, listener, newServer(site, log)); err != nil {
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
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		Protocols:         protocols,
		// Otherwise net/http answers "OPTIONS *" itself with a 200, before
		// our method check and without our headers.
		DisableGeneralOptionsHandler: true,
		ErrorLog:                     slog.NewLogLogger(log.Handler(), slog.LevelWarn),
	}
}

// serve runs until ctx ends, then lets requests in progress finish.
func serve(ctx context.Context, listener net.Listener, server *http.Server) error {
	failed := make(chan error, 1)
	go func() { failed <- server.Serve(limitConns(listener, maxConns)) }()

	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}

	grace, cancel := context.WithTimeout(context.Background(), shutdownGrace)
	defer cancel()
	if err := server.Shutdown(grace); err != nil {
		// Slow downloads outlived the grace period. That is still a clean stop.
		if errors.Is(err, context.DeadlineExceeded) {
			return server.Close()
		}
		return err
	}
	return nil
}
