import type { SourceKind } from '../resolver/types';
import type { TypographyAction } from '../types';

export interface TransformResult {
  ok: boolean;
  text?: string;
  error?: string;
}

const TAILWIND_WEIGHT = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/;
const TAILWIND_SIZE = /^text-(?:xs|sm|base|lg|xl|[2-9]xl)$/;
const TAILWIND_ARBITRARY_SIZE = /^text-\[(?:\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh))\]$/;
const TAILWIND_FAMILY = /^\[font-family:.+\]$/;

function insertAttribute(openingTag: string, attribute: string): string {
  const closeIndex = openingTag.lastIndexOf('/>') >= 0
    ? openingTag.lastIndexOf('/>')
    : openingTag.lastIndexOf('>');
  if (closeIndex < 0) {
    return openingTag;
  }
  const needsSpace = closeIndex > 0 && !/\s/.test(openingTag[closeIndex - 1]);
  return `${openingTag.slice(0, closeIndex)}${needsSpace ? ' ' : ''}${attribute}${openingTag.slice(closeIndex)}`;
}

function classAttributeName(kind: SourceKind): string {
  return kind === 'jsx' ? 'className' : 'class';
}

function updateTailwindClasses(
  classes: string[],
  action: TypographyAction,
  value: string | boolean,
): string[] {
  let next = [...classes];
  if (action === 'bold') {
    next = next.filter((className) => !TAILWIND_WEIGHT.test(className));
    next.push(value === true ? 'font-bold' : 'font-normal');
  } else if (action === 'italic') {
    next = next.filter((className) => className !== 'italic' && className !== 'not-italic');
    next.push(value === true ? 'italic' : 'not-italic');
  } else if (action === 'underline') {
    next = next.filter((className) => className !== 'underline' && className !== 'no-underline');
    next.push(value === true ? 'underline' : 'no-underline');
  } else if (action === 'fontSize') {
    const size = normalizeSize(String(value));
    next = next.filter(
      (className) => !TAILWIND_SIZE.test(className) && !TAILWIND_ARBITRARY_SIZE.test(className),
    );
    next.push(`text-[${size}]`);
  } else if (action === 'fontFamily') {
    const family = normalizeFamily(String(value))
      .replace(/\s+/g, '_')
      .replace(/[\[\]'"\\]/g, '');
    next = next.filter((className) => !TAILWIND_FAMILY.test(className));
    next.push(`[font-family:${family}]`);
  }
  return [...new Set(next.filter(Boolean))];
}

function normalizeSize(value: string): string {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?(?:px|rem|em|%|vw|vh)?$/.test(trimmed)) {
    throw new Error('Font size must be a positive CSS size such as 32px or 2rem.');
  }
  return /[a-z%]$/i.test(trimmed) ? trimmed : `${trimmed}px`;
}

function normalizeFamily(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100 || /[;{}<>]/.test(trimmed)) {
    throw new Error('The font family value is not safe to write.');
  }
  return trimmed;
}

function cssChange(
  action: TypographyAction,
  value: string | boolean,
): { cssName: string; jsName: string; cssValue: string; jsValue: string } {
  switch (action) {
    case 'bold':
      return {
        cssName: 'font-weight',
        jsName: 'fontWeight',
        cssValue: value === true ? '700' : '400',
        jsValue: value === true ? '700' : '400',
      };
    case 'italic':
      return {
        cssName: 'font-style',
        jsName: 'fontStyle',
        cssValue: value === true ? 'italic' : 'normal',
        jsValue: JSON.stringify(value === true ? 'italic' : 'normal'),
      };
    case 'underline':
      return {
        cssName: 'text-decoration',
        jsName: 'textDecoration',
        cssValue: value === true ? 'underline' : 'none',
        jsValue: JSON.stringify(value === true ? 'underline' : 'none'),
      };
    case 'fontSize': {
      const size = normalizeSize(String(value));
      return {
        cssName: 'font-size',
        jsName: 'fontSize',
        cssValue: size,
        jsValue: JSON.stringify(size),
      };
    }
    case 'fontFamily': {
      const family = normalizeFamily(String(value));
      return {
        cssName: 'font-family',
        jsName: 'fontFamily',
        cssValue: family,
        jsValue: JSON.stringify(family),
      };
    }
  }
}

function upsertCssDeclaration(style: string, property: string, value: string): string {
  // Attribute character references include a semicolon that belongs to the value.
  const declarations = (style.match(/(?:&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|[^;])+/gi) ?? [])
    .map((part) => part.trim())
    .filter(Boolean);
  const propertyPattern = new RegExp(`^${property.replace('-', '\\-')}\\s*:`, 'i');
  const next = declarations.filter((declaration) => !propertyPattern.test(declaration));
  next.push(`${property}: ${value}`);
  return `${next.join('; ')};`;
}

