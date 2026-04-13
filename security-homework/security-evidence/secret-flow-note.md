# Secrets Management

## Where secrets live

| Secret | Dev | Stage | Prod (target) |
|---|---|---|---|
| `JWT_SECRET` | `.env` (local, gitignored) | CI env var (GitHub Actions secret) | AWS Secrets Manager / K8s Secret |
| `DB_PASSWORD` | `.env` | CI env var | AWS RDS IAM auth or K8s Secret |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | `.env` | CI env var | EC2/ECS IAM role (no static key) |
| `RABBITMQ_URL` | `.env` | CI env var | K8s Secret / AWS MQ |
| `PAYMENTS_GRPC_URL` | `.env` | CI env var | K8s ConfigMap (non-secret URL) |

## How they reach runtime

```
Developer machine:
  .env  ──►  ConfigModule.forRoot()  ──►  ConfigService  ──►  modules

CI/CD (GitHub Actions):
  repository secret  ──►  ${{ secrets.JWT_SECRET }}  ──►  docker run -e ...

Production (target):
  AWS Secrets Manager  ──►  ECS task definition env injection
                        or
  K8s Secret           ──►  Pod env vars via envFrom
```

## What must never be logged

The `AuditLogService` does **not** log:
- Raw JWT tokens
- Passwords or password hashes
- AWS credentials
- Full payment card data

Enforced by design: only structured fields (`actorId`, `targetId`, `outcome`, etc.) are logged.

## .gitignore enforcement

`.env`, `.env.*.local` are listed in `.gitignore`.
`git ls-files --error-unmatch .env` returns non-zero → file is not tracked.

## Rotation strategy

| Secret | Rotation | Trigger |
|---|---|---|
| `JWT_SECRET` | Manual, rolling restart | Every 90 days or on suspected leak. Rotate value → redeploy → existing tokens invalid after TTL (1h) |
| `DB_PASSWORD` | Manual or RDS managed | Every 90 days or on personnel change |
| `AWS_SECRET_ACCESS_KEY` | Eliminate static keys via IAM role | On every new deploy environment |
| RabbitMQ password | Manual via management UI | On personnel change |

## Current state vs production target

| Concern | Current | Production target |
|---|---|---|
| Storage | Local `.env` | AWS Secrets Manager / K8s Secrets |
| Delivery | `ConfigModule` reads env | ECS task env injection / K8s envFrom |
| Rotation | Manual | Automated via AWS Secrets Manager rotation |
| Audit trail | None | CloudTrail / K8s audit |
| Static AWS keys | Yes (dev only) | IAM Instance Role (no static key) |
