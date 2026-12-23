import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const publicRoot = path.join(repositoryRoot, 'public');
const pageFiles = [
  ...fs.readdirSync(publicRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => path.join(publicRoot, entry.name)),
  path.join(publicRoot, 'admin', 'index.html'),
  path.join(publicRoot, 'admin', 'settings.html'),
  path.join(publicRoot, 'admin', 'payments.html'),
  path.join(publicRoot, 'admin', 'audit-logs.html')
];

function localAssetPath(pagePath, reference) {
  const pageUrl = new URL(
    `/${path.relative(publicRoot, pagePath).split(path.sep).join('/')}`,
    'https://bedaya.local'
  );
  const assetUrl = new URL(reference, pageUrl);
  if (assetUrl.origin !== pageUrl.origin) return null;
  return path.join(publicRoot, decodeURIComponent(assetUrl.pathname).replace(/^\/+/, ''));
}

test('all pages keep route HTML free of inline styles and page logic', () => {
  for (const pagePath of pageFiles) {
    const source = fs.readFileSync(pagePath, 'utf8');
    assert.doesNotMatch(source, /<style\b/i, `${path.relative(publicRoot, pagePath)} has inline CSS`);

    for (const match of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const [, attributes, body] = match;
      if (/\bsrc\s*=/.test(attributes) || !body.trim()) continue;
      assert.ok(
        body.length < 200,
        `${path.relative(publicRoot, pagePath)} has inline page logic; keep only the early boot marker`
      );
    }
  }
});

test('page scripts do not block HTML parsing', () => {
  for (const pagePath of pageFiles) {
    const source = fs.readFileSync(pagePath, 'utf8');
    for (const match of source.matchAll(/<script\b([^>]*)>/gi)) {
      const [, attributes] = match;
      if (!/\bsrc\s*=/.test(attributes) || /\bpage-loading\.js/.test(attributes)) continue;
      assert.match(
        attributes,
        /\bdefer\b/i,
        `${path.relative(publicRoot, pagePath)} should defer non-critical scripts`
      );
    }
  }
});

test('all local HTML stylesheets, scripts, icons, and manifests resolve', () => {
  for (const pagePath of pageFiles) {
    const source = fs.readFileSync(pagePath, 'utf8');
    for (const match of source.matchAll(/<(script|link)\b([^>]*)>/gi)) {
      const [, tag, attributes] = match;
      const rel = attributes.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
      const reference = tag.toLowerCase() === 'script'
        ? attributes.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]
        : /^(stylesheet|manifest|icon|apple-touch-icon|mask-icon)$/.test(rel ?? '')
          ? attributes.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]
          : null;
      if (!reference) continue;

      const assetPath = localAssetPath(pagePath, reference);
      if (!assetPath) continue;
      assert.ok(
        fs.existsSync(assetPath),
        `${path.relative(publicRoot, pagePath)} references missing ${reference}`
      );
    }
  }
});

test('PWA manifest icons and service-worker precache entries exist', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(publicRoot, 'manifest.json'), 'utf8'));
  for (const icon of manifest.icons) {
    const iconPath = localAssetPath(path.join(publicRoot, 'manifest.json'), icon.src);
    assert.ok(iconPath && fs.existsSync(iconPath), `Missing manifest icon ${icon.src}`);
  }

  const serviceWorkerPath = path.join(publicRoot, 'sw.js');
  const serviceWorker = fs.readFileSync(serviceWorkerPath, 'utf8');
  const precache = serviceWorker.match(/const STATIC_ASSETS = \[([\s\S]*?)\];/)?.[1];
  assert.ok(precache, 'Service-worker static asset list is missing');

  for (const [, reference] of precache.matchAll(/['"]([^'"]+)['"]/g)) {
    const assetPath = localAssetPath(serviceWorkerPath, reference);
    assert.ok(assetPath && fs.existsSync(assetPath), `Missing precache asset ${reference}`);
  }
});

test('all pages load the shared service-worker update client', () => {
  for (const pagePath of pageFiles) {
    const source = fs.readFileSync(pagePath, 'utf8');
    assert.match(
      source,
      /service-worker-client\.js/,
      `${path.relative(publicRoot, pagePath)} must check for app updates`
    );
  }
});

test('Firebase revalidates app documents, code, manifest, and service worker', () => {
  const config = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'firebase.json'), 'utf8'));
  const rules = config.hosting.headers;
  const expectedSources = ['sw.js', '**/*.html', '**/*.js', '**/*.css', 'manifest.json'];

  for (const source of expectedSources) {
    const rule = rules.find((entry) => entry.source === source);
    assert.ok(rule, `Missing cache header rule for ${source}`);
    assert.ok(
      rule.headers.some((header) =>
        header.key.toLowerCase() === 'cache-control' &&
        header.value === 'no-cache, must-revalidate'
      ),
      `${source} must be revalidated before the browser reuses it`
    );
  }
});

test('service worker refreshes app code online and keeps cached fallbacks offline', async () => {
  const serviceWorkerPath = path.join(publicRoot, 'sw.js');
  const source = fs.readFileSync(serviceWorkerPath, 'utf8');
  const listeners = {};
  const cachedResponses = new Map();
  const networkCalls = [];
  let online = true;
  const networkResponse = {
    body: 'fresh',
    ok: true,
    type: 'basic',
    clone() {
      return this;
    }
  };

  function cacheKey(request) {
    return typeof request === 'string'
      ? new URL(request, 'https://bedaya.local/sw.js').href
      : request.url;
  }

  const cache = {
    addAll: async () => {},
    put: async (request, response) => {
      cachedResponses.set(cacheKey(request), response);
    },
    match: async (request) => cachedResponses.get(cacheKey(request))
  };
  const context = {
    URL,
    caches: {
      open: async () => cache,
      match: async (request) => cache.match(request),
      keys: async () => [],
      delete: async () => true
    },
    fetch: async (request, options) => {
      networkCalls.push({ request, options });
      if (!online) throw new Error('offline');
      return networkResponse;
    },
    self: {
      location: { origin: 'https://bedaya.local' },
      addEventListener: (name, callback) => {
        listeners[name] = callback;
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {} }
    },
    console: { warn() {} }
  };

  vm.runInNewContext(source, context, { filename: serviceWorkerPath });
  const appScriptRequest = {
    method: 'GET',
    mode: 'same-origin',
    url: 'https://bedaya.local/assets/js/pages/index.js',
    headers: { get: () => null }
  };
  let responsePromise;
  listeners.fetch({
    request: appScriptRequest,
    respondWith: (response) => {
      responsePromise = response;
    }
  });

  assert.equal(await responsePromise, networkResponse);
  assert.equal(networkCalls[0].options.cache, 'no-cache');
  assert.equal(
    cachedResponses.get(appScriptRequest.url),
    networkResponse,
    'successful network responses should replace cached app code'
  );

  online = false;
  const cachedScript = { body: 'cached', type: 'basic' };
  cachedResponses.set(appScriptRequest.url, cachedScript);
  listeners.fetch({
    request: appScriptRequest,
    respondWith: (response) => {
      responsePromise = response;
    }
  });
  assert.equal(await responsePromise, cachedScript, 'cached code should remain available offline');

  const cachedIndex = { body: 'offline app', type: 'basic' };
  cachedResponses.set('https://bedaya.local/index.html', cachedIndex);
  listeners.fetch({
    request: {
      ...appScriptRequest,
      mode: 'navigate',
      url: 'https://bedaya.local/payments.html',
      headers: { get: () => 'text/html' }
    },
    respondWith: (response) => {
      responsePromise = response;
    }
  });
  assert.equal(await responsePromise, cachedIndex, 'offline navigation should fall back to the app shell');
});

