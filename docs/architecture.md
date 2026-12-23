# Architecture and Repository Layout

## Repository layout

- `public/` is the Firebase Hosting root. Route HTML files remain at this level to preserve URLs.
- `public/assets/css/core/` contains shared styles; `public/assets/css/pages/` contains one stylesheet per route.
- `public/assets/js/core/` contains shared browser infrastructure; `pages/`, `resident/`, and `guest/` separate route and domain behavior.
- `public/assets/icons/` contains the favicon and installable-app icon set.
- `public/sw.js` stays at the Hosting root so its scope covers every route. Its precache list must stay synchronized with local asset paths.
- `supabase/functions/<name>/` contains Edge Functions; `supabase/migrations/` contains ordered schema changes.
- `tests/frontend/` validates asset layout and browser JavaScript; `tests/security/` contains database authorization tests.
- `docs/` contains architecture, schema, and security references; `scripts/` contains local operations.

The route HTML files hold page structure and the minimal early boot marker required before styles/auth checks. Page styles and application logic belong in their matching asset files.

## Current repository architecture

- `public/` is a Firebase-hosted PWA containing static route HTML and organized CSS/JavaScript assets.
- `firebase.json` serves `public/` and has no Supabase configuration.
- Resident and administration pages now verify Supabase Auth sessions and the protected role context before revealing their UI.
- The administration dashboard reads apartment, membership, profile, and broadcast-audit data from Supabase; apartment creation/status changes and in-app notification broadcasts use admin-checked database RPCs.
- Resident profile and apartment information are read from Supabase; notifications are recipient-scoped and delivered in-app through Realtime while a resident page is open.
- The primary apartment account can invite additional owners or tenants through `family-invitations`; invitation links expire after 24 hours, invited residents set their own password, and the member/invitation history is scoped to the apartment.
- Guest permits are issued and validated through a protected Supabase Edge Function; token digests are stored with server-encrypted copy links, and owner operations are scoped to the resident's active apartment. Physical gate control remains unavailable until an authenticated hardware integration is configured.
- Physical gate events are not collected, and no gate-control device/API is connected.
- Static HTML remains publicly downloadable. Route guards are a browser navigation control, not a server-side confidentiality boundary.
- `public/sw.js` caches static assets. It must not cache authenticated API responses or credentials.

## Architecture boundaries

The implementation remains a modular monolith:

- Supabase Auth owns identity and credential lifecycle.
- PostgreSQL owns relational integrity, protected roles, and apartment memberships.
- Supabase RLS enforces direct Data API authorization.
- Edge Functions and trusted database RPCs implement privileged workflows.
- The frontend receives only public/anonymous and user-scoped Supabase credentials.
- The service-role key is never shipped to browser or PWA code.

## Database ERD

```mermaid
erDiagram
  AUTH_USERS ||--o| PROFILES : "has"
  AUTH_USERS ||--o| PRIVATE_USER_ROLES : "has exactly one"
  AUTH_USERS ||--o{ APARTMENT_MEMBERS : "belongs to"
  APARTMENTS ||--o{ APARTMENT_MEMBERS : "contains"
  APARTMENTS ||--o{ FAMILY_INVITATIONS : "targets"
  AUTH_USERS ||--o{ FAMILY_INVITATIONS : "invites"
  AUTH_USERS ||--o{ ADMIN_INVITATIONS : "invites"
  AUTH_USERS ||--o{ NOTIFICATIONS : "receives"
  NOTIFICATIONS ||--o{ NOTIFICATION_OUTBOX : "has deliveries"
  AUTH_USERS ||--o{ NOTIFICATION_PREFERENCES : "configures"
  AUTH_USERS ||--o{ PUSH_SUBSCRIPTIONS : "owns"
  AUTH_USERS o|--o{ AUDIT_LOGS : "acts as"
```

## Relationship rules

- `profiles.id` is the primary key and must reference `auth.users.id`.
- `private.user_roles.user_id` is unique, so one account has exactly one role record.
- `apartments.unit_number` is unique after case/whitespace normalization.
- `apartment_members` has a partial unique index that allows at most one active membership per user.
- Each apartment can have at most one active primary account; active member login names are unique within their apartment.
- An active membership cannot reference a deactivated apartment.
- Family and administrator invitation token digests are 32 bytes; active family links also have server-encrypted ciphertext for owner recovery. Family links expire after 24 hours; accepted and expired invitation records remain available as owner/admin audit history.
- Guest bearer tokens are generated server-side and stored only as 32-byte SHA-256 digests; passes are apartment-scoped, time-limited, and revocable.
- Notifications, preferences, and push subscriptions are owned by a user.
- Audit logs are append-only; client SQL has no insert, update, or delete grant.

## Current scope boundaries

- Physical gate events are not collected, and no gate-control device/API is connected. A guest pass can submit a request, but this does not prove that a physical gate changed state.
- The primary account can create family invitations; other apartment members can view the active member list but cannot create invitations.
- Frontend route guards improve navigation but do not protect downloadable HTML. Authorization and data privacy must continue to be enforced by RLS, RPCs, and Edge Functions.
