import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ElementDescriptor } from '../types';
import { findSourceFiles } from '../utils/fileSearch';
import { jaccardSimilarity, normalizeText, scoreElement, splitClasses } from '../utils/scoring';
import { parseAstroSource } from './astroResolver';
import { parseHtmlSource } from './htmlResolver';
import { parseJsxSource } from './jsxResolver';
import type {
  ParsedSourceFile,
  SourceCandidate,
  SourceResolution,
} from './types';

interface CacheEntry {
  key: string;
  parsed?: ParsedSourceFile;
  failed: boolean;
}

export class SourceResolver implements vscode.Disposable {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly disposables: vscode.Disposable[] = [];
  private additionalSources: vscode.Uri[] = [];

  public constructor(private readonly output: vscode.OutputChannel) {
    this.disposables.push(
      vscode.workspace.onDidDeleteFiles((event) => {
        event.files.forEach((uri) => this.cache.delete(uri.toString()));
      }),
    );
  }

  public async resolveText(
    selected: ElementDescriptor,
    oldText: string,
  ): Promise<SourceResolution> {
    this.logSelection('text', selected);
    const normalizedOldText = normalizeText(oldText);
    if (!normalizedOldText) {
      return {
        status: 'notFound',
        candidates: [],
        message: 'The selected element does not contain resolvable static text.',
      };
    }

    const parsedFiles = await this.loadWorkspaceSources();
    const structural = this.buildElementCandidates(selected, parsedFiles);
    const dynamic = structural.filter((candidate) => candidate.directTextDynamic);
    // A rendered expression can equal static copy elsewhere. Do not use that copy as a fallback.
    if (dynamic.length) {
      return this.report({
        status: 'dynamic', candidates: dynamic,
        message: 'This text may come from a dynamic expression. Use Open Source to inspect it; no source was changed.',
      });
    }
    const candidates: SourceCandidate[] = [];
    for (const { uri, parsed } of parsedFiles) {
      for (const textNode of parsed.textNodes) {
        if (
          normalizeText(textNode.text) !== normalizedOldText ||
          textNode.element.tag.toLocaleLowerCase() !== selected.tag.toLocaleLowerCase() ||
          textNode.element.directTextDynamic ||
          !structural.some((candidate) => candidate.uri.toString() === uri.toString() &&
            candidate.elementRange.start === textNode.element.elementRange.start)
        ) {
          continue;
        }
        if (selected.textNode && (
          normalizeText(selected.textNode.text) !== normalizedOldText ||
          selected.textNode.index !== textNode.directIndex ||
          normalizeText(selected.textNode.previousText) !== normalizeText(textNode.previousText) ||
          normalizeText(selected.textNode.nextText) !== normalizeText(textNode.nextText)
        )) continue;
        candidates.push({
          ...textNode.element,
          uri,
          kind: parsed.kind,
          score: scoreElement(selected, textNode.element, true),
          textRange: textNode.range,
          textSyntax: textNode.syntax,
          expectedTextSource: textNode.expectedSource,
        });
      }
    }

    this.sortCandidates(candidates);
    if (candidates.length === 1) {
      return this.report({
        status: 'resolved',
        candidate: candidates[0],
        candidates,
        message: 'Unique static text match found.',
      });
    }

    if (candidates.length > 1) {
      return this.report({
        status: 'ambiguous',
        candidates,
        message: `Found ${candidates.length} plausible static text matches.`,
      });
    }

    return this.report({
      status: structural.length > 0 ? 'dynamic' : 'notFound',
      candidates: structural,
      message:
        structural.length > 0
          ? 'The clicked text cannot be mapped to a single static source segment. Use Open Source to inspect it; no source was changed.'
          : this.sourceNotFoundMessage(),
    });
  }

  public async resolveElement(selected: ElementDescriptor): Promise<SourceResolution> {
    this.logSelection('element', selected);
    const parsedFiles = await this.loadWorkspaceSources();
    const candidates = this.buildElementCandidates(selected, parsedFiles);
    if (candidates.length === 0) {
      return this.report({
        status: 'notFound',
        candidates: [],
        message: this.sourceNotFoundMessage(),
      });
    }

    if (candidates.length === 1 && candidates[0].score >= 75) {
      return this.report({
        status: 'resolved',
        candidate: candidates[0],
        candidates,
        message: 'Unique source element found.',
      });
    }

    return this.report({
      status: 'ambiguous',
      candidates,
      message: `Found ${candidates.length} plausible source elements.`,
    });
  }

  public setAdditionalSources(uris: readonly vscode.Uri[]): void {
    this.additionalSources = [...uris];
  }

  public dispose(): void {
    this.disposables.forEach((disposable) => disposable.dispose());
    this.cache.clear();
  }