test('service-worker client checks on entry and reloads a controlled page only once per update', async () => {
  const clientPath = path.join(publicRoot, 'assets', 'js', 'core', 'service-worker-client.js');
  const source = fs.readFileSync(clientPath, 'utf8');
  const serviceWorkerListeners = {};
  const documentListeners = {};
  const windowListeners = {};
  let registrationUrl;
  let registrationOptions;
  let updateCalls = 0;
  let reloadCalls = 0;

  const registration = {
    update: async () => {
      updateCalls += 1;
    }
  };
  const context = {
    URL,
    console: { error() {}, warn() {} },
    document: {
      currentScript: { src: 'https://bedaya.local/assets/js/core/service-worker-client.js?v=1' },
      visibilityState: 'visible',
      addEventListener: (name, callback) => {
        documentListeners[name] = callback;
      }
    },
    navigator: {
      serviceWorker: {
        controller: {},
        addEventListener: (name, callback) => {
          serviceWorkerListeners[name] = callback;
        },
        register: async (url, options) => {
          registrationUrl = url;
          registrationOptions = options;
          return registration;
        }
      }
    },
    window: {
      location: {
        href: 'https://bedaya.local/admin/index.html',
        reload: () => {
          reloadCalls += 1;
        }
      },
      addEventListener: (name, callback) => {
        windowListeners[name] = callback;
      },
      setInterval: () => 1,
      clearInterval() {}
    }
  };

  vm.runInNewContext(source, context, { filename: clientPath });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(registrationUrl, 'https://bedaya.local/sw.js');
  assert.equal(registrationOptions.updateViaCache, 'none');
  assert.equal(updateCalls, 1, 'should check for updates on initial entry');

  context.document.visibilityState = 'hidden';
  serviceWorkerListeners.controllerchange();
  assert.equal(reloadCalls, 0, 'must defer reload while the app is hidden');

  context.document.visibilityState = 'visible';
  documentListeners.visibilitychange();
  assert.equal(reloadCalls, 1, 'should reload after the new worker takes control');
  serviceWorkerListeners.controllerchange();
  assert.equal(reloadCalls, 1, 'must not reload repeatedly for the same page');

  const firstVisitListeners = {};
  let firstVisitReloads = 0;
  const firstVisit = {
    URL,
    console: { error() {}, warn() {} },
    document: {
      currentScript: context.document.currentScript,
      visibilityState: 'visible',
      addEventListener: () => {}
    },
    navigator: {
      serviceWorker: {
        controller: null,
        addEventListener: (name, callback) => {
          firstVisitListeners[name] = callback;
        },
        register: async () => registration
      }
    },
    window: {
      location: {
        href: context.window.location.href,
        reload: () => {
          firstVisitReloads += 1;
        }
      },
      addEventListener: () => {},
      setInterval: () => 1,
      clearInterval() {}
    }
  };
  vm.runInNewContext(source, firstVisit, { filename: clientPath });
  await new Promise((resolve) => setImmediate(resolve));
  firstVisitListeners.controllerchange();
  assert.equal(firstVisitReloads, 0, 'must not reload on first service-worker installation');
});

test('Tajawal font files are local and keep their redistribution license', () => {
  const fontStylesheet = path.join(publicRoot, 'assets', 'css', 'core', 'fonts.css');
  const source = fs.readFileSync(fontStylesheet, 'utf8');
  const fontDirectory = path.join(publicRoot, 'assets', 'fonts');

  for (const [, reference] of source.matchAll(/url\(["']?([^)"']+)["']?\)/g)) {
    const fontPath = path.resolve(path.dirname(fontStylesheet), reference);
    assert.ok(fontPath.startsWith(fontDirectory), `Font must remain locally hosted: ${reference}`);
    assert.ok(fs.existsSync(fontPath), `Missing local font ${reference}`);
  }

  const license = fs.readFileSync(path.join(fontDirectory, 'OFL.txt'), 'utf8');
  assert.match(license, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(license, /Copyright 2018 Boutros International/);
});

test('browser JavaScript files parse', () => {
  const javascriptRoot = path.join(publicRoot, 'assets', 'js');
  const pending = [javascriptRoot];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(entryPath);
      else if (entry.isFile() && entry.name.endsWith('.js')) {
        new vm.Script(fs.readFileSync(entryPath, 'utf8'), { filename: entryPath });
      }
    }
  }
});

test('resident auth verification returns the server-verified dashboard with role and membership', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'core', 'auth-guard.js');
  const calls = [];
  let signedOut = false;
  const context = {
    user_id: 'resident-id',
    role: 'user',
    profile_status: 'active',
    apartment_id: 'apartment-id',
    resident_dashboard: { user_id: 'resident-id', unit_number: '402' }
  };
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'resident-id' } } },
        error: null
      }),
      getUser: async () => {
        throw new Error('Remote getUser should not be required for page verification');
      },
      signOut: async () => {
        signedOut = true;
        return { error: null };
      }
    },
    rpc: async (name) => {
      calls.push(name);
      return { data: context, error: null };
    },
    from: () => {
      throw new Error('Membership should come from the server-verified context');
    }
  };
  const documentElement = {
    dataset: {},
    classList: { remove() {} },
    removeAttribute() {}
  };
  const vmContext = {
    window: {
      supabase: {},
      SUPABASE_CONFIG: { url: 'https://bedaya.local', publishableKey: 'public-key' },
      bidayaSupabase: client,
      location: {
        pathname: '/index.html',
        search: '',
        hash: '',
        href: 'https://bedaya.local/index.html',
        replace() {}
      },
      addEventListener() {},
      setTimeout,
      clearTimeout
    },
    document: {
      documentElement,
      addEventListener() {}
    },
    URL,
    console
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), vmContext, { filename: scriptPath });
  const resident = await vmContext.window.BidayaAuthGuard.requireResident();

  assert.deepEqual(calls, ['get_my_context']);
  assert.equal(resident.user.id, 'resident-id');
  assert.equal(resident.apartmentId, 'apartment-id');
  assert.deepEqual(
    JSON.parse(JSON.stringify(resident.context.resident_dashboard)),
    { user_id: 'resident-id', unit_number: '402' }
  );
  assert.equal(signedOut, false);

  context.user_id = 'different-user-id';
  const verified = await vmContext.window.BidayaAuthGuard.getVerifiedContext();
  assert.equal(verified, null);
  assert.equal(signedOut, true);
});

test('resident auth redirect preserves the requested page once and stops on the login page', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'core', 'auth-guard.js');
  let pathname = '/public/family.html';
  let href = 'https://bedaya.local/public/family.html';
  const redirects = [];
  const client = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      signOut: async () => ({ error: null })
    }
  };
  const vmContext = {
    window: {
      supabase: {},
      SUPABASE_CONFIG: { url: 'https://bedaya.local', publishableKey: 'public-key' },
      bidayaSupabase: client,
      location: {
        get pathname() { return pathname; },
        get href() { return href; },
        search: '',
        hash: '',
        replace: (url) => redirects.push(url)
      },
      addEventListener() {},
      setTimeout,
      clearTimeout
    },
    document: {
      documentElement: { dataset: {}, classList: { remove() {} }, removeAttribute() {} },
      addEventListener() {}
    },
    URL,
    console
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), vmContext, { filename: scriptPath });
  await vmContext.window.BidayaAuthGuard.requireResident();

  assert.equal(redirects.length, 1);
  const loginUrl = new URL(redirects[0]);
  assert.equal(loginUrl.pathname, '/public/auth.html');
  assert.equal(loginUrl.searchParams.get('next'), '/public/family.html');

  pathname = '/public/auth.html';
  href = loginUrl.href;
  await vmContext.window.BidayaAuthGuard.requireResident();
  assert.equal(redirects.length, 1);
});

test('resident auth guard revalidates pages restored from the browser back-forward cache', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'core', 'auth-guard.js');
  const calls = [];
  const windowListeners = {};
  const classes = new Set(['auth-pending', 'page-loading']);
  const documentElement = {
    dataset: { authRoute: 'resident' },
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name))
    },
    setAttribute() {},
    removeAttribute() {}
  };
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'resident-id' } } },
        error: null
      }),
      signOut: async () => ({ error: null })
    },
    rpc: async (name) => {
      calls.push(name);
      return {
        data: {
          user_id: 'resident-id',
          role: 'user',
          profile_status: 'active',
          apartment_id: 'apartment-id'
        },
        error: null
      };
    }
  };
  const vmContext = {
    window: {
      supabase: {},
      SUPABASE_CONFIG: { url: 'https://bedaya.local', publishableKey: 'public-key' },
      bidayaSupabase: client,
      location: { reload() {} },
      addEventListener: (name, listener) => { windowListeners[name] = listener; },
      setTimeout,
      clearTimeout
    },
    document: {
      documentElement,
      addEventListener() {},
      visibilityState: 'visible'
    },
    URL,
    console
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), vmContext, { filename: scriptPath });
  await windowListeners.pageshow({ persisted: true });

  assert.deepEqual(calls, ['get_my_context']);
  assert.equal(classes.has('auth-pending'), false);
  assert.equal(classes.has('page-loading'), false);
});

