import { createClient, type SupabaseClient, type User } from "jsr:@supabase/supabase-js@2";
import { INTERNAL_ERROR_MESSAGE } from "./errors.ts";

interface VerifyBossResult {
  caller?: User;
  adminClient?: SupabaseClient;
  error?: string;
  status?: number;
}

// Die Rolle eines Kontos aus public.profiles
// (supabase/migrations/20260915110000_create_profiles.sql). Nicht aus dem
// user_metadata: das kann jeder Nutzer selbst ändern.
export async function getRole(
  adminClient: SupabaseClient,
  userId: string
): Promise<string | null> {
  const { data, error } = await adminClient
    .from("profiles")
    .select("role")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data?.role as string | undefined) ?? null;
}

// Confirms the request carries a valid session for a "boss" account, then
// hands back an admin client (service_role) for the caller to use. The
// service_role key never leaves this server-side runtime.
export async function verifyBoss(req: Request): Promise<VerifyBossResult> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return { error: "Missing Authorization header", status: 401 };
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Scoped to the caller's own JWT — only used to find out who's calling.
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const {
    data: { user: caller },
    error: callerError,
  } = await callerClient.auth.getUser();

  if (callerError || !caller) {
    return { error: "Invalid or expired session", status: 401 };
  }

  // x-audit-actor: Mit dem Service-Role-Schlüssel ist auth.uid() leer. Das
  // Änderungsprotokoll (20261210120000_audit_log.sql) liest den Chef dann aus
  // diesem Header, aber nur bei service_role — ein Client kann ihn nicht fälschen.
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    global: { headers: { "x-audit-actor": caller.id } },
  });

  // app_role() mit dem JWT des Aufrufers statt eines Blicks in profiles: Nur so
  // zählt auch die E-Mail-Bestätigung (20261229110000_enforce_mfa.sql). Der
  // Service-Role-Schlüssel ginge daran vorbei.
  const { data: role, error: roleError } = await callerClient.rpc("app_role");
  if (roleError) {
    console.error("[verify-boss]", roleError);
    return { error: INTERNAL_ERROR_MESSAGE, status: 500 };
  }
  if (role !== "boss") {
    return { error: "Only a boss account can do this", status: 403 };
  }

  return { caller, adminClient };
}
