// Pan and zoom of an SVG host (docs/EDITOR.md "viewport.js"), used by the editor's canvas and the viewer.
//
//   const vp = createViewport(host, { touchPan: 'two' });
//   vp.content.append(renderPage(doc, page));     // document coordinates
//   vp.overlay.append(handles);                   // screen pixels (selection handles keep their size)
//   vp.on('view', ({ x, y, scale }) => …);
//
// Screen = host pixels · scale + translation: local = doc · scale + (x, y). Points named "screen" are client coordinates
// (clientX/clientY), "local" ones are host pixels. Wheel pans (Ctrl/Cmd or a trackpad pinch zooms around the pointer), Shift+wheel pans
// sideways; space + drag, the middle button and the hand tool pan; two fingers pinch and pan; Safari's gesture events zoom.
// Pans are taken in the capture phase and stop there, so the canvas never sees them; a two-finger touch emits 'gesture'.

export const MIN_ZOOM = 0.02;     // 2 %
export const MAX_ZOOM = 256;      // 25 600 %

const SVG_NS = 'http://www.w3.org/2000/svg';
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(() => fn(now()), 16);
const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;

function isTyping(el) {
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''));
}

/**
 * Options: minZoom (0.02), maxZoom (256), svg (an existing <svg> in the host; else one is created), touchPan ('two' = two fingers
 * pan and pinch, one finger belongs to the canvas; 'one' = one finger pans too, for the viewer), wheel ('pan' | 'zoom' | false),
 * handTool (left drag pans), keyboard (space + drag, default true), keyTarget (window).
 */
