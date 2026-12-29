// Supabase Edge Function: mfa-verify-code
//
// Löst den Code aus der E-Mail ein und gibt ein Geräte-Token zurück, mit dem
// sich dieses Gerät 6 Monate lang ohne Code anmelden kann. In der Datenbank
// steht nur dessen Hash. Versuche zählt mfa_redeem_code
// (20261229100000_mfa_email.sql).

import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { hashCode, hashToken, mfaCaller, randomToken } from "../_shared/mfa.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const caller = await mfaCaller(req);
  if (!caller) return json({ error: "Invalid or expired session" }, 401);

  let body: { code?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code)) return json({ error: "MFA_CODE_WRONG" }, 400);

  const deviceToken = randomToken();
  const { data: status, error } = await caller.adminClient.rpc("mfa_redeem_code", {
    p_user_id: caller.userId,
    p_session_id: caller.sessionId,
    p_code_hash: await hashCode(caller.userId, code),
    p_token_hash: await hashToken(deviceToken),
  });
  if (error) return internalError("mfa-verify-code", error);
  if (status !== "OK") return json({ error: status }, 400);

  return json({ success: true, deviceToken });
});
