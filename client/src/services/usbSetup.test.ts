import { describe, expect, it, vi } from 'vitest';
import type { Adb } from '@yume-chan/adb';
import { answeredWithin, setUpPhone, explainOwnerFailure } from './usbSetup.js';

const OPTIONS = { apk: new Uint8Array(100_000), token: 'ABC-123', serverUrl: 'https://example.invalid/api/dpc' };

/** A phone that answers shell commands from a table and records what it was asked. */
function phone(replies: Record<string, string> = {}, installReply = 'Success\n', sdk = '34') {
  const commands: string[] = [];
  let received = 0;
  const adb = {
    getProp: async (p: string) => (p.endsWith('sdk') ? sdk : 'x'),
    subprocess: { noneProtocol: { spawnWaitText: async (c: string) => {
      commands.push(c);
      const key = Object.keys(replies).find((k) => c.startsWith(k));
      return key ? replies[key] : c.startsWith('dpm') ? 'Success: Device owner set' : '';
    } } },
    createSocket: async (service: string) => {
      commands.push(service);
      return {
        readable: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(installReply)); c.close(); } }),
        writable: new WritableStream({ write(chunk: Uint8Array) { received += chunk.length; } }),
      };
    },
  } as unknown as Adb;
  return { adb, commands, received: () => received };
}

describe('USB phone setup', () => {
  it('installs the whole app, takes management, then hands over the code', async () => {
    const p = phone(); const onStep = vi.fn();
    await setUpPhone(p.adb, { ...OPTIONS, onStep });
    expect(p.received()).toBe(100_000);
    expect(onStep.mock.calls.map(([s]) => s)).toEqual(['check', 'install', 'manage', 'register', 'done']);
    expect(p.commands.at(-1)).toContain("--es enrollmentToken 'ABC-123' --es serverUrl 'https://example.invalid/api/dpc'");
  });

  it('takes the app off again when the phone refuses management', async () => {
    const p = phone({ dpm: 'java.lang.IllegalStateException: Not allowed to set the device owner because there are already some accounts on the device' });
    await expect(setUpPhone(p.adb, OPTIONS)).rejects.toThrow(/account signed in/);
    expect(p.commands.at(-1)).toContain('pm uninstall pk.almassdm.dpc');
    expect(p.commands.some((c) => c.startsWith('am start'))).toBe(false);
  });

  it('stops when Play Protect blocks the install, and does not try again', async () => {
    const p = phone({}, 'Failure [INSTALL_FAILED_VERIFICATION_FAILURE]');
    await expect(setUpPhone(p.adb, OPTIONS)).rejects.toThrow(/Play Protect blocked/);
    expect(p.commands.filter((c) => c.includes('package install'))).toHaveLength(1);
    expect(p.commands.some((c) => c.startsWith('dpm'))).toBe(false);
  });

  it('carries on where a lost cable stopped it', async () => {
    const p = phone({ dumpsys: 'Device Owner:\n  admin=ComponentInfo{pk.almassdm.dpc/pk.almassdm.dpc.admin.AlmasDeviceAdminReceiver}' });
    await setUpPhone(p.adb, OPTIONS);
    expect(p.commands.some((c) => c.includes('install') || c.startsWith('dpm'))).toBe(false);
    expect(p.commands.at(-1)).toContain('am start');
  });

  it('does not take over a phone managed by someone else', async () => {
    const p = phone({ dpm: "java.lang.IllegalStateException: Trying to set the device owner, but device owner is already set." });
    await expect(setUpPhone(p.adb, OPTIONS)).rejects.toThrow(/already managed/);
  });

  it('refuses an old phone, and a code that could break out of the shell command', async () => {
    await expect(setUpPhone(phone({}, 'Success', '25').adb, OPTIONS)).rejects.toThrow(/too old/);
    const p = phone();
    await expect(setUpPhone(p.adb, { ...OPTIONS, token: "a'; reboot '" })).rejects.toThrow(/not valid/);
    expect(p.commands).toEqual([]);
  });

  it('gives up on a phone that never answers', async () => {
    await expect(answeredWithin(new Promise(() => undefined), 10)).rejects.toThrow(/did not answer/);
    await expect(answeredWithin(Promise.resolve('ok'), 1000)).resolves.toBe('ok');
  });

  it('points Xiaomi phones to the extra setting', () => {
    expect(explainOwnerFailure('java.lang.SecurityException: Neither user 2000 nor current process has android.permission.MANAGE_DEVICE_ADMINS')).toMatch(/Security settings/);
  });
});
