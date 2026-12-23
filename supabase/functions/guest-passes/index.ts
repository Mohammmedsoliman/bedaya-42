import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3";

const baseCorsHeaders = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const createSchema = z.object({
  action: z.literal("create"),
  guest_name: z.string().trim().min(1).max(80),
  duration_minutes: z.number().int().min(1).max(10080),
  max_uses: z.union([z.literal(1), z.null()]),
});
const listSchema = z.object({ action: z.literal("list") });
const ownerContextSchema = z.object({ apartment_id: z.string().uuid() });
const setActiveSchema = z.object({
  action: z.literal("set-active"),
  pass_id: z.string().uuid(),
  active: z.boolean(),
});
const setAllActiveSchema = z.object({
  action: z.literal("set-all-active"),
  active: z.boolean(),
});
const revokeSchema = z.object({
  action: z.literal("revoke"),
  pass_id: z.string().uuid(),
});
const guestTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const inspectSchema = z.object({
  action: z.literal("inspect"),
  token: guestTokenSchema,
});
const gateSchema = z.object({
  action: z.literal("gate"),
  token: guestTokenSchema,
  command: z.enum(["open", "close"]),
});
const createdPassSchema = z.object({
  pass_id: z.string().uuid(),
  guest_name: z.string().nullable(),
  expires_at: z.string(),
  created_at: z.string(),
  max_uses: z.number().int().nullable(),
});
const inspectedPassSchema = z.object({
  pass_id: z.string().uuid(),
  apartment_id: z.string().uuid(),
  expires_at: z.string(),
  maintenance_mode: z.boolean(),
});
const gateClaimSchema = z.object({
  pass_id: z.string().uuid(),
  apartment_id: z.string().uuid(),
});

function corsHeaders(request: Request) {
  const configuredOrigins = (Deno.env.get("ALLOWED_APP_ORIGIN") ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowedOrigins = new Set([
    ...configuredOrigins,
    "https://bedaya-42.web.app",
    "https://bedaya-42.firebaseapp.com",
    "http://localhost:3000",
    "http://localhost:5000",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
  ]);
  const origin = request.headers.get("Origin");
  if (!origin) return baseCorsHeaders;
  if (!allowedOrigins.has(origin)) return null;
  return {
    ...baseCorsHeaders,
    "Access-Control-Allow-Origin": origin,
    "Vary": "Origin",
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    },
  });
}

function tokenDigest(token: string) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
}

function digestAsBytea(digest: ArrayBuffer) {
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return `\\x${hex}`;
}

function bytesAsBytea(bytes: Uint8Array) {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `\\x${hex}`;
}

function byteaAsBytes(value: string) {
  const match = /^\\x([0-9a-f]{142})$/i.exec(value);
  if (!match) throw new Error("Invalid encrypted guest pass token");
  return Uint8Array.from(
    match[1].match(/.{2}/g) ?? [],
    (byte) => Number.parseInt(byte, 16),
  );
}

let tokenEncryptionKey: Promise<CryptoKey> | undefined;

function getTokenEncryptionKey() {
  tokenEncryptionKey ??= (async () => {
    const encodedKey = Deno.env.get("GUEST_TOKEN_ENCRYPTION_KEY");
    if (!encodedKey) throw new Error("Guest token encryption is not configured");
    const decoded = atob(encodedKey);
    const rawKey = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    if (rawKey.byteLength !== 32) throw new Error("Guest token encryption key is invalid");
    return await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
  })();
  return tokenEncryptionKey;
}

async function encryptToken(token: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await getTokenEncryptionKey(),
    new TextEncoder().encode(token),
  ));
  const ciphertext = new Uint8Array(iv.length + encrypted.length);
  ciphertext.set(iv);
  ciphertext.set(encrypted, iv.length);
  return bytesAsBytea(ciphertext);
}

async function decryptToken(ciphertext: string) {
  const bytes = byteaAsBytes(ciphertext);
  const token = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12) },
    await getTokenEncryptionKey(),
    bytes.subarray(12),
  );
  return new TextDecoder().decode(token);
}

function guestLink(token: string) {
  const link = new URL("/guest.html", "https://bedaya-42.web.app");
  link.hash = token;
  return link.href;
}

function createToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function gateControllerConfigured() {
  const url = Deno.env.get("GATE_CONTROLLER_URL");
  const token = Deno.env.get("GATE_CONTROLLER_TOKEN");
  if (!url || !token) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

async function getOwner(
  request: Request,
  supabaseUrl: string,
  anonKey: string,
) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return { error: "Authentication required", status: 401 } as const;
  }

  const accessToken = authorization.slice("Bearer ".length);
  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const { data: authData, error: authError } = await caller.auth.getUser(accessToken);
  if (authError || !authData.user) {
    return { error: "Invalid session", status: 401 } as const;
  }

  const { data: context, error: contextError } = await caller
    .rpc("get_my_guest_pass_context")
    .maybeSingle();
  if (contextError) {
    return { error: "Resident authorization unavailable", status: 503 } as const;
  }
  if (!context) {
    return { error: "Active resident account required", status: 403 } as const;
  }
  const parsedContext = ownerContextSchema.safeParse(context);
  if (!parsedContext.success) {
    return { error: "Resident authorization unavailable", status: 503 } as const;
  }

  return { user: authData.user, apartmentId: parsedContext.data.apartment_id } as const;
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request);
  if (!cors) return json({ error: "Origin not allowed" }, 403);
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: "Server configuration unavailable" }, 500, cors);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400, cors);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey);
  const createRequest = createSchema.safeParse(payload);
  if (createRequest.success) {
    const owner = await getOwner(request, supabaseUrl, anonKey);
    if ("error" in owner) return json({ error: owner.error }, owner.status, cors);

    const token = createToken();
    const digest = digestAsBytea(await tokenDigest(token));
    const encryptedToken = await encryptToken(token);
    const expiresAt = new Date(Date.now() + createRequest.data.duration_minutes * 60 * 1000)
      .toISOString();
    const guestName = createRequest.data.guest_name;
    const { data: pass, error: createError } = await admin
      .rpc("create_guest_pass", {
        target_actor_id: owner.user.id,
        target_apartment_id: owner.apartmentId,
        target_guest_name: guestName,
        target_token_hash: digest,
        target_token_ciphertext: encryptedToken,
        target_expires_at: expiresAt,
        target_max_uses: createRequest.data.max_uses,
      })
      .maybeSingle();
    const parsedPass = createdPassSchema.safeParse(pass);
    if (createError || !parsedPass.success) {
      if (createError?.code === "54000") {
        return json({ error: "Maximum of 25 active guest passes reached" }, 409, cors);
      }
      if (createError?.code === "42501") {
        return json({ error: "Active resident authorization required" }, 403, cors);
      }
      return json({ error: "Guest pass could not be created" }, 503, cors);
    }

    return json({
      data: { pass: parsedPass.data, token },
    }, 201, cors);
  }

  const listRequest = listSchema.safeParse(payload);
  if (listRequest.success) {
    const owner = await getOwner(request, supabaseUrl, anonKey);
    if ("error" in owner) return json({ error: owner.error }, owner.status, cors);

    const { data, error } = await admin
      .from("guest_passes")
      .select("id, guest_name, expires_at, created_at, revoked_at, disabled_at, max_uses, uses_count, token_ciphertext")
      .eq("apartment_id", owner.apartmentId)
      .is("revoked_at", null)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return json({ error: "Guest passes could not be loaded" }, 503, cors);
    const now = Date.now();
    const passes = await Promise.all((data ?? []).map(async (pass) => {
      const { token_ciphertext: encryptedToken, ...publicPass } = pass;
      const usable = new Date(pass.expires_at).getTime() > now &&
        (pass.max_uses === null || pass.uses_count < pass.max_uses);
      return {
        ...publicPass,
        guest_link: usable && encryptedToken
          ? guestLink(await decryptToken(encryptedToken))
          : null,
      };
    }));
    return json({
      data: { passes, gate_available: gateControllerConfigured() },
    }, 200, cors);
  }

  const setAllActiveRequest = setAllActiveSchema.safeParse(payload);
  if (setAllActiveRequest.success) {
    const owner = await getOwner(request, supabaseUrl, anonKey);
    if ("error" in owner) return json({ error: owner.error }, owner.status, cors);

    const { data: changedCount, error } = await admin.rpc("set_apartment_guest_passes_active", {
      target_actor_id: owner.user.id,
      target_apartment_id: owner.apartmentId,
      target_active: setAllActiveRequest.data.active,
    });
    if (error?.code === "54000") {
      return json({ error: "Maximum of 25 active guest passes reached" }, 409, cors);
    }
    if (error) return json({ error: "Guest pass statuses could not be changed" }, 503, cors);
    return json({
      data: { active: setAllActiveRequest.data.active, changed_count: changedCount },
    }, 200, cors);
  }

  const setActiveRequest = setActiveSchema.safeParse(payload);
  if (setActiveRequest.success) {
    const owner = await getOwner(request, supabaseUrl, anonKey);
    if ("error" in owner) return json({ error: owner.error }, owner.status, cors);

    const { data: updated, error } = await admin.rpc("set_guest_pass_active", {
      target_pass_id: setActiveRequest.data.pass_id,
      target_actor_id: owner.user.id,
      target_apartment_id: owner.apartmentId,
      target_active: setActiveRequest.data.active,
    });
    if (error) return json({ error: "Guest pass status could not be changed" }, 503, cors);
    if (!updated) return json({ error: "Guest pass is unavailable" }, 404, cors);
    return json({ data: { active: setActiveRequest.data.active } }, 200, cors);
  }

  const revokeRequest = revokeSchema.safeParse(payload);
  if (revokeRequest.success) {
    const owner = await getOwner(request, supabaseUrl, anonKey);
    if ("error" in owner) return json({ error: owner.error }, owner.status, cors);

    const { data: revoked, error } = await admin.rpc("revoke_guest_pass", {
      target_pass_id: revokeRequest.data.pass_id,
      target_actor_id: owner.user.id,
      target_apartment_id: owner.apartmentId,
    });
    if (error) return json({ error: "Guest pass could not be revoked" }, 503, cors);
    if (!revoked) return json({ error: "Guest pass is unavailable" }, 404, cors);
    return json({ data: { revoked: true } }, 200, cors);
  }

  const inspectRequest = inspectSchema.safeParse(payload);
  if (inspectRequest.success) {
    const digest = digestAsBytea(await tokenDigest(inspectRequest.data.token));
    const { data: pass, error } = await admin
      .rpc("inspect_guest_pass", { input_token_hash: digest })
      .maybeSingle();
    const inspectedPass = inspectedPassSchema.safeParse(pass);
    if (error) return json({ error: "Guest pass validation unavailable" }, 503, cors);
    if (!inspectedPass.success) return json({ error: "Guest pass is unavailable" }, 404, cors);

    const controllerAvailable = gateControllerConfigured();
    return json({
      data: {
        valid: true,
        expires_at: inspectedPass.data.expires_at,
        maintenance_mode: inspectedPass.data.maintenance_mode,
        controller_available: controllerAvailable,
        gate_available: controllerAvailable && !inspectedPass.data.maintenance_mode,
      },
    }, 200, cors);
  }

  const gateRequest = gateSchema.safeParse(payload);
  if (gateRequest.success) {
    const controllerUrl = Deno.env.get("GATE_CONTROLLER_URL");
    const controllerToken = Deno.env.get("GATE_CONTROLLER_TOKEN");
    if (!controllerUrl || !controllerToken) {
      return json({ error: "Gate controller is not configured" }, 503, cors);
    }

    let parsedControllerUrl: URL;
    try {
      parsedControllerUrl = new URL(controllerUrl);
    } catch {
      return json({ error: "Gate controller configuration is invalid" }, 503, cors);
    }
    if (parsedControllerUrl.protocol !== "https:") {
      return json({ error: "Gate controller configuration is invalid" }, 503, cors);
    }

    const digest = digestAsBytea(await tokenDigest(gateRequest.data.token));
    const { data: claim, error: claimError } = await admin
      .rpc("claim_guest_gate_command", {
        input_token_hash: digest,
        input_consume_use: gateRequest.data.command === "open",
      })
      .maybeSingle();
    if (claimError?.code === "55000") {
      return json({ error: "Gate opening is disabled during maintenance" }, 423, cors);
    }
    if (claimError) return json({ error: "Gate request is unavailable" }, 503, cors);
    const gateClaim = gateClaimSchema.safeParse(claim);
    if (!gateClaim.success) return json({ error: "Guest pass is unavailable or busy" }, 404, cors);

    let controllerAccepted = false;
    let commandOutcome: "accepted" | "failed" | "unknown" = "failed";
    try {
      const response = await fetch(parsedControllerUrl, {
        method: "POST",
        redirect: "error",
        headers: {
          "Authorization": `Bearer ${controllerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          command: gateRequest.data.command,
          request_id: crypto.randomUUID(),
          guest_pass_id: gateClaim.data.pass_id,
          apartment_id: gateClaim.data.apartment_id,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (response.ok) {
        const result: unknown = await response.json().catch(() => null);
        controllerAccepted = typeof result === "object" && result !== null &&
          "accepted" in result && result.accepted === true;
      }
    } catch {
      commandOutcome = "unknown";
    }

    if (controllerAccepted) commandOutcome = "accepted";
    const { error: auditError } = await admin.from("audit_logs").insert({
      actor_id: null,
      action: `GUEST_GATE_COMMAND_${commandOutcome.toUpperCase()}`,
      target_type: "guest_pass",
      target_id: gateClaim.data.pass_id,
      metadata: {
        apartment_id: gateClaim.data.apartment_id,
        command: gateRequest.data.command,
        outcome: commandOutcome,
      },
    });
    if (auditError) {
      return json({
        error: commandOutcome === "accepted"
          ? "Controller accepted the request, but its audit record could not be saved"
          : "Request outcome is uncertain because it could not be audited",
      }, 503, cors);
    }

    if (commandOutcome === "unknown") {
      return json({ error: "Gate request outcome is unknown; wait before retrying" }, 502, cors);
    }
    if (!controllerAccepted) {
      return json({ error: "Gate controller did not acknowledge the request" }, 502, cors);
    }
    return json({ data: { accepted: true } }, 200, cors);
  }

  return json({ error: "Invalid request" }, 400, cors);
});
