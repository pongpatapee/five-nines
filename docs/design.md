# Five Nines: Design Proposal

Status: draft for review

Five Nines is a puzzle game that teaches system design. Players build an architecture, run a simulation against a level's requirements, and watch it pass or fail with a clear explanation of why.

---

## 1. Simulation model

### Use a flow model, with sampled requests for latency and visuals

Simulating every request as a discrete event is a poor fit. At 50k req/s over a 5-minute scenario that's about 15M requests per hop. Scaling the traffic down so each simulated request stands for many real ones would distort the tails, which are exactly what we grade. Instead:

- **Fluid queueing model, ticked every ~100ms of simulated time.** Each node tracks how fast work arrives (λ), how fast it can serve it (μ = instances × per-instance capacity) and its backlog: `backlog += (λ − μ)·dt`, never below 0. On top of the backlog, random queueing comes from the standard model of a pool of servers whose requests give up at the timeout (M/M/c+D, which reduces to Erlang C for long timeouts). Unlike plain Erlang C it stays finite at 100% utilization, so latency and timeouts rise continuously up to and through capacity. Above capacity the backlog grows, latency follows from Little's Law, and once the queue is full or the wait passes the timeout, requests become errors.
- **Success and error counts are exact fractions, not samples.** This matters for grading. Checking 99.999% means detecting about 1 bad request in 100k, and sampling can't resolve that.
- **A few hundred sampled "probe" requests per tick** walk the graph using each node's current state. They give us p99 across multiple hops, which has no closed form, and they are the dots the player sees moving.
- **Deterministic.** Use a seeded random generator and failures that the level scripts at fixed times. Compute the whole run up front in a Web Worker, then play it back. That makes scrubbing, instant re-runs and "skip to result" free, and grading reproducible.

The queueing math supplies the most important lesson for free: latency curves up sharply as utilization nears 100%, so players work out "keep it around 70%" on their own.

### Current model simplifications

Known shortcuts in the engine as built. Each one should either stay documented in-game or be removed when a level needs it.

- The timeout applies to time spent waiting in a queue, not to end-to-end latency.
- A request waits the longer of the backlog and its random queueing delay, not their sum: the two are views of the same queue. Above capacity the random part is that of a fully loaded station, since the backlog takes the excess.
- Random queueing is in steady state at the current load, even right after the load changes. At full load that means about one request in λ·timeout times out at once, where a real queue would take a while to build up that far.
- Requests that time out don't use any CPU. Real servers often keep working on requests the client gave up on, which makes overload collapse worse.
- Health checks only detect crashed instances, not overloaded ones. Real health checks that time out under load can remove healthy-but-busy instances and cascade.
- Load balancers retry only refused connections, once, on another instance.
- Every request makes exactly one trip to the data tier (when the level has one): a read or a write, by the level's read share. Each station (app server, cache, database, replica) has its own queue and its own timeout; an app server doesn't hold a vCPU while it waits on the database.
- Caches are cache-aside. Each key's chance of being cached is `min(1 − e^(−p·reads so far), rT ÷ (1 + rT))` for a key with read share p, read r times a second, TTL T; the cache keeps the most popular keys that fit (`memory ÷ value size`). Key popularity is Zipf, summed exactly over the top 64 keys and by Simpson's rule in log space beyond.
- A miss refills its key only when the database answers it, so a key keeps missing for `r × fill delay` reads, where the fill delay is the database's queueing wait in the previous tick. That is the thundering herd: when the database backs up, even popular keys miss again and again. Request coalescing sends only the first of those misses to the database; the rest wait on its fetch (counted like hits for staleness, with the fetch's wait added to their latency).
- A cache restart (a scripted event) empties the busiest cache at once, with no downtime; a replicated cache keeps its contents.
- Without invalidation a write leaves any cached copy in place until its TTL expires. With invalidation on write, a value lives `(1 − e^(−wT)) ÷ w` on average (w = its key's write rate) and every write costs the cache one operation. The race between an invalidation and a refill in flight is ignored.
- The age of a cache hit is taken as uniform over the TTL. A cached value is stale under a level's staleness limit if its key was written since it was cached, more than the limit ago. With invalidation, a hit can only be stale by the lag of the source it was fetched from.
- Shards split the data tier's reads and writes by the shard key's spread: a sequential key (a timestamp) sends everything to the newest shard; a hashed key places its 64 most popular values on shards by a fixed hash and spreads the rest evenly. A hot key event gives one value a share of all operations, on its shard, for a while. Each shard is a database with its own queue.
- Payments go to an external provider with a rate limit, synchronously (calls over the limit fail as `rate_limited`) or through a queue. A queue answers the producer in 2 ms and holds messages in arrival order, refusing new ones when full (`queue_full`). Its workers drain `workers × 30 ÷ provider latency` messages a second, sharing the provider's limit with any direct calls. A message that waits past the level's deadline fails as `deadline_missed`; at the end of the run, messages still queued are projected forward at the drain rate and the ones that would miss the deadline fail too.
- A level has either a data tier or payments, not both.
- The database is costed in read-equivalents: a write costs `readsPerSec ÷ writesPerSec` reads. A replica serves `reads ÷ count` and replays every write at half what it cost the primary. Its lag is `0.2 s ÷ (1 − utilization)` (utilization capped at 98% for this), plus a backlog that grows by `1 − 1/utilization` seconds per second while it's overloaded and drains by `1/utilization − 1` per second after.
- A read-after-write read is stale if its gap since the write (exponential, the level's mean) is under the replica lag and outside the read-your-writes window.
- **Distance** (`world.ts`): a request from a user near region A to a machine in region B pays one round trip, 20 ms plus the A–B round trip (us–eu 75 ms, us–ap 220 ms, eu–ap 170 ms). Connections are kept alive, so there is no handshake; within a region, hops cost nothing extra. Each request's area is drawn from the level's user shares; levels without regions make no extra draw, so their runs are unchanged.
- A level with regions has no data tier and no payments: a database in one region behind servers in three would add the cross-region trip to every query, a second lesson per page.
- **Media** requests go to the media entry (a CDN, or the bucket directly) and use no CPU; the rest go to the dynamic entry. One request is one object; its size only sets how many fit in an edge.
- **CDN edges** are one cache per user area, each warming on its own with the ElastiCache hit-rate model (key popularity, TTL, capacity of 500 GB ÷ object size). A hit costs 11 ms. A miss costs 1 ms plus the user's own round trip to the bucket plus S3's 30 ms first byte: the edge is on the user's way, so the miss pays the same distance as a direct GET. Edges never fail.
- **S3** answers a GET in its 30 ms first byte plus the trip, serves 5,500 GETs a second and refuses the excess as `throttled`. It sits in one region and survives a region outage (S3 is built across zones).
- **DNS** (latency-based routing) sends each area to the nearest target in rotation. It health-checks every 10 or 30 s; 3 failures in a row take a target out, 3 good checks put it back. If nothing is in rotation, every target is treated as in rotation (Route 53's fail-open). A lookup's own TTL is not modeled: a user follows the new answer as soon as DNS changes it. With retries, a request refused by a dark region tries the next-nearest region once, paying the trip to the dark region and the connect failure on top.
- **A region outage** darkens every app server and load balancer in the busiest region (most app-server arrivals so far, the first offered region on a tie), from `atSec` to `untilSec` or the end of the run. Their requests fail as `region_down` at once (a refused connection, not a timeout).
- **Usage billing.** CDN requests ($1 per million) and S3 GETs ($0.40 per million) and storage ($0.023 per GB-month) are priced for a 30-day month at the run's average request rate, at list prices. Data transfer out is not billed: every design sends the same bytes to the same users. So a CDN costs more per request than the bucket, which is honest for request pricing and leaves the decision to latency and the GET limit. DNS is $1 a month plus $1 per target, doubled for 10-second checks.

### Services and request classes (Saga 2)

Saga 1 has one kind of app server: every request does the same CPU work. Saga 2 splits the product into **services** (`services.ts`), and its traffic into **request classes** that travel different paths through them. A level opts in by listing `workload.services`; a level without them is one implicit service (CPU `cpuMsPerRequest`, no calls) and one class, and runs through the engine exactly as before, drawing no extra randomness. A test runs Saga 1 designs both ways (as written, and rewritten with that one explicit service) and checks they agree.

**The workload.**

- A **service** is a named piece of the product ("feed", "search", "auth") with its own CPU per call (`cpuMs`) and the services it calls on every call (`calls`, in order, or all at once when `parallel`). A call can be `optional` (the page can be served without it), `async` (put on a queue instead of waited for), or made `count` times in a row. A service can fail a share of its calls on its own (`errorRate`, a flaky dependency), check tokens for its callers (`authorizer`), or answer from a key space a cache can hold (`cacheable`). The calls form a fixed dependency graph, the product's architecture; it can't loop.
- A **request class** is a share of the traffic (`share`), the path users see (`/search`) and the service that path enters at (`entry`). It may have its own p99 limit (`p99Ms`), or be **best effort** (`bestEffort`): nobody promised it anything, so it counts toward neither availability nor p99, though it uses CPU like any other request. Exports, crawlers and bots are best effort.
- New events: a **surge** multiplies one class's rate for a while (a bot, a partner's batch job), and a **service crash** takes down every instance running a service (a bug that crashes whatever runs that code). An instance failure may name the service whose busiest instance it hits.

**The design.**

- An app server group runs a **service**. In a level that allows a monolith (`workload.monolith`), one group may run several, and calls between them stay in-process: their CPU joins the same request on the same instance, with no hop and no second queue.
- An **API gateway** (`apiGateway`) is the one address the clients use, and sends each class to the entry (a load balancer or an app server) of the service its path enters at. Without one, the clients' single entry must run every entry service: a monolith. Per class it can **rate-limit** (requests over the limit a second are refused at once, `rate_limited`) and it can **check tokens** itself, so calls to an authorizer service are skipped. A flat $90 a month, 100,000 requests a second, 2 ms (deviation: Amazon API Gateway bills per request, about $1 a million; at this game's rates that would be most of every budget and teach nothing, so the game charges a flat fee like a self-run gateway).
- A **call to another service** is a line from the caller's app server to the callee's entry. Each app server has call settings for the services it calls: a **timeout** (give up after 50 to 1,000 ms; without one it waits as long as the callee takes), **retries** (0 to 3, each after a failed or timed-out attempt), a **retry budget** (retries at most 10% of calls, as gRPC and Finagle do), and **fallback** (serve the page without an optional call that failed). A **cache** beside a caller holds the answers of a cacheable service (look-aside, the ElastiCache model, keyed by the service's key space). An **async** call goes on a queue beside the caller; the queue's workers run the called service's work (2 vCPU each), within the level's deadline.

**The engine, each tick.**

1. **Flow down.** Each class's rate goes through DNS and the gateway (rate limits) to its entry, through load balancers as before, then down the call graph in topological order: each app server finishes what its station serves and makes its remote calls, each counted as an arrival at the callee. A call later in a sequence is made only if the ones before it succeeded (by the previous tick's outcomes); each retry is another arrival. The callee works on every arrival it doesn't time out on, including calls whose caller already gave up: retries after timeouts are work done twice.
2. **Stations.** An instance serving several kinds of call is one station: arrivals add up, and the mean service time is their mix. The M/M/c+D queue and its timeout are unchanged.
3. **In flight.** Each instance has 25 slots per vCPU for requests in flight (threads, connections). A request holds a slot while it runs and while it waits on other services. By Little's law the slots needed are Σ arrivals × holding time (from the previous tick's downstream times); beyond the limit, the excess is refused at once (`saturated`). That is how a slow downstream drags its callers: a page that never calls it still finds no slot.
4. **Outcomes, bottom up.** Every (entry, service) pair gets an outcome: the chance a call succeeds, what fails it (by node and reason), and its response time's mean and variance. A caller's timeout is judged against a two-moment fit of the callee's response time (a shifted exponential with the same mean and variance): the share that times out fails, or falls back. Sequential calls add their times; parallel ones take the longest. A request succeeds when every call it needs succeeds (independent, so the chances multiply), and each failure is booked once, to the first thing that failed it.
5. **Requests.** Each class's requests fail by its outcome, exactly, and best-effort classes are tallied apart. Probes walk the same graph, sampling each station's wait, each call (a timeout cuts it short; a retry samples again) and the slowest of parallel calls, for p99, overall and per class.

