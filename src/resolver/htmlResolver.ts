import { parse } from 'parse5';
import type { ParsedElement, ParsedSourceFile, ParsedTextNode } from './types';
import { collectStaticText, directTextMetadata, makeParsedElement, siblingText } from './parserUtils';
import { normalizeText } from '../utils/scoring';

const NON_EDITABLE_TAGS = new Set(['script', 'style', 'noscript', 'template']);

export function parseHtmlSource(source: string): ParsedSourceFile {
  const document = parse(source, { sourceCodeLocationInfo: true }) as any;
  const elements: ParsedElement[] = [];
  const textNodes: ParsedTextNode[] = [];

  const walk = (
    node: any,
    parentElement?: ParsedElement,
    parentNode?: any,
    siblingIndex = -1,
  ): void => {
    let currentElement = parentElement;
    const tag = typeof node.tagName === 'string' ? node.tagName.toLocaleLowerCase() : undefined;
    const location = node.sourceCodeLocation;

    if (tag && NON_EDITABLE_TAGS.has(tag)) {
      return;
    }

    if (tag && location?.startTag) {
      const attributes = new Map<string, string>(
        (node.attrs ?? []).map((attribute: any) => [
          String(attribute.name).toLocaleLowerCase(),
          String(attribute.value ?? ''),
        ]),
      );
      const ownText = collectStaticText(node);
      const siblings: any[] = parentNode?.childNodes ?? [];
      const parentText = parentNode ? collectStaticText(parentNode).text : '';
      currentElement = makeParsedElement(source, {
        tag,
        classes: attributes.get('class') ?? '',
        id: attributes.get('id') || undefined,
        staticText: ownText.text,
        parentText,
        parentTag: parentElement?.tag,
        parentClasses: parentElement?.classes,
        previousSiblingText: siblingText(siblings, siblingIndex, -1),
        nextSiblingText: siblingText(siblings, siblingIndex, 1),
        dynamic: ownText.dynamic,
        openingTagRange: {
          start: location.startTag.startOffset,
          end: location.startTag.endOffset,
        },
        elementRange: {
          start: location.startOffset,
          end: location.endOffset,
        },
      });
      elements.push(currentElement);
    }

    if (
      node.nodeName === '#text' &&
      currentElement &&
      location &&
      !NON_EDITABLE_TAGS.has(currentElement.tag)
    ) {
      const text = normalizeText(node.value);
      if (text) {
        textNodes.push({
          text,
          range: { start: location.startOffset, end: location.endOffset },
          syntax: 'plain',
          expectedSource: source.slice(location.startOffset, location.endOffset),
          element: currentElement,
          ...directTextMetadata(parentNode?.childNodes ?? [], siblingIndex),
        });
      }
    }

    const children: any[] = node.childNodes ?? [];
    children.forEach((child, index) => walk(child, currentElement, node, index));

    if (node.content) {
      walk(node.content, currentElement, node, 0);
    }
  };

  walk(document);
  return { kind: 'html', elements, textNodes };
}
