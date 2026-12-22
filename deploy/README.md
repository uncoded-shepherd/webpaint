# Running and deploying the app

The app is a set of static files. Everything a person draws stays in their
browser. Any of these ways of hosting serves the same bytes with the same
headers, and `verify.sh` checks that.

## Try it on this machine

```bash
docker compose up --build
```

Open <http://localhost:8080>. The port is also open to your network, over plain
HTTP. `APP_BIND=127.0.0.1` keeps it private and `APP_PORT=9000` moves it.

### Testing from another computer

Browsers switch some features off on a plain `http://` address, unless the
address is `localhost`. Measured in Chromium, Firefox and WebKit:

| Over plain HTTP from another computer | What you will see |
| --- | --- |
| Service worker | No offline use and no install |
| Clipboard button and Copy (`navigator.clipboard`) | Cannot copy an image. Pasting with the keyboard still works |
| Screen capture (`getDisplayMedia`) | Not available |
| Fonts on your computer (`queryLocalFonts`) | Not available. Only Chromium has this at all |
| Eyedropper outside the page (`EyeDropper`) | Not available. Only Chromium has this at all |
| `crypto.randomUUID`, `crypto.subtle`, `navigator.storage`, Web Locks | Missing. Code must not depend on them without a check |

Drawing, opening files, saving, PDF and AVIF all work.

The simplest way to test everything is an SSH tunnel, which makes the other
computer's own `localhost` lead to the server:

```bash
ssh -N -L 8080:localhost:8080 you@the-server
```

Leave it running and open <http://localhost:8080> on the computer you are at.

## Run it for real

Put HTTPS in front: a load balancer, an ingress or a reverse proxy. The server
speaks plain HTTP/1.1 on port 8080. It answers `/healthz` there, and on port
8081, which serves nothing else.

```bash
docker run -d --name app \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=100 --memory=128m --memory-swap=128m --cpus 1 \
  --log-opt max-size=10m --log-opt max-file=3 \
  -p 127.0.0.1:8080:8080 <image>@sha256:<digest>
```

- **Give the app a host name of its own.** Do not serve it from a path of a site
  that has other pages. Every page on the same origin can read what the app
  keeps in the browser (signatures the user chose to keep, and copies of unsaved
  pictures) and can write records the app will later read.
- Never mount a volume. The server cannot read one.
- `Strict-Transport-Security` covers subdomains for two years. Use a host name
  whose subdomains all have HTTPS.
- Do not let the proxy change the files or the headers. Turn off anything that
  injects scripts, such as analytics; the security policy would block it.
- The log options matter: the server writes one line per request, and without a
  cap a flood of requests fills the host's disk.
- `-addr` changes the port. `-health-addr` changes the health port; the image's
  health check asks port 8081, so give it the same flag if you do.
- Point health probes at port 8081 and do not publish it. It keeps answering
  when every place on port 8080 is taken, so a flood cannot make the server
  look dead and get it restarted.
- The third-party license notices are served at `/notices.txt`.
- `k8s/` has samples for Kubernetes.

### The proxy must limit each address

The server holds at most 256 connections, with small buffers for each, to stay
inside its memory limit. It cannot tell one visitor from another: behind a
proxy every connection comes from the proxy. So one client that opens 256
connections and keeps them busy locks everyone else out, and only the proxy
can stop that. **Limit the connections and the request rate of each client
address in the proxy.** A deployment without that limit can be taken offline by
one laptop.

`proxy/nginx.conf` does both with what nginx ships (`proxy/upstream.conf` goes
with it):

```nginx
limit_conn_zone $client_network zone=per_address:10m;
limit_req_zone $client_network zone=request_rate:10m rate=50r/s;

server {
    limit_conn per_address 64;
    limit_req zone=request_rate burst=1000 nodelay;
    ...
}
```

`$client_network` is the address for IPv4 and the first 64 bits for IPv6, where
one customer has that many addresses to pick from.

`proxy/Caddyfile` limits the request rate, by the same addresses. Caddy has no such limit built in: the
sample needs a Caddy built with the `github.com/mholt/caddy-ratelimit` plugin,
and Caddy cannot limit open connections per address at all, so add firewall
rules for that on the host. `proxy/limit-addresses.sh` adds them: for IPv4 by
address and for IPv6 by its first 64 bits, for TCP and for UDP, which HTTP/3
uses.

