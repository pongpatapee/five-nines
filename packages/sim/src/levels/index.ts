import { ComponentKindSchema, LevelSchema, type ComponentKind, type Level } from '../schema.ts';
import helloTraffic from './01-hello-traffic.json' with { type: 'json' };
import scaleOut from './02-scale-out.json' with { type: 'json' };
import pullThePlug from './03-pull-the-plug.json' with { type: 'json' };
import everythingLinks from './11-everything-links.json' with { type: 'json' };
import readAllAboutIt from './04-read-all-about-it.json' with { type: 'json' };
import cacheMiss from './05-cache-miss.json' with { type: 'json' };
import bankBalance from './06-bank-balance.json' with { type: 'json' };
import theWriteWall from './07-the-write-wall.json' with { type: 'json' };
import thunderingHerd from './08-thundering-herd.json' with { type: 'json' };
import stalePrices from './09-stale-prices.json' with { type: 'json' };
import flashSale from './10-flash-sale.json' with { type: 'json' };
import aroundTheWorld from './12-around-the-world.json' with { type: 'json' };
import closerToHome from './13-closer-to-home.json' with { type: 'json' };
import lightsOut from './14-lights-out.json' with { type: 'json' };
import everythingTube from './15-everything-tube.json' with { type: 'json' };
import theMonolith from './16-the-monolith.json' with { type: 'json' };
import manyDoors from './17-many-doors.json' with { type: 'json' };
import chattyServices from './18-chatty-services.json' with { type: 'json' };
import everythingApp from './19-everything-app.json' with { type: 'json' };
import slowLane from './20-slow-lane.json' with { type: 'json' };
import singleSignOn from './21-single-sign-on.json' with { type: 'json' };
import fanOut from './22-fan-out.json' with { type: 'json' };
import retryStorm from './23-retry-storm.json' with { type: 'json' };
import everythingFeed from './24-everything-feed.json' with { type: 'json' };
import rateLimited from './25-rate-limited.json' with { type: 'json' };
import hotProfiles from './26-hot-profiles.json' with { type: 'json' };
import backgroundJobs from './27-background-jobs.json' with { type: 'json' };
import everythingApi from './28-everything-api.json' with { type: 'json' };

/**
 * Every level in play order. Parsed at import, so a malformed level fails fast.
 *
 * A level's id is permanent: saves key grades, drafts and estimates by it. Ids are numbered in the order the levels
 * were written, not the order they're played; the game numbers pages by play order. So Everything Links, written
 * eleventh, keeps `11-everything-links` while it plays fourth.
 */
export const LEVELS: readonly Level[] = [
  helloTraffic,
  scaleOut,
  pullThePlug,
  everythingLinks,
  readAllAboutIt,
  cacheMiss,
  bankBalance,
  theWriteWall,
  thunderingHerd,
  stalePrices,
  flashSale,
  aroundTheWorld,
  closerToHome,
  lightsOut,
  everythingTube,
  theMonolith,
  manyDoors,
  chattyServices,
  everythingApp,
  slowLane,
  singleSignOn,
  fanOut,
  retryStorm,
  everythingFeed,
  rateLimited,
  hotProfiles,
  backgroundJobs,
  everythingApi,
].map((raw) => LevelSchema.parse(raw));

export function getLevel(id: string): Level | undefined {
  return LEVELS.find((level) => level.id === id);
}

/**
 * The component kinds some level offers, in catalog order. The catalog can hold a kind before any level uses it: it
 * is real, priced and drawn, but nothing in the campaign teaches it yet, so the field guide leaves it out instead of
 * promising it. Today every kind is in play.
 */
export const COMPONENTS_IN_CAMPAIGN: readonly ComponentKind[] = ComponentKindSchema.options.filter((kind) =>
  LEVELS.some((level) => level.components.includes(kind)),
);
