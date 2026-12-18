interface ProvisioningSettings {
  apkUrl: string;
  serverUrl: string;
  apkSignatureChecksum: string;
}

// Static configuration checks only. These cannot establish handset eligibility,
// download availability or whether the certificate matches the deployed APK.
export function provisioningIssues(settings: ProvisioningSettings): string[] {
  const issues: string[] = [];
  function checkUrl(key: string, value: string, base: boolean) {
    if (!value.trim()) {
      issues.push(key + ' is missing');
      return;
    }
    try {
      const url = new URL(value);
      const host = url.hostname.replace(/\.$/, '');
      if (url.protocol !== 'https:' || url.username || url.password ||
          /^(localhost|.*\.localhost|127\..*|0\.0\.0\.0|\[::1\]|\[::\])$/.test(host) ||
          value.includes('#') || (base && value.includes('?'))) {
        issues.push(key + ' needs a handset-accessible HTTPS ' + (base ? 'base URL without a query' : 'URL'));
      }
    } catch {
      issues.push(key + ' is not a valid URL');
    }
  }
  checkUrl('DPC_APK_URL', settings.apkUrl, false);
  checkUrl('DPC_SERVER_URL', settings.serverUrl, true);
  const checksum = settings.apkSignatureChecksum;
  if (!checksum.trim()) {
    issues.push('DPC_APK_SIGNATURE_CHECKSUM is missing');
  } else if (!/^[A-Za-z0-9_-]{43}=?$/.test(checksum) ||
             Buffer.from(checksum, 'base64url').toString('base64url') !== checksum.replace(/=$/, '')) {
    issues.push('DPC_APK_SIGNATURE_CHECKSUM must be a base64url SHA-256 digest');
  }
  return issues;
}
