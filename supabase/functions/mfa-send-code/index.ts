// Supabase Edge Function: mfa-send-code
//
// Schickt Chefs und eigenen Fahrern nach dem Passwort einen 6-stelligen Code
// per E-Mail. Limits und die Wahl der Adresse prüft die Datenbank
// (mfa_request_code in 20261229100000_mfa_email.sql).
//
// Braucht die Secrets GMAIL_USER und GMAIL_APP_PASSWORD.

import { corsHeaders, json } from "../_shared/cors.ts";
import { internalError } from "../_shared/errors.ts";
import { hashCode, mfaCaller, randomCode, sendCodeMail } from "../_shared/mfa.ts";

// Bewusst locker: Ob es die Adresse gibt, zeigt erst der Code. Ausgeschlossen
// sind Zeichen, mit denen sich weitere Empfänger einschleusen ließen.
const EMAIL_PATTERN = /^[^\s@,;:<>"()[\]\\]+@[^\s@,;:<>"()[\]\\]+\.[^\s@,;:<>"()[\]\\]{2,}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const caller = await mfaCaller(req);
  if (!caller) return json({ error: "Invalid or expired session" }, 401);

  let body: { email?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const email = typeof body?.email === "string" ? body.email.trim() : "";
  if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) {
    return json({ error: "MFA_EMAIL_INVALID" }, 400);
  }

  const code = randomCode();
  const { data, error } = await caller.adminClient.rpc("mfa_request_code", {
    p_user_id: caller.userId,
    p_email: email || null,
    p_code_hash: await hashCode(caller.userId, code),
  });
  if (error) return internalError("mfa-send-code", error);
  if (data.status !== "OK") return json({ error: data.status }, 400);

  try {
    await sendCodeMail(data.email, code);
  } catch (cause) {
    console.error("[mfa-send-code]", cause);
    return json({ error: "MFA_SEND_FAILED" }, 502);
  }

  return json({ success: true, maskedEmail: data.masked_email });
});
