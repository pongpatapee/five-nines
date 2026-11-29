/**
 * The campaign map's geometry, in the map's SVG user units (viewBox 880 × 760). The trail runs through the written
 * chapters' levels, then on through the planned chapters' placeholder pages. Hand-placed: add a level slot (and a
 * trail segment) when adding a level, and a chapter label when adding a chapter. Tests check the counts.
 */
export const MAP_SIZE = { width: 880, height: 760 } as const;

export interface XYPoint {
  x: number;
  y: number;
}

export type ChapterWash = 'green' | 'blue' | 'peach' | 'pink';

/** Where each chapter's label sits on the map and how it's washed, in `CHAPTERS` order. */
export const CHAPTER_LABELS: readonly { wash: ChapterWash; at: XYPoint; tilt: number }[] = [
  { wash: 'green', at: { x: 22, y: 30 }, tilt: -1 },
  { wash: 'blue', at: { x: 560, y: 30 }, tilt: 1 },
  { wash: 'peach', at: { x: 290, y: 280 }, tilt: -1 },
  { wash: 'pink', at: { x: 222, y: 497 }, tilt: 1 },
];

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

/** Where each real level sits, in play order. A chapter's capstone (its last stop) is drawn larger. */
export const LEVEL_SLOTS: readonly LevelSlot[] = [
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
];

/** `TRAIL_SEGMENTS[i]` runs from level slot i to slot i + 1; the last one continues to the finale. */
export const TRAIL_SEGMENTS: readonly string[] = [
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
  'M660,618 C705,618 725,580 750,565',
];

/** Placeholder pages for the planned chapters, in order: where the "coming soon" note and the locked pages go. */
export const PLANNED_CHAPTER_PAGES: readonly { note: XYPoint; pages: readonly XYPoint[] }[] = [];

/** The finale page at the end of the trail (locked). */
export const FINALE_SLOT: XYPoint = { x: 800, y: 560 };
