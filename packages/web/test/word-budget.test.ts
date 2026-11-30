/**
 * Chapters 1 and 4's budgets (docs/design.md, "Word budgets"): the player should reach the canvas and press Run within
 * seconds, so every piece of text on the way is short. Measured from what the game actually shows: the briefing card
 * as rendered (outside "more", without the numbers drawn), the all-hands bubbles, the mentor's callout on every known
 * wrong answer, and the debrief. Later chapters may keep their longer copy. The title page the game opens on is held to
 * the same spirit: a glance at the world, then one way on; so is the staff ID on the contents page.
 */
import { PROFILE_CARD } from '../src/theme/notebook/story.ts';
import { CHAPTERS, evaluateDesign, getLevel, levelNumbers, type Grade, type Level } from '@five-nines/sim';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { campaignState, career, nextChapterTarget } from '../src/screens/campaign.ts';
import { BriefingCard, build, cast, ComponentIntro, failureStory, ProfileCard, story, TitlePage } from '../src/theme/index.ts';
import { INTRO_COPY } from '../src/theme/notebook/ComponentIntro.tsx';
import { introDiagram } from '../src/guide/intro.ts';
import { ComponentKindSchema } from '@five-nines/sim';

/** Words as a reader counts them: runs of text with a letter or digit in them ("75 ms" is two, "·" none). */
const words = (text: string) => text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;

const BUDGET = {
  chad: 20,
  goal: 20,
  beforeMore: 60,
  allHands: 45,
  callout: 25,
  debriefBullets: 3,
  debriefBullet: 30,
  titlePage: 28,
  idCard: 55,
  introCopy: 60,
  introCard: 75,
  introLine: 25,
};

const memoOf = (level: Level) => story.memo(level.id, levelNumbers(level))!;

/** The briefing card's visible words: rendered, minus "more", the numbers drawn, and text only screen readers get. */
function visibleBeforeMore(level: Level): string {
  const html = renderToStaticMarkup(
    createElement(BriefingCard, {
      memo: memoOf(level),
      numbers: levelNumbers(level),
      traffic: level.workload.traffic,
      challenge: level.estimate ? createElement('button', null, cast.mentorEstimate.challenge) : null,
      more: null,
    }),
  );
  return html
    .replace(/<details[\s\S]*<\/details>/, ' ')
    .replace(/<section class="numbers-card"[\s\S]*?<\/section>/, ' ')
    .replace(/<span class="visually-hidden">[^<]*<\/span>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, "'");
}

/** Chapters 1 and 4 open the game and its last stretch, and Saga 2 opens the second half: all are held to the budgets. */
const BUDGETED: readonly (readonly [number, readonly string[]])[] = [
  [1, ['01-hello-traffic', '02-scale-out', '03-pull-the-plug', '11-everything-links']],
  [4, ['12-around-the-world', '13-closer-to-home', '14-lights-out', '15-everything-tube']],
  // Saga 2 is held to them throughout.
  [5, ['16-the-monolith', '17-many-doors', '18-chatty-services', '19-everything-app']],
  [6, ['20-slow-lane', '21-single-sign-on', '22-fan-out', '23-retry-storm', '24-everything-feed']],
  [7, ['25-rate-limited', '26-hot-profiles', '27-background-jobs', '28-everything-api']],
];

for (const [number, ids] of BUDGETED) {
  const chapter = CHAPTERS[number - 1]!;
  const levels = chapter.levelIds.map((id) => [id, getLevel(id)!] as const);
  describe(`chapter ${number}'s word budgets`, () => {
    it('covers the whole chapter, capstone included', () => {
      expect(chapter.levelIds).toEqual(ids);
    });

    it.each(levels)(`%s: Chad's line is at most ${BUDGET.chad} words`, (_, level) => {
      expect(words(memoOf(level).hype)).toBeLessThanOrEqual(BUDGET.chad);
    });

    it.each(levels)(`%s: has a goal line of at most ${BUDGET.goal} words`, (_, level) => {
      const goal = memoOf(level).goal;
      expect(goal).not.toBeNull();
      expect(words(goal!)).toBeLessThanOrEqual(BUDGET.goal);
    });

    it.each(levels)("%s: Erasmus's translation is one line", (_, level) => {
      const translation = memoOf(level).translation;
      expect(translation.split(/[.!?](?:\s|$)/).filter((s) => s.trim()).length).toBeLessThanOrEqual(2);
      expect(words(translation)).toBeLessThanOrEqual(BUDGET.goal);
    });

    it.each(levels)(`%s: shows at most ${BUDGET.beforeMore} words before "more"`, (_, level) => {
      const text = visibleBeforeMore(level);
      expect(text).toContain(memoOf(level).hype.split(' ')[0]);
      expect(words(text), text).toBeLessThanOrEqual(BUDGET.beforeMore);
    });

    it(`opens with an all-hands of at most ${BUDGET.allHands} words in its bubbles, on one panel`, () => {
      const scene = story.allHands(chapter.id)!;
      const bubbles = scene.beats.flatMap((beat) => (beat.kind === 'line' ? [beat.text] : []));
      expect(bubbles.length).toBeGreaterThanOrEqual(2);
      expect(bubbles.length).toBeLessThanOrEqual(3);
      expect(words(bubbles.join(' '))).toBeLessThanOrEqual(BUDGET.allHands);
      // Nothing else to read but the product's stamp.
      expect(scene.beats.filter((beat) => beat.kind !== 'line').map((beat) => beat.kind)).toEqual(['stamp']);
    });

    it.each(levels)(`%s: every known wrong answer gets a callout of at most ${BUDGET.callout} words`, (_, level) => {
      for (const trap of level.antiSolutions.filter((anti) => anti.expectedFailure !== 'invalid')) {
        const evaluation = evaluateDesign(level, trap.design);
        if (evaluation.status !== 'graded') throw new Error(`${trap.name} should grade`);
        const failure = failureStory(level, trap.design, evaluation);
        expect(failure, trap.name).not.toBeNull();
        const callout = cast.mentorCallout(failure!);
        expect(words(callout), `${trap.name}: ${callout}`).toBeLessThanOrEqual(BUDGET.callout);
      }
    });

    it.each(levels)(`%s: debriefs in at most ${BUDGET.debriefBullets} bullets of ${BUDGET.debriefBullet} words`, (_, level) => {
      expect(level.debrief.length).toBeLessThanOrEqual(BUDGET.debriefBullets);
      for (const bullet of level.debrief) expect(words(bullet), bullet).toBeLessThanOrEqual(BUDGET.debriefBullet);
    });
  });
}

