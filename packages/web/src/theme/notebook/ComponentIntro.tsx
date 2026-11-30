/**
 * Meeting a component: an index card taped into the notebook (docs/design.md, "Meeting a component"). What it is and
 * when to reach for it, how it's typically wired (the diagram, drawn with the canvas's own doodles from
 * `introDiagram`), how to use it in the game, and Erasmus's rule of thumb. The same card opens as a page introduces
 * the kind, from the palette's "what's this?", and inside the kind's field guide entry.
 */
import { BLOB_STORAGE, COMFORTABLE_UTILIZATION, type ComponentKind, type Endpoint } from '@five-nines/sim';
import { useEffect, useId, useRef } from 'react';
import { formatCount, formatPercent } from '../../format.ts';
import type { IntroDiagram } from '../../guide/intro.ts';
import type { BuildScript, ComponentIntroProps, ComponentIntroScript } from '../contract.ts';
import { NOTEBOOK_SCRIPT } from './cast.ts';
import { Erasmus } from './Characters.tsx';
import { ComponentDoodle } from './doodles.tsx';
import { COMPONENT_NAMES } from './names.ts';

/** The card's words for one kind. About 60 words in all (`test/word-budget.test.ts`). */
export interface IntroCopy {
  /** What it is and when to reach for it: one or two short sentences. */
  what: string;
  /** How to use it in this game: one or two lines. */
  use: string;
  /** Erasmus's rule of thumb, or the gotcha: a short line. */
  gotcha: string;
}

const N = (kind: Endpoint) => COMPONENT_NAMES[kind].product;

export const INTRO_COPY: Readonly<Record<ComponentKind, IntroCopy>> = {
  appServer: {
    what: 'Runs your code. Every request needs some CPU time on one of its vCPUs.',
    use: `Connect ${N('clients')} to ${N('appServer')}. Pick its size and instances in the inspector; several instances need an ${N('loadBalancer')} in front.`,
    gotcha: `Size for the peak with headroom: past ${formatPercent(COMFORTABLE_UTILIZATION)} busy, p99 climbs.`,
  },
  loadBalancer: {
    what: "Spreads requests across several app servers. Reach for it when one server isn't enough, or losing one mustn't take the site down.",
    use: `Connect ${N('clients')} to the ${N('loadBalancer')}, then the ${N('loadBalancer')} to each ${N('appServer')}. Set its health checks in the inspector.`,
    gotcha: 'It keeps sending to a crashed server until health checks notice.',
  },
  database: {
    what: 'Keeps the data: every write, and every read nothing else answers. Reach for it once requests read or write data.',
    use: `Drag from ${N('appServer')}'s right handle to ${N('database')}'s left handle. Pick its size in the inspector.`,
    gotcha: "Reads and writes share one machine, and each write costs several reads' worth of work.",
  },
  cache: {
    what: 'Keeps popular data in memory, so most reads skip the database. Reach for it when the same items are read again and again.',
    use: `Connect ${N('appServer')} to ${N('cache')} and to ${N('database')}: on a miss, ${N('appServer')} reads ${N('database')} itself. Set memory and expiry in the inspector.`,
    gotcha: 'It starts empty, and writes still go to the database.',
  },
  readReplicas: {
    what: "Read-only copies of the database. Reach for them when reads outgrow one machine but writes don't.",
    use: `Connect ${N('database')} to the replicas so they copy its writes, and ${N('appServer')} to the replicas for its reads.`,
    gotcha: "Replicas run a little behind, and furthest behind when they're busy.",
  },
  shards: {
    what: 'Splits the data across several databases by a key. Reach for them when writes outgrow the biggest database.',
    use: `Connect ${N('appServer')} to the shards instead of a single ${N('database')}. Pick the shard key in the inspector.`,
    gotcha: 'A key that bunches busy records together loads one shard and idles the rest.',
  },
  queue: {
    what: `Holds work so ${N('appServer')} can answer at once, while workers do it later. Reach for it when a spike outruns what's downstream.`,
    use: `Connect ${N('appServer')} to ${N('queue')}, and ${N('queue')} to ${N('paymentProvider')}. Set its size and workers in the inspector.`,
    gotcha: 'A queue buys time, not capacity: the backlog still has to drain.',
  },
  paymentProvider: {
    what: "Someone else's service that charges cards. You can't resize it, and it refuses calls over its rate limit.",
    use: `Connect ${N('appServer')} to ${N('paymentProvider')}, directly or through a queue. There's nothing to set.`,
    gotcha: `A direct call makes every customer wait for ${N('paymentProvider')}'s reply.`,
  },
  blobStorage: {
    what: 'Keeps files like video and images by key, as many as you like. Reach for it for media.',
    use: `Connect ${N('clients')} straight to the ${N('blobStorage')} bucket, or put a CDN in front. Nothing to size: you pay per GET and per GB.`,
    gotcha: `Each GET waits for its first byte, and it serves ${formatCount(BLOB_STORAGE.readsPerSecPerPrefix)} a second at most.`,
  },
  cdn: {
    what: 'Copies of your files at edges near every user, so media skips the long trip. Reach for it when users are far away.',
    use: `Connect ${N('clients')} to ${N('cdn')}, and ${N('cdn')} to the ${N('blobStorage')} bucket it fetches misses from. Set the edge TTL in the inspector.`,
    gotcha: "Each area's edges start empty, and a short TTL sends more misses to the bucket.",
  },
  dns: {
    what: 'Sends each user to the nearest healthy region. Reach for it once you run in more than one region.',
    use: `Connect ${N('clients')} to ${N('dns')}, and ${N('dns')} to one ${N('loadBalancer')} in each region. Set health checks and retries in the inspector.`,
    gotcha: 'A dark region keeps getting users until the health checks notice.',
  },
  apiGateway: {
    what: 'One front door for many services: it reads each path and sends the request to the service that handles it.',
    use: `Connect ${N('clients')} to the gateway, and the gateway to each service's ${N('loadBalancer')} or ${N('appServer')}. Set rate limits and token checks in the inspector.`,
    gotcha: 'It routes, it doesn\'t spread load: a busy service still needs a load balancer.',
  },
};

