# Transport Security / TLS Posture

## Traffic classification

| Traffic | Type | Protection |
|---|---|---|
| Client → API (`/api/v1/*`) | Public | TLS (terminated at edge) |
| Client → GraphQL (`/graphql`) | Public | TLS (terminated at edge) |
| API → PostgreSQL | Internal | TLS with cert validation (prod) |
| API → RabbitMQ | Internal | AMQPS (prod) |
| API → Payments gRPC | Internal | mTLS (target) / plaintext (dev) |

## Where TLS terminates

```
Internet
   │
   ▼
[nginx / AWS ALB]  ◄── TLS certificate (Let's Encrypt / ACM)
   │  (HTTP/2 + HSTS)
   │  Terminates TLS, adds:
   │    Strict-Transport-Security: max-age=31536000; includeSubDomains
   │    X-Forwarded-For: <client-ip>
   │    X-Forwarded-Proto: https
   ▼
[NestJS app :3000]  ◄── HTTP only (internal network, not exposed)
   │
   ├── PostgreSQL :5432  (SSL mode=require, prod)
   ├── RabbitMQ :5671    (AMQPS, prod)
   └── Payments gRPC :5000 (internal docker network)
```

## HTTP → HTTPS redirect

At the nginx / ALB edge:
```nginx
server {
    listen 80;
    return 301 https://$host$request_uri;
}
```
The NestJS app itself does not redirect (it only sees internal HTTP after TLS termination).

## HSTS

Sent by the NestJS app in production via `helmet`:
```
Strict-Transport-Security: max-age=31536000; includeSubDomains
```
In development, HSTS is disabled to allow `http://localhost`.

## X-Forwarded-For and rate limiting

`@nestjs/throttler` reads `request.ip` which Express resolves from `X-Forwarded-For` when `trust proxy` is enabled.

For production, add to `main.ts`:
```ts
app.getHttpAdapter().getInstance().set('trust proxy', 1);
```
This ensures the throttler uses the real client IP, not the proxy IP.

## Current state vs production target

| Concern | Current (dev) | Production target |
|---|---|---|
| TLS termination | None (localhost HTTP) | nginx reverse proxy or AWS ALB |
| Certificate | None | Let's Encrypt (via Certbot) or AWS ACM |
| HTTP → HTTPS | No redirect | nginx 301 redirect |
| HSTS | Off (dev) | `max-age=31536000; includeSubDomains` |
| DB SSL | `rejectUnauthorized: false` | `rejectUnauthorized: true` + CA cert |
| RabbitMQ | AMQP (dev) | AMQPS (prod) |
| gRPC | Plaintext (dev) | mTLS with mutual cert validation |
| trust proxy | Not set | `app.set('trust proxy', 1)` |
