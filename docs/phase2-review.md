# Phase 2 Review Report

## Implemented

- Supabase Auth trigger for every new auth account.
- Automatic `profile` and `user` role creation.
- Default user role regardless of public registration metadata.
- Private role and profile authorization context.
- Trusted first-administrator bootstrap RPC.
- Administrator-only account status RPC.
- Suspended/active profile state enforced by authorization helpers.
- Last-active-administrator protection for role/profile changes.
- Zod-validated auth admin Edge Function.
- Access-token validation before privileged actions.
- Auth account ban duration updates for suspension/reactivation.
- Signup-code-validated resident creation and apartment membership assignment.
- Apartment-number/password login with no email or SMS verification.
- Bcrypt-hashed signup code with per-source failed-attempt lockout.
- Public Supabase Auth signup disabled to prevent bypassing the code check.

## Security boundaries

- Public registration cannot submit or assign `admin`.
- The role table is outside the public Data API.
- The bootstrap RPC is executable only by `service_role`.
- Bootstrap access additionally requires `IAM_BOOTSTRAP_SECRET`.
- `admin_set_account_status` requires an active administrator JWT.
- A suspended administrator is not considered an active administrator.
- No passwords or service-role credentials are stored in database metadata.

## External configuration

- Configure `IAM_BOOTSTRAP_SECRET` and allowed frontend origin.
- Deploy and configure the `auth-admin` Edge Function.
- Provision the first administrator with the trusted bootstrap procedure.
- Add active apartment records before residents can register.

## Tested

- The live Supabase Auth settings endpoint responds successfully.
- All four migration versions are recorded and the database reports up to date.
- The hosted auth trigger and status/last-admin triggers are present.
- Anonymous access to `profiles` and `get_my_context` is rejected.
- Public Auth signup is disabled and direct signup is rejected with HTTP 422.
- The deployed registration function rejects an invalid/unconfigured code with HTTP 403.
- No auth user was created by the rejected registration test.
- Anonymous callers cannot configure or read the signup-code hash.
- The `auth-admin` Edge Function type-checks and its registration flow deploys.
- The auth page JavaScript parses, and the signup-code PowerShell script parses.

## Untested

- Successful resident registration and login: no signup code or active apartment records are configured yet.
- Access/refresh token invalidation after GoTrue ban.
- Bootstrap race/concurrency.
- RLS test accounts and role revocation.

## Known limitations

- Supabase Auth sessions may require additional explicit revocation verification with the project version.
- The account-status RPC and trigger stop direct application operations, but all clients must also re-check `get_my_context`.
- Password reset is an administrative operation and is not implemented in the resident UI.
- No invitation workflow is implemented yet.
- The shared code is configured as a bcrypt hash and can be rotated using `scripts/set-signup-code.ps1`.
- The `apartments` table currently has zero active apartments, so no apartment can register until the real units are entered.
- Phone is collected as contact data only; no SMS verification is used.
- Login uses apartment number and password; one active login account per apartment is enforced.
- Supabase Auth requires an email or phone identifier internally. The server uses a synthetic `.invalid` alias derived from the apartment, but does not collect or send email.
