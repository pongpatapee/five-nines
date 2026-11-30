/**
 * The notebook's story: Everything Labs (docs/story/everything-labs.md). The player joins a startup that launches a
 * product a quarter, each named "Everything ___". The founder, Chad Visionary, dreams them up on stage; the player
 * makes them survive launch day.
 *
 * The rules this file keeps:
 * - Comedy lives in the founder's lines, the product names and Doug's stamp. The engineering is played straight.
 * - The founder never states a number. Erasmus's translations are worded from the level's own numbers
 *   (`levelNumbers`), and every figure in them is in the numbers box beside them (CI checks).
 * - Events are never timed: "at some point".
 * - Doug (the Naming Department) and Bex (Head of Growth) appear only in copy: quoted, or on a sticky note.
 * - Funny, not mean: the founder is sincere and kind, and nobody is stupid for laughs.
 */
import type { LevelNumbers } from '@five-nines/sim';
import { formatCount, formatDuration, formatMs } from '../../format.ts';
import type { AllHandsScene, BriefingWords, LevelMemo, Promotion, StoryScript } from '../contract.ts';
import { BRIEFINGS } from './briefings.ts';
import { COMPONENT_NAMES } from './names.ts';
import { bigCount, shareText } from './numbers.tsx';
import { REGION_NAMES } from './names.ts';

const n = formatCount;

/** "1,000 climbing to 5,000", or "12,000" when the traffic is flat. */
function climb({ traffic }: LevelNumbers): string {
  return traffic.startRps === traffic.sustainedRps
    ? n(traffic.sustainedRps)
    : `${n(traffic.startRps)} climbing to ${n(traffic.sustainedRps)}`;
}

/** The level's first spike, which every level that uses this has. */
function spike({ traffic }: LevelNumbers): { rps: string; sec: string } {
  const first = traffic.spikes[0];
  return { rps: n(first?.rps ?? traffic.sustainedRps), sec: String(first?.durationSec ?? 0) };
}

const reads = (numbers: LevelNumbers) => shareText(numbers.data?.readShare ?? 0);
/** A kind of request's share, in a level with services: "75%". */
const classShare = (numbers: LevelNumbers, id: string) => shareText(numbers.services?.classes.find((c) => c.id === id)?.share ?? 0);
/** A service's CPU a call, in a level with services: "20 ms". */
const cpu = (numbers: LevelNumbers, id: string) => formatMs(numbers.services?.services.find((s) => s.id === id)?.cpuMs ?? 0);
/** How many times one service calls another per call: "20". */
const callCount = (numbers: LevelNumbers, from: string, to: string) =>
  n(numbers.services?.services.find((s) => s.id === from)?.calls.find((call) => call.service === to)?.count ?? 1);
/** "1 in 200": a service's own failure rate. */
const flaky = (numbers: LevelNumbers, id: string) => `1 in ${n(Math.round(1 / (numbers.services?.services.find((s) => s.id === id)?.errorRate || 1)))}`;
const writes = (numbers: LevelNumbers) => shareText(1 - (numbers.data?.readShare ?? 0));

interface LevelStory {
  /** What the level works on, beside its title. */
  product: string;
  hype: string;
  /** What passing means, in one plain line: the sidebar's goal and the cutscene's last beat. */
  goal?: string;
  translation(numbers: LevelNumbers): string;
  sticky?: { from: string; text: string };
}

