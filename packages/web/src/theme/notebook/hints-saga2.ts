/**
 * Erasmus's hints for Saga 2's levels (services, calls between them, and the guards around them): per level, the
 * concept as the page teaches it and the change that fixes it there, and the where and why before any run. Merged
 * into `LEVEL_HINTS` and `BEFORE_RUN` in `hints.ts`. Figures quoted here are the levels' own.
 */
import { formatCount, formatMs, formatPercent } from '../../format.ts';
import type { HintTopic, LevelTrap } from '../situations.ts';

type LevelHints = Partial<Record<HintTopic, { concept: string; fix: string }>>;

const peakOf = (trap: LevelTrap) => Math.max(trap.numbers.traffic.sustainedRps, ...trap.numbers.traffic.spikes.map((s) => s.rps));
const service = (trap: LevelTrap, id: string) => trap.numbers.services?.services.find((s) => s.id === id);
const share = (trap: LevelTrap, id: string) => trap.numbers.services?.classes.find((c) => c.id === id)?.share ?? 0;
/** vCPUs a service's calls keep busy at the peak, for a service one kind of request calls once. */
const vcpus = (trap: LevelTrap, classId: string, serviceId: string, calls = 1) =>
  (peakOf(trap) * share(trap, classId) * calls * (service(trap, serviceId)?.cpuMs ?? 0)) / 1000;

