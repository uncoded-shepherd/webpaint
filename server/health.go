package main

import (
	"errors"
	"io"
	"net"
	"net/http"
	"time"
)

// checkHealth asks the server in this same container for /healthz, on the
// health port. It exists because the image has no shell and no curl for
// Docker's HEALTHCHECK to run.
func checkHealth(addr string) error {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	client := &http.Client{
		Timeout: 2 * time.Second,
		// An empty transport ignores HTTP_PROXY, so the check can never be
		// pointed at another host.
		Transport: &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	response, err := client.Get("http://" + net.JoinHostPort("127.0.0.1", port) + healthPath)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 16))
	if err != nil {
		return err
	}
	if response.StatusCode != http.StatusOK || string(body) != healthBody {
		return errors.New("unexpected answer: " + response.Status)
	}
	return nil
}
