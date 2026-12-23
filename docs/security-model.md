# Security Model

## Trust boundaries

- `anon` and `authenticated` receive least-privilege Data API grants.
- `private` tables are not exposed and have no direct client access.
- The frontend must never receive the service-role key.
- A role from `auth.users.user_metadata`, invitation input, or the frontend is never authoritative.
- RLS policies restrict direct reads and writes.
- Privileged mutations must run in Edge Functions or trusted server code in later phases.

## Protected operations

Direct Data API writes remain denied for:

- Membership create/update/remove.
- Role assignment/revoke.
- Invitation create/revoke.
- Audit creation.
- Account status suspension/reactivation.
- Guest permit creation, listing, and revocation.

Apartment creation and activation/deactivation run through admin-checked transactional RPCs. In-app notification broadcasts also use an admin-checked RPC that writes recipient-owned notification rows and an audit record. Role provisioning is restricted to `service_role`; the remaining operations above require trusted transactional RPC or Edge Function implementation.

Residents can read only their own notification rows under RLS, mark those rows read, and receive realtime in-app updates while a resident page is open. Background/web-push delivery is not implemented.

## Suspension and token invalidation

Phase 1 establishes the profile status and authorization helper. Phase 2 must implement account suspension and session invalidation using Supabase Admin APIs. Existing refresh/access tokens should be revoked, and protected Edge Function operations must re-check active profile status and current role.

## Append-only audit

The audit table has no client insert/update/delete grants and no client RLS mutation policy. Audit creation is reserved for trusted server code. Passwords, refresh tokens, raw invitation tokens, push secrets, and private credentials must never be placed in audit metadata.

## Administrator provisioning

- Administrator accounts must be created by trusted server tooling, never public signup.
- `public.bootstrap_first_admin` is a one-time bootstrap; additional accounts are promoted only through `public.provision_admin_account`, which is executable only by `service_role`.
- The provisioning function requires an existing active Auth account and records an audit event. Passwords and service-role credentials must not be stored in database metadata or frontend assets.
- Public registration must always assign `user`.

## Apartment-number login and signup code

- The first resident enters an active apartment number, password, and the shared signup code. No email or SMS verification is part of registration or login.
- The code is stored only as a bcrypt hash in `private.signup_code_settings`; browser clients cannot read that table or call its configuration functions.
- Failed code checks are rate-limited per source address. The code itself is never written to auth metadata or logs.
- Registration runs through the `auth-admin` Edge Function. It verifies the code and apartment server-side, creates the user, and creates the active apartment membership.
- Supabase public signup is disabled to prevent bypassing the code-gated Edge Function.
- Supabase Auth requires an email or phone identifier for password authentication. The backend therefore creates a synthetic `.invalid` email alias derived from the apartment number; residents never enter or receive this address. It is not a contact email and no email is sent.
- The primary account continues to sign in with the apartment number. Invited family members sign in with the apartment number and their account name; each member has a distinct server-derived synthetic `.invalid` email alias and password.
- Invited members set their own password when accepting a single-use invitation. The owner chooses only the invitee name and owner/tenant membership type.
- The access code is stored as a bcrypt hash. Rotate it from the workspace with [set-signup-code.ps1](../scripts/set-signup-code.ps1); it prompts without echoing the code. An active apartment record must exist before registration.

## Frontend route guards

- Resident pages require a verified Supabase session, active profile, `user` role, and active apartment membership.
- The administration page requires a verified session, active profile, and `admin` role from `get_my_context`; local-storage flags and hard-coded demo credentials are not authorization.
- The guard hides page UI until verification completes and fails closed on verification errors.
- Admin reads are filtered by the existing admin-only RLS policies; writes go through RPCs that independently check `private.is_admin()`.
- Firebase Hosting serves static HTML publicly, so page guards do not protect HTML/JavaScript source. Never embed confidential data in frontend assets. All real records and privileged operations must be served through RLS-protected tables and server-validated Edge Functions/RPCs.
- Gate controls and activity statistics are unavailable until a trusted gate controller and event source are integrated. Guest links reveal no apartment or resident details; their token fragment is removed from browser history after page load. The guest switch remains disabled until a trusted controller is configured.

## Family invitations

- The `family-invitations` Edge Function has JWT gateway verification disabled for public link inspection and acceptance. Invitation creation independently validates the Supabase session and the database RPC confirms the caller is the active primary account.
- Invitation tokens are generated from 32 cryptographically random bytes. Their 32-byte SHA-256 digests are indexed; active links are also AES-GCM encrypted with an HKDF-derived key from the server-only `GUEST_TOKEN_ENCRYPTION_KEY`, allowing the primary account to recover an unexpired link without storing it in plaintext. Links are returned only to the active primary account, placed in URL fragments, removed from browser history when opened, and never written to audit metadata.
- The database enforces a 24-hour expiry and one-time acceptance. Accepted tokens are cleared immediately; expired encrypted copies are cleared when the owner loads invitation history. The trusted Edge Function creates the invited auth account only after checking the token, assigns the invited name and synthetic login alias, then calls a service-role-only RPC to atomically create the membership, mark acceptance, and append the audit event.
- Failed or expired invitations remain in the owner's history and the admin audit log; they are not rendered as active apartment members. The service-role key remains server-only.

## Guest passes

- The `guest-passes` Edge Function has JWT gateway verification disabled because public guests use a bearer token. Resident create/list/revoke actions independently validate the Supabase user session, active resident role, active membership, and active apartment.
- The Edge Function resolves the active resident apartment with one narrowly scoped, security-definer RPC rather than separate membership and apartment reads. The resident dashboard loads its pass list once after authentication, reuses it for the count and modal, and updates that in-memory snapshot after mutations.
- The database stores a 32-byte SHA-256 digest and an AES-GCM-encrypted copy of each randomly generated guest token. The encryption key is held only as the `GUEST_TOKEN_ENCRYPTION_KEY` Edge Function secret. Authenticated owners can retrieve valid links for copying; public guest validation returns no apartment, resident, or guest-name information. Guest links carry tokens in the URL fragment, and the page removes the fragment from browser history before making requests. Revocation clears the encrypted token while retaining the pass record and audit event. Existing tokens issued before encrypted storage cannot be recovered.
- The resident-context RPC performs its checks server-side and returns only the caller's active apartment ID; the Edge Function service role does not need direct membership or apartment reads.
- Guest validation returns no apartment, resident, or guest-name information. Passes expire at their creation-time deadline (maximum seven days), can be bulk-disabled or re-enabled, or permanently revoked by the issuing apartment. Revoked rows remain stored and generate admin-visible audit records, but are omitted from the resident guest list. At most 25 active passes can exist per apartment. A one-time pass is consumed when an open command is claimed; this does not prove that the physical gate opened.
- Gate commands are server-side only, rate-limited to one command per pass every 10 seconds, and require an HTTPS controller URL and server-held bearer token. The controller must accept a POST containing `command`, `request_id`, `guest_pass_id`, and `apartment_id`, then return a 2xx JSON response with `{"accepted":true}`. Acknowledgment means only that the controller accepted the request; it does not confirm the physical gate state.
- Configure `GATE_CONTROLLER_URL`, `GATE_CONTROLLER_TOKEN`, and `ALLOWED_APP_ORIGIN` as Edge Function secrets before enabling guest gate control. Never place the controller token in frontend configuration.

## Remaining phase risks

- Physical gate-event collection, gate control, and web-push delivery are not implemented; dashboard charts must not be interpreted as physical access activity.
- Admin dashboard read/write permissions and the new RPC grants must be re-tested whenever database policies or migrations change.
