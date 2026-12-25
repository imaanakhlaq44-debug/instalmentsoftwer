import type { Adb } from '@yume-chan/adb';

/**
 * Phone setup over a USB cable, run from the dashboard itself (WebUSB in Chrome
 * or Edge, on a computer or on an Android phone with an OTG cable).
 *
 * It does what the Welcome-screen QR does: installs the management app, makes it
 * the phone's manager and hands it the same short-lived enrollment code. It never
 * resets a phone, removes an account or changes Play Protect. If the phone
 * refuses a step, setup stops and says why.
 */
export const DPC_PACKAGE = 'pk.almassdm.dpc';
const ADMIN = `${DPC_PACKAGE}/.admin.AlmasDeviceAdminReceiver`;
const SETUP_ACTIVITY = `${DPC_PACKAGE}/.ui.UsbSetupActivity`;

export type UsbStep = 'connect' | 'check' | 'install' | 'manage' | 'register' | 'done';
export type UsbPhone = { brand: string; model: string; android: string };

export class UsbSetupError extends Error {}

/** Whether this browser can talk to a phone over USB at all. */
export const usbSetupSupported = () =>
  typeof navigator !== 'undefined' && 'usb' in navigator && window.isSecureContext;

/** The phone's reply to `dpm set-device-owner`, as something a shopkeeper can act on. */
export function explainOwnerFailure(output: string): string {
  if (/already some accounts|account/i.test(output))
    return 'This phone has an account signed in. Remove every account, or reset the phone and skip sign-in, then try again.';
  if (/already several users|users? on the device/i.test(output))
    return 'This phone has more than one user or a cloned-app space. Remove it, or reset the phone, then try again.';
  if (/already set|already has a device owner|device owner is already/i.test(output))
    return 'This phone is already managed by a shop or company. It was not changed.';
  if (/MANAGE_DEVICE_ADMINS|SecurityException|not allowed to|permission/i.test(output))
    return 'The phone blocked this step. On Xiaomi, Redmi and POCO, turn on “USB debugging (Security settings)” in Developer options, then try again.';
  return 'The phone did not accept management setup. This model may not support USB setup.';
}

/** The phone's reply to an install, in the same way. */
export function explainInstallFailure(output: string): string {
  if (/USER_RESTRICTED|CANCELED_BY_USER|ABORTED/i.test(output))
    return 'The phone refused the install. Allow it on the phone’s screen. On Xiaomi, Redmi and POCO, also turn on “Install via USB” in Developer options.';
  if (/VERIFICATION_FAILURE|BLOCKED/i.test(output))
    return 'Google Play Protect blocked the app on this phone. Setup stopped and nothing was changed.';
  if (/INSUFFICIENT_STORAGE/i.test(output)) return 'The phone does not have enough free storage.';
  if (/OLDER_SDK/i.test(output)) return 'This phone’s Android version is too old. Android 8 or newer is needed.';
  return 'The app could not be installed on this phone.';
}

const run = (adb: Adb, command: string) => adb.subprocess.noneProtocol.spawnWaitText(`${command} 2>&1`);

async function install(adb: Adb, apk: Uint8Array): Promise<string> {
  // Streamed straight into the package manager: nothing is left on the phone's storage.
  const socket = await adb.createSocket(`exec:cmd package install -r -S ${apk.length}`);
  const reply = (async () => {
    const decoder = new TextDecoder();
    let text = '';
    const reader = socket.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      text += decoder.decode(value, { stream: true });
    }
  })();
  const writer = socket.writable.getWriter();
  try {
    for (let at = 0; at < apk.length; at += 65536) await writer.write(apk.subarray(at, at + 65536));
  } catch {
    // The phone closed the stream early. Its reply says why.
  }
  return reply;
}

