import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElementDescriptor } from '../types';
import { normalizeText, scoreElement, textSimilarity } from '../utils/scoring';

describe('source scoring', () => {
  it('normalizes browser and source whitespace consistently', () => {
    assert.equal(normalizeText('\n  Build   your\u00a0business  '), 'Build your business');
  });

  it('strongly prefers matching ids and classes', () => {
    const selected: ElementDescriptor = {
      tag: 'h1',
      text: 'Build your business',
      classes: 'text-5xl font-bold hero',
      id: 'headline',
      parentText: 'Build your business Start today',
    };
    const strong = scoreElement(
      selected,
      {
        tag: 'h1',
        staticText: 'Build your business',
        classes: 'hero font-bold text-5xl',
        id: 'headline',
        parentText: 'Build your business Start today',
        previousSiblingText: '',
        nextSiblingText: 'Start today',
      },
      true,
    );
    const weak = scoreElement(
      selected,
      {
        tag: 'h1',
        staticText: 'Build your business',
        classes: 'other',
        id: 'different',
        parentText: 'Unrelated section',
        previousSiblingText: '',
        nextSiblingText: '',
      },
      true,
    );
    assert.ok(strong - weak > 150);
  });

  it('uses token overlap for contextual text', () => {
    assert.ok(textSimilarity('Build your company today', 'Build your business today') > 0.5);
    assert.equal(textSimilarity('', 'Anything'), 0);
  });

  it('rejects a source element with a different rendered tag', () => {
    const selected: ElementDescriptor = {
      tag: 'h1',
      text: 'Repeated copy',
      classes: '',
      parentText: '',
    };
    assert.equal(
      scoreElement(
        selected,
        {
          tag: 'p',
          staticText: 'Repeated copy',
          classes: '',
          parentText: '',
          previousSiblingText: '',
          nextSiblingText: '',
        },
        true,
      ),
      Number.NEGATIVE_INFINITY,
    );
  });
});
