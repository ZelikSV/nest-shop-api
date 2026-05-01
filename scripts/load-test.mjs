#!/usr/bin/env node
/**
 * load-test.mjs — GraphQL "orders" query load test.
 *
 * Hot scenario: paginated orders list for a given user.
 * Reproduces the in-memory-pagination bottleneck that existed before the fix.
 *
 * Usage:
 *   USER_ID=<uuid> node scripts/load-test.mjs [--url http://localhost:8080] [--duration 30] [--connections 10]
 *
 * Prerequisites:
 *   1. docker compose -f compose.yml -f compose.dev.yml up --build
 *   2. docker compose run --rm seed   (to populate DB)
 *   3. grab a userId from DB or seed output
 */
import autocannon from 'autocannon';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url:         { type: 'string',  default: 'http://localhost:8080' },
    duration:    { type: 'string',  default: '30' },
    connections: { type: 'string',  default: '10' },
    userId:      { type: 'string',  default: process.env.USER_ID ?? '' },
  },
});

const userId = values.userId;
if (!userId) {
  console.error('Error: provide userId via --userId <uuid> or USER_ID env var');
  process.exit(1);
}

const gqlQuery = {
  query: `
    query OrdersList($userId: ID!, $limit: Int, $offset: Int) {
      orders(
        userId: $userId
        pagination: { limit: $limit, offset: $offset }
      ) {
        id
        status
        totalPrice
        createdAt
        items {
          id
          quantity
          price
        }
      }
    }
  `,
  variables: { userId, limit: 10, offset: 0 },
};

const body = JSON.stringify(gqlQuery);

console.log(`\nLoad test: GET orders for userId=${userId}`);
console.log(`Target: ${values.url}/graphql`);
console.log(`Duration: ${values.duration}s  |  Connections: ${values.connections}\n`);

const result = await autocannon({
  url: `${values.url}/graphql`,
  duration:    Number(values.duration),
  connections: Number(values.connections),
  pipelining: 1,
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body,
});

const r = result;

const ms = (v) => (v == null ? 'n/a' : `${v} ms`);

console.log('\n─────────────────── Results ───────────────────');
console.log(`Requests/sec  : ${r.requests.average.toFixed(1)}`);
console.log(`Throughput/s  : ${(r.throughput.average / 1024).toFixed(1)} KB/s`);
console.log(`Latency p50   : ${ms(r.latency.p50)}`);
console.log(`Latency p97.5 : ${ms(r.latency.p97_5)}`);
console.log(`Latency p99   : ${ms(r.latency.p99)}`);
console.log(`Errors        : ${r.errors} (non-2xx: ${r.non2xx})`);
console.log(`Duration      : ${r.duration}s`);
console.log('───────────────────────────────────────────────\n');

process.exit(r.errors > 0 ? 1 : 0);
