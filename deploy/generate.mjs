// Writes every copy of the security headers from deploy/headers.json:
//   server/headers.json                 what the Go server embeds
//   deploy/cloudflare/_headers          Cloudflare Pages
//   deploy/cloudfront/template.yaml     the CloudFront response-headers policy
//
//   node deploy/generate.mjs            write them
//   node deploy/generate.mjs --check    exit 1 if one is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const source = readFileSync(here('headers.json'), 'utf8');

export const policy = JSON.parse(source);

/** The Cloudflare Pages `_headers` file. */
export function pagesHeaders({ headers, cacheControl } = policy) {
  const { '/*': fallback, ...specific } = cacheControl;
  const lines = [
    '# Generated from deploy/headers.json by deploy/generate.mjs. Do not edit.',
    '/*',
    // Pages adds this one by itself. No other site has a reason to read the app.
    '  ! Access-Control-Allow-Origin',
    ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`),
    `  Cache-Control: ${fallback}`,
  ];
  for (const [path, value] of Object.entries(specific)) {
    // Pages joins the values of every rule that matches, so the general value
    // has to be removed before the specific one is set.
    lines.push(path, '  ! Cache-Control', `  Cache-Control: ${value}`);
  }
  return `${lines.join('\n')}\n`;
}

/** The CloudFront ResponseHeadersPolicyConfig. */
export function cloudFrontPolicy({ headers } = policy) {
  const rest = { ...headers };
  const take = (name) => {
    const value = rest[name];
    if (value === undefined) throw new Error(`headers.json has no ${name}`);
    delete rest[name];
    return value;
  };
  // CloudFront models these four itself and refuses them as custom headers.
  const hsts = /^max-age=(\d+)(; includeSubDomains)?(; preload)?$/.exec(
    take('Strict-Transport-Security'),
  );
  if (!hsts) throw new Error('CloudFront cannot express this Strict-Transport-Security value');
  if (take('X-Content-Type-Options') !== 'nosniff') {
    throw new Error('CloudFront can only send X-Content-Type-Options: nosniff');
  }
  return {
    SecurityHeadersConfig: {
      ContentSecurityPolicy: {
        ContentSecurityPolicy: take('Content-Security-Policy'),
        Override: true,
      },
      StrictTransportSecurity: {
        AccessControlMaxAgeSec: Number(hsts[1]),
        IncludeSubdomains: Boolean(hsts[2]),
        Preload: Boolean(hsts[3]),
        Override: true,
      },
      ContentTypeOptions: { Override: true },
      ReferrerPolicy: { ReferrerPolicy: take('Referrer-Policy'), Override: true },
    },
    CustomHeadersConfig: {
      Items: Object.entries(rest).map(([Header, Value]) => ({ Header, Value, Override: true })),
    },
  };
}

const BEGIN = '# BEGIN GENERATED from deploy/headers.json';
const END = '# END GENERATED';

/** Puts the policy between the markers in the CloudFormation template. */
export function fillTemplate(template, from = policy) {
  const start = template.indexOf(BEGIN);
  const end = template.indexOf(END);
  if (start < 0 || end < start) throw new Error('template.yaml has lost its GENERATED markers');
  const indent = ' '.repeat(start - template.lastIndexOf('\n', start) - 1);
  // JSON is valid YAML, which keeps this free of a YAML library.
  const body = Object.entries(cloudFrontPolicy(from))
    .map(([key, value]) => `${key}: ${JSON.stringify(value, null, 2)}`)
    .join('\n')
    .replaceAll('\n', `\n${indent}`);
  return `${template.slice(0, start)}${BEGIN}\n${indent}${body}\n${indent}${template.slice(end)}`;
}

function main() {
  const check = process.argv.includes('--check');
  const template = here('cloudfront/template.yaml');
  const targets = [
    [here('../server/headers.json'), source],
    [here('cloudflare/_headers'), pagesHeaders()],
    [template, fillTemplate(readFileSync(template, 'utf8'))],
  ];
  for (const [path, want] of targets) {
    let have;
    try {
      have = readFileSync(path, 'utf8');
    } catch {
      have = undefined;
    }
    if (have === want) continue;
    if (check) {
      console.error(`${path} is out of date: run node deploy/generate.mjs`);
      process.exitCode = 1;
    } else {
      writeFileSync(path, want);
      console.log(`wrote ${path}`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
