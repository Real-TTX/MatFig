// The texts of the scripts: every key of the catalog that starts with "Js." (Localization/ClientTexts.cs writes them into the JSON block #mr-texts).
//   t('Js.Editor.Saved')            the text in the language of the page (the key itself when it is missing; TextCatalogTests catches that)
//   t('Js.Ai.Meta', '1 200')        with {0}, {1} … filled in
let texts = null;

export function t(key, ...args) {
  if (!texts) {
    try { texts = JSON.parse(document.getElementById('mr-texts')?.textContent || '{}'); } catch { texts = {}; }
  }
  const text = texts[key] ?? key;
  return args.length ? text.replace(/\{(\d+)\}/g, (m, i) => (args[+i] ?? m)) : text;
}

export const language = () => (document.documentElement.getAttribute('lang') || 'en').slice(0, 2);
