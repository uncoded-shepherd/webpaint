# The browser tests' image: official Node plus the browsers Playwright installs
# itself. Build it once, then run the end-to-end tests in it without a network:
#   docker build -t wp-e2e:local -f scripts/e2e.Dockerfile scripts
# The version must match @playwright/test in package.json.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
ARG PLAYWRIGHT_VERSION=1.66.1
RUN npx --yes playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium webkit firefox \
 && chmod -R a+rX /opt/playwright \
 && rm -rf /root/.npm /var/lib/apt/lists/*
