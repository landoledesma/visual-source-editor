import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyTypographyToOpeningTag } from '../editor/typographyTransforms';

describe('typography source transforms', () => {
  it('updates Tailwind font weight without touching unrelated classes', () => {
    const result = applyTypographyToOpeningTag(
      '<h1 className="hero font-normal text-5xl">',
      'jsx',
      'bold',
      true,
      true,
    );
    assert.equal(result.ok, true);
    assert.equal(result.text, '<h1 className="hero text-5xl font-bold">');
  });

  it('adds an arbitrary Tailwind size', () => {
    const result = applyTypographyToOpeningTag(
      '<h1 class="text-xl title">',
      'astro',
      'fontSize',
      '32px',
      true,
    );
    assert.equal(result.text, '<h1 class="title text-[32px]">');
  });

  it('uses inline CSS for non-Tailwind HTML', () => {
    const result = applyTypographyToOpeningTag(
      '<p class="lead" style="color: red;">',
      'html',
      'italic',
      true,
      false,
    );
    assert.equal(result.text, '<p class="lead" style="color: red; font-style: italic;">');
  });

  it('encodes new font family quotes and preserves existing style references', () => {
    const result = applyTypographyToOpeningTag('<p>', 'html', 'fontFamily', '"Rock & Roll"', false);
    assert.equal(result.text, '<p style="font-family: &quot;Rock &amp; Roll&quot;;">');

    const updated = applyTypographyToOpeningTag(result.text!, 'html', 'italic', true, false);
    assert.equal(updated.text, '<p style="font-family: &quot;Rock &amp; Roll&quot;; font-style: italic;">');

    const singleQuoted = applyTypographyToOpeningTag(
      "<p style='color: red;'>", 'astro', 'fontFamily', "'Times New Roman'", false,
    );
    assert.equal(singleQuoted.text, "<p style='color: red; font-family: &#39;Times New Roman&#39;;'>");
    const unquoted = applyTypographyToOpeningTag('<p style=color:red>', 'html', 'italic', true, false);
    assert.equal(unquoted.ok, false);
  });

  it('uses a JSX style object for non-Tailwind JSX', () => {
    const result = applyTypographyToOpeningTag(
      '<p className="lead">',
      'jsx',
      'underline',
      true,
      false,
    );
    assert.equal(result.text, '<p className="lead" style={{ textDecoration: "underline" }}>');
  });

  it('refuses dynamic class expressions', () => {
    const result = applyTypographyToOpeningTag(
      '<h1 className={styles.title}>',
      'jsx',
      'bold',
      true,
      true,
    );
    assert.equal(result.ok, false);
  });

  it('refuses complex JSX style objects', () => {
    const result = applyTypographyToOpeningTag(
      '<h1 style={{ ...styles.title, color: theme.primary }}>',
      'jsx',
      'bold',
      true,
      false,
    );
    assert.equal(result.ok, false);
  });
});