/** Per level, by id. */
const LEVELS: Readonly<Record<string, LevelStory>> = {
  '01-hello-traffic': {
    product: 'Everything Links · the waitlist',
    hype: 'The waitlist goes live today. Expect massive demand. Like, a lot.',
    goal: 'Pick one app server that keeps every request fast, on budget.',
    translation: (x) => `"A lot" means ${climb(x)} requests a second, ${formatMs(x.cpuMsPerRequest)} of CPU each.`,
  },
  '02-scale-out': {
    product: 'Everything Links · the waitlist goes viral',
    hype: "We're going viral. Organically. I paid for nothing. Thank you, Bex.",
    goal: 'One big server, or several behind a load balancer? Serve everyone, fast, on budget.',
    translation: (x) => `"Viral" means ${climb(x)} requests a second, still ${formatMs(x.cpuMsPerRequest)} of CPU each.`,
    sticky: { from: 'Bex, Head of Growth', text: 'I got us into the newsletter!! Everyone reads it. Like, everyone.' },
  },
  '03-pull-the-plug': {
    product: 'Everything Links · launch week',
    hype: "Downtime is a mindset. We don't have that mindset. We have the other one.",
    goal: 'An app server will crash. Keep serving everyone through it.',
    translation: (x) => `Same traffic, up to ${n(x.traffic.sustainedRps)} requests a second. Plan to lose any one server.`,
  },
  '11-everything-links': {
    product: 'Everything Links · launch day',
    hype: 'Long links are a tax on the human spirit. Today, we repeal that tax. Starting now-ish.',
    goal: 'Ship the real thing: app servers, a load balancer and your first database.',
    translation: (x) => `${reads(x)} of requests are redirects, ${writes(x)} new links. Same 70% rule, new machine.`,
    sticky: { from: 'Doug, Naming Department', text: 'Stamp is inked and ready. EVERYTHING.' },
  },
  '04-read-all-about-it': {
    product: 'Everything News',
    hype: "News is broken. We're not reporting the news. We're disrupting it. From everywhere, which is where news comes from.",
    goal: 'Keep every read fast through the breaking-news spike, on budget.',
    translation: (x) => {
      const { rps, sec } = spike(x);
      return `${climb(x)} requests a second, ${rps} for ${sec} s when a story breaks. ${reads(x)} are reads of ${bigCount(x.data?.keys?.count ?? 0)} articles, and a few get most of them.`;
    },
  },
  '05-cache-miss': {
    product: 'Everything Chat · profile cards',
    hype: 'Every conversation is a relationship. Every relationship is a platform. Also, Chat went viral. I saw it coming.',
    goal: 'Serve every profile read fast, never more than a moment out of date, on budget.',
    translation: (x) =>
      `${climb(x)} requests a second, ${reads(x)} reading one of ${bigCount(x.data?.keys?.count ?? 0)} profiles, all equally likely. A profile may be up to ${x.requirements.maxStalenessSec ?? 0} s out of date.`,
  },
  '06-bank-balance': {
    product: 'Everything Pay · the wallet',
    hype: 'Money is just information that wants to be free. Not free free. Fee-free. Legal wants me to stop.',
    goal: 'Get through payday fast, and let everyone see their own transfer, on budget.',
    translation: (x) => {
      const { rps } = spike(x);
      const own = x.data?.readAfterWrite;
      return `${climb(x)} requests a second, ${rps} on payday. ${reads(x)} reads, and ${shareText(own?.share ?? 0)} of reads check a balance right after the reader's own transfer. They must see it.`;
    },
  },
  '07-the-write-wall': {
    product: 'Everything Social · reactions',
    hype: "Engagement is the new oxygen. Breathe it in. Then react to it. Then react to the reaction.",
    goal: 'Spread the writes so no database drowns, even when one post goes viral.',
    translation: (x) => `${climb(x)} writes a second, and no reads. At some point one post goes viral. Pick the shard key with care.`,
    sticky: { from: 'Bex, Head of Growth', text: 'A celebrity signed up! Huge. Can we make sure they have a good time?' },
  },
  '08-thundering-herd': {
    product: 'Everything Store · opening day',
    hype: "Shopping, but disrupted. Imagine a store. Now imagine it's everything. That's the name.",
    goal: 'Keep the database standing when the cache comes back empty, on budget.',
    translation: (x) =>
      `${climb(x)} requests a second, ${reads(x)} of them reads over ${bigCount(x.data?.keys?.count ?? 0)} items, a few very popular. At some point the cache comes back empty.`,
  },
  '09-stale-prices': {
    product: 'Everything Store · AI-powered pricing',
    hype: 'Our prices now have feelings. AI-powered feelings. They change when they want to. Respect that.',
    goal: 'Keep prices fresh and reads fast. The budget stretches to a medium database, no further.',
    translation: (x) =>
      `${climb(x)} requests a second, ${reads(x)} reads over ${bigCount(x.data?.keys?.count ?? 0)} products, and every write is a price change. Show no price more than ${x.requirements.maxStalenessSec ?? 0} s old.`,
  },
  '10-flash-sale': {
    product: 'The Everything Drop · a flash sale',
    hype: "Scarcity is a feature. We're shipping it. There will only be a few. Of everything.",
    goal: "Accept every order at once and charge each one in time, without tripping the provider's limit.",
    translation: (x) => {
      const { rps, sec } = spike(x);
      return `${n(x.traffic.startRps)} orders a second, then ${rps} for ${sec} s. The provider takes ${n(x.payments?.rateLimitRps ?? 0)} charges a second, ${formatMs(x.payments?.latencyMs ?? 0)} each. Charge every order within ${formatDuration(x.requirements.processWithinSec ?? 0)}.`;
    },
  },
  '12-around-the-world': {
    product: 'Everything Tube · the trailer',
    hype: "The trailer drops worldwide. Everyone, everywhere, at once. Geography is a legacy system.",
    goal: 'Serve the trailer fast to viewers on every continent, from one bucket.',
    translation: (x) =>
      `${climb(x)} requests a second for ${n(x.media?.count ?? 0)} video segments, answered within ${formatMs(x.requirements.p99Ms)} in ${farAreas(x)} too.`,
    sticky: { from: 'Doug, Naming Department', text: 'Tube. Everything Tube. The stamp still fits.' },
  },
  '13-closer-to-home': {
    product: 'Everything Tube · the home feed',
    hype: "The feed should feel like it's right there with you. Because it will be. Physically.",
    goal: 'Answer every viewer within the limit, wherever they are.',
    translation: (x) =>
      `${climb(x)} page requests a second, ${formatMs(x.cpuMsPerRequest)} of CPU each, from three continents, within ${formatMs(x.requirements.p99Ms)}.`,
  },
  '14-lights-out': {
    product: 'Everything Tube · launch week',
    hype: "A region is just a place. We're bigger than places. We're a feeling.",
    goal: 'A whole region will go dark. Keep serving everyone through it.',
    translation: (x) =>
      `${climb(x)} requests a second from two continents. At some point the busiest region goes dark.`,
    sticky: { from: 'Bex, Head of Growth', text: "Europe loves us!! Like, it's 45% of everything." },
  },
  '15-everything-tube': {
    product: 'Everything Tube · launch day',
    hype: 'Every video. Every viewer. Every continent. If a region goes down, we go around it.',
    goal: 'Launch Everything Tube to the world: videos, pages, three continents, and a region going dark.',
    translation: (x) =>
      `${climb(x)} requests a second, ${shareText(x.media?.share ?? 0)} of them videos. At some point the busiest region goes dark.`,
    sticky: { from: 'Doug, Naming Department', text: 'Final stamp of the year. Make it count.' },
  },

  // Saga 2: Everything Labs splits into teams, and the teams into services.
  '16-the-monolith': {
    product: 'Everything App · one big program',
    hype: 'One app. One codebase. One heartbeat. Nothing can come between us.',
    goal: 'Keep the pages up when the export code crashes.',
    translation: (x) => `${climb(x)} requests a second; ${classShare(x, 'exports')} are exports, and their code will crash.`,
    sticky: { from: 'Bex, Head of Growth', text: 'An enterprise customer wants to export EVERYTHING. As a spreadsheet!!' },
  },
  '17-many-doors': {
    product: 'Everything App · three teams',
    hype: "Three teams. Three services. Total autonomy. I'll still be in every meeting.",
    goal: 'Give each service the machines its own traffic needs, on budget.',
    translation: (x) =>
      `${climb(x)} requests a second. CPU a call: pages ${cpu(x, 'pages')}, search ${cpu(x, 'search')}, thumbnails ${cpu(x, 'thumbs')}.`,
  },
  '18-chatty-services': {
    product: 'Everything App · the feed',
    hype: "Our services talk to each other constantly. That's not a bug. That's culture.",
    goal: 'Draw the service lines so feeds answer fast.',
    translation: (x) =>
      `Each feed asks prices ${callCount(x, 'feed', 'prices')} times, one after another; feeds must answer within ${formatMs(x.requirements.p99Ms)}.`,
  },
  '19-everything-app': {
    product: 'Everything App · launch day',
    hype: "Everything, in one app. Search. Pages. Spreadsheets. Spreadsheets are back, and they're bigger than ever.",
    goal: 'Launch the Everything App: draw the lines between pages, prices, search and exports.',
    translation: (x) =>
      `${climb(x)} requests a second: ${classShare(x, 'pages')} pages, ${classShare(x, 'searches')} searches, ${classShare(x, 'exports')} exports. Exports will crash.`,
    sticky: { from: 'Doug, Naming Department', text: 'Saga Two. New stamp, same word.' },
  },
  '20-slow-lane': {
    product: 'Everything Feed · you might like',
    hype: 'Recommendations are the soul of the feed. And the feed is the soul of the company.',
    goal: 'Keep the feed up when recommendations get slow.',
    translation: (x) =>
      `${n(x.traffic.sustainedRps)} pages a second, a burst of ${spike(x).rps}; the recommendations box is optional.`,
  },
  '21-single-sign-on': {
    product: 'Everything Feed · sign in once',
    hype: 'Security is our number one priority. Everything is our number one priority.',
    goal: 'Keep every page up when an auth server crashes, on budget.',
    translation: (x) => `${climb(x)} requests a second, each checking its token with auth first. An auth server will crash.`,
  },
  '22-fan-out': {
    product: 'Everything Feed · the home page',
    hype: 'The home page should have everything on it. Weather. News. Stocks. Sports. Friends. Feelings, maybe.',
    goal: 'Answer every home page within the limit, however slow its slowest widget.',
    translation: (x) =>
      `${climb(x)} pages a second, each asking five services at once, within ${formatMs(x.requirements.p99Ms)}.`,
  },
  '23-retry-storm': {
    product: 'Everything Feed · posts',
    hype: "Posts are the heart of the feed. Sometimes the heart skips a beat. That's passion.",
    goal: "Fix posts' flakiness with retries, without burying posts in them.",
    translation: (x) => `Posts fails ${flaky(x, 'posts')} calls on its own, and runs near its limit. Pages within ${formatMs(x.requirements.p99Ms)}.`,
  },
  '24-everything-feed': {
    product: 'Everything Feed · launch day',
    hype: "The feed depends on everything. Everything depends on the feed. That's synergy.",
    goal: 'Launch the feed through an auth crash, flaky posts and slow recommendations.',
    translation: (x) =>
      `${n(x.traffic.sustainedRps)} pages a second, a burst of ${spike(x).rps}, within ${formatMs(x.requirements.p99Ms)}. An auth server will crash.`,
    sticky: { from: 'Bex, Head of Growth', text: "Recommendations drive engagement!! Don't turn them off. Unless you have to." },
  },
  '25-rate-limited': {
    product: 'Everything API · partners',
    hype: 'We are opening up to partners. Their robots are our robots now. Be nice to the robots.',
    goal: "Keep users' searches fast when a partner's bots go wild.",
    translation: (x) => `${climb(x)} requests a second; ${classShare(x, 'bots')} are bot searches, best effort, and they will surge.`,
  },
  '26-hot-profiles': {
    product: 'Everything API · profiles',
    hype: 'Everyone wants to know about everyone. Profiles are the new feed. The feed is also the feed.',
    goal: "Serve every author's profile fast, on budget.",
    translation: (x) =>
      `Each page asks profiles ${callCount(x, 'feed', 'profile')} times, ${cpu(x, 'profile')} a call. ${bigCount(x.services?.services.find((s) => s.id === 'profile')?.cacheable?.count ?? 0)} profiles; a few very popular.`,
  },
  '27-background-jobs': {
    product: 'Everything API · video',
    hype: 'Creators are the future. Their videos are long. The future is long.',
    goal: 'Answer every upload fast, and finish each transcode before the deadline.',
    translation: (x) =>
      `${n(x.traffic.sustainedRps)} uploads a second, ${spike(x).rps} in a burst; a transcode takes ${cpu(x, 'transcode')} of CPU.`,
  },
  '28-everything-api': {
    product: 'Everything API · launch day',
    hype: "Everything Labs is a platform now. Platforms don't launch. They ascend.",
    goal: 'Launch the platform: give every kind of request its own guard.',
    translation: (x) => `${climb(x)} requests a second: feeds, searches, uploads, and partner bots that will surge.`,
    sticky: { from: 'Doug, Naming Department', text: 'EVERYTHING API. I have run out of stamp ink twice.' },
  },
};

