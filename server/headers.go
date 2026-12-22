package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// policy is deploy/headers.json: the headers on every response, the
// Cache-Control value for each path, and the closed list of file types.
type policy struct {
	Headers      map[string]string `json:"headers"`
	CacheControl map[string]string `json:"cacheControl"`
	ContentTypes map[string]string `json:"contentTypes"`
}

// requiredHeaders guards against a damaged headers.json. The server refuses to
// start rather than serve the app without its protections.
var requiredHeaders = []string{
	"Content-Security-Policy",
	"Strict-Transport-Security",
	"X-Content-Type-Options",
	"Referrer-Policy",
	"Permissions-Policy",
	"Cross-Origin-Opener-Policy",
	"Cross-Origin-Embedder-Policy",
	"Cross-Origin-Resource-Policy",
}

const cacheDefault = "/*"

func parsePolicy(data []byte) (*policy, error) {
	var p policy
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&p); err != nil {
		return nil, fmt.Errorf("headers.json: %w", err)
	}
	for _, name := range requiredHeaders {
		if p.Headers[name] == "" {
			return nil, fmt.Errorf("headers.json: %s is missing", name)
		}
	}
	for name, value := range p.Headers {
		if http.CanonicalHeaderKey(name) != name || !printable(value) {
			return nil, fmt.Errorf("headers.json: %q is not a clean header", name)
		}
	}
	if p.CacheControl[cacheDefault] == "" {
		return nil, errors.New("headers.json: cacheControl has no \"/*\" entry")
	}
	for pattern, value := range p.CacheControl {
		if !strings.HasPrefix(pattern, "/") || strings.Contains(strings.TrimSuffix(pattern, "/*"), "*") || !printable(value) {
			return nil, fmt.Errorf("headers.json: bad cacheControl entry %q", pattern)
		}
	}
	for extension, value := range p.ContentTypes {
		if !strings.HasPrefix(extension, ".") || !printable(value) {
			return nil, fmt.Errorf("headers.json: bad contentTypes entry %q", extension)
		}
	}
	return &p, nil
}

func printable(value string) bool {
	for i := 0; i < len(value); i++ {
		if value[i] < 0x20 || value[i] > 0x7e {
			return false
		}
	}
	return value != ""
}

// cacheFor picks the exact path if it is listed, else the longest matching
// folder, else the default.
func (p *policy) cacheFor(path string) string {
	if value, ok := p.CacheControl[path]; ok {
		return value
	}
	best := cacheDefault
	for pattern := range p.CacheControl {
		folder, isFolder := strings.CutSuffix(pattern, "*")
		if isFolder && strings.HasPrefix(path, folder) && len(pattern) > len(best) {
			best = pattern
		}
	}
	return p.CacheControl[best]
}
