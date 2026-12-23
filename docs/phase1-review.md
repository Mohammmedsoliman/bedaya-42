# Phase 1 Review Report

## Current architecture findings

- Firebase Hosting currently serves only static PWA assets.
- The repository has no Supabase configuration or database migrations.
- `auth.html` contains demo-only login/signup logic using `localStorage`.
- Its "secret code" and password state are browser-side and are not authentication security controls.
- `index.html` also contains demo gate, guest, family, and alert state.

## Implemented

- Supabase project skeleton.
- Private role schema and protected role table.
- Public profile, apartment, membership, invitation, notification, and audit foundation.
- Database constraints and indexes.
- Safe authorization-definer helpers.
- RLS baseline.
- Least-privilege SQL grant baseline.
- Last-active-administrator role-change guard.
- Deactivated-apartment membership guard.
- Profile status update guard.
- Append-only audit baseline.
- Architecture, schema, and security documentation.

## Tested

- No runtime SQL test has been run because Supabase CLI, Docker, PostgreSQL, and `psql` are not available in the current environment.
- Migration syntax and policy behavior require local or hosted verification.

## Untested

- Supabase migration execution.
- RLS as authenticated/anonymous test users.
- Supabase Realtime publication.
- Invitation lifecycle and race conditions.
- Auth-trigger integration.
- Existing-session suspension invalidation.
- Last-admin protection against SQL role changes.

## External configuration required

- Create/select the Supabase project.
- Configure Auth URL and redirect settings.
- Configure SMTP/email and password policies.
- Provision environment variables.
- Install and run Supabase CLI for local migration testing.
- Define and execute a reviewed first-administrator procedure.

## Remaining security risks

- The existing demo login screen must not be considered authentication.
- Browser-only state can be modified and cannot establish authorization.
- The frontend may contain demo gate-control code; it remains out of scope and must not be connected to a backend.
- The migration does not yet provide privilege mutation RPCs or Edge Functions.
- No automated RLS/security test suite exists yet.
- Production readiness is not claimed; implementation and verification stop after Phase 1.
