import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type {
  ElementDescriptor,
  HostMessage,
  TextChangedMessage,
  TypographyChangedMessage,
} from '../types';
import { RuntimeInjector } from './injector';
import { isClientMessage } from './previewMessages';
import { parseLocalPreviewUrl, ReverseProxyServer } from './proxyServer';
import type { PreviewServer } from './serverTypes';
import { StaticPreviewServer } from './staticServer';

export interface PreviewCallbacks {
  onTextChanged(message: TextChangedMessage): void;
  onTypographyChanged(message: TypographyChangedMessage): void;
  onReference(element: ElementDescriptor): void | Promise<void>;
  onElementSelected?(element: ElementDescriptor): void;
  onSourceScopeChanged(files: readonly vscode.Uri[]): void;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export class PreviewProvider implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private server?: PreviewServer;
  private selectedElement?: ElementDescriptor;
  private editMode = true;
  private injector?: RuntimeInjector;
  private readonly disposables: vscode.Disposable[] = [];

  public constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly callbacks: PreviewCallbacks,
  ) {}

  public get hasPreview(): boolean {
    return Boolean(this.panel);
  }

  public get selection(): ElementDescriptor | undefined {
    return this.selectedElement;
  }

  public get sourceColumn(): vscode.ViewColumn {
    return this.panel?.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;
  }

  public async openPreview(): Promise<void> {
    const options: Array<vscode.QuickPickItem & { open(): Promise<void> }> = [];
    const activeFile = vscode.window.activeTextEditor?.document.uri;
    if (activeFile?.scheme === 'file' && /\.html?$/i.test(activeFile.fsPath)) {
      options.push({
        label: `$(file-code) Open ${path.basename(activeFile.fsPath)}`,
        description: 'Active HTML file',
        open: () => this.showStaticHtml(activeFile),
      });
    }
    options.push(
      {
        label: '$(folder-opened) Choose an HTML file…',
        description: 'Preview a local .html or .htm file',
        open: () => this.openStaticHtml(),
      },
      {
        label: '$(globe) Connect to a local development server…',
        description: 'Use a running Vite, Next.js, Astro, or other web app',
        open: () => this.openDevelopmentServer(),
      },
    );

    const selected = await vscode.window.showQuickPick(options, {
      title: 'Visual Source Editor: Open Preview',
      placeHolder: 'Choose what to preview',
    });
    await selected?.open();
  }

  private async openDevelopmentServer(): Promise<void> {
    const configuration = vscode.workspace.getConfiguration('visualSourceEditor');
    const defaultUrl = configuration.get<string>('defaultPreviewUrl', 'http://localhost:5173');
    const value = await vscode.window.showInputBox({
      title: 'Visual Source Editor: local development server',
      prompt: 'Enter the localhost URL of your running Vite, Next.js, Astro, or other web app.',
      value: defaultUrl,
      ignoreFocusOut: true,
      validateInput: (input) => {
        try {
          parseLocalPreviewUrl(input);
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    });
    if (!value) {
      return;
    }

    const target = parseLocalPreviewUrl(value);
    const injector = await this.getInjector();
    const server = await ReverseProxyServer.start(target, injector);
    await this.showServer(server, []);
  }

  public async openStaticHtml(): Promise<void> {
    const selected = await vscode.window.showOpenDialog({
      title: 'Visual Source Editor: choose an HTML file',
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
      filters: { HTML: ['html', 'htm'] },
      openLabel: 'Open visual preview',
    });
    if (selected?.[0]) {
      await this.showStaticHtml(selected[0]);
    }
  }

  private async showStaticHtml(htmlUri: vscode.Uri): Promise<void> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(htmlUri);
    const rootDirectory = workspaceFolder?.uri.fsPath ?? path.dirname(htmlUri.fsPath);
    const injector = await this.getInjector();
    const server = await StaticPreviewServer.start(rootDirectory, htmlUri.fsPath, injector);
    await this.showServer(server, [htmlUri]);
  }

  public toggleEditMode(): void {
    if (!this.panel) {
      void vscode.window.showInformationMessage('Open a Visual Source Editor preview first.');
      return;
    }
    this.editMode = !this.editMode;
    this.postHost({ type: 'setEditMode', enabled: this.editMode });
  }

  public reload(): void {
    if (!this.panel) {
      void vscode.window.showInformationMessage('Open a Visual Source Editor preview first.');
      return;
    }
    this.postHost({ type: 'reload' });
  }

  public operationResult(
    requestId: string,
    success: boolean,
    message: string,
  ): void {
    this.postHost({ type: 'operationResult', requestId, success, message });
  }

  public status(message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info'): void {
    this.postHost({ type: 'status', message, tone });
  }

  public async referenceSelection(): Promise<void> {
    if (!this.selectedElement) {
      void vscode.window.showInformationMessage('Select an element in the visual preview first.');
      return;
    }
    await this.callbacks.onReference(this.selectedElement);
  }

  public dispose(): void {
    this.disposables.forEach((disposable) => disposable.dispose());
    this.disposables.length = 0;
    this.panel?.dispose();
    this.panel = undefined;
    if (this.server) {
      void this.server.dispose();
      this.server = undefined;
    }
  }

  private async getInjector(): Promise<RuntimeInjector> {
    this.injector ??= await RuntimeInjector.load(this.context);
    return this.injector;
  }

  private async showServer(server: PreviewServer, sourceFiles: readonly vscode.Uri[]): Promise<void> {
    if (this.server) {
      await this.server.dispose();
    }
    this.server = server;
    this.selectedElement = undefined;
    this.callbacks.onSourceScopeChanged(sourceFiles);
    this.editMode = vscode.workspace
      .getConfiguration('visualSourceEditor')
      .get<boolean>('startInEditMode', true);

    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        'visualSourceEditor.preview',
        'Visual Source Editor',
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [],
          portMapping: [{ webviewPort: server.port, extensionHostPort: server.port }],
        },
      );
      this.disposables.push(
        this.panel.onDidDispose(() => {
          const activeServer = this.server;
          this.panel = undefined;
          this.server = undefined;
          this.selectedElement = undefined;
          this.callbacks.onSourceScopeChanged([]);
          if (activeServer) {
            void activeServer.dispose();
          }
        }),
        this.panel.webview.onDidReceiveMessage((message: unknown) => {
          void this.handleMessage(message);
        }),
      );
    } else {
      this.panel.webview.options = {
        enableScripts: true,
        localResourceRoots: [],
        portMapping: [{ webviewPort: server.port, extensionHostPort: server.port }],
      };
      this.panel.reveal(vscode.ViewColumn.Beside, false);
    }

    this.panel.title = `Visual Source Editor — ${server.label}`;
    this.panel.webview.html = this.webviewHtml(server);
  }

  private async handleMessage(message: unknown): Promise<void> {
    if (!isClientMessage(message)) return;
    if (!this.editMode && (message.type === 'textChanged' || message.type === 'typographyChanged')) {
      this.operationResult(message.requestId, false, 'Enable edit mode before applying changes.');
      return;
    }
    switch (message.type) {
      case 'ready':
        this.selectedElement = undefined;
        this.postHost({ type: 'setEditMode', enabled: this.editMode });
        break;
      case 'elementSelected':
        this.selectedElement = message.element;
        this.callbacks.onElementSelected?.(message.element);
        break;
      case 'textChanged':
        this.selectedElement = message.element;
        this.callbacks.onTextChanged(message);
        break;
      case 'typographyChanged':
        this.selectedElement = message.element;
        this.callbacks.onTypographyChanged(message);
        break;
      case 'referenceSelected':
        this.selectedElement = message.element;
        await this.callbacks.onReference(message.element);
        break;
      case 'shellCommand':
        if (message.command === 'reload') {
          this.reload();
        } else if (message.command === 'toggleEditMode') {
          this.toggleEditMode();
        } else if (message.command === 'reference') {
          await this.referenceSelection();
        }
        break;
    }
  }

  private postHost(message: HostMessage): void {
    void this.panel?.webview.postMessage(message);
  }

  private webviewHtml(server: PreviewServer): string {
    const nonce = randomBytes(24).toString('base64');
    const previewOrigin = new URL(server.url).origin;
    const editModeLabel = this.editMode ? 'Editing on' : 'Editing off';
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; frame-src ${previewOrigin}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <title>Visual Source Editor</title>
  <style nonce="${nonce}">
    * { box-sizing: border-box; }
    html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); }
    body { display: grid; grid-template-rows: auto minmax(0, 1fr); }
    header { min-width: 0; padding: 0 8px 0 11px; border-bottom: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
    .controls { display: flex; align-items: center; gap: 7px; min-height: 38px; }
    .name { font-weight: 600; white-space: nowrap; }
    .target { min-width: 0; flex: 1; overflow: hidden; color: var(--vscode-descriptionForeground); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
    .hint { margin: 0 0 6px; color: var(--vscode-descriptionForeground); font-size: 11px; }
    button { height: 26px; padding: 0 9px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 3px; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); cursor: pointer; font: inherit; font-size: 11px; }
    button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    #mode[data-enabled="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
    iframe { width: 100%; height: 100%; border: 0; background: white; }
  </style>
</head>
<body>
  <header>
    <div class="controls">
      <span class="name">Visual Source Editor</span>
      <span class="target" title="${escapeHtml(server.label)}">${escapeHtml(server.label)}</span>
      <button id="reference" type="button" title="Open and select the complete source element">Open Source</button>
      <button id="reload" type="button">Reload</button>
      <button id="mode" type="button" aria-pressed="${String(this.editMode)}" data-enabled="${String(this.editMode)}">${editModeLabel}</button>
    </div>
    <p id="edit-hint" class="hint"${this.editMode ? '' : ' hidden'}>Double-click text to edit · Enter to save · Esc to cancel</p>
  </header>
  <iframe id="preview" title="Local website preview" src="${escapeHtml(server.url)}" allow="clipboard-write; fullscreen" sandbox="allow-downloads allow-forms allow-modals allow-popups allow-same-origin allow-scripts"></iframe>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const frame = document.getElementById('preview');
    const mode = document.getElementById('mode');
    const hint = document.getElementById('edit-hint');
    const previewOrigin = ${JSON.stringify(previewOrigin)};
    document.getElementById('reload').addEventListener('click', () => vscode.postMessage({ type: 'shellCommand', command: 'reload' }));
    document.getElementById('reference').addEventListener('click', () => vscode.postMessage({ type: 'shellCommand', command: 'reference' }));
    mode.addEventListener('click', () => vscode.postMessage({ type: 'shellCommand', command: 'toggleEditMode' }));
    window.addEventListener('message', (event) => {
      if (event.source === frame.contentWindow) {
        if (event.origin === previewOrigin && event.data?.source === 'visual-source-editor-runtime' && event.data.payload?.type !== 'shellCommand') {
          vscode.postMessage(event.data.payload);
        }
        return;
      }
      if (event.origin !== window.origin) return;
      const payload = event.data;
      if (!payload || typeof payload.type !== 'string') return;
      if (payload.type === 'setEditMode') {
        mode.dataset.enabled = String(payload.enabled);
        mode.setAttribute('aria-pressed', String(payload.enabled));
        mode.textContent = payload.enabled ? 'Editing on' : 'Editing off';
        hint.hidden = !payload.enabled;
      }
      frame.contentWindow?.postMessage({ source: 'visual-source-editor-host', payload }, previewOrigin);
    });
  </script>
</body>
</html>`;
  }
}