**What it doesn't model** (each a model simplification):

- A request holds an in-flight slot while it runs and while it waits on another service, not while it waits in a CPU queue or on the data tier.
- Attempts and calls fail independently: a retry is as likely to fail as the first try, given the callee's state.
- The two-moment fit is an approximation; probes sample the real chain, so latency is honest even where the fit is rough.
- A sequential call's chance of being made, and a retry's chance of being needed, use the previous tick's outcomes (100 ms of lag).
- One cacheable service per level, and its answers never go stale.
- A level with services has no data tier or payments: each service's data is inside its CPU cost.

### Workload model

The workload model is what keeps "add a cache" from fixing everything. Each level defines:

- the request rate over time (spikes are part of the scenario)
- the read/write mix
- the **key distribution**: a Zipf skew parameter and the keyspace size. This decides whether a cache helps.
- the static vs. dynamic content fraction (decides whether a CDN helps)
- client regions (for multi-region levels)

### Components (MVP set)

| Component | Key knobs | Honest behaviours to model |
|---|---|---|
| Load balancer | health-check interval, retry on failure | sends traffic to a dead node until the health check catches it |
| App server | size (vertical), count (horizontal) | each server holds DB connections, so many servers can exhaust the DB's connection limit |
| Cache | memory size, TTL, request coalescing, invalidate on write, replicated | hit rate = share of requests that hit the top-C keys (C = how many keys fit in memory). Starts cold, warms up, and a restart wipes it. Built: all knobs; 100k lookups/s at every size; a replica doubles the price |
| DB primary | size | separate read and write capacity, plus a connection limit. Built: size only, reads and writes share one machine (no connection limit yet) |
| Read replicas | size, count, read-your-writes window | serve reads only; replication lag grows with load |
| Shards | size, count (2–16), shard key | a hot key puts all its load on one shard. Built; each shard priced as a database |
| Queue + workers | max depth (queue size), worker count | fast response to the producer, but the backlog has a deadline. Built; $60/month per worker, 30 charges in flight each |
| Payment provider | none (placed so the player draws the call) | refuses calls over its rate limit; free. Built |
| CDN (CloudFront) | TTL (1 min, 1 h, 1 day, 1 week) | absorbs the static share at the edge with low latency; each area's edges warm on their own, and misses pay the trip to the origin bucket. Built; $1 per million requests |
| Blob storage (S3) | region | first byte 30 ms plus the trip; 5,500 GETs a second, the rest refused. Built; billed per GET and GB |
| DNS (Route 53) | health-check interval (10 or 30 s), retry in another region | sends each user to the nearest region in rotation; takes a dark region out after 3 failed checks. Built; $1 plus $1 per region a month, doubled for 10 s checks |

### Availability and cost