test('resident auth guard reloads a restored error screen instead of leaving it stale', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'core', 'auth-guard.js');
  const windowListeners = {};
  let reloads = 0;
  const documentElement = {
    dataset: { authRoute: 'resident', authGuardFailed: 'true' },
    classList: { add() {}, remove() {} },
    setAttribute() {},
    removeAttribute() {}
  };
  const vmContext = {
    window: {
      supabase: {},
      SUPABASE_CONFIG: { url: 'https://bedaya.local', publishableKey: 'public-key' },
      bidayaSupabase: {},
      location: { reload: () => { reloads += 1; } },
      addEventListener: (name, listener) => { windowListeners[name] = listener; },
      setTimeout,
      clearTimeout
    },
    document: { documentElement, addEventListener() {} },
    URL,
    console
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), vmContext, { filename: scriptPath });
  await windowListeners.pageshow({ persisted: true });

  assert.equal(reloads, 1);
});

test('family login aliases use the same normalized unit and account name identity', async () => {
  const identityPath = path.join(publicRoot, 'assets', 'js', 'core', 'account-identity.js');
  const context = {
    window: {},
    crypto: webcrypto,
    TextEncoder
  };
  vm.runInNewContext(fs.readFileSync(identityPath, 'utf8'), context, { filename: identityPath });
  const identity = context.window.BidayaAccountIdentity;

  const actual = await identity.familyAuthEmail(' 402 ', '  محمد   علي ');
  const expectedHash = createHash('sha256')
    .update('402\u0000محمد علي')
    .digest('hex');
  assert.equal(actual, `member-${expectedHash}@login.bedaya.invalid`);
  assert.equal(actual, await identity.familyAuthEmail('402', 'محمد علي'));
  assert.notEqual(actual, await identity.familyAuthEmail('403', 'محمد علي'));
  assert.deepEqual(
    JSON.parse(JSON.stringify(identity.parseLoginIdentifier('402 | محمد علي'))),
    { unitNumber: '402', accountName: 'محمد علي' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(identity.parseLoginIdentifier('402+محمد علي'))),
    { unitNumber: '402', accountName: 'محمد علي' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(identity.parseLoginIdentifier('402'))),
    { unitNumber: '402', accountName: '' }
  );
  assert.equal(identity.parseLoginIdentifier('402 | '), null);
});

test('signup supports single or dynamically added apartments with distinct numbers', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'pages', 'auth.js');
  const signupPage = fs.readFileSync(path.join(publicRoot, 'auth.html'), 'utf8');
  assert.match(signupPage, /id="singleApartmentChoice"/);
  assert.match(signupPage, /id="multipleApartmentChoice"/);
  assert.match(signupPage, /id="suAddApartmentBtn"/);
  assert.doesNotMatch(signupPage, /id="suSecondUnit"/);
  const listeners = new Map();
  const elements = new Map();
  const registrationRequests = [];
  const getElement = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        value: '',
        textContent: '',
        innerHTML: '',
        style: {},
        dataset: {},
        attributes: {},
        classList: {
          add() {},
          remove() {},
          toggle() {}
        },
        addEventListener(type, listener) {
          listeners.set(`${id}:${type}`, listener);
        },
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        focus() {}
      });
    }
    return elements.get(id);
  };
  const context = {
    document: {
      documentElement: {
        setAttribute() {},
        classList: { add() {} }
      },
      getElementById: getElement,
      querySelectorAll: () => []
    },
    window: {
      BidayaAuthGuard: {
        client: {
          functions: {
            invoke: async (name, options) => {
              registrationRequests.push({ name, options });
              return { data: { user_ids: ['user-402', 'user-403'] }, error: null };
            }
          }
        }
      },
      location: { search: '', replace() {} }
    },
    localStorage: {
      getItem(key) {
        return key === 'bidaya_onboarded' ? 'true' : null;
      },
      setItem() {}
    },
    lucide: { createIcons() {} },
    clearTimeout() {},
    setTimeout() {
      return 1;
    },
    URLSearchParams,
    Intl,
    console
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), context, { filename: scriptPath });
  listeners.get('goSignupBtn:click')();

  const submit = () => listeners.get('signupForm:submit')({ preventDefault() {} });
  const click = (id) => listeners.get(`${id}:click`)();
  await submit();
  assert.equal(getElement('suNameError').textContent, 'اكتب اسمك ثنائي على الأقل (مثال: محمود علي)');
  getElement('suName').value = 'Test Resident';
  await submit();
  assert.equal(getElement('signupStepLabel').textContent, 'خطوة 2 من 6');
  await submit();
  assert.equal(getElement('suOwnershipError').textContent, 'اختار شقة واحدة أو أكتر من شقة للمتابعة');
  click('multipleApartmentChoice');
  await submit();
  assert.equal(getElement('signupStepLabel').textContent, 'خطوة 3 من 6');
  assert.equal(getElement('suAddApartmentBtn').hidden, false);
  getElement('suUnit0').value = '402';
  click('suAddApartmentBtn');
  getElement('suUnit1').value = '402';
  await submit();
  assert.equal(getElement('suUnitError').textContent, 'تأكد إن أرقام الشقق مختلفة');

  listeners.get('suApartmentFields:click')({
    target: { closest: () => ({ dataset: { removeApartment: '1' } }) }
  });
  assert.doesNotMatch(getElement('suApartmentFields').innerHTML, /id="suUnit1"/);
  click('suAddApartmentBtn');
  getElement('suUnit1').value = '403';
  click('suAddApartmentBtn');
  getElement('suUnit2').value = '404';
  await submit();
  assert.equal(getElement('signupStepLabel').textContent, 'خطوة 4 من 6');

  getElement('suPhone').value = '01012345678';
  await submit();
  getElement('suPass').value = 'secret1';
  getElement('suPassConfirm').value = 'secret1';
  await submit();
  getElement('suSecret').value = 'ABCD';
  await submit();

  assert.equal(registrationRequests.length, 1);
  assert.equal(registrationRequests[0].name, 'auth-admin');
  assert.deepEqual(
    Array.from(registrationRequests[0].options.body.apartment_numbers),
    ['402', '403', '404']
  );
  assert.match(getElement('signupSuccessSub').textContent, /402 و 403 و 404/);

  click('goLoginBtn');
  click('goSignupBtn');
  getElement('suName').value = 'Single Resident';
  await submit();
  click('singleApartmentChoice');
  await submit();
  assert.equal(getElement('suAddApartmentBtn').hidden, true);
  getElement('suUnit0').value = '405';
  await submit();
  getElement('suPhone').value = '01012345678';
  await submit();
  getElement('suPass').value = 'secret1';
  getElement('suPassConfirm').value = 'secret1';
  await submit();
  getElement('suSecret').value = 'ABCD';
  await submit();

  assert.equal(registrationRequests.length, 2);
  assert.deepEqual(
    Array.from(registrationRequests[1].options.body.apartment_numbers),
    ['405']
  );
});

test('family invite conflict reuses the active invitation link from refreshed history', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'resident', 'account-page.js');
  const listeners = new Map();
  const elements = new Map();
  const calls = [];
  let listRequests = 0;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const token = 'A'.repeat(43);
  const existingInvitation = {
    id: 'invitation-id',
    invitee_name: 'محمد علي',
    member_type: 'owner',
    created_at: new Date().toISOString(),
    expires_at: expiresAt,
    accepted_at: null,
    revoked_at: null,
    invitation_url: `https://bedaya-42.web.app/family-invite.html#${token}`
  };
  const classList = () => ({
    add() {},
    remove() {},
    toggle() {},
    contains() {
      return false;
    }
  });
  const createElement = () => ({
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    style: {},
    dataset: {},
    attributes: {},
    classList: classList(),
    addEventListener() {},
    append() {},
    replaceChildren() {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    querySelector() {
      return { setAttribute() {} };
    },
    focus() {},
    select() {}
  });
  const getElement = (id) => {
    if (!elements.has(id)) {
      const element = createElement();
      element.addEventListener = (type, listener) => {
        listeners.set(`${id}:${type}`, listener);
      };
      element.reset = () => {};
      elements.set(id, element);
    }
    return elements.get(id);
  };
  const client = {
    functions: {
      invoke: async (_name, options) => {
        const action = options.body.action;
        calls.push(action);
        if (action === 'create') {
          return { data: null, error: { context: { status: 409 } } };
        }

        listRequests += 1;
        return {
          data: {
            data: {
              apartment_id: 'apartment-id',
              unit_number: '402',
              is_primary: true,
              members: [],
              invitations: listRequests > 1 ? [existingInvitation] : []
            }
          },
          error: null
        };
      }
    }
  };
  const context = {
    document: {
      body: { style: {} },
      documentElement: createElement(),
      getElementById: getElement,
      createElement,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    window: {
      BidayaAuthGuard: {
        client,
        requireResident: async () => ({ user: { id: 'owner-id' } })
      },
      location: { href: 'https://bedaya-42.web.app/family.html' },
      setTimeout() {
        return 1;
      },
      clearTimeout() {}
    },
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {}
    },
    navigator: { clipboard: { writeText: async () => {} } },
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    Date,
    Intl,
    URL,
    console,
    Promise,
    setImmediate
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), context, { filename: scriptPath });
  await new Promise((resolve) => setImmediate(resolve));
  listeners.get('openWizardBtn:click')();
  getElement('memberName').value = 'محمد علي';

  const submit = () => listeners.get('addFamilyForm:submit')({ preventDefault() {} });
  await submit();
  await submit();
  await submit();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, ['list', 'create', 'list']);
  assert.equal(getElement('wizardInviteResult').hidden, false);
  assert.equal(getElement('wizardInviteResultTitle').textContent, 'رابط الدعوة الصالحة');
  assert.equal(getElement('wizardInviteUrl').value, existingInvitation.invitation_url);
  assert.equal(getElement('errStep3').textContent, '');
  assert.match(getElement('inviteHint').textContent, /استخدم الرابط الحالي/);
});

