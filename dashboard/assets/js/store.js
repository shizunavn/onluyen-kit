/**
 * Tiny observable store. No DOM access; Node-testable.
 */

export function createStore(initial = {}) {
  let state = initial;
  const listeners = new Set();

  function get() {
    return state;
  }

  function set(patch) {
    if (isPlainObject(state) && isPlainObject(patch)) {
      state = { ...state, ...patch };
    } else {
      state = patch;
    }
    for (const listener of Array.from(listeners)) listener(state);
    return state;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return { get, set, subscribe };
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
