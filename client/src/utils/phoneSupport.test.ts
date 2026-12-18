import { describe, expect, it } from 'vitest';
import { androidGroup, checkPhoneSupport, type AndroidVersion } from './phoneSupport.js';
import { PHONE_BRANDS } from './brands.js';

describe('counter enrollment check', () => {
  const versions: AndroidVersion[] = ['unknown', '8-10', '11-13', '14', '15', '16', '17+'];
  it.each(versions)('never promises lock support on Android %s', android => {
    for (const { value: brand } of PHONE_BRANDS) {
      const input = { brand, android, playStore: true };
      expect(checkPhoneSupport(input).level).toBe(brand === 'Apple' ? 'none' : 'unverified');
      expect(checkPhoneSupport({ ...input, playProtectBlocked: true }).level).toBe('none');
    }
  });
  it.each(['15', '16'] as const)('handles reported Infinix block on %s', android => {
    const result = checkPhoneSupport({ brand: 'Infinix', android, playStore: true, playProtectBlocked: true });
    expect(result.level).toBe('none');
    expect(result.title).toContain('Play Protect');
  });
  it('retains unsupported handset checks', () => {
    expect(checkPhoneSupport({ brand: 'Huawei', android: '14', playStore: false }).level).toBe('none');
    expect(checkPhoneSupport({ brand: 'Samsung', android: '7-', playStore: true }).level).toBe('none');
  });
});

it('keeps scanned Android versions distinct and handles unknown values', () => {
  expect([NaN, 7, 8, 11, 14, 15, 16, 17].map(androidGroup))
    .toEqual(['unknown', '7-', '8-10', '11-13', '14', '15', '16', '17+']);
});
