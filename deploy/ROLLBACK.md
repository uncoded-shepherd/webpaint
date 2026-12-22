# Going back to an earlier release

Nothing is stored on the server, so going back is only a matter of serving the
earlier files. Browsers pick the change up on the next load: the page and the
service worker are always checked for a newer copy.

## Container

Use the digest from the notes of the release you want, not a tag.

```bash
# Kubernetes: the release before this one, or a given one
kubectl rollout undo deployment/paint
kubectl set image deployment/paint server=<image>@sha256:<digest>

# Docker Compose
APP_IMAGE=<image>@sha256:<digest> docker compose up -d --no-build
```

## CDN

Get the files of the earlier release once:

```bash
gh release download v<version> --pattern '*-dist.tar.gz' --pattern dist-manifest.txt
tar -xzf *-dist.tar.gz
```

Then one command puts them back:

```bash
# Cloudflare Pages
deploy/cloudflare/deploy.sh dist <project> <production-branch>

# CloudFront
deploy/cloudfront/upload.sh dist dist-manifest.txt <bucket> <distribution-id>
```

Cloudflare can also do it from the project's Deployments page: open the earlier
deployment and choose "Rollback to this deployment".

## Offline use

To take offline use away, build with offline use off, and deploy that:

```bash
OFFLINE=off pnpm build
node deploy/package-dist.mjs apps/web/dist dist-manifest.txt
```

It ships a service worker that removes itself and the offline copy from every
browser that visits. Rolling back to a release from before offline use also
needs this build first: a missing `sw.js` leaves the old worker in charge, and
visitors would keep getting the files it holds. Leave this build up for as long as
you can, since it only reaches people who come back while it is there.

## Afterwards

Check that what is served is what you meant to serve:

```bash
deploy/verify.sh <url> dist-manifest.txt          # container
deploy/verify.sh --cdn <url> dist-manifest.txt    # CDN
```
