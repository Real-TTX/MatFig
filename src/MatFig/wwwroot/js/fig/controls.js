// The shared inputs of the editor's panels (docs/EDITOR.md "panels.js"): a DOM builder, icons, number fields with scrubbing, arrow keys
// and math expressions, selects, segmented controls, toggles, popovers, menus with submenus, the colour picker (HSV, hex, opacity,
// eyedropper) and the paint editor (solid, linear/radial gradients with stops, images). No inline styles (CSP): positions and colours
// go through el.style.setProperty.
import { t, language } from './texts.js';
import * as M from './model.js';

/** The value of a field when the selected nodes differ. */
export const MIXED = Symbol('mixed');

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
export const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// ---- DOM -----------------------------------------------------------------------------------------------------------------------------

const PROPS = new Set(['value', 'checked', 'disabled', 'hidden', 'tabIndex', 'draggable', 'selected', 'type', 'placeholder', 'readOnly', 'spellcheck', 'autocomplete']);

/**
 * A new element: el('button', { class: 'a b', text, attrs: { 'aria-label': … }, data: { id: … }, on: { click }, style: { '--x': '1px' } }, ...children).
 * Children: nodes, strings (text) or null/false (skipped). Properties of inputs (value, checked, disabled …) are set as properties.
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) {
      if (key === 'hidden' || key === 'disabled' || key === 'checked') { node[key] = false; }
      continue;
    }
    switch (key) {
      case 'class': node.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : value; break;
      case 'text': node.textContent = String(value); break;
      case 'attrs': for (const [k, v] of Object.entries(value)) { if (v !== undefined && v !== null && v !== false) { node.setAttribute(k, v === true ? '' : String(v)); } } break;
      case 'data': for (const [k, v] of Object.entries(value)) { if (v !== undefined && v !== null) { node.dataset[k] = String(v); } } break;
      case 'on': for (const [k, fn] of Object.entries(value)) { if (fn) { node.addEventListener(k, fn); } } break;
      case 'style': for (const [k, v] of Object.entries(value)) { if (v !== undefined && v !== null) { node.style.setProperty(k, String(v)); } } break;
      default:
        if (PROPS.has(key)) { node[key] = value; } else { node.setAttribute(key, value === true ? '' : String(value)); }
    }
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) { continue; }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An icon of the sprites (toolkit + app): <svg class="mat-icon"><use href="#mat-i-name"></svg>. */
export function icon(name, cls = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `mat-icon${cls ? ` ${cls}` : ''}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#mat-i-${name}`);
  svg.append(use);
  return svg;
}

/** An SVG element with presentation attributes. */
export function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) { if (v !== undefined && v !== null && v !== false) { node.setAttribute(k, String(v)); } }
  for (const c of children.flat()) { if (c) { node.append(c); } }
  return node;
}

/** An icon button: { icon, label (aria-label and tip), onClick, cls, pressed, disabled, tipPlace }. */
export function iconButton({ icon: name, label, onClick, cls = '', pressed = undefined, disabled = false, tip = true, tipAlign = null, data = null }) {
  const b = el('button', {
    type: 'button', class: ['mf-ibtn', cls], disabled,
    attrs: { 'aria-label': label, 'data-tip': tip ? label : null, 'aria-pressed': pressed === undefined ? null : String(!!pressed), 'data-tip-align': tipAlign },
    data, on: { click: e => { e.stopPropagation(); onClick?.(e); } },
  }, icon(name));
  return b;
}

/** Sets aria-pressed of a toggle button. */
export function setPressed(button, on) { button.setAttribute('aria-pressed', on ? 'true' : 'false'); }

/** Removes the children of an element. */
export function clear(node) { while (node.firstChild) { node.firstChild.remove(); } return node; }

/** True when the focus is in a field that takes text (the editor's shortcuts stay out of it). */
export function isTyping(target = document.activeElement) {
  if (!target || target === document.body) { return false; }
  if (target.isContentEditable) { return true; }
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') { return true; }
  if (tag === 'INPUT') { return !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(target.type); }
  return false;
}

/** A keyboard shortcut as it reads on this platform: shortcutText('Mod+Shift+G') → "Ctrl+Shift+G" / "⇧⌘G". */
export function shortcutText(combo) {
  if (!combo) { return ''; }
  const parts = combo.split('+');
  if (isMac) {
    const map = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Delete: '⌫', Enter: '↩', Esc: '⎋' };
    const order = ['Ctrl', 'Alt', 'Shift', 'Mod'];
    const mods = parts.filter(p => order.includes(p)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const keys = parts.filter(p => !order.includes(p));
    return mods.map(m => map[m]).join('') + keys.map(k => map[k] ?? k).join('');
  }
  return parts.map(p => (p === 'Mod' ? 'Ctrl' : p)).join('+');
}

/**
 * A number for a field: up to `digits` decimals, no trailing zeros, the decimal sign of the page and no grouping ("1440", not
 * "1,440" or "1.440": what a field shows must read back as the same number).
 */
export function fmt(value, digits = 2) {
  if (value === MIXED) { return ''; }
  const n = Number(value);
  if (!Number.isFinite(n)) { return ''; }
  const rounded = M.round(n, digits);
  try {
    return new Intl.NumberFormat(language(), { maximumFractionDigits: digits, minimumFractionDigits: 0, useGrouping: false }).format(rounded);
  } catch {
    return String(rounded);
  }
}

// ---- math in number fields -------------------------------------------------------------------------------------------------------------

/**
 * Evaluates what was typed into a number field: numbers (a decimal comma too), + − × ÷ (also * / x), parentheses, a unary sign,
 * a trailing unit or %. Returns a number, or null when it is not a calculation. evalExpression('100/2') → 50.
 */
export function evalExpression(text) {
  if (typeof text !== 'string') { return null; }
  let s = text.trim().replace(/(px|%|°|deg|ms|x)$/i, '').trim();
  if (!s) { return null; }
  s = s.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  // a decimal comma when there is no other use for the comma
  s = s.replace(/(\d),(\d)/g, '$1.$2');
  let i = 0;
  const peek = () => s[i];
  const skip = () => { while (s[i] === ' ') { i++; } };
  const number = () => {
    skip();
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (!m) { throw new Error('number'); }
    i += m[0].length;
    return Number(m[0]);
  };
  const factor = () => {
    skip();
    const c = peek();
    if (c === '-') { i++; return -factor(); }
    if (c === '+') { i++; return factor(); }
    if (c === '(') {
      i++;
      const v = sum();
      skip();
      if (s[i] !== ')') { throw new Error('paren'); }
      i++;
      return v;
    }
    return number();
  };
  const product = () => {
    let v = factor();
    for (;;) {
      skip();
      const c = peek();
      if (c === '*' || c === 'x' || c === 'X') { i++; v *= factor(); } else if (c === '/') { i++; const d = factor(); v = d === 0 ? NaN : v / d; } else { return v; }
    }
  };
  const sum = () => {
    let v = product();
    for (;;) {
      skip();
      const c = peek();
      if (c === '+') { i++; v += product(); } else if (c === '-') { i++; v -= product(); } else { return v; }
    }
  };
  try {
    const v = sum();
    skip();
    if (i !== s.length || !Number.isFinite(v)) { return null; }
    return v;
  } catch {
    return null;
  }
}

