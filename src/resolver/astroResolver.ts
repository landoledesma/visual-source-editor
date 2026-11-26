import { parse } from '@astrojs/compiler';
import type { ParsedElement, ParsedSourceFile, ParsedTextNode } from './types';
import { collectStaticText, directTextMetadata, hasDynamicDirectText, findOpeningTagRange, makeParsedElement, siblingText } from './parserUtils';
import { normalizeText } from '../utils/scoring';

function lineOffsets(source: string): number[] {
  const offsets = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') {
      offsets.push(index + 1);
    }
  }
  return offsets;
}

function pointOffset(point: any, offsets: number[], byteOffsets: Map<number, number>): number | undefined {
  if (typeof point?.offset === 'number') {
    // Astro's compiler offsets count UTF-8 bytes; JS strings and VS Code use UTF-16.
    return byteOffsets.get(point.offset);
  }
  if (typeof point?.line === 'number' && typeof point?.column === 'number') {
    const lineStart = offsets[Math.max(0, point.line - 1)];
    return typeof lineStart === 'number' ? lineStart + Math.max(0, point.column - 1) : undefined;
  }
  return undefined;
}

function nodeOffsets(node: any, offsets: number[], byteOffsets: Map<number, number>): { start: number; end: number } | undefined {
  const start = pointOffset(node?.position?.start, offsets, byteOffsets);
  const end = pointOffset(node?.position?.end, offsets, byteOffsets);
  return typeof start === 'number' && typeof end === 'number' && end >= start
    ? { start, end }
    : undefined;
}

function staticAttribute(node: any, name: string): string | undefined {
  const attribute = (node.attributes ?? []).find((item: any) => item.name === name);
  if (!attribute) {
    return undefined;
  }
  if (attribute.kind === 'empty') {
    return '';
  }
  return typeof attribute.value === 'string' &&
    (attribute.kind === 'quoted' || attribute.kind === 'unquoted')
    ? attribute.value
    : undefined;
}

function isElementNode(node: any): boolean {
  return ['element', 'component', 'custom-element'].includes(node?.type);
}

export async function parseAstroSource(source: string): Promise<ParsedSourceFile> {
  const result = await parse(source, { position: true });
  const root: any = result.ast;
  const offsets = lineOffsets(source);
  const byteOffsets = new Map<number, number>([[0, 0]]);
  let bytes = 0;
  let characters = 0;
  for (const character of source) {
    bytes += Buffer.byteLength(character, 'utf8');
    characters += character.length;
    byteOffsets.set(bytes, characters);
  }
  const elements: ParsedElement[] = [];
  const textNodes: ParsedTextNode[] = [];

  const walk = (
    node: any,
    parentElement?: ParsedElement,
    parentAstroNode?: any,
    siblingIndex = -1,
  ): void => {
    if (!node || typeof node !== 'object') {
      return;
    }

    let currentElement = parentElement;
    if (isElementNode(node)) {
      const bounds = nodeOffsets(node, offsets, byteOffsets);
      const openingTagRange = bounds ? findOpeningTagRange(source, bounds.start) : undefined;
      if (bounds && openingTagRange && typeof node.name === 'string') {
        const ownText = collectStaticText(node);
        const siblings: any[] = parentAstroNode?.children ?? [];
        currentElement = makeParsedElement(source, {
          tag: node.name,
          classes: staticAttribute(node, 'class') ?? '',
          id: staticAttribute(node, 'id') || undefined,
          staticText: ownText.text,
          parentText: parentAstroNode ? collectStaticText(parentAstroNode).text : '',
          parentTag: parentElement?.tag,
          parentClasses: parentElement?.classes,
          previousSiblingText: siblingText(siblings, siblingIndex, -1),
          nextSiblingText: siblingText(siblings, siblingIndex, 1),
          dynamic: ownText.dynamic,
          directTextDynamic: hasDynamicDirectText(node.children ?? []),
          openingTagRange,
          elementRange: bounds,
        });
        elements.push(currentElement);
      }
    }

    if (node.type === 'text' && currentElement) {
      const bounds = nodeOffsets(node, offsets, byteOffsets);
      const text = normalizeText(node.value);
      if (bounds && text) {
        textNodes.push({
          text,
          range: bounds,
          syntax: 'plain',
          expectedSource: source.slice(bounds.start, bounds.end),
          element: currentElement,
          ...directTextMetadata(parentAstroNode?.children ?? [], siblingIndex),
        });
      }
    }

    const children: any[] = node.children ?? [];
    children.forEach((child, index) => walk(child, currentElement, node, index));
  };

  walk(root);
  return { kind: 'astro', elements, textNodes };
}
