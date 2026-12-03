// Gives the shop's own pages the same AlmasDocument / AlmasCnic objects the
// Android app provides (androidx WebMessageListener), so native_bridge.js and
// cnic_shim.js run unchanged. Messages go to WKScriptMessageHandlers; the app
// answers through window.__almasReply. Only the shop's origin gets them.
(function () {
  if (window.__almasIosShim) return;
  if (location.origin !== 'https://app.almassdm.pro' || window.top !== window) return;
  if (!window.webkit || !window.webkit.messageHandlers) return;
  window.__almasIosShim = true;

  const channel = (name, handler) => {
    const listeners = new Set();
    const port = {
      onmessage: null,
      postMessage(data) { window.webkit.messageHandlers[handler].postMessage(String(data)); },
      addEventListener(type, fn) { if (type === 'message' && typeof fn === 'function') listeners.add(fn); },
      removeEventListener(type, fn) { listeners.delete(fn); },
    };
    Object.defineProperty(window, name, { value: port, configurable: false, writable: false });
    return (data) => {
      const event = { data, type: 'message' };
      if (typeof port.onmessage === 'function') { try { port.onmessage(event); } catch (_) { /* page error */ } }
      for (const fn of listeners) { try { fn(event); } catch (_) { /* page error */ } }
    };
  };

  const ports = {
    AlmasDocument: channel('AlmasDocument', 'almasDocument'),
    AlmasCnic: channel('AlmasCnic', 'almasCnic'),
  };
  Object.defineProperty(window, '__almasReply', {
    value: (name, data) => { const deliver = ports[name]; if (deliver) deliver(data); },
    configurable: false,
    writable: false,
  });
})();
