import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import Module from 'node:module';
import * as path from 'node:path';
import type { ElementDescriptor } from '../types';

// Exercise the real extension, provider, resolver and editor against the VS Code API boundary.
class Position {
  constructor(public line: number, public character: number) {}
}
class Range {
  constructor(public start: Position, public end: Position) {}
  isEqual(other: Range) { return JSON.stringify(this) === JSON.stringify({ start: other.start, end: other.end }); }
}
class Uri {
  scheme = 'file';
  path: string;
  constructor(public fsPath: string) { this.path = fsPath.replace(/\\/g, '/'); }
  toString() { return `file://${this.path}`; }
  static file(value: string) { return new Uri(value); }
}
class Document {
  version = 1;
  isUntitled = false;
  saves = 0;
  constructor(public uri: Uri, public source: string) {}
  positionAt(offset: number) {
    const lines = this.source.slice(0, offset).split('\n');
    return new Position(lines.length - 1, lines.at(-1)!.length);
  }
  offsetAt(pos: Position) {
    return this.source.split('\n').slice(0, pos.line).reduce((sum, line) => sum + line.length + 1, 0) + pos.character;
  }
  getText(range?: Range) { return range ? this.source.slice(this.offsetAt(range.start), this.offsetAt(range.end)) : this.source; }
  async save() { this.saves++; return true; }
}
class WorkspaceEdit {
  edits: Array<{ uri: Uri; range: Range; text: string }> = [];
  replace(uri: Uri, range: Range, text: string) { this.edits.push({ uri, range, text }); }
}
const disposable = () => ({ dispose() {} });
const documents = new Map<string, Document>();
const commands = new Map<string, (...args: any[]) => any>();
const output: string[] = [];
const notices: string[] = [];
const messages: any[] = [];
const shows: any[] = [];
const searches: any[] = [];
const applied: WorkspaceEdit[] = [];
const urlInputs: unknown[] = [];
const fileDialogs: unknown[] = [];
const proxyTargets: string[] = [];
const staticTargets: Array<{ root: string; file: string }> = [];
let receive: (message: any) => void;
let pick: number | undefined;
let picks: any[] = [];
let chosenFile: Uri | undefined;
let failFocus = false;
let failShow = false;
let maxFiles = 1500;
let panel: any;
let subscriptions: any[] = [];
const workspace: any = {
  workspaceFolders: [], textDocuments: [],
  getConfiguration: () => ({ get: (name: string, fallback: any) => name === 'maxSourceFiles' ? maxFiles : fallback }),
  onDidDeleteFiles: disposable,
  getWorkspaceFolder: (uri: Uri) => workspace.workspaceFolders.find((folder: any) => uri.path.startsWith(folder.uri.path + '/')),
  findFiles: async (...args: any[]) => {
    searches.push(args);
    return [...documents.values()].filter((doc) => workspace.getWorkspaceFolder(doc.uri)).map((doc) => doc.uri).slice(0, args[2]);
  },
  fs: {
    stat: async (uri: Uri) => ({ mtime: documents.get(uri.toString())!.version, size: documents.get(uri.toString())!.source.length }),
    readFile: async (uri: Uri) => Buffer.from(documents.get(uri.toString())!.source),
  },
  openTextDocument: async (uri: Uri) => {
    const doc = documents.get(uri.toString());
    if (!doc) throw new Error('File not found');
    if (!workspace.textDocuments.includes(doc)) workspace.textDocuments.push(doc);
    return doc;
  },
  asRelativePath: (uri: Uri) => uri.path,
  applyEdit: async (edit: WorkspaceEdit) => {
    applied.push(edit);
    for (const item of edit.edits) {
      const doc = documents.get(item.uri.toString())!;
      doc.source = doc.source.slice(0, doc.offsetAt(item.range.start)) + item.text + doc.source.slice(doc.offsetAt(item.range.end));
      doc.version++;
    }
    return true;
  },
};
const windowApi: any = {
  activeTextEditor: undefined, visibleTextEditors: [],
  createOutputChannel: () => ({ appendLine: (line: string) => output.push(line), dispose() {} }),
  showInputBox: async (options: unknown) => { urlInputs.push(options); return 'http://localhost:5173'; },
  showOpenDialog: async (options: unknown) => { fileDialogs.push(options); return chosenFile ? [chosenFile] : undefined; },
  showInformationMessage: async (message: string) => notices.push(message),
  showWarningMessage: async (message: string) => notices.push(message),
  showErrorMessage: async (message: string) => notices.push(message),
  showQuickPick: async (items: any[]) => { picks = items; return pick === undefined ? undefined : items[pick]; },
  showTextDocument: async (document: Document, options: any) => {
    if (failShow) throw new Error('Editor unavailable');
    shows.push({ document, options });
    let editor = windowApi.visibleTextEditors.find((item: any) => item.document === document);
    if (!editor) {
      editor = { document, viewColumn: options.viewColumn, revealed: [], revealRange(range: Range, kind: number) { this.revealed.push({ range, kind }); } };
      windowApi.visibleTextEditors.push(editor);
    }
    editor.selection = options.selection;
    if (!failFocus) windowApi.activeTextEditor = editor;
    return editor;
  },
  createWebviewPanel: () => {
    let onDispose = () => {};
    panel = {
      viewColumn: 2, title: '',
      webview: { html: '', cspSource: 'test', options: {},
        onDidReceiveMessage: (callback: any) => { receive = callback; return disposable(); },
        postMessage: async (message: any) => { messages.push(message); return true; },
      },
      onDidDispose: (callback: any) => { onDispose = callback; return disposable(); },
      dispose: () => onDispose(), reveal() {},
    };
    return panel;
  },
};
const vscodeMock = {
  workspace, window: windowApi, Uri, Range, Selection: Range, WorkspaceEdit,
  ViewColumn: { One: 1, Beside: -2 }, TextEditorRevealType: { InCenter: 1 },
  commands: { registerCommand: (id: string, callback: any) => { commands.set(id, callback); return disposable(); } },
};
const moduleLoader = Module as any;
const originalLoad = moduleLoader._load;
moduleLoader._load = function (id: string, ...args: any[]) {
  return id === 'vscode' ? vscodeMock : originalLoad.call(this, id, ...args);
};
const { activate } = require('../extension') as typeof import('../extension');
const { SourceResolver } = require('../resolver/resolver') as typeof import('../resolver/resolver');
const { SourceEditor } = require('../editor/sourceEditor') as typeof import('../editor/sourceEditor');
const { openSourceCandidate } = require('../editor/sourceNavigator') as typeof import('../editor/sourceNavigator');
const { ReverseProxyServer } = require('../preview/proxyServer') as typeof import('../preview/proxyServer');
const { StaticPreviewServer } = require('../preview/staticServer') as typeof import('../preview/staticServer');
moduleLoader._load = originalLoad;
const realProxyStart = ReverseProxyServer.start;
const realStaticStart = StaticPreviewServer.start;