/**
 * What typed text means for one value: a plain value or calculation → that value ("-10" is minus ten); "*2", "/2", "+=10", "-=10"
 * → applied to each node's own value (several layers keep their differences). Returns a function value → new value, or null.
 */
export function parseEdit(text) {
  const s = String(text ?? '').trim();
  const op = /^([*/×÷x])\s*(.+)$/i.exec(s);
  if (op) {
    const v = evalExpression(op[2]);
    if (v === null) { return null; }
    const o = op[1].toLowerCase();
    return o === '/' || o === '÷' ? (x => (v === 0 ? x : x / v)) : (x => x * v);
  }
  const rel = /^([+-])=\s*(.+)$/.exec(s);
  if (rel) {
    const v = evalExpression(rel[2]);
    if (v === null) { return null; }
    return rel[1] === '+' ? (x => x + v) : (x => x - v);
  }
  const v = evalExpression(s);
  return v === null ? null : () => v;
}

// ---- number field with scrubbing ---------------------------------------------------------------------------------------------------

let scrubbing = false;

/**
 * A number field: { label (a letter or a short word, the handle to scrub), icon (instead of the label), tip, unit, min, max, step,
 * digits, value, onChange(map, { live }), onLiveEnd(), disabled, cls }. Every change is a function value → new value (so a field of
 * several nodes with different values can change each one: dragging the label adds to every value, "*2" doubles each).
 * Dragging the label scrubs (Shift ×10, Alt ×0.1), arrow keys step (Shift ×10), Enter and leaving the field take what was typed,
 * Esc goes back. Returns { el, input, set(value), setDisabled(on) }.
 */
export function numberField(opts) {
  const {
    label = '', icon: iconName = null, tip = '', unit = '', min = -Infinity, max = Infinity, step = 1, digits = 2,
    onChange, onLiveEnd, cls = '', scale = 1, ariaLabel = null,
  } = opts;
  let value = opts.value ?? 0;
  let disabled = !!opts.disabled;
  const clampV = v => M.clamp(v, min, max);
  const handle = el('span', { class: 'mf-num__label', attrs: { 'aria-hidden': 'true' } }, iconName ? icon(iconName) : label);
  const input = el('input', {
    class: 'mf-num__input', type: 'text', spellcheck: false, autocomplete: 'off',
    attrs: { inputmode: 'decimal', 'aria-label': ariaLabel ?? tip ?? label, enterkeyhint: 'done' },
  });
  const unitEl = unit ? el('span', { class: 'mf-num__unit', attrs: { 'aria-hidden': 'true' } }, unit) : null;
  const root = el('label', { class: ['mf-num', cls], attrs: { 'data-tip': tip || null } }, handle, input, unitEl);

  const show = () => {
    if (value === MIXED) {
      input.value = '';
      input.placeholder = t('Js.Editor.Mixed');
    } else {
      input.value = fmt(Number(value) * scale, digits);
      input.placeholder = '';
    }
  };

  const emit = (fn, live = false) => {
    onChange?.(v => clampV(fn(v * scale) / scale), { live });
  };

  const commitTyped = () => {
    const before = value === MIXED ? '' : fmt(Number(value) * scale, digits);
    if (input.value.trim() === before) { return; }
    if (input.value.trim() === '') { show(); return; }
    const fn = parseEdit(input.value);
    if (!fn) { show(); return; }
    emit(fn);
  };

  let typing = false;
  input.addEventListener('input', () => { typing = true; });
  input.addEventListener('focus', () => { typing = false; requestAnimationFrame(() => input.select()); });
  input.addEventListener('blur', () => { commitTyped(); typing = false; });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitTyped();
      typing = false;
      input.select();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      typing = false;
      show();
      input.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1) * (e.altKey ? 0.1 : 1);
      emit(v => v + d);
    }
    e.stopPropagation();
  });

  // scrubbing on the label; the click of the <label> would focus the field after a scrub (and keep Ctrl+Z from the editor): a plain
  // click focuses it on purpose in `up`
  handle.addEventListener('click', e => e.preventDefault());
  handle.addEventListener('pointerdown', e => {
    if (disabled || e.button !== 0) { return; }
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    let moved = false;
    let last = 0;
    scrubbing = true;
    document.body.classList.add('mf-scrubbing');
    const move = ev => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 3) { return; }
      moved = true;
      const factor = (ev.shiftKey ? 10 : 1) * (ev.altKey ? 0.1 : 1);
      const d = Math.round(dx / 2) * step * factor;
      if (d === last) { return; }
      last = d;
      emit(v => v + d, true);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      scrubbing = false;
      document.body.classList.remove('mf-scrubbing');
      if (moved) { onLiveEnd?.(); } else { input.focus(); }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });

  const api = {
    el: root,
    input,
    set(next) {
      value = next;
      if (document.activeElement !== input) { show(); } else if (!typing) { show(); input.select(); }
    },
    setDisabled(on) {
      disabled = !!on;
      input.disabled = disabled;
      root.classList.toggle('is-disabled', disabled);
    },
    get value() { return value; },
  };
  api.setDisabled(disabled);
  show();
  return api;
}

/** True while a number field is being scrubbed (the panels skip rebuilding then). */
export const isScrubbing = () => scrubbing;

// ---- select, segmented, toggles, switch ----------------------------------------------------------------------------------------------

/**
 * A native select: { options: [{ value, label, disabled } | { group, options }], value, onChange(value), tip, cls, icon }.
 * MIXED shows "Mixed". Returns { el, select, set(value), setOptions(options) }.
 */
export function selectField({ options = [], value, onChange, tip = '', cls = '', icon: iconName = null, ariaLabel = null }) {
  const select = el('select', { class: 'mf-select__input', attrs: { 'aria-label': ariaLabel ?? tip } });
  const root = el('label', { class: ['mf-select', iconName ? 'mf-select--icon' : '', cls], attrs: { 'data-tip': tip || null } }, iconName ? icon(iconName, 'mf-select__icon') : null, select);
  let current = value;
  const mixedOption = el('option', { value: '__mixed', disabled: true, text: t('Js.Editor.Mixed') });
  const fill = list => {
    clear(select);
    select.append(mixedOption);
    for (const o of list) {
      if (o.group !== undefined) {
        const g = el('optgroup', { attrs: { label: o.group } });
        for (const x of o.options) { g.append(el('option', { value: String(x.value), disabled: !!x.disabled, text: x.label })); }
        select.append(g);
      } else {
        select.append(el('option', { value: String(o.value), disabled: !!o.disabled, text: o.label }));
      }
    }
  };
  const show = () => {
    mixedOption.hidden = current !== MIXED;
    select.value = current === MIXED ? '__mixed' : String(current ?? '');
  };
  fill(options);
  show();
  select.addEventListener('change', () => { current = select.value; onChange?.(select.value); });
  select.addEventListener('keydown', e => e.stopPropagation());
  return {
    el: root,
    select,
    set(v) { current = v; show(); },
    setOptions(list) { fill(list); show(); },
    setDisabled(on) { select.disabled = !!on; root.classList.toggle('is-disabled', !!on); },
  };
}

