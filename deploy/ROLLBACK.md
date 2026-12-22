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

## Afterwards

Check that what is served is what you meant to serve:

```bash
deploy/verify.sh <url> dist-manifest.txt          # container
deploy/verify.sh --cdn <url> dist-manifest.txt    # CDN
```
