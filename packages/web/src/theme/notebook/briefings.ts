/**
 * Each level's briefing cutscene, in words (docs/design.md, "The briefing cutscene"): what's happening at Everything
 * Labs, and why the current setup won't hold. The founder's hype, Erasmus's numbers and the goal come from the level's
 * memo in `story.ts`; the traffic, the events and the requirements are drawn from the level's data.
 *
 * The rules this file keeps (`test/word-budget.test.ts`, `test/briefing.test.ts`):
 * - At most 30 words a beat, the sticky note included. Plain American English, played straight: only Chad is funny.
 * - No numbers: only Erasmus states those, from the level's data.
 * - Events are named, never timed: "at some point".
 *
 * A level with no entry here still gets a cutscene, built from its memo and numbers (it skips the situation beat), so
 * a new level can add its entry whenever its copy is ready.
 */
import type { BriefingCopy } from '../contract.ts';

export const BRIEFINGS: Readonly<Record<string, BriefingCopy>> = {
  '01-hello-traffic': {
    situation:
      'Everything Labs is building Everything Links: short links for everyone. First comes the waitlist, a page where people sign up to hear when it opens.',
    problem:
      "There's nothing behind the page yet. Every sign-up needs CPU time on an app server, which works one request per vCPU at a time. The rest wait in line.",
  },
  '02-scale-out': {
    situation: 'The waitlist made it into a popular newsletter, and sign-ups are pouring in.',
    problem: "One server only grows so big, and this is more work than the biggest can do. You'll need several, and a way to share the traffic between them.",
  },
  '03-pull-the-plug': {
    situation: 'Launch week. The waitlist is the busiest page Everything Labs has ever run, and every sign-up counts.',
    problem: 'Machines fail. When one does, the load balancer keeps sending it traffic until its health checks notice.',
  },
  '11-everything-links': {
    situation: 'Launch day. Paste a long link into Everything Links, get a short one back. Anyone who clicks it gets sent on to the original.',
    problem: 'Every redirect and every new link is a trip to one database, and a write costs more than a read.',
  },
  '04-read-all-about-it': {
    situation: 'Everything News is live. It gathers articles from everywhere into one huge archive, and readers comment under every story.',
    problem:
      "Even the biggest database can't answer every read alone, and breaking news makes traffic spike. The good news: most readers want the same few stories.",
  },
  '05-cache-miss': {
    situation: 'Everything Chat went viral. Next to every message it shows the sender\'s profile card, so every message means a profile read.',
    problem:
      "Nobody here is especially popular. There are a huge number of profiles, any read could be any of them, and one database can't keep up.",
  },
  '06-bank-balance': {
    situation: 'Everything Pay is a wallet: people send money and check their balance. On payday, everyone does both at once.',
    problem:
      "People check their balance right after a transfer. If that read lands on a copy that hasn't caught up, they see the old balance, and that's a failure.",
  },
  '07-the-write-wall': {
    situation: 'Everything Social is top of the charts. This service stores every like and comment.',
    problem: 'Every request is a write, more than one database takes, and replicas copy every write. The data has to be split.',
  },
  '08-thundering-herd': {
    situation: 'Everything Store opens today. Its shopping feed shows every item, and the popular ones get most of the views.',
    problem: 'Warm, the cache answers almost every read. Empty, every read misses at once and lands on the database.',
  },
  '09-stale-prices': {
    situation: 'Everything Store launched AI-powered dynamic pricing. Prices now change all day, and the popular products change most often.',
    problem:
      'A cache looks like the obvious move, but a cached price can go stale. Show a customer an old price and they get charged something else.',
  },
  '10-flash-sale': {
    situation: 'The Everything Drop is a flash sale. For a short while everything is cheap, and everyone tries to buy at once.',
    problem:
      "Every order is charged by a payment provider you can't resize, and it refuses calls past its limit. The sale will outrun it.",
  },
  '12-around-the-world': {
    situation:
      'Everything Tube is video for everyone, and its trailer drops worldwide today. Every video segment lives in one storage bucket in Virginia.',
    problem:
      "Viewers in Europe and Asia are an ocean away from that bucket, and no machine shortens the trip. Copies kept near them can, while they're still there.",
  },
  '13-closer-to-home': {
    situation: "Everything Tube's home feed is built for each viewer the moment they open the app, and viewers are spread across three continents.",
    problem:
      'No edge can keep a copy of something different for everyone. Far from the servers, the round trip alone breaks the limit, however many servers wait there.',
  },
  '14-lights-out': {
    situation: 'Launch week. Everything Tube runs in more than one region now, and viewers in North America and Europe both count on it.',
    problem: 'At some point a whole region goes dark, every server in it at once. DNS keeps sending viewers there until its health checks notice.',
  },
  '15-everything-tube': {
    situation: 'Launch day. Everything Tube goes worldwide: the videos, the feed, and viewers on three continents, all at once.',
    problem:
      'Too many video fetches for one bucket, viewers far from any one region, and at some point the busiest region goes dark. Everything you learned, together.',
  },
};