export function createViewport(host, opts = {}) {
  const minZoom = opts.minZoom ?? MIN_ZOOM;
  const maxZoom = opts.maxZoom ?? MAX_ZOOM;
  const ownSvg = !opts.svg;
  const svg = opts.svg ?? document.createElementNS(SVG_NS, 'svg');
  if (ownSvg) {
    svg.setAttribute('class', 'mf-viewport');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.style.setProperty('display', 'block');
    host.appendChild(svg);
  }
  const content = document.createElementNS(SVG_NS, 'g');
  content.setAttribute('class', 'mf-viewport-content');
  const overlay = document.createElementNS(SVG_NS, 'g');
  overlay.setAttribute('class', 'mf-viewport-overlay');
  svg.append(content, overlay);
  host.style.setProperty('touch-action', 'none');
  host.style.setProperty('overscroll-behavior', 'contain');

  let x = 0;
  let y = 0;
  let scale = 1;
  let handTool = !!opts.handTool;
  let spaceDown = false;
  let pan = null;             // { id, x, y }
  let gesture = null;         // two fingers: { dist, scale, doc }
  let safari = null;          // { scale }
  let anim = null;            // { raf, target }
  let pendingFit = null;      // [box, options] while the host has no size yet
  const touches = new Map();  // pointerId → { x, y }
  const listeners = new Map();

  const emit = (name, payload) => {
    for (const fn of [...(listeners.get(name) ?? [])]) {
      try { fn(payload); } catch (err) { console.error(err); }
    }
  };

  const rect = () => svg.getBoundingClientRect();
  const clampScale = s => clamp(Number.isFinite(s) ? s : 1, minZoom, maxZoom);

  function render() {
    content.setAttribute('transform', `matrix(${scale} 0 0 ${scale} ${x} ${y})`);
    emit('view', { x, y, scale });
  }

  function stopAnimation() {
    if (anim) { caf(anim.raf); anim = null; }
  }

  const localToDoc = (lx, ly) => ({ x: (lx - x) / scale, y: (ly - y) / scale });
  const docToLocal = (dx, dy) => ({ x: dx * scale + x, y: dy * scale + y });

  /** A client point (or a pointer event) → document coordinates. */
  function screenToDoc(cx, cy) {
    if (cx && typeof cx === 'object') { cy = cx.clientY ?? cx.y; cx = cx.clientX ?? cx.x; }
    const r = rect();
    return localToDoc(cx - r.left, cy - r.top);
  }

  /** Document coordinates → a client point. */
  function docToScreen(dx, dy) {
    const r = rect();
    const p = docToLocal(dx, dy);
    return { x: p.x + r.left, y: p.y + r.top };
  }

  /** The local point of a client point (null = the centre of the host). */
  function localPoint(point) {
    const r = rect();
    if (!point) { return { x: r.width / 2, y: r.height / 2 }; }
    return { x: (point.clientX ?? point.x) - r.left, y: (point.clientY ?? point.y) - r.top };
  }

  // animations: the document point under a focus stays there (zooming at the pointer), or centre and scale glide (fitting)
  function animate(target, { focus = null, duration = 220 } = {}) {
    stopAnimation();
    const from = { x, y, scale };
    const start = now();
    const r = rect();
    const cw = r.width / 2;
    const ch = r.height / 2;
    const fromCentre = { x: (cw - from.x) / from.scale, y: (ch - from.y) / from.scale };
    const toCentre = { x: (cw - target.x) / target.scale, y: (ch - target.y) / target.scale };
    const focusDoc = focus ? { x: (focus.x - target.x) / target.scale, y: (focus.y - target.y) / target.scale } : null;
    anim = { target, raf: 0 };
    const step = () => {
      const p = Math.min(1, (now() - start) / duration);
      const e = 1 - (1 - p) ** 3;
      const s = from.scale * (target.scale / from.scale) ** e;
      if (focusDoc) {
        x = focus.x - focusDoc.x * s;
        y = focus.y - focusDoc.y * s;
      } else {
        const cx = fromCentre.x + (toCentre.x - fromCentre.x) * e;
        const cy = fromCentre.y + (toCentre.y - fromCentre.y) * e;
        x = cw - cx * s;
        y = ch - cy * s;
      }
      scale = s;
      if (p >= 1) {
        x = target.x; y = target.y; scale = target.scale;
        anim = null;
      } else {
        anim.raf = raf(step);
      }
      render();
    };
    anim.raf = raf(step);
  }

  const targetView = () => anim?.target ?? { x, y, scale };

  /** Sets the view { x, y, scale } (missing parts stay). */
  function setView(view, { animate: smooth = false } = {}) {
    const current = targetView();
    const target = { x: Number(view?.x ?? current.x), y: Number(view?.y ?? current.y), scale: clampScale(Number(view?.scale ?? current.scale)) };
    if (smooth) { animate(target); return; }
    stopAnimation();
    x = target.x; y = target.y; scale = target.scale;
    render();
  }

  /** Zooms to a scale keeping the document point under `point` (client coordinates; default the centre) where it is. */
  function zoomTo(nextScale, point = null, { animate: smooth = false } = {}) {
    const lp = localPoint(point);
    const base = smooth ? targetView() : { x, y, scale };
    if (!smooth) { stopAnimation(); }
    const s = clampScale(nextScale);
    const d = { x: (lp.x - base.x) / base.scale, y: (lp.y - base.y) / base.scale };
    const target = { scale: s, x: lp.x - d.x * s, y: lp.y - d.y * s };
    if (smooth) { animate(target, { focus: lp }); return; }
    x = target.x; y = target.y; scale = target.scale;
    render();
  }

  function zoomBy(factor, point = null, options = {}) {
    zoomTo((options.animate ? targetView().scale : scale) * factor, point, options);
  }

  /** Fits a document box into the host (padding in pixels; maxScale caps the zoom, e.g. 1 for "never enlarge"). */
  function zoomToFit(box, { padding = 48, maxScale = maxZoom, minScale = minZoom, animate: smooth = false } = {}) {
    if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) { return; }
    const r = rect();
    if (r.width < 2 || r.height < 2) { pendingFit = [box, { padding, maxScale, minScale, animate: false }]; return; }
    pendingFit = null;
    const availW = Math.max(1, r.width - 2 * padding);
    const availH = Math.max(1, r.height - 2 * padding);
    const w = Math.max(0, box.width || 0);
    const hgt = Math.max(0, box.height || 0);
    let s;
    if (w > 0 && hgt > 0) { s = Math.min(availW / w, availH / hgt); }
    else if (w > 0) { s = availW / w; }
    else if (hgt > 0) { s = availH / hgt; }
    else { s = 1; }
    s = clamp(s, Math.max(minZoom, minScale), Math.min(maxZoom, maxScale));
    const cx = box.x + w / 2;
    const cy = box.y + hgt / 2;
    setView({ scale: s, x: r.width / 2 - cx * s, y: r.height / 2 - cy * s }, { animate: smooth });
  }

  /** Puts a document point in the middle (optionally at a scale). */
  function centerOn(point, { scale: nextScale = null, animate: smooth = false } = {}) {
    const r = rect();
    const s = clampScale(nextScale ?? targetView().scale);
    setView({ scale: s, x: r.width / 2 - point.x * s, y: r.height / 2 - point.y * s }, { animate: smooth });
  }

  function panBy(dx, dy) {
    stopAnimation();
    x += dx;
    y += dy;
    render();
  }

  /** The part of the document that is visible: { x, y, width, height }. */
  function visibleBox() {
    const r = rect();
    const a = localToDoc(0, 0);
    return { x: a.x, y: a.y, width: r.width / scale, height: r.height / scale };
  }

  // ---- the cursor ----

  function updateCursor() {
    const cursor = pan ? 'grabbing' : (spaceDown || handTool) ? 'grab' : null;
    if (cursor) { svg.style.setProperty('cursor', cursor, 'important'); } else { svg.style.removeProperty('cursor'); }
    host.classList?.toggle?.('mf-pan-ready', !!(spaceDown || handTool));
    host.classList?.toggle?.('mf-panning', !!pan);
  }

  // ---- pointers ----

  function startPan(e) {
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY };
    try { host.setPointerCapture?.(e.pointerId); } catch { /* already gone */ }
    stopAnimation();
    updateCursor();
    emit('panstart', {});
  }

  function endPan() {
    if (!pan) { return; }
    try { host.releasePointerCapture?.(pan.id); } catch { /* ignore */ }
    pan = null;
    updateCursor();
    emit('panend', {});
  }

  const take = e => { e.preventDefault(); e.stopImmediatePropagation(); };

  function startGesture() {
    const [a, b] = [...touches.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    gesture = { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), scale, doc: screenToDoc(mid.x, mid.y) };
    if (pan) { endPan(); }
    stopAnimation();
    emit('gesture', { phase: 'start' });
  }

  function moveGesture() {
    const [a, b] = [...touches.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const s = clampScale(gesture.scale * Math.hypot(a.x - b.x, a.y - b.y) / gesture.dist);
    const lp = localPoint(mid);
    scale = s;
    x = lp.x - gesture.doc.x * s;
    y = lp.y - gesture.doc.y * s;
    render();
  }

  function onPointerDown(e) {
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        take(e);
        for (const id of touches.keys()) { try { host.setPointerCapture?.(id); } catch { /* ignore */ } }
        startGesture();
        return;
      }
      if (touches.size > 2) { take(e); return; }
      if (opts.touchPan === 'one' || handTool) { take(e); startPan(e); }
      return;
    }
    const wantPan = e.button === 1 || (e.button === 0 && (spaceDown || handTool));
    if (!wantPan) { return; }
    take(e);
    startPan(e);
  }

  function onPointerMove(e) {
    // a pointer already over the canvas when the page loaded never sends pointerenter: its first move counts
    if (e.pointerType === 'mouse') { pointerInside = true; }
    if (touches.has(e.pointerId)) {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (gesture && touches.size >= 2) { take(e); moveGesture(); return; }
    }
    if (pan && e.pointerId === pan.id) {
      take(e);
      panBy(e.clientX - pan.x, e.clientY - pan.y);
      pan.x = e.clientX;
      pan.y = e.clientY;
    }
  }

  function onPointerUp(e) {
    const wasTouch = touches.delete(e.pointerId);
    if (wasTouch && gesture) {
      take(e);
      if (touches.size < 2) {
        gesture = null;
        emit('gesture', { phase: 'end' });
        // the finger left on the glass pans on (viewer) or does nothing (editor)
        const [rest] = [...touches.entries()];
        if (rest && opts.touchPan === 'one') { pan = { id: rest[0], x: rest[1].x, y: rest[1].y }; updateCursor(); }
      }
      return;
    }
    if (pan && e.pointerId === pan.id) {
      take(e);
      endPan();
    }
  }

  function onAuxClick(e) {
    if (e.button === 1) { e.preventDefault(); }
  }

  // ---- wheel and Safari gestures ----

  function onWheel(e) {
    if (opts.wheel === false) { return; }
    e.preventDefault();
    const r = rect();
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; }
    else if (e.deltaMode === 2) { dx *= r.width; dy *= r.height; }
    const zoom = e.ctrlKey || e.metaKey || opts.wheel === 'zoom';
    if (zoom) {
      const notch = Math.abs(dy) >= 50 && Number.isInteger(e.deltaY);
      if (notch) {
        zoomBy(dy > 0 ? 1 / 1.25 : 1.25, e, { animate: true });
      } else {
        zoomBy(Math.exp(-clamp(dy, -50, 50) * 0.01), e);
      }
      return;
    }
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    panBy(-dx, -dy);
  }

  function onGestureStart(e) { e.preventDefault(); safari = { scale }; }
  function onGestureChange(e) {
    e.preventDefault();
    if (!safari) { safari = { scale }; }
    zoomTo(safari.scale * e.scale, e);
  }
  function onGestureEnd(e) { e.preventDefault(); safari = null; }

  // ---- keys ----

  function onKeyDown(e) {
    if (opts.keyboard === false || e.code !== 'Space' || isTyping(e.target)) { return; }
    // only for the canvas: the pointer is over it, or nothing else (a button of a dialog …) has the focus
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const focusFree = !active || active === document.body || host.contains(active);
    if (!pointerInside && !focusFree) { return; }
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; updateCursor(); }
  }

  function onKeyUp(e) {
    if (e.code !== 'Space') { return; }
    if (spaceDown) { spaceDown = false; updateCursor(); }
  }

  function onBlur() {
    spaceDown = false;
    endPan();
    touches.clear();
    if (gesture) { gesture = null; emit('gesture', { phase: 'end' }); }
    updateCursor();
  }

  let pointerInside = false;
  const onEnter = () => { pointerInside = true; };
  const onLeave = () => { pointerInside = false; };

  const keyTarget = opts.keyTarget ?? (typeof window !== 'undefined' ? window : null);
  host.addEventListener('pointerenter', onEnter);
  host.addEventListener('pointerleave', onLeave);
  host.addEventListener('pointerdown', onPointerDown, { capture: true });
  host.addEventListener('pointermove', onPointerMove, { capture: true });
  host.addEventListener('pointerup', onPointerUp, { capture: true });
  host.addEventListener('pointercancel', onPointerUp, { capture: true });
  host.addEventListener('auxclick', onAuxClick);
  host.addEventListener('wheel', onWheel, { passive: false });
  host.addEventListener('gesturestart', onGestureStart);
  host.addEventListener('gesturechange', onGestureChange);
  host.addEventListener('gestureend', onGestureEnd);
  keyTarget?.addEventListener('keydown', onKeyDown);
  keyTarget?.addEventListener('keyup', onKeyUp);
  keyTarget?.addEventListener('blur', onBlur);

  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
      if (pendingFit && rect().width >= 2 && rect().height >= 2) {
        const [box, options] = pendingFit;
        pendingFit = null;
        zoomToFit(box, options);
      } else {
        emit('view', { x, y, scale, resize: true });
      }
    })
    : null;
  resizeObserver?.observe(host);
  render();

  return {
    svg,
    content,
    overlay,
    get x() { return x; },
    get y() { return y; },
    get scale() { return scale; },
    get zoomPercent() { return scale * 100; },
    get minZoom() { return minZoom; },
    get maxZoom() { return maxZoom; },
    get width() { return rect().width; },
    get height() { return rect().height; },
    get panning() { return !!pan || !!gesture; },
    get spacePressed() { return spaceDown; },
    get handTool() { return handTool; },
    set handTool(on) { handTool = !!on; updateCursor(); },
    setView,
    zoomTo,
    zoomBy,
    zoomToFit,
    centerOn,
    panBy,
    screenToDoc,
    docToScreen,
    localToDoc,
    docToLocal,
    visibleBox,
    /** Listens to 'view' { x, y, scale, resize? }, 'gesture' { phase }, 'panstart', 'panend'; returns the function that stops it. */
    on(name, fn) {
      if (!listeners.has(name)) { listeners.set(name, new Set()); }
      listeners.get(name).add(fn);
      return () => listeners.get(name)?.delete(fn);
    },
    /** Tells listeners the host changed size (without a ResizeObserver). */
    resize() {
      if (pendingFit) { const [box, options] = pendingFit; pendingFit = null; zoomToFit(box, options); return; }
      emit('view', { x, y, scale, resize: true });
    },
    destroy() {
      stopAnimation();
      resizeObserver?.disconnect();
      host.removeEventListener('pointerenter', onEnter);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('pointerdown', onPointerDown, { capture: true });
      host.removeEventListener('pointermove', onPointerMove, { capture: true });
      host.removeEventListener('pointerup', onPointerUp, { capture: true });
      host.removeEventListener('pointercancel', onPointerUp, { capture: true });
      host.removeEventListener('auxclick', onAuxClick);
      host.removeEventListener('wheel', onWheel, { passive: false });
      host.removeEventListener('gesturestart', onGestureStart);
      host.removeEventListener('gesturechange', onGestureChange);
      host.removeEventListener('gestureend', onGestureEnd);
      keyTarget?.removeEventListener('keydown', onKeyDown);
      keyTarget?.removeEventListener('keyup', onKeyUp);
      keyTarget?.removeEventListener('blur', onBlur);
      listeners.clear();
      if (ownSvg) { svg.remove(); } else { content.remove(); overlay.remove(); }
    },
  };
}
