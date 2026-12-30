import { requireInboxAssurance } from '../_shared/inbox-assurance.ts'
import { createClient } from "npm:@supabase/supabase-js@2";
import { timingSafeEqual } from "../_shared/secret.ts";

const DEFAULT_ORIGIN = "https://ivanmanfre.github.io";

export function corsHeaders(origin: string | null): Record<string, string> {
  const allowed =
    origin &&
      (origin === DEFAULT_ORIGIN ||
        /^http:\/\/(localhost|127\.0\.0\.1):\d{4,5}$/.test(origin))
      ? origin
      : DEFAULT_ORIGIN;
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers":
      "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}

export type BriefAuthResult =
  | { ok: true; role: "service_role" | "authenticated" }
  | { ok: false; status: number; error: string };

export async function verifyBriefCaller(req: Request): Promise<BriefAuthResult> {
  const sbUrl = Deno.env.get("SUPABASE_URL");
  const sbServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const sbAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? sbServiceKey;
  const allowedUserId = Deno.env.get("INBOX_CLAUDE_ALLOWED_USER_ID");

  if (!sbUrl || !sbServiceKey || !sbAnonKey) {
    return { ok: false, status: 503, error: "not_configured" };
  }

  const authz = req.headers.get("authorization") ?? "";
  const token = authz.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return { ok: false, status: 401, error: "unauthenticated" };
  }

  if (timingSafeEqual(token, sbServiceKey)) {
    return { ok: true, role: "service_role" };
  }

  if (!allowedUserId) {
    console.error("get-morning-brief refusing: INBOX_CLAUDE_ALLOWED_USER_ID not set");
    return { ok: false, status: 503, error: "not_configured" };
  }

  const authClient = createClient(sbUrl, sbAnonKey, {
    auth: { persistSession: false },
  });
  const { data, error } = requireInboxAssurance(await authClient.auth.getUser(token), token);
  if (error || !data?.user) {
    return { ok: false, status: 401, error: "invalid_token" };
  }
  if (data.user.id !== allowedUserId) {
    return { ok: false, status: 403, error: "forbidden_user" };
  }
  return { ok: true, role: "authenticated" };
}