export async function setUpPhone(adb: Adb, options: {
  apk: Uint8Array;
  token: string;
  serverUrl: string;
  onStep?: (step: UsbStep) => void;
}): Promise<UsbPhone> {
  const { apk, token, serverUrl, onStep } = options;
  // Both go into a shell command on the phone.
  if (!/^[\w.-]+$/.test(token) || !/^https?:\/\/[\w.:/-]+$/.test(serverUrl))
    throw new UsbSetupError('This setup code is not valid. Cancel it and create a new one.');

  onStep?.('check');
  const [brand, model, android, sdk] = await Promise.all(
    ['ro.product.brand', 'ro.product.model', 'ro.build.version.release', 'ro.build.version.sdk'].map((p) => adb.getProp(p)),
  );
  if (Number(sdk) < 26) throw new UsbSetupError(explainInstallFailure('OLDER_SDK'));
  // An earlier try may have lost the cable after management was turned on. Carry on
  // from there. A phone that finished setup cannot get here: it has USB debugging off.
  const alreadyOurs = (await run(adb, 'dumpsys device_policy')).includes(`admin=ComponentInfo{${DPC_PACKAGE}/`);

  if (!alreadyOurs) {
    onStep?.('install');
    const installed = await install(adb, apk);
    if (!/^Success/m.test(installed)) throw new UsbSetupError(explainInstallFailure(installed));

    onStep?.('manage');
    const owner = await run(adb, `dpm set-device-owner ${ADMIN}`);
    if (!/^Success/m.test(owner)) {
      // Without management the app cannot do its job, so it is not left behind.
      await run(adb, `pm uninstall ${DPC_PACKAGE}`);
      throw new UsbSetupError(explainOwnerFailure(owner));
    }
  }

  onStep?.('register');
  // Enrolment turns USB debugging off, so the cable may go quiet right after this.
  const started = await run(adb,
    `am start -W -n ${SETUP_ACTIVITY} --es enrollmentToken '${token}' --es serverUrl '${serverUrl}'`);
  if (/Error|Exception/i.test(started))
    throw new UsbSetupError('The app is installed but setup did not start. Open Almas SDM on the phone and type the enrollment code.');

  onStep?.('done');
  return { brand, model, android };
}

/** Rejects when the phone has not answered in time; a stuck cable link never errors by itself. */
export function answeredWithin<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new UsbSetupError(NO_ANSWER)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const NO_ANSWER = 'The phone did not answer. Unplug the cable, turn USB debugging off and on, plug it in again, unlock the phone and tap Allow. Then try again.';

/** Asks for the phone, connects and runs the setup. Must be called from a click. */
export async function setUpPhoneOverUsb(options: {
  token: string;
  serverUrl: string;
  onStep?: (step: UsbStep) => void;
}): Promise<UsbPhone | null> {
  const { AdbDaemonWebUsbDevice, AdbDaemonWebUsbDeviceManager } = await import('@yume-chan/adb-daemon-webusb');
  const manager = AdbDaemonWebUsbDeviceManager.BROWSER;
  if (!manager) throw new UsbSetupError('This browser cannot use USB. Open the dashboard in Chrome.');
  const device = await manager.requestDevice();
  if (!device) return null; // The picker was closed.

  options.onStep?.('connect');
  const [{ Adb, AdbDaemonTransport }, { default: CredentialStore }, response] = await Promise.all([
    import('@yume-chan/adb'),
    import('@yume-chan/adb-credential-web'),
    fetch('/api/dpc/apk'),
  ]);
  if (!response.ok) throw new UsbSetupError('The phone app could not be downloaded. Check the internet and try again.');
  const apk = new Uint8Array(await response.arrayBuffer());
  // An APK is a ZIP. Anything else (an error page, say) must not reach the phone.
  if (apk[0] !== 0x50 || apk[1] !== 0x4b) throw new UsbSetupError('The phone app could not be downloaded. Check the internet and try again.');

  let adb;
  try {
    const connection = await device.connect();
    adb = new Adb(await answeredWithin(AdbDaemonTransport.authenticate({
      serial: device.serial, connection, credentialStore: new CredentialStore('Almas SDM'),
    }), 60_000));
  } catch (e) {
    // Let go of the phone, or the next try would find it busy.
    await device.raw.close().catch(() => undefined);
    if (e instanceof UsbSetupError) throw e;
    if (e instanceof AdbDaemonWebUsbDevice.DeviceBusyError)
      throw new UsbSetupError('Another program is using this phone. Close other phone software (or run “adb kill-server”), then try again.');
    throw new UsbSetupError('Could not connect. Unlock the phone, tap Allow on “Allow USB debugging?”, then try again.');
  }
  try {
    return await setUpPhone(adb, { ...options, apk });
  } finally {
    await Promise.resolve(adb.close()).catch(() => undefined);
  }
}
