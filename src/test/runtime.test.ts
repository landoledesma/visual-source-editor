import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { JSDOM } from 'jsdom';

const runtime = readFileSync(resolve(__dirname, '../../src/client/visualEditor.js'), 'utf8');
const instances: JSDOM[] = [];
function setup(markup = '<h1 class="hero">Tu negocio ya tiene los datos. <span class="block">Ahora dale inteligencia.</span></h1>') {
  const dom = new JSDOM(`<!doctype html><body>${markup}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true });
  instances.push(dom);
  const win = dom.window;
  const document = win.document;
  const posts: any[] = [];
  let render = () => {};
  win.requestAnimationFrame = (callback: any) => { render = callback; return 1; };
  win.postMessage = (message: any) => posts.push(message.payload);
  Object.defineProperty(win.HTMLElement.prototype, 'isContentEditable', { get() {
    return this.closest('[contenteditable]')?.getAttribute('contenteditable') !== undefined &&
      ['true', '', 'plaintext-only'].includes(this.closest('[contenteditable]')?.getAttribute('contenteditable'));
  } });
  win.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 80, left: 10, bottom: 130, right: 610, width: 600, height: 50, x: 10, y: 80, toJSON() {} });
  win.eval(runtime);
  function edit(node: Node, legacy = false) {
    if (legacy) {
      (document as any).caretPositionFromPoint = undefined;
      (document as any).caretRangeFromPoint = () => ({ startContainer: node });
    } else {
      (document as any).caretPositionFromPoint = () => ({ offsetNode: node, offset: 2 });
    }
    node.parentElement!.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, clientX: 40, clientY: 100 }));
    render();
    return document.querySelector('[data-vse-editing]') as HTMLElement;
  }
  function key(value: string) {
    document.querySelector('[data-vse-editing]')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: value, bubbles: true }));
  }
  function host(payload: any) {
    win.dispatchEvent(new win.MessageEvent('message', { data: { source: 'visual-source-editor-host', payload } }));
  }
  return { document, win, posts, edit, key, host, render: () => render() };
}
afterEach(() => { instances.splice(0).forEach((dom) => dom.window.close()); });

describe('inline runtime on a real DOM tree', () => {
  it('commits only the clicked direct Text node, preserving the original node and child markup', () => {
    const app = setup();
    const heading = app.document.querySelector('h1')!;
    const originalNode = heading.firstChild!;
    const span = heading.querySelector('span')!;
    const childMarkup = span.outerHTML;
    const wrapper = app.edit(originalNode);
    assert.ok(wrapper);
    wrapper.textContent = 'Una frase nueva.';
    app.key('Enter');
    assert.equal(app.document.querySelector('[data-vse-editing]'), null);
    assert.equal(heading.firstChild, originalNode);
    assert.equal(originalNode.textContent, 'Una frase nueva. ');
    assert.equal(heading.querySelector('span'), span);
    assert.equal(span.outerHTML, childMarkup);
    assert.equal(heading.className, 'hero');
    const change = app.posts.find((message) => message.type === 'textChanged');
    assert.equal(change.oldText, 'Tu negocio ya tiene los datos.');
    assert.equal(change.element.text, 'Tu negocio ya tiene los datos. Ahora dale inteligencia.');
    assert.deepEqual(JSON.parse(JSON.stringify(change.element.textNode)), {
      index: 0, text: 'Tu negocio ya tiene los datos.', previousText: '', nextText: 'Ahora dale inteligencia.',
    });
    assert.equal(app.document.querySelector('.vse-toolbar')!.getAttribute('style')?.includes('display: flex'), true);
  });

  it('edits the span separately through caretRangeFromPoint and saves on blur', async () => {
    const app = setup();
    const heading = app.document.querySelector('h1')!;
    const first = heading.firstChild!.textContent;
    const span = heading.querySelector('span')!;
    const wrapper = app.edit(span.firstChild!, true);
    wrapper.textContent = 'Inteligencia nueva.';
    wrapper.blur();
    wrapper.dispatchEvent(new app.win.FocusEvent('focusout', { bubbles: true }));
    await new Promise((resolve) => queueMicrotask(resolve as () => void));
    assert.equal(heading.firstChild!.textContent, first);
    assert.equal(span.className, 'block');
    assert.equal(span.textContent, 'Inteligencia nueva.');
    assert.equal(span.childElementCount, 0);
    assert.equal(app.posts.find((message) => message.type === 'textChanged').element.tag, 'span');
  });

  it('Escape restores exact text and structure without requesting a source edit', () => {
    const app = setup();
    const heading = app.document.querySelector('h1')!;
    const original = heading.outerHTML;
    app.edit(heading.firstChild!).textContent = 'Canceled';
    app.key('Escape');
    assert.equal(heading.outerHTML, original);
    assert.equal(app.posts.some((message) => message.type === 'textChanged'), false);
  });

  it('rolls back a rejected/dynamic edit only on that Text node', () => {
    const app = setup();
    const heading = app.document.querySelector('h1')!;
    const original = heading.outerHTML;
    app.edit(heading.firstChild!).textContent = 'Rejected';
    app.key('Enter');
    const change = app.posts.find((message) => message.type === 'textChanged');
    app.host({ type: 'operationResult', requestId: change.requestId, success: false, message: 'Dynamic content' });
    assert.equal(heading.outerHTML, original);
    assert.equal(app.document.querySelector('[contenteditable]'), null);
    const button = app.document.querySelector('button[data-action="reference"]') as HTMLElement;
    assert.equal(button.textContent, 'Open Source');
    button.click();
    assert.equal(app.posts.at(-1).type, 'referenceSelected');
    assert.equal(app.posts.at(-1).element.tag, 'h1');
  });

  it('keeps Open Source available when no editable text exists', () => {
    const app = setup('<div class="card"><img src="example.png"></div>');
    const element = app.document.querySelector('.card')!;
    (app.document as any).caretPositionFromPoint = () => null;
    element.dispatchEvent(new app.win.MouseEvent('dblclick', { bubbles: true }));
    assert.equal(app.document.querySelector('[data-vse-editing]'), null);
    (app.document.querySelector('button[data-action="reference"]') as HTMLElement).click();
    assert.equal(app.posts.at(-1).element.classes, 'card');
  });

  it('does not edit a caret node outside the actual pointer target', () => {
    const app = setup('<h1>First</h1><p>Second</p>');
    (app.document as any).caretPositionFromPoint = () => ({ offsetNode: app.document.querySelector('p')!.firstChild });
    app.document.querySelector('h1')!.dispatchEvent(new app.win.MouseEvent('dblclick', { bubbles: true }));
    assert.equal(app.document.querySelector('[data-vse-editing]'), null);
  });

  it('sends the second direct text index and restores on edit-mode exit', () => {
    const app = setup('<p>Same <b>middle</b> Same</p>');
    const paragraph = app.document.querySelector('p')!;
    const original = paragraph.outerHTML;
    app.edit(paragraph.lastChild!).textContent = 'Changed';
    const selected = app.posts.filter((message) => message.type === 'elementSelected').at(-1);
    assert.equal(selected.element.textNode.index, 1);
    assert.equal(selected.element.textNode.previousText, 'middle');
    app.host({ type: 'setEditMode', enabled: false });
    assert.equal(paragraph.outerHTML, original);
    assert.equal(app.document.querySelector('[data-vse-editing]'), null);
  });

  it('does not write source or retain a wrapper if HMR removes the editing element', () => {
    const app = setup();
    const heading = app.document.querySelector('h1')!;
    app.edit(heading.firstChild!).textContent = 'Stale';
    heading.remove();
    app.win.document.dispatchEvent(new app.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(heading.querySelector('[data-vse-editing]'), null);
    assert.equal(app.posts.some((message) => message.type === 'textChanged'), false);
  });
});