/** Section labels, short: the budget counts them. */
const LABELS = { what: 'What it is', wiring: "How it's wired", use: 'In the game' } as const;

export const COMPONENT_INTRO_SCRIPT: ComponentIntroScript = {
  kicker: 'New on this page',
  step: (index, total) => `${index} of ${total}`,
  next: 'Next',
  back: 'Back',
  done: 'Got it',
};

export const BUILD_SCRIPT: BuildScript = {
  toolbar: 'Components',
  place: 'Pick a component in the bar above, then click the canvas to place it.',
  connect: `Now connect: drag from ${N('clients')}' right edge to your component's left edge.`,
  armed: (kind) => `Click the canvas to place the ${N(kind)}. Esc cancels.`,
  addToCanvas: 'Add to canvas',
  checks: 'Checks',
  checksSummary: (errors, warnings) => {
    const parts = [errors > 0 && `${errors} error${errors === 1 ? '' : 's'}`, warnings > 0 && `${warnings} warning${warnings === 1 ? '' : 's'}`];
    const counted = parts.filter(Boolean).join(', ');
    return counted ? `Checks: ${counted}` : 'Checks: ready to run';
  },
};

export function ComponentIntro({ kind, diagram, variant, headingId }: ComponentIntroProps) {
  const copy = INTRO_COPY[kind];
  const name = COMPONENT_NAMES[kind];
  // On its own card the sections sit under the card's heading; in the guide, under the entry's.
  const Label = variant === 'guide' ? 'h5' : 'h3';
  return (
    <div className="intro-card" data-variant={variant}>
      {variant === 'card' && (
        <>
          <span className="tape tape--left" aria-hidden />
          <span className="tape tape--right" aria-hidden />
          <h2 id={headingId} tabIndex={-1} className="intro-card__name">
            <span className="intro-card__art" aria-hidden>
              <ComponentDoodle kind={kind} size={40} />
            </span>
            <span className="intro-card__product hand">{name.product}</span>
            <span className="intro-card__concept">{name.concept}</span>
          </h2>
        </>
      )}
      <section className="intro-card__section">
        <Label className="intro-card__label">{LABELS.what}</Label>
        <p className="intro-card__text">{copy.what}</p>
      </section>
      <section className="intro-card__section">
        <Label className="intro-card__label">{LABELS.wiring}</Label>
        <WiringDiagram diagram={diagram} />
      </section>
      <section className="intro-card__section">
        <Label className="intro-card__label">{LABELS.use}</Label>
        <p className="intro-card__text">{copy.use}</p>
      </section>
      <p className="intro-card__tip">
        <span className="intro-card__tip-figure" aria-hidden>
          <Erasmus size={44} />
        </span>
        <span className="intro-card__tip-text">
          <span className="intro-card__tip-who">{NOTEBOOK_SCRIPT.members.mentor.name}:</span> {copy.gotcha}
        </span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------- the diagram

const BOX = { width: 88, height: 70 } as const;
const GAP = { x: 26, y: 16 } as const;
const at = (column: number, row: number) => ({ x: column * (BOX.width + GAP.x), y: row * (BOX.height + GAP.y) });

/** A line between two boxes: side to side across columns, top to bottom within one. */
function edgePath(from: { column: number; row: number }, to: { column: number; row: number }): string {
  const a = at(from.column, from.row);
  const b = at(to.column, to.row);
  if (from.column === to.column) {
    const x = a.x + BOX.width / 2;
    return `M ${x} ${a.y + BOX.height} L ${x} ${b.y - 2}`;
  }
  const [x1, y1] = [a.x + BOX.width, a.y + BOX.height / 2];
  const [x2, y2] = [b.x - 2, b.y + BOX.height / 2];
  const bend = (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
}

/** What the drawing shows, for screen readers: each line as "from to to". */
function describe(diagram: IntroDiagram): string {
  return diagram.edges.map((edge) => `${N(edge.from)} to ${N(edge.to)}`).join(', ');
}

function WiringDiagram({ diagram }: { diagram: IntroDiagram }) {
  const width = diagram.columns * BOX.width + (diagram.columns - 1) * GAP.x;
  const height = diagram.rows * BOX.height + (diagram.rows - 1) * GAP.y;
  const place = new Map(diagram.nodes.map((node) => [node.kind, node]));
  const arrow = `intro-arrow-${useId().replace(/[^\w-]/g, '')}`;
  // On a narrow card the drawing scrolls sideways: start it scrolled so the new kind is in view.
  const scroller = useRef<HTMLDivElement>(null);
  const featured = diagram.nodes.find((node) => node.featured);
  useEffect(() => {
    const element = scroller.current;
    if (!element || !featured) return;
    const right = at(featured.column, featured.row).x + BOX.width + GAP.x;
    element.scrollLeft = Math.max(0, right - element.clientWidth);
  }, [featured]);
  return (
    <div ref={scroller} className="intro-diagram" role="img" aria-label={`Wiring: ${describe(diagram)}.`}>
      <div className="intro-diagram__board" style={{ width, height }}>
        <svg className="intro-diagram__lines" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="intro-diagram__arrow" />
            </marker>
          </defs>
          {diagram.edges.map((edge) => (
            <path
              key={`${edge.from}->${edge.to}`}
              d={edgePath(place.get(edge.from)!, place.get(edge.to)!)}
              className="intro-diagram__line"
              markerEnd={`url(#${arrow})`}
            />
          ))}
        </svg>
        {diagram.nodes.map((node) => {
          const { x, y } = at(node.column, node.row);
          return (
            <div
              key={node.kind}
              className="intro-diagram__box"
              data-kind={node.kind}
              data-featured={node.featured || undefined}
              style={{ left: x, top: y, width: BOX.width, height: BOX.height }}
              aria-hidden
            >
              <ComponentDoodle kind={node.kind} size={28} />
              <span className="intro-diagram__label">{N(node.kind)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
