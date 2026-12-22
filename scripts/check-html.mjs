// Fails on inline scripts and inline handlers in the app's HTML. ESLint does not
// read HTML, and the strict CSP would only catch these at run time.
import { globSync, readFileSync } from 'node:fs';

export function findInlineScripts(html) {
  const found = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/\bsrc\s*=/i.test(match[1])) found.push('inline <script>');
    else if (match[2].trim() !== '') found.push('<script src> with a body');
  }
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) found.push('inline event handler');
  if (/(?:href|src|action)\s*=\s*["']?\s*javascript:/i.test(html)) found.push('javascript: URL');
  for (const match of html.matchAll(
    /<(?:script|link|img|iframe)\b[^>]*?\b(?:src|href)\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/gi,
  )) {
    found.push(`other origin: ${match[1]}`);
  }
  return found;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  let failed = false;
  for (const file of globSync('apps/web/{*.html,public/**/*.html,src/**/*.html}')) {
    for (const problem of findInlineScripts(readFileSync(file, 'utf8'))) {
      console.error(`${file}: ${problem}`);
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}
