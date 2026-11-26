import type { OffsetRange, ParsedElement } from './types';
import { normalizeText } from '../utils/scoring';

export function offsetRange(start: unknown, end: unknown): OffsetRange | undefined {
  return typeof start === 'number' && typeof end === 'number' && start >= 0 && end >= start
    ? { start, end }
    : undefined;
}

export function collectStaticText(node: any): { text: string; dynamic: boolean } {
  if (!node) {
    return { text: '', dynamic: false };
  }

  if (node.type === 'text' || node.nodeName === '#text' || node.type === 'JSXText') {
    return { text: normalizeText(node.value ?? node.data ?? ''), dynamic: false };
  }

  if (node.type === 'JSXExpressionContainer') {
    const expression = node.expression;
    if (expression?.type === 'StringLiteral') {
      return { text: normalizeText(expression.value), dynamic: false };
    }
    return { text: '', dynamic: true };
  }

  if (node.type === 'expression' || node.type === 'Expression') {
    return { text: '', dynamic: true };
  }

  const children: any[] = node.childNodes ?? node.children ?? [];
  const pieces: string[] = [];
  let dynamic = false;
  for (const child of children) {
    const result = collectStaticText(child);
    if (result.text) {
      pieces.push(result.text);
    }
    dynamic ||= result.dynamic;
  }
  return { text: normalizeText(pieces.join(' ')), dynamic };
}

export function siblingText(nodes: any[], index: number, direction: -1 | 1): string {
  for (let cursor = index + direction; cursor >= 0 && cursor < nodes.length; cursor += direction) {
    const result = collectStaticText(nodes[cursor]);
    if (result.text) {
      return result.text;
    }
  }
  return '';
}

/** Unknown expressions/components/fragments may produce or merge direct DOM text. */
export function hasDynamicDirectText(children: any[]): boolean {
  return children.some((child) => {
    if (child.type === 'JSXExpressionContainer') {
      return !['StringLiteral', 'JSXEmptyExpression'].includes(child.expression?.type);
    }
    return ['expression', 'Expression', 'JSXFragment', 'component'].includes(child.type) ||
      (child.type === 'JSXElement' && /^[A-Z]/.test(child.openingElement?.name?.name ?? ''));
  });
}

export function directTextMetadata(children: any[], index: number) {
  const isText = (node: any): boolean => Boolean(
    (node.nodeName === '#text' || node.type === 'text' || node.type === 'JSXText' ||
      (node.type === 'JSXExpressionContainer' && node.expression?.type === 'StringLiteral')) &&
      collectStaticText(node).text,
  );
  return {
    directIndex: children.slice(0, index).filter(isText).length,
    previousText: siblingText(children, index, -1),
    nextText: siblingText(children, index, 1),
  };
}

export function findOpeningTagRange(source: string, startOffset: number): OffsetRange | undefined {
  const start = source.indexOf('<', Math.max(0, startOffset));
  if (start < 0) {
    return undefined;
  }

  let quote: '"' | "'" | '`' | undefined;
  let braceDepth = 0;
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    const previous = source[index - 1];
    if (quote) {
      if (character === quote && previous !== '\\') {
        quote = undefined;
      }
      continue;
    }

    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      continue;
    }
    if (character === '{') {
      braceDepth += 1;
      continue;
    }
    if (character === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }
    if (character === '>' && braceDepth === 0) {
      return { start, end: index + 1 };
    }
  }
  return undefined;
}

export function makeParsedElement(
  source: string,
  input: Omit<ParsedElement, 'expectedOpeningTag'>,
): ParsedElement {
  return {
    ...input,
    expectedOpeningTag: source.slice(input.openingTagRange.start, input.openingTagRange.end),
    expectedElementSource: source.slice(input.elementRange.start, input.elementRange.end),
  };
}
