import type { ElementDescriptor } from '../types';

export interface ScorableElement {
  tag: string;
  classes: string;
  id?: string;
  staticText: string;
  parentText: string;
  previousSiblingText: string;
  nextSiblingText: string;
}

export function normalizeText(value: string | undefined | null): string {
  return (value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function splitClasses(value: string | undefined | null): string[] {
  return [...new Set((value ?? '').split(/\s+/).map((item) => item.trim()).filter(Boolean))];
}

export function jaccardSimilarity(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 && right.length === 0) {
    return 1;
  }

  const a = new Set(left);
  const b = new Set(right);
  let intersection = 0;
  for (const value of a) {
    if (b.has(value)) {
      intersection += 1;
    }
  }

  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : intersection / union;
}

export function textSimilarity(left: string | undefined, right: string | undefined): number {
  const normalizedLeft = normalizeText(left).toLocaleLowerCase();
  const normalizedRight = normalizeText(right).toLocaleLowerCase();
  if (!normalizedLeft || !normalizedRight) {
    return 0;
  }
  if (normalizedLeft === normalizedRight) {
    return 1;
  }

  const leftTokens = normalizedLeft.split(/\s+/);
  const rightTokens = normalizedRight.split(/\s+/);
  return jaccardSimilarity(leftTokens, rightTokens);
}

export function scoreElement(
  selected: ElementDescriptor,
  candidate: ScorableElement,
  exactText: boolean,
): number {
  if (selected.tag.toLocaleLowerCase() !== candidate.tag.toLocaleLowerCase()) {
    return Number.NEGATIVE_INFINITY;
  }

  let score = 30;
  const selectedId = selected.id?.trim();
  const candidateId = candidate.id?.trim();
  if (selectedId && candidateId) {
    score += selectedId === candidateId ? 100 : -60;
  }

  const selectedClasses = splitClasses(selected.classes);
  const candidateClasses = splitClasses(candidate.classes);
  if (selectedClasses.length > 0 && candidateClasses.length > 0) {
    const similarity = jaccardSimilarity(selectedClasses, candidateClasses);
    score += similarity * 55;
    if (similarity === 1) {
      score += 15;
    }
  }

  if (exactText) {
    score += 100;
  } else {
    score += textSimilarity(selected.text, candidate.staticText) * 45;
  }

  score += textSimilarity(selected.parentText, candidate.parentText) * 20;
  score += textSimilarity(selected.previousSiblingText, candidate.previousSiblingText) * 10;
  score += textSimilarity(selected.nextSiblingText, candidate.nextSiblingText) * 10;

  return Math.round(score * 100) / 100;
}