export const SAGA_2_LEVEL_HINTS: Readonly<Record<string, LevelHints>> = {
  '16-the-monolith': {
    crash: {
      concept:
        'In one program, a bug in any part crashes all of it: every server runs the export code, so every server goes down. More copies of the program just crash together.',
      fix: 'Put an API gateway in front and run the export on servers of its own. Its crash takes only them, and exports are allowed to fail.',
    },
    overload: {
      concept: 'Split out, the pages get only their own servers: 950 pages a second at 10 ms each is 9.5 vCPUs of work.',
      fix: 'Give the pages group about 14 vCPUs or more, behind its own load balancer if it has several servers. The export needs little.',
    },
    latency: {
      concept: 'Pages queue when their group runs hot. They share nothing with exports once apart, so their size is the only thing that matters.',
      fix: 'Bring the pages group to about 70% busy at the peak.',
    },
    budget: {
      concept: 'The export is best effort and rare: it needs one modest server, not a copy of the pages tier.',
      fix: 'One small or medium export server; size only the pages for their load.',
    },
  },
  '17-many-doors': {
    overload: {
      concept:
        "Each service's work is its share of the traffic times its own CPU: pages 1,400 × 5 ms = 7 vCPUs, searches 400 × 40 ms = 16, thumbnails 200 × 100 ms = 20. Sized alike, the heaviest drowns first.",
      fix: 'Size each group for its own work with headroom: about 10 vCPUs for pages, 24 for search, 32 for thumbnails.',
    },
    latency: {
      concept: 'A group past about 70% busy queues its requests. Each group has its own queue now, so check the busiest one.',
      fix: "Add capacity to whichever group's gauge reads hot, and only to that one.",
    },
    budget: {
      concept: 'Every team asking for the biggest machines is how a bill doubles. Pages need a third of what thumbnails need.',
      fix: 'Count per service: give each group the vCPUs its work needs, no more.',
    },
  },
  '18-chatty-services': {
    latency: {
      concept:
        'A call to another server pays a few milliseconds of network and load balancer before any work. Twenty calls one after another pay it twenty times. A bigger machine does not shorten a wire.',
      fix: 'Run feed and prices in one program, so the 20 calls are in-process. Account pages can live on their own.',
    },
    overload: {
      concept: 'Together, one feed is 4 ms plus 20 × 1 ms of prices: 24 ms of CPU. 800 feeds a second is about 19 vCPUs.',
      fix: 'Give the group that runs feed and prices about 28 vCPUs or more.',
    },
    budget: {
      concept: 'A separate prices tier pays for its own servers and its own load balancer, and makes the feed slower too.',
      fix: 'Merge the chatty pair, and size the account pages on their own.',
    },
  },
  '19-everything-app': {
    crash: {
      concept: 'The export bug crashes whatever runs the export code. Pages and searches must not be in that program.',
      fix: 'Run exports on their own server behind the gateway. Pages, prices and search stay elsewhere.',
    },
    latency: {
      concept: 'Pages call prices ten times. Split apart, that is ten round trips a page, and the 60 ms limit has no room for them.',
      fix: 'Keep pages and prices in one program. Search can share it or have its own group; exports go apart.',
    },
    overload: {
      concept: 'A page is 5 ms plus 10 × 1 ms of prices: 15 ms. 1,500 pages a second is 22.5 vCPUs; 400 searches at 30 ms is 12 more.',
      fix: 'Size the pages-and-prices group, and search, for their own work with headroom.',
    },
    budget: {
      concept: 'Every line you draw costs a load balancer and some idle headroom. Draw only the ones that buy something.',
      fix: 'Two or three groups: exports alone, pages with prices, and search with them or beside them.',
    },
  },
  '20-slow-lane': {
    saturated: {
      concept:
        'A server keeps 25 requests open per vCPU. A feed request waiting on recommendations holds one the whole time. When recommendations slow to a second in the burst, the feed runs out of slots with idle CPUs.',
      fix: 'Set a call timeout on the feed (100 ms) and turn on fallback: a slow box is dropped, the page goes out without it.',
    },
    callTimeout: {
      concept: 'A timeout alone turns a slow optional call into a failed page. The call was optional; the page did not need to fail.',
      fix: 'Turn on fallback with the timeout, so a timed-out box is simply left out.',
    },
    overload: {
      concept: 'The feed itself is cheap: 5 ms a page. It is recommendations that fall behind in the burst, and that is allowed.',
      fix: 'Size the feed for its own 5 ms at the burst, and let a timeout and a fallback cover recommendations.',
    },
    latency: {
      concept: "With a fallback, a page waits at most the call timeout for recommendations. The timeout is the page's worst case.",
      fix: 'Pick a timeout well under the 200 ms limit: 100 ms or 50 ms.',
    },
    budget: {
      concept: 'Recommendations for the whole burst would need 60 vCPUs, for a box nobody needs.',
      fix: 'Size recommendations for normal traffic and let the burst fall back.',
    },
  },
  '21-single-sign-on': {
    crash: {
      concept: 'Every request calls auth first, so auth is a single point of failure for every service at once. Its crash fails everything.',
      fix: 'Have the API gateway check tokens: signed tokens need no call, so nothing calls auth at all.',
    },
    budget: {
      concept: 'A spare auth server, with its load balancer, costs more than the budget allows. The cheapest dependency is the one you remove.',
      fix: 'Check tokens at the gateway and drop the auth servers.',
    },
    overload: {
      concept: 'Feeds are 5 ms and profiles 10 ms: 1,400 × 5 ms + 600 × 10 ms is 13 vCPUs of work, plus auth if it stays.',
      fix: 'Size feeds and profiles for their own work with headroom.',
    },
    latency: {
      concept: 'Each call to auth adds a round trip to every request. Checked at the gateway, the token costs no trip.',
      fix: 'Take auth off the path with token checks, and keep each group under about 70% busy.',
    },
  },
  '22-fan-out': {
    latency: {
      concept:
        'A page waits for the slowest of its calls. Each widget is slow about 1 time in 100; the slowest of four is slow about 4 times in 100, so the page p99 is a widget slowness, not a queue.',
      fix: 'Set a 50 ms call timeout on home with fallback: a straggling widget is left out. Friends is quick, so it always makes it.',
    },
    overload: {
      concept: '300 pages a second at 15 ms a widget is 4.5 vCPUs per widget service. The work is small; the tail is the problem.',
      fix: 'Give each widget a couple of vCPUs of headroom, and cut the tail with a timeout.',
    },
    budget: {
      concept: 'Bigger widget servers barely move the tail: the slowness is in the work itself.',
      fix: 'Modest widget servers, and a timeout with a fallback on home.',
    },
  },
  '23-retry-storm': {
    serviceError: {
      concept: 'Posts fails 1 call in 200 on its own: 0.5% of pages, five times what a pass allows. One retry fails only 1 in 40,000.',
      fix: 'Give the feed one or two retries, with a retry budget so retries stay a small share of calls.',
    },
    callTimeout: {
      concept:
        "A 50 ms timeout cuts off posts' ordinary slow calls. Each is sent again while the first still runs, posts tips past its limit, and every call times out: a retry storm.",
      fix: 'Set the timeout well above posts\' usual answers (250 ms), or none, and cap retries with a budget.',
    },
    overload: {
      concept: 'Posts runs at about 88% already. Every retry is another call; extra copies of slow calls push it over.',
      fix: 'Retry only real failures, within a budget, so posts sees half a percent more calls, not double.',
    },
    latency: {
      concept: 'A retry after a timeout waits the timeout first. Long timeouts with many retries add up.',
      fix: 'One or two retries, a sane timeout, and a budget.',
    },
    budget: {
      concept: 'More posts servers would hide the storm until the next one. The fix is in how the feed calls, not in posts.',
      fix: 'Keep posts as it is; set the feed\'s timeout, retries and budget.',
    },
  },
  '24-everything-feed': {
    saturated: {
      concept: 'In the burst, recommendations fall behind; with no timeout, every page waits for them, holding its slot, and the feed runs out.',
      fix: 'A 100 ms call timeout with fallback, so a slow box is dropped.',
    },
    callTimeout: {
      concept: "One timeout covers every call the feed makes. 50 ms cuts posts' slower calls in the burst too, and those are required.",
      fix: "Use a timeout above posts' usual answers (100 ms) and retry within a budget.",
    },
    serviceError: {
      concept: 'Posts fails 1 call in 200. Without a retry, that is 0.5% of pages.',
      fix: 'Two retries with a retry budget on the feed.',
    },
    crash: {
      concept: 'Every page calls auth. One auth server crashing fails every page until health checks notice.',
      fix: 'Check tokens at the gateway, so nothing calls auth.',
    },
    overload: {
      concept: 'The feed is 5 ms a page; posts is 14 ms a call, every page, and it must keep up with the burst.',
      fix: 'Size posts for the burst with headroom; let recommendations fall back.',
    },
    latency: {
      concept: "A page's time is auth, then posts, then at most the timeout for recommendations. Each step adds up.",
      fix: 'Take auth off the path and cap recommendations with the timeout.',
    },
    budget: {
      concept: 'Recommendations for the burst would need 40 vCPUs; the budget buys 32. Something must give, and the box can.',
      fix: 'Size recommendations below the burst and fall back without them.',
    },
  },
  '25-rate-limited': {
    overload: {
      concept:
        "Bots and users share the search servers. When the scraper sends ten times its traffic, search is buried and the users' searches fail with the bots'.",
      fix: 'Rate-limit the bot path at the gateway (250 a second): the rest of the scraper is refused at the door, and bots are best effort.',
    },
    budget: {
      concept: 'Servers for the surge would cost several times the budget, to serve a scraper nobody promised anything.',
      fix: 'Cap the bots at the gateway and size search for users plus the capped bots.',
    },
    latency: {
      concept: 'User searches must answer within 300 ms. Search stays fast only if nothing pushes it past about 70% busy.',
      fix: 'A rate limit on bots keeps search near its usual load through the surge.',
    },
  },
  '26-hot-profiles': {
    saturated: {
      concept:
        "Without a cache, every page asks profiles five times: 5,000 calls a second, 50 vCPUs of work. Profiles falls behind, and the feed's slots fill with requests waiting on it.",
      fix: 'Put a cache beside the feed for profile answers. The popular profiles hit memory; profiles only sees the misses.',
    },
    budget: {
      concept: 'Servers for every profile call cost three times the budget, to compute the same popular answers again and again.',
      fix: 'A small cache with a few minutes of TTL, and one profiles server for the misses.',
    },
    overload: {
      concept: 'A cache starts empty. Until it warms up, misses go to profiles, so profiles needs enough room for the misses.',
      fix: 'Give profiles room for the misses, and the cache a TTL as long as profiles can be stale: minutes, not seconds.',
    },
    latency: {
      concept: 'A hit is answered from memory in about a millisecond; a miss waits for profiles.',
      fix: 'A longer TTL means more hits and faster pages.',
    },
  },
  '27-background-jobs': {
    deadline: {
      concept:
        "Each worker does 4 transcodes a second. During the minute of 150 uploads a second the backlog grows; the workers must drain it before any job is 2 minutes old.",
      fix: 'Around 16 workers: 64 a second clears the minute\'s backlog well within the deadline.',
    },
    budget: {
      concept: 'Workers for the peak (38 of them) sit idle most of the run. A queue lets the backlog wait, up to the deadline.',
      fix: 'Size the workers for the deadline, not for the peak.',
    },
    overload: {
      concept: 'An upload only accepts and queues: 10 ms. The 500 ms transcode never runs on the upload servers.',
      fix: 'Connect the upload servers to a queue, and size them for 10 ms a request.',
    },
    latency: {
      concept: 'Waiting for a transcode would take half a second. Queued, the upload answers in milliseconds.',
      fix: 'Answer when the job is queued.',
    },
  },
  '28-everything-api': {
    overload: {
      concept: 'Bots share search with users. When the bots surge, search drowns unless the gateway turns the excess away.',
      fix: 'Rate-limit the bot path at the gateway, and size search for users plus the capped bots.',
    },
    saturated: {
      concept: 'Each feed asks profiles three times. Without a cache, profiles falls behind and the feed holds its slots waiting.',
      fix: 'A cache for profile answers beside the feed.',
    },
    deadline: {
      concept: 'Each 200 ms transcode is a job for the workers; the backlog must clear within a minute of the upload.',
      fix: 'Enough workers for the uploads within the deadline: about six.',
    },
    latency: {
      concept: 'Feeds must answer in 100 ms and searches in 300 ms. Each path is as fast as its busiest step.',
      fix: 'Keep every group under about 70% busy, and serve profiles from the cache.',
    },
    budget: {
      concept: 'None of these fixes is a bigger server. Each guard is cheaper than the capacity it saves.',
      fix: 'A rate limit, a cache and a queue, and only the servers the rest needs.',
    },
  },
};