test('guest pass maintenance mode allows close commands without allowing open commands', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'guest', 'guest-pass-page.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  const listeners = {};
  const requests = [];
  const elements = {
    status: { textContent: '' },
    expiry: { textContent: '', hidden: true },
    gateSwitch: {
      disabled: true,
      attributes: { 'aria-checked': 'false' },
      addEventListener(type, listener) {
        listeners[type] = listener;
      },
      getAttribute(name) {
        return this.attributes[name];
      },
      setAttribute(name, value) {
        this.attributes[name] = value;
      }
    }
  };
  const context = {
    document: {
      title: 'Guest pass',
      documentElement: {
        classList: { remove() {} },
        removeAttribute() {}
      },
      getElementById(id) {
        return elements[id];
      }
    },
    window: {
      location: { hash: `#${'a'.repeat(43)}`, pathname: '/guest.html' },
      history: { replaceState() {} },
      SUPABASE_CONFIG: { url: 'https://bedaya.local', publishableKey: 'public-key' }
    },
    fetch: async (_url, options) => {
      const request = JSON.parse(options.body);
      requests.push(request);
      return {
        ok: true,
        json: async () => ({
          data: request.action === 'inspect'
            ? {
              expires_at: '2030-01-01T00:00:00.000Z',
              maintenance_mode: true,
              controller_available: true,
              gate_available: false
            }
            : {}
        })
      };
    },
    Intl,
    Date,
    Promise,
    Object,
    Error,
    JSON
  };

  vm.runInNewContext(source, context, { filename: scriptPath });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(elements.gateSwitch.disabled, false);
  assert.match(elements.status.textContent, /إرسال أمر إغلاق/);
  await listeners.click();
  assert.equal(requests[1].action, 'gate');
  assert.equal(requests[1].command, 'close');
  assert.equal(elements.gateSwitch.attributes['aria-checked'], 'false');
});

test('resident guest passes load only after the guest sheet is opened', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'resident', 'guest-modal.js');
  const listeners = {};
  let requests = 0;
  const makeElement = () => ({
    style: {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    setAttribute() {}
  });
  const elements = {
    guestList: { replaceChildren() {}, append() {} },
    guestCountSub: { textContent: '' },
    guestSheet: {},
    guestQuickToggle: { addEventListener() {} },
    openGuestBtn: { addEventListener(type, listener) { listeners[`open:${type}`] = listener; } }
  };
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'resident-token' } },
        error: null
      })
    }
  };
  const context = {
    window: {
      BidayaAuthGuard: { client },
      SUPABASE_CONFIG: { url: 'https://bedaya.local', publishableKey: 'public-key' },
      addEventListener(type, listener) { listeners[`window:${type}`] = listener; },
      lucide: { createIcons() {} }
    },
    document: {
      head: { append() {} },
      getElementById(id) { return elements[id] || null; },
      createElement: makeElement,
      addEventListener(type, listener) { listeners[`document:${type}`] = listener; }
    },
    localStorage: { getItem() { return null; }, setItem() {} },
    fetch: async () => {
      requests += 1;
      return { ok: true, json: async () => ({ data: { passes: [] } }) };
    },
    setTimeout,
    clearTimeout,
    Date,
    Intl,
    console
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), context, { filename: scriptPath });
  listeners['window:resident-account-ready']();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 0);

  listeners['open:click']();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 1);
});

test('admin settings displays and copies the persisted signup code with an empty editor', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'pages', 'admin-settings.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  const listeners = {};
  const copied = [];
  const classList = {
    add() {},
    remove() {},
    toggle() {}
  };
  const elementIds = [
    'toast',
    'settingsError',
    'currentSecretCode',
    'secretCodeHint',
    'maintenanceToggle',
    'maintRow',
    'maintBadge',
    'maintenanceStatusText',
    'customSecretInput',
    'saveSecretBtn',
    'generateSecretBtn',
    'copySecretBtn',
    'customSecretForm',
    'themeBtn'
  ];
  const elements = Object.fromEntries(elementIds.map((id) => [id, {
    value: '',
    textContent: '',
    disabled: false,
    hidden: false,
    checked: false,
    classList,
    addEventListener(type, listener) {
      listeners[`${id}:${type}`] = listener;
    },
    setAttribute() {},
    focus() {},
    dispatchEvent() {}
  }]));
  const code = 'B42-REAL-CODE';
  const context = {
    document: {
      documentElement: {
        classList,
        setAttribute() {},
        removeAttribute() {}
      },
      getElementById(id) {
        return elements[id];
      }
    },
    window: {
      BidayaAuthGuard: {
        client: {
          functions: {
            invoke: async () => ({
              data: {
                data: {
                  signup_code_configured: true,
                  signup_code_needs_reissue: false,
                  signup_code: code,
                  maintenance_mode: false
                }
              },
              error: null
            })
          }
        },
        getVerifiedContext: async () => ({ context: { role: 'admin' } })
      },
      lucide: { createIcons() {} },
      location: { replace() {} }
    },
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {},
      removeItem() {}
    },
    navigator: { clipboard: { writeText: async (value) => copied.push(value) } },
    crypto: webcrypto,
    clearTimeout() {},
    setTimeout() {
      return 1;
    },
    Promise,
    Date,
    JSON,
    Array,
    Uint8Array,
    Event
  };

  vm.runInNewContext(source, context, { filename: scriptPath });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(elements.currentSecretCode.textContent, code);
  assert.equal(elements.customSecretInput.value, '');
  assert.equal(elements.copySecretBtn.disabled, false);
  await listeners['copySecretBtn:click']();
  assert.deepEqual(copied, [code]);
});

