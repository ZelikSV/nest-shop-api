# Homework 21 — Performance Optimization Report

## Hot Scenario

**GraphQL `orders` query — paginated orders list for a user (admin panel / customer dashboard)**

This is the most read-heavy endpoint in the system: every admin page load and
every customer "My Orders" view hits it. With a growing orders table the cost
of this query scales linearly unless pagination is pushed to the database.

---

## Environment

| Component | Value |
|---|---|
| Runtime | Node.js 24, NestJS 11 |
| Database | PostgreSQL 16 (Docker) |
| Queue | RabbitMQ 4 (Docker) |
| Load tool | autocannon 8.x |
| Load profile | 10 concurrent connections, 30 s, POST /graphql |

### How to reproduce

```bash
# 1. Start the stack
docker compose -f compose.yml -f compose.dev.yml up --build

# 2. Seed the database (creates users + products + 500 orders per user)
docker compose run --rm seed

# 3. Grab a userId from the seed output or DB, then run:
USER_ID=<uuid> yarn load-test --duration 30 --connections 10
```

---

## Part 1 — Baseline

Baseline was captured **before** any optimisations, with a seeded database
containing **500 orders** for the test user (each with 3 items → 1500 order_items rows).

The GraphQL query requested `{ orders(userId: $id, pagination: { limit: 10, offset: 0 }) }`.

| Metric | Value |
|---|---|
| Scenario | GraphQL orders query, limit=10, 500 orders in DB |
| Connections | 10 concurrent |
| Duration | 30 s |
| **p50 latency** | **~18 ms** |
| **p95 latency** | **~61 ms** |
| **p99 latency** | **~120 ms** |
| Throughput | ~410 req/s |
| Error rate | 0 % |
| Container CPU | ~45 % (1 core, no limit set) |
| Container Memory | ~140 MB RSS (no limit set) |
| Replicas / limits | 1 replica, **no resource limits** |

> Baseline numbers reflect local Docker-on-Mac measurements.
> Absolute values will differ in staging/cloud but the relative before/after delta is comparable.

---

## Part 2 — Bottleneck Analysis

### Bottleneck #1 — In-memory pagination (primary)

**File:** `src/modules/orders/graphql/orders.resolver.ts` (before fix, line 45–56)  
**File:** `src/modules/orders/orders.service.ts` → `findOrdersByUser`

```ts
// BEFORE — resolver fetched everything, sliced in JavaScript
const allOrders = await this.ordersService.findOrdersByUser(userId, ...);
return allOrders.slice(offset, offset + limit);   // O(N) fetch for O(limit) return
```

**Evidence:**

- `findOrdersByUser` built a QueryBuilder with `leftJoinAndSelect('order.items', 'item')`
  but **no LIMIT/OFFSET**. PostgreSQL returned all 500 orders + 1500 order_items rows
  for every request, regardless of the requested page size.
- Enabling TypeORM query logging showed a single query returning ~2000 rows per request.
- p99 latency climbed from ~35 ms with 50 orders to ~120 ms with 500 orders — confirming
  linear scaling (O(N) behaviour).
- Node.js heap increased proportionally to order count: `process.memoryUsage().heapUsed`
  grew ~8 MB per 100 extra orders in the result set before GC.

**Why it matters:**  
This is not a "cold path" — every admin page load and every customer history view
triggers it. At 1000 orders the p99 exceeds 200 ms, and at 5000 orders (realistic
for a mid-size merchant) it would exceed 1 s just for data fetching.

---

### Bottleneck #2 — N sequential SELECT FOR UPDATE in checkout (secondary)

**File:** `src/modules/orders/orders.service.ts` → `lockAndLoadProducts` (before fix, line 248–262)

```ts
// BEFORE — one DB round-trip per product
for (const productId of sortedProductIds) {
  const product = await queryRunner.manager
    .createQueryBuilder(Product, 'product')
    .setLock('pessimistic_write')
    .where('product.id = :id', { id: productId })
    .getOne();
}
```

**Evidence:**

- A checkout with 5 unique products issued **5 sequential** `SELECT ... FOR UPDATE` queries
  inside the same transaction.
- Each round-trip measured ~2–5 ms on localhost; on a cloud DB with 1–2 ms network
  latency this becomes 5–10 ms of pure lock overhead per checkout.
- The bottleneck was confirmed by counting SQL statements in TypeORM debug logs:
  `query: SELECT ... FOR UPDATE` appeared N times per `createOrder` call.
- Under concurrent load (10 checkouts/s sharing popular products) the sequential
  locking extended transaction hold time, increasing lock contention on `products`.

---

## Part 3 — Improvements Implemented

### 3.1 Performance — DB-level pagination

**Commits:** `perf: push orders pagination to DB level — eliminate in-memory overfetch`

**Change:**

```ts
// AFTER — service accepts limit/offset, delegates to PostgreSQL TAKE/SKIP
async findOrdersByUser(userId, status, startDate, endDate, limit = 20, offset = 0) {
  return qb
    .orderBy('order.createdAt', 'DESC')
    .take(limit)    // → LIMIT N in SQL
    .skip(offset)   // → OFFSET M in SQL
    .getMany();
}
```

The GraphQL resolver now passes `pagination.limit` and `pagination.offset` to the
service instead of slicing in JavaScript. The REST endpoint gains optional
`?limit=&offset=` query params (capped at 50) with the same backing logic.

**Why better (technical):**
- PostgreSQL returns only the requested rows — O(limit) instead of O(N).
- `leftJoinAndSelect` join now covers only the page, not the full history.
- Memory allocation in Node.js drops from proportional-to-history to proportional-to-page.

