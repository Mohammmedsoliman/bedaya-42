# Bedaya Gate 42

Static resident/admin PWA hosted by Firebase, with Supabase Auth, PostgreSQL, and Edge Functions for protected workflows.

## Project map

```text
public/                         Firebase Hosting root; public routes stay here
  index.html, auth.html, ...    Route entry points (keep URLs stable)
  admin/index.html              Admin route
  assets/
    css/
      core/                     Shared loading and foundation styles
      pages/                    Styles for one route per file
    icons/                      Favicon, PWA, and Apple touch icons
    js/
      core/                     Supabase config, auth guard, shared loading
      guest/                    Public guest-pass page behavior
      pages/                    Route-specific page behavior
      resident/                 Resident features shared across routes
  manifest.json                 PWA metadata
  sw.js                         Root-scoped service worker; keep at this path

supabase/
  functions/<function>/         Edge Function entry points
  migrations/                   Ordered database migrations
tests/
  frontend/                     Node built-in frontend structure checks
  security/                     pgTAP authorization tests
docs/                           Architecture, schema, and security guides
scripts/                        Local operational scripts
```

The HTML route files remain at the Hosting root so existing links, invitation URLs, and the service-worker scope do not change. Page CSS and JavaScript live in `public/assets` and are loaded by those route files.

## Local checks

- Run frontend structure, asset-path, manifest, and JavaScript syntax checks with `npm test` (Node.js 18+; no npm dependencies are required).
- Preview the site with `python -m http.server 5000 --directory public`.
- Database security tests use Supabase CLI/pgTAP; local database testing requires Docker.

## Change conventions

- Put shared browser infrastructure in `public/assets/js/core` or `public/assets/css/core`.
- Keep route-specific behavior/styles in `pages`, and cross-route domain features in `resident` or `guest`.
- Add new static files to `public/sw.js` when they must be available offline; bump `CACHE_NAME` when changing the precache set.
- Keep privileged database operations in RLS-protected SQL or Edge Functions. `public/assets/js/core/supabase-config.js` is browser-visible and may contain only public project configuration—never a service-role key.
- Keep `.env.local` and Supabase CLI state out of version control.

See [docs/architecture.md](./docs/architecture.md) for system boundaries and data relationships.
