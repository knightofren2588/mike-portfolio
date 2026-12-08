// A very small stand-in for the browser DOM: just enough for the Command Center's own helpers (dom.js h(), modal.js) to build and open
// real forms inside `node --test`, with no browser and no dependencies. It records anything the page's Content-Security-Policy
// (style-src 'self') would refuse: a <style> element or a style="" attribute.

class FNode {
  constructor() { this.parentNode = null; this.childNodes = []; }
  get firstChild() { return this.childNodes[0] || null; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this; this.childNodes.push(child); return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i !== -1) this.childNodes.splice(i, 1);
    child.parentNode = null; return child;
  }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
}

class FText extends FNode {
  constructor(data) { super(); this.data = String(data); }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}

// Supports the selectors the app uses: "tag", ".class", "#id" and comma lists of those.
function matches(el, selector) {
  return selector.split(',').map((s) => s.trim()).some((s) => {
    if (s[0] === '.') return el.className.split(/\s+/).includes(s.slice(1));
    if (s[0] === '#') return el.getAttribute('id') === s.slice(1);
    return el.tagName === s.toUpperCase();
  });
}

export class FElement extends FNode {
  constructor(tag, doc) {
    super();
    this.ownerDocument = doc; this.tagName = tag.toUpperCase();
    this.attributes = new Map(); this.listeners = {};
    this.className = ''; this.value = ''; this.disabled = false; this.checked = false;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'style') this.ownerDocument.cspViolations.push('style attribute on <' + this.tagName.toLowerCase() + '>');
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatch(type, extra) {
    const event = { type, target: this, currentTarget: this, key: '', shiftKey: false, preventDefault() {}, ...(extra || {}) };
    for (const fn of (this.listeners[type] || []).slice()) fn(event);
  }
  click() { if (!this.disabled) this.dispatch('click'); }
  focus() { this.ownerDocument.activeElement = this; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v !== '' && v !== null && v !== undefined) this.appendChild(new FText(v));
  }
  get classList() {
    const el = this;
    const list = () => el.className.split(/\s+/).filter(Boolean);
    return {
      add: (c) => { if (!list().includes(c)) el.className = list().concat(c).join(' '); },
      remove: (c) => { el.className = list().filter((x) => x !== c).join(' '); },
      contains: (c) => list().includes(c),
      toggle: (c, on) => { const has = list().includes(c); const want = on === undefined ? !has : !!on; if (want && !has) el.classList.add(c); if (!want && has) el.classList.remove(c); return want; }
    };
  }
  descendants() { return this.childNodes.flatMap((c) => (c instanceof FElement ? [c, ...c.descendants()] : [])); }
  querySelectorAll(selector) { return this.descendants().filter((e) => matches(e, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

export function installFakeDom() {
  const doc = new FNode();
  doc.cspViolations = [];
  doc.createElement = (tag) => {
    if (String(tag).toLowerCase() === 'style') doc.cspViolations.push('<style> element');
    return new FElement(tag, doc);
  };
  doc.createTextNode = (text) => new FText(text);
  doc.body = new FElement('body', doc);
  doc.activeElement = doc.body;
  doc.listeners = {};
  doc.addEventListener = (type, fn) => { (doc.listeners[type] = doc.listeners[type] || []).push(fn); };
  doc.removeEventListener = (type, fn) => { doc.listeners[type] = (doc.listeners[type] || []).filter((f) => f !== fn); };
  doc.contains = (node) => doc.body.contains(node);
  globalThis.document = doc;
  globalThis.Node = FNode;
  if (!globalThis.window) globalThis.window = {};
  return doc;
}

/** Empties the page between tests. */
export function resetPage(doc) {
  for (const c of doc.body.childNodes.slice()) doc.body.removeChild(c);
  doc.body.className = ''; doc.listeners = {}; doc.cspViolations.length = 0; doc.activeElement = doc.body;
}
