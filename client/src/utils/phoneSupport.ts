// This is a counter check, not a query to Google or the handset.
// https://support.google.com/work/android/answer/16694822
export type AndroidVersion = 'unknown' | '17+' | '16' | '15' | '14' | '11-13' | '8-10' | '7-';

export interface PhoneCheckInput {
  brand: string;
  android: AndroidVersion;
  playStore: boolean;
  playProtectBlocked?: boolean;
}

export interface PhoneCheck {
  level: 'unverified' | 'none';
  title: string;
  detail: string;
}

export const enrollmentWarning =
  'A QR code does not confirm device protection. If Play Protect shows "App blocked to protect your device", stop setup. The phone is not enrolled. A new QR or factory reset cannot grant DPC approval.';

export function checkPhoneSupport({ brand, android, playStore, playProtectBlocked }: PhoneCheckInput): PhoneCheck {
  if (brand.trim().toLowerCase() === 'apple') {
    return { level: 'none', title: 'iPhone', detail: 'This app requires Android.' };
  }
  if (playProtectBlocked) {
    return { level: 'none', title: 'Enrollment blocked by Play Protect', detail: enrollmentWarning };
  }
  if (!playStore || android === '7-') {
    return {
      level: 'none', title: 'QR setup unavailable',
      detail: 'The current setup requires Google Play services and Android 8 or later.',
    };
  }
  return {
    level: 'unverified',
    title: 'Device lock unverified',
    detail: 'Android version and Play Store access cannot confirm enrollment. Google excludes device financing from enterprise DPC approval. If the sale requires a lock, pause until financing support is confirmed for this phone.',
  };
}

export function androidGroup(version: number): AndroidVersion {
  if (!Number.isInteger(version) || version < 1) return 'unknown';
  if (version >= 17) return '17+';
  if (version >= 14) return String(version) as AndroidVersion;
  if (version >= 11) return '11-13';
  return version >= 8 ? '8-10' : '7-';
}
