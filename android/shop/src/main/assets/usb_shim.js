// A WebView has no WebUSB. This gives the dashboard's "Set up phone over USB"
// button the part of navigator.usb it uses, carried by the app (PhoneUsb.kt),
// so the phone is set up here without opening Chrome.
(function () {
  if (window.__almasUsbShim || !window.AlmasUsb || 'usb' in navigator) return;
  window.__almasUsbShim = true;

  const waiting = new Map();
  let nextId = 0;
  const call = (op, more) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    window.AlmasUsb.postMessage(JSON.stringify({ id, op, ...more }));
  });

  const toBase64 = (view) => {
    const bytes = ArrayBuffer.isView(view) ? new Uint8Array(view.buffer, view.byteOffset, view.byteLength) : new Uint8Array(view);
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return btoa(text);
  };
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  class ConnectionEvent extends Event {
    constructor(type, init) { super(type, init); this.device = init.device; }
  }
  if (!window.USBConnectionEvent) window.USBConnectionEvent = ConnectionEvent;

  let current = null;
  const makeDevice = (info) => {
    const alternate = {
      alternateSetting: 0, interfaceClass: 0xff, interfaceSubclass: 0x42, interfaceProtocol: 1,
      endpoints: info.endpoints.map((e) => ({ endpointNumber: e.number, direction: e.direction, type: 'bulk', packetSize: e.packetSize })),
    };
    const usbInterface = { interfaceNumber: info.interfaceNumber, alternate, alternates: [alternate], claimed: false };
    const configuration = { configurationValue: 1, interfaces: [usbInterface] };
    const device = {
      vendorId: info.vendorId, productId: info.productId, productName: info.productName, serialNumber: info.serialNumber,
      opened: false, configuration, configurations: [configuration],
      // The app opens the phone and claims USB debugging in one step.
      async open() { await call('open'); device.opened = true; usbInterface.claimed = true; },
      async close() { device.opened = false; usbInterface.claimed = false; await call('close'); },
      async selectConfiguration() {},
      async claimInterface() {},
      async selectAlternateInterface() {},
      async transferIn(endpoint, length) {
        const bytes = fromBase64((await call('in', { length })).data);
        return { status: 'ok', data: new DataView(bytes.buffer) };
      },
      async transferOut(endpoint, data) {
        await call('out', { data: toBase64(data) });
        return { status: 'ok', bytesWritten: data.byteLength };
      },
    };
    return device;
  };

  const usb = new EventTarget();
  usb.getDevices = async () => (current ? [current] : []);
  usb.requestDevice = async () => { current = makeDevice(await call('request')); return current; };

  window.AlmasUsb.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch (_) { return; }
    if (message.event === 'disconnect') {
      const device = current;
      current = null;
      if (device) { device.opened = false; usb.dispatchEvent(new window.USBConnectionEvent('disconnect', { device })); }
      return;
    }
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.ok) entry.resolve(message); else entry.reject(new DOMException(message.message, message.name));
  });

  Object.defineProperty(navigator, 'usb', { configurable: true, value: usb });
})();
