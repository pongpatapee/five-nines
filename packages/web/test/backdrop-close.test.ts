/** Clicking outside an overlay's card closes it: the napkin math, the hints and the field guide share one rule. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { backdropClose } from '../src/screens/escape.ts';

const backdrop = { name: 'backdrop' };
const input = { name: 'input inside the card' };
const on = (target: object) => ({ target, currentTarget: backdrop });

describe('backdropClose', () => {
  it('closes on a click that starts and ends on the backdrop', () => {
    const onClose = vi.fn();
    const handlers = backdropClose(onClose);
    handlers.onPointerDown(on(backdrop));
    handlers.onClick(on(backdrop));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open for a click inside the card', () => {
    const onClose = vi.fn();
    const handlers = backdropClose(onClose);
    handlers.onPointerDown(on(input));
    handlers.onClick(on(input));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open when a press starts inside (selecting text in an input) and is released outside', () => {
    const onClose = vi.fn();
    const handlers = backdropClose(onClose);
    handlers.onPointerDown(on(input));
    // The browser reports such a click on the common ancestor: the backdrop.
    handlers.onClick(on(backdrop));
    expect(onClose).not.toHaveBeenCalled();
    // And the next real click outside still closes it.
    handlers.onPointerDown(on(backdrop));
    handlers.onClick(on(backdrop));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open when a press starts outside and is released inside', () => {
    const onClose = vi.fn();
    const handlers = backdropClose(onClose);
    handlers.onPointerDown(on(backdrop));
    handlers.onClick(on(input));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('the overlays that close on a click outside', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

  it.each([
    ['the napkin math', '../src/screens/EstimateStep.tsx', 'estimate-overlay'],
    ['the hints', '../src/screens/HintsDialog.tsx', 'hints-overlay'],
    ['the field guide', '../src/guide/FieldGuideProvider.tsx', 'guide-overlay'],
  ])('%s spreads the shared backdrop handlers, closed as by Esc', (_, path, overlay) => {
    const code = source(path);
    expect(code).toContain('useBackdropClose(onClose)');
    expect(code).toContain(`className="${overlay}" {...backdrop}`);
    expect(code).toContain('useEscape(onClose)');
  });
});
