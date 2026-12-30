// SPDX-License-Identifier: GPL-3.0-or-later
// A promise that cannot hang the screen: if it has not settled in `ms`, the wait ends with an error, and
// whatever the slow call eventually returns is handed to `late` so it can be cleaned up (a renderer left
// running, a file left open).

export class TimeoutError extends Error {
  constructor(label) {
    super(`${label} timed out`);
    this.name = 'TimeoutError';
  }
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} [label]
 * @param {(value: T) => void} [late] called with the value if the promise fulfils after the timeout
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms, label = 'That', late) {
  return new Promise((resolve, reject) => {
    let over = false;
    const timer = setTimeout(() => {
      over = true;
      reject(new TimeoutError(label));
    }, ms);
    Promise.resolve(promise).then(
      (v) => {
        clearTimeout(timer);
        if (over) { try { late?.(v); } catch { /* cleanup is best effort */ } } else resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        if (!over) reject(e);
      },
    );
  });
}
