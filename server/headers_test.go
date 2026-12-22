package main

import (
	"bytes"
	"os"
	"regexp"
	"strings"
	"testing"
)

// repoFile reads a file next to server/ in the repository. The image build has
// only part of the repository, so there, and only there, these tests skip.
func repoFile(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("../" + name)
	if err != nil {
		if os.Getenv("IMAGE_BUILD") != "" {
			t.Skip("not part of the image build: ", name)
		}
		t.Fatal(err)
	}
	return data
}

func TestHeadersAreTheSharedOnes(t *testing.T) {
	if !bytes.Equal(headersJSON, repoFile(t, "deploy/headers.json")) {
		t.Error("server/headers.json differs from deploy/headers.json: run node deploy/generate.mjs")
	}
}

// TestHeadersAreTheDocumentedOnes compares with the block in the document, so
// loosening the policy takes a change people will see in two places.
func TestHeadersAreTheDocumentedOnes(t *testing.T) {
	doc := string(repoFile(t, "docs/SERVER_AND_DEPLOY.md"))
	_, rest, _ := strings.Cut(doc, "Every response:\n\n```\n")
	block, _, found := strings.Cut(rest, "\n```")
	if !found {
		t.Fatal("the header block is gone from docs/SERVER_AND_DEPLOY.md")
	}
	block = regexp.MustCompile(`\n\s+`).ReplaceAllString(block, " ")
	documented := map[string]string{}
	for _, line := range strings.Split(block, "\n") {
		name, value, _ := strings.Cut(line, ": ")
		documented[name] = value
	}
	p, err := parsePolicy(headersJSON)
	if err != nil {
		t.Fatal(err)
	}
	if len(documented) != len(p.Headers) {
		t.Errorf("%d headers are documented, %d are served", len(documented), len(p.Headers))
	}
	for name, value := range documented {
		if p.Headers[name] != value {
			t.Errorf("%s:\n served     %q\n documented %q", name, p.Headers[name], value)
		}
	}
}

func TestADamagedPolicyIsRefused(t *testing.T) {
	good := string(headersJSON)
	for name, change := range map[string][2]string{
		"empty":            {good, ""},
		"not JSON":         {good, "headers"},
		"header missing":   {`"Referrer-Policy"`, `"X-Other"`},
		"empty value":      {`"nosniff"`, `""`},
		"line break":       {`"nosniff"`, `"nosniff\r\nX-Injected: 1"`},
		"unclean name":     {`"X-Content-Type-Options"`, `"x-content-type-options"`},
		"no cache default": {`"/*"`, `"/other/*"`},
		"bad extension":    {`".wasm"`, `"wasm"`},
		"inner wildcard":   {`"/sw.js"`, `"/*/sw.js"`},
		"unknown field":    {`"cacheControl"`, `"extra": {}, "cacheControl"`},
	} {
		if !strings.Contains(good, change[0]) {
			t.Fatalf("%s: headers.json no longer has %s", name, change[0])
		}
		if _, err := parsePolicy([]byte(strings.Replace(good, change[0], change[1], 1))); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
