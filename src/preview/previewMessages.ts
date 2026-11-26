import type { ClientMessage, ElementDescriptor } from '../types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isElement(value: unknown): value is ElementDescriptor {
  if (!isRecord(value)) return false;
  if (![value.tag, value.text, value.classes, value.parentText].every((part) => typeof part === 'string')) {
    return false;
  }
  const optional = [value.id, value.previousSiblingText, value.nextSiblingText, value.domPath, value.parentTag, value.parentClasses];
  if (!optional.every((part) => part === undefined || typeof part === 'string')) {
    return false;
  }
  const node = value.textNode;
  return node === undefined || (
    isRecord(node) && typeof node.index === 'number' && Number.isSafeInteger(node.index) && node.index >= 0 &&
    [node.text, node.previousText, node.nextText].every((part) => typeof part === 'string')
  );
}

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'ready':
      return true;
    case 'shellCommand':
      return value.command === 'reload' || value.command === 'toggleEditMode' || value.command === 'reference';
    case 'elementSelected':
    case 'referenceSelected':
      return isElement(value.element);
    case 'textChanged':
      return isElement(value.element) && [value.requestId, value.oldText, value.newText].every((part) => typeof part === 'string');
    case 'typographyChanged':
      if (!isElement(value.element) || typeof value.requestId !== 'string') return false;
      switch (value.action) {
        case 'bold':
        case 'italic':
        case 'underline':
          return typeof value.value === 'boolean';
        case 'fontSize':
        case 'fontFamily':
          return typeof value.value === 'string';
        default:
          return false;
      }
    default:
      return false;
  }
}