/** "Europe and Asia": the users outside the home region's part of the world. */
function farAreas({ regions }: LevelNumbers): string {
  return (regions?.users ?? [])
    .filter((user) => user.near !== regions?.home)
    .map((user) => REGION_NAMES[user.near].area)
    .join(' and ');
}

/** Each written chapter's all-hands, by chapter id. */
const ALL_HANDS: Readonly<Record<string, AllHandsScene>> = {
  'getting-online': {
    product: 'Everything Links',
    beats: [
      { kind: 'stamp', text: 'Everything Links' },
      { kind: 'line', role: 'founder', text: 'Team. Family. Doug. Links are long and ugly. Today that ends.' },
      { kind: 'line', role: 'founder', text: "Short links, for everyone. The waitlist opens today. It'll scale, obviously." },
      {
        kind: 'line',
        role: 'founder',
        text: 'Our new Synergy Intern is on it. Nobody knows what that title means, so it can mean anything.',
      },
    ],
  },
  'growing-pains': {
    product: 'Everything News, Chat and Pay',
    beats: [
      { kind: 'stage', text: 'The gong, twice. Chad is wearing a second lanyard.' },
      {
        kind: 'line',
        role: 'founder',
        text: "Everything Links works. People are shortening things that were already short. That's how you know. So this quarter we don't launch one product. We launch three. Doug?",
      },
      { kind: 'stage', text: 'Doug stamps the whiteboard three times, without looking.' },
      { kind: 'stamp', text: 'Everything News · Everything Chat · Everything Pay' },
      {
        kind: 'line',
        role: 'founder',
        text: 'News, but disrupted. Chat, but disrupted. Money, but disrupted. Same team, same energy, more data. Data is the new everything.',
      },
      { kind: 'margin', text: 'Three products, one database each, and a lot more reads. One machine at a time. —E.' },
    ],
  },
  hypergrowth: {
    product: 'Everything Social, Store and the Drop',
    beats: [
      { kind: 'stage', text: 'The gong is new. It is larger. Nobody asked about the old gong.' },
      {
        kind: 'line',
        role: 'founder',
        text: "We're not a startup anymore. We're a scale-up. Next year, a scale-sideways. This quarter: a social network, a store, and a sale so fast it's over before it starts. Doug?",
      },
      { kind: 'stamp', text: 'Everything Social · Everything Store · The Everything Drop' },
      {
        kind: 'line',
        role: 'founder',
        text: "Bex says the numbers are going up. I don't look at numbers. I look at the horizon. The horizon is going up too.",
      },
      { kind: 'margin', text: 'More writes than one database takes, caches that forget, and a partner with a rate limit. Hold on. —E.' },
    ],
  },
  worldwide: {
    product: 'Everything Tube',
    beats: [
      { kind: 'stamp', text: 'Everything Tube' },
      { kind: 'line', role: 'founder', text: 'Team. Video is the new everything. Everyone watches it, everywhere, all the time.' },
      { kind: 'line', role: 'founder', text: "So we're going worldwide. Every continent. Even the ones I haven't been to yet." },
      { kind: 'line', role: 'founder', text: 'Bex has a map. It has pins in it. Make the pins happy.' },
    ],
  },
  // Saga 2. Each opens on one panel, as Saga 1's first and last chapters do: the stamp and a few short bubbles.
  'breaking-up': {
    product: 'Everything App',
    beats: [
      { kind: 'stamp', text: 'Everything App' },
      { kind: 'line', role: 'founder', text: "Team. I read a blog post on the plane. We're doing microservices." },
      { kind: 'line', role: 'founder', text: 'Every team gets its own service. Every service gets its own team. Doug is a service now.' },
    ],
  },
  dependencies: {
    product: 'Everything Feed',
    beats: [
      { kind: 'stamp', text: 'Everything Feed' },
      { kind: 'line', role: 'founder', text: "The services are talking to each other. It's beautiful. Some of them are talking slowly." },
      { kind: 'line', role: 'founder', text: 'This quarter, the Everything Feed. It needs everyone, so everyone has to show up.' },
    ],
  },
  platform: {
    product: 'Everything API',
    beats: [
      { kind: 'stamp', text: 'Everything API' },
      { kind: 'line', role: 'founder', text: "We're not an app anymore. We're a platform. Other people's code calls our code." },
      { kind: 'line', role: 'founder', text: 'Partners. Robots. Creators. Open every door. Well. Most doors.' },
    ],
  },
};

