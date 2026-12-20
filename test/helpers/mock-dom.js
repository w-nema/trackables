/**
 * Lightweight zero-dependency DOM / Window / Storage / Observer mock for deterministic Node tests.
 */

export function matchesSimpleSelector(element, selector) {
  if (!element || typeof selector !== "string") return false;
  const groups = selector.split(",").map((s) => s.trim()).filter(Boolean);
  for (const group of groups) {
    const parts = group.split(/\s+/).filter(Boolean);
    if (matchesDescendantChain(element, parts, parts.length - 1)) {
      return true;
    }
  }
  return false;
}

function matchesSingleCompound(el, compound) {
  if (!el) return false;
  let rest = compound;

  // Attribute selectors like [data-action="buy"] or [href]
  const attrMatches = [...rest.matchAll(/\[([A-Za-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)];
  for (const m of attrMatches) {
    const attrName = m[1];
    const expected = m[2] ?? m[3] ?? m[4];
    const actual = el.getAttribute(attrName);
    if (actual === null) return false;
    if (expected !== undefined && actual !== expected) return false;
  }
  rest = rest.replace(/\[[^\]]*\]/g, "");

  // IDs
  for (const m of rest.matchAll(/#([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    if (el.id !== m[1]) return false;
  }

  // Classes
  for (const m of rest.matchAll(/\.([A-Za-z_-][A-Za-z0-9_-]*)/g)) {
    if (!el.classList.has(m[1])) return false;
  }

  // Tag
  const tagMatch = rest.match(/^([A-Za-z][A-Za-z0-9-]*)/);
  if (tagMatch && el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) {
    return false;
  }

  return true;
}

function matchesDescendantChain(el, parts, idx) {
  if (!matchesSingleCompound(el, parts[idx])) return false;
  if (idx === 0) return true;
  let parent = el.parentElement;
  while (parent) {
    if (matchesDescendantChain(parent, parts, idx - 1)) return true;
    parent = parent.parentElement;
  }
  return false;
}

export class MockElement {
  constructor(tagName, { id = "", classes = [], attrs = {}, dataset = {}, props = {} } = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.classList = new Set(classes);
    this._attrs = new Map(Object.entries(attrs));
    if (id) this._attrs.set("id", id);
    if (classes.length) this._attrs.set("class", classes.join(" "));
    this.dataset = { ...dataset };
    this.parentElement = null;
    this.children = [];
    Object.assign(this, props);
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name) {
    if (this._attrs.has(name)) return this._attrs.get(name);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z0-9])/gi, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return null;
  }

  setAttribute(name, value) {
    this._attrs.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "class") this.classList = new Set(String(value).trim().split(/\s+/).filter(Boolean));
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

export class MockEventTarget {
  constructor() {
    this.listeners = [];
  }

  addEventListener(type, listener, options = {}) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture, options });
  }

  removeEventListener(type, listener, options = {}) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.listeners = this.listeners.filter(
      (entry) => !(entry.type === type && entry.listener === listener && entry.capture === capture)
    );
  }

  dispatchEvent(event) {
    const matching = this.listeners.filter((entry) => entry.type === event.type);
    for (const entry of matching) {
      entry.listener(event);
    }
  }
}

export function createMockEnv(pathname = "/") {
  const win = new MockEventTarget();
  const doc = new MockEventTarget();

  win.location = { pathname };
  doc.location = win.location;
  doc.visibilityState = "visible";
  doc.documentElement = new MockElement("html");
  doc.body = new MockElement("body");
  doc.documentElement.appendChild(doc.body);

  doc.querySelectorAll = (selector) => {
    const results = [];
    const walk = (node) => {
      if (matchesSimpleSelector(node, selector)) {
        results.push(node);
      }
      for (const child of node.children) {
        walk(child);
      }
    };
    walk(doc.documentElement);
    return results;
  };

  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    _map: store
  };

  const intersectionObservers = [];
  class MockIntersectionObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = new Set();
      this.disconnected = false;
      intersectionObservers.push(this);
    }
    observe(el) {
      this.observed.add(el);
    }
    unobserve(el) {
      this.observed.delete(el);
    }
    disconnect() {
      this.disconnected = true;
      this.observed.clear();
    }
    trigger(entries) {
      this.callback(entries, this);
    }
  }

  const mutationObservers = [];
  class MockMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      mutationObservers.push(this);
    }
    observe(target, opts) {
      this.target = target;
      this.opts = opts;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(records = []) {
      this.callback(records, this);
    }
  }

  return {
    win,
    doc,
    storage,
    IntersectionObserver: MockIntersectionObserver,
    MutationObserver: MockMutationObserver,
    intersectionObservers,
    mutationObservers
  };
}