function applyTailwind(
  openingTag: string,
  kind: SourceKind,
  action: TypographyAction,
  value: string | boolean,
): TransformResult {
  const attributeName = classAttributeName(kind);
  const staticPattern = new RegExp(`\\b${attributeName}\\s*=\\s*(["'])([\\s\\S]*?)\\1`);
  const match = staticPattern.exec(openingTag);
  let classes: string[] = [];
  if (match) {
    classes = match[2].split(/\s+/).filter(Boolean);
  } else if (new RegExp(`\\b${attributeName}\\s*=`).test(openingTag)) {
    return { ok: false, error: `Dynamic ${attributeName} expressions are not rewritten.` };
  }

  const nextClasses = updateTailwindClasses(classes, action, value).join(' ');
  if (match) {
    const full = match[0];
    const quote = match[1];
    const replacement = `${attributeName}=${quote}${nextClasses}${quote}`;
    return {
      ok: true,
      text: `${openingTag.slice(0, match.index)}${replacement}${openingTag.slice(match.index + full.length)}`,
    };
  }

  return { ok: true, text: insertAttribute(openingTag, `${attributeName}="${nextClasses}"`) };
}

function applyHtmlStyle(
  openingTag: string,
  action: TypographyAction,
  value: string | boolean,
): TransformResult {
  const change = cssChange(action, value);
  const cssValue = change.cssValue
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const staticPattern = /\bstyle\s*=\s*(["'])([\s\S]*?)\1/;
  const match = staticPattern.exec(openingTag);
  if (match) {
    const quote = match[1];
    const nextStyle = upsertCssDeclaration(match[2], change.cssName, cssValue);
    const replacement = `style=${quote}${nextStyle}${quote}`;
    return {
      ok: true,
      text: `${openingTag.slice(0, match.index)}${replacement}${openingTag.slice(match.index + match[0].length)}`,
    };
  }
  if (/\bstyle\s*=/.test(openingTag)) {
    return { ok: false, error: 'Dynamic style expressions are not rewritten.' };
  }
  return {
    ok: true,
    text: insertAttribute(openingTag, `style="${change.cssName}: ${cssValue};"`),
  };
}

function applyJsxStyle(
  openingTag: string,
  action: TypographyAction,
  value: string | boolean,
): TransformResult {
  const change = cssChange(action, value);
  const objectPattern = /\bstyle\s*=\s*\{\s*\{([\s\S]*?)\}\s*\}/;
  const match = objectPattern.exec(openingTag);
  if (match) {
    if (/[{}]|\.\.\.|=>/.test(match[1])) {
      return { ok: false, error: 'Complex JSX style objects are not rewritten.' };
    }
    const propertyPattern = new RegExp(`\\b${change.jsName}\\s*:\\s*([^,}]+)\\s*,?`, 'g');
    const withoutExisting = match[1].replace(propertyPattern, '').trim().replace(/,+\s*$/, '');
    const separator = withoutExisting ? ', ' : '';
    const replacement = `style={{ ${withoutExisting}${separator}${change.jsName}: ${change.jsValue} }}`;
    return {
      ok: true,
      text: `${openingTag.slice(0, match.index)}${replacement}${openingTag.slice(match.index + match[0].length)}`,
    };
  }
  if (/\bstyle\s*=/.test(openingTag)) {
    return { ok: false, error: 'Dynamic or complex JSX style expressions are not rewritten.' };
  }
  return {
    ok: true,
    text: insertAttribute(openingTag, `style={{ ${change.jsName}: ${change.jsValue} }}`),
  };
}

export function applyTypographyToOpeningTag(
  openingTag: string,
  kind: SourceKind,
  action: TypographyAction,
  value: string | boolean,
  tailwind: boolean,
): TransformResult {
  try {
    if (tailwind) {
      return applyTailwind(openingTag, kind, action, value);
    }
    return kind === 'jsx'
      ? applyJsxStyle(openingTag, action, value)
      : applyHtmlStyle(openingTag, action, value);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function looksLikeTailwindClasses(classes: string): boolean {
  return classes
    .split(/\s+/)
    .some(
      (className) =>
        TAILWIND_WEIGHT.test(className) ||
        TAILWIND_SIZE.test(className) ||
        TAILWIND_ARBITRARY_SIZE.test(className) ||
        ['italic', 'not-italic', 'underline', 'no-underline'].includes(className),
    );
}