- **Availability is request-based** (the standard approach from Google's SRE practice): good requests / total requests over the scenario. A request is good if it succeeds and doesn't time out. Example: a 300-second scenario at 10k req/s is 3M requests. Five nines means **at most 30 failures**, which is a concrete and legible budget. Show it as an error-budget bar that drains during the run.
- **Grades:** 99.9% to pass, 99.99% for a star, 99.999% to master the level. Cost efficiency is a possible second axis.
- **Cost** is a monthly $ figure per instance, with real-ish prices. The budget on every level stops the player from simply overprovisioning everything.

### Consistency model

Consistency is taught through the same grading as everything else: **a wrong answer is a bad request**. A read that returns data the level's requirements consider stale fails with the reason `stale_read`. It counts against availability and appears in the postmortem like any other failure. A fast system that shows a user the wrong bank balance hasn't served them.

What the engine needs for this:

- **Read-after-write traffic.** The workload says what share of reads come from a user reading something they just wrote, and how soon after the write (an exponential gap with a level-defined mean). Other reads only care about bounded staleness, if the level sets a limit at all.
- **Replication lag that responds to load.** Replicas apply the primary's writes with a small base lag. The lag grows when a replica is busy or the write rate approaches what it can apply, and it grows without limit if replicas can't keep up. A read served by a replica is stale if the write it needs is newer than the current lag. The chance of that follows from the gap distribution, so it stays an exact fraction like every other failure.
- **Routing choices the player makes:** send reads to the primary, to replicas, or to replicas except for a user's reads within N seconds of their own write ("read-your-writes" pinning). Pinning sends extra load to the primary, which has to be sized for it.
- **Cache staleness.** A cache entry is stale between a write and its expiry (TTL) or invalidation. Invalidating on write keeps the cache correct at the cost of more misses; a long TTL keeps the hit rate high and serves stale data.
- **Delivery semantics.** Queues deliver at least once, so a consumer that crashes mid-task can process a message twice. A duplicate payment counts as a failure (`duplicate_effect`) unless the consumer is idempotent (it records an idempotency key and ignores repeats).

### Keeping the simulation honest

Every level ships with **reference solutions that must pass** and **anti-solutions that must fail** (e.g. "throw a cache at it", "just max out the instances"). These run as automated tests in CI. It's the single most important tool for a solo developer tuning content.

---

## 2. First levels

Grading is by outcome, so any design that meets the requirements passes. The reference solution only appears in the debrief.

Levels are listed here by id. Ids are permanent (saves key on them) and numbered in the order levels were written, so play order (`LEVELS`, and the page numbers players see) can differ: Everything Links, id 11, is played fourth, as page 4. Each chapter can end in a **capstone**, its launch day (`Chapter.capstoneId`, which must be the chapter's last level): a product in the story that combines the chapter's lessons, marked "launch day" on the map and on its page.

1. **Hello, Traffic** (vertical scaling, utilization)
   - Requirements: traffic climbs to 350 req/s, p99 < 75ms, $250/month.
   - Intended solution: one large server (44% busy). Each wrong size fails a different check: small overloads, medium is never overloaded but fails latency at about 88% utilization, and xlarge blows the budget. Introduces the latency curve.
2. **Scale Out** (horizontal scaling, load balancing)
   - Requirements: 5k req/s. The largest single instance can't handle it, or costs more than several smaller ones.
   - Intended solution: a load balancer plus N app servers.
3. **Pull the Plug** (redundancy)
   - Scenario: an app server dies at t=60s.
   - The trap: N+1 servers alone still fail. Even with a 5-second health check, a fifth of the traffic goes to the dead node for about 9 seconds: roughly 1% errors over the run, so 99.0% availability.
   - Intended solution: N+1 servers **plus retry-on-failure at the load balancer**. The debrief shows the arithmetic: health checks alone don't get you nines.
**Capstone, chapter 1: Everything Links** (id `11-everything-links`, page 4; a URL shortener on launch day)
   - Workload: 1k climbing to 3k req/s by 30 s, held for a 3-minute run; 5 ms of CPU each, then one database request: 95% redirects (reads), 5% new links (writes) over 20M links, Zipf 1. At some point the busiest app server crashes. p99 ≤ 40 ms, $1,300/month.
   - It introduces the database ("same 70% rule, different machine") before chapter 2 builds on it. No engine change.
   - Estimate (`databaseBusyAtPeak`, new): 2,850 reads + 150 writes × 2.5 = 3,225 read-equivalents, 64.5% of a medium database (5,000), 129% of a small.
   - The traps: a small database (overloaded: 79.9% available); no retries at the load balancer (95.6%); no spare app server (three large, fine until the crash, then p99 48.7 ms); a large database (32% busy, but $1,585).
   - Intended solutions, both mastered: six medium app servers (63% busy, 75% after the crash) behind an ALB with retries and a medium database, $1,045, p99 32 ms; or four large app servers, $1,285, p99 27 ms. The six-medium design is the cheapest reference, so it earns Right-sized, and N+1. Penny Pincher's line is $1,040, $5 under it, so that badge is out of reach here, on purpose: the budget leaves room for the four-large answer.
   - The debrief's interview tip: short codes from a base-62 counter versus random codes and collisions (not modeled).
4. **Read All About It** (caching)
   - Workload: 6k climbing to 20k req/s over the first minute, a breaking-news spike to 26k at 125–150 s; 95% reads over 2M articles of 100 KB, Zipf 1. p99 ≤ 50 ms, $1,400/month.
   - The biggest database the budget allows (large) does 10k reads/s, about half the reads.
   - Intended solution: an 8 GB cache (80,000 articles, about 79% of reads once warm, 76% over the run) with a 5-minute TTL in front of a large database. Anti-solutions: no cache (with a large or xlarge database), a 2 GB cache (69%, fails in the spike), a 10-second TTL.
5. **Cache Miss** (when caching doesn't help)
   - Workload: 6k climbing to 20k req/s, 96% reads, uniform keys over 100M profiles, so even the biggest cache hits about 1%. Staleness limit 1 s, $2,800/month.
   - Intended solution: a medium primary and three large read replicas (peak lag about 0.8 s). Anti-solutions: the biggest cache, the biggest database alone, two large replicas (they overload, the lag runs away and reads go stale). The debrief shows the player's cache hit rate.
6. **Bank Balance** (read-your-writes consistency)
   - Workload: a banking app, 12k req/s with a payday spike to 20k at 90–130 s, 95% reads. 20% of reads are users checking their balance after a transfer (mean gap 1.5 s). The primary alone can't serve every read. $2,400/month.
   - The traps: sending all reads to replicas shows users their old balance, which fails as stale reads. Sending all reads to the primary overloads it. Pinning with a window shorter than the lag passes at normal load, then fails when a traffic spike makes the lag grow.
   - Intended solution: replicas for reads, read-your-writes pinning with a window longer than the worst-case lag, and a primary sized for the pinned reads: a large primary and two large replicas pinning for 5 s (peak lag about 1.9 s). A 1-second window passes at normal load and fails on payday; a medium primary can't take the pinned reads.
7. **The Write Wall** (sharding)
   - Workload: a social app's writes, 12k climbing to 15k writes/s, no reads. Three shard keys to choose from: time posted (sequential), post ID (1B posts, Zipf 0.9) and user ID (50M users, Zipf 0.6). At 100–140 s a celebrity's post takes 25% of all writes. p99 ≤ 50 ms, $3,500/month.
   - Estimate: 15,000 writes ÷ 4,000 per large shard = 3.75 shards at full load.
   - The traps: the biggest database (xlarge, 8k writes/s) runs at 188%; replicas don't take writes; sharding by time posted sends every write to the newest shard (375%); sharding by post ID is even until the celebrity posts, then one shard runs at 153% for 40 seconds.
   - Intended solution: shard by user ID: five large shards ($3,385 with the app tier) or ten medium ones. Deviation: the hot key is part of the main grade rather than a separate star objective, so the naive key is an anti-solution.
8. **Thundering Herd** (cache stampede)
   - Workload: 4k climbing to 30k req/s, 99% reads over 1M keys (Zipf 1.1); the busiest cache restarts at t=90s. A small cache with a 5-minute TTL catches nearly every read while warm. $2,000/month.
   - Estimate: at 1:30 every read misses: 29,700 reads a second on a large database that does 10,000, 2.97 times its capacity (with the writes, about 305% busy).
   - The traps: a medium database sized for the warm cache (609% at the restart); a large database alone (refills queue behind the misses, so popular keys keep missing and about 12,600 requests time out); coalescing in front of a medium database (times out for about ten seconds); no cache and the biggest database.
   - Intended solutions, all mastered: coalescing misses in front of a large database; a replicated cache in front of a medium one; an xlarge database that absorbs the burst.
9. **Stale Prices** (cache invalidation)
   - Workload: a store catalogue, 6k climbing to 24k req/s, 99.8% reads over 1M products (Zipf 1); prices change 48 times a second. A price may be at most 5 seconds old. $900/month.
   - Estimate: the cache hit rate a medium database needs: 79.6%.
   - The traps: a 60-second TTL hits 83% and serves stale prices to a third of requests; a 5-second TTL hits 67% and overloads the medium database (162%); a 5-second TTL on a large database breaks the budget.
   - Intended solution: invalidate on write with a 5-minute TTL, a small cache and a medium database ($835). A 5-second TTL option was added to the TTL choices for this level's trap.
10. **Flash Sale** (async processing with queues)
    - Scenario: 1k orders/s, then 10k/s for 30 s from t=60s. The payment provider takes 2,500 charges a second at 300 ms each. p99 ≤ 200 ms, every order charged within 2 minutes, $2,100/month.
    - Estimate: 300,000 sale orders must all be charged within 150 s of the sale starting: 2,000 a second.
    - The traps: charging synchronously (300 ms per request, and three charges in four refused during the sale); 10 workers (1,000 a second, so orders miss the deadline from about t=190s); a 100,000-message queue (full twelve seconds into the sale); 30 workers (the provider caps them at 2,500, and the unused five break the budget).
    - Intended solution: a large queue and 22 workers ($1,945). Deviations: the deadline is 2 minutes, not 5 (a 30-second spike never threatens a 5-minute one), and the provider is a component the player places, so the synchronous call is something they draw.
### Chapter 4: Worldwide (built)

Everything Tube, a video site, goes worldwide. Chapters 1 to 3 scaled one region; every lesson here is about **distance**, which no machine fixes: a round trip from Singapore to Virginia takes about 220 ms however many servers wait at the end of it. Each concept level teaches one idea, each has a constraint that more or bigger machines can't meet, and the capstone puts them together. The levels follow the order a real video site meets them: first the media, then the pages, then losing a region.

12. **Around the World** (CDNs and edge caching; Everything Tube · the trailer)
    - Why: the first thing a global product hits is that its files are far from most of its users. Media is static, so it can be copied near them. The lesson is the CDN, and the idea that decides whether it works: the hit rate, from how popular the objects are and how long each edge keeps them.
    - Media only: users in North America, Europe and Asia fetch the trailer's video segments and thumbnails from an S3 bucket in us-east-1. p99 is on time to first byte.
    - Machines can't fix it: S3 straight from Singapore is a 240 ms round trip, over the limit. A CDN edge answers in about 10 ms, but only on a hit: a miss still travels to the origin, so the far users' edges must hit nearly every time.
    - S3 gets its first job here, as the CDN's origin: first byte, its GET limit, and billing by use.
    - Built: 1,500 climbing to 4,000 req/s, all media: 2,000 video segments (Zipf 0.8, 2 MB each), users 45% North America, 35% Europe, 20% Asia, one region offered (us-east-1). p99 ≤ 100 ms, $12,000. A direct GET is 50 ms from North America, 125 ms from Europe, 270 ms from Asia; a hit is 11 ms anywhere. Napkin: the far users are 55% of requests, so 1% ÷ 55% may miss: a 98.2% edge hit rate.
    - Passes: a CDN with a 1-hour or a 1-day TTL (both mastered, about $10,008). Fails: the bucket straight to users (latency, p99 270 ms, $4,003); a CDN with a 60-second TTL (latency, p99 126 ms: the edges forget the long tail).
13. **Closer to Home** (multi-region and latency-based routing; Everything Tube · the home feed)
    - Why: a CDN can't cache what's different for every user. Dynamic requests have to be served by servers, and the only way to make them fast far away is to run servers there.
    - CPU-only requests (the Getting Online model), from three areas with different shares. p99 on the full request.
    - Machines can't fix it: any number of servers in us-east-1 leaves Asia 240 ms away. The fix is app servers in each region behind Route 53's latency-based routing, each region sized for its own area's share (the napkin: vCPUs in the busiest region).
    - Built: 4,000 climbing to 10,000 req/s, 10 ms of CPU, users 50% / 30% / 20%, all three regions offered. p99 ≤ 80 ms, $4,800. Napkin: 10,000 × 50% × 10 ms = 50 vCPUs in us-east-1.
    - Passes: DNS in front of a load balancer and app servers in each region, 4 / 3 / 2 xlarge ($4,399, p99 69 ms) or 8 / 5 / 4 large ($4,159). Fails: one big region (latency: Asia 287 ms); two regions (latency: Asia 236 ms); three equal regions of 3 xlarge (North America's 104% busy).
14. **Lights Out** (regional failover; Everything Tube · launch week)
    - Why: once you're in two regions, a whole region becoming unreachable is a failure you can survive. Page 3's lesson one level up: a spare region, and retries to cover the gap until health checks notice.
    - CPU-only, two areas. At some point the busiest region goes dark.
    - Machines can't fix it: a region with any number of servers goes dark all at once. Traps: one region; two regions sized for their own share (the survivor overloads); two spare-sized regions without retries (DNS health checks take 30 seconds to notice, and the dead region's share fails meanwhile).
    - Built: 3,000 climbing to 8,000 req/s, 10 ms of CPU, users 55% North America and 45% Europe, both regions offered; us-east-1 goes dark at 63 s for the rest of the run. p99 ≤ 200 ms, $6,000. Napkin: 80 vCPUs at the peak, all of which the survivor carries.
    - Passes: DNS with retries, 4 xlarge in us-east-1 and 6 in eu-west-1 ($4,853, p99 153 ms); 6 + 6 with 10-second checks ($5,815). Fails: one region of 7 xlarge (availability 33%); 4 + 3 with no room to spare (Europe 167% busy after the outage); room to spare without retries (72.7%: 30-second checks need up to 90 s to notice).
15. **Everything Tube** (capstone, launch day)
    - Media through a CDN from an S3 origin, plus the watch page served from several regions behind latency-based routing, and a region outage. Combines the three concepts, with a budget that leaves no room for doing it the expensive way.
    - Built: 6,000 climbing to 14,400 req/s, half of them video (3,000 segments), the rest 10 ms of CPU; users 45% / 35% / 20%; the busiest region (us-east-1) goes dark at 72 s. p99 ≤ 200 ms, $25,000. Napkin: Europe carries its own 35% plus North America's 45% of the page requests after the outage: 14,400 × 50% × 80% × 10 ms = 57.6 vCPUs.
    - Passes: a CDN with a 1-hour TTL, DNS with retries, 3 / 5 / 2 xlarge ($23,090); a 1-day TTL with 10-second checks and 6 / 9 / 3 large ($22,611). Fails: no CDN (7,200 GETs a second against the bucket's 5,500: throttled, and slow far away); us-east-1 and ap-southeast-1 only (Europe 325 ms after the outage); 3 / 2 / 2 with no room in Europe (180% busy after the outage); everything but retries (10% lost before DNS notices).

**What the engine gains, and only what these levels use:**

- **Regions.** The catalog gets a small world: three AWS regions (us-east-1, eu-west-1, ap-southeast-1) and the round trips between them. A level says where its users are (a share near each region) and which regions it offers. App servers, load balancers and buckets sit in a region; a request pays the round trip from its user's area to wherever it is served.
- **Route 53 (`dns`).** Latency-based routing: each area's requests go to the nearest healthy region. Health checks (every 10 or 30 seconds, 3 failures in a row) take a dark region out; "retry another region" sends a refused request on to the next-nearest one.
- **A region outage event** (`regionOutage`): the busiest region's servers and load balancers go dark. S3 rides it out (it is designed across zones; a level that takes storage down with its region would need a second bucket and origin failover).
- **Media** (`workload.media`): a share of requests that fetch static objects (count, size, popularity), instead of the app tier's CPU work. A level is media, dynamic, or both. This is the static/dynamic split the workload model always planned, not general request classes: those wait for Reviews and Tickets.
- **CloudFront (`cdn`).** An edge cache in every area, each holding the most popular objects that fit and keeping them for the TTL; its hit rate comes from the same cache model as ElastiCache, per area. Misses go to the origin bucket.
- **S3 (`blobStorage`), modeled.** Time to first byte, a GET limit that refuses the excess (`throttled`), and billing by use. Every object sits under one fixed key prefix, so the limit is one prefix's 5,500 GETs a second; spreading keys over prefixes is not a choice the game offers.
- **Usage billing.** CloudFront and S3 are billed for a 30-day month at the run's average rate, at list prices. Data transfer out isn't billed: every design sends the same bytes to the same users, so it never decides anything here.

**Left for later**, each with its reason:

- **Double Charge** (at-least-once delivery and idempotency) is a Hypergrowth postmortem, not a Worldwide lesson; it needs worker crashes and redelivery in the queue model.
- **Everything Links Worldwide** (a network partition, and the CAP choice for writes) needs data replicated across regions. Chapter 4's regional levels have no data tier on purpose: a database in one region behind servers in three would teach the cross-region round trip on every query, a second concept per level.

Later levels: a news feed (fan-out on write vs. fan-out on read), and chat (long-lived connections). Retry storms and a rate limiter are Saga 2's pages 23 and 25.

### Saga 2: Everything Labs breaks up (built, experimental)

Saga 1 scaled one program. Saga 2 is what happens when the program becomes many: Chad reads a blog post and splits Everything Labs into services, then the services start depending on each other, then other people's code calls them. Every page runs on the services engine (section 1, "Services and request classes"), and every lesson is about **calls**: where to draw a line between services, what a slow or flaky dependency does to its callers, and how to guard each kind of request. The saga opens when Everything Tube (page 15) is passed, or with `?unlock=all`; its chapters' nine bars count Saga 2's nines only (0, 13 and 31).

Experimental: all 13 pages calibrate (`pnpm sim levels`), have a reference solution and an anti-solution per trap, full story copy and hints, and pass the word budgets, but no player has played them. The rating is how sure I am that a page teaches its idea well, not how polished it is: **Strong** (counter-intuitive, real, and the sim makes the cause visible), **Good** (sound and clear, a little expected), **Fair** (works, but the lesson is thin, repeats an earlier page, or leans on a toggle).

**Chapter 5: Breaking Up** (Everything App). Where to draw the lines.

| # | Page | Concept | The trap, and what passes | Rating |
|---|---|---|---|---|
| 16 | The Monolith | Blast radius; the API gateway | A bug crashes whatever runs the export code. One program on three servers fails (31% availability); the gateway with exports on their own server passes ($715). | **Good.** The clearest reason to split there is. It needs the gateway on its first page, so the index card does real work. |
| 17 | Many Doors | Per-service sizing | Three services with 5, 40 and 100 ms of CPU. Two large each overloads thumbnails; the biggest machines for every team break the budget; each sized for its own share × CPU passes ($2,300). | **Fair.** Page 2's arithmetic three times. Its value is the habit of counting per service, which every later page needs. |
| 18 | Chatty Services | The cost of a network hop | Feed calls prices 20 times a page. Every service apart misses the 70 ms p99 (84 ms) whatever the size; feed and prices in one program passes ($1,195). | **Good.** The counter-lesson to page 16: not every line pays. It depends on the per-hop cost being visible in the numbers box, and it is. |
| 19 | Everything App (capstone) | Lines that buy something | The export bug, ten price calls a page and search's own load together: one program fails availability, every service apart fails latency; exports apart and pages with prices passes ($1,700, or $1,615 with search sharing). | **Good.** A real judgment call with two good answers. |

**Chapter 6: Dependencies** (Everything Feed). What a dependency does to its callers.

| # | Page | Concept | The trap, and what passes | Rating |
|---|---|---|---|---|
| 20 | Slow Lane | Call timeouts and fallbacks; in-flight slots | Recommendations slow to a second in a burst. Waiting for them, the feed runs out of slots with idle CPU (83%); a timeout without a fallback fails the page (60%); servers for the burst break the budget. A 100 or 50 ms timeout with fallback passes. | **Strong.** Slot exhaustion with idle CPU is the surprise of real outages, and the inspector shows it. |
| 21 | Single Sign-On | A dependency on every path | Every request calls auth, and auth crashes. One auth server fails everything (31%); a spare breaks the budget; token checks at the gateway pass ($810). | **Fair.** True and interview-relevant, but the only pass is one toggle, and the spare fails on budget alone, which is a little set up. |
| 22 | Fan-Out | Tail amplification | Home waits on five calls at once, each slow 1 time in 100. Waiting for all misses the p99 (93 ms), and bigger servers barely move it; a 50 ms timeout with fallback passes. | **Good.** "The tail at scale" in one page. Hedged requests, the other real answer, aren't modeled. One reference solution. |
| 23 | Retry Storm | Retries, timeouts and retry budgets | Posts fails 1 call in 200. No retries fails (99.5%); three retries at 50 ms cut off ordinary slow calls and bury posts (6.5%); a 250 ms timeout with budgeted retries masters it, one retry with no timeout stars. | **Strong** concept, **Good** page: the collapse is dramatic and right, but the sim's storm is coarse (100 ms of lag, no backoff or jitter to set). |
| 24 | Everything Feed (capstone) | Every dependency at once | Auth crashes, posts is flaky, recommendations slow down: no timeout, 50 ms for everything, no retries and one auth server each fail; tokens at the gateway, two budgeted retries and a 100 ms timeout with fallback pass ($2,565). | **Fair.** It works, but it reads as a checklist of the chapter's toggles more than a design. |

**Chapter 7: Platform** (Everything API). A guard for each kind of request.

| # | Page | Concept | The trap, and what passes | Rating |
|---|---|---|---|---|
| 25 | Rate Limited | Rate limits per class at the gateway; best effort | A partner's bots surge to ten times their traffic and share search with users. No limit buries search (94%); servers for the surge break the budget; capping bots at 250 or 100 a second passes ($1,075). | **Good.** Simple and real; "best effort" is a useful new word. |
| 26 | Hot Profiles | Caching a service's answers | Each page asks profiles five times. No cache saturates the feed (19%); servers instead break the budget; a cache with a five-minute or an hour's TTL passes. | **Good.** Saga 1's cache, one level up. Honest caveat: the traffic ramps over the first minute so the cache can warm up; from a cold start at full rate even the right design saturates. |
| 27 | Background Jobs | Async calls and workers to a deadline | Uploads triple for a minute; each 500 ms transcode goes on a queue. Workers for the average miss the 2-minute deadline; workers for the peak break the budget; 16 or 20 pass. | **Fair.** Flash Sale's lesson again, now as an async call. Worth keeping for the capstone; the weakest page on its own. |
| 28 | Everything API (capstone) | A guard per class | Feeds with profile lookups, searches, uploads and surging bots: no rate limit, no cache and too few workers each fail; a rate limit, a cache and six workers pass ($1,785). | **Fair.** Coherent, but one reference solution and three independent traps rather than a trade-off between them. |

**What I'd change after playtests:** fold page 27 into page 28 if the saga feels long; give 21 and 28 a second passing design (a cheaper spare auth with a 30-second token cache; a smaller cache with more profile servers) so they are trade-offs, not toggles; and add backoff with jitter to page 23 once the engine samples retries per request.


---

## 3. UX

### Title page (built)

The game opens on the notebook's cover, a glance at the world before the first page (`TitlePage` in the theme contract; screen `screens/TitleScreen.tsx`).

- **What it shows.** A kraft cover with a paper label: the sticky-grade logo, large, and "Five Nines"; under it "An engineer's notebook on scale". Printed on the board, a poster credit: "Starring" small, "Everything Labs" large. Chad Visionary with one line, "Five nines. No idea what it means. Hoodies are ordered.", with Ms. Tally, Erasmus and Smudge doodled small beside him. About 25 words beyond the title (26 or 27 with the buttons, budget 28).
- **One way on.** A new player gets "Start your first day", which opens page 1; its chapter's all-hands opens first by itself, as it would from the contents, so there is one way into the story. Anyone who has begun (graded a run or seen an all-hands: `hasStarted` in `screens/campaign.ts`) gets "Continue as <their title>", to the contents. The button has the focus as the page opens, so Enter takes it. A "Contents" link is always beside it, and the sound toggle sits at the top of the page.
- **Routes.** The root (no hash or `#/`) is the title page, and the contents moved to `#/contents`. Deep links (`#/level/…`, `#/all-hands/…`) go straight to their screen, and `?unlock=all` still works. The contents page's wordmark leads back to the cover; the level screen's top-bar logo still leads to the contents. No save fields: whether the player has begun is read from the save as it is.
- **Motion.** The cover settles in and the bubble pops in, in under half a second, and neither waits for the other or holds up Enter. Both are off under `prefers-reduced-motion`.
- **Narrow screens.** The cover's single column may shrink below its content; under 640px the elastic band and the side doodles drop, and under 400px the founder stands above his bubble. Checked at 320, 375 and 606px with no sideways scroll.

### Contents page (built)

`#/contents` (`screens/LevelSelect.tsx`) is one notebook page, and everything on it sits on that page at any width.

- **One page, no scrolling.** On a desktop or laptop (at least 1200 × 700) the whole page fits the window: two columns fill its height, the wordmark (with the tagline, sound toggle and the nines lede) over the map on the left, the staff ID over the selected page's card on the right. The map scales to fit its area both ways at its own proportions (a size container, `min(100cqw, 100cqh × 880/760)`), so every chapter and the finale are always in view; at 1280 × 720 it is 671px across, above the 640px its 12px labels need. The card shows what the page is, its record and requirements, and its Play button pinned to the foot; its notes (what's happening, the briefing cutscene's situation line; Smudge's tease; Ms. Tally's line) take whatever room is left and scroll within it only if that's short. With the compact staff ID they fit without scrolling for every page at every size measured; on a laptop-height window (up to 820 tall) the cast draw smaller, named, their titles left to screen readers, and Ms. Tally's line steps aside, since it only repeats the cost requirement above it. The badge list opens over the card rather than pushing it down. Narrower or shorter windows stack the same pieces in one scrolling column (wordmark, ID, map, card; two columns from 1200 wide). Measured in same-origin frames, with the owner's save and with `?unlock=all` (and, after the staff ID went compact, with each page selected as the next to play): no page scroll at 1280 × 720, 1366 × 768, 1440 × 900, 1536 × 864, 1568 × 860, 1568 × 980 and 1920 × 1080, with the finale and the Play button in view and nothing overlapping; at 390, 320, 768 and 1024 wide it scrolls down but never sideways.
- **The page.** The scrolling window (`.contents`) holds the page (`.contents__page`), at least as tall as the window. The red margin rule is drawn on the page, so it runs its full height however far a small screen scrolls; it used to be drawn on the window and stopped at the first screen, leaving what was below (the badges) off the page. On a phone the margin narrows. The map alone may scroll sideways, inside its own frame, below 640px.
- **Selecting, not entering.** The map's stops are a list to pick from (`role="listbox"`), not links. A click selects any page, passed, current or locked, and the card shows it: title, product and launch-day mark, concept, nines and best grade, badges first earned there, the requirements, and, for a locked page, who says what opens it. The card's button enters: "Play page N", or "Replay page N" once it has a grade. A locked page offers "Show page N first", which selects the page that opens it (or, behind a chapter's nines, a replay for more nines). Enter or a double-click on a stop enters an open page directly. On load the next page to play is selected (once all are passed, the earliest with nines still waiting). Keys: one stop is in the tab order, the selected one; the arrows step through the pages in play order, Home and End jump to the ends, and Tab moves on to the card. Selection lives in the screen, not the address: `#/contents` stays the one route.
- **Selected and next, on the map.** Two marks in different languages, so one stop can wear both without stacking rings. The selected page gets one highlighter swash behind its stop and title, swiped on left to right (no animation with reduced motion), as if the player had highlighted the line they are reading. The next page to play gets a short red bookmark ribbon tucked under the stop's edge and lettered "next" (its label says "You are here"; a locked next page wears it too). The ribbon goes on the stop's left edge at its middle, the one place clear of every other mark (grade and padlock above right, the peek note above left, "launch day" above, title and nines below), except where a neighbour's title or grade would meet it: those slots name their side and height in `mapLayout.ts` (pages 6 and 15 on the right, page 14 a little higher; in Saga 2, pages 17, 19, 27 and 28 on the right, with the finale moved up and right to leave page 28 room). Measured by bounding boxes in same-origin frames at 1280 × 720, 1440 × 900 and 1568 × 980, with each page as the next to play, unmarked and with a failed grade and a peek: the ribbon meets no chapter label, all-hands link, title, nines row, grade, peek note, padlock, "launch day" or other stop. The keyboard's focus is the only ring, dashed blue pen; `aria-selected` and the stop's label carry both states for screen readers.
- **The staff ID** (`ProfileCard` in the theme contract; copy in `story.ts`, `PROFILE_CARD`). A slim Everything Labs ID clipped to the top of the right-hand column, so the selected page's card below gets the room: a small photo, the rank in hand lettering with a small "Approved by Chad" stamp (his one appearance) beside its label, and only the next title up ("→ next: 10x Engineer"); what earns it as a line that selects its page on the map ("Pass Everything Links", the rest of the sentence read out), with a progress bar of the chapter's pages passed; and a footer with the nines (and the next chapter they open) and two buttons. "Career ladder" opens a panel over the column below the card with every rung (earned ticked, the rank in highlighter and marked "your rank", the rest in pencil) and what earns each ("Pass Bank Balance (page 7)"); "0 / 5 badges" opens the badge list, with how to earn each. The screen owns the panel's behaviour: its heading takes the focus, Esc or a click anywhere outside closes it (`useEscape`, `useBackdropClose`), and the focus goes back to the button that opened it; the buttons say whether their panel is open (`aria-expanded`). Everything is derived from the save as it is (`career` in `screens/campaign.ts`, over `progression/promotion.ts`, which also names each rung's page): no new save fields. About 36 words (budget 40), and at most 42 more with the ladder open (`test/word-budget.test.ts`).

### Sagas (built)

The campaign is two **sagas**, each a page of the contents map (`SAGAS` in `packages/sim/src/chapters.ts`; geometry in `SAGA_MAPS`, `theme/notebook/mapLayout.ts`). Saga 1 is chapters 1 to 4, Saga 2 chapters 5 to 7.

- **One saga a page.** The map draws only the selected page's saga: its chapters (numbered across the campaign, so Saga 2 opens on chapter 5) and its levels (numbered across the campaign too). The arrow keys step within the page. The bottom-right corner curls up to turn forward ("Turn the page to Saga 2"), and on a later saga the bottom-left corner turns back ("to Saga 1"); Erasmus's welcome, which sits in that corner on Saga 1, shows on Saga 1's page only. A click or Enter turns it, and selects the next page to play there.
- **Locked.** Until Everything Tube is passed, the corner shows a padlock and "pass Everything Tube to turn the page", and is `aria-disabled`. A saga opens when its `unlockedBy` level is passed, with `?unlock=all`, or once any of its levels has a grade (so an old save never loses a page).
- **Nines.** The ID card shows the overall nines and, with more than one saga, the selected saga's ("· Saga 2: 12 / 65"). A chapter's bar counts nines from its own saga, so Saga 2's thresholds (13, then 31) are reachable on Saga 2's pages alone, and Saga 1's never change.
- **The ladder.** The ID card shows the current saga's ladder, starting from the title the player brings into it: Synergy Intern to Engineer in Saga 1, then Engineer, Senior, Staff and Principal Engineer in Saga 2 (proposed, `docs/story/everything-labs.md`). That keeps the card inside its 55-word budget.
- **Fits.** The page turn sits inside the map's 880 × 760 viewBox, so the no-scroll layout above holds at every measured size.

### Play first (built for chapter 1)

Players should reach the canvas and press Run within seconds, and learn each idea where it bites: after a failed run, on the canvas, in the debrief and in the field guide, not in a wall of briefing prose.

- **The flow.** Title page ("Start your first day", Enter takes it) → all-hands (one panel, Enter or Esc skips it) → the level's briefing cutscene (a few clicks, Esc skips it) → the editor, where the sidebar's goal line now makes sense at a glance → build and Run → a failed run's result opens on the mentor's callout → a pass shows how the design compares with the other designs that pass. On a chapter's first level the all-hands flows straight into the cutscene, with no flash of the editor between. Napkin math is opt-in, never a gate.
- **The all-hands** is one panel: the founder's doodle, Doug's stamp, two or three speech bubbles, and a big "Let's go" that names where it leads. Later chapters' stage directions and margin notes sit small among the bubbles.
- **The briefing cutscene (built).** As a level opens for the first time, a full page of the notebook over the level plays its briefing one beat at a time, the cast doodles speaking (`Briefing` in the theme contract; `screens/BriefingScreen.tsx` steps through it, `screens/briefing.ts` picks the beats). The beats, in order:
  1. **The big idea**: Chad's hype (his memo line; he never states a number).
  2. **What's happening**: the product and the story so far, with a coworker's sticky note where there is one.
  3. **The problem**: why the current setup won't hold, over the level's traffic sparkline and its events (named, never timed), with Smudge's warning when something strikes during the run.
  4. **New tool**: one beat per component kind the page introduces, the kind's `ComponentIntro` card (what it is, the wiring diagram, how to use it, the gotcha). This replaced the separate popup. The kinds are the page's own new kinds from the introduction schedule (so a replay still shows them) plus any kind on its palette the player hasn't met (catch-up after `?unlock=all`); each is recorded as met as its beat shows (`briefingIntroductions` in `guide/intro.ts`).
  5. **The numbers**: Erasmus's translation, worded from `levelNumbers`, with the work per request and the data drawn.
  6. **The goal**: the goal line, every requirement as a hand-drawn checklist worded from the numbers, and Ms. Tally on the budget, with "Start building".

  Next and Back, a row of progress dots, → Enter or Space for the next beat, ← for the one before, a click anywhere on the stage, and Esc (or "Skip to the editor") straight to the editor. Each beat has a real heading that takes the focus as it shows (unless the player is on Next or Back), a polite live region says "3 of 6", the page behind is `inert`, and each beat settles in with a small entrance, off under `prefers-reduced-motion`. A level with no copy in `briefings.ts` (chapter 4's, until it gets some) still plays: the hype, the problem drawn, its tools, the numbers and the goal from its memo; a level with no memo at all plays just the problem and the goal.
- **When it plays.** On the player's first visit to a level only, right after the all-hands if one shows; deep links and `?unlock=all` count as visits too. Save version 6 records the levels briefed (`seenBriefings`), as it shows; a level with any grade counts as briefed, and version 5 saves are migrated that way, so returning players aren't flooded. "Replay briefing" in the sidebar (while building; not during a run), on the grade card, and on the contents page's card (`#/level/<id>/briefing`, once briefed) plays it again.
- **The briefing sidebar (built)** is the player's reference while designing, readable at a glance: the title and product, the goal line, then the numbers drawn (`NumbersCard`): a sparkline of the level's traffic with its start and peak rates, chips for the work per request (CPU, the read share, the provider's limit and its time per charge), the data where it matters (the keys and how popular, an item's size, the reads of one's own writes, every shard key on offer), the users and media where a level has them (each area's share of the users and its round trip to the home region, the regions on offer, and the media objects: how many, how popular, how big; the CPU chip reads "per page" beside the media share, and "users on 3 continents" joins the chips), an icon per event ("a region goes dark" among them), named never timed, a badge per requirement (p99, availability, budget, plus staleness, own writes and charging), and the run's length and timeout. Under it, the opt-in napkin challenge, "Show the napkin working" once answered, and "Replay briefing". The story (the founder, Erasmus's line, the sticky notes, the plain briefing, the troublemaker's tease) lives only in the cutscene; component specs live on the component bar's card, the inspector and the field guide.
- **The napkin challenge** is a button on the briefing card, "Estimate first for a bonus", which becomes "Napkin bonus earned" once it is. Closing the step unanswered (Esc, "Not now", or a click outside the card, as with the hints and the field guide) records nothing; "Skip" still shows the working. The bonus and the Napkin Wizard badge work as before.
- **On the canvas.** Each node's small dial says a word once it passes a line: "busy" from 70%, "too busy" from 85%, "overloaded" past 100% (`ZONE_SHORT_WORDS`; a queue says "building", "near limit", "over limit"). While building it reads the expected peak; during playback it reads the node's busiest machine that second. When the troublemaker strikes, a one-line note is pinned above the node it struck for 12 simulated seconds ("Smudge unplugged instance 2"; `recentStrikes` in `theme/situations.ts`). It sits above the node, clear of the handles on its sides.
- **The callout.** A failed run's result opens with one line from the mentor, worded by `mentorCallout` from the run's `FailureStory`: the node or the requirement that failed, with the run's own numbers ("app was 175% busy, over capacity. Requests queued until they timed out."). The root-cause node stays circled on the canvas behind the grade card. The four-rung hint ladder follows for those who want more.
- **The trade-off line.** After a pass, and only then, so it never spoils: the player's design in a few words with its cost, and every reference solution that chooses differently ("Your design: 6 medium servers (1 spare), load balancer + retries, medium database, $1,045/mo (the reference design). Also passes: 4 large servers (1 spare), …, $1,285/mo"). `designComparison` in `theme/situations.ts` boils each design down to its choices (parts, sizes, counts, cache and replica options, a load balancer and its retries, and in a level with a crash whether the app servers still keep up after losing one, from `peakLoad`); the theme words them.
- **Where the explanations went.** The concepts the old briefings explained now live in the callout (what failed and why), the debrief (three short bullets), and the field guide, which gained two concepts: *Scaling up and out* (from page 2) and *A spare server (N+1)* (from page 3).

### Word budgets (enforced by `test/word-budget.test.ts`)

| Text | Budget | Chapter 1 now | Chapter 4 now |
|---|---|---|---|
| The founder's line (the cutscene's first beat), every level | ≤ 20 words | 11 to 19 | 13 to 15 |
| The goal line (the sidebar and the cutscene's last beat), every level | ≤ 20 words | 10 to 16 | 9 to 15 |
| A cutscene beat's words (narration, sticky note, the cast's lines; the numbers and requirements drawn from data, and a tool beat's card, not counted), every level | ≤ 30 words | 11 to 30 | 13 to 30 |
| The briefing sidebar beside the numbers drawn (rendered: goal, napkin challenge, "Replay briefing") | ≤ 30 words | under 30 | under 30 |
| All-hands bubbles (chapters 1 and 4) | ≤ 45 words in all | 40 (was 102 words of scene) | 40 |
| The failure callout, on every known wrong answer (chapters 1 and 4) | ≤ 25 words | 10 to 21 | 12 to 21 |
| The debrief (chapters 1 and 4) | ≤ 3 bullets of ≤ 30 words | 3 bullets, 21 to 30 words (was 3 to 5 paragraphs of up to 71) | 3 bullets, 20 to 30 words |
| The title page, beyond "Five Nines" (rendered, buttons included, the sound toggle not) | ≤ 28 words | 26 or 27, by the player's title | — |
| The staff ID on the contents page (rendered, the panels behind its buttons closed) | ≤ 40 words | 25 to 36, by rank | — |
| The career ladder's panel, beyond the closed card | ≤ 42 words | 38 | — |
| A component's introduction card: what it is, how to use it, the rule of thumb (the diagram's labels not counted) | ≤ 60 words; ≤ 75 on the card with its name, labels and Erasmus | 41 to 54 | 52 to 59 (S3, CloudFront, Route 53) |
| The canvas hint (page 1's connect) | ≤ 15 words | 12 | — |

Plain American English, short and concrete; only the founder is funny. Every chapter now has goal lines and cutscene copy; Erasmus's translations are one line in chapters 1 and 4 and at most 30 words elsewhere.

### Build

- Node-graph canvas with the component bar floating over it, and a side panel that shows one thing at a time.
- **The component bar (built).** The level's palette as icons on a strip of paper taped across the top of the canvas (`editor/ComponentToolbar.tsx`), like Excalidraw's tools, each with its real-world name under it in a word (`short` in `names.ts`: EC2, ALB, Cache, RDS, Replicas, Shards, SQS, Stripe, and chapter 4's S3, CDN and DNS), so the bar stays narrow; the picked highlight covers icon and name together. Hovering an icon shows the full name, the concept and the price. Clicking one picks it up: the icon is highlighted, the pointer turns to a cross-hair, and the next click on empty canvas places it there (nudged to the nearest free spot). Clicking it again or Esc puts it down. Icons also drag onto the canvas. It is a `role="toolbar"`, one stop in the tab order, moved along with the arrow keys, Home and End; no single-key shortcuts yet. The first view fits the design below the band the bar covers (`leftAnchoredViewport`'s `insetTop`, measured from the bar itself), so it never starts out over the clients or a line. A design replaced wholesale (a solution loaded, "Switch back to my design", a reset) is framed the same way, so a three-region solution never opens running under the side panel (`designReplaced` in `screens/levelMode.ts` keys the editor). It shows only while building: a run and the results replace the editor.
- **The side panel (built).** One thing at a time, in this order: the card of the kind picked on the bar (its introduction card, its price, its sizes with capacity and price, an "Add to canvas" button that places it in the flow without a pointer, and the field guide link); else the selected node's settings or the selected line; else the design checks, what's wrong or that it's ready. Picking a kind clears the selection, and selecting something puts the kind down. While it shows a card or a selection, a "Checks: 2 errors" link above the foot returns to the checks. Run is pinned at the foot, always visible without scrolling, with the reason it's blocked.
- **Teaching the first page.** There is no "How to build" list, and placing needs no hint: the component bar both drags and clicks, and either is what a player tries first. Drawing a line from a handle isn't discoverable the same way, so on page 1 only, once something is placed but nothing is connected, a sticky note under the bar says to drag from the clients' right edge to the component's left edge (`showsConnectHint` in `editor/hint.ts`). It goes once the design has a line. The checks then say what's left, and Run is in view.
- **Drawing a line (built).** While a connection is dragged from either handle (right: this node calls another; left: drawn backwards, another calls this one), every other node says whether it would take it: a green frame and a ✓ where the drop would connect, a dotted red frame and a ✕ where it would be refused, and on hover (or when the line's end reaches its handle) a one-line note under the node with the reason, in the design checks' own words ("cache-1 can't send traffic on. On a cache miss, the app server reads the database itself…", "Already connected: app-1 sends traffic to db-1."). The node it starts from stays as it is; the clients, which take no incoming line, fade back. The marks clear as the drag ends, dropped or cancelled. One rule decides both the marks and the drop: `checkConnection` in `sim/connections.ts`, which the editor hands the canvas (`DesignCanvas`'s `connectionRule`) and which `isValidConnection` and `classifyTargets` (`canvas/connecting.ts`) both ask; `validateDesign` reports its kind rules through the same function, and a test checks the two agree for every pair of kinds on every level. The rule depends on the level: app servers call data stores in a level with data and the queue or provider in one with payments; the clients send dynamic requests to an app server, a load balancer or DNS (none in a media-only level like page 12) and media to a CDN or the bucket; DNS sends users to a load balancer or app server, and a CDN fetches from the bucket. The editor refuses only lines no other edit could make right (kinds that never talk in this level, into the clients, self-loops, duplicates); whole-design rules (one entry, one database, a load balancer in front of several instances, and chapter 4's one media entry, a CDN's origin, one DNS target per region, a load balancer reaching only its own region) stay with the design checks, so a player can wire the clients to a new load balancer before deleting the old line. Colours are the healthy green and red-pen red from `tokens.css`; the selected, warning and error states return the moment the drag ends.
- **Meeting a component (built).** A kind is introduced on the first page in play order (chapter order, capstones included) whose palette offers it, derived from the levels and chapters (`introductionSchedule` in `guide/intro.ts`): the load balancer on page 2, the database on Everything Links, the cache on page 5, read replicas on page 6, shards on page 8, the payment provider and the queue on Flash Sale, S3 and CloudFront on page 12 (the bucket first: the CDN's diagram shows it) and Route 53 on page 13. Page 1's own kind, the app server, gets no card: page 1 is about it. The page's briefing cutscene introduces each as a "New tool" beat (above), ordered so a kind comes before any whose diagram shows it; there is no separate popup. A player who skipped ahead (`?unlock=all`) meets the skipped pages' kinds there too. Save version 5 records the kinds met, as their beats show. The card (`ComponentIntro` in the theme contract) is an index card taped into the notebook: the real-world name and concept, what it is and when to reach for it, how it's typically wired (a small diagram in the canvas's doodles, the new kind in highlighter), how to use it in the game, and Erasmus's rule of thumb; about 60 words. The diagram is drawn from a canonical path per kind (`CANONICAL_PATHS`) through the connection rule, which drops any line the editor would refuse; tests check none is dropped and that each diagram is a design its page would run. Picking a kind on the component bar shows the same card in the side panel, and each field guide entry embeds it, so there is one source.
- **The cost meter (built).** One meter, while building, in the side panel's pinned foot directly above Run, so the budget is in sight whatever the panel shows (a component's card, the inspector or the checks) and the top bar stays uncluttered: "$745 / $900 a month" over a thin hand-ruled bar (`editor/CostMeter.tsx`). Ink while comfortably under budget, amber with "!" past 90% of it, red with "✕" over, so color is never the only signal. What the player reaches for shows its change beside the bar, "+$120 → $865", with a dashed tick where the total would land: a component hovered or picked on the component bar (as one would be added; its tooltip gives the price), or a size, a count's − or + hovered in the inspector (", over budget" when it would go past). The preview clears when the hover ends or the kind is put down. A preview is the design the choice would make, built by the same draft operations as the choice (`pendingDesign`) and priced by the same level-aware `designCostUsdPerMonth(design, level)` as the total (`costPreview` in `editor/cost.ts`), so the two can't disagree, use-billed parts included: a CDN's TTL hovered in the inspector previews what its hit rate does to the bucket's GET bill. The inspector's chapter 4 fields (region, the CDN's edge TTL, DNS health checks and retries) preview like any other. A screen reader hears "Monthly cost $745 of $900 budget" (with "close to it" or "over by $25"), and a preview through a polite live region. The meter keeps the panel's width (the change takes room from the bar), so nothing moves as previews come and go. A run needs no meter, since the design can't change; the results card gives the cost against the budget, and the solution page each solution's cost.
- Show each component's capacity numbers, and its **expected peak utilization** with the arithmetic beside it (built): a gauge in the inspector (green under 70%, amber to 85%, red above, hatched past 100%) and a small dial on each node. It's load ÷ capacity at the level's peak, worked out on paper (`peakLoad` in `sim`): load-balancer fan-out, the best cache hit rate the run allows, the read/write split to the primary and replicas, and what the level's crash leaves. It never predicts p99: utilization is the number to reason with, latency is what the run shows. A queue's gauge reads its backlog against the deadline or its room, whichever is closer, worded as such rather than as p99. In a level whose cache restarts, a database also shows its load the moment the cache comes back empty. The napkin-math step (below) asks for the arithmetic before the gauge gives it away.

### Estimate step (covers back-of-envelope estimation)

- Opt-in, from the briefing card's "Estimate first for a bonus" (or the top bar), the mentor asks one question, e.g. "how many app servers will you need?" or "what cache hit rate do you need to protect the database?" (built). It no longer opens by itself on a first visit. Each level's `estimate` names a quantity worked out from its own numbers (`estimate.ts`); the recorded answer is checked against that working in CI.
- The player answers or skips, and sees the working. An estimate within ±10% earns a bonus mark, kept in saved progress for the Napkin Wizard badge. The step can be reopened from the top bar, and once answered or skipped the briefing has a "Show the napkin working" link straight to the working.
- The working is a worked solution, not a formula: `napkinSolution` (`estimate.ts`) lists the steps in order, each with its numbers and result (find the peak, split reads from writes, what one write costs in reads, ...), ending on the answer, plus a takeaway with numbers for the design (headroom to the 70% and 85% lines, whole machines, the hit rate that keeps the database below full). The theme says why each step is taken and writes its arithmetic; the notebook inks numbered steps, runs highlighter over each result and boxes the answer in red pen. CI checks every level's steps end on its answer, and that no step leans on shorthand it never explains ("read-equivalents").
- One question per level, answered as one number, even on the multi-step levels (4, 7, 8): the steps teach the method afterwards, and the question stays a quick napkin guess rather than a form.
- Every question follows three rules, and CI enforces the first:
  1. **Self-contained.** With the level's numbers beside it, the question gives every number the working starts from. `napkinSolution` lists those `givens`; CI checks each is in the question or the numbers box (a component's catalog figure may instead be left to the component the question names, "a large database"), and that every other number in the steps is worked out from the givens.
  2. **An easy, relevant warm-up.** One or two steps from the numbers given; the longer derivation (where those numbers come from) belongs in the worked solution.
  3. **It makes sense.** The answer informs a design decision, and the worked solution's takeaway says which (e.g. level 5: a profile is read once every 87 minutes, longer than any cache expiry, so add replicas rather than a cache).
- A duration may be answered in seconds, minutes or hours ("87 min").
- Not yet: the debrief comparing the estimate to what actually happened.

### Calculator (built)

Napkin math means arithmetic, so a small pocket calculator is always to hand on the level screen (`calculator/`).

- **Where.** A "Calculator" button in the top bar (the icon alone below 1500px wide), in every mode, and one beside Check on the napkin card, whose veil covers the top bar. It is non-modal: a labelled `role="dialog"` that floats above everything (`--z-tool`) without a veil, so the canvas, the briefing and the napkin card stay readable and usable. While building it sits at the canvas's bottom right, clear of the margin column, the component bar and the tool sheet; while a card is laid over the page (the napkin, hints, a result) or a run plays, it steps out to the window's right edge, beside the card. Dragged by its head, it stays where it's put for the session. It stays open from build to run to result, and hides during the briefing cutscene.
- **Input.** One line with its answer as you type: `12000 * 0.95 / 400` reads "= 28.5". `+ − × ÷` (or `* /`), `^`, brackets, unary minus, `12,000`, `1.5e6`; suffixes `k` and `M`, `%` as hundredths (`12000 * 95%`), and durations in seconds (`10 ms` is 0.01, so `12k * 10 ms` is 120 busy vCPUs; `s`, `min`, `h` too); `ceil(…)`, `floor(…)`, `round(…)`. A pad of keys for the mouse, `ceil` wrapping the whole line ("how many servers" is a whole number). Enter or `=` records the line and leaves its result selected: a number starts afresh, an operator carries on from it.
- **No `eval`.** A tokenizer and a Pratt parser (`calculator/expression.ts`) that name what's wrong in at most 10 words: "Unclosed bracket", "Missing a number after ×", "Division by zero", "Unknown word "foo"". `test/calculator.test.ts` covers precedence, suffixes, %, errors and junk.
- **History.** The last 5 results, newest first; clicking one puts it into the line at the caret. Kept in memory for the session only (`calculator/store.ts`), never saved.
- **Keyboard and screen readers.** Opening focuses the line; the pad is mouse-only (the line takes every key). Esc inside the calculator closes it, and only it, and the focus goes back to the button that opened it. The answer is a polite live region.
- **Theme.** The markup is the game's; the look is the notebook's (`styles/calculator.css`, the `Calculator` mark), measured by `test/contrast.test.ts`.

### The numbers (built)

- Every level has a "the numbers" box, generated from its data (`levelNumbers` in `sim`), never hand-written: on the napkin-math card, with the same facts drawn on the sidebar's numbers card. Chapter 4's levels add a Users group (each area's share and round trip, the regions on offer) and media rows (their share of requests, the objects' count, popularity and size). It holds only what the level uses: traffic (start → sustained, plus spikes and how long they last), CPU per request, the request timeout, the read/write split, the share of reads that check the reader's own write, the keys and how popular they are in plain words (only with a cache), the item size (only with a cache), the shard keys on offer (only with shards), the payment provider's limits, what it takes to pass (availability, p99, staleness, budget) and the run length.
- What happens during the run is named, never timed: "an app server will crash", "the cache will restart", "a hot key", "the payment provider refuses calls over its rate limit".
- Component specs stay in the inspector, the component bar's card (with its reference table of sizes) and the field guide: the CDN's TTL choices and edge hit time, S3's first byte and its GET limit, DNS's health checks.

### Field guide (built)

- A reference section of the notebook, opened from the top bar on any level, and from "More in the field guide" links in the napkin working, the hints and the inspector of each component.
- It shows only what the player has met: the components of every level they can open, and each concept from the level that introduces it (availability and the nines, p99 and the 70% rule on page 1; the error budget on page 3). Entries still to come are counted, never named. `?unlock=all` opens them all. The game decides what's met (`guide/guide.ts`); a link to an entry not yet met draws nothing.
- Per component: what it does in one sentence, its introduction card (what it is, its wiring diagram, how to use it in the game, the rule of thumb; the same card the page's briefing cutscene shows), how its capacity works with a worked example (an app server does 1,000 ÷ CPU ms requests a second per vCPU; a database write costs reads/s ÷ writes/s reads; a cache's memory and TTL against how popular the keys are; replicas, shards, queue workers, the provider, the load balancer), its full spec table generated from the catalog, and its gotchas (the cache starts empty; replicas lag most when busy; the balancer sends to a dead server until health checks notice).
- Concepts: the nines, p99, the 70% rule, the error budget, scaling, a spare server and distance (from page 12), each with one example. Every figure in the worked examples is computed from the catalog.

### Progression and rewards (built)

Pure functions in `packages/web/src/progression/`, over saved progress and run results; the theme only words and draws them.

- **Nines are the currency.** A level pays the nines of its best grade: 3 for a pass, 4 for a star, 5 for mastered (75 across the fifteen built levels; each new level adds 5). Replaying never pays twice, only a better grade pays the difference. The contents page shows the running total; the grade card ticks it up one nine at a time.
- **Unlocks.** A level opens when the one before it is passed. A chapter also needs enough nines in total: Growing Pains 13, Hypergrowth 25, Worldwide 39 (every earlier page passed plus one, four and six tiers above a pass; they rose by 3, 3 and 3 when Everything Links joined chapter 1). A level the player already has a grade on always stays open, so older saves (from builds where everything was open) lose nothing. Locked pages show on the map with a padlock and say what opens them. `?unlock=all` before the `#` opens everything for testing, without touching the save.
- **Badges** (once earned, kept):
  - *Right-sized*: passed for no more than the level's cheapest reference solution costs. Judged by cost rather than by how busy the machines are: sizes come in fixed steps, so a right answer can sit well under the 70% the game teaches (level 1's large server is 44% busy), and a busyness floor would reward running hot. No tolerance: costs are exact catalogue sums. A test checks every level's cheapest reference earns it.
  - *N+1*: passed a level with a scripted crash, the crashed node's survivors never above 85% (the hot line) afterwards; or a level with a region outage, every app server still lit never above 85% after it.
  - *Penny Pincher*: mastered for at most 80% of the budget.
  - *Five Nines Club*: mastered every level of a chapter.
  - *Napkin Wizard*: the estimate bonus (within 10%) on 3 levels.
  The staff ID on the contents page counts them ("0 / 5 badges") and opens onto the list, every badge as a seal, inked or pencilled, with how to earn each; the grade card stamps new ones, handed over by a cast member.
- **Promotions** (`progression/promotion.ts`): the player's title climbs once per written chapter, derived from best grades, never saved. The rule, in one place: a chapter promotes when its capstone is passed, or its last level when it has no capstone yet, so a future capstone takes over by data alone. Today: Everything Links (chapter 1), Bank Balance (chapter 2), Flash Sale (chapter 3) and Everything Tube (chapter 4, whose title, Engineer, is a proposal awaiting the owner). `nextPromotion` names the next rung (always after the current title, so the ladder only climbs) and how many of its chapter's pages are passed. The contents page shows the title on the player's staff ID, with the ladder and the next step; the run that earns one ends its payout reveal with the founder handing it over, to a gong. The titles and scenes are the theme's (`story.promotions`).
- **Cost as a second score.** The grade card shows the money left under budget, and the boss reacts to it.
- **Saved progress** is versioned inside its key (`five-nines:v1`; version 2 adds badges, 3 peeks and kept designs, 4 the all-hands seen, 5 the component kinds met, 6 the levels briefed; an older save has met every kind on the palette of each page it has passed, and has been briefed on every level it has a grade on). A version 1 save loads intact and is awarded the badges its grades and estimates already earn. A save the build can't read is copied to `five-nines:unreadable-backup` before anything could overwrite it, and if that copy fails the game doesn't write at all. Chapter 4 added no version: a node's region, a CDN's TTL and DNS settings are part of the saved design, and a test walks a version 1 save with chapter 4 played through the whole chain to version 6.

### The story (built)

The campaign is a story: **Everything Labs**, a startup that launches a product a quarter, each named "Everything ___" (full premise in `docs/story/everything-labs.md`). The player joins as a Synergy Intern; the founder, Chad Visionary, dreams the products up on stage; the player makes them survive launch day.

- **Arc.** Each chapter opens with an all-hands where the founder unveils the quarter's products, runs through the concept levels (everyday work on those products) and ends on launch day: a capstone where there is one, and a promotion. Chapter 1 is Everything Links (waitlist, going viral, launch week, launch day); chapter 2 News, Chat and Pay; chapter 3 Social, the Store and the Drop; chapter 4 Everything Tube going worldwide (the trailer, the home feed, launch week, launch day).
- **Level titles stay** (they name the concept); the product is a subtitle beside the title on the contents card and the briefing ("Everything Links · launch day").
- **All-hands.** A chapter's title page as one panel ("Play first" above), shown once, the first time the player opens one of its levels (save version 4 records it), and reopenable from its label on the map (`#/all-hands/<chapter id>`).
- **Memos and briefings.** Each level's memo (the founder's hype, a goal line, Erasmus's translation, a coworker's sticky note) and its briefing copy (what's happening, the problem: `briefings.ts`) play as the briefing cutscene; the sidebar keeps the goal line. Only Erasmus states numbers: his translation is worded from `levelNumbers`, and a test checks every number in it is in the numbers box (or is the 70% rule); the briefing copy and goal lines carry no digits (tested). The level's plain briefing in its JSON now shows only as the contents card's lede.
- **Tone.** The comedy lives in the founder, the product names and Doug's stamp. Numbers and lessons are played straight and never contradict the sim. The founder never states a number (tested). Events are never timed. Funny, not mean; no real companies or shows referenced.
- **Coworkers in copy only.** Doug (the Naming Department, a rubber stamp that only says EVERYTHING) stamps each product name; Bex (Head of Growth) explains where traffic comes from, on sticky notes. Neither is a cast role.

### Juice (built)

Everything respects `prefers-reduced-motion`; sound is off until the player turns it on (a toggle on every screen, kept in its own `five-nines:settings` key).

- The page shakes when the troublemaker breaks a machine during playback (a crash or a cache restart; playing through it, not scrubbing), and the pager buzzes for every strike.
- Easing into the freeze-frame darkens the page around the drawing; the incident, the grade and new badges land as ink stamps.
- Sounds are synthesised with the Web Audio API, no files: a page turn between screens, a pen scratch for hints and estimates, a pencil tick per nine, a stamp for grades, badges and the incident, a pager buzz, and a win chime. The game names the moment (`SoundCue`); the theme supplies the sound.

### Run

- Request dots along the edges, with density proportional to rate. Colour shows type (read, write, cache hit), and failed requests show as red ✕ that drop away.
- Each node shows a utilization ring and a queue-depth bar.
- A timeline strip shows req/s, p99, error rate and the error budget, with scripted events marked ("t=60 app-2 dies").
- Controls: play, 1×/4×/16× speed, and scrub.
- **Nodes make room (built).** A node grows during a run (its live rows: arrivals, rotation, the queue bar, a cell per machine), so a layout spaced for build-size nodes, such as page 15's three ALBs and three EC2 groups a row gap apart, would run them into each other. Every read-only canvas (the run, the results, the evaluating view and the solution previews) therefore draws the nodes moved apart where their drawings would overlap: `separateLayout` in `canvas/separate.ts`, a pure function with unit tests. Each node keeps its x, so its column, and any two nodes sharing a horizontal span (the same column, or neighbouring columns reaching into each other) keep their vertical order; within that it moves them as little as possible (the block-merging pass of VPSC, which is the least-squares answer for a column: three colliding nodes spread about the middle one). Sizes are the drawings as measured on screen, the node's box plus the cards stacked behind a multi-instance node (up to 18px up and to the right), with one 24px grid square between them, and they only ever grow during a mount so a row that comes and goes doesn't make the design breathe. The nodes glide there over 450ms (a jump with `prefers-reduced-motion`), through React Flow's own positions, so edges, request dots (`getEdgeGeometry`, `pointOnEdge`), `getNodeRects`, the root-cause circle and the freeze-frame's postmortem placement all follow them. A view still showing the first fit (`leftAnchoredViewport`, with `insetTop`) is fitted again to where the nodes are headed, gliding with them; once the player pans or zooms, or playback focuses the root cause, the view is theirs (`refit` in `canvas/handle.ts`). It is display only (`useSeparatedDraft`): the draft's layout is never written, so the editor shows the player's own positions again. The editable canvas never moves a node: positions there are all the player's (the draft doesn't record which were placed automatically), and placement already keeps new nodes clear of stacked cards (`PLACEMENT_MARGIN`); the reference solutions on pages 13 to 15 measure 27px apart or more while building.

### Fail

This should feel like Poly Bridge's slow-motion collapse.

- Automatically slow down and freeze at the moment the SLO breaks.
- Move the camera to the root-cause node and play a short cascade, e.g. *DB primary 140% utilized → queue 4k deep → p99 2.3s → LB timeouts*.
- This needs the engine to **record why each request failed**: queue full, timeout, node down, connection pool exhausted, stale read. The root cause is the one that spent the error budget: the cause with the most failures by the time the budget ran out. Order of onset alone misleads (a trickle of stale reads from replicas nearing full load starts before the overload that actually exhausts the budget).
- Show it as an incident-postmortem card. Engineers will recognize the format.

### Hints and iteration

- A hint ladder: *where* it broke → *why* → the concept → the fix (built, one rung at a time). The game derives the failure story from the first failed check and its numbers (`failureStory` in `theme/situations.ts`); the theme words where and why from those numbers and supplies a concept and fix per level and kind of failure.
- Hints are always available (built): a "Hints" button in the top bar on every level, from the start. Before any failed run it shows the level's own ladder about its main trap (`LEVEL_TRAPS` in `theme/situations.ts`): where to look → why it's hard → the concept → the fix, quoting the level's numbers, never a time. After a failed run that run's ladder takes over, on the results card and in the top bar while building, until a run passes. Both show the same rungs: revealing one in either place reveals it in both. Each ladder links to the field-guide entry for its idea and offers the solution at the bottom. CI checks every level has a full ladder of its own.
- Latency is explained with real numbers (built): while p99 nears or passes the limit, playback notes which machine was busiest and how busy ("p99 hit 120 ms while app was 87% busy"), and the grade card's hints quote the run's worst second.
- Crashes show the failover arithmetic (built): when the instance died, the health-check interval, when the load balancer took it out of rotation, and the requests lost meanwhile against the 0.1% a pass allows. So shorter health checks visibly shrink the window without closing it.
- Re-running must take one keystroke and leave the layout untouched. Fast iteration is the whole game.

### Giving up (built)

- "Show me the solution" is always available: in the top bar, at the bottom of the hints and on the results card, with no run needed. Before the level is passed a confirm says what it costs first; after it is passed the solutions are free and the button reads "Debrief & solutions".
- The solution page draws every reference solution on the notebook with its explanation and key numbers (cost, and how busy each part is at the peak), plus the common traps. "Load it onto my canvas" puts a solution on the canvas, keeping the player's own design aside first (saved); "Switch back to my design" puts it back.
- The rules (`progression/peek.ts`): a level is *peeked* when the player confirms seeing its solution while it has no passing grade. A peek is permanent. Runs on a peeked level are credited at most a pass (three nines) and earn no run badges; the best grade is never lowered, so grades from before the peek stay; a pass still opens the next level. Progress badges follow the credited grades (a capped level can't complete a mastered chapter); the Napkin Wizard, earned before building, is unaffected. The map marks peeked pages in pencil, and the results card says when a run was capped.
- Saved progress version 3 records `peeked` and the designs kept aside (`stashedDrafts`); older saves migrate with neither and keep everything else.

### Debrief

- A card explaining the concept.
- The player's design vs. the reference, side by side: cost, nines, p99.
- An "in real life" note (e.g. Memcache leases for the stampede level).
- An "in the interview, say…" tip.


### Art direction

**The engineer's notebook.** Every screen is a page in a spiral-bound notebook: graph paper, ink doodles of real components, hand-lettered headings. The error budget is a row of tally marks crossed out as requests fail, the postmortem is a sticky note with the root cause circled in red pen, the result is a marked page, and the campaign map is a hand-drawn trail through the chapters. Real component names stay visible next to every doodle: each component is labelled with a real-world AWS example (EC2, ALB, ElastiCache, RDS, SQS; Stripe for the payment provider), with the generic concept it teaches (app server, load balancer, cache…) in smaller pencil beside it. Copy that explains a concept keeps the concept's words. The doodles are the silhouettes of the things themselves, and each canvas node's frame follows its doodle: a rack unit, a drum, a chip with pins, a conveyor, a bucket. A node standing for more than one machine (instances, replicas, shards, a replicated cache) has copies of its frame stacked behind it, one card for two and two for three or more.

Text in the notebook is at least 12px as rendered and 4.5:1 against its paper; `test/contrast.test.ts` measures the rewards screens, the chapter 3 readouts, the story's pages and the title page from the stylesheets and tokens. The title page's kraft cover takes ink only: pencil is too light on it.

**The cast, by role.** The game only ever asks for a role; the notebook supplies the character:

| Role | What the game asks for | Notebook character |
|---|---|---|
| Boss | the budget brief, the verdict on a graded run | Ms. Tally, a pencil with a tally-marked body |
| Mentor | a hint per failure reason, the take on design checks, the postmortem nudge | Erasmus, an eraser with a moustache |
| Troublemaker | the tease for a level's stress events, credit for crashes | Smudge, an ink blot: production itself, not a coworker |
| Founder | the story's hype: all-hands, memos, promotions (never a number) | Chad Visionary, a neon highlighter |

Lines are always worded from what actually happened: the game derives the situation (the level's first crash or spike, the check that failed), the theme only words it.

**The theme boundary.** Everything style-specific (art, character names and lines, words such as "page" for a level, and all CSS, with raw colours only in its tokens) lives in one folder, `packages/web/src/theme/notebook/`. Screens reach it only through `theme/index.ts`, which selects it statically and exposes the slots of the `Theme` contract (`theme/contract.ts`): the cast script and speech bubble, the title page, the story script (products, memos, all-hands, promotions) and its all-hands page and memo note, component names and art, budget meter, postmortem card, grade card, campaign map, staff ID card, small marks and sounds. A new art style is a new folder implementing that contract, plus its favicon and font links in `index.html`. There is no runtime theme switching.

---

## 4. Tech stack and MVP scope

### Stack

- **TypeScript + Vite, running in the browser, static hosting**, with no backend for v1. Save progress in localStorage, and make designs shareable by encoding them in the URL.
- **`sim/` as a pure TypeScript package** with no DOM dependencies. It runs in a Web Worker and is tested heavily with Vitest, including the reference/anti-solution tests for each level. This package is the product. Build it first, headless, with a small command-line runner that grades a level from a JSON design.
- **Levels as data**: JSON or TypeScript files validated with a Zod schema.
- **UI**: React for the panels, React Flow (xyflow) for the graph editor, and a Canvas2D overlay synced to the viewport for the request dots. SVG/DOM can't animate thousands of particles. Zustand for state, uPlot for the timeline.
- **Why not Godot or Unity:** the game is mostly UI and text. Web tooling is better at that and gives shareable links.

### Analytics (built)

Product analytics and session replay with PostHog, to learn the tool and have the plumbing in place before the first outside playtest. The rules for changing it are in `AGENTS.md`.

- **One module.** `packages/web/src/analytics.ts` is the only code that knows PostHog, and loads `posthog-js` only when a key is set: without one (tests, CI, keyless builds) nothing loads and nothing is sent. Its `EventProps` map is the tracking plan, so a renamed or removed event is a compile error wherever it is still fired.
- **Events**, all fired by the progress store's actions (`state/store.ts`), never by components:
  - `level_started` (`best_grade`): a level visit reached the editor, after the all-hands and the briefing cutscene when they play. Once per visit, a visit being one opening of the level's page (`startLevel`, from the level screen); a visit that leaves during the cutscene never starts.
  - `estimate_submitted` (`guess`, null for a skip; `close`): every napkin-math answer or skip.
  - `run_graded` (`grade` as simulated, `failed_checks`, `badges_earned` for the first time, `capped` by a peek): once per run, not per replay.
  - `level_completed` (`grade`, `first_completion`): with a run graded pass or better.
  - `solution_peeked`: a confirmed peek that caps the level. `briefing_seen`: a briefing's first showing.
- **On every event:** `environment` (`development` from the dev server, `production` from a deployed build; one PostHog project holds both, so filter on it), `build_sha` (the commit built: `GITHUB_SHA` in CI, else `git rev-parse HEAD`, injected by Vite's `define`) and, with the `level_id`, a `level_version`: a hash of the level's definition, so data from before and after a level changed can be told apart without a hand-kept number.
- **Privacy.** No cookies or storage (`persistence: 'memory'`: each page load is a new anonymous visitor), no accounts, no autocapture or pageviews. Session replay masks every input (PostHog's default).
- **Keys.** One PostHog project, `five-nines`, for both local play and the deployed site (told apart by `environment`). Locally, copy `packages/web/.env.example` to `packages/web/.env.local` (gitignored) and set `VITE_POSTHOG_KEY` to the project's key and `VITE_POSTHOG_HOST` to its host (`https://us.i.posthog.com` or `https://eu.i.posthog.com`); `pnpm dev` then sends events. The deploy build reads the same key and host from the repository variables `POSTHOG_KEY` and `POSTHOG_HOST`, and builds without analytics while they are unset.

### MVP scope

- **In:** the 8 components above, levels 1–10 and the Everything Links capstone (including the Bank Balance and Stale Prices consistency levels), the estimate step, run and playback, the failure postmortem, the debrief, and star grading.
- **Out:** accounts, leaderboards, sandbox mode, multi-region, mobile.

### Order of work

1. The engine plus levels 1–3, all headless.
2. Tune the numbers until the anti-solutions fail for the right reasons.
3. The editor and playback.
4. Failure UX.
5. Levels 4–8.

---

## 5. Risks and open questions

### Risks

- **Levels turn into slider-tuning.** If "increase the count until it's green" works, the puzzle is dead. The fix is that every level's answer should be a topology change, enforced by budgets and workload shape. Playtest specifically for this.
- **Calibration.** Real-ish magnitudes matter for transfer to interviews (e.g. Redis ~100k ops/s, Postgres ~10k simple reads/s), but they have to make puzzles that work. Expect most of the tuning time here. The CI tests keep it sane.
- **Unclear root causes in cascading failures.** Blaming the cause that spent the most of the error budget can still mislead when one failure causes another at a different node. Hand-check the postmortem text on every level.
- **Model blind spots.** The model ignores GC pauses, network partitions and noisy neighbours. That's acceptable if an in-game "model assumptions" page says so.

### Decisions

1. **Cost uses real dollars.** Component prices are monthly USD, loosely based on public cloud on-demand prices.
2. **Timeouts and retries become player-configurable in later levels.** Early levels get a single, narrow knob: load-balancer retry on connection failure (level 3).
3. **Data modelling is out of scope.** Five Nines teaches the scaling part of a system design interview.
4. **Grading is by outcome.** Any design that meets the requirements passes. Each level still has an in-game **solutions** section with one or more annotated reference designs. Players can open it after attempting the level to compare against their own design. Levels also list known wrong answers ("anti-solutions"). CI uses them to prove that the obvious mistakes fail, and the debrief can use them as "common traps".
5. **Consistency is part of the curriculum.** Stale reads and duplicate effects count as bad requests (see the consistency model in section 1). The consistency levels are Bank Balance (6), Stale Prices (9), Double Charge (11) and Everything Links Worldwide's network partition (13).

### Open questions

None right now.
