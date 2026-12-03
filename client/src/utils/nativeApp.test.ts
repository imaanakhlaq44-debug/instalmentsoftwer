import { describe, expect, it } from 'vitest';
import { isNativeShopApp, isPlayShopApp } from './nativeApp.js';

const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const chrome = 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0 Mobile Safari/537.36';

describe('shop app detection', () => {
  it('recognises the Android and iPhone shop apps', () => {
    expect(isNativeShopApp(`${chrome} AlmasSDMShop/1.2.4 (Play)`)).toBe(true);
    expect(isNativeShopApp(`${chrome} AlmasSDMShop/1.2.4 (Direct)`)).toBe(true);
    expect(isNativeShopApp(`${safari} AlmasSDMShop/1.0.0 (AppStore)`)).toBe(true);
    expect(isNativeShopApp(safari)).toBe(false);
  });

  it('hides in-app lock sales in both store builds, not in the direct APK', () => {
    expect(isPlayShopApp(`${chrome} AlmasSDMShop/1.2.4 (Play)`)).toBe(true);
    expect(isPlayShopApp(`${safari} AlmasSDMShop/1.0.0 (AppStore)`)).toBe(true);
    expect(isPlayShopApp(`${chrome} AlmasSDMShop/1.2.4 (Direct)`)).toBe(false);
    expect(isPlayShopApp(safari)).toBe(false);
  });
});