/**
 * A segmented control of icon (or text) buttons: { options: [{ value, icon, label }], value, onChange(value), cls, labels: true
 * (show the label as text) }. Returns { el, set(value), setDisabled(on) }.
 */
export function segmented({ options, value, onChange, cls = '', labels = false, ariaLabel = '' }) {
  const root = el('div', { class: ['mat-seg', 'mf-seg', cls], attrs: { role: 'group', 'aria-label': ariaLabel || null } });
  const buttons = options.map(o => {
    const b = el('button', {
      type: 'button', class: 'mat-seg__btn mf-seg__btn',
      attrs: { 'aria-label': o.label, 'data-tip': labels ? null : o.label, 'aria-pressed': 'false' }, data: { value: o.value },
      on: { click: () => { if (!b.disabled) { onChange?.(o.value); } } },
    }, o.icon ? icon(o.icon) : null, labels || !o.icon ? el('span', { text: o.label }) : null);
    root.append(b);
    return b;
  });
  const api = {
    el: root,
    set(v) { for (const b of buttons) { setPressed(b, v !== MIXED && b.dataset.value === String(v)); } },
    setDisabled(on) { for (const b of buttons) { b.disabled = !!on; } },
  };
  api.set(value);
  return api;
}

/** A toggle button with an icon for each state: { icon, iconOff, label, pressed, onChange(on) }. */
export function toggleButton({ icon: on, iconOff = null, label, pressed = false, onChange, cls = '' }) {
  let state = pressed;
  const b = el('button', { type: 'button', class: ['mf-ibtn', 'mf-toggle', cls], attrs: { 'aria-label': label, 'data-tip': label } });
  const draw = () => {
    clear(b).append(icon(state || !iconOff ? on : iconOff));
    setPressed(b, state === true);
    b.classList.toggle('is-mixed', state === MIXED);
  };
  b.addEventListener('click', e => { e.stopPropagation(); onChange?.(state !== true); });
  draw();
  return { el: b, set(v) { state = v; draw(); } };
}

/** A switch of the toolkit: { label, checked, onChange(on) }. */
export function switchField({ label, checked = false, onChange, cls = '' }) {
  const input = el('input', { type: 'checkbox', checked: checked === true, on: { change: () => onChange?.(input.checked) } });
  input.addEventListener('keydown', e => e.stopPropagation());
  const root = el('label', { class: ['mat-switch', 'mf-switch', cls] }, input, el('span', { class: 'mat-switch__track' }), el('span', { class: 'mf-switch__label', text: label }));
  return {
    el: root,
    input,
    set(v) { input.checked = v === true; input.indeterminate = v === MIXED; },
    setDisabled(on) { input.disabled = !!on; },
  };
}

/** A checkbox: { label, checked, onChange(on) }. */
export function checkField({ label, checked = false, onChange, cls = '' }) {
  const input = el('input', { type: 'checkbox', class: 'mf-check__input', checked: checked === true, on: { change: () => onChange?.(input.checked) } });
  input.addEventListener('keydown', e => e.stopPropagation());
  const root = el('label', { class: ['mf-check', cls] }, input, el('span', { text: label }));
  return { el: root, input, set(v) { input.checked = v === true; input.indeterminate = v === MIXED; }, setDisabled(on) { input.disabled = !!on; } };
}

/** A text field: { value, placeholder, onChange(text), ariaLabel, cls, multiline }. Enter (single line) or leaving the field takes it. */
export function textField({ value = '', placeholder = '', onChange, ariaLabel = '', cls = '', multiline = false }) {
  const input = el(multiline ? 'textarea' : 'input', {
    class: ['mf-text', multiline ? 'mf-text--area' : '', cls], type: multiline ? undefined : 'text', value: value === MIXED ? '' : value,
    placeholder: value === MIXED ? t('Js.Editor.Mixed') : placeholder, spellcheck: false, attrs: { 'aria-label': ariaLabel || placeholder },
  });
  let last = value;
  const commit = () => { if (input.value !== last) { last = input.value; onChange?.(input.value); } };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); if (!multiline) { input.blur(); } }
    if (e.key === 'Escape') { input.value = last === MIXED ? '' : last; input.blur(); }
  });
  return {
    el: input,
    set(v) { last = v; if (document.activeElement !== input) { input.value = v === MIXED ? '' : (v ?? ''); input.placeholder = v === MIXED ? t('Js.Editor.Mixed') : placeholder; } },
  };
}

// ---- popovers ----------------------------------------------------------------------------------------------------------------------

const popovers = [];

function outsideHandler(e) {
  if (!popovers.length) { return; }
  const inside = popovers.some(p => p.el.contains(e.target)) || openMenus.some(m => m.el.contains(e.target));
  if (inside) {
    // a click in a lower popover closes the ones above it
    const at = popovers.findIndex(p => p.el.contains(e.target));
    if (at >= 0) { for (const p of popovers.slice(at + 1).reverse()) { if (!p.anchor?.contains(e.target)) { p.close(); } } }
    return;
  }
  for (const p of [...popovers].reverse()) {
    if (p.anchor && p.anchor.contains(e.target)) { continue; }
    if (p.keepOpen?.(e)) { continue; }
    p.close();
  }
}

function keyHandler(e) {
  if (e.key !== 'Escape' || !popovers.length || openMenus.length || document.querySelector('dialog[open]')) { return; }
  const top = popovers[popovers.length - 1];
  e.preventDefault();
  // first in the capture phase of the window (this module loads before the canvas listens there): Esc closes the popover only,
  // it does not also clear the selection or leave a tool
  e.stopImmediatePropagation();
  top.close({ focusAnchor: true });
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', outsideHandler, true);
  window.addEventListener('keydown', keyHandler, true);
}

/** Closes every popover (and menu). */
export function closeAllPopovers() {
  for (const p of [...popovers].reverse()) { p.close(); }
  closeMenus();
}

/**
 * A floating panel next to an element: { title, placement: 'left' | 'right' | 'bottom' | 'top', cls, onClose, width }. On a narrow
 * screen it is a sheet at the bottom. Escape or a click outside closes it. Returns { el, body, close(), place() }.
 */
