#!/bin/sh
# Limits how many connections one client address may hold open to the proxy.
#
#   limit-addresses.sh [INPUT|DOCKER-USER] [port] [connections]
#
# INPUT is for a proxy that runs on the host, DOCKER-USER for one in a
# container with a published port, which INPUT never sees. An IPv6 client is
# its first 64 bits: one customer has that many addresses to pick from. UDP is
# covered because HTTP/3 uses it. The rules last until the next restart; keep
# them the way your system keeps its firewall. Needs root.
set -eu

chain="${1:-INPUT}"
port="${2:-443}"
limit="${3:-64}"

limit_family() { # limit_family <iptables|ip6tables> <prefix length>
  # The port as the client dialed it: inside DOCKER-USER the packet already
  # carries the container's port.
  "$1" -I "$chain" -p tcp --syn -m conntrack --ctorigdstport "$port" \
    -m connlimit --connlimit-above "$limit" --connlimit-mask "$2" \
    -j REJECT --reject-with tcp-reset
  "$1" -I "$chain" -p udp -m conntrack --ctstate NEW --ctorigdstport "$port" \
    -m connlimit --connlimit-above "$limit" --connlimit-mask "$2" -j DROP
}

limit_family iptables 32
limit_family ip6tables 64
