import type { ComponentKind } from '@five-nines/sim';
import { useMemo } from 'react';
import { COMPONENTS } from '../components/registry.ts';
import { GuideLink } from '../guide/FieldGuideProvider.tsx';
import { introDiagram } from '../guide/intro.ts';
import { build, ComponentArt, ComponentIntro, componentNames } from '../theme/index.ts';

export interface ComponentInfoProps {
  kind: ComponentKind;
  /** Place one where it fits in the flow: the way in without a pointer. */
  onAdd(): void;
}

/**
 * The side panel while a kind is picked on the component bar: its introduction card (what it is, the wiring, how to
 * use it, the rule of thumb), then its sizes and prices, with a button that places one in the flow.
 */
export function ComponentInfo({ kind, onAdd }: ComponentInfoProps) {
  const name = componentNames[kind];
  const { per, rows } = COMPONENTS[kind].reference;
  const diagram = useMemo(() => introDiagram(kind), [kind]);
  return (
    <section className="editor-section component-info" aria-labelledby="component-info-title">
      <header className="inspector__header">
        <span className="inspector__art" aria-hidden>
          <ComponentArt kind={kind} size={40} />
        </span>
        <div className="inspector__names">
          <h2 id="component-info-title" className="editor-section__title">
            {name.product}
            <span className="inspector__concept"> {name.concept}</span>
          </h2>
          <div className="component-info__price num">{COMPONENTS[kind].priceLabel}</div>
        </div>
      </header>
      <button type="button" className="btn btn--sm component-info__add" onClick={onAdd}>
        {build.addToCanvas}
      </button>
      <ComponentIntro kind={kind} diagram={diagram} variant="panel" />
      <table className="reference-card component-info__sizes">
        {per && <caption className="component-info__per">Prices {per}</caption>}
        <tbody>
          {rows.map(([option, capacity, price]) => (
            <tr key={option}>
              <td>{option}</td>
              <td className="num">{capacity}</td>
              <td className="num">{price}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <GuideLink entry={kind} className="inspector__guide" />
    </section>
  );
}