export function openPopover(anchor, content, { title = '', placement = 'left', cls = '', onClose = null, keepOpen = null } = {}) {
  const head = title ? el('div', { class: 'mf-pop__head' },
    el('strong', { class: 'mf-pop__title', text: title }),
    iconButton({ icon: 'x', label: t('Js.Editor.Close'), cls: 'mf-pop__close', onClick: () => api.close({ focusAnchor: true }) })) : null;
  const body = el('div', { class: 'mf-pop__body' }, content);
  const root = el('div', { class: ['mf-pop', cls], attrs: { role: 'dialog', 'aria-label': title || null } }, head, body);
  (document.getElementById('mf-editor') ?? document.body).append(root);
  let closed = false;
  const api = {
    el: root,
    body,
    anchor,
    keepOpen,
    close({ focusAnchor = false } = {}) {
      if (closed) { return; }
      closed = true;
      const at = popovers.indexOf(api);
      if (at >= 0) { popovers.splice(at, 1); }
      root.remove();
      window.removeEventListener('resize', api.place);
      onClose?.();
      if (focusAnchor && anchor?.isConnected) { anchor.focus?.({ preventScroll: true }); }
    },
    place() {
      if (closed) { return; }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (vw < 600) {
        root.classList.add('mf-pop--sheet');
        for (const p of ['left', 'top', 'right']) { root.style.removeProperty(p); }
        return;
      }
      root.classList.remove('mf-pop--sheet');
      const r = anchor?.getBoundingClientRect?.() ?? { left: vw / 2, right: vw / 2, top: vh / 2, bottom: vh / 2, width: 0, height: 0 };
      const w = root.offsetWidth;
      const h = root.offsetHeight;
      const panel = anchor?.closest?.('.mf-right, .mf-left');
      let left;
      let top;
      if (placement === 'left' && panel?.classList.contains('mf-right')) {
        left = panel.getBoundingClientRect().left - w - 8;
        top = r.top - 12;
      } else if ((placement === 'right' || placement === 'left') && panel?.classList.contains('mf-left')) {
        left = panel.getBoundingClientRect().right + 8;
        top = r.top - 12;
      } else if (placement === 'left') {
        left = r.left - w - 8;
        top = r.top;
      } else if (placement === 'right') {
        left = r.right + 8;
        top = r.top;
      } else if (placement === 'top') {
        left = r.left + r.width / 2 - w / 2;
        top = r.top - h - 8;
      } else {
        left = r.right - w;
        top = r.bottom + 8;
      }
      if (left < 8) { left = Math.min(vw - w - 8, r.right + 8); }
      left = M.clamp(left, 8, Math.max(8, vw - w - 8));
      top = M.clamp(top, 8, Math.max(8, vh - h - 8));
      root.style.setProperty('left', `${Math.round(left)}px`);
      root.style.setProperty('top', `${Math.round(top)}px`);
    },
  };
  popovers.push(api);
  api.place();
  requestAnimationFrame(() => api.place());
  window.addEventListener('resize', api.place);
  return api;
}

/** True when a popover is open. */
export const popoverOpen = () => popovers.length > 0;

// ---- menus -------------------------------------------------------------------------------------------------------------------------

const openMenus = [];

/** Closes every open menu. */
export function closeMenus() {
  for (const m of [...openMenus].reverse()) { m.close(); }
}

/** True while a menu is open. */
export const menuOpen = () => openMenus.length > 0;

/**
 * A menu at a point or under an element: items [{ label, icon, shortcut ('Mod+G'), action(), disabled, checked, danger, items (a
 * submenu) } | 'sep' | { heading }]. Options: { at: { x, y } | anchor, align: 'start' | 'end', onClose, cls }. Arrow keys walk it,
 * Right/Left open and close a submenu, Enter chooses, Esc closes. Returns { el, close() }.
 */
