package main

import (
	"log/slog"
	"net/http"
	"time"
)

const maxLoggedPath = 256

// logRequests writes one line per request. The query string and the headers
// are left out on purpose: they are the parts that can carry something
// personal. So is the client's address.
func logRequests(log *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		recorder := &recorder{ResponseWriter: w}
		next.ServeHTTP(recorder, r)
		log.Info("request",
			"method", clip(r.Method, 16),
			"path", clip(r.URL.Path, maxLoggedPath),
			"status", recorder.status,
			"bytes", recorder.bytes,
			"duration_ms", float64(time.Since(start).Microseconds())/1000,
		)
	})
}

// clip keeps a client from filling the log with one long request.
func clip(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "..."
}

type recorder struct {
	http.ResponseWriter
	status int
	bytes  int
}

func (r *recorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *recorder) Write(body []byte) (int, error) {
	n, err := r.ResponseWriter.Write(body)
	r.bytes += n
	return n, err
}

// Unwrap lets http.ResponseController reach the connection.
func (r *recorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }
