import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3";

const baseCorsHeaders = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const createSchema = z.object({
  action: z.literal("create"),
  invitee_name: z.string().trim().min(2).max(80)
    .transform((value) => value.replace(/\s+/g, " ")),
  member_type: z.enum(["owner", "tenant"]),
}).strict();

const inspectSchema = z.object({
  action: z.literal("inspect"),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();

const listSchema = z.object({ action: z.literal("list") }).strict();

const removeMemberSchema = z.object({
  action: z.literal("remove-member"),
  member_login_name: z.string().trim().min(2).max(80)
    .transform((value) => value.replace(/\s+/g, " ")),
}).strict();

const acceptSchema = z.object({
  action: z.literal("accept"),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: z.string().min(6).max(128),
}).strict();

const familyOverviewSchema = z.object({
  apartment_id: z.string().uuid(),
  unit_number: z.string(),
  is_primary: z.boolean(),
  members: z.array(z.object({
    name: z.string(),
    login_name: z.string(),
    member_type: z.enum(["owner", "tenant"]),
    is_primary: z.boolean(),
    joined_at: z.string().nullable(),
  })),
  invitations: z.array(z.object({
    id: z.string().uuid(),
    invitee_name: z.string(),
    member_type: z.enum(["owner", "tenant"]),
    created_at: z.string(),
    expires_at: z.string(),
    accepted_at: z.string().nullable(),
    revoked_at: z.string().nullable(),
    token_ciphertext: z.string().nullable(),
  })),
});

let invitationEncryptionKey: Promise<CryptoKey> | undefined;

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

function createToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function tokenHash(token: string) {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  ));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `\\x${hex}`;
}

function bytesAsBytea(bytes: Uint8Array) {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `\\x${hex}`;
}

function byteaAsBytes(value: string) {
  const match = /^\\x([0-9a-f]{142})$/i.exec(value);
  if (!match) throw new Error("Invalid encrypted family invitation token");
  return Uint8Array.from(
    match[1].match(/.{2}/g) ?? [],
    (byte) => Number.parseInt(byte, 16),
  );
}

function getInvitationEncryptionKey() {
  invitationEncryptionKey ??= (async () => {
    const encodedKey = Deno.env.get("GUEST_TOKEN_ENCRYPTION_KEY");
    if (!encodedKey) throw new Error("Family invitation encryption is not configured");
    const decoded = atob(encodedKey);
    const rawKey = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    if (rawKey.byteLength !== 32) throw new Error("Family invitation encryption key is invalid");
    const baseKey = await crypto.subtle.importKey("raw", rawKey, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new TextEncoder().encode("bedaya-gate42"),
        info: new TextEncoder().encode("family-invitation-token-v1"),
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  })();
  return invitationEncryptionKey;
}

async function encryptToken(token: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await getInvitationEncryptionKey(),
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
    await getInvitationEncryptionKey(),
    bytes.subarray(12),
  );
  return new TextDecoder().decode(token);
}

function normalizeName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

async function familyAuthEmail(unitNumber: string, fullName: string) {
  const identifier = `${unitNumber.trim().toLowerCase()}\u0000${normalizeName(fullName)}`;
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(identifier),
  ));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `member-${hex}@login.bedaya.invalid`;
}

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error("Family invitation service is not configured");
  }
  return createClient(url, serviceRoleKey);
}

async function getAuthenticatedCaller(request: Request) {
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const authorization = request.headers.get("Authorization");
  if (!url || !anonKey || !authorization?.startsWith("Bearer ")) {
    return { client: null, userId: null, error: "Authentication required" };
  }

  const client = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const accessToken = authorization.slice("Bearer ".length);
  const { data, error } = await client.auth.getUser(accessToken);
  if (error || !data.user) {
    return { client: null, userId: null, error: "Invalid session" };
  }
  return { client, userId: data.user.id, error: null };
}

