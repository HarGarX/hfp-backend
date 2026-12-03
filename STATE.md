# HFP Backend — Project State

**Status:** In Progress (~85% complete)  
**Last updated:** 2026-12-03

## What's Been Built

- Sprint 1 complete:
  - Auth module (JWT + RBAC with JwtAuthGuard, HouseholdGuard, RolesGuard)
  - Users, households, accounts, expenses, loans, goals modules
  - TypeORM + PostgreSQL with migrations and seeds
  - Swagger/OpenAPI documentation
  - Winston structured logging
- 730 tests passing (62.5% coverage)
- Auth refactored from Keycloak to local JWT (bcrypt + RBAC)

## Known Issues / Blockers

- Sprint 2 in progress: simulations, insights, notifications, feature-toggles modules

## Next Steps

1. Complete Sprint 2 modules (simulations, insights, notifications, feature-toggles)
2. Increase test coverage to 80%+
3. Begin integration with frontend
4. Set up staging/production deployment
