import * as vscode from 'vscode';
import { SourceEditor } from './editor/sourceEditor';
import { openSourceCandidate } from './editor/sourceNavigator';
import { TypographyEditor } from './editor/typographyEditor';
import { PreviewProvider } from './preview/previewProvider';
import { SourceResolver } from './resolver/resolver';
import type { SourceCandidate, SourceResolution } from './resolver/types';
import type { ElementDescriptor, TextChangedMessage, TypographyChangedMessage } from './types';

interface CandidateQuickPickItem extends vscode.QuickPickItem {
  candidate: SourceCandidate;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Visual Source Editor');
  const resolver = new SourceResolver(output);
  const sourceEditor = new SourceEditor();
  const typographyEditor = new TypographyEditor();
  let editQueue: Promise<void> = Promise.resolve();

  const enqueue = (operation: () => Promise<void>): void => {
    editQueue = editQueue.then(operation, operation);
  };

  const preview = new PreviewProvider(context, {
    onTextChanged: (message) => enqueue(() => handleTextEdit(message)),
    onTypographyChanged: (message) => enqueue(() => handleTypographyEdit(message)),
    onReference: (element) => referenceElement(element),
    onElementSelected: (element) => output.appendLine(`[elementSelected] ${JSON.stringify(element)}`),
    onSourceScopeChanged: (files) => resolver.setAdditionalSources(files),
  });

  async function handleTextEdit(message: TextChangedMessage): Promise<void> {
    try {
      const resolution = await resolver.resolveText(message.element, message.oldText);
      if (resolution.status === 'dynamic' || resolution.status === 'notFound') {
        preview.operationResult(message.requestId, false, resolution.message);
        return;
      }
      const candidate = await selectCandidate(resolution, 'Choose the source text to update');
      if (!candidate) {
        preview.operationResult(message.requestId, false, 'Visual edit canceled; no source was changed.');
        return;
      }

      const result = await sourceEditor.replaceText(candidate, message.newText);
      const relativePath = vscode.workspace.asRelativePath(result.uri, false);
      preview.operationResult(message.requestId, true, `Saved ${relativePath}`);
      schedulePreviewRefresh();
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      output.appendLine(`[text edit] ${messageText}`);
      preview.operationResult(message.requestId, false, messageText);
    }
  }

  async function handleTypographyEdit(message: TypographyChangedMessage): Promise<void> {
    try {
      const resolution = await resolver.resolveElement(message.element);
      if (resolution.status === 'notFound') {
        preview.operationResult(message.requestId, false, resolution.message);
        return;
      }
      const candidate = await selectCandidate(resolution, 'Choose the source element to style');
      if (!candidate) {
        preview.operationResult(message.requestId, false, 'Typography edit canceled; no source was changed.');
        return;
      }

      await typographyEditor.apply(candidate, message.action, message.value);
      const relativePath = vscode.workspace.asRelativePath(candidate.uri, false);
      preview.operationResult(message.requestId, true, `Updated ${relativePath}`);
      schedulePreviewRefresh();
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      output.appendLine(`[typography edit] ${messageText}`);
      preview.operationResult(message.requestId, false, messageText);
    }
  }

  async function referenceElement(element: ElementDescriptor): Promise<void> {
    try {
      const resolution = await resolver.resolveElement(element);
      if (resolution.status === 'notFound') {
        preview.status(resolution.message, 'warning');
        void vscode.window.showWarningMessage(resolution.message);
        return;
      }
      const candidate = await selectCandidate(resolution, 'Choose the source element to open');
      if (!candidate) {
        preview.status('Open Source canceled; no candidate was opened.', 'warning');
        return;
      }

      const range = await openSourceCandidate(candidate, output, preview.sourceColumn);
      const relativePath = vscode.workspace.asRelativePath(candidate.uri, false);
      const outsideWorkspace = !vscode.workspace.getWorkspaceFolder(candidate.uri);
      const scopeHint = outsideWorkspace ? ' This file is outside the current workspace; open its project folder to search the entire project.' : '';
      preview.status(`Opened ${relativePath}:${range.start.line + 1}.${scopeHint}`, outsideWorkspace ? 'warning' : 'success');
      if (outsideWorkspace) output.appendLine(`[open source] Open document/additional source fallback outside workspace: ${candidate.uri.toString()}`);
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      output.appendLine(`[open source] ${messageText}`);
      const diagnostic = `Open Source failed: ${messageText}`;
      preview.status(diagnostic, 'error');
      void vscode.window.showErrorMessage(diagnostic);
    }
  }

  async function selectCandidate(
    resolution: SourceResolution,
    placeHolder: string,
  ): Promise<SourceCandidate | undefined> {
    if (resolution.status === 'resolved' && resolution.candidate) {
      return resolution.candidate;
    }
    if (resolution.candidates.length === 0) {
      return undefined;
    }

    const items = await Promise.all(
      resolution.candidates.map(async (candidate): Promise<CandidateQuickPickItem> => {
        const document = await vscode.workspace.openTextDocument(candidate.uri);
        const line = document.positionAt(candidate.elementRange.start).line + 1;
        const relativePath = vscode.workspace.asRelativePath(candidate.uri, false);
        const classSummary = candidate.classes
          ? `.${candidate.classes.trim().split(/\s+/).slice(0, 4).join('.')}`
          : '';
        return {
          label: `$(file-code) ${relativePath}:${line}`,
          description: `<${candidate.tag}${candidate.id ? `#${candidate.id}` : ''}${classSummary}>`,
          detail: `${candidate.staticText || 'Dynamic/no static text'} · confidence ${candidate.score}`,
          candidate,
        };
      }),
    );
    const selected = await vscode.window.showQuickPick(items, {
      title: 'Visual Source Editor: ambiguous source',
      placeHolder,
      matchOnDescription: true,
      matchOnDetail: true,
      ignoreFocusOut: true,
    });
    return selected?.candidate;
  }

  function schedulePreviewRefresh(): void {
    setTimeout(() => preview.reload(), 350);
  }

  context.subscriptions.push(
    output,
    resolver,
    preview,
    vscode.commands.registerCommand('visualSourceEditor.openPreview', async () => {
      try {
        await preview.openPreview();
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Visual Source Editor: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }),
    vscode.commands.registerCommand('visualSourceEditor.openStaticHtml', async () => {
      try {
        await preview.openStaticHtml();
      } catch (error) {
        void vscode.window.showErrorMessage(
          `Visual Source Editor: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }),
    vscode.commands.registerCommand('visualSourceEditor.toggleEditMode', () => preview.toggleEditMode()),
    vscode.commands.registerCommand('visualSourceEditor.reloadPreview', () => preview.reload()),
    vscode.commands.registerCommand('visualSourceEditor.referenceSelectedElement', () =>
      preview.referenceSelection(),
    ),
    vscode.commands.registerCommand('visualSourceEditor.openSourceForSelectedElement', () =>
      preview.referenceSelection(),
    ),
  );
}

export function deactivate(): void {
  // VS Code disposes everything registered in ExtensionContext.subscriptions.
}
