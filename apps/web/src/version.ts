/** The version in package.json, put in by the build. */
export const APP_VERSION: string = __APP_VERSION__;

/** How long a piece of the build's name is shown: enough to tell two builds apart. */
const SHORT_BUILD = 8;

/**
 * "Version 0.1.6, build 1a2b3c4d": the build from the page's meta, which the
 * offline build writes; without it, the version alone.
 */
export function versionText(version: string, build: string | null | undefined): string {
  const short = build && !build.startsWith('%') ? build.slice(0, SHORT_BUILD) : '';
  return short ? `Version ${version}, build ${short}` : `Version ${version}`;
}

export function buildOfPage(): string | null {
  return document.querySelector<HTMLMetaElement>('meta[name="build"]')?.content ?? null;
}
