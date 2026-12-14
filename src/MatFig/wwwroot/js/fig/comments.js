// Comments (docs/EDITOR.md "comments.js"): numbered pins with the author's initials on the canvas (on a top-level frame, or on the
// page), the composer of a new thread at a point, the thread panel (filter open/resolved/all, replies, resolve/reopen, delete) and the
// talk with the server: the owner through /live/files/{id}/comments, a guest of the link through /s/{token}/comments (with a name kept
// in this browser). Threads are numbered by their age (the oldest is 1); the list refreshes itself every 30 s while it is shown.
//
//   const comments = createComments({ panel, source: { token }, antiforgery, canComment: true, doc, pageId });
//   comments.attach(pinLayer, { toLocal: (x, y) => vp.docToLocal(x, y) });   // pins over the canvas
//   vp.on('view', () => comments.layout());
//   canvas click in comment mode → comments.compose({ x, y })                 // page coordinates
import * as M from './model.js';
import { t, language } from './texts.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const NAME_KEY = 'matfig:guest-name';
const NAME_MAX = 80;
const TEXT_MAX = 5000;
const REFRESH_MS = 30000;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) { continue; }
    if (k === 'text') { node.textContent = String(v); } else { node.setAttribute(k, v === true ? '' : String(v)); }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) { continue; }
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'mat-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#mat-i-${name}`);
  svg.append(use);
  return svg;
}

/** "Ada Lovelace" → "AL" (the first letters of the first two words). */
export function initials(name) {
  // a word counts from its first letter or digit: "Clara (Lumio Bank)" → CL, not C(
  const words = String(name ?? '').trim().split(/\s+/).map(w => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  const letters = words.slice(0, 2).map(w => [...w][0]?.toUpperCase() ?? '').join('');
  return letters || '?';
}

/** A stable hue for an author name (the colour of the avatar). */
export function authorHue(name) {
  let h = 0;
  for (const ch of String(name ?? '')) { h = (h * 31 + ch.codePointAt(0)) % 360; }
  return h;
}

/** "5 min. ago" / "vor 5 Min." in the language of the page. */
export function timeAgo(date, now = Date.now()) {
  const then = new Date(date).getTime();
  if (!Number.isFinite(then)) { return ''; }
  const seconds = Math.round((then - now) / 1000);
  const abs = Math.abs(seconds);
  let rtf;
  try { rtf = new Intl.RelativeTimeFormat(language(), { numeric: 'auto', style: 'short' }); } catch { return new Date(then).toLocaleString(); }
  if (abs < 45) { return rtf.format(0, 'second'); }
  if (abs < 3600) { return rtf.format(Math.round(seconds / 60), 'minute'); }
  if (abs < 86400) { return rtf.format(Math.round(seconds / 3600), 'hour'); }
  if (abs < 86400 * 7) { return rtf.format(Math.round(seconds / 86400), 'day'); }
  try { return new Date(then).toLocaleDateString(language(), { day: 'numeric', month: 'short', year: abs > 86400 * 300 ? 'numeric' : undefined }); } catch { return new Date(then).toLocaleDateString(); }
}

/** The top-level frame of a page under a page point (the top-most one), or null. */
export function frameAt(page, x, y) {
  const frames = M.topLevelFrames(page).filter(f => f.visible !== false);
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    const box = M.rotatedBounds(f);
    if (M.boxContainsPoint(box, x, y)) { return f; }
  }
  return null;
}

/** Where a comment sits on the page: its frame's position plus its offset (a comment of a frame that is gone stays where it was). */
export function pinPoint(doc, comment) {
  const page = M.findPage(doc, comment.pageId);
  if (!page) { return null; }
  if (comment.nodeId) {
    const frame = (page.children ?? []).find(n => n.id === comment.nodeId && n.type === 'frame');
    if (frame) { return { x: (Number(frame.x) || 0) + Number(comment.x), y: (Number(frame.y) || 0) + Number(comment.y) }; }
  }
  return { x: Number(comment.x) || 0, y: Number(comment.y) || 0 };
}

/** Numbers for threads: the oldest root is 1 (Map id → number). */
export function numberThreads(threads) {
  const map = new Map();
  [...threads].sort((a, b) => a.id - b.id).forEach((c, i) => map.set(c.id, i + 1));
  return map;
}

