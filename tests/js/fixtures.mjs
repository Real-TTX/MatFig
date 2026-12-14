// Shared helpers of the JavaScript unit tests (node --test tests/js): the English texts, a monospace text measurer, fakes for
// fetch, localStorage and the window, and small builders.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTexts } from '../../src/MatFig/wwwroot/js/fig/texts.js';
import { setTextMeasurer } from '../../src/MatFig/wwwroot/js/fig/layout.js';

/** Loads the Js.Core texts of one language into texts.js. */
export function loadTexts(language = 'en') {
  const json = JSON.parse(readFileSync(new URL('../../src/MatFig/Resources/Texts/JsCore.json', import.meta.url), 'utf8'));
  setTexts(Object.fromEntries(Object.entries(json).map(([key, value]) => [key, value[language]])));
  return json;
}

/** Every character is half the font size wide; ascent 0.8, descent 0.2 of the size: easy numbers for the tests. */
export function monospace() {
  setTextMeasurer({
    name: 'mono',
    width: (text, style) => [...text].length * (Number(style.fontSize) || 16) * 0.5,
    metrics: style => ({ ascent: (Number(style.fontSize) || 16) * 0.8, descent: (Number(style.fontSize) || 16) * 0.2 }),
  });
}

export function approx(actual, expected, epsilon = 0.01, message = '') {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${message} expected ${expected}, got ${actual}`);
}

export function approxBox(actual, expected, epsilon = 0.01) {
  for (const key of ['x', 'y', 'width', 'height']) { approx(actual[key], expected[key], epsilon, key); }
}

/** A localStorage stand-in. */
export function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
  };
}

/** A fetch stand-in answering from a queue of handlers (request → { status, body } or a thrown error); records the calls. */
export function fakeFetch(...handlers) {
  const calls = [];
  const queue = [...handlers];
  const fn = async (url, init = {}) => {
    const call = { url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    const handler = queue.length > 1 ? queue.shift() : queue[0];
    const answer = typeof handler === 'function' ? await handler(call) : handler;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body ?? null,
    };
  };
  fn.calls = calls;
  fn.push = h => queue.push(h);
  fn.set = (...hs) => { queue.length = 0; queue.push(...hs); };
  return fn;
}

/** Lets pending promises run. */
export async function flush(times = 5) {
  for (let i = 0; i < times; i++) { await new Promise(resolve => setImmediate(resolve)); }
}
