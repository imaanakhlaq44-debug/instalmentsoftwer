import { describe, expect, it } from 'vitest';
import { provisioningIssues } from '../../src/services/provisioningReadiness.js';

const good = {
  apkUrl: 'https://downloads.example.org/app.apk?v=2',
  serverUrl: 'https://example.org/api/dpc/',
  apkSignatureChecksum: Buffer.alloc(32, 255).toString('base64url'),
};

describe('DPC QR readiness', () => {
  it('accepts a SHA-256 digest with or without padding', () => {
    expect(provisioningIssues(good)).toEqual([]);
    expect(provisioningIssues({ ...good, apkSignatureChecksum: good.apkSignatureChecksum + '=' })).toEqual([]);
  });
  it('reports all missing settings', () => {
    expect(provisioningIssues({ apkUrl: '', serverUrl: '', apkSignatureChecksum: '' })).toHaveLength(3);
  });
  it.each(['broken', 'https://localhost/api', 'https://127.0.0.1', 'https://[::1]',
    'http://example.org', 'https://example.org/api?x', 'https://example.org/#x'])('rejects server %s', serverUrl => {
    expect(provisioningIssues({ ...good, serverUrl })[0]).toContain('DPC_SERVER_URL');
  });
  it.each(['bad', 'a'.repeat(64), 'Z'.repeat(43), '/'.repeat(43)])('rejects malformed digest %s', apkSignatureChecksum => {
    expect(provisioningIssues({ ...good, apkSignatureChecksum })[0]).toContain('DPC_APK_SIGNATURE_CHECKSUM');
  });
  it('keeps configuration values out of warnings', () => {
    const issues = provisioningIssues({ ...good, apkUrl: 'https://example.org/app#private' });
    expect(issues[0]).toContain('DPC_APK_URL');
    expect(issues[0]).not.toContain('private');
  });
});
