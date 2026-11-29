/** The component bar floating over the canvas: a labelled toolbar, one stop in the tab order, the picked kind pressed. */
import { getLevel, LEVELS } from '@five-nines/sim';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { COMPONENTS } from '../src/components/registry.ts';
import { ComponentInfo } from '../src/editor/ComponentInfo.tsx';
import { ComponentToolbar } from '../src/editor/ComponentToolbar.tsx';
import { build, componentNames } from '../src/theme/index.ts';

const flashSale = getLevel('10-flash-sale')!;

describe('the component bar', () => {
  const html = renderToStaticMarkup(createElement(ComponentToolbar, { components: flashSale.components, armed: 'queue', onArm: () => {}, onHover: () => {} }));

  it('is a toolbar named for what it holds, with a labelled, draggable button per kind on the palette', () => {
    expect(html).toContain(`role="toolbar" aria-label="${build.toolbar}"`);
    for (const kind of flashSale.components) {
      const { product, concept } = componentNames[kind];
      expect(html).toContain(`aria-label="${product}, ${concept}, ${COMPONENTS[kind].priceLabel}"`);
    }
    expect(html.match(/draggable="true"/g)).toHaveLength(flashSale.components.length);
  });

  it('names each kind under its icon in a word, short enough for the button', () => {
    for (const kind of flashSale.components) expect(html).toContain(`<span class="component-bar__label" aria-hidden="true">${componentNames[kind].short}</span>`);
    for (const name of Object.values(componentNames)) expect(name.short.length, name.short).toBeLessThanOrEqual(8);
  });

  it("names every kind on every level's palette, chapter 4's CDN, DNS and S3 included", () => {
    for (const level of LEVELS) {
      const bar = renderToStaticMarkup(createElement(ComponentToolbar, { components: level.components, armed: null, onArm: () => {}, onHover: () => {} }));
      for (const kind of level.components) expect(bar, `${level.id}: ${kind}`).toContain(`>${componentNames[kind].short}</span>`);
    }
    expect([componentNames.cdn.short, componentNames.dns.short, componentNames.blobStorage.short]).toEqual(['CDN', 'DNS', 'S3']);
  });

  it('has one stop in the tab order (the arrow keys move along it) and marks the picked kind', () => {
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toMatch(/data-kind="queue" aria-pressed="true"/);
  });
});

describe("the picked kind's card in the side panel", () => {
  it('shows the introduction card, its sizes and prices, and a way to add one without a pointer', () => {
    const html = renderToStaticMarkup(createElement(ComponentInfo, { kind: 'cache', onAdd: () => {} }));
    expect(html).toContain('data-variant="panel"');
    expect(html).toContain('class="intro-diagram"');
    for (const [option, , price] of COMPONENTS.cache.reference.rows) {
      expect(html).toContain(option);
      expect(html).toContain(price);
    }
    expect(html).toContain(build.addToCanvas);
  });
});
