// Editing a text in place (docs/EDITOR.md "canvas.js"): a contenteditable element over the canvas with the node's font, size, line
// height, spacing, alignment, case and colour, transformed like the node (zoom, pan, rotation), so the text stays where it is drawn.
// Every keystroke is a preview of one store transaction (the canvas draws the node again: its size and the selection follow); ending
// the edit commits it as one undo step. A new text that stays empty leaves nothing behind; an emptied text is removed. Texts inside
// instances are edited as overrides (layout.setOverride).
import * as M from './model.js';
import * as L from './layout.js';
import { t } from './texts.js';

/**
 * `ctx`: { host, store, viewport, onStart(id), onEnd(id, { removed }), onChange() }. Returns { open, close, sync, active, id, element }.
 */
export function createTextEditor(ctx) {
  const { host, store, viewport: vp } = ctx;
  const el = document.createElement('div');
  el.className = 'mf-text-editor';
  el.setAttribute('role', 'textbox');
  el.setAttribute('aria-multiline', 'true');
  el.setAttribute('aria-label', t('Js.Canvas.TextEditor'));
  el.setAttribute('spellcheck', 'false');
  el.setAttribute('autocapitalize', 'off');
  el.setAttribute('autocorrect', 'off');
  el.translate = false;
  el.hidden = true;
  host.appendChild(el);

  let plain = false;
  try { el.contentEditable = 'plaintext-only'; plain = el.contentEditable === 'plaintext-only'; } catch { plain = false; }
  if (!plain) { el.contentEditable = 'true'; }

  let session = null;   // { id, virtual, create: { node, parentId, index } | null, label, before }
  let closing = false;

  const read = () => String((plain ? el.textContent : el.innerText) ?? '')
    .replace(/\r\n?/g, '\n').replace(/ /g, ' ').slice(0, M.LIMITS.characters);

  /** Writes the characters as a preview of the running transaction (one is started when another module committed it). */
  function write(chars, { remove = false } = {}) {
    if (!session) { return; }
    const { id, virtual, create } = session;
    if (!store.dragging) { store.begin(session.label); }
    store.preview(d => {
      if (virtual) { return L.setOverride(d, id, { characters: chars }); }
      let node = M.findNode(d, id);
      if (remove) {
        // a new text the base does not hold yet simply is not there (the preview becomes the base: nothing to commit)
        if (node) {
          const parent = M.parentOf(d, id);
          const at = parent?.children?.indexOf(node) ?? -1;
          if (at >= 0) { parent.children.splice(at, 1); }
        }
        return true;
      }
      if (!node && create) {
        const parent = create.parentId ? M.findNode(d, create.parentId) : M.findPage(d, store.pageId);
        if (!parent?.children) { return false; }
        node = M.clone(create.node);
        parent.children.splice(Math.min(create.index ?? parent.children.length, parent.children.length), 0, node);
      }
      if (!node || node.type !== 'text') { return false; }
      node.characters = chars;
      // a new text layer is named after what it says (until it is renamed)
      if (create) { node.name = chars.trim().split('\n')[0].slice(0, 60).trim() || create.node.name; }
      return true;
    });
  }

  function textColor(node) {
    for (const p of M.visiblePaints(node.fills).reverse()) {
      if (p.type === 'solid') { return M.rgba(p.color, p.opacity ?? 1); }
      if (p.stops?.length) { return M.rgba(M.sortedStops(p)[0].color, p.opacity ?? 1); }
    }
    return 'rgba(0, 0, 0, 1)';
  }

  /** Places and styles the element like the node (after every change and every move of the view). */
  function sync() {
    if (!session) { return; }
    const doc = store.doc;
    const node = M.findNode(doc, session.id);
    if (!node || node.type !== 'text') {
      if (!store.dragging) { close({ commit: false, gone: true }); }
      return;
    }
    const style = M.textStyleOf(node);
    const mode = L.textMode(node);
    const layout = L.layoutText(node);
    const m = M.absoluteMatrix(doc, session.id);
    const s = vp.scale;
    const offset = mode === 'none' ? Math.max(0, layout.lines[0]?.top ?? 0) : 0;
    const set = (k, v) => el.style.setProperty(k, v);
    set('transform', `matrix(${m[0] * s}, ${m[1] * s}, ${m[2] * s}, ${m[3] * s}, ${m[4] * s + vp.x}, ${m[5] * s + vp.y})`);
    const css = M.textCss(style);
    set('font-family', css['font-family']);
    set('font-size', css['font-size']);
    set('font-weight', css['font-weight']);
    set('font-style', style.italic ? 'italic' : 'normal');
    set('line-height', `${M.lineHeightPx(style)}px`);
    set('letter-spacing', style.letterSpacing ? `${style.letterSpacing}px` : 'normal');
    set('text-align', style.align === 'justify' ? 'justify' : (style.align || 'left'));
    set('text-decoration', css['text-decoration'] ?? 'none');
    set('text-transform', css['text-transform'] ?? 'none');
    set('color', textColor(node));
    set('min-height', `${M.lineHeightPx(style)}px`);
    set('padding-top', `${offset}px`);
    if (mode === 'width') {
      el.classList.add('is-auto-width');
      el.style.removeProperty('width');
    } else {
      el.classList.remove('is-auto-width');
      set('width', `${Math.max(1, Number(node.width) || 0)}px`);
    }
    if (mode === 'none') { set('height', `${Math.max(0, (Number(node.height) || 0) - offset)}px`); } else { el.style.removeProperty('height'); }
    set('opacity', String(M.clamp(Number(node.opacity ?? 1), 0, 1) || 1));
  }

  function onInput() {
    if (!session) { return; }
    write(read());
    ctx.onChange?.();
  }

  function onKeyDown(e) {
    if (!session) { return; }
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      close();
    }
  }

  function onPaste(e) {
    if (plain || !session) { return; }
    // contenteditable="true" (old browsers): plain text only
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const sel = window.getSelection();
    if (!sel?.rangeCount) { return; }
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(text));
    range.collapse(false);
    onInput();
  }

  function onBlur() {
    // focus moved elsewhere (a panel, another window): the edit ends
    if (session && !closing) { close(); }
  }

  el.addEventListener('input', onInput);
  el.addEventListener('keydown', onKeyDown);
  el.addEventListener('paste', onPaste);
  el.addEventListener('blur', onBlur);
  // the canvas must not take pointers that land in the editor
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'dblclick', 'contextmenu', 'wheel']) {
    el.addEventListener(type, e => { if (type !== 'wheel') { e.stopPropagation(); } }, type === 'wheel' ? { passive: true } : undefined);
  }

  /**
   * Starts editing a text node (a stored id or a virtual one inside an instance). `create`: { node, parentId, index } inserts a new
   * text node (the text tool). `select`: 'all' (default) or 'end'.
   */
  function open(id, { create = null, select = 'all' } = {}) {
    if (session) { close(); }
    const virtual = M.isVirtualId(id);
    const node = create ? create.node : M.findNode(store.doc, id);
    if (!node || node.type !== 'text' || (store.readonly)) { return false; }
    session = {
      id, virtual, create,
      label: create ? t('Js.Canvas.Step.AddText') : t('Js.Canvas.Step.EditText'),
    };
    store.begin(session.label);
    if (create) { write(node.characters ?? ''); }
    el.textContent = node.characters ?? '';
    el.hidden = false;
    sync();
    ctx.onStart?.(id);
    el.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(el);
      if (select === 'end') { range.collapse(false); }
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return true;
  }

  /**
   * Ends editing: commit (default) keeps the text as one undo step (an empty one is removed, a new empty one never existed);
   * `commit: false` throws the edit away.
   */
  function close({ commit = true, gone = false } = {}) {
    if (!session || closing) { return; }
    closing = true;
    const { id, virtual, create } = session;
    let removed = false;
    try {
      if (gone) {
        if (store.dragging) { store.cancel(); }
        removed = true;
      } else if (!commit) {
        if (store.dragging) { store.cancel(); }
        removed = !!create && !M.findNode(store.doc, id);
      } else {
        const chars = read();
        const empty = !chars.trim() && !virtual;
        if (empty) {
          if (store.dragging) {
            write('', { remove: true });
            store.commit(t('Js.Core.Step.Delete'));
          } else if (M.findNode(store.doc, id)) {
            store.remove([id]);
          }
          removed = true;
        } else {
          write(chars);
          store.commit(session.label);
        }
      }
    } finally {
      session = null;
      closing = false;
      el.hidden = true;
      el.textContent = '';
      if (document.activeElement === el) { el.blur(); }
      ctx.onEnd?.(id, { removed });
    }
  }

  return {
    open,
    close,
    sync,
    get active() { return !!session; },
    get id() { return session?.id ?? null; },
    get element() { return el; },
    destroy() {
      if (session) { close(); }
      el.remove();
    },
  };
}
