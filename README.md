# HFP Backend — Home Financial Platform API

> NestJS REST API for the Home Financial Platform — a multi-tenant household financial management system.

## Tech Stack

- **Framework:** NestJS 11, TypeScript
- **ORM:** TypeORM + PostgreSQL
- **Auth:** JWT (passport-jwt), bcrypt, RBAC with guards
- **Cache:** Redis (cache-manager)
- **Queue:** Bull + Redis
- **Docs:** Swagger/OpenAPI (auto-generated)
- **Tests:** Jest (unit + e2e + testcontainers)
- **Logging:** Winston

## Modules

| Module | Description |
|---|---|
| auth | JWT authentication + RBAC |
| users | User management |
| households | Multi-tenant household management |
| accounts | Financial accounts |
| expenses | Expense tracking |
| loans | Loan/BNPL management |
| goals | Savings goals |
| insights | AI-driven financial insights |
| simulations | Financial simulations |
| jobs | Background job processing |
| notifications | Push notifications |
| onboarding | User onboarding flow |
| feature-toggles | Feature flag service |

## Getting Started

```bash
npm install
npm run start:dev
```

Requires PostgreSQL and Redis. See `.env.example` for required environment variables.

## Testing

```bash
npm test          # Unit tests
npm run test:e2e  # E2E tests
```
