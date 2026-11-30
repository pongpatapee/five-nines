/**
 * The contents page: picking a page on the map (selection, not entry), the page selected on load, and the staff ID's
 * next promotion and career ladder, derived from best grades alone, and the selected page's card.
 */
import { CHAPTERS, LEVELS, sagaChapters, type Grade } from '@five-nines/sim';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SAGA_1_VIEW } from './map-fixtures.ts';
import { campaignState, career, defaultSelection, nextChapterTarget } from '../src/screens/campaign.ts';
import { story, theme, troublemakerTease } from '../src/theme/index.ts';
import { stopKeyAction } from '../src/theme/notebook/CampaignMap.tsx';
import { PROFILE_CARD } from '../src/theme/notebook/story.ts';

const idOf = (title: string) => LEVELS.find((level) => level.title === title)!.id;
const passed = (...titles: string[]): Record<string, Grade> => Object.fromEntries(titles.map((title) => [idOf(title), 'pass']));
const CHAPTER_1 = ['Hello, Traffic', 'Scale Out', 'Pull the Plug', 'Everything Links'];
const CHAPTER_2 = ['Read All About It', 'Cache Miss', 'Bank Balance'];
const CHAPTER_3 = ['The Write Wall', 'Thundering Herd', 'Stale Prices', 'Flash Sale'];
const CHAPTER_4 = ['Around the World', 'Closer to Home', 'Lights Out', 'Everything Tube'];
const LADDER = ['Synergy Intern', '10x Engineer', 'Paradigm Architect', 'Chief Disruption Officer', 'Engineer'];
const SAGA_2_LADDER = ['Engineer', 'Senior Engineer', 'Staff Engineer', 'Principal Engineer'];
const SAGA_1 = [...CHAPTER_1, ...CHAPTER_2, ...CHAPTER_3, ...CHAPTER_4];
const SAGA_2 = LEVELS.slice(15).map((level) => level.title);

describe('selecting a page on the map', () => {
  it('steps through the pages in play order with the arrows, and stops at the ends', () => {
    expect(stopKeyAction('ArrowRight', 3, 11)).toEqual({ kind: 'select', index: 4 });
    expect(stopKeyAction('ArrowDown', 3, 11)).toEqual({ kind: 'select', index: 4 });
    expect(stopKeyAction('ArrowLeft', 3, 11)).toEqual({ kind: 'select', index: 2 });
    expect(stopKeyAction('ArrowUp', 0, 11)).toEqual({ kind: 'select', index: 0 });
    expect(stopKeyAction('ArrowRight', 10, 11)).toEqual({ kind: 'select', index: 10 });
    expect(stopKeyAction('Home', 7, 11)).toEqual({ kind: 'select', index: 0 });
    expect(stopKeyAction('End', 2, 11)).toEqual({ kind: 'select', index: 10 });
  });

  it('opens with Enter, and leaves Tab and other keys alone', () => {
    expect(stopKeyAction('Enter', 5, 11)).toEqual({ kind: 'open' });
    expect(stopKeyAction('Tab', 5, 11)).toBeNull();
    expect(stopKeyAction('a', 5, 11)).toBeNull();
  });

  it('draws the stops as a list to pick from, not links, with only the selected one in the tab order', () => {
    const html = renderToStaticMarkup(
      createElement(theme.CampaignMap, {
        chapters: CHAPTERS,
        levels: LEVELS,
        best: passed('Hello, Traffic'),
        nextUp: 1,
        access: {},
        chapterAccess: {},
        selected: 0,
        onSelect() {},
        onOpen() {},
        saga: SAGA_1_VIEW,
        onTurn() {},
      }),
    );
    expect(html).toContain('role="listbox"');
    // One saga to a page: Saga 1's levels.
    expect(html.match(/role="option"/g)).toHaveLength(sagaChapters(CHAPTERS, 1).flatMap((c) => c.levelIds).length);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-selected="true" tabindex="0"[^>]*aria-label="Page 1: Hello, Traffic/);
    // The only links left on the map are the all-hands, never a level.
    expect(html).not.toContain('href="#/level/');
  });

  it('selects the next page to play when the contents opens', () => {
    expect(defaultSelection(campaignState({}, false))).toBe(0);
    expect(defaultSelection(campaignState(passed(...CHAPTER_1), false))).toBe(LEVELS.findIndex((l) => l.title === 'Read All About It'));
  });

  it('once every page is passed, selects the earliest with nines still waiting', () => {
    const all: Record<string, Grade> = Object.fromEntries(LEVELS.map((level) => [level.id, 'mastered']));
    expect(defaultSelection(campaignState(all, false))).toBe(0);
    expect(defaultSelection(campaignState({ ...all, [idOf('Cache Miss')]: 'pass' }, false))).toBe(LEVELS.findIndex((l) => l.title === 'Cache Miss'));
  });
});

