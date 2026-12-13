// The page of a shared project (/s/{token}): the plans read-only in 2D (view2d.js) and 3D (view3d.js, loaded when it is first shown).
import { createStore } from './store.js';
import { createView2d } from './view2d.js';

const root = document.querySelector('[data-viewer]');
const token = document.querySelector('[data-token]')?.dataset.token;

if (root && token) {
  const res = await fetch(`/s/${token}/plans`, { headers: { Accept: 'application/json' } });
  const data = res.ok ? await res.json() : { floors: [] };
  const floors = data.floors || [];
  let current = floors[0];
  const store = createStore({ plan: current?.plan, floor: floorOf(current), readonly: true });
  const host2d = root.querySelector('[data-viewer-2d]');
  const host3d = root.querySelector('[data-viewer-3d]');
  const view2d = createView2d(host2d, store, { readonly: true, imageUrl: () => '' });
  let view3d = null;
  let mode = '2d';

  function floorOf(f) { return f ? { id: f.id, name: f.name, level: f.level, ceiling: f.ceiling, wallThickness: 12 } : { id: 0, name: '', level: 0, ceiling: 250, wallThickness: 12 }; }

  async function setMode(next) {
    mode = next;
    root.querySelectorAll('[data-viewer-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.viewerMode === next)));
    host2d.hidden = next !== '2d';
    host3d.hidden = next !== '3d';
    if (next === '3d') {
      if (!view3d) {
        const m = await import('./view3d.js');
        view3d = await m.createView3d(host3d, store, { readonly: true, onSelect: () => {}, onStatus: () => {} });
      }
      view3d.activate(true);
    } else {
      view3d?.activate(false);
      view2d.resize();
      view2d.zoomToFit();
    }
  }

  root.addEventListener('click', e => {
    const m = e.target.closest('[data-viewer-mode]');
    if (m) { setMode(m.dataset.viewerMode); return; }
    const f = e.target.closest('[data-floor]');
    if (f) {
      current = floors.find(x => String(x.id) === f.dataset.floor) || current;
      root.querySelectorAll('[data-floor]').forEach(b => b.setAttribute('aria-pressed', String(b === f)));
      store.replace(current.plan, { floor: floorOf(current), saved: true });
      requestAnimationFrame(() => { if (mode === '2d') { view2d.zoomToFit(); } else { view3d?.resetCamera(); } });
    }
  });

  requestAnimationFrame(() => view2d.zoomToFit());
}
