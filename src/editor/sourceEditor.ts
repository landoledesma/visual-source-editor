import * as vscode from 'vscode';
import type { SourceCandidate } from '../resolver/types';

export interface EditResult {
  uri: vscode.Uri;
  range: vscode.Range;
  saved: boolean;
}

function preserveBoundaryWhitespace(original: string, replacement: string): string {
  const leading = original.match(/^\s*/)?.[0] ?? '';
  const trailing = original.match(/\s*$/)?.[0] ?? '';
  if (leading.length + trailing.length >= original.length && original.trim() === '') {
    return replacement;
  }
  return `${leading}${replacement}${trailing}`;
}

function encodePlainText(value: string, kind: SourceCandidate['kind']): string {
  let encoded = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (kind === 'jsx' || kind === 'astro') {
    encoded = encoded.replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');
  }
  return encoded;
}

function encodeQuotedText(value: string, quote: "'" | '"'): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(new RegExp(quote, 'g'), `\\${quote}`);
  return `${quote}${escaped}${quote}`;
}

export class SourceEditor {
  public async replaceText(candidate: SourceCandidate, newText: string): Promise<EditResult> {
    if (!candidate.textRange || !candidate.textSyntax || candidate.expectedTextSource === undefined) {
      throw new Error('The resolved candidate has no editable static text range.');
    }

    const document = await vscode.workspace.openTextDocument(candidate.uri);
    const range = new vscode.Range(
      document.positionAt(candidate.textRange.start),
      document.positionAt(candidate.textRange.end),
    );
    const currentSource = document.getText(range);
    if (currentSource !== candidate.expectedTextSource) {
      throw new Error('The source changed while the visual edit was being resolved. Try again.');
    }

    let replacement: string;
    if (candidate.textSyntax === 'quoted-single') {
      replacement = encodeQuotedText(newText, "'");
    } else if (candidate.textSyntax === 'quoted-double') {
      replacement = encodeQuotedText(newText, '"');
    } else {
      replacement = preserveBoundaryWhitespace(
        currentSource,
        encodePlainText(newText, candidate.kind),
      );
    }

    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(candidate.uri, range, replacement);
    const applied = await vscode.workspace.applyEdit(workspaceEdit);
    if (!applied) {
      throw new Error('VS Code rejected the source edit.');
    }

    const saved = await this.saveIfConfigured(document);
    return { uri: candidate.uri, range, saved };
  }

  private async saveIfConfigured(document: vscode.TextDocument): Promise<boolean> {
    const shouldSave = vscode.workspace
      .getConfiguration('visualSourceEditor')
      .get<boolean>('saveAfterEdit', true);
    if (!shouldSave) {
      return false;
    }
    const saved = await document.save();
    if (!saved) {
      throw new Error('The edit was applied, but the source file could not be saved.');
    }
    return true;
  }
}
