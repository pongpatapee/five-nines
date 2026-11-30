/**
 * The real-world names the notebook gives each component kind: one consistent AWS family, plus Stripe for the outside
 * payment service. The generic concept always stays beside the product, because the concept is what the game teaches;
 * the product is what the player will meet at work. Copy that explains a concept keeps the concept's words.
 */
import type { RegionId } from '@five-nines/sim';
import type { ComponentName, NamedKind, RegionName } from '../contract.ts';

export const COMPONENT_NAMES: Readonly<Record<NamedKind, ComponentName>> = {
  clients: {
    product: 'Users',
    short: 'Users',
    concept: 'clients',
    phrase: 'users',
    about: 'Browsers and phones out on the internet: the traffic every design has to serve.',
  },
  appServer: {
    product: 'EC2',
    short: 'EC2',
    concept: 'app server',
    phrase: 'EC2 app server',
    about: 'On AWS, app servers are usually EC2 instances: virtual machines rented by the hour, sized by vCPUs and memory.',
  },
  loadBalancer: {
    product: 'ALB',
    short: 'ALB',
    concept: 'load balancer',
    phrase: 'ALB load balancer',
    about: "On AWS, this is Elastic Load Balancing's Application Load Balancer (ALB), which health-checks the instances behind it.",
  },
  cache: {
    product: 'ElastiCache',
    short: 'Cache',
    concept: 'Redis cache',
    phrase: 'ElastiCache Redis cache',
    about: 'On AWS, a cache like this is ElastiCache running Redis: an in-memory key-value store, rented by node size.',
  },
  database: {
    product: 'RDS',
    short: 'RDS',
    concept: 'Postgres database',
    phrase: 'RDS Postgres database',
    about: 'On AWS, this is RDS running Postgres: a managed relational database on a machine you pick the size of.',
  },
  readReplicas: {
    product: 'RDS read replicas',
    short: 'Replicas',
    concept: 'read-only Postgres copies',
    phrase: 'RDS read replicas',
    about: 'On AWS, RDS read replicas: copies of the primary that Postgres keeps in step from its write log.',
  },
  shards: {
    product: 'RDS shards',
    short: 'Shards',
    concept: 'sharded Postgres',
    phrase: 'RDS Postgres shards',
    about: 'On AWS, sharding usually means several RDS Postgres primaries, with the app choosing the right one for each key.',
  },
  queue: {
    product: 'SQS',
    short: 'SQS',
    concept: 'queue + workers',
    phrase: 'SQS queue',
    about: 'On AWS, this is SQS (Simple Queue Service), with a fleet of small worker instances polling it for messages.',
  },
  paymentProvider: {
    product: 'Stripe',
    short: 'Stripe',
    concept: 'payment provider',
    phrase: 'Stripe payment provider',
    about: "Not AWS: a payment provider like Stripe, someone else's API that charges the cards and rate-limits your calls.",
  },
  blobStorage: {
    product: 'S3',
    short: 'S3',
    concept: 'blob storage',
    phrase: 'S3 bucket',
    about: 'On AWS, this is S3 (Simple Storage Service): object storage in buckets, keyed by path, billed by the GB and the request.',
  },
  cdn: {
    product: 'CloudFront',
    short: 'CDN',
    concept: 'CDN',
    phrase: 'CloudFront CDN',
    about: "On AWS, the CDN is CloudFront: hundreds of edge locations near users, caching your files and fetching misses from an S3 bucket.",
  },
  dns: {
    product: 'Route 53',
    short: 'DNS',
    concept: 'DNS routing',
    phrase: 'Route 53 DNS',
    about: "On AWS, Route 53 answers DNS lookups. Latency-based routing gives each user the nearest region, and health checks take a dead one out.",
  },
  apiGateway: {
    product: 'API Gateway',
    short: 'Gateway',
    concept: 'API gateway',
    phrase: 'API Gateway',
    about:
      'On AWS, Amazon API Gateway is the one front door for many services: it routes each path to its service, throttles each route, and can check tokens before a request goes in.',
  },
};

/** The game's three AWS regions, by where their data centres are and whose users are near. */
export const REGION_NAMES: Readonly<Record<RegionId, RegionName>> = {
  'us-east-1': { place: 'N. Virginia', area: 'North America', areaShort: 'N. America' },
  'eu-west-1': { place: 'Ireland', area: 'Europe', areaShort: 'Europe' },
  'ap-southeast-1': { place: 'Singapore', area: 'Asia', areaShort: 'Asia' },
};