Deno.serve(async (request) => {
  const cors = corsHeaders(request);
  if (!cors) return json({ error: "Origin not allowed" }, 403);
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, cors);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "Invalid request" }, 400, cors);
  }

  const action = z.discriminatedUnion("action", [
    createSchema,
    listSchema,
    removeMemberSchema,
    inspectSchema,
    acceptSchema,
  ]).safeParse(payload);
  if (!action.success) return json({ error: "Invalid request" }, 400, cors);

  if (action.data.action === "create") {
    const callerResult = await getAuthenticatedCaller(request);
    if (!callerResult.client || !callerResult.userId) {
      return json({ error: callerResult.error }, 401, cors);
    }

    let admin: ReturnType<typeof serviceClient>;
    try {
      admin = serviceClient();
    } catch (error) {
      console.error("Family invitation service is not configured:", error);
      return json({ error: "Invitation service is not configured" }, 503, cors);
    }

    const token = createToken();
    const hash = await tokenHash(token);
    let encryptedToken: string;
    try {
      encryptedToken = await encryptToken(token);
    } catch (error) {
      console.error("Could not encrypt family invitation token:", error);
      return json({ error: "Invitation service is not configured" }, 503, cors);
    }

    const { data: created, error: createError } = await admin.rpc(
      "create_family_invitation",
      {
        target_user_id: callerResult.userId,
        target_invitee_name: action.data.invitee_name,
        target_member_type: action.data.member_type,
        target_token_hash: hash,
        target_token_ciphertext: encryptedToken,
      },
    );
    if (createError || !created?.[0]) {
      if (createError?.code === "23505") {
        return json({ error: "An active account or invitation already uses this name" }, 409, cors);
      }
      if (createError?.code === "42501") {
        return json({ error: "Only the primary apartment account can create invitations" }, 403, cors);
      }
      console.error("Could not create family invitation:", createError);
      return json({ error: "Invitation could not be created" }, 503, cors);
    }

    const appOrigin = request.headers.get("Origin") || "https://bedaya-42.web.app";
    const invitationUrl = new URL("/family-invite.html", appOrigin);
    invitationUrl.hash = token;
    return json({
      data: {
        invitation_id: created[0].invitation_id,
        expires_at: created[0].expires_at,
        invitation_url: invitationUrl.href,
      },
    }, 201, cors);
  }

  if (action.data.action === "list") {
    const callerResult = await getAuthenticatedCaller(request);
    if (!callerResult.client) {
      return json({ error: callerResult.error }, 401, cors);
    }
    const { data: overview, error } = await callerResult.client.rpc("get_my_family_overview");
    if (error) {
      console.error("Could not load family overview:", error);
      return json({ error: "Family information is temporarily unavailable" }, 503, cors);
    }
    const parsedOverview = familyOverviewSchema.safeParse(overview);
    if (!parsedOverview.success) {
      if (!overview) return json({ error: "Active apartment membership was not found" }, 403, cors);
      console.error("Family overview response has an invalid shape:", parsedOverview.error);
      return json({ error: "Family information is temporarily unavailable" }, 503, cors);
    }

    try {
      const appOrigin = request.headers.get("Origin") || "https://bedaya-42.web.app";
      const invitations = await Promise.all(parsedOverview.data.invitations.map(async (invitation) => {
        const { token_ciphertext: ciphertext, ...details } = invitation;
        if (!ciphertext) return details;
        const invitationUrl = new URL("/family-invite.html", appOrigin);
        invitationUrl.hash = await decryptToken(ciphertext);
        return { ...details, invitation_url: invitationUrl.href };
      }));
      const acceptedNames = new Set(invitations
        .filter((invitation) => invitation.accepted_at && !invitation.revoked_at)
        .map((invitation) => normalizeName(invitation.invitee_name)));
      const members = parsedOverview.data.members.map((member) => ({
        ...member,
        can_remove: parsedOverview.data.is_primary &&
          !member.is_primary &&
          acceptedNames.has(normalizeName(member.login_name)),
      }));
      return json({
        data: { ...parsedOverview.data, members, invitations },
      }, 200, cors);
    } catch (error) {
      console.error("Could not restore a valid family invitation link:", error);
      return json({ error: "Family invitation links are temporarily unavailable" }, 503, cors);
    }
  }

  if (action.data.action === "remove-member") {
    const callerResult = await getAuthenticatedCaller(request);
    if (!callerResult.client || !callerResult.userId) {
      return json({ error: callerResult.error }, 401, cors);
    }

    let admin: ReturnType<typeof serviceClient>;
    try {
      admin = serviceClient();
    } catch (error) {
      console.error("Family invitation service is not configured:", error);
      return json({ error: "Invitation service is not configured" }, 503, cors);
    }

    const { data: result, error } = await admin.rpc("remove_family_member", {
      target_actor_id: callerResult.userId,
      target_member_login_name: normalizeName(action.data.member_login_name),
    });
    if (error) {
      if (error.code === "42501") {
        return json({ error: "Only the primary account can remove invited members" }, 403, cors);
      }
      if (error.code === "P0002") {
        return json({ error: "The active family member could not be found" }, 404, cors);
      }
      if (error.code === "55000") {
        return json({ error: "This account cannot be removed because it has invitation history" }, 409, cors);
      }
      console.error("Could not remove family member:", error);
      return json({ error: "Family member could not be removed" }, 503, cors);
    }

    if (!result || result.removed !== true) {
      return json({ error: "The active family member could not be found" }, 404, cors);
    }

    return json({
      data: {
        removed: true,
        revoked_guest_passes: result.revoked_guest_passes,
      },
    }, 200, cors);
  }

  let admin: ReturnType<typeof serviceClient>;
  try {
    admin = serviceClient();
  } catch (error) {
    console.error("Family invitation service is not configured:", error);
    return json({ error: "Invitation service is not configured" }, 503, cors);
  }
  const hash = await tokenHash(action.data.token);

  if (action.data.action === "inspect") {
    const { data, error } = await admin.rpc("inspect_family_invitation", {
      target_token_hash: hash,
    });
    if (error) {
      console.error("Could not inspect family invitation:", error);
      return json({ error: "Invitation service is temporarily unavailable" }, 503, cors);
    }
    if (!data) return json({ error: "Invitation is invalid or expired" }, 410, cors);
    return json({ data }, 200, cors);
  }

  const { data: invitation, error: inspectError } = await admin.rpc(
    "inspect_family_invitation",
    { target_token_hash: hash },
  );
  if (inspectError) {
    console.error("Could not validate family invitation:", inspectError);
    return json({ error: "Invitation service is temporarily unavailable" }, 503, cors);
  }
  if (!invitation) return json({ error: "Invitation is invalid or expired" }, 410, cors);

  const { data: created, error: accountError } = await admin.auth.admin.createUser({
    email: await familyAuthEmail(invitation.unit_number, invitation.invitee_name),
    email_confirm: true,
    password: action.data.password,
    user_metadata: {
      full_name: invitation.invitee_name,
      apartment_number: invitation.unit_number,
      member_type: invitation.member_type,
      account_type: "family_member",
    },
  });
  if (accountError || !created.user) {
    if (accountError) console.error("Could not create invited family account:", accountError);
    return json({ error: "Account could not be created; the invitation may already be used" }, 409, cors);
  }

  const { data: accepted, error: acceptError } = await admin.rpc(
    "accept_family_invitation",
    {
      target_token_hash: hash,
      target_user_id: created.user.id,
    },
  );
  if (acceptError || !accepted) {
    const { error: cleanupError } = await admin.auth.admin.deleteUser(created.user.id);
    if (cleanupError) {
      console.error("Could not remove unlinked invited account:", cleanupError);
      return json({ error: "Invitation could not be completed; contact building administration" }, 503, cors);
    }
    if (acceptError?.code === "23505" || acceptError?.code === "22023") {
      return json({ error: "Invitation is invalid, expired, or already used" }, 409, cors);
    }
    console.error("Could not accept family invitation:", acceptError);
    return json({ error: "Invitation could not be completed" }, 503, cors);
  }

  return json({ data: accepted }, 201, cors);
});
