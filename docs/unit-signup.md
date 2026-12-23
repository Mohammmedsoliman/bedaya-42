# Resident signup and login

## Resident flow

1. The resident enters their name, apartment number, contact phone, password, and the shared signup code.
2. `auth-admin` verifies the code on the server against a bcrypt hash held in the private database schema.
3. The apartment must exist and be active, and must not already have an active account.
4. The backend creates the Supabase Auth user and primary owner membership. The user is assigned the default `user` role.
5. The primary account logs in with apartment number and password. Invited family members log in with apartment number, account name, and their own password. No email or SMS is collected or sent.

Direct Supabase public signup is disabled; resident accounts can only be created through the code-checking Edge Function.

Supabase Auth password login only accepts email or phone identifiers. To preserve apartment-number login without collecting an email, the backend creates an internal synthetic address under `.invalid`; it is never displayed to the resident, used for mail, or supplied by the resident. Invited family members use a deterministic server-derived alias based on their apartment and normalized account name.

## Configure the shared signup code

Run the local PowerShell script and enter the existing code at its hidden prompt:

```powershell
.\scripts\set-signup-code.ps1
```

The script sends the code over HTTPS to the trusted Edge Function, which stores only a bcrypt hash. The code is not put in the browser bundle, shell command history, application logs, or `auth.users` metadata. The `IAM_BOOTSTRAP_SECRET` in ignored `.env.local` authorizes this configuration action.

The access code is configured. The `apartments` table must also contain active apartment numbers before residents can register.

The `auth-admin` Edge Function allows the two Firebase Hosting origins and the local development origins `http://127.0.0.1:5500` and `http://localhost:5500` for CORS.

## Data-model constraint

The primary account remains unique per apartment. Active family members have unique normalized account names within the apartment and can be invited by the primary account through a single-use link that expires after 24 hours.
