package main

import (
	"context"
	"net"
	"sync"
)

// listen opens the port with both kernel buffers already capped. A connection
// takes the listener's sizes the moment it is made, so nothing a client sends
// while it waits to be accepted can land in a larger buffer.
func listen(addr string) (net.Listener, error) {
	config := net.ListenConfig{Control: capBuffers}
	return config.Listen(context.Background(), "tcp", addr)
}

// limitedListener caps what clients can make the process hold: the number of
// connections, and the bytes the kernel keeps for each in either direction.
// Connections past the limit wait in the kernel's queue, which costs this
// process nothing.
type limitedListener struct {
	net.Listener
	slots  chan struct{}
	closed chan struct{}
	once   sync.Once
}

func limitConns(l net.Listener, max int) *limitedListener {
	return &limitedListener{
		Listener: l,
		slots:    make(chan struct{}, max),
		closed:   make(chan struct{}),
	}
}

func (l *limitedListener) Accept() (net.Conn, error) {
	select {
	case l.slots <- struct{}{}:
	case <-l.closed:
		return nil, net.ErrClosed
	}
	conn, err := l.Listener.Accept()
	if err != nil {
		<-l.slots
		return nil, err
	}
	// Again here, for a listener that was not opened by listen.
	if tcp, ok := conn.(*net.TCPConn); ok {
		tcp.SetWriteBuffer(sendBuffer)
		tcp.SetReadBuffer(receiveBuffer)
	}
	return &limitedConn{Conn: conn, release: func() { <-l.slots }}, nil
}

// crowded reports whether more than half the places are taken. Until then
// there is room for everyone, and no reason to hurry a slow client.
func (l *limitedListener) crowded() bool {
	return 2*len(l.slots) > cap(l.slots)
}

func (l *limitedListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return l.Listener.Close()
}

type limitedConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *limitedConn) Close() error {
	err := c.Conn.Close()
	// net/http may close a connection twice. The slot is given back once.
	c.once.Do(c.release)
	return err
}

// CloseWrite keeps net/http's half-close working through the wrapper. It uses
// that to deliver an error response before dropping a client that is still
// sending.
func (c *limitedConn) CloseWrite() error {
	if half, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return half.CloseWrite()
	}
	return nil
}
