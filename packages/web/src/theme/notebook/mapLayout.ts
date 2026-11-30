/**
 * The campaign map's geometry, in the map's SVG user units (viewBox 880 × 760). The map shows one saga at a time, as
 * one page of the notebook; each saga's trail runs through its chapters' levels. Hand-placed: add a level slot (and a
 * trail segment) when adding a level, and a chapter label when adding a chapter. Tests check the counts.
 */
import type { SagaId } from '@five-nines/sim';

export const MAP_SIZE = { width: 880, height: 760 } as const;

export interface XYPoint {
  x: number;
  y: number;
}

export type ChapterWash = 'green' | 'blue' | 'peach' | 'pink';

export interface ChapterLabelLayout {
  wash: ChapterWash;
  at: XYPoint;
  tilt: number;
}

/** One saga's page of the map. */
export interface SagaMap {
  /** Where each chapter's label sits and how it's washed, in the saga's chapter order. */
  chapterLabels: readonly ChapterLabelLayout[];
  /**
   * Where each of the saga's levels sits, in play order, and where its "next" ribbon goes when not the default. A
   * chapter's capstone (its last stop) is drawn larger.
   */
  levelSlots: readonly LevelSlot[];
  /** `trailSegments[i]` runs from slot i to slot i + 1; the last one runs on to the page's end. */
  trailSegments: readonly string[];
  /** The locked finale at the end of the trail, on the last saga's page only. Null on the others. */
  finale: XYPoint | null;
}

/** The chapter label's width for a title, in map units. */
export function chapterLabelWidth(title: string): number {
  return 84 + title.length * 13;
}

/**
 * Where the "next" ribbon is tucked under a stop: on its left or right edge, raised `lift` units above its middle, its
 * free end tipped up by `tilt` degrees.
 * Most stops take the default, the left edge at the middle, clear of every other mark (grade and padlock above right,
 * peek note above left, "launch day" above, title and nines below). A stop whose neighbour's title, nines or grade
 * would meet it there says where instead. Checked by measuring bounding boxes in the browser, for every stop as the
 * current one (docs/design.md).
 */
export interface RibbonPlace {
  side: 'left' | 'right';
  lift: number;
  /** Degrees its free end is tipped up. */
  tilt: number;
}

export const DEFAULT_RIBBON: RibbonPlace = { side: 'left', lift: 0, tilt: 8 };

/** A level's place on the map, and where its "next" ribbon goes when it isn't the default. */
export interface LevelSlot extends XYPoint {
  ribbon?: RibbonPlace;
}

/** A gentle S-curve from one stop to the next, for trails drawn along a row. */
function along(a: XYPoint, b: XYPoint): string {
  const mid = (a.x + b.x) / 2;
  return `M${a.x},${a.y} C${mid},${a.y} ${mid},${b.y} ${b.x},${b.y}`;
}

const SAGA_1: SagaMap = {
  chapterLabels: [
    { wash: 'green', at: { x: 22, y: 30 }, tilt: -1 },
    { wash: 'blue', at: { x: 560, y: 30 }, tilt: 1 },
    { wash: 'peach', at: { x: 290, y: 280 }, tilt: -1 },
    { wash: 'pink', at: { x: 222, y: 497 }, tilt: 1 },
  ],
  levelSlots: [
    { x: 80, y: 160 },
    { x: 220, y: 110 },
    { x: 360, y: 175 },
    { x: 510, y: 130 },
    { x: 665, y: 180 },
    { x: 805, y: 225, ribbon: { side: 'right', lift: 0, tilt: 8 } }, // Read All About It's title is on its left
    { x: 770, y: 410 },
    { x: 610, y: 360 },
    { x: 450, y: 420 },
    { x: 290, y: 370 },
    { x: 120, y: 430 },
    { x: 250, y: 585 },
    { x: 425, y: 620 },
    { x: 545, y: 565, ribbon: { side: 'left', lift: 4, tilt: 0 } }, // level, between its own peek note and page 13's grade
    { x: 660, y: 618, ribbon: { side: 'right', lift: 0, tilt: 8 } }, // Lights Out's title and nines are on its left
  ],
  trailSegments: [
    'M80,160 C130,120 170,100 220,110',
    'M220,110 C290,120 300,170 360,175',
    'M360,175 C430,180 450,130 510,130',
    'M510,130 C580,130 610,175 665,180',
    'M665,180 C725,185 775,195 805,225',
    'M805,225 C855,280 845,370 770,410',
    'M770,410 C710,440 660,360 610,360',
    'M610,360 C550,360 510,420 450,420',
    'M450,420 C380,420 350,370 290,370',
    'M290,370 C210,370 140,380 120,430',
    'M120,430 C110,520 180,585 250,585',
    'M250,585 C320,585 355,620 425,620',
    'M425,620 C480,620 495,565 545,565',
    'M545,565 C600,565 610,618 660,618',
    // On toward the page's corner, where the page turns to the next saga.
    'M660,618 C720,618 760,600 790,560',
  ],
  finale: null,
};

const SAGA_2_SLOTS: readonly LevelSlot[] = [
  // Breaking Up
  { x: 90, y: 160 },
  { x: 255, y: 110, ribbon: { side: 'right', lift: 0, tilt: 8 } }, // page 16's grade is on its left
  { x: 425, y: 170 },
  { x: 610, y: 125, ribbon: { side: 'right', lift: 0, tilt: 8 } }, // page 18's grade is on its left
  // Dependencies
  { x: 800, y: 260 },
  { x: 680, y: 410 },
  { x: 530, y: 360 },
  { x: 380, y: 420 },
  { x: 160, y: 400 },
  // Platform
  { x: 250, y: 590 },
  { x: 400, y: 625 },
  { x: 545, y: 565, ribbon: { side: 'right', lift: 0, tilt: 8 } }, // page 26's grade is on its left
  { x: 690, y: 628, ribbon: { side: 'right', lift: 0, tilt: 8 } }, // Background Jobs' title and nines are on its left
];

const SAGA_2: SagaMap = {
  chapterLabels: [
    { wash: 'green', at: { x: 22, y: 30 }, tilt: -1 },
    { wash: 'blue', at: { x: 290, y: 272 }, tilt: 1 },
    { wash: 'peach', at: { x: 222, y: 497 }, tilt: -1 },
  ],
  levelSlots: SAGA_2_SLOTS,
  trailSegments: SAGA_2_SLOTS.map((slot, i) => {
    const next = SAGA_2_SLOTS[i + 1];
    if (!next) return 'M690,628 C745,628 775,570 790,525';
    // The turns between rows swing wide, as Saga 1's do.
    if (i === 3) return 'M610,125 C700,120 800,170 800,260';
    if (i === 8) return 'M160,400 C110,470 160,590 250,590';
    return along(slot, next);
  }),
  // Up and right of the last stop, so the last stop's ribbon has room on its right.
  finale: { x: 815, y: 470 },
};

export const SAGA_MAPS: Readonly<Record<SagaId, SagaMap>> = { 1: SAGA_1, 2: SAGA_2 };
