// SPDX-License-Identifier: GPL-3.0-or-later
// Imported FIRST by the voice worker. It makes "no network" a hard rule inside the worker rather
// than a promise: the speech libraries can only reach files packaged in this extension. Any
// attempt to contact another address is refused (spec 1.1, Network).
const realFetch = globalThis.fetch.bind(globalThis);
const ownOrigin = globalThis.location.origin;

globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, globalThis.location.href);
  if (url.origin === ownOrigin) return realFetch(input, init);
  return Promise.reject(new TypeError('network-blocked'));
};

class Blocked {
  constructor() {
    throw new TypeError('network-blocked');
  }
}
globalThis.XMLHttpRequest = Blocked;
globalThis.WebSocket = Blocked;
globalThis.EventSource = Blocked;