/** The promotion each written chapter hands out, by chapter id (`progression/promotion.ts` decides when). */
const PROMOTIONS: Readonly<Record<string, Promotion>> = {
  'getting-online': {
    title: '10x Engineer',
    beats: [
      { kind: 'stage', text: 'The gong. A confetti cannon. Most of it misses.' },
      {
        kind: 'line',
        role: 'founder',
        text: "Everything Links is live, and it didn't fall over. You are now a 10x Engineer. I don't know what the other nine x's are, but I can feel them.",
      },
      { kind: 'stage', text: 'Doug stamps a new business card.' },
      { kind: 'stamp', text: '10x Engineer' },
      { kind: 'margin', text: 'Shipped, and it held. Well earned. Next quarter is worse. —E.' },
    ],
  },
  'growing-pains': {
    title: 'Paradigm Architect',
    beats: [
      { kind: 'stage', text: 'The gong. Chad holds up a tiny cardboard house.' },
      {
        kind: 'line',
        role: 'founder',
        text: "News, Chat and Pay are live, and they held. You didn't just shift the paradigm. You built it a house. You are now a Paradigm Architect. The house is for you. It's a metaphor, but you can keep it.",
      },
      { kind: 'stamp', text: 'Paradigm Architect' },
      { kind: 'margin', text: 'Caches, replicas, and reads that see their own writes. Reading is handled. Writing is next. —E.' },
    ],
  },
  hypergrowth: {
    title: 'Chief Disruption Officer',
    beats: [
      { kind: 'stage', text: 'The big gong. Chad takes a long, emotional pause.' },
      {
        kind: 'line',
        role: 'founder',
        text: "There's only one Chief Disruption Officer at Everything Labs, and it used to be me. It's you now. I'm promoting myself to Visionary Emeritus. I'll still be here. Every day. Visioning.",
      },
      { kind: 'stamp', text: 'Chief Disruption Officer' },
      { kind: 'margin', text: 'Shards, stampedes, invalidation and queues, all through launch traffic. Nothing left to teach you on one region. —E.' },
    ],
  },
  // Proposed final title, for the owner to confirm (docs/story/everything-labs.md, "Promotions"): after a year of
  // invented titles, Doug's stamp finally says the plain word. Alternative: "Chief Everything Officer".
  worldwide: {
    title: 'Engineer',
    beats: [
      { kind: 'stage', text: 'The biggest gong yet. Doug walks up holding a stamp nobody has seen before.' },
      {
        kind: 'line',
        role: 'founder',
        text: "Everything Tube is live on every continent, and it stayed up when a whole region didn't. We workshopped a lot of titles for this. Doug said no to all of them.",
      },
      { kind: 'stage', text: 'Doug stamps the card once, firmly.' },
      { kind: 'stamp', text: 'Engineer' },
      { kind: 'margin', text: 'No adjectives. You earned the plain word. It is the best one there is. —E.' },
    ],
  },
  // Saga 2's ladder, proposed for the owner to confirm (docs/story/everything-labs.md, "Saga 2"): after "Engineer",
  // Chad tries to split the title into microservices too, and Doug keeps stamping the plain words a real career uses.
  'breaking-up': {
    title: 'Senior Engineer',
    beats: [
      { kind: 'stage', text: 'The gong, now run by a separate gong team. It arrives a little late.' },
      {
        kind: 'line',
        role: 'founder',
        text: 'The Everything App is in pieces, and every piece is up. I wanted to split your title into services too. Doug said no.',
      },
      { kind: 'stamp', text: 'Senior Engineer' },
      { kind: 'margin', text: 'You drew lines where they bought something, and nowhere else. That is the whole skill. —E.' },
    ],
  },
  dependencies: {
    title: 'Staff Engineer',
    beats: [
      { kind: 'stage', text: 'The gong. It waits for the gong team, which waits for the mallet team.' },
      {
        kind: 'line',
        role: 'founder',
        text: "The feed stayed up while everything it needs fell over. You're staff now. It's like senior, but everyone asks you first.",
      },
      { kind: 'stamp', text: 'Staff Engineer' },
      { kind: 'margin', text: 'Timeouts, retries with a budget, a fallback, and one dependency taken off the path. —E.' },
    ],
  },
  platform: {
    title: 'Principal Engineer',
    beats: [
      { kind: 'stage', text: 'Every gong at once. Doug has a new stamp. It is not bigger. It is just very clean.' },
      {
        kind: 'line',
        role: 'founder',
        text: 'Everything Labs is a platform, and the platform held. Robots, creators, all of it. You are a Principal Engineer. That one is real. I checked.',
      },
      { kind: 'stamp', text: 'Principal Engineer' },
      { kind: 'margin', text: 'Every kind of request got its own guard. You think in callers now, not servers. —E.' },
    ],
  },
};

