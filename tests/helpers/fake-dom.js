/** A small fake DOM for view tests: enough of document and window for the app's views to render and be searched. */

export function makeFakeDom() {
  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() { return this.childNodes[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n instanceof FakeNode) this.appendChild(n);
        else if (n != null) this.appendChild(new FakeText(String(n)));
      }
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    replaceChildren(...nodes) {
      this.childNodes = [];
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
  }

  class FakeText extends FakeNode {
    constructor(text) {
      super(3);
      this.textContent = text;
    }
  }

  class FakeClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
    add(...names) { const s = this._set(); for (const n of names) s.add(n); this.el.className = [...s].join(' '); }
    remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this.el.className = [...s].join(' '); }
    toggle(name, force) {
      const s = this._set();
      const on = force === undefined ? !s.has(name) : Boolean(force);
      if (on) s.add(name); else s.delete(name);
      this.el.className = [...s].join(' ');
      return on;
    }
    contains(name) { return this._set().has(name); }
  }

  class FakeElement extends FakeNode {
    constructor(tag) {
      super(1);
      this.tagName = String(tag).toUpperCase();
      this.nodeName = this.tagName;
      this.className = '';
      this.classList = new FakeClassList(this);
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this.hidden = false;
      this.open = false;
      this.value = '';
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs[k] = str;
      if (k === 'open') this.open = true;
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'open') this.open = false;
      if (k === 'hidden') this.hidden = false;
    }
    getAttribute(k) {
      if (Object.prototype.hasOwnProperty.call(this.attrs, k)) return this.attrs[k];
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel];
      }
      return null;
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    removeEventListener(type, fn) {
      if (!this.listeners[type]) return;
      this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
    }
    dispatchEvent(evt) {
      const event = { target: this, preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of [...(this.listeners[event.type] || [])]) fn(event);
      return event;
    }
    click() {
      return this.dispatchEvent({ type: 'click', target: this, currentTarget: this });
    }
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
    set textContent(v) { this.childNodes = [new FakeText(String(v))]; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.childNodes) {
        if (c instanceof FakeElement) c.findAll(pred, out);
      }
      return out;
    }
    find(pred) { return this.findAll(pred)[0] || null; }
  }

  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  documentElement.appendChild(body);
  const doc = {
    body,
    documentElement,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeText(String(text)),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const win = {
    location: { origin: 'https://natal.unforced.dev', href: 'https://natal.unforced.dev/bond', pathname: '/bond', search: '', hash: '' },
    history: { state: null, replaceState() {}, pushState() {} },
    document: doc,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener() {},
    removeEventListener() {}
  };
  return { doc, win, body, FakeNode, FakeElement };
}

export function withFakeDom(fn) {
  const { doc, win, body, FakeNode, FakeElement } = makeFakeDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevMatchMedia = globalThis.matchMedia;
  const prevElement = globalThis.Element;
  const prevNode = globalThis.Node;
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.requestAnimationFrame = () => 0;
  globalThis.matchMedia = win.matchMedia;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeNode;
  const restore = () => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.matchMedia = prevMatchMedia;
    globalThis.Element = prevElement;
    globalThis.Node = prevNode;
  };
  let out;
  try {
    out = fn({ doc, win, body });
  } catch (err) {
    restore();
    throw err;
  }
  // An async test keeps the fake DOM until it is done.
  if (typeof out?.then === 'function') return out.finally(restore);
  restore();
  return out;
}