function readName() {
  try { return (localStorage.getItem(NAME_KEY) ?? '').slice(0, NAME_MAX); } catch { return ''; }
}

function writeName(name) {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* private mode */ }
}

function avatar(name, cls = '') {
  const a = el('span', { class: `mf-comments-avatar${cls ? ` ${cls}` : ''}`, 'aria-hidden': 'true', text: initials(name) });
  a.style.setProperty('--mf-hue', String(authorHue(name)));
  return a;
}

/**
 * The comments of a file. Options: panel (the element for the thread list), source ({ fileId } for the owner, { token } for a guest),
 * antiforgery (the token for the header), canComment (write; default true), me ({ name } of the owner; a guest gives a name once),
 * doc, pageId, onPage(pageId) (a thread of another page was opened), onFocus(thread, point) (show it on the canvas), onChange(threads),
 * fetch (tests). Returns { attach(layer, { toLocal }), layout(), setDoc(doc), setPage(pageId), compose(point), open(id), close(),
 * refresh(), setFilter(f), threads, openCount, destroy() }.
 */
export function createComments(opts) {
  const fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const guest = !!opts.source?.token;
  const base = guest ? `/s/${encodeURIComponent(opts.source.token)}/comments` : `/live/files/${encodeURIComponent(opts.source?.fileId)}/comments`;
  const mineKey = guest ? `matfig:guest-comments:${opts.source.token}` : null;
  let doc = opts.doc;
  let pageId = opts.pageId ?? doc?.pages?.[0]?.id ?? null;
  let threads = [];
  let numbers = new Map();
  let filter = 'open';
  let openId = null;
  let layer = null;
  let toLocal = null;
  let composer = null;              // { element, point, frameId, x, y }
  let timer = 0;
  let destroyed = false;
  let loaded = false;
  let failed = false;

  const mine = new Set((() => { try { return JSON.parse(localStorage.getItem(mineKey) ?? '[]'); } catch { return []; } })());
  const remember = id => {
    if (!mineKey) { return; }
    mine.add(id);
    try { localStorage.setItem(mineKey, JSON.stringify([...mine].slice(-500))); } catch { /* private mode */ }
  };
  const isMine = c => c.mine || mine.has(c.id);

  // ---- the panel ----
  const root = el('div', { class: 'mf-comments' });
  const head = el('div', { class: 'mf-comments-head' });
  const titleEl = el('h2', { class: 'mf-comments-head__title' }, icon('message-circle'), el('span', { text: t('Js.Comments.Title') }));
  const countEl = el('span', { class: 'mf-comments-head__count' });
  titleEl.append(countEl);
  const filters = el('div', { class: 'mat-seg mf-comments-filter', role: 'group', 'aria-label': t('Js.Comments.Filter') });
  for (const [value, key] of [['open', 'Js.Comments.Open'], ['resolved', 'Js.Comments.Resolved'], ['all', 'Js.Comments.All']]) {
    const b = el('button', { type: 'button', class: 'mat-seg__btn', 'data-filter': value, 'aria-pressed': String(value === filter), text: t(key) });
    b.addEventListener('click', () => setFilter(value));
    filters.append(b);
  }
  head.append(titleEl, filters);
  const listEl = el('div', { class: 'mf-comments-list', role: 'list' });
  const detailEl = el('div', { class: 'mf-comments-detail', hidden: true });
  const foot = el('div', { class: 'mf-comments-foot' });
  root.append(head, listEl, detailEl, foot);
  opts.panel?.replaceChildren(root);

  // ---- the server ----
  async function request(url, init = {}) {
    const headers = { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) };
    if (init.method && init.method !== 'GET' && opts.antiforgery) { headers.RequestVerificationToken = opts.antiforgery; }
    const res = await fetchImpl(url, { credentials: 'same-origin', ...init, headers });
    let body = null;
    try { body = res.status === 204 ? null : await res.json(); } catch { body = null; }
    return { ok: res.ok, status: res.status, body };
  }

  function errorText(res) {
    if (res.status === 429) { return t('Js.Comments.TooFast'); }
    if (res.status === 404) { return guest ? t('Js.Comments.LinkGone') : t('Js.Comments.Gone'); }
    if (res.status === 0 || res.status >= 500) { return t('Js.Comments.Failed'); }
    return res.body?.error || t('Js.Comments.Failed');
  }

  async function refresh() {
    try {
      const res = await request(base);
      if (!res.ok) { failed = true; render(); return; }
      threads = Array.isArray(res.body?.comments) ? res.body.comments : [];
      numbers = numberThreads(threads);
      loaded = true;
      failed = false;
    } catch {
      failed = true;
    }
    if (!destroyed) {
      render();
      opts.onChange?.(threads);
    }
  }

  function schedule() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (destroyed) { clearInterval(timer); return; }
      if (document.visibilityState === 'visible' && root.isConnected && !root.closest('[hidden]') && !composer && !detailEl.querySelector('textarea:focus')) { refresh(); }
    }, REFRESH_MS);
  }

  // ---- rendering ----
  const visible = c => (filter === 'all' || (filter === 'open' ? !c.resolvedDate : !!c.resolvedDate));
  const pageName = id => M.findPage(doc, id)?.name ?? '';

  function render() {
    renderList();
    renderDetail();
    renderFoot();
    renderPins();
    const open = threads.filter(c => !c.resolvedDate).length;
    countEl.textContent = open ? String(open) : '';
    countEl.hidden = !open;
  }

  function renderList() {
    listEl.replaceChildren();
    if (!loaded && !failed) { listEl.append(el('p', { class: 'mf-comments-empty', text: t('Js.Comments.Loading') })); return; }
    if (failed && !loaded) { listEl.append(el('p', { class: 'mf-comments-empty mf-comments-empty--error', text: t('Js.Comments.LoadFailed') })); return; }
    const shown = threads.filter(visible);
    // the threads of the page in view first, then the others (newest first in each)
    shown.sort((a, b) => (a.pageId === pageId ? 0 : 1) - (b.pageId === pageId ? 0 : 1) || b.id - a.id);
    if (!shown.length) {
      listEl.append(el('div', { class: 'mf-comments-empty' }, icon('message-circle'),
        el('p', { text: filter === 'resolved' ? t('Js.Comments.NoneResolved') : t('Js.Comments.None') }),
        opts.canComment !== false ? el('p', { class: 'mf-comments-empty__hint', text: t('Js.Comments.HowTo') }) : null));
      return;
    }
    for (const c of shown) { listEl.append(threadItem(c)); }
  }

  function threadItem(c) {
    const n = numbers.get(c.id);
    const item = el('button', { type: 'button', class: `mf-comments-item${c.resolvedDate ? ' is-resolved' : ''}${c.id === openId ? ' is-active' : ''}`, role: 'listitem', 'data-id': c.id });
    const meta = el('div', { class: 'mf-comments-item__meta' },
      el('span', { class: 'mf-comments-item__author', text: c.author || t('Js.Comments.Someone') }),
      isMine(c) && guest ? el('span', { class: 'mf-comments-item__you', text: t('Js.Comments.You') }) : null,
      el('time', { class: 'mf-comments-item__time', datetime: c.createDate, title: new Date(c.createDate).toLocaleString(language()), text: timeAgo(c.createDate) }));
    const body = el('div', { class: 'mf-comments-item__body' }, meta, el('p', { class: 'mf-comments-item__text', text: c.text }));
    const extra = el('div', { class: 'mf-comments-item__extra' });
    if (c.replies?.length) { extra.append(el('span', {}, icon('reply'), el('span', { text: c.replies.length === 1 ? t('Js.Comments.OneReply') : t('Js.Comments.Replies', c.replies.length) }))); }
    if (c.pageId !== pageId) { extra.append(el('span', {}, icon('file'), el('span', { text: pageName(c.pageId) }))); }
    if (c.resolvedDate) { extra.append(el('span', { class: 'mf-comments-item__resolved' }, icon('check-circle'), el('span', { text: t('Js.Comments.IsResolved') }))); }
    if (extra.children.length) { body.append(extra); }
    item.append(el('span', { class: 'mf-comments-item__pin' }, avatar(c.author), el('span', { class: 'mf-comments-item__num', text: String(n ?? '') })), body);
    item.addEventListener('click', () => open(c.id));
    return item;
  }

  function commentBlock(c, isRoot) {
    const block = el('article', { class: `mf-comments-entry${isRoot ? ' mf-comments-entry--root' : ''}` });
    const headRow = el('header', { class: 'mf-comments-entry__head' }, avatar(c.author),
      el('div', { class: 'mf-comments-entry__who' },
        el('span', { class: 'mf-comments-entry__author', text: c.author || t('Js.Comments.Someone') }),
        el('time', { class: 'mf-comments-entry__time', datetime: c.createDate, title: new Date(c.createDate).toLocaleString(language()), text: timeAgo(c.createDate) })));
    if (isMine(c) && guest) { headRow.append(el('span', { class: 'mf-comments-item__you', text: t('Js.Comments.You') })); }
    if (c.isGuest && !guest) { headRow.append(el('span', { class: 'mat-pill mat-pill--plain mf-comments-guest', text: t('Js.Comments.Guest') })); }
    if (c.canDelete) {
      const del = el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm mat-btn--icon mf-comments-entry__delete', 'aria-label': t('Js.Comments.Delete'), 'data-tip': t('Js.Comments.Delete'), 'data-tip-align': 'end' }, icon('trash'));
      del.addEventListener('click', () => remove(c, isRoot));
      headRow.append(del);
    }
    block.append(headRow, el('p', { class: 'mf-comments-entry__text', text: c.text }));
    return block;
  }

  function renderDetail() {
    const c = threads.find(x => x.id === openId);
    if (!c) {
      detailEl.hidden = true;
      listEl.hidden = false;
      head.hidden = false;
      detailEl.replaceChildren();
      if (openId != null) { openId = null; }
      return;
    }
    const keepDraft = detailEl.querySelector('textarea')?.value ?? '';
    detailEl.hidden = false;
    listEl.hidden = true;
    head.hidden = true;
    const backBtn = el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm mf-comments-detail__back', 'aria-label': t('Js.Comments.AllThreads') }, icon('chevron-left'), el('span', { class: 'mf-comments-detail__back-label', text: t('Js.Comments.AllThreads') }));
    backBtn.addEventListener('click', () => close());
    const top = el('div', { class: 'mf-comments-detail__bar' }, backBtn,
      el('span', { class: 'mf-comments-detail__num', text: `#${numbers.get(c.id) ?? ''}` }));
    if (c.canResolve) {
      const resolveBtn = el('button', { type: 'button', class: `mat-btn mat-btn--sm ${c.resolvedDate ? 'mat-btn--secondary' : 'mat-btn--primary'}` },
        icon(c.resolvedDate ? 'rotate-ccw' : 'check'), el('span', { text: c.resolvedDate ? t('Js.Comments.Reopen') : t('Js.Comments.Resolve') }));
      resolveBtn.addEventListener('click', () => resolve(c, !c.resolvedDate, resolveBtn));
      top.append(resolveBtn);
    }
    const where = el('p', { class: 'mf-comments-detail__where' });
    const frame = c.nodeId ? M.findPage(doc, c.pageId)?.children?.find(n => n.id === c.nodeId) : null;
    where.append(icon(frame ? 'frame' : 'file'), el('span', { text: frame ? `${pageName(c.pageId)} › ${frame.name}` : pageName(c.pageId) }));
    if (c.resolvedDate) { where.append(el('span', { class: 'mf-comments-item__resolved' }, icon('check-circle'), el('span', { text: t('Js.Comments.IsResolved') }))); }
    const thread = el('div', { class: 'mf-comments-thread' }, commentBlock(c, true), ...(c.replies ?? []).map(r => commentBlock(r, false)));
    detailEl.replaceChildren(top, where, thread);
    if (opts.canComment !== false) {
      const form = replyForm(c);
      detailEl.append(form);
      if (keepDraft) { form.querySelector('textarea').value = keepDraft; }
    }
  }

  function nameField() {
    const input = el('input', { class: 'mat-input mf-comments-name', type: 'text', maxlength: String(NAME_MAX), autocomplete: 'name', required: true, placeholder: t('Js.Comments.NamePlaceholder'), 'aria-label': t('Js.Comments.Name') });
    input.value = readName();
    return input;
  }

  /** The fields of a new comment: [name field (a guest without a name)], text, the buttons, an error line. */
  function fields({ placeholder, submitText, onSubmit, onCancel, autofocus }) {
    const form = el('form', { class: 'mf-comments-form', novalidate: true });
    const needName = guest && !readName();
    const name = needName ? nameField() : null;
    const area = el('textarea', { class: 'mat-textarea mf-comments-text', rows: '3', maxlength: String(TEXT_MAX), placeholder, 'aria-label': placeholder, required: true });
    const error = el('p', { class: 'mf-comments-error', role: 'alert', hidden: true });
    const submit = el('button', { type: 'submit', class: 'mat-btn mat-btn--primary mat-btn--sm' }, icon('arrow-up'), el('span', { text: submitText }));
    const row = el('div', { class: 'mf-comments-form__row' });
    if (onCancel) {
      const cancel = el('button', { type: 'button', class: 'mat-btn mat-btn--ghost mat-btn--sm', text: t('Js.Comments.Cancel') });
      cancel.addEventListener('click', onCancel);
      row.append(cancel);
    }
    row.append(submit);
    if (name) { form.append(name); }
    form.append(area, error, row);
    const fail = text => { error.textContent = text; error.hidden = !text; };
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const text = area.value.trim();
      const guestName = guest ? (name ? name.value.trim() : readName()) : null;
      if (guest && !guestName) { fail(t('Js.Comments.NameRequired')); name?.focus(); return; }
      if (!text) { fail(t('Js.Comments.TextRequired')); area.focus(); return; }
      fail('');
      submit.disabled = true;
      form.classList.add('is-busy');
      // the name a guest typed is kept at once: the forms drawn after the answer no longer ask for it
      if (guest && guestName && guestName !== readName()) { writeName(guestName); }
      try {
        const res = await onSubmit({ text, name: guestName });
        if (res.ok) {
          area.value = '';
          renderFoot();
        } else {
          fail(errorText(res));
          if (res.body?.field === 'name') { name?.focus(); }
        }
      } catch {
        fail(t('Js.Comments.Failed'));
      } finally {
        submit.disabled = false;
        form.classList.remove('is-busy');
      }
    });
    area.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); }
      // Esc cancels a new comment; in a reply it hands the keys back to the page
      if (e.key === 'Escape') { e.preventDefault(); if (onCancel) { onCancel(); } else { area.blur(); } }
    });
    if (autofocus) { requestAnimationFrame(() => (name && !name.value ? name : area).focus({ preventScroll: true })); }
    return form;
  }

  function replyForm(c) {
    return fields({
      placeholder: t('Js.Comments.ReplyPlaceholder'),
      submitText: t('Js.Comments.Reply'),
      onSubmit: async ({ text, name }) => {
        const res = await request(base, { method: 'POST', body: JSON.stringify({ name, pageId: c.pageId, nodeId: c.nodeId, x: c.x, y: c.y, text, parentId: c.id }) });
        if (res.ok && res.body) {
          remember(res.body.id);
          const thread = threads.find(x => x.id === c.id);
          if (thread) { thread.replies = [...(thread.replies ?? []), res.body]; }
          // the reply is sent: the form drawn again must not take it over as a draft
          for (const area of detailEl.querySelectorAll('textarea')) { area.value = ''; }
          render();
          opts.onChange?.(threads);
        }
        return res;
      },
    });
  }

  function renderFoot() {
    foot.replaceChildren();
    if (opts.canComment === false) { return; }
    // the empty list says it already in its middle
    if (listEl.hidden || !listEl.querySelector('.mf-comments-empty__hint')) {
      foot.append(el('p', { class: 'mf-comments-foot__hint' }, icon('message-circle-plus'), el('span', { text: t('Js.Comments.HowTo') })));
    }
    if (guest && readName()) {
      const change = el('button', { type: 'button', class: 'mf-comments-foot__link', text: t('Js.Comments.ChangeName') });
      change.addEventListener('click', () => {
        const next = globalThis.MatUi?.prompt
          ? globalThis.MatUi.prompt(t('Js.Comments.Name'), { value: readName() })
          : Promise.resolve(globalThis.prompt?.(t('Js.Comments.Name'), readName()));
        next.then(value => {
          const v = String(value ?? '').trim().slice(0, NAME_MAX);
          if (v) { writeName(v); renderFoot(); }
        });
      });
      foot.append(el('p', { class: 'mf-comments-foot__name' }, el('span', { text: t('Js.Comments.As', readName()) }), change));
    }
  }

  // ---- pins ----
  function renderPins() {
    if (!layer) { return; }
    const keep = composer?.element;
    for (const p of [...layer.querySelectorAll('.mf-comments-pin')]) { p.remove(); }
    for (const c of threads) {
      if (c.pageId !== pageId || !visible(c)) { continue; }
      const point = pinPoint(doc, c);
      if (!point) { continue; }
      const pin = el('button', {
        type: 'button', class: `mf-comments-pin${c.resolvedDate ? ' is-resolved' : ''}${c.id === openId ? ' is-active' : ''}`, 'data-id': c.id,
        'aria-label': t('Js.Comments.PinLabel', numbers.get(c.id) ?? '', c.author || t('Js.Comments.Someone')),
      }, avatar(c.author, 'mf-comments-pin__avatar'), el('span', { class: 'mf-comments-pin__num', text: String(numbers.get(c.id) ?? '') }));
      pin.dataset.x = String(point.x);
      pin.dataset.y = String(point.y);
      pin.title = `${c.author}: ${c.text.slice(0, 120)}`;
      pin.addEventListener('click', e => { e.stopPropagation(); open(c.id); });
      pin.addEventListener('pointerdown', e => e.stopPropagation());
      layer.insertBefore(pin, keep ?? null);
    }
    layout();
  }

  function place(elx, x, y) {
    const p = toLocal(x, y);
    elx.style.setProperty('transform', `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`);
  }

  /** Puts the pins (and the composer) where their points are now (after a pan or a zoom). */
  function layout() {
    if (!layer || !toLocal) { return; }
    for (const pin of layer.querySelectorAll('.mf-comments-pin')) { place(pin, Number(pin.dataset.x), Number(pin.dataset.y)); }
    if (composer) { placeComposer(); }
  }

  function placeComposer() {
    const p = toLocal(composer.point.x, composer.point.y);
    const w = layer.clientWidth || 0;
    const h = layer.clientHeight || 0;
    const box = composer.element;
    const bw = box.offsetWidth || 300;
    const bh = box.offsetHeight || 160;
    let x = p.x + 18;
    let y = p.y - 12;
    if (x + bw > w - 8) { x = p.x - bw - 18; }
    if (x < 8) {
      // no room beside the pin (a phone): under it, or above it when the space below is too small
      x = Math.min(Math.max(8, p.x - bw / 2), Math.max(8, w - bw - 8));
      y = p.y + bh + 14 <= h - 8 ? p.y + 14 : p.y - 34 - bh - 10;
    }
    if (y + bh > h - 8) { y = h - bh - 8; }
    y = Math.max(8, y);
    box.style.setProperty('transform', `translate(${Math.round(Math.max(8, x))}px, ${Math.round(Math.max(8, y))}px)`);
    place(composer.marker, composer.point.x, composer.point.y);
  }

  // ---- actions ----
  function compose(point) {
    if (opts.canComment === false || !layer || !toLocal) { return false; }
    cancelCompose();
    const page = M.findPage(doc, pageId);
    if (!page) { return false; }
    const frame = frameAt(page, point.x, point.y);
    const marker = el('span', { class: 'mf-comments-pin mf-comments-pin--new', 'aria-hidden': 'true' }, avatar(guest ? (readName() || '?') : (opts.me?.name ?? '?'), 'mf-comments-pin__avatar'));
    const box = el('div', { class: 'mf-comments-composer', role: 'dialog', 'aria-label': t('Js.Comments.New') });
    const state = { point: { x: point.x, y: point.y }, frameId: frame?.id ?? null, element: box, marker };
    const form = fields({
      placeholder: t('Js.Comments.Placeholder'),
      submitText: t('Js.Comments.Post'),
      autofocus: true,
      onCancel: () => cancelCompose(),
      onSubmit: async ({ text, name }) => {
        const x = frame ? point.x - (Number(frame.x) || 0) : point.x;
        const y = frame ? point.y - (Number(frame.y) || 0) : point.y;
        const res = await request(base, { method: 'POST', body: JSON.stringify({ name, pageId, nodeId: state.frameId, x: M.round(x, 2), y: M.round(y, 2), text }) });
        if (res.ok && res.body) {
          remember(res.body.id);
          threads = [res.body, ...threads];
          numbers = numberThreads(threads);
          cancelCompose();
          if (filter === 'resolved') { setFilter('open'); }
          // the thread just written: shown, but the keys stay with the canvas (no reply field focused)
          open(res.body.id, { focus: false, reply: false });
          opts.onChange?.(threads);
        }
        return res;
      },
    });
    box.append(el('p', { class: 'mf-comments-composer__where' }, icon(frame ? 'frame' : 'file'), el('span', { text: frame ? frame.name : (page.name || '') })), form);
    box.addEventListener('pointerdown', e => e.stopPropagation());
    box.addEventListener('click', e => e.stopPropagation());
    box.addEventListener('wheel', e => e.stopPropagation(), { passive: true });
    layer.append(marker, box);
    composer = state;
    placeComposer();
    requestAnimationFrame(() => composer === state && placeComposer());
    return true;
  }

  function cancelCompose() {
    if (!composer) { return; }
    composer.element.remove();
    composer.marker.remove();
    composer = null;
  }

  function open(id, { focus = true, reply = true } = {}) {
    const c = threads.find(x => x.id === id);
    if (!c) { return; }
    openId = id;
    if (c.resolvedDate && filter === 'open') { filter = 'all'; syncFilter(); }
    if (c.pageId !== pageId) { opts.onPage?.(c.pageId); }
    render();
    if (focus) { opts.onFocus?.(c, pinPoint(doc, c)); }
    if (reply) { detailEl.querySelector('textarea')?.focus({ preventScroll: true }); }
  }

  function close() {
    openId = null;
    render();
  }

  async function resolve(c, resolved, button) {
    button.disabled = true;
    const res = await request(`${base}/${c.id}/resolve`, { method: 'POST', body: JSON.stringify({ resolved }) }).catch(() => ({ ok: false, status: 0 }));
    button.disabled = false;
    if (!res.ok) { globalThis.MatUi?.toast?.(errorText(res), { tone: 'danger' }); return; }
    c.resolvedDate = resolved ? new Date().toISOString() : null;
    if (resolved) { openId = null; }
    render();
    opts.onChange?.(threads);
  }

  async function remove(c, isRoot) {
    const question = isRoot ? t('Js.Comments.DeleteThreadConfirm') : t('Js.Comments.DeleteConfirm');
    const ok = globalThis.MatUi?.confirm
      ? await globalThis.MatUi.confirm(question, { danger: true, ok: t('Js.Comments.Delete') })
      : globalThis.confirm?.(question);
    if (!ok) { return; }
    const res = await request(`${base}/${c.id}`, { method: 'DELETE' }).catch(() => ({ ok: false, status: 0 }));
    if (!res.ok) { globalThis.MatUi?.toast?.(errorText(res), { tone: 'danger' }); return; }
    if (isRoot) {
      threads = threads.filter(x => x.id !== c.id);
      if (openId === c.id) { openId = null; }
    } else {
      for (const thread of threads) { thread.replies = (thread.replies ?? []).filter(r => r.id !== c.id); }
    }
    numbers = numberThreads(threads);
    render();
    opts.onChange?.(threads);
  }

  function syncFilter() {
    for (const b of filters.querySelectorAll('[data-filter]')) { b.setAttribute('aria-pressed', String(b.dataset.filter === filter)); }
  }

  function setFilter(value) {
    filter = ['open', 'resolved', 'all'].includes(value) ? value : 'open';
    syncFilter();
    render();
  }

  render();
  refresh();
  schedule();

  return {
    element: root,
    get threads() { return threads; },
    get openCount() { return threads.filter(c => !c.resolvedDate).length; },
    get composing() { return !!composer; },
    /** The element over the canvas for the pins (positioned, the size of the canvas) and the mapping of page points to its pixels. */
    attach(pinLayer, { toLocal: map }) {
      layer = pinLayer;
      toLocal = map;
      layer.classList.add('mf-comments-layer');
      renderPins();
    },
    detach() {
      cancelCompose();
      for (const p of [...(layer?.querySelectorAll('.mf-comments-pin') ?? [])]) { p.remove(); }
      layer = null;
      toLocal = null;
    },
    layout,
    setDoc(next) { doc = next; render(); },
    setPage(id) { pageId = id; cancelCompose(); render(); },
    compose,
    cancelCompose,
    open,
    close,
    refresh,
    setFilter,
    destroy() {
      destroyed = true;
      clearInterval(timer);
      cancelCompose();
      for (const p of [...(layer?.querySelectorAll('.mf-comments-pin') ?? [])]) { p.remove(); }
      root.remove();
    },
  };
}