test('resident portal lists every apartment account and refreshes maintenance state', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'pages', 'index.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  const elements = new Map();
  const documentListeners = {};
  const classList = () => {
    const values = new Set();
    return {
      add(...names) {
        names.forEach((name) => values.add(name));
      },
      remove(...names) {
        names.forEach((name) => values.delete(name));
      },
      toggle(name, force) {
        if (force === undefined ? !values.has(name) : force) values.add(name);
        else values.delete(name);
        return values.has(name);
      },
      contains(name) {
        return values.has(name);
      }
    };
  };
  const getElement = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        attributes: {},
        classList: classList(),
        addEventListener() {},
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        querySelector() {
          return { disabled: false };
        }
      });
    }
    return elements.get(id);
  };
  let maintenanceMode = true;
  const rpcCalls = [];
  const context = {
    document: {
      hidden: false,
      visibilityState: 'visible',
      documentElement: {
        classList: classList(),
        dataset: {},
        setAttribute() {},
        removeAttribute() {}
      },
      body: { style: {} },
      getElementById: getElement,
      querySelectorAll() {
        return [];
      },
      addEventListener(type, listener) {
        documentListeners[type] = listener;
      }
    },
    window: {
      BidayaAuthGuard: {
        client: {
          auth: {},
          from() {
            throw new Error('Resident dashboard should not issue separate table queries');
          },
          rpc: async (name) => {
            rpcCalls.push(name);
            if (name !== 'get_portal_status') {
              throw new Error(`Unexpected resident dashboard RPC: ${name}`);
            }
            return {
              data: { maintenance_mode: maintenanceMode },
              error: null
            };
          }
        },
        requireResident: async () => ({
          user: { id: 'resident-id' },
          apartmentId: 'apartment-id',
          context: {
            resident_dashboard: {
              user_id: 'resident-id',
              full_name: 'Test Resident',
              phone_number: '',
              apartment_id: 'apartment-id',
              unit_number: '402',
              maintenance_mode: maintenanceMode,
              members: [
                { name: 'Test Resident', member_type: 'owner', is_primary: true },
                { name: 'Family Member', member_type: 'tenant', is_primary: false }
              ]
            }
          }
        }),
        failClosed(error) {
          throw error;
        }
      },
      setInterval() {
        return 1;
      },
      dispatchEvent() {},
      addEventListener() {},
      location: { search: '' }
    },
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {}
    },
    lucide: { createIcons() {} },
    clearTimeout() {},
    setTimeout() {
      return 1;
    },
    setImmediate,
    URLSearchParams,
    Event
  };

  vm.runInNewContext(source, context, { filename: scriptPath });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(rpcCalls, []);
  assert.equal(getElement('familyCountSub').textContent, '2 حساب');
  assert.equal(getElement('familyQuickToggle').checked, true);
  assert.equal(getElement('familyQuickToggle').disabled, true);
  assert.match(getElement('familyList').innerHTML, /Test Resident/);
  assert.match(getElement('familyList').innerHTML, /Family Member/);

  const gatePill = getElement('homeGatePill');
  assert.equal(gatePill.disabled, true);
  assert.equal(gatePill.classList.contains('is-maintenance'), true);
  assert.equal(gatePill.attributes['aria-label'], 'البوابة قيد الإصلاح');
  assert.equal(getElement('homeGateBtnText').textContent, 'قيد الإصلاح');
  assert.equal(getElement('homeGateMeta').textContent, 'وضع الصيانة');

  maintenanceMode = false;
  documentListeners.visibilitychange();
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(rpcCalls.includes('get_portal_status'));
  assert.equal(gatePill.disabled, true);
  assert.equal(gatePill.classList.contains('is-maintenance'), false);
  assert.equal(getElement('homeGateBtnText').textContent, 'التحكم غير متاح');
});

