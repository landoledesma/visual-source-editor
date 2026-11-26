import { parse } from '@babel/parser';
import type { ParsedElement, ParsedSourceFile, ParsedTextNode, TextSyntax } from './types';
import { collectStaticText, directTextMetadata, hasDynamicDirectText, makeParsedElement, siblingText } from './parserUtils';
import { normalizeText } from '../utils/scoring';

function jsxName(node: any): string {
  if (!node) {
    return '';
  }
  if (node.type === 'JSXIdentifier') {
    return String(node.name);
  }
  if (node.type === 'JSXMemberExpression') {
    return `${jsxName(node.object)}.${jsxName(node.property)}`;
  }
  if (node.type === 'JSXNamespacedName') {
    return `${jsxName(node.namespace)}:${jsxName(node.name)}`;
  }
  return '';
}

function staticAttribute(openingElement: any, name: string): string | undefined {
  const attribute = (openingElement.attributes ?? []).find(
    (item: any) => item.type === 'JSXAttribute' && jsxName(item.name) === name,
  );
  if (!attribute?.value) {
    return attribute ? '' : undefined;
  }
  if (attribute.value.type === 'StringLiteral') {
    return String(attribute.value.value);
  }
  if (
    attribute.value.type === 'JSXExpressionContainer' &&
    attribute.value.expression?.type === 'StringLiteral'
  ) {
    return String(attribute.value.expression.value);
  }
  return undefined;
}

function walkObjectValues(node: any, callback: (child: any) => void): void {
  for (const [key, value] of Object.entries(node)) {
    if (
      key === 'loc' ||
      key === 'start' ||
      key === 'end' ||
      key === 'extra' ||
      key === 'leadingComments' ||
      key === 'trailingComments' ||
      key === 'innerComments'
    ) {
      continue;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => {
        if (item && typeof item === 'object' && typeof item.type === 'string') {
          callback(item);
        }
      });
    } else if (value && typeof value === 'object' && typeof (value as any).type === 'string') {
      callback(value);
    }
  }
}

export function parseJsxSource(source: string, isTypeScript: boolean): ParsedSourceFile {
  const plugins: any[] = [
    'jsx',
    'decorators-legacy',
    'classProperties',
    'objectRestSpread',
    'dynamicImport',
    'importMeta',
    'topLevelAwait',
  ];
  if (isTypeScript) {
    plugins.unshift('typescript');
  }

  const ast = parse(source, {
    sourceType: 'unambiguous',
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    plugins,
  }) as any;

  const elements: ParsedElement[] = [];
  const textNodes: ParsedTextNode[] = [];

  const walk = (
    node: any,
    parentElement?: ParsedElement,
    parentJsxNode?: any,
    siblingIndex = -1,
  ): void => {
    if (!node || typeof node !== 'object') {
      return;
    }

    if (node.type === 'JSXElement') {
      const opening = node.openingElement;
      const tag = jsxName(opening?.name);
      if (
        tag &&
        typeof opening?.start === 'number' &&
        typeof opening?.end === 'number' &&
        typeof node.start === 'number' &&
        typeof node.end === 'number'
      ) {
        const ownText = collectStaticText(node);
        const siblings: any[] = parentJsxNode?.children ?? [];
        const parsedElement = makeParsedElement(source, {
          tag,
          classes: staticAttribute(opening, 'className') ?? staticAttribute(opening, 'class') ?? '',
          id: staticAttribute(opening, 'id') || undefined,
          staticText: ownText.text,
          parentText: parentJsxNode ? collectStaticText(parentJsxNode).text : '',
          parentTag: parentElement?.tag,
          parentClasses: parentElement?.classes,
          previousSiblingText: siblingText(siblings, siblingIndex, -1),
          nextSiblingText: siblingText(siblings, siblingIndex, 1),
          dynamic: ownText.dynamic,
          directTextDynamic: hasDynamicDirectText(node.children ?? []),
          openingTagRange: { start: opening.start, end: opening.end },
          elementRange: { start: node.start, end: node.end },
        });
        elements.push(parsedElement);
        (node.children ?? []).forEach((child: any, index: number) =>
          walk(child, parsedElement, node, index),
        );
        return;
      }
    }

    if (node.type === 'JSXText' && parentElement) {
      const text = normalizeText(node.value);
      if (text && typeof node.start === 'number' && typeof node.end === 'number') {
        textNodes.push({
          text,
          range: { start: node.start, end: node.end },
          syntax: 'plain',
          expectedSource: source.slice(node.start, node.end),
          element: parentElement,
          ...directTextMetadata(parentJsxNode?.children ?? [], siblingIndex),
        });
      }
      return;
    }

    if (node.type === 'JSXExpressionContainer' && parentElement) {
      const expression = node.expression;
      if (
        expression?.type === 'StringLiteral' &&
        typeof expression.start === 'number' &&
        typeof expression.end === 'number'
      ) {
        const expectedSource = source.slice(expression.start, expression.end);
        const quote = expectedSource[0];
        const syntax: TextSyntax | undefined =
          quote === "'" ? 'quoted-single' : quote === '"' ? 'quoted-double' : undefined;
        if (syntax && normalizeText(expression.value)) {
          textNodes.push({
            text: normalizeText(expression.value),
            range: { start: expression.start, end: expression.end },
            syntax,
            expectedSource,
            element: parentElement,
            ...directTextMetadata(parentJsxNode?.children ?? [], siblingIndex),
          });
        }
        return;
      }
    }

    walkObjectValues(node, (child) => walk(child, parentElement, parentJsxNode, siblingIndex));
  };

  walk(ast);
  return { kind: 'jsx', elements, textNodes };
}