function add(name: string, source: string, open = false): Document {
  const doc = new Document(Uri.file(name), source);
  documents.set(doc.uri.toString(), doc);
  if (open) workspace.textDocuments.push(doc);
  return doc;
}
function selected(overrides: Partial<ElementDescriptor> = {}): ElementDescriptor {
  return { tag: 'h1', classes: 'hero', text: 'Tu negocio ya tiene los datos. Ahora dale inteligencia.', parentText: '', ...overrides };
}
const heading = '<h1 className="hero">\n  Tu negocio ya tiene los datos.\n  <span className="block">Ahora dale inteligencia.</span>\n</h1>';
const openCommand = 'visualSourceEditor.openSourceForSelectedElement';
const openPreviewCommand = 'visualSourceEditor.openPreview';
const openStaticHtmlCommand = 'visualSourceEditor.openStaticHtml';
function startHost() {
  activate({ subscriptions, asAbsolutePath: (value: string) => path.resolve(__dirname, '../..', value) } as any);
}
async function start() {
  startHost();
  pick = 1;
  await commands.get(openPreviewCommand)!();
  pick = undefined;
  receive({ type: 'ready' });
}
async function settled(predicate: () => boolean) {
  for (let index = 0; index < 100 && !predicate(); index++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(predicate(), 'host operation completed');
}
beforeEach(() => {
  documents.clear(); commands.clear(); subscriptions = [];
  for (const list of [output, notices, messages, shows, searches, applied, urlInputs, fileDialogs, proxyTargets, staticTargets]) list.length = 0;
  workspace.workspaceFolders = [{ uri: Uri.file('C:/app') }]; workspace.textDocuments = [];
  windowApi.activeTextEditor = undefined; windowApi.visibleTextEditors = [];
  pick = undefined; picks = []; failFocus = false; failShow = false; maxFiles = 1500;
  chosenFile = undefined; panel = undefined;
  ReverseProxyServer.start = async (target) => {
    proxyTargets.push(target.href);
    return { url: 'http://127.0.0.1:8123', port: 8123, label: target.href, dispose: async () => {} } as import('../preview/proxyServer').ReverseProxyServer;
  };
  StaticPreviewServer.start = async (root, file) => {
    staticTargets.push({ root, file });
    return { url: 'http://127.0.0.1:8124', port: 8124, label: file, dispose: async () => {} } as import('../preview/staticServer').StaticPreviewServer;
  };
});
afterEach(() => {
  subscriptions.forEach((item) => item.dispose());
  ReverseProxyServer.start = realProxyStart;
  StaticPreviewServer.start = realStaticStart;
});

describe('Open Preview command', () => {
  it('opens the active local HTML file through the static server', async () => {
    const doc = add('C:/app/pages/Guía.HTM', '<h1>Guide</h1>', true);
    windowApi.activeTextEditor = { document: doc };
    startHost();
    pick = 0;

    await commands.get(openPreviewCommand)!();

    assert.match(picks[0].label, /Open Guía\.HTM$/);
    assert.deepEqual(staticTargets, [{ root: 'C:/app', file: doc.uri.fsPath }]);
    assert.equal(urlInputs.length, 0);
    assert.equal(fileDialogs.length, 0);
    assert.equal(proxyTargets.length, 0);
    assert.match(panel.webview.html, /http:\/\/127\.0\.0\.1:8124/);
  });

  it('lets users choose a local HTML file when the browser tab is focused', async () => {
    workspace.workspaceFolders = [];
    const doc = add('C:/other/Guide.html', '<h1 class="hero">Guide</h1>');
    chosenFile = doc.uri;
    startHost();
    pick = 0;

    await commands.get(openPreviewCommand)!();

    assert.match(picks[0].label, /Choose an HTML file/);
    assert.equal(fileDialogs.length, 1);
    assert.equal(urlInputs.length, 0);
    assert.deepEqual(staticTargets, [{ root: path.dirname(doc.uri.fsPath), file: doc.uri.fsPath }]);
    assert.equal(workspace.textDocuments.length, 0);
    receive({ type: 'elementSelected', element: selected({ text: 'Guide' }) });
    await commands.get(openCommand)!();
    assert.equal(shows[0].document, doc);
  });

  it('connects to the entered localhost URL from the development server choice', async () => {
    await start();

    assert.match(picks[1].label, /Connect to a local development server/);
    assert.equal(urlInputs.length, 1);
    assert.deepEqual(proxyTargets, ['http://localhost:5173/']);
    assert.equal(fileDialogs.length, 0);
    assert.equal(staticTargets.length, 0);
  });

  it('opens neither server when the chooser is canceled', async () => {
    startHost();

    await commands.get(openPreviewCommand)!();

    assert.equal(urlInputs.length, 0);
    assert.equal(fileDialogs.length, 0);
    assert.equal(proxyTargets.length, 0);
    assert.equal(staticTargets.length, 0);
    assert.equal(panel, undefined);
  });

  it('keeps the file picker available through the direct Open Static HTML command', async () => {
    const doc = add('C:/app/index.html', '<h1>Guide</h1>', true);
    windowApi.activeTextEditor = { document: doc };
    chosenFile = Uri.file('C:/app/Alternate.html');
    startHost();

    await commands.get(openStaticHtmlCommand)!();

    assert.equal(picks.length, 0);
    assert.equal(fileDialogs.length, 1);
    assert.deepEqual(staticTargets, [{ root: 'C:/app', file: chosenFile.fsPath }]);
  });
});

describe('elementSelected → resolveElement → showTextDocument', () => {
  it('finds unopened workspace TSX and selects the entire heading through the palette command', async () => {
    const doc = add('C:/app/src/Hero.tsx', `export const Hero = () => (${heading});`);
    await start();
    assert.match(panel.webview.html, />Open Source<\/button>/);
    assert.equal(workspace.textDocuments.length, 0);
    receive({ type: 'elementSelected', element: selected() });
    await commands.get(openCommand)!();
    assert.equal(shows.length, 1);
    assert.equal(shows[0].document, doc);
    assert.equal(doc.getText(shows[0].options.selection), heading);
    assert.equal(shows[0].options.preserveFocus, false);
    assert.equal(shows[0].options.preview, false);
    assert.equal(doc.getText(windowApi.activeTextEditor.selection), heading);
    assert.equal(windowApi.activeTextEditor.revealed.length, 1);
    assert.equal(searches[0][0], '**/*.{html,htm,jsx,tsx,js,astro}');
    assert.match(output.join('\n'), /elementSelected.*\n.*resolver:element/s);
    assert.match(output.join('\n'), /roots=.*C:\/app/);
    assert.match(output.join('\n'), /focused and selected/);
  });

  it('focuses an already-open offscreen block in its existing editor group via the legacy alias', async () => {
    const doc = add('C:/app/src/Hero.tsx', `\n`.repeat(120) + `export const Hero = () => (${heading});`, true);
    await windowApi.showTextDocument(doc, { viewColumn: 3, selection: new Range(new Position(0, 0), new Position(0, 0)) });
    windowApi.activeTextEditor = undefined;
    await start();
    receive({ type: 'elementSelected', element: selected() });
    await commands.get('visualSourceEditor.referenceSelectedElement')!();
    assert.equal(shows.at(-1).options.viewColumn, 3);
    assert.equal(windowApi.activeTextEditor.selection.start.line, 120);
    assert.equal(doc.getText(windowApi.activeTextEditor.selection), heading);
  });

  it('routes the top bar and floating toolbar actions, including dynamic text', async () => {
    add('C:/app/Hero.tsx', 'export const Hero = () => <h1 className="hero">{title}</h1>;');
    await start();
    receive({ type: 'elementSelected', element: selected() });
    receive({ type: 'shellCommand', command: 'reference' });
    await settled(() => shows.length === 1);
    receive({ type: 'referenceSelected', element: selected() });
    await settled(() => shows.length === 2);
    assert.equal(applied.length, 0);
  });

  it('requires an explicit choice even when one candidate has a much higher score', async () => {
    add('C:/app/A.tsx', `export const A = () => (${heading.replace('className="hero"', 'id="primary" className="hero"')});`);
    const second = add('C:/app/B.tsx', 'export const B = () => <h1 className="hero">Another heading</h1>;');
    await start();
    receive({ type: 'elementSelected', element: selected({ id: 'primary' }) });
    await commands.get(openCommand)!();
    assert.equal(shows.length, 0);
    assert.equal(picks.length, 2);
    assert.match(picks[0].label, /A.tsx:1/);
    assert.match(picks[0].detail, /Tu negocio/);
    pick = 1;
    await commands.get(openCommand)!();
    assert.equal(shows[0].document, second);
  });

  it('does not treat empty classes as evidence and diagnoses a mismatched workspace', async () => {
    add('C:/app/Unrelated.html', '<h1>Something entirely different</h1>');
    await start();
    receive({ type: 'elementSelected', element: selected({ classes: '' }) });
    await commands.get(openCommand)!();
    assert.equal(shows.length, 0);
    assert.match(notices.join(' '), /Source not found in the current workspace.*Open the project folder/);
  });

  it('explains loose-file scope, then safely uses a matching open document outside the workspace', async () => {
    workspace.workspaceFolders = [];
    await start();
    receive({ type: 'elementSelected', element: selected() });
    await commands.get(openCommand)!();
    assert.match(notices.join(' '), /No project folder is open/);
    const doc = add('C:/other/Hero.tsx', `export const Hero = () => (${heading});`, true);
    await commands.get(openCommand)!();
    assert.equal(shows[0].document, doc);
    assert.match(messages.at(-1).message, /outside the current workspace/);
  });

  it('reports failed focus separately from resolution and retries the actual source group', async () => {
    add('C:/app/Hero.tsx', `export const Hero = () => (${heading});`);
    failFocus = true;
    await start();
    receive({ type: 'elementSelected', element: selected() });
    await commands.get(openCommand)!();
    assert.equal(shows.length, 2);
    assert.match(notices.join(' '), /source was resolved, but the editor did not focus/);
    assert.match(output.join('\n'), /offsets=/);
  });

  it('reports a host failure visibly and never navigates on a truncated source search', async () => {
    add('C:/app/Hero.tsx', `export const Hero = () => (${heading});`);
    failShow = true;
    await start();
    receive({ type: 'elementSelected', element: selected() });
    await commands.get(openCommand)!();
    assert.match(notices.join(' '), /Open Source failed: Editor unavailable/);
    failShow = false; maxFiles = 1;
    add('C:/app/Other.html', '<p>Other</p>');
    await commands.get(openCommand)!();
    assert.equal(shows.length, 0);
    assert.match(notices.join(' '), /Increase Visual Source Editor: Max Source Files/);
  });
});

describe('nested text source edits', () => {
  it('rejects edits while edit mode is disabled and ignores malformed edit messages', async () => {
    const doc = add('C:/app/index.html', '<h1 class="hero">Draft heading</h1>');
    await start();
    const message = {
      type: 'textChanged', requestId: 'heading-edit',
      element: selected({ text: 'Draft heading' }),
      oldText: 'Draft heading', newText: 'Revised heading',
    };
    receive({ ...message, requestId: 'malformed', newText: 42 });
    commands.get('visualSourceEditor.toggleEditMode')!();
    receive(message);
    const result = messages.find((entry) => entry.requestId === 'heading-edit');
    assert.equal(result.success, false);
    assert.match(result.message, /Enable edit mode/);
    assert.equal(applied.length, 0);
    assert.equal(doc.source, '<h1 class="hero">Draft heading</h1>');
  });

  it('handles textChanged through the host edit queue and reports the saved TSX', async () => {
    const source = `export const Hero = () => (${heading});`;
    const doc = add('C:/app/Hero.tsx', source);
    await start();
    receive({ type: 'textChanged', requestId: 'nested-edit', element: selected({ textNode: {
      index: 0, text: 'Tu negocio ya tiene los datos.', previousText: '', nextText: 'Ahora dale inteligencia.',
    } }), oldText: 'Tu negocio ya tiene los datos.', newText: 'Datos > suposiciones {hoy}.' });
    await settled(() => messages.some((message) => message.type === 'operationResult' && message.requestId === 'nested-edit'));
    assert.equal(messages.find((message) => message.requestId === 'nested-edit').success, true);
    assert.equal(doc.source, source.replace('Tu negocio ya tiene los datos.', 'Datos &gt; suposiciones &#123;hoy&#125;.'));
    assert.equal(applied.length, 1);
    assert.equal(doc.saves, 1);
  });

  for (const extension of ['html', 'jsx', 'tsx', 'astro']) {
    it(`edits only the direct text range, then the span, using WorkspaceEdit and save in ${extension}`, async () => {
      const markup = extension === 'html' || extension === 'astro' ? heading.replace(/className/g, 'class') : heading;
      const source = ['jsx', 'tsx'].includes(extension) ? `export const Hero = () => (${markup});` : markup;
      const doc = add(`C:/app/Hero.${extension}`, source);
      const resolver = new SourceResolver(windowApi.createOutputChannel());
      const editor = new SourceEditor();
      const resolution = await resolver.resolveText(selected({ textNode: {
        index: 0, text: 'Tu negocio ya tiene los datos.', previousText: '', nextText: 'Ahora dale inteligencia.',
      } }), 'Tu negocio ya tiene los datos.');
      assert.equal(resolution.status, 'resolved');
      await editor.replaceText(resolution.candidate!, 'Tu negocio merece más.');
      assert.equal(doc.source, source.replace('Tu negocio ya tiene los datos.', 'Tu negocio merece más.'));
      assert.equal(applied.length, 1);
      assert.equal(doc.saves, 1);
      const child = await resolver.resolveText(selected({ tag: 'span', classes: 'block', text: 'Ahora dale inteligencia.', textNode: {
        index: 0, text: 'Ahora dale inteligencia.', previousText: '', nextText: '',
      } }), 'Ahora dale inteligencia.');
      assert.equal(child.status, 'resolved');
      await editor.replaceText(child.candidate!, 'Otra frase.');
      assert.equal(doc.source, source.replace('Tu negocio ya tiene los datos.', 'Tu negocio merece más.').replace('Ahora dale inteligencia.', 'Otra frase.'));
      resolver.dispose();
    });
  }

  it('distinguishes repeated direct segments by index and neighbors', async () => {
    add('C:/app/index.html', '<p>Same <b>middle</b> Same</p>');
    const resolver = new SourceResolver(windowApi.createOutputChannel());
    const descriptor = selected({ tag: 'p', classes: '', text: 'Same middle Same' });
    const ambiguous = await resolver.resolveText(descriptor, 'Same');
    assert.equal(ambiguous.status, 'ambiguous');
    const exact = await resolver.resolveText({ ...descriptor, textNode: { index: 1, text: 'Same', previousText: 'middle', nextText: '' } }, 'Same');
    assert.equal(exact.status, 'resolved');
    assert.equal(exact.candidate!.expectedTextSource, ' Same');
    resolver.dispose();
  });

  it('blocks dynamic text even when the same rendered copy exists in a static candidate', async () => {
    add('C:/app/Hero.tsx', 'export const Hero = () => <h1 className="hero">{title}<span>Suffix</span></h1>;');
    add('C:/app/Other.tsx', 'export const Other = () => <h1 className="hero">Same<span>Suffix</span></h1>;');
    const resolver = new SourceResolver(windowApi.createOutputChannel());
    const result = await resolver.resolveText(selected({ text: 'Same Suffix', textNode: { index: 0, text: 'Same', previousText: '', nextText: 'Suffix' } }), 'Same');
    assert.equal(result.status, 'dynamic');
    assert.equal(applied.length, 0);
    resolver.dispose();
  });

  it('resolves dynamic content through distinctive parent context for Open Source', async () => {
    add('C:/app/Hero.tsx', 'export const Hero = () => <section className="intro"><h1>{title}</h1></section>;');
    const resolver = new SourceResolver(windowApi.createOutputChannel());
    const result = await resolver.resolveElement(selected({ classes: '', parentTag: 'section', parentClasses: 'intro' }));
    assert.equal(result.status, 'resolved');
    assert.equal(result.candidate!.dynamic, true);
    resolver.dispose();
  });

  it('rejects a stale source edit and a mismatched segment without any WorkspaceEdit', async () => {
    const doc = add('C:/app/index.html', '<h1 class="hero">Copy</h1>');
    const resolver = new SourceResolver(windowApi.createOutputChannel());
    const descriptor = selected({ text: 'Copy' });
    const candidate = (await resolver.resolveText(descriptor, 'Copy')).candidate!;
    doc.source = doc.source.replace('Copy', 'Other'); doc.version++;
    await assert.rejects(new SourceEditor().replaceText(candidate, 'Replacement'), /source changed/);
    await assert.rejects(openSourceCandidate(candidate, windowApi.createOutputChannel()), /source range changed/);
    assert.equal(shows.length, 0);
    assert.equal(applied.length, 0);
    resolver.dispose();
  });
});