describe('the career ladder', () => {
  const states = (best: Record<string, Grade>) => career(best).ladder.map((rung) => rung.state);

  it('climbs from Synergy Intern to Engineer, one rung a written chapter', () => {
    expect(career({}).ladder.map((rung) => rung.title)).toEqual(LADDER);
  });

  it('marks the rank, ticks the rungs below and keeps the rest ahead', () => {
    expect(states({})).toEqual(['current', 'ahead', 'ahead', 'ahead', 'ahead']);
    expect(states(passed(...CHAPTER_1))).toEqual(['earned', 'current', 'ahead', 'ahead', 'ahead']);
    expect(states(passed(...CHAPTER_1, ...CHAPTER_2))).toEqual(['earned', 'earned', 'current', 'ahead', 'ahead']);
    expect(states(passed(...CHAPTER_1, ...CHAPTER_2, ...CHAPTER_3))).toEqual(['earned', 'earned', 'earned', 'current', 'ahead']);
    // Past Saga 1, the card shows Saga 2's ladder, from the title the player brings into it.
    expect(career(passed(...SAGA_1)).ladder.map((rung) => rung.title)).toEqual(SAGA_2_LADDER);
    expect(states(passed(...SAGA_1))).toEqual(['current', 'ahead', 'ahead', 'ahead']);
    expect(states(passed(...SAGA_1, ...SAGA_2.slice(0, 4)))).toEqual(['earned', 'current', 'ahead', 'ahead']);
    expect(states(passed(...SAGA_1, ...SAGA_2))).toEqual(['earned', 'earned', 'earned', 'current']);
  });

  it('names what earns the next promotion, by the rule in progression/promotion.ts', () => {
    expect(career({}).next).toMatchObject({
      title: '10x Engineer',
      levelTitle: 'Everything Links',
      levelNumber: 4,
      chapterTitle: 'Getting Online',
      passed: 0,
      total: 4,
    });
    expect(career(passed('Hello, Traffic', 'Scale Out')).next).toMatchObject({ levelTitle: 'Everything Links', passed: 2, total: 4 });
    // No capstone in chapter 2 yet: its last page promotes.
    expect(career(passed(...CHAPTER_1, 'Read All About It')).next).toMatchObject({
      title: 'Paradigm Architect',
      levelTitle: 'Bank Balance',
      passed: 1,
      total: 3,
    });
    expect(career(passed(...CHAPTER_1, ...CHAPTER_2)).next).toMatchObject({ title: 'Chief Disruption Officer', levelTitle: 'Flash Sale' });
    expect(career(passed(...CHAPTER_1, ...CHAPTER_2, ...CHAPTER_3)).next).toMatchObject({ title: 'Engineer', levelTitle: 'Everything Tube', total: 4 });
    expect(career(passed(...SAGA_1)).next).toMatchObject({ title: 'Senior Engineer', levelTitle: 'Everything App', chapterTitle: 'Breaking Up', total: 4 });
    expect(career(passed(...SAGA_1, ...SAGA_2)).next).toBeNull();
  });

  it("points the next step at the promotion level's place on the map", () => {
    const next = career(passed(...CHAPTER_1, ...CHAPTER_2)).next!;
    expect(LEVELS[next.levelIndex]!.title).toBe('Flash Sale');
    expect(next.levelNumber).toBe(next.levelIndex + 1);
  });

  it('agrees with the title shown everywhere else', () => {
    for (const best of [{}, passed(...CHAPTER_1), passed(...CHAPTER_1, ...CHAPTER_2)]) {
      const rank = career(best).ladder.find((rung) => rung.state === 'current')!.title;
      expect([story.startingTitle, ...Object.values(story.promotions).map((p) => p.title)]).toContain(rank);
    }
  });

  it('names the next chapter closed by nines', () => {
    expect(nextChapterTarget(campaignState({}, false))).toEqual({ number: 2, title: 'Growing Pains', needed: 13, written: true });
    expect(nextChapterTarget(campaignState({}, true))).toBeNull();
  });
});

