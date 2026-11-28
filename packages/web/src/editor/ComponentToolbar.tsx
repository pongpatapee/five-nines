import type { ComponentKind } from '@five-nines/sim';
import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { COMPONENTS } from '../components/registry.ts';
import { build, ComponentArt, componentNames } from '../theme/index.ts';
import { PALETTE_DRAG_TYPE } from './config.ts';

export interface ComponentToolbarProps {
  /** The level's palette, in order. */
  components: readonly ComponentKind[];
  /** The kind picked to place, or null. */
  armed: ComponentKind | null;
  /** Pick a kind (its card shows in the side panel), or put it down again (null). */
  onArm(kind: ComponentKind | null): void;
  /** The kind under the pointer, or null: the cost meter above Run previews adding it. */
  onHover(kind: ComponentKind | null): void;
}

/**
 * The component bar floating over the top of the canvas (docs/design.md, "Build"): the level's palette as icons. Click
 * one to pick it up (its card shows in the side panel), then click the canvas to place it; click it again or press Esc
 * to put it down. Icons also drag onto the canvas. A toolbar for assistive tech: one stop in the tab order, the arrow
 * keys, Home and End move along it.
 */
export function ComponentToolbar({ components, armed, onArm, onHover }: ComponentToolbarProps) {
  const [current, setCurrent] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const focusAt = (index: number) => {
    const next = (index + components.length) % components.length;
    setCurrent(next);
    buttons.current[next]?.focus();
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    // Moves from the button the key was pressed on, which is the focused one.
    const at = buttons.current.indexOf(event.target as HTMLButtonElement);
    if (at === -1) return;
    const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: components.length - 1 };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    focusAt(to);
  };
  const handleDragStart = (event: DragEvent<HTMLButtonElement>, kind: ComponentKind) => {
    event.dataTransfer.setData(PALETTE_DRAG_TYPE, kind);
    event.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <div className="component-bar" role="toolbar" aria-label={build.toolbar} aria-orientation="horizontal" onKeyDown={handleKeyDown}>
      {components.map((kind, index) => {
        const name = componentNames[kind];
        const price = COMPONENTS[kind].priceLabel;
        return (
          <button
            key={kind}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            className="component-bar__item"
            data-kind={kind}
            aria-pressed={armed === kind}
            aria-label={`${name.product}, ${name.concept}, ${price}`}
            tabIndex={index === current ? 0 : -1}
            draggable
            onDragStart={(event) => handleDragStart(event, kind)}
            onFocus={() => setCurrent(index)}
            onClick={() => onArm(armed === kind ? null : kind)}
            onMouseEnter={() => onHover(kind)}
            onMouseLeave={() => onHover(null)}
          >
            <ComponentArt kind={kind} size={28} />
            <span className="component-bar__label" aria-hidden>
              {name.short}
            </span>
            <span className="component-bar__tip" aria-hidden>
              <span className="component-bar__tip-product">{name.product}</span>
              <span className="component-bar__tip-concept">{name.concept}</span>
              <span className="component-bar__tip-price num">{price}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
