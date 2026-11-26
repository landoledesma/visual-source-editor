import * as vscode from 'vscode';
import type { SourceCandidate } from '../resolver/types';

/** Keep navigation separate from resolution so failures have an actionable diagnosis. */
export async function openSourceCandidate(
  candidate: SourceCandidate,
  output: vscode.OutputChannel,
  preferredColumn = vscode.ViewColumn.One,
): Promise<vscode.Range> {
  const document = await vscode.workspace.openTextDocument(candidate.uri);
  const { start, end } = candidate.elementRange;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start ||
    end > document.getText().length ||
    document.getText().slice(candidate.openingTagRange.start, candidate.openingTagRange.end) !== candidate.expectedOpeningTag ||
    (candidate.expectedElementSource !== undefined && document.getText().slice(start, end) !== candidate.expectedElementSource)) {
    throw new Error('The source range changed during resolution. Select the element again and retry Open Source.');
  }
  const range = new vscode.Range(document.positionAt(start), document.positionAt(end));
  const existing = vscode.window.visibleTextEditors.find((editor) =>
    editor.document.uri.toString() === candidate.uri.toString());
  const viewColumn = existing?.viewColumn ?? preferredColumn;
  output.appendLine(`[open source] file=${candidate.uri.toString()}; offsets=${start}:${end}; range=${range.start.line + 1}:${range.start.character + 1}-${range.end.line + 1}:${range.end.character + 1}; column=${viewColumn}`);
  const options: vscode.TextDocumentShowOptions = {
    viewColumn, preserveFocus: false, preview: false, selection: range,
  };
  let editor = await vscode.window.showTextDocument(document, options);
  editor.selection = new vscode.Selection(range.start, range.end);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  // Re-show in the returned editor's actual group when a host retained webview focus.
  if (vscode.window.activeTextEditor !== editor) {
    editor = await vscode.window.showTextDocument(document, { ...options, viewColumn: editor.viewColumn });
    editor.selection = new vscode.Selection(range.start, range.end);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  }
  if (vscode.window.activeTextEditor !== editor || !editor.selection.isEqual(range)) {
    throw new Error('The source was resolved, but the editor did not focus the selected block. Focus the source editor group and run Open Source again. See the Visual Source Editor output for the file and range.');
  }
  output.appendLine('[open source] focused and selected');
  return range;
}
