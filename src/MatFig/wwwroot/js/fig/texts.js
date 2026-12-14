// The texts of the scripts: every key of the catalog that starts with "Js." (Localization/ClientTexts.cs writes them into the JSON block #mf-texts).
//   t('Js.Core.Node.Rectangle')    the text in the language of the page (the key itself when it is missing; TextCatalogTests catches that)
//   t('Js.Core.Page', 2)           with {0}, {1} … filled in
//   setTexts({ … })                another source (the node tests, a page without the block)
// Works without a DOM: outside the browser every text is its key until setTexts() gives some.
let texts = null;

function load() {
  if (texts) { return texts; }
  texts = {};
  if (typeof document !== 'undefined') {
    try { texts = JSON.parse(document.getElementById('mf-texts')?.textContent || '{}') || {}; } catch { texts = {}; }
  }
  return texts;
}

/** The text of a key in the language of the page, with {0}, {1} … replaced by the arguments. */
export function t(key, ...args) {
  const text = load()[key] ?? key;
  return args.length ? text.replace(/\{(\d+)\}/g, (m, i) => (args[+i] ?? m)) : text;
}

/** True when the catalog has this key (a fallback can be chosen otherwise). */
export function hasText(key) {
  return Object.prototype.hasOwnProperty.call(load(), key);
}

/** Replaces the texts (a map key → text); null reads #mf-texts again on the next call. */
export function setTexts(map) {
  texts = map ? { ...map } : null;
}

/** The two-letter language of the page ('en' outside the browser). */
export function language() {
  if (typeof document === 'undefined') { return 'en'; }
  return (document.documentElement.getAttribute('lang') || 'en').slice(0, 2);
}

/** A number in the language of the page: formatNumber(1234.5, 1) → "1,234.5" / "1.234,5". */
export function formatNumber(value, digits = 0) {
  const n = Number.isFinite(value) ? value : 0;
  try {
    return new Intl.NumberFormat(language(), { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(n);
  } catch {
    return String(Math.round(n * 10 ** digits) / 10 ** digits);
  }
}