/**
 * The title page: the notebook's cover. A glance at the world before the first page (docs/design.md, "Title page"),
 * kept to about 25 words beyond the title (`test/word-budget.test.ts`).
 */
export const TITLE_PAGE = {
  tagline: "An engineer's notebook on scale",
  /** A credit, as on a poster: "Starring" small, the company large. */
  starring: 'Starring',
  /** The founder's one line. A pun on the title, and no number: "five nines" is the game's name, not a figure. */
  hype: "Five nines. No idea what it means. Hoodies are ordered.",
  start: 'Start your first day',
  continueAs: (title: string) => `Continue as ${title}`,
  contents: 'Contents',
} as const;

/**
 * The ID card on the contents page: the player's rank, the ladder, and what earns the next promotion. A glance, like
 * the title page: about 45 words beside the titles themselves (`test/word-budget.test.ts`). Chad's one appearance is
 * the stamp.
 */
export const PROFILE_CARD = {
  /** On the card's band, after the company. */
  kind: 'Staff ID',
  rank: 'Rank',
  stamp: 'Approved by Chad',
  /** Under the rank: the one title up from it. */
  nextRank: 'next:',
  /** The next step, a button that finds its page on the map; the rest of the sentence is for screen readers. */
  nextStep: (levelTitle: string) => `Pass ${levelTitle}`,
  nextStepRest: (title: string) => ` to become ${title}`,
  /** The chapter's progress toward it: read out in full, shown short beside the bar. */
  progress: (chapterTitle: string, passed: number, total: number) => `${chapterTitle}: ${passed} of ${total} pages passed`,
  progressShort: (passed: number, total: number) => `${passed} of ${total} passed`,
  /** In place of the next promotion, at the top of the ladder. */
  top: 'Top of the ladder. Every nine still counts.',
  nines: 'nines',
  /** Beside the nines: the next chapter they open. */
  opens: (chapterNumber: number, needed: number, written: boolean) =>
    `Ch. ${chapterNumber} opens at ${needed}${written ? '' : ' (coming soon)'}`,
  /** The button and the panel behind it with every rung. */
  ladder: 'Career ladder',
  /** What earns a rung, in the ladder panel. */
  earnedBy: (levelTitle: string, levelNumber: number) => `Pass ${levelTitle} (page ${levelNumber})`,
  startingRung: 'Where everyone starts',
  badges: 'badges',
  /** The badge panel's heading. */
  badgesHeading: 'Badges, and how to earn them',
  close: 'Close',
  /** Words for a rung's state: shown for the rank, read out for every rung. */
  rungState: { earned: 'earned', current: 'your rank', ahead: 'ahead' },
} as const;

