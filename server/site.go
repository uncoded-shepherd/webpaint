package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	healthPath = "/healthz"
	healthBody = "ok"

	indexFile    = "index.html"
	notFoundFile = "404.html"
	// pagesFile configures Cloudflare Pages, which does not serve it either.
	pagesFile = "_headers"
	// keepFile only exists so the package compiles without a built app.
	keepFile = ".keep"

	htmlType = "text/html; charset=utf-8"
	textType = "text/plain; charset=utf-8"

	// chunkSize is how much of a file is in the process's own memory at a
	// time, for each download in progress.
	chunkSize = 16 << 10
)

var chunks = sync.Pool{New: func() any { return new([chunkSize]byte) }}

// variant is one encoding of a file. The bytes stay where the compiler put
// them: a copy of every file would cost the app's size again in memory that
// can never be given back, where the binary's own pages can.
type variant struct {
	data     io.ReaderAt
	size     int64
	encoding string
	etag     string
}

type file struct {
	contentType  string
	cacheControl string
	identity     variant
	brotli       *variant
	gzip         *variant
}

// site answers every request from a fixed table built at startup. A path that
// is not a key in the table does not exist, which is why traversal has nothing
// to traverse.
type site struct {
	policy   *policy
	files    map[string]*file
	notFound []byte
	// stall is how long a download may stand still while the port is
	// crowded, calmStall while it is not. crowded is set once, before the
	// port opens; without it every moment counts as calm.
	stall     time.Duration
	calmStall time.Duration
	crowded   func() bool
}

