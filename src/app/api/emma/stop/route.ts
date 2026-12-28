// POST /api/emma/stop — ask the signed-in person's running brief to stop.
// The reply that is running notices within a second, saves what it has said and
// ends its own stream.

import { CLOUD } from "@/lib/supabase/env";
import { supabaseAdmin } from "@/lib/supabase/server";
import { isResponse, requireUser } from "@/lib/server/auth";
import { fail } from "@/lib/server/http";

export const runtime = "nodejs";

export async function POST(req: Request) {
  // Demo mode stops by closing the connection, so there is nothing to record.
  if (!CLOUD) return fail(404, "Nothing to stop.");
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const { data, error } = await supabaseAdmin()
    .from("ai_runs")
    .update({ stop_requested_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .eq("kind", "brief")
    .is("finished_at", null)
    .select("id");
  if (error) {
    console.error("[emma] stop failed", error.message);
    return fail(500, "Couldn't stop. Try again.");
  }
  return Response.json({ stopping: Boolean(data?.length) });
}