export const SAGA_2_BEFORE_RUN: Readonly<Record<string, { where(trap: LevelTrap): string; why(trap: LevelTrap): string }>> = {
  '16-the-monolith': {
    where: () => 'The export code: at some point it crashes whatever runs it, for good.',
    why: (t) =>
      `Exports are only ${formatPercent(share(t, 'exports'))} of requests, but in one program every server runs their code. When it crashes, the pages crash with it.`,
  },
  '17-many-doors': {
    where: (t) => `Each service at the peak: ${formatCount(peakOf(t))} requests a second, split three ways.`,
    why: (t) =>
      `The work is share × CPU: pages ${formatCount(vcpus(t, 'pages', 'pages'))} vCPUs, search ${formatCount(vcpus(t, 'searches', 'search'))}, thumbnails ${formatCount(vcpus(t, 'uploads', 'thumbs'))}. One size for all fits none of them.`,
  },
  '18-chatty-services': {
    where: () => 'The calls from feed to prices: 20 a page, one after another.',
    why: () => 'Over the network, each call pays a round trip before any work. Twenty of them are most of the 70 ms limit.',
  },
  '19-everything-app': {
    where: () => 'The service lines: what crashes alone, what talks constantly, and what needs its own size.',
    why: () => 'One program crashes with the export. Every service apart pays ten round trips a page to prices. The answer is in between.',
  },
  '20-slow-lane': {
    where: (t) => `The feed's in-flight slots during the burst of ${formatCount(peakOf(t))} pages a second.`,
    why: () =>
      'Recommendations fall behind in the burst and answer slowly. Every feed request waiting for one holds a slot, 25 per vCPU, and slots run out long before CPU does.',
  },
  '21-single-sign-on': {
    where: () => 'The auth service: every feed and every profile calls it first.',
    why: () => 'A dependency every request needs is a single point of failure for all of them. One auth server crashing takes everything.',
  },
  '22-fan-out': {
    where: () => 'The home page waits for five calls at once, and answers when the slowest does.',
    why: () => 'Each widget is slow 1 time in 100. With four of them on every page, a slow one is on about 4 pages in 100: past the p99.',
  },
  '23-retry-storm': {
    where: () => "The posts service: it fails 1 call in 200 on its own, and it already runs near its limit.",
    why: () => 'Without retries, 0.5% of pages fail. With careless retries, posts gets buried in copies of its own slow calls.',
  },
  '24-everything-feed': {
    where: () => 'Every dependency of the feed: auth crashes, posts is flaky, and recommendations slow down in the burst.',
    why: () => 'Each one alone can fail the feed. Each needs its own answer: off the path, retried, or timed out and left out.',
  },
  '25-rate-limited': {
    where: () => "The search servers when a partner's bots surge to ten times their traffic.",
    why: () => "Bots and users share search. Unlimited, the scraper buries it, and users' searches fail with the bots'.",
  },
  '26-hot-profiles': {
    where: (t) => `The profiles service: ${formatCount(peakOf(t) * 5)} calls a second at the peak, five per page.`,
    why: (t) =>
      `At ${formatMs(service(t, 'profile')?.cpuMs ?? 0)} a call that is ${formatCount((peakOf(t) * 5 * (service(t, 'profile')?.cpuMs ?? 0)) / 1000)} vCPUs of work, and most of it recomputes the same popular profiles.`,
  },
  '27-background-jobs': {
    where: () => "The transcode workers during the minute after a livestream ends, when uploads triple.",
    why: () => 'Each worker does 4 transcodes a second. Too few and the backlog misses the 2-minute deadline; enough for the peak and most sit idle.',
  },
  '28-everything-api': {
    where: () => 'Every kind of request: feeds and their profile lookups, searches, uploads, and the bots.',
    why: () => 'Each has its own trap: bots that surge, profile calls that repeat, transcodes too slow to wait for. Each needs its own guard.',
  },
};