export function openMenu(items, opts = {}, parent = null) {
  if (!parent) { closeMenus(); closeAllPopoversButMenus(); }
  const root = el('div', { class: ['mat-menu', 'mf-menu', opts.cls ?? ''], attrs: { role: 'menu', 'aria-label': opts.label ?? null } });
  const rows = [];
  let sub = null;
  let subTimer = 0;
  for (const item of items.filter(Boolean)) {
    if (item === 'sep') {
      if (root.lastChild && !root.lastChild.classList.contains('mat-menu__sep')) { root.append(el('div', { class: 'mat-menu__sep', attrs: { role: 'separator' } })); }
      continue;
    }
    if (item.heading !== undefined) { if (item.heading) { root.append(el('div', { class: 'mf-menu__heading', text: item.heading })); } continue; }
    const hasSub = Array.isArray(item.items);
    const row = el('button', {
      type: 'button', class: ['mat-menu__item', 'mf-menu__item', item.danger ? 'mat-menu__item--danger' : '', hasSub ? 'mf-menu__item--sub' : ''],
      disabled: !!item.disabled,
      attrs: {
        role: item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem', 'aria-checked': item.checked !== undefined ? String(!!item.checked) : null,
        'aria-haspopup': hasSub ? 'menu' : null, 'aria-expanded': hasSub ? 'false' : null, tabindex: '-1',
      },
    },
    item.checked !== undefined ? icon('check', 'mf-menu__check') : (item.icon ? icon(item.icon) : el('span', { class: 'mf-menu__noicon' })),
    el('span', { class: 'mf-menu__label', text: item.label }),
    item.hint ? el('span', { class: 'mf-menu__hint', text: item.hint }) : null,
    item.shortcut ? el('kbd', { class: 'mf-menu__key', text: shortcutText(item.shortcut) }) : null,
    hasSub ? icon('chevron-right', 'mf-menu__chev') : null);
    const openSub = (focus = false) => {
      if (!hasSub || item.disabled) { return; }
      if (sub?.row === row) { if (focus) { sub.menu.focusFirst(); } return; }
      sub?.menu.close();
      const menu = openMenu(item.items, { anchorRow: row, onClose: () => { if (sub?.row === row) { sub = null; row.setAttribute('aria-expanded', 'false'); } } }, api);
      sub = { row, menu };
      row.setAttribute('aria-expanded', 'true');
      if (focus) { menu.focusFirst(); }
    };
    row.addEventListener('pointerenter', () => {
      clearTimeout(subTimer);
      row.focus({ preventScroll: true });
      if (hasSub) { subTimer = setTimeout(() => openSub(false), 120); } else if (sub) { subTimer = setTimeout(() => sub?.menu.close(), 200); }
    });
    row.addEventListener('click', e => {
      e.stopPropagation();
      if (item.disabled) { return; }
      if (hasSub) { openSub(true); return; }
      closeMenus();
      opts.onChoose?.(item);
      try { item.action?.(); } catch (err) { console.error(err); }
    });
    rows.push({ row, item, openSub });
    root.append(row);
  }
  if (root.lastChild?.classList?.contains('mat-menu__sep')) { root.lastChild.remove(); }
  (document.getElementById('mf-editor') ?? document.body).append(root);

  const focusables = () => rows.filter(r => !r.row.disabled).map(r => r.row);
  root.addEventListener('keydown', e => {
    const list = focusables();
    const at = list.indexOf(document.activeElement);
    const current = rows.find(r => r.row === document.activeElement);
    if (e.key === 'ArrowDown') { list[(at + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { list[(at - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Home') { list[0]?.focus(); }
    else if (e.key === 'End') { list.at(-1)?.focus(); }
    else if (e.key === 'ArrowRight' && current && Array.isArray(current.item.items)) { current.openSub(true); }
    else if (e.key === 'ArrowLeft' && parent) { api.close(); opts.anchorRow?.focus(); }
    else if (e.key === 'Escape') { api.close(); if (parent) { opts.anchorRow?.focus(); } else { opts.anchor?.focus?.({ preventScroll: true }); } }
    else if (e.key === 'Tab') { closeMenus(); }
    else { e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
  });

  // placing
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = root.offsetWidth;
  const h = Math.min(root.offsetHeight, vh - 16);
  let left;
  let top;
  if (opts.anchorRow) {
    const r = opts.anchorRow.getBoundingClientRect();
    const pr = opts.anchorRow.closest('.mf-menu').getBoundingClientRect();
    left = pr.right + 2;
    if (left + w > vw - 8) { left = pr.left - w - 2; }
    top = r.top - 6;
  } else if (opts.anchor) {
    const r = opts.anchor.getBoundingClientRect();
    left = opts.align === 'end' ? r.right - w : r.left;
    top = r.bottom + 6;
    if (top + h > vh - 8 && r.top - h - 6 > 8) { top = r.top - h - 6; }
  } else {
    left = opts.at?.x ?? vw / 2;
    top = opts.at?.y ?? vh / 2;
    if (left + w > vw - 8) { left = left - w; }
    if (top + h > vh - 8) { top = Math.max(8, top - h); }
  }
  root.style.setProperty('left', `${Math.round(M.clamp(left, 8, Math.max(8, vw - w - 8)))}px`);
  root.style.setProperty('top', `${Math.round(M.clamp(top, 8, Math.max(8, vh - h - 8)))}px`);
  root.style.setProperty('max-height', `${Math.round(vh - 16)}px`);

  let closed = false;
  const api = {
    el: root,
    close() {
      if (closed) { return; }
      closed = true;
      clearTimeout(subTimer);
      sub?.menu.close();
      const at = openMenus.indexOf(api);
      if (at >= 0) { openMenus.splice(at, 1); }
      root.remove();
      if (opts.anchor) { opts.anchor.setAttribute?.('aria-expanded', 'false'); }
      opts.onClose?.();
    },
    focusFirst() { focusables()[0]?.focus({ preventScroll: true }); },
  };
  openMenus.push(api);
  if (opts.anchor) { opts.anchor.setAttribute?.('aria-expanded', 'true'); }
  if (!parent) {
    if (opts.focus !== false) { requestAnimationFrame(() => (opts.focusFirst === false ? root.focus?.() : api.focusFirst())); }
  }
  return api;
}

function closeAllPopoversButMenus() {
  // a menu opened from a popover keeps the popover
}

function menuOutside(e) {
  if (!openMenus.length) { return; }
  if (openMenus.some(m => m.el.contains(e.target))) { return; }
  // the button that opened the top menu toggles it itself
  closeMenus();
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', menuOutside, true);
  window.addEventListener('blur', () => closeMenus());
  window.addEventListener('resize', () => closeMenus());
}

// ---- the colour picker -------------------------------------------------------------------------------------------------------------

function dragOn(target, onMove, onEnd) {
  target.addEventListener('pointerdown', e => {
    if (e.button !== 0) { return; }
    e.preventDefault();
    target.setPointerCapture(e.pointerId);
    const rect = target.getBoundingClientRect();
    const at = ev => ({ x: M.clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1), y: M.clamp((ev.clientY - rect.top) / Math.max(1, rect.height), 0, 1), ev });
    onMove(at(e), true);
    const move = ev => onMove(at(ev), false);
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      onEnd?.();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  });
}

/**
 * The colour picker: a saturation/brightness area, hue and opacity sliders, the hex value, the opacity in %, the eyedropper (where
 * the browser has one) and swatches (the colours of the document). { color, opacity, onInput({ color, opacity }), onChange(…),
 * swatches: ['#…'], showOpacity }. onInput while dragging, onChange when a change is complete. Returns { el, set(color, opacity) }.
 */
export function colorPicker({ color = '#000000', opacity = 1, onInput, onChange, swatches = [], showOpacity = true }) {
  let hsv = M.hexToHsv(color);
  let hex = M.normalizeHex(color) ?? '#000000';
  let alpha = M.clamp(Number(opacity ?? 1), 0, 1);

  const svThumb = el('span', { class: 'mf-cp__thumb' });
  const sv = el('div', { class: 'mf-cp__sv', attrs: { role: 'slider', 'aria-label': t('Js.Editor.Colour.Shade'), tabindex: '0' } }, el('span', { class: 'mf-cp__sv-white' }), el('span', { class: 'mf-cp__sv-black' }), svThumb);
  const hueThumb = el('span', { class: 'mf-cp__knob' });
  const hue = el('div', { class: 'mf-cp__hue', attrs: { role: 'slider', 'aria-label': t('Js.Editor.Colour.Hue'), tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '360' } }, hueThumb);
  const alphaThumb = el('span', { class: 'mf-cp__knob' });
  const alphaBar = el('div', { class: 'mf-cp__alpha', attrs: { role: 'slider', 'aria-label': t('Js.Editor.Opacity'), tabindex: '0', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, el('span', { class: 'mf-cp__alpha-fill' }), alphaThumb);
  const hexInput = el('input', { class: 'mf-cp__hex', type: 'text', spellcheck: false, autocomplete: 'off', attrs: { 'aria-label': t('Js.Editor.Colour.Hex'), maxlength: '9' } });
  const alphaField = numberField({
    label: '', tip: t('Js.Editor.Opacity'), ariaLabel: t('Js.Editor.Opacity'), unit: '%', min: 0, max: 100, step: 1, digits: 0, value: alpha * 100, cls: 'mf-cp__alpha-in',
    onChange: (fn, { live }) => { alpha = M.clamp(fn(alpha * 100) / 100, 0, 1); draw(); fire(!live); },
    onLiveEnd: () => fire(true),
  });
  const dropper = typeof window !== 'undefined' && 'EyeDropper' in window
    ? iconButton({
      icon: 'pipette', label: t('Js.Editor.Colour.Pick'), cls: 'mf-cp__dropper',
      onClick: async () => {
        try {
          const result = await new window.EyeDropper().open();
          const picked = M.normalizeHex(result?.sRGBHex);
          if (picked) { setHex(picked); fire(true); }
        } catch { /* cancelled */ }
      },
    })
    : null;
  const swatchRow = swatches.length ? el('div', { class: 'mf-cp__swatches', attrs: { role: 'group', 'aria-label': t('Js.Editor.Colour.Document') } },
    swatches.slice(0, 18).map(c => el('button', {
      type: 'button', class: 'mf-cp__swatch', style: { '--swatch': c }, attrs: { 'aria-label': c, 'data-tip': c },
      on: { click: () => { setHex(c); fire(true); } },
    }))) : null;
  const root = el('div', { class: 'mf-cp' }, sv,
    el('div', { class: 'mf-cp__row' }, dropper, el('div', { class: 'mf-cp__bars' }, hue, showOpacity ? alphaBar : null)),
    el('div', { class: 'mf-cp__row mf-cp__values' }, el('span', { class: 'mf-cp__hex-wrap' }, el('span', { class: 'mf-cp__hash', text: '#' }), hexInput), showOpacity ? alphaField.el : null),
    swatchRow);

  function setHex(next) {
    hex = M.normalizeHex(next) ?? hex;
    hsv = M.hexToHsv(hex);
    draw();
  }

  function draw() {
    const pure = M.hsvToHex(hsv.h, 1, 1);
    sv.style.setProperty('--hue', pure);
    svThumb.style.setProperty('left', `${hsv.s * 100}%`);
    svThumb.style.setProperty('top', `${(1 - hsv.v) * 100}%`);
    svThumb.style.setProperty('--swatch', hex);
    hueThumb.style.setProperty('left', `${(hsv.h / 360) * 100}%`);
    hue.setAttribute('aria-valuenow', String(Math.round(hsv.h)));
    alphaBar.style.setProperty('--swatch', hex);
    alphaThumb.style.setProperty('left', `${alpha * 100}%`);
    alphaBar.setAttribute('aria-valuenow', String(Math.round(alpha * 100)));
    if (document.activeElement !== hexInput) { hexInput.value = hex.slice(1).toUpperCase(); }
    alphaField.set(alpha * 100);
  }

  const fire = done => { (done ? onChange : onInput)?.({ color: hex, opacity: M.round(alpha, 3) }); };

  dragOn(sv, p => { hsv = { ...hsv, s: p.x, v: 1 - p.y }; hex = M.hsvToHex(hsv); draw(); fire(false); }, () => fire(true));
  dragOn(hue, p => { hsv = { ...hsv, h: p.x * 360 }; hex = M.hsvToHex(hsv); draw(); fire(false); }, () => fire(true));
  dragOn(alphaBar, p => { alpha = M.round(p.x, 2); draw(); fire(false); }, () => fire(true));
  const keyStep = (target, fn) => target.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!d) { return; }
    e.preventDefault();
    e.stopPropagation();
    fn(d * (e.shiftKey ? 10 : 1), e.key);
    draw();
    fire(true);
  });
  keyStep(sv, (d, key) => {
    if (key === 'ArrowLeft' || key === 'ArrowRight') { hsv.s = M.clamp(hsv.s + d / 100, 0, 1); } else { hsv.v = M.clamp(hsv.v + d / 100, 0, 1); }
    hex = M.hsvToHex(hsv);
  });
  keyStep(hue, d => { hsv.h = (hsv.h + d + 360) % 360; hex = M.hsvToHex(hsv); });
  keyStep(alphaBar, d => { alpha = M.clamp(alpha + d / 100, 0, 1); });
  const takeHex = () => {
    const v = M.normalizeHex(hexInput.value);
    if (v && v !== hex) { setHex(v); fire(true); } else { hexInput.value = hex.slice(1).toUpperCase(); }
  };
  hexInput.addEventListener('focus', () => requestAnimationFrame(() => hexInput.select()));
  hexInput.addEventListener('blur', takeHex);
  hexInput.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); takeHex(); hexInput.select(); } });

  draw();
  return {
    el: root,
    set(c, o = alpha) { hex = M.normalizeHex(c) ?? hex; const next = M.hexToHsv(hex); if (next.s > 0 && next.v > 0) { hsv = next; } else { hsv = { ...next, h: hsv.h }; } alpha = M.clamp(Number(o ?? 1), 0, 1); draw(); },
  };
}

// ---- the paint editor --------------------------------------------------------------------------------------------------------------

const TYPE_OPTIONS = () => [
  { value: 'solid', label: t('Js.Editor.Paint.Solid'), icon: 'square' },
  { value: 'linear', label: t('Js.Editor.Paint.Linear'), icon: 'blend' },
  { value: 'radial', label: t('Js.Editor.Paint.Radial'), icon: 'circle' },
  { value: 'image', label: t('Js.Editor.Paint.Image'), icon: 'image' },
];

export const SCALE_MODE_LABELS = () => ({
  fill: t('Js.Editor.Scale.Fill'), fit: t('Js.Editor.Scale.Fit'), tile: t('Js.Editor.Scale.Tile'), stretch: t('Js.Editor.Scale.Stretch'),
});

/** The colour that interpolates a gradient at a position (adding a stop). */
function stopAt(paint, pos) {
  const stops = M.sortedStops(paint);
  if (!stops.length) { return { pos, color: '#000000', opacity: 1 }; }
  if (pos <= stops[0].pos) { return { ...stops[0], pos }; }
  if (pos >= stops.at(-1).pos) { return { ...stops.at(-1), pos }; }
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (pos >= a.pos && pos <= b.pos) {
      const f = b.pos === a.pos ? 0 : (pos - a.pos) / (b.pos - a.pos);
      return { pos, color: M.mixHex(a.color, b.color, f), opacity: M.round(a.opacity + (b.opacity - a.opacity) * f, 3) };
    }
  }
  return { ...stops[0], pos };
}

