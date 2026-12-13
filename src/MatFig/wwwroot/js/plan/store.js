// The state of the editor: the plan of one floor, the selection, undo and redo. The 2D view, the 3D view and the inspector listen; only the store changes the plan.
//
//   const store = createStore({ plan, floor, readonly });
//   store.update(p => { p.walls.push(wall); }, 'Wall');            one step that can be undone
//   store.begin(); store.preview(p => { ... }); store.commit('Move');   a drag: previews from the same base, one undo step at the end (cancel() goes back)
//   store.replace(plan, { undoable: true, label: 'AI' });            a whole new plan (the AI, a reload after a conflict)
//   store.subscribe(e => { ... });   e.type: 'plan' (committed change) | 'preview' (during a drag) | 'selection' | 'floor' | 'history'
//
// The listeners get the event; they read store.plan themselves. A preview never reaches the undo stack nor the server (the editor saves on 'plan').
import { normalizePlan, clonePlan, removeIds, findById } from './model.js';

const MAX_UNDO = 100;

export function createStore({ plan, floor, readonly = false }) {
  let current = normalizePlan(plan);
  let selection = [];
  let base = null;            // the plan when a drag began
  let version = 0;            // goes up with every committed change (the editor saves when it differs from the saved one)
  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();

  const emit = (type, extra = {}) => { for (const fn of [...listeners]) { fn({ type, ...extra }); } };

  function keepSelectionValid() {
    const before = selection.length;
    selection = selection.filter(id => findById(current, id));
    if (selection.length !== before) { emit('selection'); }
  }

  function push(previous, label) {
    undoStack.push({ plan: previous, label, selection: [...selection] });
    if (undoStack.length > MAX_UNDO) { undoStack.shift(); }
    redoStack.length = 0;
  }

  const store = {
    get plan() { return current; },
    get selection() { return selection; },
    get version() { return version; },
    get readonly() { return readonly; },
    /** { id, name, level, ceiling (cm), wallThickness (cm) } of the floor being edited. */
    floor: { ...floor },

    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Selects these ids (add: to the selection, toggle with add on a selected id). */
    select(ids, { add = false } = {}) {
      const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
      if (add) {
        const next = new Set(selection);
        for (const id of list) { if (next.has(id)) { next.delete(id); } else { next.add(id); } }
        selection = [...next];
      } else {
        selection = [...new Set(list)];
      }
      emit('selection');
    },

    isSelected(id) { return selection.includes(id); },

    /** One change that can be undone: the mutator changes a copy of the plan. Returns false (and changes nothing) when it returns false. */
    update(mutator, label = '') {
      if (readonly) { return false; }
      const previous = current;
      const draft = clonePlan(current);
      if (mutator(draft) === false) { return false; }
      current = normalizePlan(draft);
      push(previous, label);
      version++;
      keepSelectionValid();
      emit('plan', { label });
      emit('history');
      return true;
    },

    /** Starts a drag: the previews start from the plan as it is now. */
    begin() {
      if (readonly) { return; }
      base = current;
    },

    get dragging() { return base !== null; },

    /** During a drag: the mutator changes a copy of the plan of begin() (not of the last preview). */
    preview(mutator) {
      if (readonly || base === null) { return; }
      const draft = clonePlan(base);
      if (mutator(draft) === false) { return; }
      current = normalizePlan(draft);
      emit('preview');
    },

    /** Ends a drag as one step that can be undone (nothing when nothing moved). */
    commit(label = '') {
      if (base === null) { return; }
      const previous = base;
      base = null;
      if (JSON.stringify(previous) === JSON.stringify(current)) { emit('plan', { label, unchanged: true }); return; }
      push(previous, label);
      version++;
      keepSelectionValid();
      emit('plan', { label });
      emit('history');
    },

    /** Ends a drag without a change. */
    cancel() {
      if (base === null) { return; }
      current = base;
      base = null;
      emit('plan', { unchanged: true });
    },

    /** A whole new plan. undoable: one step back to the plan before (the AI); else the history is cleared (a reload, another floor). */
    replace(plan, { undoable = false, label = '', floor: nextFloor = null, saved = false } = {}) {
      const previous = current;
      current = normalizePlan(plan);
      base = null;
      if (nextFloor) { store.floor = { ...nextFloor }; emit('floor'); }
      if (undoable) { push(previous, label); version++; } else { undoStack.length = 0; redoStack.length = 0; if (!saved) { version++; } }
      keepSelectionValid();
      emit('plan', { label, replaced: true, saved });
      emit('history');
    },

    /** Removes the selected objects (the openings of a removed wall go with it). */
    deleteSelection() {
      if (!selection.length) { return false; }
      const ids = [...selection];
      const done = store.update(p => removeIds(p, ids), 'Delete');
      if (done) { selection = []; emit('selection'); }
      return done;
    },

    get canUndo() { return undoStack.length > 0 && !readonly; },
    get canRedo() { return redoStack.length > 0 && !readonly; },
    get undoLabel() { return undoStack.at(-1)?.label || ''; },
    get redoLabel() { return redoStack.at(-1)?.label || ''; },

    undo() {
      if (!store.canUndo) { return; }
      const step = undoStack.pop();
      redoStack.push({ plan: current, label: step.label, selection: [...selection] });
      current = step.plan;
      selection = step.selection.filter(id => findById(current, id));
      version++;
      emit('plan', { label: step.label, undo: true });
      emit('selection');
      emit('history');
    },

    redo() {
      if (!store.canRedo) { return; }
      const step = redoStack.pop();
      undoStack.push({ plan: current, label: step.label, selection: [...selection] });
      current = step.plan;
      selection = step.selection.filter(id => findById(current, id));
      version++;
      emit('plan', { label: step.label, redo: true });
      emit('selection');
      emit('history');
    },
  };
  return store;
}
