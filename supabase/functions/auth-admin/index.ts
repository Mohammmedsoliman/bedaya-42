import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3";

const baseCorsHeaders = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-bootstrap-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const statusSchema = z.object({
  action: z.enum(["suspend", "reactivate"]),
  user_id: z.string().uuid(),
});

const bootstrapSchema = z.object({
  action: z.literal("provision-first-admin"),
  user_id: z.string().uuid(),
});

const setSignupCodeSchema = z.object({
  action: z.literal("set-signup-code"),
  signup_code: z.string().min(4).max(128),
});

const adminSignupCodeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("get-signup-code") }),
  z.object({
    action: z.literal("admin-set-signup-code"),
    signup_code: z.string().min(4).max(128),
  }),
]);

const signupCodeSettingsSchema = z.object({
  configured: z.boolean(),
  ciphertext_hex: z.string().regex(/^(?:[0-9a-f]{2}){28,540}$/i).nullable(),
});

const adminSettingsSchema = z.object({
  signup_code_configured: z.boolean(),
  maintenance_mode: z.boolean(),
});

const apartmentNumberSchema = z.string().trim().min(1).max(32)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,30}[A-Za-z0-9])?$/);

const registerSchema = z.object({
  action: z.literal("register"),
  apartment_number: apartmentNumberSchema.optional(),
  apartment_numbers: z.array(apartmentNumberSchema).min(1).max(10).optional(),
  full_name: z.string().trim().min(2).max(120),
  phone_number: z.string().trim().regex(/^01[0125]\d{8}$/).optional(),
  password: z.string().min(6).max(128),
  signup_code: z.string().min(1).max(128),
}).superRefine((data, context) => {
  const hasSingleApartment = data.apartment_number !== undefined;
  const hasApartmentList = data.apartment_numbers !== undefined;
  if (hasSingleApartment === hasApartmentList) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provide either apartment_number or apartment_numbers",
      path: ["apartment_numbers"],
    });
  }

  const apartmentNumbers = data.apartment_numbers
    ?? (data.apartment_number ? [data.apartment_number] : []);
  const normalizedNumbers = apartmentNumbers.map((unit) => unit.toLowerCase());
  if (new Set(normalizedNumbers).size !== normalizedNumbers.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Apartment numbers must be unique",
      path: ["apartment_numbers"],
    });
  }
});

function corsHeaders(request: Request) {
  const allowedOrigins = (Deno.env.get("ALLOWED_APP_ORIGIN") ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const origin = request.headers.get("Origin");
  if (!origin) {
    return baseCorsHeaders;
  }
  if (!allowedOrigins.includes(origin)) {
    return null;
  }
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

function constantTimeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

let signupCodeEncryptionKey: Promise<CryptoKey> | undefined;

function getSignupCodeEncryptionKey() {
  signupCodeEncryptionKey ??= (async () => {
    const encodedKey = Deno.env.get("SIGNUP_CODE_ENCRYPTION_KEY");
    if (!encodedKey) throw new Error("Signup code encryption is not configured");
    const decoded = atob(encodedKey);
    const rawKey = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    if (rawKey.byteLength !== 32) throw new Error("Signup code encryption key is invalid");
    return await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
  })();
  return signupCodeEncryptionKey;
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string) {
  if (!/^(?:[0-9a-f]{2}){28,540}$/i.test(hex)) {
    throw new Error("Invalid encrypted signup code");
  }
  return Uint8Array.from(
    hex.match(/.{2}/g) ?? [],
    (byte) => Number.parseInt(byte, 16),
  );
}

const signupCodeAad = new TextEncoder().encode("bedaya/signup-code/v1");

async function encryptSignupCode(code: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: signupCodeAad },
    await getSignupCodeEncryptionKey(),
    new TextEncoder().encode(code),
  ));
  const ciphertext = new Uint8Array(iv.length + encrypted.length);
  ciphertext.set(iv);
  ciphertext.set(encrypted, iv.length);
  return `\\x${bytesToHex(ciphertext)}`;
}

async function decryptSignupCode(ciphertextHex: string) {
  const bytes = hexToBytes(ciphertextHex);
  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.subarray(0, 12),
      additionalData: signupCodeAad,
    },
    await getSignupCodeEncryptionKey(),
    bytes.subarray(12),
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(decrypted);
}

function classifySignupCodeRpcError(code: string, message: string) {
  const normalizedMessage = message.toLowerCase();
  if (
    normalizedMessage.includes("cannot affect row a second time") ||
    normalizedMessage.includes("on conflict")
  ) {
    return "duplicate_conflict";
  }
  if (normalizedMessage.includes("more than one row returned by a subquery")) {
    return "scalar_subquery_multiple_rows";
  }
  if (normalizedMessage.includes("query returned more than one row")) {
    return "strict_query_multiple_rows";
  }
  if (
    normalizedMessage.includes("json object requested") ||
    normalizedMessage.includes("multiple (or no) rows returned")
  ) {
    return "postgrest_single_object_multiple_rows";
  }
  if (
    normalizedMessage.includes("more than one row") ||
    normalizedMessage.includes("multiple rows")
  ) {
    return "multiple_rows";
  }
  if (code === "21000") return "multiple_rows_unclassified";
  return "unclassified";
}

async function verifyAdministrator(request: Request, supabaseUrl: string, anonKey: string) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return { error: "Authentication required", status: 401 } as const;
  }

  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const token = authorization.slice("Bearer ".length);
  const { data: authData, error: authError } = await caller.auth.getUser(token);
  if (authError || !authData.user) {
    return { error: "Invalid session", status: 401 } as const;
  }

  const { data: context, error: contextError } = await caller.rpc("get_my_context");
  if (contextError) {
    return { error: "Authorization unavailable", status: 403 } as const;
  }
  if (!context || context.role !== "admin" || context.profile_status !== "active") {
    return { error: "Administrator permission required", status: 403 } as const;
  }

  return { caller, userId: authData.user.id } as const;
}

Deno.serve(async (request, info) => {
  const cors = corsHeaders(request);
  if (!cors) {
    return json({ error: "Origin not allowed" }, 403);
  }

  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }

  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, cors);
  }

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

  const bootstrap = bootstrapSchema.safeParse(payload);
  if (bootstrap.success) {
    const expectedSecret = Deno.env.get("IAM_BOOTSTRAP_SECRET");
    const suppliedSecret = request.headers.get("x-bootstrap-secret") ?? "";

    if (!expectedSecret || !constantTimeEqual(suppliedSecret, expectedSecret)) {
      return json({ error: "Invalid bootstrap credentials" }, 403, cors);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const { data, error } = await admin.rpc(
      "bootstrap_first_admin",
      { target_user_id: bootstrap.data.user_id },
    );

    if (error) {
      return json({ error: "Bootstrap operation failed" }, 409, cors);
    }

    return json({ data }, 200, cors);
  }

  const setSignupCode = setSignupCodeSchema.safeParse(payload);
  if (setSignupCode.success) {
    const expectedSecret = Deno.env.get("IAM_BOOTSTRAP_SECRET");
    const suppliedSecret = request.headers.get("x-bootstrap-secret") ?? "";

    if (!expectedSecret || !constantTimeEqual(suppliedSecret, expectedSecret)) {
      return json({ error: "Invalid bootstrap credentials" }, 403, cors);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    let encryptedCode: string;
    try {
      encryptedCode = await encryptSignupCode(setSignupCode.data.signup_code);
    } catch (error) {
      console.error("Signup code encryption unavailable:", error);
      return json({ error: "Signup code could not be configured" }, 503, cors);
    }

    const { error } = await admin.rpc("internal_set_signup_access_code_secure", {
      target_actor_id: null,
      input_code: setSignupCode.data.signup_code,
      input_code_ciphertext: encryptedCode,
    });

    if (error) {
      return json({ error: "Signup code could not be configured" }, 500, cors);
    }

    return json({ data: { configured: true } }, 200, cors);
  }

  const adminSignupCode = adminSignupCodeSchema.safeParse(payload);
  if (adminSignupCode.success) {
    const verified = await verifyAdministrator(request, supabaseUrl, anonKey);
    if ("error" in verified) {
      return json({ error: verified.error }, verified.status, cors);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    if (adminSignupCode.data.action === "get-signup-code") {
      const [{ data: settings, error: settingsError }, { data: storedCode, error: codeError }] =
        await Promise.all([
          verified.caller.rpc("admin_get_settings"),
          admin.rpc("internal_get_signup_access_code"),
        ]);
      const parsedSettings = adminSettingsSchema.safeParse(settings);
      const parsedStoredCode = signupCodeSettingsSchema.safeParse(storedCode);
      if (settingsError || codeError || !parsedSettings.success || !parsedStoredCode.success) {
        return json({ error: "Signup code settings are unavailable" }, 503, cors);
      }

      let signupCode: string | null = null;
      if (parsedStoredCode.data.configured && parsedStoredCode.data.ciphertext_hex) {
        try {
          signupCode = await decryptSignupCode(parsedStoredCode.data.ciphertext_hex);
          if (signupCode.length < 4 || signupCode.length > 128) {
            throw new Error("Decrypted signup code has an invalid length");
          }
        } catch (error) {
          console.error("Signup code decryption failed:", error);
          return json({ error: "Signup code could not be retrieved" }, 503, cors);
        }
      }

      return json({
        data: {
          signup_code_configured: parsedStoredCode.data.configured,
          signup_code_needs_reissue: parsedStoredCode.data.configured && signupCode === null,
          signup_code: signupCode,
          maintenance_mode: parsedSettings.data.maintenance_mode,
        },
      }, 200, cors);
    }

    let encryptedCode: string;
    try {
      encryptedCode = await encryptSignupCode(adminSignupCode.data.signup_code);
    } catch (error) {
      console.error("Signup code encryption unavailable:", error);
      return json({ error: "Signup code could not be saved" }, 503, cors);
    }

    const { error } = await admin.rpc("internal_set_signup_access_code_secure", {
      target_actor_id: verified.userId,
      input_code: adminSignupCode.data.signup_code,
      input_code_ciphertext: encryptedCode,
    });
    if (error) {
      const errorCode = typeof error.code === "string" ? error.code : "UNKNOWN";
      const errorClass = classifySignupCodeRpcError(
        errorCode,
        [
          error.message,
          error.details,
          error.hint,
        ].filter((value): value is string => typeof value === "string").join(" "),
      );
      console.error("Signup code update RPC failed", { code: errorCode, errorClass });
      return json({
        error: "Signup code could not be saved",
        error_code: errorCode,
        error_class: errorClass,
      }, 503, cors);
    }

    return json({
      data: {
        signup_code_configured: true,
        signup_code_needs_reissue: false,
        signup_code: adminSignupCode.data.signup_code,
      },
    }, 200, cors);
  }

  const registration = registerSchema.safeParse(payload);
  if (registration.success) {
    const admin = createClient(supabaseUrl, serviceRoleKey);
    const apartmentNumbers = registration.data.apartment_numbers
      ?? (registration.data.apartment_number ? [registration.data.apartment_number] : []);
    const sourceKey = request.headers.get("cf-connecting-ip")
      ?? request.headers.get("x-real-ip")
      ?? info.remoteAddr.hostname;

    const { data: codeIsValid, error: codeError } = await admin.rpc(
      "internal_signup_code_is_valid",
      { input_code: registration.data.signup_code, source_key: sourceKey },
    );
    if (codeError) {
      return json({ error: "Registration is temporarily unavailable" }, 503, cors);
    }
    if (!codeIsValid) {
      return json({ error: "invalid_signup_code" }, 403, cors);
    }

    for (const apartmentNumber of apartmentNumbers) {
      const { data: apartmentId, error: apartmentError } = await admin.rpc(
        "internal_available_apartment_for_signup",
        { input_unit_number: apartmentNumber },
      );
      if (apartmentError) {
        return json({ error: "Registration is temporarily unavailable" }, 503, cors);
      }
      if (!apartmentId) {
        return json({ error: "apartment_unavailable" }, 409, cors);
      }
    }

    const createdUserIds: string[] = [];
    const rollbackCreatedUsers = async () => {
      const cleanupResults = await Promise.allSettled(
        createdUserIds.map((userId) => admin.auth.admin.deleteUser(userId)),
      );
      return cleanupResults.some((result) =>
        result.status === "rejected"
        || (result.status === "fulfilled" && result.value.error !== null)
      );
    };

    for (const apartmentNumber of apartmentNumbers) {
      const canonicalUnit = apartmentNumber.toLowerCase();
      const internalAuthEmail = `unit-${canonicalUnit}@login.bedaya.invalid`;
      try {
        const { data: created, error: createError } = await admin.auth.admin.createUser({
          email: internalAuthEmail,
          email_confirm: true,
          password: registration.data.password,
          user_metadata: {
            full_name: registration.data.full_name,
            phone_number: registration.data.phone_number ?? null,
            apartment_number: apartmentNumber,
          },
        });

        if (created.user) {
          createdUserIds.push(created.user.id);
        }
        if (createError || !created.user) {
          const cleanupFailed = await rollbackCreatedUsers();
          if (cleanupFailed) {
            console.error("Could not roll back incomplete multi-apartment signup");
          }
          return json(
            { error: cleanupFailed ? "Registration is temporarily unavailable" : "apartment_unavailable" },
            cleanupFailed ? 503 : 409,
            cors,
          );
        }
      } catch {
        const cleanupFailed = await rollbackCreatedUsers();
        console.error("Multi-apartment account creation failed unexpectedly", {
          rollback_failed: cleanupFailed,
        });
        return json({ error: "Registration is temporarily unavailable" }, 503, cors);
      }
    }

    let membershipError: { code: string } | null = null;
    try {
      const { error } = await admin.rpc("internal_complete_multi_unit_signup", {
        target_user_ids: createdUserIds,
        input_unit_numbers: apartmentNumbers,
        input_code: registration.data.signup_code,
        source_key: sourceKey,
      });
      membershipError = error ? { code: error.code } : null;
    } catch {
      const cleanupFailed = await rollbackCreatedUsers();
      console.error("Multi-apartment membership operation failed unexpectedly", {
        rollback_failed: cleanupFailed,
      });
      return json({ error: "Registration is temporarily unavailable" }, 503, cors);
    }

    if (membershipError) {
      const cleanupFailed = await rollbackCreatedUsers();
      if (cleanupFailed) {
        console.error("Could not roll back failed multi-apartment signup", {
          code: membershipError.code,
        });
      }
      const apartmentUnavailable = membershipError.code === "P0002";
      const signupCodeInvalid = membershipError.code === "42501";
      const status = cleanupFailed
        ? 503
        : signupCodeInvalid
          ? 403
          : apartmentUnavailable
            ? 409
            : 503;
      return json(
        {
          error: status === 403
            ? "invalid_signup_code"
            : status === 409
              ? "apartment_unavailable"
              : "Registration is temporarily unavailable",
        },
        status,
        cors,
      );
    }

    return json({
      data: {
        user_id: createdUserIds[0],
        user_ids: createdUserIds,
      },
    }, 201, cors);
  }

  const parsed = statusSchema.safeParse(payload);
  if (!parsed.success) {
    return json({ error: "Invalid request" }, 400, cors);
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return json({ error: "Authentication required" }, 401, cors);
  }

  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
  });

  const token = authorization.slice("Bearer ".length);
  const { data: authData, error: authError } = await caller.auth.getUser(token);
  if (authError || !authData.user) {
    return json({ error: "Invalid session" }, 401, cors);
  }

  const { data: context, error: contextError } = await caller.rpc("get_my_context");
  if (contextError) {
    return json({ error: "Authorization unavailable" }, 403, cors);
  }
  if (!context || context.role !== "admin" || context.profile_status !== "active") {
    return json({ error: "Administrator permission required" }, 403, cors);
  }

  const targetStatus = parsed.data.action === "suspend" ? "suspended" : "active";
  const admin = createClient(supabaseUrl, serviceRoleKey);

  if (parsed.data.action === "reactivate") {
    const { error: banError } = await admin.auth.admin.updateUserById(
      parsed.data.user_id,
      { ban_duration: "0s" },
    );
    if (banError) {
      return json({ error: "Session activation failed" }, 500, cors);
    }
  }

  const { data, error } = await caller.rpc("admin_set_account_status", {
    target_user_id: parsed.data.user_id,
    target_status: targetStatus,
  });

  if (error) {
    return json({ error: "Account status operation failed" }, 409, cors);
  }

  if (parsed.data.action === "suspend") {
    const { error: banError } = await admin.auth.admin.updateUserById(
      parsed.data.user_id,
      { ban_duration: "876000h" },
    );
    if (banError) {
      return json({ error: "Session invalidation failed" }, 500, cors);
    }
  }

  return json({ data }, 200, cors);
});