/** A short text for a paint in a list row: "#FF0000", "Linear", "Image". */
export function paintLabel(paint) {
  if (!paint) { return ''; }
  if (paint.type === 'solid') { return (M.normalizeHex(paint.color) ?? '#000000').slice(1).toUpperCase(); }
  return { linear: t('Js.Editor.Paint.Linear'), radial: t('Js.Editor.Paint.Radial'), image: t('Js.Editor.Paint.Image') }[paint.type] ?? '';
}

/** A swatch element for a paint (a chessboard under transparent colours, the gradient itself, a picture). */
export function paintSwatchEl(paint, { imageUrl = null, cls = '' } = {}) {
  const sw = el('span', { class: ['mf-psw', cls] }, el('span', { class: 'mf-psw__paint' }));
  updateSwatch(sw, paint, { imageUrl });
  return sw;
}

/** Draws a paint into a swatch made by paintSwatchEl. */
export function updateSwatch(sw, paint, { imageUrl = null } = {}) {
  const inner = sw.firstChild;
  if (!paint || paint === MIXED) {
    inner.style.removeProperty('background');
    sw.classList.add('is-mixed');
    return;
  }
  sw.classList.remove('is-mixed');
  const css = paint.type === 'image'
    ? (paint.imageId != null ? M.paintCss({ ...paint, visible: true, scaleMode: 'fill' }, { imageUrl }) : '#c8c8c8')
    : M.paintCss({ ...paint, visible: true, angle: paint.type === 'linear' ? 90 : paint.angle });
  inner.style.setProperty('background', css ?? 'transparent');
}

