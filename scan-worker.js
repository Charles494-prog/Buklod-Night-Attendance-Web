'use strict';
// Reads QR codes off the main thread (iPhone and other browsers without a built-in reader),
// so the camera preview and buttons stay smooth while each frame is decoded.
importScripts('/vendor/jsQR.js');
self.onmessage = (e) => {
  const { id, buf, w, h, invert } = e.data;
  let text;
  try {
    text = self.jsQR(new Uint8ClampedArray(buf), w, h, { inversionAttempts: invert ? 'attemptBoth' : 'dontInvert' })?.data;
  } catch { text = undefined; }
  self.postMessage({ id, text });
};
