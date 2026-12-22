//go:build !unix

package main

import "syscall"

// capBuffers has nothing to set here: the sizes are set on each connection as
// it is accepted. The image is built for Linux only.
func capBuffers(_, _ string, _ syscall.RawConn) error { return nil }