/**
 * The paint editor: type (solid, linear, radial, image), the colour picker, gradient stops (click the bar to add, drag to move, Delete
 * removes), the angle, images of the file (choose, upload) with the scale mode. { paint, onInput(paint), onChange(paint), images:
 * { list() → Promise<[{ id, name, width, height }]>, upload(file) → Promise<{ id }>, url(id) }, swatches, allowImage }.
 * Returns { el, set(paint) }.
 */
export function paintEditor({ paint, onInput, onChange, images = null, swatches = [], allowImage = true, allowGradient = true }) {
  let p = M.clone(paint ?? M.solid('#000000'));
  let selectedStop = 0;
  const root = el('div', { class: 'mf-pe' });
  const options = TYPE_OPTIONS().filter(o => (allowImage || o.value !== 'image') && (allowGradient || (o.value !== 'linear' && o.value !== 'radial')));
  const types = segmented({
    options, value: p.type, cls: 'mf-pe__types',
    onChange: type => {
      if (type === p.type) { return; }
      p = M.newPaint(type, p);
      selectedStop = 0;
      build();
      emit(true);
    },
  });
  const body = el('div', { class: 'mf-pe__body' });
  if (options.length > 1) { root.append(types.el); }
  root.append(body);

  const emit = done => { (done ? onChange : onInput)?.(M.clone(p)); };

  function build() {
    clear(body);
    types.set(p.type);
    if (p.type === 'solid') { buildSolid(); } else if (p.type === 'image') { buildImage(); } else { buildGradient(); }
  }

  function buildSolid() {
    const picker = colorPicker({
      color: p.color, opacity: p.opacity ?? 1, swatches,
      onInput: c => { p.color = c.color; p.opacity = c.opacity; emit(false); },
      onChange: c => { p.color = c.color; p.opacity = c.opacity; emit(true); },
    });
    body.append(picker.el);
  }

  function buildGradient() {
    const bar = el('div', { class: 'mf-grad', attrs: { 'aria-label': t('Js.Editor.Gradient.Bar'), title: t('Js.Editor.Gradient.AddHint') } }, el('span', { class: 'mf-grad__fill' }));
    const stopsLayer = el('div', { class: 'mf-grad__stops' });
    bar.append(stopsLayer);
    const pickerHost = el('div', { class: 'mf-pe__stop-picker' });
    let picker = null;
    const drawBar = () => {
      bar.firstChild.style.setProperty('background', M.paintCss({ ...p, type: 'linear', angle: 90, opacity: 1, visible: true }));
      clear(stopsLayer);
      p.stops.forEach((s, i) => {
        const b = el('button', {
          type: 'button', class: ['mf-grad__stop', i === selectedStop ? 'is-selected' : ''],
          style: { left: `${M.clamp(s.pos, 0, 1) * 100}%`, '--swatch': M.rgba(s.color, s.opacity) },
          attrs: { 'aria-label': t('Js.Editor.Gradient.Stop', Math.round(s.pos * 100)), 'aria-pressed': i === selectedStop ? 'true' : 'false' },
        });
        b.addEventListener('pointerdown', e => {
          e.stopPropagation();
          e.preventDefault();
          selectedStop = i;
          b.setPointerCapture(e.pointerId);
          const rect = bar.getBoundingClientRect();
          let moved = false;
          const move = ev => {
            moved = true;
            const pos = M.round(M.clamp((ev.clientX - rect.left) / rect.width, 0, 1), 3);
            const away = Math.abs(ev.clientY - (rect.top + rect.height / 2)) > 60 && p.stops.length > 2;
            b.classList.toggle('is-removing', away);
            p.stops[i].pos = pos;
            b.style.setProperty('left', `${pos * 100}%`);
            bar.firstChild.style.setProperty('background', M.paintCss({ ...p, type: 'linear', angle: 90, opacity: 1, visible: true }));
            emit(false);
          };
          const up = ev => {
            b.removeEventListener('pointermove', move);
            b.removeEventListener('pointerup', up);
            b.removeEventListener('pointercancel', up);
            const away = Math.abs(ev.clientY - (rect.top + rect.height / 2)) > 60 && p.stops.length > 2;
            if (away) { p.stops.splice(i, 1); selectedStop = 0; }
            drawBar();
            drawPicker();
            if (moved) { emit(true); }
            stopsLayer.querySelectorAll('.mf-grad__stop')[selectedStop]?.focus({ preventScroll: true });
          };
          b.addEventListener('pointermove', move);
          b.addEventListener('pointerup', up);
          b.addEventListener('pointercancel', up);
          for (const other of stopsLayer.children) { other.classList.toggle('is-selected', other === b); other.setAttribute('aria-pressed', other === b ? 'true' : 'false'); }
          drawPicker();
        });
        b.addEventListener('keydown', e => {
          e.stopPropagation();
          if ((e.key === 'Delete' || e.key === 'Backspace') && p.stops.length > 2) {
            e.preventDefault();
            p.stops.splice(i, 1);
            selectedStop = Math.max(0, i - 1);
            drawBar(); drawPicker(); emit(true);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            p.stops[i].pos = M.round(M.clamp(p.stops[i].pos + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 0.1 : 0.01), 0, 1), 3);
            drawBar(); emit(true);
            stopsLayer.children[i]?.focus();
          }
        });
        stopsLayer.append(b);
      });
    };
    bar.addEventListener('pointerdown', e => {
      if (e.target.closest('.mf-grad__stop') || p.stops.length >= M.LIMITS.stops) { return; }
      const rect = bar.getBoundingClientRect();
      const pos = M.round(M.clamp((e.clientX - rect.left) / rect.width, 0, 1), 3);
      p.stops.push(stopAt(p, pos));
      selectedStop = p.stops.length - 1;
      drawBar(); drawPicker(); emit(true);
    });
    const drawPicker = () => {
      const s = p.stops[selectedStop] ?? p.stops[0];
      if (!s) { return; }
      if (!picker) {
        picker = colorPicker({
          color: s.color, opacity: s.opacity, swatches,
          onInput: c => { const st = p.stops[selectedStop]; if (st) { st.color = c.color; st.opacity = c.opacity; drawBarOnly(); emit(false); } },
          onChange: c => { const st = p.stops[selectedStop]; if (st) { st.color = c.color; st.opacity = c.opacity; drawBar(); emit(true); } },
        });
        pickerHost.append(picker.el);
      } else {
        picker.set(s.color, s.opacity);
      }
    };
    const drawBarOnly = () => {
      bar.firstChild.style.setProperty('background', M.paintCss({ ...p, type: 'linear', angle: 90, opacity: 1, visible: true }));
      const s = p.stops[selectedStop];
      stopsLayer.children[selectedStop]?.style.setProperty('--swatch', M.rgba(s.color, s.opacity));
    };
    const angle = p.type === 'linear' ? numberField({
      icon: 'rotate', tip: t('Js.Editor.Gradient.Angle'), unit: '°', min: 0, max: 360, step: 1, digits: 1, value: p.angle ?? 180,
      onChange: (fn, { live }) => { p.angle = M.round(((fn(p.angle ?? 180) % 360) + 360) % 360, 2); emit(!live); },
      onLiveEnd: () => emit(true),
    }) : null;
    const flip = iconButton({
      icon: 'flip-horizontal', label: t('Js.Editor.Gradient.Flip'),
      onClick: () => { p.stops = p.stops.map(s => ({ ...s, pos: M.round(1 - s.pos, 3) })); drawBar(); drawPicker(); emit(true); },
    });
    const turn = p.type === 'linear' ? iconButton({
      icon: 'rotate', label: t('Js.Editor.Gradient.Rotate'),
      onClick: () => { p.angle = ((p.angle ?? 180) + 90) % 360; angle.set(p.angle); emit(true); },
    }) : null;
    const opacity = numberField({
      icon: 'droplet', tip: t('Js.Editor.Opacity'), unit: '%', min: 0, max: 100, step: 1, digits: 0, value: (p.opacity ?? 1) * 100,
      onChange: (fn, { live }) => { p.opacity = M.round(M.clamp(fn((p.opacity ?? 1) * 100) / 100, 0, 1), 3); emit(!live); },
      onLiveEnd: () => emit(true),
    });
    body.append(el('div', { class: 'mf-pe__grad' }, bar, el('div', { class: 'mf-pe__row' }, angle?.el, turn, flip, opacity.el)), pickerHost);
    drawBar();
    drawPicker();
  }

  function buildImage() {
    const preview = el('div', { class: 'mf-pe__image' });
    const drawPreview = () => {
      clear(preview);
      if (p.imageId != null && images?.url) {
        const img = el('img', { src: images.url(p.imageId), alt: '', loading: 'lazy', class: `mf-pe__img mf-pe__img--${p.scaleMode ?? 'fill'}` });
        preview.append(img);
      } else {
        preview.append(el('span', { class: 'mf-pe__noimage' }, icon('image'), el('span', { text: t('Js.Editor.Image.None') })));
      }
    };
    const mode = selectField({
      tip: t('Js.Editor.Image.ScaleMode'), icon: 'scaling',
      options: Object.entries(SCALE_MODE_LABELS()).map(([value, label]) => ({ value, label })), value: p.scaleMode ?? 'fill',
      onChange: v => { p.scaleMode = v; drawPreview(); emit(true); },
    });
    const opacity = numberField({
      icon: 'droplet', tip: t('Js.Editor.Opacity'), unit: '%', min: 0, max: 100, step: 1, digits: 0, value: (p.opacity ?? 1) * 100,
      onChange: (fn, { live }) => { p.opacity = M.round(M.clamp(fn((p.opacity ?? 1) * 100) / 100, 0, 1), 3); emit(!live); },
      onLiveEnd: () => emit(true),
    });
    const grid = el('div', { class: 'mf-pe__images', attrs: { role: 'listbox', 'aria-label': t('Js.Editor.Image.OfFile') } });
    const file = el('input', { type: 'file', hidden: true, attrs: { accept: 'image/png,image/jpeg,image/webp,image/gif' } });
    const upload = el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm mf-pe__upload', on: { click: () => file.click() } }, icon('upload'), el('span', { text: t('Js.Editor.Image.Upload') }));
    const status = el('p', { class: 'mf-pe__status', attrs: { role: 'status' } });
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f || !images?.upload) { return; }
      status.textContent = t('Js.Editor.Image.Uploading');
      upload.disabled = true;
      try {
        const res = await images.upload(f);
        if (res?.id != null) {
          p.imageId = res.id;
          drawPreview();
          await fillGrid();
          emit(true);
          status.textContent = '';
        }
      } catch (err) {
        status.textContent = err?.message || t('Js.Editor.Image.Failed');
      } finally {
        upload.disabled = false;
      }
    });
    const fillGrid = async () => {
      clear(grid);
      let list = [];
      try { list = (await images?.list?.()) ?? []; } catch { list = []; }
      if (!list.length) { grid.append(el('p', { class: 'mf-pe__empty', text: t('Js.Editor.Image.Empty') })); return; }
      for (const img of list) {
        const b = el('button', {
          type: 'button', class: ['mf-pe__thumb', img.id === p.imageId ? 'is-selected' : ''],
          attrs: { role: 'option', 'aria-selected': img.id === p.imageId ? 'true' : 'false', 'aria-label': img.name || String(img.id), 'data-tip': img.name || null },
          on: {
            click: () => {
              p.imageId = img.id;
              for (const o of grid.children) { o.classList.toggle('is-selected', o === b); o.setAttribute('aria-selected', o === b ? 'true' : 'false'); }
              drawPreview();
              emit(true);
            },
          },
        }, el('img', { src: images.url(img.id), alt: '', loading: 'lazy' }));
        grid.append(b);
      }
    };
    drawPreview();
    body.append(preview, el('div', { class: 'mf-pe__row' }, mode.el, opacity.el), el('div', { class: 'mf-pe__label', text: t('Js.Editor.Image.OfFile') }), grid, el('div', { class: 'mf-pe__row' }, upload, file), status);
    fillGrid();
  }

  build();
  return { el: root, set(next) { p = M.clone(next); build(); } };
}

