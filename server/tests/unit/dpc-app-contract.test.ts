import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

import { RESTRICTED_APPS } from '../../src/services/StagedRestrictions.js';
import { appAtLeast } from '../../src/utils/appVersion.js';

describe('the handset app and the server agree', () => {
  it('on which apps can be blocked: Android hides any app the manifest does not name', () => {
    const manifest = readFileSync(
      new URL('../../../android/dpc/src/main/AndroidManifest.xml', import.meta.url),
      'utf8'
    );
    const queries = /<queries>([\s\S]*?)<\/queries>/.exec(manifest)?.[1] ?? '';
    const visible = [...queries.matchAll(/<package android:name="([^"]+)"/g)].map((m) => m[1]);
    expect(visible.sort()).toEqual([...RESTRICTED_APPS].sort());
  });
});

describe('appAtLeast', () => {
  it('compares by number, not by text', () => {
    expect(appAtLeast('1.9.1', '1.9.1')).toBe(true);
    expect(appAtLeast('1.10.0', '1.9.1')).toBe(true);
    expect(appAtLeast('2.0', '1.9.1')).toBe(true);
    expect(appAtLeast('1.9.0', '1.9.1')).toBe(false);
    expect(appAtLeast('1.9', '1.9.1')).toBe(false);
  });

  it('holds back only a version it knows is old', () => {
    expect(appAtLeast(undefined, '1.9.1')).toBe(true);
  });
});
