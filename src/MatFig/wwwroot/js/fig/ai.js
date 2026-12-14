// The AI dialog of the editor (docs/EDITOR.md "ai.js"): a new screen from a request, a screen from a picture, a change of the selection or the page,
// "show the full instruction", and the history of the AI's changes with undo (the newest first).
//
//   const ai = createAi({ store, fileId, antiforgery, available, onFocus: ids => {} });
//   ai.open('generate' | 'fromImage' | 'edit')   ai.openJournal()   ai.busy   ai.on('busy', busy => {})   ai.destroy()
//
// The markup is Pages/Shared/_AiDialog.cshtml (#mf-ai-dialog). The AI never edits the store directly: the pending changes are saved first, the server merges
// the answer into the stored document, checks it and stores it with a new revision (one journal entry); this module lays the result out (layout.js, measured
// texts), settles that once (POST /live/journal/{id}/settle) and hands it to store.replaceDoc – one undo step in the editor.
import * as M from './model.js';
import * as L from './layout.js';
import { t, language, formatNumber } from './texts.js';

const TABS = ['generate', 'fromImage', 'edit'];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_IMAGE = 15 * 1024 * 1024;

const icon = name => `<svg class="mat-icon" aria-hidden="true" focusable="false"><use href="#mat-i-${name}"></use></svg>`;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) { continue; }
    if (key === 'class') { node.className = value; } else if (key === 'html') { node.innerHTML = value; } else { node.setAttribute(key, value === true ? '' : String(value)); }
  }
  for (const child of children.flat()) {
    if (child == null || child === false) { continue; }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function toast(message, tone = 'info') {
  if (window.MatUi?.toast) { window.MatUi.toast(message, { tone }); }
}

function elapsedText(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Options: store (store.js), fileId, antiforgery (the header token), available (the AI can be offered), onFocus(ids) (show the result: select and zoom),
 * dialog (default #mf-ai-dialog), fetch (tests).
 */
export function createAi(options = {}) {
  const {
    store, fileId, antiforgery = '', available = true,
    onFocus = ids => { if (ids?.length) { store.select(ids); } },
    dialog = document.getElementById('mf-ai-dialog'),
    fetch: fetchImpl = globalThis.fetch?.bind(globalThis),
  } = options;

  const listeners = new Map();
  let tab = 'generate';
  let view = 'request';
  let busy = false;
  let controller = null;
  let timer = 0;
  let started = 0;
  let image = null;              // { id, name, width, height } of the chosen picture (uploaded already)
  let images = null;             // the pictures of the file (null: not loaded)
  let lastJournalId = null;
  let instructionFor = '';       // the request the shown instruction belongs to
  let instructionTimer = 0;
  const offs = [];

  function emit(name, payload) {
    for (const fn of [...(listeners.get(name) ?? [])]) {
      try { fn(payload); } catch (err) { console.error(err); }
    }
  }

  const q = sel => dialog?.querySelector(sel);
  const qa = sel => [...(dialog?.querySelectorAll(sel) ?? [])];
  const field = name => dialog?.querySelector(`[name="${name}"]`);

  // ---- requests ----

  async function api(method, url, body, { signal } = {}) {
    const headers = { Accept: 'application/json', RequestVerificationToken: antiforgery };
    let payload;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetchImpl(url, { method, headers, body: payload, credentials: 'same-origin', signal });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  }

  /** Saves what the editor has not saved yet; false when that fails (offline, a conflict). */
  async function flush() {
    for (let i = 0; i < 3; i++) {
      if (!store.dirty && store.saveState !== 'conflict' && store.saveState !== 'offline' && store.saveState !== 'error') { return true; }
      if (store.saveState === 'conflict') { return false; }
      const ok = await store.saveNow();
      if (!ok) { return false; }
    }
    return !store.dirty;
  }

  function requestBody(action) {
    return {
      action,
      prompt: promptOf(action),
      pageId: store.pageId,
      selection: action === 'edit' ? [...store.selection] : [...store.selection].slice(0, 50),
      imageId: action === 'fromImage' ? image?.id ?? null : null,
      keepImage: action === 'fromImage' ? field('aiKeepImage')?.checked !== false : false,
      language: language(),
      revision: store.revision,
    };
  }

  function promptOf(action) {
    const name = action === 'generate' ? 'aiGeneratePrompt' : action === 'fromImage' ? 'aiImageHint' : 'aiEditPrompt';
    return (field(name)?.value ?? '').trim();
  }

  // ---- the view ----

  function setTab(next) {
    if (!TABS.includes(next)) { next = 'generate'; }
    tab = next;
    for (const button of qa('[data-ai-tab]')) {
      const on = button.dataset.aiTab === tab;
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('aria-selected', String(on));
      button.tabIndex = on ? 0 : -1;
    }
    for (const panel of qa('[data-ai-panel]')) { panel.hidden = panel.dataset.aiPanel !== tab; }
    const start = q('[data-ai-start-text]');
    if (start) {
      start.textContent = tab === 'generate' ? t('Js.Ai.Start.Generate') : tab === 'fromImage' ? t('Js.Ai.Start.FromImage') : t('Js.Ai.Start.Edit');
    }
    if (tab === 'edit') { updateScope(); }
    // the pictures of the file: asked again each time (one may have been placed on the canvas meanwhile)
    if (tab === 'fromImage') { loadImages(true); }
    invalidateInstruction();
  }

  function setView(next) {
    view = next;
    dialog.dataset.aiViewCurrent = next;
    for (const part of qa('[data-ai-view]')) { part.hidden = part.dataset.aiView !== next; }
    for (const foot of qa('[data-ai-foot]')) { foot.hidden = foot.dataset.aiFoot !== next; }
    q('[data-ai-history]')?.setAttribute('aria-pressed', String(next === 'journal'));
    if (next === 'journal') { loadJournal(); }
  }

  function updateScope() {
    const box = q('[data-ai-scope]');
    if (!box) { return; }
    const ids = store.selection ?? [];
    if (!ids.length) {
      box.textContent = t('Js.Ai.Scope.Page', store.page?.name ?? '');
    } else if (ids.length === 1) {
      const node = store.find?.(ids[0]) ?? M.findNode(store.doc, ids[0]);
      box.textContent = t('Js.Ai.Scope.One', node?.name ?? ids[0]);
    } else {
      box.textContent = t('Js.Ai.Scope.Many', formatNumber(ids.length));
    }
  }

  function setBusy(on, title = '', text = '') {
    busy = on;
    const band = q('[data-ai-run]');
    if (band) { band.hidden = !on; }
    if (on) {
      setPhase(title, text);
      reveal(band);
      if (!timer) {
        started = Date.now();
        q('[data-ai-run-time]').textContent = elapsedText(0);
        timer = setInterval(() => { q('[data-ai-run-time]').textContent = elapsedText(Date.now() - started); }, 1000);
      }
    } else {
      clearInterval(timer);
      timer = 0;
    }
    for (const control of qa('[data-ai-tab], [data-ai-start], [data-ai-undo], [data-ai-close], [data-ai-history], [data-ai-back], [data-idea], textarea, input')) {
      control.disabled = on;
    }
    q('[data-ai-drop]')?.classList.toggle('is-disabled', on);
    showStop(false);
    q('[data-ai-start]').hidden = on;
    dialog.classList.toggle('is-busy', on);
    emit('busy', on);
  }

  /** The Stop button: only while the AI itself is asked (an upload or a save cannot be stopped halfway). */
  function showStop(on) {
    const stop = q('[data-ai-stop]');
    if (stop) { stop.hidden = !on; stop.disabled = !on; }
  }

  function setPhase(title, text = '') {
    q('[data-ai-run-title]').textContent = title;
    q('[data-ai-run-text]').textContent = text;
  }

  function showResult(text, tone = 'success', meta = '', link = null) {
    const box = q('[data-ai-result]');
    if (!box) { return; }
    box.className = `mat-alert mf-ai__result mat-alert--${tone}`;
    q('[data-ai-result-icon]').innerHTML = icon(tone === 'danger' ? 'x-circle' : tone === 'warning' ? 'alert' : tone === 'success' ? 'check-circle' : 'info');
    q('[data-ai-result-text]').textContent = text;
    const metaBox = q('[data-ai-result-meta]');
    metaBox.replaceChildren();
    if (meta) { metaBox.append(meta); }
    if (link) {
      if (meta) { metaBox.append(' · '); }
      metaBox.append(el('a', { href: link.href }, link.text));
    }
    metaBox.hidden = !meta && !link;
    box.hidden = false;
    reveal(box);
  }

  /** Scrolls the body of the dialog so that a message (the run, a result) is in view. */
  function reveal(element) {
    if (!dialog?.open || !element || element.hidden) { return; }
    requestAnimationFrame(() => element.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }));
  }

  /** A message in the dialog while its request view is shown, else as a toast. */
  function notify(text, tone) {
    if (dialog?.open && view === 'request') { showResult(text, tone); } else { toast(text, tone); }
  }

  /** Hides the last result (and its Undo, which belongs to it). */
  function hideResult() {
    const box = q('[data-ai-result]');
    if (box) { box.hidden = true; }
    const undo = q('[data-ai-undo]');
    if (undo) { undo.hidden = true; }
  }

  // ---- the picture ----

  async function loadImages(force = false) {
    if (images && !force) { renderImages(); return; }
    try {
      const r = await api('GET', `/live/files/${fileId}/images`);
      images = r.ok ? (r.data?.images ?? []) : [];
    } catch {
      images = [];
    }
    renderImages();
  }

  function renderImages() {
    const box = q('[data-ai-images-box]');
    const list = q('[data-ai-images]');
    if (!box || !list) { return; }
    const shown = (images ?? []).slice(0, 24);
    box.hidden = shown.length === 0;
    list.replaceChildren(...shown.map(img => {
      const chosen = image?.id === img.id;
      const button = el('button', {
        type: 'button', class: 'mf-ai__image', role: 'option', 'aria-selected': String(chosen), 'data-image': img.id,
        title: `${img.name} · ${t('Js.Ai.Image.Size', img.width, img.height)}`,
      }, el('img', { src: `/img/${img.id}`, alt: img.name, loading: 'lazy', decoding: 'async' }));
      button.disabled = busy;
      return button;
    }));
  }

  function choose(img) {
    image = img ? { id: img.id, name: img.name, width: img.width, height: img.height } : null;
    const empty = q('[data-ai-drop-empty]');
    const chosen = q('[data-ai-drop-chosen]');
    if (image) {
      q('[data-ai-preview]').src = `/img/${image.id}`;
      q('[data-ai-preview]').alt = image.name;
      q('[data-ai-drop-name]').textContent = `${image.name} · ${t('Js.Ai.Image.Size', image.width, image.height)}`;
    }
    if (empty) { empty.hidden = !!image; }
    if (chosen) { chosen.hidden = !image; }
    q('[data-ai-drop]')?.classList.toggle('has-file', !!image);
    renderImages();
    invalidateInstruction();
  }

  async function upload(file) {
    if (!file) { return; }
    hideResult();
    if (!IMAGE_TYPES.includes(file.type)) { showResult(t('Js.Ai.Image.Type'), 'warning'); return; }
    if (file.size > MAX_IMAGE) { showResult(t('Js.Ai.Image.TooLarge'), 'warning'); return; }
    setBusy(true, t('Js.Ai.Phase.Upload'), file.name || '');
    try {
      const form = new FormData();
      form.append('file', file, file.name || 'picture');
      const base = (file.name || '').replace(/\.[^.]+$/, '');
      if (base) { form.append('name', base); }
      const r = await api('POST', `/live/files/${fileId}/images`, form);
      if (!r.ok) {
        showResult(r.data?.error || t('Js.Ai.Image.Failed'), 'warning');
        return;
      }
      const img = { id: r.data.id, name: r.data.name, width: r.data.width, height: r.data.height, contentType: r.data.contentType, size: r.data.size };
      images = [img, ...(images ?? []).filter(i => i.id !== img.id)];
      choose(img);
    } catch {
      showResult(t('Js.Ai.Error.Offline'), 'warning');
    } finally {
      setBusy(false);
      const input = q('[data-ai-file]');
      if (input) { input.value = ''; }
    }
  }

  // ---- the run ----

  async function run() {
    if (busy) { return; }
    hideResult();
    const action = tab;
    if (action === 'generate' && !promptOf(action)) { showResult(t('Js.Ai.Need.Prompt'), 'warning'); field('aiGeneratePrompt')?.focus(); return; }
    if (action === 'edit' && !promptOf(action)) { showResult(t('Js.Ai.Need.Request'), 'warning'); field('aiEditPrompt')?.focus(); return; }
    if (action === 'fromImage' && !image) { showResult(t('Js.Ai.Need.Image'), 'warning'); return; }

    setBusy(true, t('Js.Ai.Phase.Save'));
    if (!await flush()) {
      setBusy(false);
      showResult(t('Js.Ai.Error.Save'), 'warning');
      return;
    }

    controller = new AbortController();
    showStop(true);
    const title = action === 'generate' ? t('Js.Ai.Phase.Generate') : action === 'fromImage' ? t('Js.Ai.Phase.FromImage') : t('Js.Ai.Phase.Edit');
    setPhase(title, t('Js.Ai.Phase.Patience'));
    let r;
    try {
      r = await api('POST', `/live/files/${fileId}/ai`, requestBody(action), { signal: controller.signal });
    } catch (err) {
      controller = null;
      setBusy(false);
      showResult(err?.name === 'AbortError' ? t('Js.Ai.Stopped') : t('Js.Ai.Error.Offline'), err?.name === 'AbortError' ? 'info' : 'warning');
      return;
    }
    controller = null;

    if (!r.ok) {
      setBusy(false);
      if (r.status === 404) { showResult(t('Js.Ai.Error.General'), 'danger'); return; }
      if (r.status === 409 && await catchUp()) { showResult(t('Js.Ai.Error.Stale'), 'warning'); return; }
      const link = r.data?.settingsUrl ? { href: r.data.settingsUrl, text: t('Js.Ai.Error.Settings') } : null;
      const tone = r.status === 409 || r.status === 429 ? 'warning' : 'danger';
      showResult(r.data?.error || t('Js.Ai.Error.General'), tone, '', link);
      return;
    }

    setPhase(t('Js.Ai.Phase.Place'));
    const result = r.data;
    const placed = await settle(result);
    const label = action === 'generate' ? t('Js.Ai.Step.Generate') : action === 'fromImage' ? t('Js.Ai.Step.FromImage') : t('Js.Ai.Step.Edit');
    if (result.pageId && result.pageId !== store.pageId && M.findPage(placed.doc, result.pageId)) { store.setPage(result.pageId); }
    store.replaceDoc(placed.doc, placed.revision, label);
    lastJournalId = result.journalId;
    setBusy(false);

    const meta = [t('Js.Ai.Result.Meta', formatNumber(result.tokens ?? 0))];
    if (result.dropped) { meta.push(t('Js.Ai.Result.Dropped', formatNumber(result.dropped))); }
    showResult(result.message || t('Js.Ai.Done'), 'success', meta.join(' · '));
    const undo = q('[data-ai-undo]');
    if (undo) { undo.hidden = false; }
    // show the result: close the dialog, select and zoom
    close();
    toast(result.message || t('Js.Ai.Done'), 'success');
    try { onFocus(result.focus ?? []); } catch (err) { console.error(err); }
  }

  /** Another tab or device saved in between: the editor (nothing pending) takes the stored state, so the next start works. */
  async function catchUp() {
    try {
      const r = await api('GET', `/live/files/${fileId}`);
      if (!r.ok || !r.data?.doc || store.dirty) { return false; }
      store.replaceDoc(r.data.doc, r.data.revision, t('Js.Ai.Step.CaughtUp'));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Lays the stored result out as the editor does (auto layout, measured texts). When that changes it, the laid-out document is saved once as part of the change
   * of the AI; without the settle (an older server, a save in between) the store simply saves it as an ordinary change.
   */
  async function settle(result) {
    const laid = M.ensureDocument(M.clone(result.doc));
    let changed = false;
    try { changed = L.relayoutAll(laid); } catch (err) { console.error(err); return { doc: result.doc, revision: result.revision }; }
    if (!changed) { return { doc: laid, revision: result.revision }; }
    try {
      const s = await api('POST', `/live/journal/${result.journalId}/settle`, { revision: result.revision, doc: laid });
      if (s.ok && s.data?.revision != null) { return { doc: s.data.doc ?? laid, revision: s.data.revision }; }
    } catch { /* the store saves it */ }
    return { doc: result.doc, revision: result.revision };
  }

  function stop() {
    controller?.abort();
  }

  // ---- the journal ----

  async function loadJournal() {
    const list = q('[data-ai-journal]');
    if (!list) { return; }
    let entries = [];
    try {
      const r = await api('GET', `/live/files/${fileId}/journal`);
      if (!r.ok) { throw new Error(String(r.status)); }
      entries = r.data?.entries ?? [];
    } catch {
      list.replaceChildren(el('li', { class: 'mat-itemlist__empty' }, t('Js.Ai.Journal.Failed')));
      return;
    }
    if (!entries.length) {
      list.replaceChildren(el('li', { class: 'mat-itemlist__empty mf-ai__journal-empty' }, t('Js.Ai.Journal.Empty')));
      return;
    }
    const when = d => { try { return new Date(d).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
    list.replaceChildren(...entries.map(entry => {
      const undone = !!entry.undoneDate;
      const item = el('li', { class: `mat-item${undone ? ' is-done' : ''}` },
        el('div', { class: 'mat-item__main' },
          el('span', { class: 'mat-item__lead' }, el('span', { class: `mat-item__tile${undone ? '' : ' mat-item__tile--accent'}`, html: icon(undone ? 'undo' : 'sparkles') })),
          el('span', { class: 'mat-item__body' },
            el('span', { class: 'mat-item__title' }, entry.label),
            el('span', { class: 'mat-item__text' }, when(entry.createDate) + (undone ? ` · ${t('Js.Ai.Journal.WasUndone')}` : '')))));
      if (entry.canUndo) {
        const button = el('button', { type: 'button', class: 'mat-btn mat-btn--secondary mat-btn--sm', 'data-journal-undo': entry.id, html: `${icon('undo')}<span></span>` });
        button.querySelector('span').textContent = t('Js.Ai.Journal.Undo');
        button.disabled = busy;
        item.append(el('div', { class: 'mat-item__aside' }, button));
      }
      return item;
    }));
  }

  async function undo(id) {
    if (busy || !id) { return; }
    hideResult();
    setBusy(true, t('Js.Ai.Phase.Undo'));
    try {
      if (!await flush()) { notify(t('Js.Ai.Error.Save'), 'warning'); return; }
      const r = await api('POST', `/live/journal/${id}/undo`);
      if (!r.ok) {
        notify(r.data?.error || t('Js.Ai.Error.General'), 'warning');
        return;
      }
      store.replaceDoc(r.data.doc, r.data.revision, t('Js.Ai.Step.Undo'));
      if (id === lastJournalId) {
        lastJournalId = null;
        const button = q('[data-ai-undo]');
        if (button) { button.hidden = true; }
      }
      const lost = !!r.data.lostLaterChanges;
      const text = lost ? t('Js.Ai.Journal.UndoneLost') : t('Js.Ai.Journal.Undone');
      notify(text, lost ? 'warning' : 'success');
    } catch {
      notify(t('Js.Ai.Error.Offline'), 'warning');
    } finally {
      setBusy(false);
      if (view === 'journal') { loadJournal(); }
    }
  }

  // ---- the instruction ----

  function invalidateInstruction() {
    instructionFor = '';
    const box = q('[data-ai-instruction-box]');
    if (box?.open) {
      clearTimeout(instructionTimer);
      instructionTimer = setTimeout(loadInstruction, 400);
    }
  }

  async function loadInstruction() {
    const pre = q('[data-ai-instruction]');
    if (!pre) { return; }
    const body = requestBody(tab);
    const key = JSON.stringify({ ...body, revision: 0 });
    if (key === instructionFor) { return; }
    instructionFor = key;
    pre.textContent = t('Js.Ai.Instruction.Loading');
    try {
      const r = await api('POST', `/live/files/${fileId}/ai/preview`, body);
      if (instructionFor !== key) { return; }
      pre.textContent = r.ok ? r.data.instruction : (r.data?.error || t('Js.Ai.Instruction.Failed'));
    } catch {
      pre.textContent = t('Js.Ai.Instruction.Failed');
    }
  }

  // ---- opening and closing ----

  function open(which = null) {
    if (!dialog || !available) { toast(t('Js.Ai.Unavailable'), 'warning'); return false; }
    setView('request');
    if (!busy) {
      setTab(which ?? (store.selection?.length ? 'edit' : 'generate'));
    }
    updateScope();
    if (!dialog.open) {
      if (window.MatUi?.dialog) { window.MatUi.dialog.open(dialog); } else { dialog.showModal(); }
    }
    const focus = tab === 'generate' ? field('aiGeneratePrompt') : tab === 'edit' ? field('aiEditPrompt') : q('[data-ai-file]');
    if (!busy) { focus?.focus({ preventScroll: true }); }
    return true;
  }

  function openJournal() {
    if (!open(null)) { return false; }
    setView('journal');
    return true;
  }

  function close() {
    if (busy || !dialog?.open) { return; }
    if (window.MatUi?.dialog) { window.MatUi.dialog.close(dialog); } else { dialog.close(); }
  }

  // ---- wiring ----

  if (dialog) {
    const onClick = e => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) { return; }
      if (target.closest('[data-ai-close]')) { close(); return; }
      if (target.closest('[data-ai-stop]')) { stop(); return; }
      const tabButton = target.closest('[data-ai-tab]');
      if (tabButton) { setTab(tabButton.dataset.aiTab); hideResult(); return; }
      if (target.closest('[data-ai-start]')) { run(); return; }
      if (target.closest('[data-ai-undo]')) { undo(lastJournalId); return; }
      if (target.closest('[data-ai-history]')) { setView(view === 'journal' ? 'request' : 'journal'); return; }
      if (target.closest('[data-ai-back]')) { setView('request'); return; }
      const journalUndo = target.closest('[data-journal-undo]');
      if (journalUndo) { undo(Number(journalUndo.dataset.journalUndo)); return; }
      const idea = target.closest('[data-idea]');
      if (idea) {
        const box = field(idea.closest('[data-ai-ideas]')?.dataset.aiIdeas ?? '');
        if (box) {
          box.value = idea.dataset.idea;
          box.dispatchEvent(new Event('input', { bubbles: true }));
          box.focus();
        }
        return;
      }
      const picture = target.closest('[data-image]');
      if (picture) {
        const img = (images ?? []).find(i => i.id === Number(picture.dataset.image));
        choose(image?.id === img?.id ? null : img);
      }
    };
    const onChange = e => {
      if (e.target.matches?.('[data-ai-file]')) { upload(e.target.files?.[0]); return; }
      if (e.target.matches?.('[name="aiKeepImage"]')) { invalidateInstruction(); }
    };
    const onInput = e => { if (e.target.matches?.('textarea')) { invalidateInstruction(); } };
    const onKey = e => {
      // the editor's shortcuts (Delete, arrows, Ctrl+Z …) must not act while one types here
      if (e.key !== 'Escape' && e.key !== 'Tab') { e.stopPropagation(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && view === 'request') { e.preventDefault(); run(); return; }
      const tabButton = e.target.closest?.('[data-ai-tab]');
      if (tabButton && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        const next = TABS[(TABS.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
        setTab(next);
        q(`[data-ai-tab="${next}"]`)?.focus();
      }
    };
    const onClipboard = e => {
      e.stopPropagation();
      if (e.type !== 'paste' || busy || view !== 'request') { return; }
      const file = [...(e.clipboardData?.files ?? [])].find(f => IMAGE_TYPES.includes(f.type));
      if (file) {
        e.preventDefault();
        if (tab !== 'fromImage') { setTab('fromImage'); }
        upload(file);
      }
    };
    const onCancel = e => { if (busy) { e.preventDefault(); } };
    const onToggle = e => { if (e.target.matches?.('[data-ai-instruction-box]') && e.target.open) { loadInstruction(); } };
    // a picture dropped anywhere on the dialog is read (never opened by the browser in place of the editor); the file field takes a drop on itself
    const drop = q('[data-ai-drop]');
    const hasFiles = e => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const onDragOver = e => {
      if (!hasFiles(e)) { return; }
      e.preventDefault();
      e.stopPropagation();
      const ready = !busy && view === 'request';
      if (e.dataTransfer) { e.dataTransfer.dropEffect = ready ? 'copy' : 'none'; }
      drop?.classList.toggle('is-drag', ready);
    };
    const onDragLeave = e => { if (!dialog.contains(e.relatedTarget)) { drop?.classList.remove('is-drag'); } };
    const onDrop = e => {
      drop?.classList.remove('is-drag');
      if (!hasFiles(e)) { return; }
      e.stopPropagation();
      if (!busy && e.target.matches?.('[data-ai-file]')) { return; }
      e.preventDefault();
      if (busy || view !== 'request') { return; }
      const files = [...(e.dataTransfer?.files ?? [])];
      const file = files.find(f => IMAGE_TYPES.includes(f.type)) ?? files[0];
      if (!file) { return; }
      if (tab !== 'fromImage') { setTab('fromImage'); }
      upload(file);
    };
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('change', onChange);
    dialog.addEventListener('input', onInput);
    dialog.addEventListener('keydown', onKey);
    dialog.addEventListener('paste', onClipboard);
    dialog.addEventListener('copy', onClipboard);
    dialog.addEventListener('cut', onClipboard);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('toggle', onToggle, true);
    dialog.addEventListener('dragenter', onDragOver);
    dialog.addEventListener('dragover', onDragOver);
    dialog.addEventListener('dragleave', onDragLeave);
    dialog.addEventListener('drop', onDrop);
    offs.push(() => {
      dialog.removeEventListener('click', onClick);
      dialog.removeEventListener('change', onChange);
      dialog.removeEventListener('input', onInput);
      dialog.removeEventListener('keydown', onKey);
      dialog.removeEventListener('paste', onClipboard);
      dialog.removeEventListener('copy', onClipboard);
      dialog.removeEventListener('cut', onClipboard);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('toggle', onToggle, true);
      dialog.removeEventListener('dragenter', onDragOver);
      dialog.removeEventListener('dragover', onDragOver);
      dialog.removeEventListener('dragleave', onDragLeave);
      dialog.removeEventListener('drop', onDrop);
    });
    offs.push(store.on('selection', () => { if (dialog.open) { updateScope(); invalidateInstruction(); } }));
    offs.push(store.on('page', () => { if (dialog.open) { updateScope(); invalidateInstruction(); } }));
    setTab('generate');
  }

  return {
    open,
    openJournal,
    close,
    get busy() { return busy; },
    get available() { return available && !!dialog; },
    on(name, fn) {
      if (!listeners.has(name)) { listeners.set(name, new Set()); }
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },
    destroy() {
      stop();
      clearInterval(timer);
      clearTimeout(instructionTimer);
      for (const off of offs.splice(0)) { try { off?.(); } catch { /* ignore */ } }
      listeners.clear();
    },
  };
}
