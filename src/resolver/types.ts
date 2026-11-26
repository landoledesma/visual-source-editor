import type * as vscode from 'vscode';

export type SourceKind = 'html' | 'jsx' | 'astro';
export type TextSyntax = 'plain' | 'quoted-single' | 'quoted-double';

export interface OffsetRange {
  start: number;
  end: number;
}

export interface ParsedElement {
  tag: string;
  classes: string;
  id?: string;
  staticText: string;
  parentText: string;
  parentTag?: string;
  parentClasses?: string;
  previousSiblingText: string;
  nextSiblingText: string;
  dynamic: boolean;
  /** Unknown direct expressions can merge with adjacent text in the rendered DOM. */
  directTextDynamic?: boolean;
  openingTagRange: OffsetRange;
  elementRange: OffsetRange;
  expectedOpeningTag: string;
  expectedElementSource?: string;
}

export interface ParsedTextNode {
  text: string;
  range: OffsetRange;
  syntax: TextSyntax;
  expectedSource: string;
  element: ParsedElement;
  directIndex?: number;
  previousText?: string;
  nextText?: string;
}

export interface ParsedSourceFile {
  kind: SourceKind;
  elements: ParsedElement[];
  textNodes: ParsedTextNode[];
}

export interface SourceCandidate extends ParsedElement {
  uri: vscode.Uri;
  kind: SourceKind;
  score: number;
  textRange?: OffsetRange;
  textSyntax?: TextSyntax;
  expectedTextSource?: string;
}

export type ResolutionStatus = 'resolved' | 'ambiguous' | 'notFound' | 'dynamic';

export interface SourceResolution {
  status: ResolutionStatus;
  candidate?: SourceCandidate;
  candidates: SourceCandidate[];
  message: string;
}