  private async loadWorkspaceSources(): Promise<Array<{ uri: vscode.Uri; parsed: ParsedSourceFile }>> {
    const configuredMaximum = vscode.workspace
      .getConfiguration('visualSourceEditor')
      .get<number>('maxSourceFiles', 1500);
    const workspaceFiles = await findSourceFiles(configuredMaximum + 1);
    const openSources = vscode.workspace.textDocuments.filter((document) =>
      !document.isUntitled && /\.(html?|[jt]sx?|astro)$/i.test(document.uri.path));
    this.output.appendLine(`[resolver] roots=${JSON.stringify(
      vscode.workspace.workspaceFolders?.map((folder) => folder.uri.toString()) ?? [],
    )}; additional=${JSON.stringify(this.additionalSources.map(String))}; openSources=${JSON.stringify(openSources.map((doc) => doc.uri.toString()))}`);
    // A partial search cannot establish uniqueness safely.
    if (workspaceFiles.length > configuredMaximum) {
      throw new Error(`Source search exceeded ${configuredMaximum} files. Increase Visual Source Editor: Max Source Files or open a narrower project folder and try again.`);
    }
    const files = [
      ...new Map(
        [...workspaceFiles, ...this.additionalSources, ...openSources.map((doc) => doc.uri)].map((uri) => [uri.toString(), uri]),
      ).values(),
    ];
    const loaded: Array<{ uri: vscode.Uri; parsed: ParsedSourceFile }> = [];
    let nextIndex = 0;
    const workerCount = Math.min(12, files.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < files.length) {
          const uri = files[nextIndex];
          nextIndex += 1;
          let parsed: ParsedSourceFile | undefined;
          try {
            parsed = await this.parseFile(uri);
          } catch (error) {
            this.output.appendLine(`[resolver] Cannot read ${uri.fsPath}: ${String(error)}`);
          }
          if (parsed) {
            loaded.push({ uri, parsed });
          }
        }
      }),
    );
    this.output.appendLine(`[resolver] inspected=${files.length}; parsed=${loaded.length}`);
    return loaded;
  }

  private async parseFile(uri: vscode.Uri): Promise<ParsedSourceFile | undefined> {
    const openDocument = vscode.workspace.textDocuments.find(
      (document) => document.uri.toString() === uri.toString(),
    );
    let source: string;
    let cacheKey: string;
    if (openDocument) {
      source = openDocument.getText();
      cacheKey = `document:${openDocument.version}:${source}`;
    } else {
      const stat = await vscode.workspace.fs.stat(uri);
      cacheKey = `disk:${stat.mtime}:${stat.size}`;
      const bytes = await vscode.workspace.fs.readFile(uri);
      source = new TextDecoder('utf-8').decode(bytes);
    }

    const uriKey = uri.toString();
    const cached = this.cache.get(uriKey);
    if (cached?.key === cacheKey) {
      return cached.parsed;
    }

    try {
      const extension = path.extname(uri.fsPath).toLocaleLowerCase();
      let parsed: ParsedSourceFile;
      if (extension === '.html' || extension === '.htm') {
        parsed = parseHtmlSource(source);
      } else if (extension === '.astro') {
        parsed = await parseAstroSource(source);
      } else {
        parsed = parseJsxSource(source, extension === '.tsx' || extension === '.ts');
      }
      this.cache.set(uriKey, { key: cacheKey, parsed, failed: false });
      return parsed;
    } catch (error) {
      this.cache.set(uriKey, { key: cacheKey, failed: true });
      this.output.appendLine(
        `[resolver] Skipped ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  private buildElementCandidates(
    selected: ElementDescriptor,
    parsedFiles: Array<{ uri: vscode.Uri; parsed: ParsedSourceFile }>,
  ): SourceCandidate[] {
    const selectedClasses = splitClasses(selected.classes);
    const normalizedSelectedText = normalizeText(selected.text);
    const candidates: SourceCandidate[] = [];

    for (const { uri, parsed } of parsedFiles) {
      for (const element of parsed.elements) {
        if (element.tag.toLocaleLowerCase() !== selected.tag.toLocaleLowerCase()) {
          continue;
        }

        if (selected.id && element.id && selected.id !== element.id) continue;

        const elementClasses = splitClasses(element.classes);
        const classSimilarity = selectedClasses.length && elementClasses.length
          ? jaccardSimilarity(selectedClasses, elementClasses) : 0;
        if (selectedClasses.length && elementClasses.length && classSimilarity === 0) continue;
        const exactId = Boolean(selected.id && element.id && selected.id === element.id);
        const exactText = Boolean(
          normalizedSelectedText && normalizeText(element.staticText) === normalizedSelectedText,
        );
        const parentClasses = splitClasses(selected.parentClasses);
        const structuralContext = Boolean(selected.parentTag && selected.parentTag === element.parentTag &&
          parentClasses.length && jaccardSimilarity(parentClasses, splitClasses(element.parentClasses)) === 1);
        if (!exactId && !exactText && classSimilarity === 0 && !structuralContext) {
          continue;
        }

        candidates.push({
          ...element,
          uri,
          kind: parsed.kind,
          score: scoreElement(selected, element, exactText) + (structuralContext ? 55 : 0),
        });
      }
    }

    this.sortCandidates(candidates);
    return candidates;
  }

  private sourceNotFoundMessage(): string {
    return vscode.workspace.workspaceFolders?.length
      ? 'Source not found in the current workspace or open source documents. Open the project folder that owns this preview and try again. If it is already open, the element may not have a supported or distinctive source structure.'
      : 'No project folder is open, and no matching source was found in open documents. Open the project folder that owns this preview and try again.';
  }

  private logSelection(operation: string, selected: ElementDescriptor): void {
    this.output.appendLine(`[resolver:${operation}] selected=${JSON.stringify(selected)}`);
  }

  private report(result: SourceResolution): SourceResolution {
    this.output.appendLine(`[resolver] result=${result.status}; candidates=${result.candidates.length}; ${result.message}`);
    return result;
  }

  private sortCandidates(candidates: SourceCandidate[]): void {
    candidates.sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      const pathComparison = left.uri.fsPath.localeCompare(right.uri.fsPath);
      return pathComparison || left.elementRange.start - right.elementRange.start;
    });
  }
}