function memo(levelId: string, numbers: LevelNumbers): LevelMemo | null {
  const story = LEVELS[levelId];
  return story ? { hype: story.hype, goal: story.goal ?? null, translation: story.translation(numbers), sticky: story.sticky ?? null } : null;
}

/** Smudge's warning on the cutscene's problem beat: what will strike, named, never timed. */
function trouble(numbers: LevelNumbers): string | null {
  const lines = numbers.surprises.flatMap((surprise): string[] => {
    switch (surprise.kind) {
      case 'crash':
        return [`I unplug your busiest ${COMPONENT_NAMES.appServer.concept}`];
      case 'cacheRestart':
        return ['I reboot your cache'];
      case 'hotKey':
        return [`${surprise.label} goes viral`];
      case 'regionOutage':
        return ['I switch off your busiest region'];
      case 'serviceCrash':
        return [`I feed the ${surprise.label} something cursed`];
      case 'surge':
        return [`the ${surprise.classLabel} come all at once`];
      case 'rateLimit':
        // The provider's limit is the level's own, not something Smudge does.
        return [];
    }
  });
  return lines.length > 0 ? `heh. at some point, ${lines.join(', and ')}.` : null;
}

/** The briefing cutscene's fixed words. */
const BRIEFING_WORDS: BriefingWords = {
  name: 'Briefing',
  eyebrow: (levelNumber) => `Briefing · page ${levelNumber}`,
  headings: {
    hype: 'The big idea',
    situation: "What's happening",
    problem: 'The problem',
    numbers: 'The numbers',
    goal: 'The goal',
  },
  tool: 'New tool',
  step: (index, total) => `${index} of ${total}`,
  next: 'Next',
  back: 'Back',
  skip: 'Skip to the editor',
  start: 'Start building',
  replay: 'Replay briefing',
  keys: '→ or Enter next · ← back · Esc skip',
};

export const NOTEBOOK_STORY: StoryScript = {
  company: 'Everything Labs',
  product: (levelId) => LEVELS[levelId]?.product ?? null,
  memo,
  briefing: (levelId) => BRIEFINGS[levelId] ?? null,
  trouble,
  allHands: (chapterId) => ALL_HANDS[chapterId] ?? null,
  startingTitle: 'Synergy Intern',
  promotions: PROMOTIONS,
  words: {
    titleLabel: 'Your title',
    capstone: 'launch day',
    replayAllHands: 'all-hands',
    go: "Let's go",
    continueTo: (levelLabel) => `On to ${levelLabel}`,
    goal: 'Goal',
    briefing: BRIEFING_WORDS,
    promoted: 'Promotion',
  },
};
