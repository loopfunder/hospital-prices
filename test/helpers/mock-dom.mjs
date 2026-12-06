// Minimal DOM stand-in for running the generated index.html script under node:vm.

export function createMockDom(initialUrl) {
  const elements = new Map();
  const urlObj = new URL(initialUrl);
  const historyCalls = [];
  const clipboardWrites = [];
  const windowListeners = new Map();

  function makeClassList(el) {
    const set = new Set();
    return {
      add(cls) { set.add(cls); },
      remove(cls) { set.delete(cls); },
      contains(cls) { return set.has(cls); },
      toggle(cls, force) {
        if (force === undefined) {
          if (set.has(cls)) { set.delete(cls); return false; }
          set.add(cls); return true;
        }
        if (force) set.add(cls);
        else set.delete(cls);
        return Boolean(force);
      }
    };
  }

  function makeElement(tag, id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value: '',
      checked: false,
      type: '',
      className: '',
      textContent: '',
      _innerHTML: '',
      children,
      classList: null,
      set innerHTML(html) {
        el._innerHTML = String(html);
      },
      get innerHTML() {
        return el._innerHTML;
      },
      appendChild(child) {
        children.push(child);
        if (tag === 'select' && children.length === 1 && !el.value) {
          el.value = child.value;
        }
        return child;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatchEvent(type) {
        const results = [];
        for (const fn of listeners.get(type) || []) {
          results.push(await fn({ type, target: el }));
        }
        return results;
      },
      querySelectorAll(selector) {
        const found = [];
        function walk(node) {
          for (const c of node.children) {
            if (selector === 'input[type="checkbox"]' && c.tagName === 'INPUT' && c.type === 'checkbox') {
              found.push(c);
            }
            walk(c);
          }
        }
        walk(el);
        return found;
      }
    };
    el.classList = makeClassList(el);
    if (id) elements.set(id, el);
    return el;
  }

  // Register static DOM IDs from index.html
  for (const id of [
    'tab-single',
    'tab-compare',
    'tab-coverage',
    'view-single',
    'view-compare',
    'view-coverage',
    'hospital-select',
    'procedure-select',
    'compare-procedure-select',
    'compare-metro-select',
    'compare-city-select',
    'compare-hospital-picker',
    'compare-clear-btn',
    'compare-filter-summary',
    'copy-share-link',
    'share-native',
    'link-notice',
    'page-heading',
    'share-status',
    'single-proc-summary',
    'single-metrics',
    'single-provenance',
    'compare-proc-summary',
    'compare-tbody',
    'compare-chart-metric',
    'save-compare-chart',
    'open-compare-card-link',
    'compare-chart-spread',
    'compare-chart-bars',
    'compare-chart-caption',
    'compare-chart-status',
    'open-slots-callout',
    'coverage-tbody'
  ]) {
    const tag = id.includes('select') ? 'select' : id.includes('tbody') ? 'tbody' : 'div';
    const el = makeElement(tag, id);
    if (id === 'view-compare' || id === 'view-coverage') el.classList.add('hidden');
  }

  const locationObj = {
    get origin() { return urlObj.origin; },
    get pathname() { return urlObj.pathname; },
    get search() { return urlObj.search; },
    get hash() { return urlObj.hash; }
  };

  const historyObj = {
    pushState(_s, _t, next) {
      const updated = new URL(next, urlObj.origin);
      urlObj.pathname = updated.pathname;
      urlObj.search = updated.search;
      urlObj.hash = updated.hash;
      historyCalls.push({ method: 'pushState', url: next });
    },
    replaceState(_s, _t, next) {
      const updated = new URL(next, urlObj.origin);
      urlObj.pathname = updated.pathname;
      urlObj.search = updated.search;
      urlObj.hash = updated.hash;
      historyCalls.push({ method: 'replaceState', url: next });
    }
  };

  const windowObj = {
    location: locationObj,
    history: historyObj,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    triggerPopstate(nextUrl) {
      const updated = new URL(nextUrl, urlObj.origin);
      urlObj.pathname = updated.pathname;
      urlObj.search = updated.search;
      urlObj.hash = updated.hash;
      for (const fn of windowListeners.get('popstate') || []) {
        fn({ type: 'popstate' });
      }
    }
  };

  const documentObj = {
    title: '',
    getElementById(id) {
      return elements.get(id) || null;
    },
    createElement(tag) {
      return makeElement(tag);
    }
  };

  return {
    elements,
    historyCalls,
    clipboardWrites,
    windowObj,
    documentObj,
    navigatorObj: {
      clipboard: {
        async writeText(txt) {
          clipboardWrites.push(txt);
        }
      }
    }
  };
}

