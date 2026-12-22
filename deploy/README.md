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
speaks plain HTTP/1.1 on port 8080 and answers `/healthz`.

```bash
docker run -d --name app \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=100 --memory=128m --memory-swap=128m \
  -p 127.0.0.1:8080:8080 <image>@sha256:<digest>
```

- Never mount a volume. The server cannot read one.
- `Strict-Transport-Security` covers subdomains for two years. Use a host name
  whose subdomains all have HTTPS.
- Do not let the proxy change the files or the headers. Turn off anything that
  injects scripts, such as analytics; the security policy would block it.
- The server holds at most 512 connections and a small send buffer for each, to
  stay inside its memory limit. Rate limits belong in the proxy.
- `-addr` changes the port. The image's health check asks port 8080, so give it
  the same flag if you do.
- `k8s/` has samples for Kubernetes.

## Files here

| File | What it does |
| --- | --- |
| `headers.json` | The only place headers, cache rules and file types are defined |
| `generate.mjs` | Writes every copy of them. `--check` fails if one is out of date |
| `package-dist.mjs` | Checks a build, compresses it and writes its manifest |
| `verify.sh` | Compares a running deployment with that manifest |
| `container-test.sh` | Proves what is promised about the image. Run it on the Docker host |
| `smoke.mjs` | Draws and saves in a real browser |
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