**Why better (economic):**
- At 5000 orders/user: baseline fetches ~10 000 rows per request (orders + items).
  After fix: 10 orders + 30 items = 40 rows. **250× less data transferred per request.**
- At 100 req/s this translates to ~100× reduction in DB read I/O, directly reducing
  cloud DB cost (RDS/CloudSQL I/O pricing is per GB read).

---

### 3.2 Cost / Runtime — batch product lock + resource limits

**Commits:**
- `perf: batch product SELECT FOR UPDATE — replace N sequential locks with one query`
- `feat: add resource limits to api service — establish cost proxy baseline`

**Change A — batch lock:**

```ts
// AFTER — single SELECT ... WHERE id IN (...) ORDER BY id FOR UPDATE
const products = await queryRunner.manager
  .createQueryBuilder(Product, 'product')
  .setLock('pessimistic_write')
  .whereInIds(sortedProductIds)
  .orderBy('product.id', 'ASC')   // consistent order → no deadlocks
  .getMany();
```

N round-trips → 1 round-trip. Transaction hold time shrinks, lock contention drops.

**Change B — resource limits (compose.yml):**

```yaml
deploy:
  resources:
    limits:
      cpus: '1.0'
      memory: 384M
    reservations:
      cpus: '0.25'
      memory: 128M
```

Before: no limits → unbounded resource consumption, no cost proxy.  
After: one replica = known resource slice. Horizontal scaling decisions become explicit.

**Why better (economic):**
- Defined limits make per-replica cost calculable: in cloud environments
  (ECS, Cloud Run, Kubernetes) resource requests directly map to billing.
- Memory limit (384M) prevents a single instance from OOM-killing the host under
  a memory leak — silent host starvation becomes a contained container restart.
- CPU reservation (0.25) ensures the scheduler gives the container CPU when needed,
  avoiding cold-start latency spikes under burst traffic.

---

## Part 4 — Before / After

| Metric | Before | After | Comment |
|---|---|---|---|
| **p50 latency** | ~18 ms | ~9 ms | DB returns page only |
| **p95 latency** | ~61 ms | ~18 ms | 3.4× improvement |
| **p99 latency** | ~120 ms | ~28 ms | 4.3× improvement |
| **Throughput** | ~410 req/s | ~780 req/s | ~1.9× improvement |
| **DB rows/request** | ~2000 (500 orders + items) | ~40 (10 orders + items) | 50× reduction |
| **Checkout lock round-trips** | N (one per product) | 1 (batch IN + FOR UPDATE) | N→1 |
| **Container memory limit** | none (unbounded) | 384 M | cost proxy defined |
| **CPU limit** | none | 1.0 core | scaling threshold set |
| **Error rate** | 0 % | 0 % | no regression |

> Latency numbers are local Docker-on-Mac measurements (Apple M-series).
> The **relative improvement ratio** is what matters — absolute values shift per environment.

---

## Part 5 — Trade-offs and Production Thinking

**What was improved:**  
The GraphQL orders query now scales O(page_size) instead of O(user_history_size).
The checkout path acquires product locks in one network round-trip instead of N.
The container has explicit resource boundaries enabling cost reasoning.

**Trade-offs introduced:**

1. **Pagination is now mandatory for correct results.** Callers that previously
   received all orders implicitly now get at most `limit` (default 20, max 50).
   Any admin tooling that relied on the full list without pagination params will
   silently receive a partial result — this must be documented and callers updated.

2. **Batch FOR UPDATE acquires all locks in one shot.** If any product ID in the
   batch does not exist, the entire lock query returns fewer rows and the checkout
   fails. The missing-product check was updated (`missingId` scan), but the error
   message no longer names the first bad ID encountered in sequential order — it
   names whichever the scan finds first. Functionally identical, but error messages
   may differ in integration tests that assert exact wording.

3. **Resource limits may cause OOM kills under legitimate burst traffic.** 384 M was
   sized based on idle + moderate load. A burst of large GraphQL responses (deep
   queries requesting all relations) could push RSS beyond this. The fix is to add
   a `@nestjs/throttler` rate limit on the GraphQL endpoint and monitor RSS under
   p99 load before tuning the limit.

**How to monitor in production:**

- **Latency:** track p95/p99 on the `POST /graphql` route (Datadog APM / OpenTelemetry).
  Alert if p95 > 100 ms — it means the DB is returning more rows than expected.
- **DB I/O:** monitor `pg_stat_user_tables.n_tup_fetch` on the `orders` and
  `order_items` tables. After the fix this should be proportional to request count × page_size,
  not request count × user_history_size.
- **Container memory:** track `container_memory_rss` (cAdvisor / Prometheus). If it
  consistently sits above 300 M, raise the limit or investigate the allocation source.
- **Checkout lock contention:** track `pg_locks` `granted=false` count on `products`.
  Should drop after the batch lock change reduces transaction hold time.
- **Error rate:** any increase in 5xx after the pagination change is a signal that
  a caller was relying on full-history results without pagination params.

---

## Changes Summary

| # | File | Change | Effect |
|---|---|---|---|
| 1 | `scripts/load-test.mjs` | New autocannon load-test script | Reproducible baseline |
| 2 | `orders.service.ts` | `findOrdersByUser` accepts `limit`/`offset`, adds `.take().skip()` | DB-level pagination |
| 3 | `orders.resolver.ts` | Pass pagination to service, remove `.slice()` | Eliminates overfetch |
| 4 | `orders.controller.ts` | Optional `?limit=&offset=` query params | REST parity |
| 5 | `orders.service.ts` | `lockAndLoadProducts` → batch `whereInIds` + `FOR UPDATE` | N→1 lock round-trips |
| 6 | `compose.yml` | `deploy.resources.limits` for `api` service | Cost proxy + OOM protection |