```bash
sudo deploy/proxy/limit-addresses.sh INPUT 443        # the proxy runs on the host
sudo deploy/proxy/limit-addresses.sh DOCKER-USER 443  # the proxy runs in Docker
```

A proxy in a container with a published port is not reached through `INPUT`,
so rules there do nothing for it.

A page load fetches about 200 small files, the first time, for offline use, and
an office is one address. Limits much lower than the samples' break that.

The server closes a connection that has been unused for 75 seconds. Have the
proxy or load balancer close its connections to the server sooner than that
(most do, at 60 seconds): otherwise it will now and then send a request into a
connection that has just gone.

### Outgoing connections

The server never opens a connection, except to itself for the health check.
Nothing in a container stops a process from trying, though, so block it where
you can: then even a taken-over server reaches no other machine, no cloud
metadata address and not the host.

- Kubernetes: `k8s/app.yaml` has a NetworkPolicy that allows none.
- Docker: `proxy/compose.yaml` puts the server on an internal network, which has
  no route out, with the proxy as the only way in. Nothing of the server is
  published on the host.
- Otherwise, a host firewall rule that drops new connections coming from the
  container's network.

## Files here

| File | What it does |
| --- | --- |
| `headers.json` | The only place headers, cache rules and file types are defined |
| `generate.mjs` | Writes every copy of them. `--check` fails if one is out of date |
| `package-dist.mjs` | Checks a build, adds the license notices, compresses it and writes its manifest |
| `verify.sh` | Compares a running deployment with that manifest |
| `container-test.sh` | Proves what is promised about the image. Run it on the Docker host |
| `smoke.mjs` | Draws and saves in a real browser |
| `load-test.mjs` | Floods the server the way one hostile client can. `container-test.sh` runs it |
| `proxy/` | Samples: nginx and Caddy with a limit for each address, and a compose file with no way out for the server |
| `check-licenses.mjs` | Fails on a license that is not permissive |
| `cloudflare/`, `cloudfront/` | Upload scripts, and the CloudFront stack |
| `deploy.test.mjs` | `node --test deploy/*.test.mjs` |

After changing `headers.json`, run `node deploy/generate.mjs`. A build with a new
kind of file stops until its type is added there.

## Switching on releases

A `v*` tag checks, builds and tests a release. It publishes nothing until these
exist in the repository settings.

First, whatever you publish to:

- a tag ruleset, so only maintainers can create `v*` tags;
- an environment named `release` with a required reviewer, limited to `v*` tags;
- an environment named `preview`, limited to `v*` tags, for the CDNs.

GitHub creates a missing environment by itself, without protection. Make them
before setting a variable.

| Repository variable | Turns on | Also needs |
| --- | --- | --- |
| `PUBLISH_CONTAINER=true` | The signed image on ghcr.io | Nothing |
| `DEPLOY_PAGES=true` | Cloudflare Pages | Variables `CLOUDFLARE_ACCOUNT_ID`, `PAGES_PROJECT`; in each environment `PAGES_BRANCH`, `PAGES_URL` and the secret `CLOUDFLARE_API_TOKEN`, limited to Pages: Edit |
| `DEPLOY_CLOUDFRONT=true` | S3 and CloudFront | In each environment `AWS_ROLE_ARN`, `CLOUDFRONT_BUCKET`, `CLOUDFRONT_DISTRIBUTION`, `CLOUDFRONT_URL` |
| `PUBLISH_RELEASE=true` | The GitHub Release | Nothing |

**Cloudflare Pages.** Create the project for direct uploads. `PAGES_BRANCH` is the
production branch in `release` and any other name in `preview`; `PAGES_URL` is
the address of that branch, such as `https://preview.<project>.pages.dev`. Leave
Web Analytics and every feature that rewrites pages off.

**CloudFront.** Deploy the stack twice, for preview and release:

```bash
aws cloudformation deploy --region us-east-1 --stack-name paint-preview \
  --template-file deploy/cloudfront/template.yaml
```

Its outputs are the values above. The role is assumed through GitHub's OIDC
provider. Limit its trust to this repository and environment, and its rights to
`s3:PutObject` on the bucket, and `cloudfront:CreateInvalidation` and
`cloudfront:GetInvalidation` on the distribution.

To check an image before running it:

```bash
cosign verify <image>@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github.com/<owner>/<repo>/\.github/workflows/release\.yml@refs/tags/v'
```
