# Database Schema

## Private schema

`private.user_roles`

| Column | Purpose |
|---|---|
| `user_id` | One role record per authenticated account |
| `role` | Exactly `admin` or `user` |
| `created_at` | Role creation time |
| `created_by` | Trusted actor who assigned the role |

The private schema is excluded from the Data API and direct grants are revoked for `anon` and `authenticated`.

## Public tables

| Table | Purpose |
|---|---|
| `profiles` | Account profile and active/suspended status |
| `apartments` | Building apartment records |
| `apartment_members` | User-to-apartment membership, stable apartment login name, owner/tenant type, and primary-account marker |
| `family_invitations` | Hashed single-use family tokens, encrypted recovery links, inviter, expiry, acceptance history, and member type |
| `guest_passes` | Apartment-scoped guest links with hashed bearer tokens, encrypted copy links, expiry, bulk disable, one-time use, revocation, and gate-command throttling |
| `admin_invitations` | Administrator invitations |
| `notifications` | Persisted in-app notifications |
| `notification_preferences` | Per-event user preferences |
| `push_subscriptions` | PWA Web Push endpoints and secrets |
| `notification_outbox` | Push/in-app delivery tracking |
| `audit_logs` | Append-only security and administrative events |

## Key constraints

- One role row per user.
- One active apartment membership per user.
- At most one active primary account per apartment; active member login names are unique within an apartment.
- Apartment unit numbers are unique.
- Active memberships require active apartments.
- Profile status is restricted to `active` or `suspended`.
- Invitation token digests are exactly 32 bytes and indexed uniquely. Active family links have 71-byte AES-GCM ciphertext; family invitations expire after 24 hours and remain recorded after expiry or acceptance.
- Guest pass token digests are exactly 32 bytes and indexed uniquely; no browser role has direct table access.
- Guest pass validity requires a non-revoked, enabled, unexpired pass for an active apartment and an active issuing resident membership. The creation workflow caps validity at seven days and 25 active passes per apartment; one-time passes are consumed by the first authorized open command.
- Notification and audit JSON metadata must be JSON objects.
- Residents can select and mark read only their own notifications; broadcasts are written by the admin RPC and published to Supabase Realtime. Web-push delivery is not implemented.

## Security-definer helpers

- `private.is_admin()`
- `private.is_active_user()`
- `private.can_access_apartment(uuid)`

All use `set search_path = ''`, schema-qualified names, and restricted execution grants.

## Migration

Apply migrations with the Supabase CLI:

```bash
supabase db push
```

This requires an authenticated CLI session and must not use the service-role key on a developer workstation for routine migrations.
