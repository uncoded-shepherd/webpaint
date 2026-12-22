package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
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
)

// contentTypes is a closed list. The host's MIME tables are never consulted,
// and a file with an unlisted extension stops the server from starting, so a
// new kind of file is always a decision someone made.
var contentTypes = map[string]string{
	".avif":        "image/avif",
	".bcmap":       "application/octet-stream",
	".css":         "text/css; charset=utf-8",
	".gif":         "image/gif",
	".html":        "text/html; charset=utf-8",
	".icc":         "application/vnd.iccprofile",
	".ico":         "image/x-icon",
	".jpg":         "image/jpeg",
	".js":          "text/javascript; charset=utf-8",
	".json":        "application/json",
	".map":         "application/json",
	".mjs":         "text/javascript; charset=utf-8",
	".pfb":         "application/octet-stream",
	".png":         "image/png",
	".svg":         "image/svg+xml",
	".ttf":         "font/ttf",
	".txt":         "text/plain; charset=utf-8",
	".wasm":        "application/wasm",
	".webmanifest": "application/manifest+json",
	".webp":        "image/webp",
	".woff2":       "font/woff2",
}

// variant is one encoding of a file, ready to send.
type variant struct {
	body     []byte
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
}

func newSite(dist fs.FS, headers []byte) (*site, error) {
	policy, err := parsePolicy(headers)
	if err != nil {
		return nil, err
	}
	s := &site{policy: policy, files: map[string]*file{}}
	compressed := map[string][]byte{}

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
		body, err := fs.ReadFile(dist, name)
		if err != nil {
			return err
		}
		if name == notFoundFile {
			s.notFound = body
			return nil
		}
		extension := path.Ext(name)
		if extension == ".br" || extension == ".gz" {
			compressed[name] = body
			return nil
		}
		contentType, known := contentTypes[extension]
		if !known {
			return fmt.Errorf("dist has a file of an unknown type: %s", name)
		}
		s.files["/"+name] = &file{
			contentType:  contentType,
			cacheControl: policy.cacheFor("/" + name),
			identity:     newVariant(body, ""),
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	for name, body := range compressed {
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
		v := newVariant(body, encoding)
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

func newVariant(body []byte, encoding string) variant {
	// The hash is of the encoded bytes, so each encoding has its own ETag, as a
	// strong one must.
	sum := sha256.Sum256(body)
	return variant{body: body, encoding: encoding, etag: `"` + hex.EncodeToString(sum[:16]) + `"`}
}

func (s *site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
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
		return
	}
	if hasBody {
		// A GET with a body means nothing here. Behind a proxy it is mostly
		// seen when someone is trying to make the two disagree.
		s.fail(w, r, http.StatusBadRequest, nil)
		return
	}

	if r.URL.Path == healthPath && r.URL.RawPath == "" {
		header.Set("Content-Type", "text/plain; charset=utf-8")
		header.Set("Cache-Control", "no-store")
		send(w, r, http.StatusOK, []byte(healthBody))
		return
	}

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
	send(w, r, http.StatusOK, v.body)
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
		header.Set("Content-Type", contentTypes[".html"])
	} else {
		header.Set("Content-Type", contentTypes[".txt"])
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
