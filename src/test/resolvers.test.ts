import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAstroSource } from '../resolver/astroResolver';
import { parseHtmlSource } from '../resolver/htmlResolver';
import { parseJsxSource } from '../resolver/jsxResolver';

describe('source parsers', () => {
  it('locates static HTML text and its opening tag', () => {
    const source = '<main><script>Hidden script copy</script><h1 class="hero">\n  Hello world\n</h1></main>';
    const parsed = parseHtmlSource(source);
    const text = parsed.textNodes.find((candidate) => candidate.text === 'Hello world');
    assert.ok(text);
    assert.equal(source.slice(text.range.start, text.range.end), '\n  Hello world\n');
    assert.equal(text.element.expectedOpeningTag, '<h1 class="hero">');
    assert.equal(parsed.textNodes.some((candidate) => candidate.text === 'Hidden script copy'), false);
  });

  it('distinguishes JSX static text from dynamic content', () => {
    const source = `export function Hero({ title }: { title: string }) {
      return <section className="hero"><h1>{title}</h1><p className="copy">Static copy</p></section>;
    }`;
    const parsed = parseJsxSource(source, true);
    const paragraph = parsed.textNodes.find((candidate) => candidate.text === 'Static copy');
    const heading = parsed.elements.find((candidate) => candidate.tag === 'h1');
    assert.ok(paragraph);
    assert.equal(paragraph.element.classes, 'copy');
    assert.equal(heading?.dynamic, true);
    assert.equal(parsed.textNodes.some((candidate) => candidate.text === 'title'), false);
  });

  it('locates Astro text and marks expressions as dynamic', async () => {
    const source = `---
const title = 'Dynamic title';
---
<section class="hero">
  <h1>{title}</h1>
  <p class="copy">Static Astro copy</p>
</section>`;
    const parsed = await parseAstroSource(source);
    const paragraph = parsed.textNodes.find((candidate) => candidate.text === 'Static Astro copy');
    const heading = parsed.elements.find((candidate) => candidate.tag === 'h1');
    assert.ok(paragraph);
    assert.equal(paragraph.element.expectedOpeningTag, '<p class="copy">');
    assert.equal(heading?.dynamic, true);
  });

  it('converts Astro Unicode byte offsets to exact editor ranges for full elements and text', async () => {
    const source = '<section>Más 🚀\n<h1>¡Sí! <span class="block">Inteligencia 🌎</span></h1></section>';
    const parsed = await parseAstroSource(source);
    const span = parsed.elements.find((element) => element.tag === 'span')!;
    const text = parsed.textNodes.find((node) => node.element === span)!;
    assert.equal(source.slice(span.elementRange.start, span.elementRange.end), '<span class="block">Inteligencia 🌎</span>');
    assert.equal(source.slice(text.range.start, text.range.end), 'Inteligencia 🌎');
    assert.equal(span.expectedOpeningTag, '<span class="block">');
  });
});
