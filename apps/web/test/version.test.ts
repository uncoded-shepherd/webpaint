import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_VERSION, versionText } from '../src/version.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('The version in About', () => {
  it('is the one in package.json, and the newest in the list of changes', () => {
    const { version } = JSON.parse(read('../package.json')) as { version: string };
    expect(APP_VERSION).toBe(version);
    const newest = /^## (\S+)/m.exec(read('../../../CHANGELOG.md'))?.[1];
    expect(newest, 'package.json is moved on with the CHANGELOG').toBe(version);
  });

  it('says which build, by the start of its name', () => {
    expect(versionText('0.1.6', '0123456789abcdef-1a2b3c4d')).toBe('Version 0.1.6, build 01234567');
    expect(versionText('0.1.6', null)).toBe('Version 0.1.6');
    expect(versionText('0.1.6', ''), 'no meta in a build without offline use').toBe(
      'Version 0.1.6',
    );
    expect(versionText('0.1.6', '%BUILD_ID%'), 'the stand-in of the dev server').toBe(
      'Version 0.1.6',
    );
  });
});
