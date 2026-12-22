package main

import (
	"net"
	"syscall"
	"testing"
)

// bufferSizes asks the kernel what a connection really has.
func bufferSizes(t *testing.T, conn net.Conn) (receive, send int) {
	t.Helper()
	if limited, ok := conn.(*limitedConn); ok {
		conn = limited.Conn
	}
	raw, err := conn.(*net.TCPConn).SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	raw.Control(func(fd uintptr) {
		receive, _ = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_RCVBUF)
		send, _ = syscall.GetsockoptInt(int(fd), syscall.SOL_SOCKET, syscall.SO_SNDBUF)
	})
	return receive, send
}

func accepted(t *testing.T, listener net.Listener) net.Conn {
	t.Helper()
	client, err := net.Dial("tcp", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	conn, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

// The memory bound is connections times buffers, so both buffers of every
// connection have to be the capped ones. Linux reports twice the size set.
func TestBothBuffersAreCapped(t *testing.T) {
	// Before the server has done anything with the connection: what a client
	// sends while it waits in the queue must already land in the small buffer.
	capped, err := listen("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer capped.Close()
	if receive, send := bufferSizes(t, accepted(t, capped)); receive != 2*receiveBuffer || send != 2*sendBuffer {
		t.Errorf("from listen: receive %d, send %d, want %d and %d", receive, send, 2*receiveBuffer, 2*sendBuffer)
	}

	// And on any listener the limit is put around.
	plain, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	limited := limitConns(plain, 4)
	defer limited.Close()
	if receive, send := bufferSizes(t, accepted(t, limited)); receive != 2*receiveBuffer || send != 2*sendBuffer {
		t.Errorf("from limitConns: receive %d, send %d, want %d and %d", receive, send, 2*receiveBuffer, 2*sendBuffer)
	}
}
