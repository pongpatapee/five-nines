/**
 * Hash routing: the root (no hash, or `#/`) is the title page, `#/contents` the level select, `#/level/<id>` a level,
 * `#/level/<id>/briefing` a level opening on its briefing cutscene (the contents card's "Replay briefing"),
 * `#/all-hands/<chapter id>` a chapter's all-hands. Anything else is the root. Hash routes work on any static host
 * without server rewrites.
 */
import { useSyncExternalStore } from 'react';

export type Route =
  | { name: 'title' }
  | { name: 'levels' }
  | { name: 'level'; levelId: string }
  | { name: 'briefing'; levelId: string }
  | { name: 'allHands'; chapterId: string };

export function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, '');
  const match = /^\/level\/([^/?#]+)\/?$/.exec(path);
  if (match) return { name: 'level', levelId: decodeURIComponent(match[1]!) };
  const briefing = /^\/level\/([^/?#]+)\/briefing\/?$/.exec(path);
  if (briefing) return { name: 'briefing', levelId: decodeURIComponent(briefing[1]!) };
  const allHands = /^\/all-hands\/([^/?#]+)\/?$/.exec(path);
  if (allHands) return { name: 'allHands', chapterId: decodeURIComponent(allHands[1]!) };
  if (/^\/contents\/?$/.test(path)) return { name: 'levels' };
  return { name: 'title' };
}

export function routeHref(route: Route): string {
  switch (route.name) {
    case 'level':
      return `#/level/${encodeURIComponent(route.levelId)}`;
    case 'briefing':
      return `#/level/${encodeURIComponent(route.levelId)}/briefing`;
    case 'allHands':
      return `#/all-hands/${encodeURIComponent(route.chapterId)}`;
    case 'levels':
      return '#/contents';
    case 'title':
      return '#/';
  }
}

export function navigate(route: Route): void {
  window.location.hash = routeHref(route);
}

/** Changes the address to `route` without a history entry or a hash change: the page already shows it. */
export function replaceRoute(route: Route): void {
  window.history.replaceState(window.history.state, '', routeHref(route));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

const getHash = () => window.location.hash;

/** The current route, re-rendering on hash changes. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, getHash, () => '');
  return parseHash(hash);
}
