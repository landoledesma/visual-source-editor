import * as path from 'node:path';
import * as vscode from 'vscode';
import type { SourceCandidate } from '../resolver/types';
import type { TypographyAction } from '../types';
import { applyTypographyToOpeningTag, looksLikeTailwindClasses } from './typographyTransforms';

export class TypographyEditor {
  private readonly tailwindCache = new Map<string, boolean>();

  public async apply(
    candidate: SourceCandidate,
    action: TypographyAction,
    value: string | boolean,
  ): Promise<void> {
    const document = await vscode.workspace.openTextDocument(candidate.uri);
    const range = new vscode.Range(
      document.positionAt(candidate.openingTagRange.start),
      document.positionAt(candidate.openingTagRange.end),
    );
    const currentOpeningTag = document.getText(range);
    if (currentOpeningTag !== candidate.expectedOpeningTag) {
      throw new Error('The opening tag changed while the typography edit was being resolved. Try again.');
    }

    const tailwind =
      looksLikeTailwindClasses(candidate.classes) || (await this.isTailwindProject(candidate.uri));
    const transformed = applyTypographyToOpeningTag(
      currentOpeningTag,
      candidate.kind,
      action,
      value,
      tailwind,
    );
    if (!transformed.ok || transformed.text === undefined) {
      throw new Error(transformed.error ?? 'This typography edit is not supported safely.');
    }
    if (transformed.text === currentOpeningTag) {
      return;
    }

    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(candidate.uri, range, transformed.text);
    const applied = await vscode.workspace.applyEdit(workspaceEdit);
    if (!applied) {
      throw new Error('VS Code rejected the typography edit.');
    }

    const shouldSave = vscode.workspace
      .getConfiguration('visualSourceEditor')
      .get<boolean>('saveAfterEdit', true);
    if (shouldSave && !(await document.save())) {
      throw new Error('The typography edit was applied, but the source file could not be saved.');
    }
  }

  private async isTailwindProject(uri: vscode.Uri): Promise<boolean> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    if (!workspaceFolder) {
      return false;
    }

    let directory = path.dirname(uri.fsPath);
    const root = path.resolve(workspaceFolder.uri.fsPath);
    while (directory.toLocaleLowerCase().startsWith(root.toLocaleLowerCase())) {
      const cached = this.tailwindCache.get(directory);
      if (cached !== undefined) {
        return cached;
      }

      if (await this.directoryUsesTailwind(directory)) {
        this.tailwindCache.set(directory, true);
        return true;
      }

      if (directory.toLocaleLowerCase() === root.toLocaleLowerCase()) {
        break;
      }
      const parent = path.dirname(directory);
      if (parent === directory) {
        break;
      }
      directory = parent;
    }

    this.tailwindCache.set(path.dirname(uri.fsPath), false);
    return false;
  }

  private async directoryUsesTailwind(directory: string): Promise<boolean> {
    const configurationNames = [
      'tailwind.config.js',
      'tailwind.config.cjs',
      'tailwind.config.mjs',
      'tailwind.config.ts',
    ];
    for (const name of configurationNames) {
      if (await this.exists(vscode.Uri.file(path.join(directory, name)))) {
        return true;
      }
    }

    const packageUri = vscode.Uri.file(path.join(directory, 'package.json'));
    try {
      const bytes = await vscode.workspace.fs.readFile(packageUri);
      const packageJson = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      return Boolean(
        packageJson.dependencies?.tailwindcss || packageJson.devDependencies?.tailwindcss,
      );
    } catch {
      return false;
    }
  }

  private async exists(uri: vscode.Uri): Promise<boolean> {
    try {
      await vscode.workspace.fs.stat(uri);
      return true;
    } catch {
      return false;
    }
  }
}