test('admin payments loads real apartments and persists payment status through RPC', async () => {
  const scriptPath = path.join(
    publicRoot,
    'admin',
    'assets',
    'js',
    'pages',
    'admin-payments.js'
  );
  const source = fs.readFileSync(scriptPath, 'utf8');
  const listeners = new Map();
  const elements = new Map();
  const rpcCalls = [];
  const storageReads = [];
  const classList = {
    add() {},
    remove() {}
  };
  const getElement = (id) => {
    if (!elements.has(id)) {
      const element = {
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        disabled: false,
        checked: false,
        dataset: {},
        attributes: {},
        classList: {
          add() {},
          remove() {},
          toggle() {}
        },
        addEventListener(type, listener) {
          listeners.set(`${id}:${type}`, listener);
        },
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        focus() {},
        querySelectorAll() {
          return this.checkboxes ?? [];
        },
        checkboxes: []
      };
      if (id === 'apartmentCheckboxList') {
        let markup = '';
        element.choices = [];
        element.checkboxes = [];
        Object.defineProperty(element, 'innerHTML', {
          get() {
            return markup;
          },
          set(value) {
            markup = value;
            element.choices = [...value.matchAll(
              /<label class="apartment-choice"\s+data-search="([^"]*)">([\s\S]*?)<\/label>/g
            )].map(([, search, choiceMarkup]) => {
              const input = /<input type="checkbox" value="([^"]+)"([^>]*)>/.exec(choiceMarkup);
              const checkbox = {
                value: input[1],
                checked: /\bchecked\b/.test(input[2]),
                disabled: /\bdisabled\b/.test(input[2])
              };
              return {
                dataset: { search },
                hidden: false,
                checkbox
              };
            });
            element.checkboxes = element.choices.map((choice) => choice.checkbox);
          }
        });
        element.querySelectorAll = (selector) => {
          if (selector === '.apartment-choice') return element.choices;
          if (selector.includes(':checked')) {
            return element.checkboxes.filter((checkbox) => checkbox.checked);
          }
          if (selector === 'input[type="checkbox"]') return element.checkboxes;
          return [];
        };
      }
      elements.set(id, element);
    }
    return elements.get(id);
  };
  const apartment = {
    id: 'apartment-402',
    unit: '402',
    owner: 'Primary Resident',
    usersCount: 2,
    phone: '01000000000',
    accessEnabled: true,
    feePaid: false,
    additionalFees: [{ id: 'fee-internet', label: 'إنترنت', amount: 125 }]
  };
  const secondApartment = {
    id: 'apartment-403',
    unit: '403',
    owner: 'Second Resident',
    usersCount: 1,
    phone: '01000000001',
    accessEnabled: true,
    feePaid: false,
    additionalFees: []
  };
  const extraApartments = ['404', '405', '406', '407', '408'].map((unit) => ({
    id: `apartment-${unit}`,
    unit,
    owner: `Resident ${unit}`,
    usersCount: 1,
    phone: '',
    accessEnabled: true,
    feePaid: false,
    additionalFees: []
  }));
  const apartments = [apartment, secondApartment, ...extraApartments];
  const feePaid = new Map(apartments.map((unit) => [unit.id, false]));
  const additionalFees = new Map(
    apartments.map((unit) => [unit.id, [...unit.additionalFees]])
  );
  let maintenanceAmount = 350;
  const context = {
    document: {
      documentElement: {
        classList,
        setAttribute() {},
        removeAttribute() {}
      },
      getElementById: getElement,
      body: { style: {} },
      addEventListener(type, listener) {
        listeners.set(`document:${type}`, listener);
      }
    },
    window: {
      BidayaAuthGuard: {
        client: {
          rpc: async (name, args) => {
            rpcCalls.push({ name, args });
            if (name === 'admin_get_apartment_payment_overview') {
              return {
                data: {
                  billing_month: args.target_billing_month,
                  monthly_fee: maintenanceAmount,
                  units: apartments.map((unit) => {
                    const fees = additionalFees.get(unit.id);
                    return {
                      ...unit,
                      feePaid: feePaid.get(unit.id),
                      amount: maintenanceAmount,
                      totalAmount: maintenanceAmount +
                        fees.reduce((total, fee) => total + fee.amount, 0),
                      additionalFees: [...fees]
                    };
                  })
                },
                error: null
              };
            }
            if (name === 'admin_set_apartment_payment') {
              feePaid.set(args.target_apartment_id, args.target_is_paid);
              const unitFees = additionalFees.get(args.target_apartment_id);
              return {
                data: {
                  apartment_id: args.target_apartment_id,
                  billing_month: args.target_billing_month,
                  amount: maintenanceAmount,
                  total_amount: maintenanceAmount +
                    unitFees.reduce((total, fee) => total + fee.amount, 0),
                  is_paid: args.target_is_paid
                },
                error: null
              };
            }
            if (name === 'admin_set_building_maintenance_fee') {
              const rateChanged = maintenanceAmount !== args.target_amount;
              maintenanceAmount = args.target_amount;
              if (rateChanged) apartments.forEach((unit) => feePaid.set(unit.id, false));
              return {
                data: {
                  billing_month: args.target_billing_month,
                  maintenance_amount: maintenanceAmount,
                  rate_changed: rateChanged
                },
                error: null
              };
            }
            if (name === 'admin_apply_apartment_additional_fee') {
              const targetIds = args.target_apartment_ids ?? apartments.map((unit) => unit.id);
              targetIds.forEach((apartmentId) => {
                const unitFees = additionalFees.get(apartmentId);
                const existing = unitFees.find((fee) =>
                  fee.label.toLocaleLowerCase() === args.target_label.toLocaleLowerCase()
                );
                if (existing) existing.amount = args.target_amount;
                else {
                  unitFees.push({
                    id: `fee-${apartmentId}-${args.target_label}`,
                    label: args.target_label,
                    amount: args.target_amount
                  });
                }
                feePaid.set(apartmentId, false);
              });
              return {
                data: {
                  billing_month: args.target_billing_month,
                  label: args.target_label,
                  amount: args.target_amount,
                  applied_count: targetIds.length,
                  changed_count: targetIds.length
                },
                error: null
              };
            }
            throw new Error(`Unexpected RPC: ${name}`);
          }
        },
        getVerifiedContext: async () => ({ context: { role: 'admin' } })
      },
      lucide: { createIcons() {} },
      location: { replace() {} },
      confirm: () => true
    },
    localStorage: {
      getItem(key) {
        storageReads.push(key);
        return null;
      },
      setItem() {}
    },
    clearTimeout() {},
    setTimeout() {
      return 1;
    },
    Intl,
    Date,
    Number,
    Promise,
    Error,
    JSON,
    setImmediate
  };

  vm.runInNewContext(source, context, { filename: scriptPath });
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(rpcCalls.some(({ name }) => name === 'admin_get_apartment_payment_overview'));
  assert.equal(
    getElement('kpiDueCount').textContent,
    new Intl.NumberFormat('ar-EG').format(apartments.length)
  );
  assert.match(getElement('adminUnitsList').innerHTML, /Primary Resident/);
  assert.doesNotMatch(getElement('adminUnitsList').innerHTML, /إنترنت|additional-fee-form/);
  assert.match(getElement('adminUnitsList').innerHTML, /شقة/);
  assert.equal(storageReads.includes('bidaya_admin_units'), false);

  const paymentSearchInput = getElement('unitSearchInput');
  paymentSearchInput.value = '408';
  listeners.get('unitSearchInput:input')({ target: paymentSearchInput });
  assert.match(getElement('adminUnitsList').innerHTML, /Resident 408/);
  assert.doesNotMatch(getElement('adminUnitsList').innerHTML, /Primary Resident|Second Resident/);

  paymentSearchInput.value = 'second resident';
  listeners.get('unitSearchInput:input')({ target: paymentSearchInput });
  assert.match(getElement('adminUnitsList').innerHTML, /Second Resident/);
  assert.doesNotMatch(getElement('adminUnitsList').innerHTML, /Primary Resident|Resident 408/);

  paymentSearchInput.value = 'not found';
  listeners.get('unitSearchInput:input')({ target: paymentSearchInput });
  assert.match(getElement('adminUnitsList').innerHTML, /لا توجد شقق مطابقة للبحث/);
  paymentSearchInput.value = '';
  listeners.get('unitSearchInput:input')({ target: paymentSearchInput });

  listeners.get('manageExpensesBtn:click')();
  assert.equal(getElement('expensesModal').hidden, false);
  assert.match(getElement('apartmentExpensesList').innerHTML, /إنترنت/);
  const apartmentList = getElement('apartmentCheckboxList');
  assert.equal(apartmentList.choices.filter((choice) => !choice.hidden).length, 5);
  assert.match(getElement('apartmentSelectionMeta').textContent, /من ٧/);
  listeners.get('selectAllApartments:click')();
  assert.equal(apartmentList.checkboxes.every((checkbox) => checkbox.checked), true);
  assert.match(getElement('apartmentSelectionMeta').textContent, /محدد: ٧/);
  listeners.get('clearApartmentSelection:click')();
  assert.equal(apartmentList.checkboxes.some((checkbox) => checkbox.checked), false);
  assert.match(getElement('apartmentSelectionMeta').textContent, /محدد: ٠/);

  const searchInput = getElement('apartmentSearchInput');
  searchInput.value = '408';
  listeners.get('apartmentSearchInput:input')({ target: searchInput });
  assert.equal(apartmentList.choices[6].hidden, false);
  assert.equal(apartmentList.choices[0].hidden, true);
  assert.match(
    getElement('apartmentSelectionMeta').textContent,
    new RegExp(`نتائج البحث: ${new Intl.NumberFormat('ar-EG').format(1)}`)
  );
  searchInput.value = 'no-match';
  listeners.get('apartmentSearchInput:input')({ target: searchInput });
  assert.equal(getElement('apartmentSearchEmptyMessage').hidden, false);
  assert.equal(
    getElement('apartmentSearchEmptyMessage').textContent,
    'لا توجد شقة بهذا الرقم'
  );
  searchInput.value = '';
  listeners.get('apartmentSearchInput:input')({ target: searchInput });
  searchInput.value = 'Resident 408';
  listeners.get('apartmentSearchInput:input')({ target: searchInput });
  assert.equal(apartmentList.choices[6].hidden, false);
  searchInput.value = '';
  listeners.get('apartmentSearchInput:input')({ target: searchInput });

  const editFeeButton = {
    disabled: false,
    dataset: { action: 'edit-expense', groupIndex: '0' }
  };
  listeners.get('apartmentExpensesList:click')({
    target: { closest: () => editFeeButton }
  });
  assert.equal(getElement('additionalFeeLabel').value, 'إنترنت');
  assert.equal(getElement('additionalFeeLabel').disabled, true);
  getElement('additionalFeeAmount').value = '175';

  listeners.get('additionalFeeForm:submit')({
    preventDefault() {}
  });
  await new Promise((resolve) => setImmediate(resolve));
  const editCall = rpcCalls.find(({ name }) => name === 'admin_apply_apartment_additional_fee');
  assert.ok(editCall);
  assert.deepEqual(Array.from(editCall.args.target_apartment_ids), [apartment.id]);
  assert.match(getElement('apartmentExpensesList').innerHTML, /175 ج\.م/);
  assert.equal(searchInput.value, '');
  assert.equal(searchInput.disabled, false);

  getElement('additionalFeeLabel').value = 'مياه';
  getElement('additionalFeeAmount').value = '50';
  listeners.get('additionalFeeForm:submit')({
    preventDefault() {}
  });
  await new Promise((resolve) => setImmediate(resolve));
  const allApartmentsCall = rpcCalls
    .filter(({ name }) => name === 'admin_apply_apartment_additional_fee')
    .at(-1);
  assert.equal(allApartmentsCall.args.target_apartment_ids, null);
  assert.ok(allApartmentsCall);

  getElement('targetAllApartments').checked = false;
  getElement('targetSelectedApartments').checked = true;
  const secondApartmentChoice = apartmentList.choices.find(
    (choice) => choice.checkbox.value === secondApartment.id
  );
  secondApartmentChoice.checkbox.checked = true;
  listeners.get('apartmentCheckboxList:change')();
  assert.match(getElement('apartmentSelectionMeta').textContent, /محدد: ١/);
  getElement('additionalFeeLabel').value = 'مصعد';
  getElement('additionalFeeAmount').value = '30';
  listeners.get('additionalFeeForm:submit')({
    preventDefault() {}
  });
  await new Promise((resolve) => setImmediate(resolve));
  const selectedApartmentsCall = rpcCalls
    .filter(({ name }) => name === 'admin_apply_apartment_additional_fee')
    .at(-1);
  assert.deepEqual(
    Array.from(selectedApartmentsCall.args.target_apartment_ids),
    [secondApartment.id]
  );

  getElement('maintenanceFeeAmount').value = '400';
  listeners.get('maintenanceFeeForm:submit')({
    preventDefault() {}
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(rpcCalls.some(({ name }) => name === 'admin_set_building_maintenance_fee'));
  assert.equal(getElement('maintenanceFeeAmount').value, '400');

  const paymentButton = {
    disabled: false,
    dataset: { action: 'payment', apartmentId: apartment.id }
  };
  listeners.get('adminUnitsList:click')({
    target: { closest: () => paymentButton }
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(rpcCalls.some(({ name }) => name === 'admin_set_apartment_payment'));
  assert.equal(getElement('kpiPaidCount').textContent, new Intl.NumberFormat('ar-EG').format(1));
  assert.equal(getElement('kpiCollected').textContent, '625 ج.م');
});

test('all admin pages provide navigation to payment management', () => {
  for (const page of ['index.html', 'settings.html', 'payments.html']) {
    const source = fs.readFileSync(path.join(publicRoot, 'admin', page), 'utf8');
    assert.match(source, /href="payments\.html"/, `${page} should link to payment management`);
    if (page !== 'index.html') {
      assert.match(source, /class="admin-page-sidebar"/, `${page} should have the desktop admin navigation`);
      assert.match(source, /class="admin-page-bottom-nav"/, `${page} should have the mobile admin navigation`);
    }
  }
});

test('admin payments and settings keep page content inside the responsive content area', () => {
  const requiredContent = {
    'payments.html': [
      'kpiCollected',
      'kpiPaidCount',
      'kpiDueCount',
      'adminFilters',
      'adminUnitsList'
    ],
    'settings.html': [
      'currentSecretCode',
      'maintenanceToggle'
    ]
  };

  for (const [page, ids] of Object.entries(requiredContent)) {
    const source = fs.readFileSync(path.join(publicRoot, 'admin', page), 'utf8');
    const mainStart = source.indexOf('<main class="admin-page-content">');
    const mainEnd = source.indexOf('</main>', mainStart);
    const bottomNav = source.indexOf('<nav class="admin-page-bottom-nav"');

    assert.ok(mainStart >= 0, `${page} should have an admin content area`);
    assert.ok(mainEnd > mainStart, `${page} should close its admin content area`);
    assert.ok(bottomNav > mainEnd, `${page} mobile navigation should follow the content area`);

    for (const id of ids) {
      const contentPosition = source.indexOf(`id="${id}"`);
      assert.ok(
        contentPosition > mainStart && contentPosition < mainEnd,
        `${page} should keep ${id} inside the admin content area`
      );
    }
  }
});

test('resident payments load the authenticated apartment status and history from Supabase', async () => {
  const scriptPath = path.join(publicRoot, 'assets', 'js', 'pages', 'payment.js');
  const source = fs.readFileSync(scriptPath, 'utf8');
  const listeners = new Map();
  const elements = new Map();
  const rpcCalls = [];
  const storageReads = [];
  let printCount = 0;
  const windowListeners = new Map();
  const makeNode = (tagName = 'div') => ({
    tagName,
    textContent: '',
    children: [],
    attributes: {},
    style: {},
    eventListeners: {},
    className: '',
    disabled: false,
    classList: {
      add() {},
      remove() {},
      toggle() {}
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    addEventListener(type, listener) {
      this.eventListeners[type] = listener;
      listeners.set(`${tagName}:${type}`, listener);
    }
  });
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, makeNode(id));
    return elements.get(id);
  };
  const paymentSummary = {
    unit_number: '402',
    billing_month: '2026-12-01',
    monthly_fee: 425,
    total_amount: 575,
    fees: [
      { id: 'building-maintenance', label: 'وديعة صيانة العمارة', amount: 425 },
      { id: 'fee-internet', label: 'إنترنت', amount: 150 }
    ],
    is_paid: false,
    paid_at: null,
    history: [
      {
        billing_month: '2026-12-01',
        amount: 575,
        is_paid: false,
        paid_at: null,
        fees: [
          { id: 'building-maintenance', label: 'وديعة صيانة العمارة', amount: 425 },
          { id: 'fee-internet', label: 'إنترنت', amount: 150 }
        ]
      },
      {
        billing_month: '2026-11-01',
        amount: 350,
        is_paid: true,
        paid_at: '2026-11-04T10:00:00Z',
        fees: [{ id: 'building-maintenance', label: 'وديعة صيانة العمارة', amount: 350 }]
      }
    ]
  };
  const context = {
    document: {
      documentElement: {
        classList: { remove() {} },
        setAttribute() {},
        removeAttribute() {}
      },
      getElementById: getElement,
      createElement: (tagName) => makeNode(tagName),
      createTextNode: (textContent) => ({ textContent }),
      addEventListener: (type, listener) => listeners.set(`document:${type}`, listener),
      body: {
        classList: {
          add() {},
          remove() {}
        }
      }
    },
    window: {
      BidayaAuthGuard: {
        client: {
          rpc: async (name) => {
            rpcCalls.push(name);
            assert.equal(name, 'resident_get_apartment_payment_history');
            return { data: paymentSummary, error: null };
          }
        },
        requireResident: async () => ({
          apartmentId: 'apartment-402',
          context: { resident_dashboard: { full_name: 'Test Resident' } }
        }),
        failClosed(error) {
          throw error;
        }
      },
      lucide: { createIcons() {} },
      addEventListener(type, listener) {
        windowListeners.set(type, listener);
      },
      print() {
        printCount += 1;
      }
    },
    localStorage: {
      getItem(key) {
        storageReads.push(key);
        return null;
      },
      setItem() {}
    },
    Intl,
    Date,
    Number,
    String,
    Object,
    Promise,
    Error,
    console
  };

  vm.runInNewContext(source, context, { filename: scriptPath });
  await listeners.get('document:DOMContentLoaded')();

  assert.deepEqual(rpcCalls, ['resident_get_apartment_payment_history']);
  assert.equal(getElement('resUnitLabel').textContent, 'شقة 402 · ديسمبر ٢٠٢٦');
  assert.equal(getElement('resStatusText').textContent, 'مستحق');
  assert.equal(getElement('resBannerText').textContent.includes('لم يُسجَّل سداد'), true);
  assert.equal(getElement('residentPaymentBreakdown').children.length, 3);
  assert.equal(
    getElement('residentPaymentBreakdown').children[1].children[0].textContent,
    'إنترنت'
  );
  assert.equal(
    getElement('residentPaymentBreakdown').children[2].children[1].textContent,
    '٥٧٥ ج.م'
  );
  assert.equal(getElement('residentHistoryList').children.length, 2);
  assert.equal(getElement('statementPaidTotal').textContent, '٣٥٠ ج.م');
  assert.equal(getElement('statementDueTotal').textContent, '٥٧٥ ج.م');
  assert.equal(getElement('printStatementBtn').disabled, false);
  assert.equal(getElement('residentHistoryList').children[0].children.length, 2);
  assert.equal(getElement('residentHistoryList').children[1].children.length, 3);
  const receiptButton = getElement('residentHistoryList').children[1].children[2].children[0];
  assert.equal(receiptButton.children[1].textContent, 'طباعة الإيصال');
  receiptButton.eventListeners.click();
  assert.equal(printCount, 1);
  const receiptSheet = getElement('paymentPrintDocument').children[0];
  assert.equal(receiptSheet.className, 'payment-print-sheet');
  assert.equal(receiptSheet.children[1].children[0].textContent, 'إيصال تسجيل سداد');
  assert.equal(receiptSheet.children[2].children.length, 5);
  assert.match(receiptSheet.children[5].children[1].textContent, /٣٥٠/);
  windowListeners.get('afterprint')();
  getElement('printStatementBtn').eventListeners.click();
  assert.equal(printCount, 2);
  const statementSheet = getElement('paymentPrintDocument').children[0];
  assert.equal(statementSheet.children[1].children[0].textContent, 'كشف حساب الشقة');
  assert.equal(statementSheet.children.filter((child) =>
    child.className === 'payment-print-period-section'
  ).length, 2);
  windowListeners.get('afterprint')();
  assert.equal(getElement('paymentPrintDocument').children.length, 0);
  assert.equal(storageReads.includes('bidaya_admin_units'), false);
});

test('resident payment statement provides a scoped print document and marks receipts as paid only', () => {
  const page = fs.readFileSync(path.join(publicRoot, 'payments.html'), 'utf8');
  const script = fs.readFileSync(
    path.join(publicRoot, 'assets', 'js', 'pages', 'payment.js'),
    'utf8'
  );
  const styles = fs.readFileSync(
    path.join(publicRoot, 'assets', 'css', 'pages', 'payments.css'),
    'utf8'
  );

  assert.match(page, /id="printStatementBtn"/);
  assert.match(page, /id="statementPaidTotal"/);
  assert.match(page, /id="statementDueTotal"/);
  assert.match(page, /id="paymentPrintDocument"/);
  assert.match(script, /if \(payment\.is_paid\)/);
  assert.match(script, /بحد أقصى 12 دورة فوترة/);
  assert.match(script, /payment-print-brand/);
  assert.match(script, /payment-print-metadata/);
  assert.match(script, /window\.print\(\)/);
  assert.match(styles, /@media print/);
  assert.match(styles, /\.payment-print-header\s*\{/);
  assert.match(styles, /\.payment-print-summary-line/);
  assert.match(styles, /\.payment-print-period-section\s*\{[^}]*border-top/);
  assert.doesNotMatch(styles, /\.payment-print-mark/);
  assert.doesNotMatch(styles, /\.payment-print-meta-card/);
  assert.match(styles, /body\.printing-payment-document > \*:not\(#paymentPrintDocument\)/);
});

test('resident payments reuses the index sidebar and mobile navigation, without changing other pages', () => {
  const index = fs.readFileSync(path.join(publicRoot, 'index.html'), 'utf8');
  const payments = fs.readFileSync(path.join(publicRoot, 'payments.html'), 'utf8');
  const indexScript = fs.readFileSync(
    path.join(publicRoot, 'assets', 'js', 'pages', 'index.js'),
    'utf8'
  );

  assert.match(index, /href="payments\.html"/);
  assert.match(payments, /href="index\.html\?screen=stats"/);
  assert.match(payments, /<aside class="sidebar"/);
  assert.match(payments, /<nav class="sidebar-nav"/);
  assert.match(payments, /<nav class="bottom-nav"/);
  assert.match(payments, /class="side-btn active" href="payments\.html"/);
  assert.match(payments, /class="nav-btn active" href="payments\.html"/);
  assert.match(indexScript, /new URLSearchParams\(window\.location\.search\)\.get\('screen'\)/);

  for (const page of ['family.html', 'guide.html', 'gustes.html']) {
    const source = fs.readFileSync(path.join(publicRoot, page), 'utf8');
    assert.doesNotMatch(source, /resident-page-nav|href="payments\.html"/, `${page} should retain its original navigation`);
  }
});

test('resident payment history RPC is authenticated and scoped to the caller active apartment', () => {
  const migrationPath = path.join(
    repositoryRoot,
    'supabase',
    'migrations',
    '20261220000025_resident_apartment_payment_history.sql'
  );
  const migration = fs.readFileSync(migrationPath, 'utf8');

  assert.match(migration, /security definer\s+set search_path = ''/i);
  assert.match(migration, /membership\.user_id = current_user_id/i);
  assert.match(migration, /membership\.status = 'active'/i);
  assert.match(migration, /profile\.status = 'active'/i);
  assert.match(migration, /user_role\.role = 'user'/i);
  assert.match(migration, /revoke all on function public\.resident_get_apartment_payment_history\(\)\s+from public, anon/i);
  assert.match(migration, /grant execute on function public\.resident_get_apartment_payment_history\(\)\s+to authenticated/i);
  assert.doesNotMatch(migration, /target_apartment_id/i);
});

test('additional apartment fees stay admin-managed and appear in resident payment responses', () => {
  const migrationPath = path.join(
    repositoryRoot,
    'supabase',
    'migrations',
    '20261220000026_apartment_additional_monthly_fees.sql'
  );
  const migration = fs.readFileSync(migrationPath, 'utf8');

  assert.match(migration, /create table private\.apartment_additional_fees/i);
  assert.match(migration, /alter table private\.apartment_additional_fees enable row level security/i);
  assert.match(migration, /revoke all on table private\.apartment_additional_fees\s+from public, anon, authenticated, service_role/i);
  assert.match(migration, /if not private\.is_admin\(\) then/i);
  assert.match(migration, /admin_upsert_apartment_additional_fee/i);
  assert.match(migration, /admin_delete_apartment_additional_fee/i);
  assert.match(migration, /'additionalFees', additional_fees\.items/i);
  assert.match(migration, /'total_amount', current_total_amount/i);
  assert.match(migration, /'fees', current_fee_items/i);
  assert.match(migration, /revoke all on function public\.admin_upsert_apartment_additional_fee[\s\S]*from public, anon/i);
  assert.match(migration, /grant execute on function public\.admin_upsert_apartment_additional_fee[\s\S]*to authenticated/i);

  const paymentsPage = fs.readFileSync(path.join(publicRoot, 'payments.html'), 'utf8');
  assert.match(paymentsPage, /id="residentPaymentBreakdown"/);
});

test('admin expense manager scopes fee changes and protects billing settings', () => {
  const migrationPath = path.join(
    repositoryRoot,
    'supabase',
    'migrations',
    '20261220000027_shared_billing_expense_management.sql'
  );
  const migration = fs.readFileSync(migrationPath, 'utf8');

  assert.match(migration, /create table private\.apartment_billing_settings/i);
  assert.match(migration, /alter table private\.apartment_billing_settings enable row level security/i);
  assert.match(migration, /revoke all on table private\.apartment_billing_settings\s+from public, anon, authenticated, service_role/i);
  assert.match(migration, /create or replace function public\.admin_set_building_maintenance_fee/i);
  assert.match(migration, /create or replace function public\.admin_apply_apartment_additional_fee/i);
  assert.match(migration, /create or replace function public\.admin_delete_apartment_additional_fee_group/i);
  assert.match(migration, /target_apartment_ids is null\s+or apartment\.id = any\(target_apartment_ids\)/i);
  assert.match(migration, /if not private\.is_admin\(\) then/i);
  assert.match(migration, /security definer\s+set search_path = ''/i);
  assert.match(migration, /revoke all on function public\.admin_set_building_maintenance_fee[\s\S]*from public, anon/i);
  assert.match(migration, /grant execute on function public\.admin_set_building_maintenance_fee[\s\S]*to authenticated/i);

  const paymentsPage = fs.readFileSync(
    path.join(publicRoot, 'admin', 'payments.html'),
    'utf8'
  );
  assert.match(paymentsPage, /id="manageExpensesBtn"/);
  assert.match(paymentsPage, /role="dialog" aria-modal="true"/);
  assert.match(paymentsPage, /id="targetAllApartments"/);
  assert.match(paymentsPage, /id="targetSelectedApartments"/);
  assert.match(paymentsPage, /id="apartmentSelectionMeta"/);
  assert.match(paymentsPage, /id="apartmentSearchInput" type="search" inputmode="numeric"/);
  assert.match(paymentsPage, /id="unitSearchInput" class="payments-search-input"/);

  const styles = fs.readFileSync(
    path.join(publicRoot, 'admin', 'assets', 'css', 'pages', 'admin-payments.css'),
    'utf8'
  );
  assert.match(styles, /\.expenses-modal-backdrop\s*\{[^}]*inset: 0;[^}]*display: block;[^}]*background: var\(--bg\);/s);
  assert.match(styles, /\.expenses-modal\s*\{[^}]*width: 100%;[^}]*height: 100dvh;[^}]*max-height: 100dvh;[^}]*overflow-y: auto;/s);
  assert.match(styles, /\.expenses-modal-header\s*\{[^}]*position: sticky;[^}]*z-index: 5;/s);
  assert.match(styles, /\.expenses-modal-content\s*\{[^}]*width: min\(100%, 880px\);[^}]*margin: 0 auto;[^}]*padding: 20px 18px 48px;/s);
  assert.match(styles, /\.apartment-checkbox-list\s*\{[^}]*grid-template-columns: 1fr;/s);
  assert.match(styles, /\.apartment-choice\[hidden\]\s*\{\s*display: none;/s);
  assert.match(styles, /\.payments-search-wrap\s*\{[^}]*position: relative;/s);

  const script = fs.readFileSync(
    path.join(publicRoot, 'admin', 'assets', 'js', 'pages', 'admin-payments.js'),
    'utf8'
  );
  assert.match(script, /apartmentSearchQuery: ''/);
  assert.match(script, /matchingChoices\.slice\(0, 5\)/);
  assert.match(script, /لا توجد شقة بهذا الرقم/);
  assert.match(script, /apartmentSearchInput'\)\.addEventListener\('input'/);
  assert.match(script, /unitSearchInput'\)\.addEventListener\('input'/);
});

test('multi-apartment signup safely supports up to ten separate owner records', () => {
  const migration = fs.readFileSync(
    path.join(
      repositoryRoot,
      'supabase',
      'migrations',
      '20261220000029_multi_apartment_signup_capacity.sql'
    ),
    'utf8'
  );
  assert.match(migration, /requested_count > 10/i);
  assert.match(migration, /perform apartment\.id[\s\S]*order by apartment\.id\s+for update/i);
  assert.match(migration, /membership\.status = 'active'/i);
  assert.match(migration, /'owner',\s+true/i);
  assert.match(migration, /security definer\s+set search_path = ''/i);
  assert.match(migration, /revoke all on function public\.internal_complete_multi_unit_signup[\s\S]*from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.internal_complete_multi_unit_signup[\s\S]*to service_role/i);

  const edgeFunction = fs.readFileSync(
    path.join(repositoryRoot, 'supabase', 'functions', 'auth-admin', 'index.ts'),
    'utf8'
  );
  assert.match(edgeFunction, /z\.array\(apartmentNumberSchema\)\.min\(1\)\.max\(10\)/);
  assert.match(edgeFunction, /target_user_ids: createdUserIds/);
  assert.match(edgeFunction, /input_unit_numbers: apartmentNumbers/);
  assert.match(edgeFunction, /password: registration\.data\.password/);
  assert.match(edgeFunction, /full_name: registration\.data\.full_name/);
  assert.match(edgeFunction, /phone_number: registration\.data\.phone_number \?\? null/);
  assert.match(edgeFunction, /admin\.auth\.admin\.deleteUser\(userId\)/);
});