func newSite(dist fs.FS, headers []byte) (*site, error) {
	policy, err := parsePolicy(headers)
	if err != nil {
		return nil, err
	}
	s := &site{policy: policy, files: map[string]*file{}, stall: stallTimeout, calmStall: calmStallTimeout}
	compressed := map[string]bool{}

	err = fs.WalkDir(dist, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || name == keepFile || name == pagesFile {
			return nil
		}
		for _, part := range strings.Split(name, "/") {
			if strings.HasPrefix(part, ".") {
				return fmt.Errorf("dist has a hidden file: %s", name)
			}
		}
		if name == notFoundFile {
			s.notFound, err = fs.ReadFile(dist, name)
			return err
		}
		extension := path.Ext(name)
		if extension == ".br" || extension == ".gz" {
			compressed[name] = true
			return nil
		}
		contentType, known := policy.ContentTypes[extension]
		if !known {
			// The host's MIME tables are never asked. A new kind of file is
			// always a decision someone made in headers.json.
			return fmt.Errorf("dist has a file of an unknown type: %s", name)
		}
		identity, err := newVariant(dist, name, "")
		if err != nil {
			return err
		}
		s.files["/"+name] = &file{
			contentType:  contentType,
			cacheControl: policy.cacheFor("/" + name),
			identity:     identity,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	for name := range compressed {
		extension := path.Ext(name)
		base := strings.TrimSuffix(name, extension)
		if base == notFoundFile {
			continue
		}
		original, ok := s.files["/"+base]
		if !ok {
			return nil, fmt.Errorf("dist has %s but not %s", name, base)
		}
		encoding := "br"
		target := &original.brotli
		if extension == ".gz" {
			encoding, target = "gzip", &original.gzip
		}
		v, err := newVariant(dist, name, encoding)
		if err != nil {
			return nil, err
		}
		*target = &v
	}

	index, ok := s.files["/"+indexFile]
	if !ok {
		return nil, errors.New("dist has no index.html: build the app before the server")
	}
	root := *index
	root.cacheControl = policy.cacheFor("/")
	s.files["/"] = &root
	return s, nil
}

func newVariant(dist fs.FS, name, encoding string) (variant, error) {
	// An embedded file is a view of the binary and holds nothing open, so it
	// is kept for good and never closed.
	opened, err := dist.Open(name)
	if err != nil {
		return variant{}, err
	}
	info, err := opened.Stat()
	if err != nil {
		return variant{}, err
	}
	data, inPlace := opened.(io.ReaderAt)
	size := info.Size()
	if !inPlace {
		body, err := io.ReadAll(opened)
		opened.Close()
		if err != nil {
			return variant{}, err
		}
		data, size = bytes.NewReader(body), int64(len(body))
	}
	// The hash is of the encoded bytes, so each encoding has its own ETag, as a
	// strong one must.
	hash := sha256.New()
	buffer := chunks.Get().(*[chunkSize]byte)
	defer chunks.Put(buffer)
	if _, err := io.CopyBuffer(hash, io.NewSectionReader(data, 0, size), buffer[:]); err != nil {
		return variant{}, err
	}
	etag := `"` + hex.EncodeToString(hash.Sum(nil)[:16]) + `"`
	return variant{data: data, size: size, encoding: encoding, etag: etag}, nil
}

// begin does what every answer on every port starts with. It reports false
// when the request has been answered already.
func (s *site) begin(w http.ResponseWriter, r *http.Request) bool {
	header := w.Header()
	for name, value := range s.policy.Headers {
		header.Set(name, value)
	}

	hasBody := r.ContentLength != 0
	if hasBody {
		refuseBody(w)
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		header.Set("Allow", "GET, HEAD")
		s.fail(w, r, http.StatusMethodNotAllowed, nil)
		return false
	}
	if hasBody {
		// A GET with a body means nothing here. Behind a proxy it is mostly
		// seen when someone is trying to make the two disagree.
		s.fail(w, r, http.StatusBadRequest, nil)
		return false
	}

	if r.URL.Path == healthPath && r.URL.RawPath == "" {
		header.Set("Content-Type", textType)
		header.Set("Cache-Control", "no-store")
		send(w, r, http.StatusOK, []byte(healthBody))
		return false
	}
	return true
}

// serveHealth is the whole of the health port: /healthz, and no file.
func (s *site) serveHealth(w http.ResponseWriter, r *http.Request) {
	if s.begin(w, r) {
		s.fail(w, r, http.StatusNotFound, nil)
	}
}

func (s *site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !s.begin(w, r) {
		return
	}
	header := w.Header()

	f := s.lookup(r)
	if f == nil {
		s.fail(w, r, http.StatusNotFound, s.notFound)
		return
	}

	v := f.negotiate(r.Header.Values("Accept-Encoding"))
	header.Set("Cache-Control", f.cacheControl)
	header.Set("ETag", v.etag)
	if f.brotli != nil || f.gzip != nil {
		header.Set("Vary", "Accept-Encoding")
	}
	if etagMatches(r.Header.Values("If-None-Match"), v.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	header.Set("Content-Type", f.contentType)
	if v.encoding != "" {
		header.Set("Content-Encoding", v.encoding)
	}
	s.sendFile(w, r, v)
}

// sendFile copies a file out a chunk at a time. Each chunk gets its own
// deadline: a client that takes nothing for too long is dropped then, not at
// the end of the write timeout, and its place goes to someone who is waiting.
// How long that is depends on whether anyone is likely to be waiting.
func (s *site) sendFile(w http.ResponseWriter, r *http.Request, v *variant) {
	w.Header().Set("Content-Length", strconv.FormatInt(v.size, 10))
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	control := http.NewResponseController(w)
	end := time.Now().Add(writeTimeout)
	buffer := chunks.Get().(*[chunkSize]byte)
	defer chunks.Put(buffer)
	for at := int64(0); at < v.size; {
		n, _ := v.data.ReadAt(buffer[:min(chunkSize, v.size-at)], at)
		if n == 0 {
			// Short of the promised length, net/http drops the connection.
			return
		}
		patience := s.calmStall
		if s.crowded != nil && s.crowded() {
			patience = s.stall
		}
		deadline := time.Now().Add(patience)
		if deadline.After(end) {
			deadline = end
		}
		control.SetWriteDeadline(deadline)
		if _, err := w.Write(buffer[:n]); err != nil {
			return
		}
		at += int64(n)
	}
}

// lookup accepts a path in exactly one spelling. RawPath is set only when the
// client escaped something it had no need to, such as an encoded slash, and
// none of our file names need escaping.
func (s *site) lookup(r *http.Request) *file {
	if r.URL.RawPath != "" || path.Clean(r.URL.Path) != r.URL.Path {
		return nil
	}
	return s.files[r.URL.Path]
}

func (s *site) fail(w http.ResponseWriter, r *http.Request, status int, page []byte) {
	header := w.Header()
	// An error must not outlive its cause in a cache: a file missing during a
	// rollout exists a moment later.
	header.Set("Cache-Control", "no-store")
	if page != nil {
		header.Set("Content-Type", htmlType)
	} else {
		header.Set("Content-Type", textType)
		page = []byte(strings.ToLower(http.StatusText(status)) + "\n")
	}
	send(w, r, status, page)
}

func send(w http.ResponseWriter, r *http.Request, status int, body []byte) {
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		w.Write(body)
	}
}

// refuseBody makes sure the body is never read. Left alone, net/http reads and
// drops up to 256 KB after the handler returns so it can reuse the connection.
// A read deadline in the past makes that read fail at once.
func refuseBody(w http.ResponseWriter) {
	w.Header().Set("Connection", "close")
	http.NewResponseController(w).SetReadDeadline(time.Unix(1, 0))
}

// negotiate prefers Brotli, then gzip, when the client accepts them.
func (f *file) negotiate(accept []string) *variant {
	if f.brotli != nil && accepts(accept, "br") {
		return f.brotli
	}
	if f.gzip != nil && accepts(accept, "gzip") {
		return f.gzip
	}
	return &f.identity
}

func accepts(lines []string, encoding string) bool {
	wildcard := false
	for item := range strings.SplitSeq(strings.Join(lines, ","), ",") {
		name, parameters, _ := strings.Cut(item, ";")
		name = strings.TrimSpace(name)
		if strings.EqualFold(name, encoding) {
			return positiveQuality(parameters)
		}
		if name == "*" {
			wildcard = positiveQuality(parameters)
		}
	}
	return wildcard
}

func positiveQuality(parameters string) bool {
	name, value, found := strings.Cut(parameters, "=")
	if !found || !strings.EqualFold(strings.TrimSpace(name), "q") {
		return true
	}
	quality, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	return err == nil && quality > 0
}

func etagMatches(lines []string, etag string) bool {
	for item := range strings.SplitSeq(strings.Join(lines, ","), ",") {
		item = strings.TrimSpace(item)
		// If-None-Match compares weakly: a CDN may have added the W/ prefix.
		if item == "*" || strings.TrimPrefix(item, "W/") == etag {
			return true
		}
	}
	return false
}
