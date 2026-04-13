# Security Baseline — nest-shop-api

## Service Description

NestJS v11 REST + GraphQL backend for an e-commerce shop.
Modules: auth, users, products, orders, files (S3), payments (gRPC), worker (RabbitMQ).

---

## Surface Area & Risk Table

| Surface area | Risk | Control before HW | Added in this HW | Evidence | Residual risk |
|---|---|---|---|---|---|
| `POST /api/v1/auth/login` | Brute force, credential stuffing | JWT + bcrypt | Strict rate limit (5 req/min) + audit `auth.login_failed` | `security-evidence/rate-limit.txt` | CAPTCHA / anomaly detection absent |
| `POST /api/v1/auth/register` | Registration flood, spam accounts | DTO validation | Strict rate limit (10 req/min) + audit `auth.register` | `security-evidence/rate-limit.txt` | No email verification |
| `POST/PUT/DELETE /api/v1/products` | Unauthorized data mutation | None (public!) | `JwtAuthGuard + RolesGuard(ADMIN)` | Code change in `products.controller.ts` | — |
| `POST /api/v1/orders` | Order spoofing, replay | Idempotency key | Audit `order.created` | `security-evidence/audit-log-example.txt` | No auth on order creation (by design — guest checkout) |
| `GET /api/v1/orders/:id` | IDOR | Owner+admin check via `JwtAuthGuard` | — (was already OK) | existing guard | — |
| All HTTP endpoints | Missing security headers | None | `helmet()` global | `security-evidence/headers.txt` | CSP relaxed for Swagger UI in dev |
| GraphQL `/graphql` | Schema disclosure, introspection abuse | `playground: true`, `introspection: true` always | Disabled in production | `app.module.ts` | No auth required to execute queries |
| Secrets | Hardcoded / leaked | `.env` + gitignore | Rotation strategy documented | `security-evidence/secret-flow-note.md` | No vault; .env is local-only |
| Transport / TLS | MITM on plaintext HTTP | None in compose | nginx + TLS design documented | `security-evidence/tls-note.md` | Self-signed cert in dev |
| All API endpoints | No global rate limit | None | Global throttler (100 req/15 min) | `security-evidence/rate-limit.txt` | DDoS protection is infra-level |

---

## What Changed

### 1. Rate Limiting (`@nestjs/throttler`)

Two named throttlers registered globally via `APP_GUARD`:

| Throttler | TTL | Limit | Applied to |
|---|---|---|---|
| `default` | 15 min | 100 req | All endpoints (global) |
| `strict` | 1 min | 5–10 req | `POST /auth/login`, `POST /auth/register` |

`ThrottlerModule.forRoot` config is in `src/app.module.ts`.
Per-endpoint overrides use `@Throttle({ strict: { limit: 5, ttl: 60_000 } })`.

### 2. Security Headers (`helmet`)

Applied globally in `src/main.ts`:
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: SAMEORIGIN`
- `X-XSS-Protection: 0` (modern best practice — rely on CSP)
- `Referrer-Policy: no-referrer`
- `Content-Security-Policy` — relaxed in dev (Swagger UI), strict defaults in prod
- `Strict-Transport-Security` — prod only (`max-age=31536000; includeSubDomains`)

### 3. Audit Logging

`AuditLogService` (`src/common/audit/`) emits structured JSON to the NestJS logger.

Events logged:

| Event | Where | Fields |
|---|---|---|
| `auth.login_success` | `AuthService.login` | actorId, actorRole, ip, userAgent, correlationId |
| `auth.login_failed` | `AuthService.login` | reason (user_not_found / invalid_password), ip, userAgent |
| `auth.register` | `AuthService.register` | actorId, actorRole |
| `order.created` | `OrdersService.createOrder` | actorId (userId), targetId (orderId) |

Fields never logged: raw JWT, passwords, payment card data.

### 4. Access Control Fix

`POST /products`, `PUT /products/:id`, `DELETE /products/:id` were **public**.
Now protected with `@UseGuards(JwtAuthGuard, RolesGuard)` + `@Roles(UserRole.ADMIN)`.

### 5. GraphQL Hardening

`playground` and `introspection` now respect `NODE_ENV`:
```ts
playground: process.env.NODE_ENV !== 'production',
introspection: process.env.NODE_ENV !== 'production',
```

### 6. Secrets Management

See `security-evidence/secret-flow-note.md`.

### 7. Transport / TLS

See `security-evidence/tls-note.md`.

---

## Backlog (not in scope of this HW)

- CAPTCHA / anomaly detection on login
- Refresh token mechanism
- JWT revocation (Redis allowlist)
- Email verification on registration
- Account lockout after N failed attempts
- Password complexity policy (currently only `minLength: 6`)
- gRPC mTLS between orders-service and payments-service
- Vault / AWS Secrets Manager for production secrets delivery
- WAF / CDN-level DDoS protection
- Automated security header smoke tests in CI
- GraphQL depth/complexity limiting
- Audit log shipping to external SIEM