/** The solid colours a document uses most (swatches of the colour picker). */
export function documentColours(doc, max = 18) {
  const count = new Map();
  const add = c => { const h = M.normalizeHex(c); if (h) { count.set(h, (count.get(h) ?? 0) + 1); } };
  for (const s of doc?.styles?.colors ?? []) { if (s.paint?.type === 'solid') { add(s.paint.color); count.set(M.normalizeHex(s.paint.color), 1e6); } }
  M.walk(doc, node => {
    for (const p of [...(node.fills ?? []), ...(node.strokes ?? [])]) { if (p?.type === 'solid') { add(p.color); } }
  });
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([c]) => c);
}

// ---- small helpers for dialogs and messages ----------------------------------------------------------------------------------------

/** A message of the toolkit at the bottom (tone: success | info | warning | danger). */
export function toast(message, tone = 'success') {
  window.MatUi?.toast?.(message, { tone });
}

/** A question in a dialog of the toolkit; resolves true for OK. */
export async function confirm(message, opts = {}) {
  if (window.MatUi?.confirm) { return window.MatUi.confirm(message, opts); }
  return window.confirm(message);
}

/** A text asked in a dialog of the toolkit (null = cancelled). */
export async function prompt(message, value = '', opts = {}) {
  if (window.MatUi?.prompt) { return window.MatUi.prompt(message, { value, ...opts }); }
  return window.prompt(message, value);
}