/** The title page's visible words beyond the title itself: rendered, without its heading, art or screen-reader text. */
function titlePageWords(playerTitle: string | null): string {
  const html = renderToStaticMarkup(
    createElement(TitlePage, {
      playerTitle,
      goHref: '#/',
      contentsHref: '#/contents',
      sound: null,
    }),
  );
  return html
    .replace(/<h1[\s\S]*?<\/h1>/, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/<span class="visually-hidden">[^<]*<\/span>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, "'");
}

describe("the title page's word budget", () => {
  const titles = [null, story.startingTitle, ...Object.values(story.promotions).map((promotion) => promotion.title)];

  it.each(titles)(`shows at most ${BUDGET.titlePage} words beyond the title, as %s`, (playerTitle) => {
    const text = titlePageWords(playerTitle);
    expect(text).toContain(story.company);
    if (playerTitle) expect(text).toContain(playerTitle);
    expect(words(text), text).toBeLessThanOrEqual(BUDGET.titlePage);
  });
});

/** The staff ID's visible words as the contents page opens: rendered, without its art, screen-reader text or the badge list behind the seals. */
function idCardWords(best: Readonly<Record<string, Grade>>): string {
  const { ladder, next } = career(best);
  const campaign = campaignState(best, false);
  const html = renderToStaticMarkup(
    createElement(ProfileCard, {
      ladder,
      next,
      onSelectNext: () => {},
      nines: campaign.nines,
      nextChapter: nextChapterTarget(campaign),
      badges: {},
      levelLabel: (id: string) => id,
    }),
  );
  return html
    .replace(/<ul class="badge-shelf__list">[\s\S]*?<\/ul>/, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/<span class="visually-hidden">[^<]*<\/span>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, "'");
}

describe("the staff ID's word budget", () => {
  const pass = (chapters: number): Record<string, Grade> =>
    Object.fromEntries(CHAPTERS.slice(0, chapters).flatMap((chapter) => chapter.levelIds.map((id) => [id, 'pass' as Grade])));

  it.each([0, 1, 2, 3, 4])(`shows at most ${BUDGET.idCard} words, the ladder's titles included, with %i chapters passed`, (chapters) => {
    const text = idCardWords(pass(chapters));
    expect(text).toContain(story.company);
    expect(text).toContain(PROFILE_CARD.stamp);
    expect(words(text), text).toBeLessThanOrEqual(BUDGET.idCard);
  });
});

/** An introduction card's visible words: rendered, without its diagram (labels only) or its art. */
function introCardWords(kind: (typeof ComponentKindSchema.options)[number]): string {
  const html = renderToStaticMarkup(createElement(ComponentIntro, { kind, diagram: introDiagram(kind), variant: 'card', headingId: 'h' }));
  const withoutDiagram = html.replace(/<div class="intro-diagram"[\s\S]*?<\/section>/, '</section>');
  if (withoutDiagram.includes('intro-diagram')) throw new Error('the diagram should be left out of the count');
  return withoutDiagram
    .replace(/<svg[\s\S]*?<\/svg>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, "'");
}

describe("the introduction cards' word budget", () => {
  it.each(ComponentKindSchema.options)(`%s: about ${BUDGET.introCopy} words of copy, each part short`, (kind) => {
    const { what, use, gotcha } = INTRO_COPY[kind];
    expect(words(`${what} ${use} ${gotcha}`)).toBeLessThanOrEqual(BUDGET.introCopy);
    // What it is in one or two sentences; how to use it in a line or two; the rule of thumb in one short line.
    expect(what.split(/[.!?;](?:\s|$)/).filter((x) => x.trim()).length, what).toBeLessThanOrEqual(2);
    for (const part of [what, use]) expect(words(part), part).toBeLessThanOrEqual(BUDGET.introLine);
    expect(words(gotcha), gotcha).toBeLessThanOrEqual(16);
  });

  it.each(ComponentKindSchema.options)(`%s: shows at most ${BUDGET.introCard} words on the card, its name, labels and Erasmus included`, (kind) => {
    const text = introCardWords(kind);
    expect(text).toContain(INTRO_COPY[kind].gotcha.split(' ')[0]);
    expect(words(text), text).toBeLessThanOrEqual(BUDGET.introCard);
  });

  it('keeps the voice: Erasmus, never the founder', () => {
    for (const kind of ComponentKindSchema.options) {
      const text = introCardWords(kind);
      expect(text).toContain(cast.members.mentor.name);
      expect(text).not.toContain(cast.members.founder.name);
    }
  });
});

describe("the canvas hints' word budget", () => {
  it('teaches placing and connecting in one short line each', () => {
    for (const line of [build.place, build.connect, ...ComponentKindSchema.options.map((kind) => build.armed(kind))]) {
      expect(words(line), line).toBeLessThanOrEqual(15);
    }
  });
});