describe('the staff ID card', () => {
  const render = (best: Record<string, Grade>, panel: 'ladder' | 'badges' | null = null) => {
    const { ladder, next } = career(best);
    return renderToStaticMarkup(
      createElement(theme.ProfileCard, {
        ladder,
        next,
        onSelectNext: () => {},
        nines: { earned: 12, total: 55 },
        nextChapter: { number: 2, title: 'Growing Pains', needed: 13, written: true },
        badges: {},
        levelLabel: (id: string) => id,
        panel,
        onPanel: () => {},
      }),
    );
  };

  it('shows the rank as its heading, only the next title up, and the next step as a button', () => {
    const html = render(passed(...CHAPTER_1));
    expect(html).toMatch(/<h2[^>]*>10x Engineer<\/h2>/);
    expect(html).toContain('<b>Paradigm Architect</b>');
    for (const title of ['Synergy Intern', 'Chief Disruption Officer']) expect(html).not.toContain(title);
    expect(html).toMatch(/<button[^>]*><span>Pass Bank Balance<\/span><span class="visually-hidden"> to become Paradigm Architect<\/span>/);
    expect(html).toContain(PROFILE_CARD.stamp);
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuemax="3" aria-valuenow="0"/);
    expect(html).toContain('Ch. 2 opens at 13');
  });

  it('keeps the ladder and the badge list behind two buttons, closed until asked', () => {
    const html = render(passed(...CHAPTER_1));
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Career ladder<\/button>/);
    expect(html).toMatch(/aria-expanded="false"[^>]*><b class="num">0 \/ 5<\/b> badges/);
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('badge-shelf__list');
  });

  it('opens the whole ladder in a panel, with what earns each rung', () => {
    const html = render(passed(...CHAPTER_1), 'ladder');
    expect(html).toMatch(/<button[^>]*aria-expanded="true" aria-controls="([^"]+)"[^>]*>Career ladder<\/button>[\s\S]*<section id="\1"[^>]*role="dialog"/);
    for (const title of LADDER) expect(html).toContain(title);
    expect(html).toContain(PROFILE_CARD.startingRung);
    expect(html).toContain('Pass Everything Links (page 4)');
    expect(html).toContain('Pass Everything Tube (page 15)');
    expect(html).toMatch(/data-state="earned"[\s\S]*Synergy Intern<span class="visually-hidden">, earned/);
    expect(html).toMatch(/data-state="current"[\s\S]*10x Engineer<span class="id-card__rung-you"> · your rank/);
  });

  it('opens the badge list in a panel', () => {
    const html = render({}, 'badges');
    expect(html).toContain(PROFILE_CARD.badgesHeading);
    expect(html).toContain('badge-shelf__list');
  });

  it('says so at the top of the ladder, with no next step', () => {
    const html = render(passed(...SAGA_1, ...SAGA_2));
    expect(html).toContain(PROFILE_CARD.top);
    expect(html).not.toContain('role="progressbar"');
  });
});

describe("the selected page's card", () => {
  // The card's lede is the briefing cutscene's "what's happening", never the level's older prose, and no line on it
  // times an event: the game names events but never says when they strike.
  const TIMING = /\bat \d+ ?s\b|\b\d+ ?(?:s|sec|seconds?|minutes?)\b in\b|minute(?: and a half)? in\b|\bt ?= ?\d/i;
  it.each(LEVELS.map((level) => [level.id, level] as const))("%s: shows what's happening, untimed", (id, level) => {
    const situation = story.briefing(id)?.situation;
    expect(situation, id).toBeTruthy();
    expect(situation).not.toMatch(TIMING);
    const tease = troublemakerTease(level);
    if (tease) expect(tease).not.toMatch(TIMING);
  });

  it('would catch the timing it used to show', () => {
    expect('jumping to 20,000 on payday, about a minute and a half in').toMatch(TIMING);
    expect('heh. about 2 minutes in, I send 26,000 req/s your way.').toMatch(TIMING);
    expect('a spike at 90s').toMatch(TIMING);
  });
});
