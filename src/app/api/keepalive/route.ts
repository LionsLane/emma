// A free Supabase project is paused after a week without use, which breaks every
// sign-in. Vercel calls this once a day (vercel.json) so the database stays awake.
import { createClient } from "@supabase/supabase-js";
import { CLOUD, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!CLOUD) return Response.json({ ok: true, cloud: false });
  const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  // Reading as a visitor returns no rows (row level security). Any answer from the database counts.
  const { error } = await db.from("profiles").select("id").limit(1);
  const ok = !error || error.code === "42501";
  return Response.json({ ok }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
