// POST /api/emma — brief EMMA.
//
// Cloud mode (Supabase configured): the client sends only { workspaceId,
// conversationId?, text }. The server authenticates, loads the workspace and
// the conversation history itself, checks plan and quota, takes the
// one-run-at-a-time lock, runs the agent with the plan's model, and persists
// history, proposals, transcript and usage. Nothing the client sends about the
// workspace, the history, the model or the plan is trusted.
//
// Demo mode (no Supabase, never in production): browser-only workspace, with
// strict validation of what the browser sends.

import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { historyCut, pushPart, type ChatMessage, type ChatPart } from "@/lib/chat";
import { PLANS } from "@/lib/plans";
import { CLOUD } from "@/lib/supabase/env";
import { supabaseAdmin } from "@/lib/supabase/server";
import { isResponse, requireUser } from "@/lib/server/auth";
import { describeAgentError, runAgent, type AgentRun } from "@/lib/server/agent";
import { fail, readJson } from "@/lib/server/http";
import { acquireRun, quotaRefusal, recordUsage, releaseRun, resolvePlan, usageThisMonth } from "@/lib/server/quota";
import { isWithinAllowance, loadWorkspace } from "@/lib/server/workspace";
import type { AgentEvent, Proposal, Workspace } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const NDJSON = { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" };

const CloudBody = z.object({
  workspaceId: z.string().uuid(),
  conversationId: z.string().uuid().optional(),
  text: z.string().trim().min(1).max(4000),
  messageId: z.string().regex(/^[\w-]{1,64}$/).optional(),
  editOf: z.string().regex(/^[\w-]{1,64}$/).optional(), // an earlier message being edited and sent again
  voice: z.boolean().optional(), // said aloud in "Talk to EMMA": answer for the ear
  talkStart: z.boolean().optional(), // first thing said in that conversation, for the transcript heading
});

export async function POST(req: Request) {
  if (!process.env.ANTHROPIC_API_KEY) return fail(503, "EMMA isn't connected yet. The server needs an Anthropic API key.");
  return CLOUD ? cloud(req) : demo(req);
}

async function cloud(req: Request) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const raw = await readJson(req, 16_000);
  if (isResponse(raw)) return raw;
  const parsed = CloudBody.safeParse(raw);
  if (!parsed.success) return fail(400, "Write a brief (up to 4,000 characters).");
  const { workspaceId, conversationId, text, messageId, editOf, voice, talkStart } = parsed.data;

  const admin = supabaseAdmin();
  const ws = await loadWorkspace(user.db, user.id, workspaceId);
  if (!ws) return fail(404, "Workspace not found.");
  if (ws.role === "viewer") return fail(403, "Viewers can read but not brief EMMA. Ask the owner for editor access.");

  const state = await resolvePlan(admin, user.id);
  const usage = await usageThisMonth(admin, user.id);
  const refusal = quotaRefusal(state, usage, "brief");
  if (refusal) return fail(402, refusal, { upgrade: state.plan.id !== "max" });
  if (ws.ownerId === user.id && !(await isWithinAllowance(admin, user.id, ws.id, state.plan.workspaces))) {
    return fail(402, `Your ${state.plan.name} plan includes ${state.plan.workspaces} workspace${state.plan.workspaces === 1 ? "" : "s"}. This one is read-only until you upgrade.`, { upgrade: true });
  }

  // The lock comes first, so a reply that is still being saved can't be read half done.
  const runId = await acquireRun(admin, user.id, "brief");
  if (!runId) return fail(429, "EMMA is still working on your last brief. Give her a moment.");
  const giveUp = async (status: number, message: string) => {
    await releaseRun(admin, runId);
    return fail(status, message);
  };

  // Conversation: existing (must belong to this workspace) or new.
  let convId = conversationId ?? null;
  let rows: { seq: number; role: "user" | "assistant"; content: Anthropic.Beta.BetaMessageParam["content"] }[] = [];
  let display: ChatMessage[] = [];
  let fork = false;
  if (convId) {
    const { data: conv } = await admin.from("conversations").select("id,workspace_id,display").eq("id", convId).maybeSingle();
    if (!conv || conv.workspace_id !== ws.id) return giveUp(404, "Conversation not found.");
    display = (conv.display as ChatMessage[]) ?? [];
    const { data, error } = await admin.from("messages").select("seq,role,content").eq("conversation_id", convId).order("seq", { ascending: true });
    if (error) return giveUp(500, "Couldn't load the conversation. Try again.");
    rows = (data ?? []) as typeof rows;

    // Editing a sent message: history is append-only, so the thread up to that
    // point is copied into a new conversation and the old one is left as it was.
    const at = editOf ? display.findIndex((m) => m.id === editOf && m.role === "user") : -1;
    if (at >= 0) {
      const cut = historyCut(rows, display, at);
      rows = rows.filter((r) => r.seq < cut);
      display = display.slice(0, at);
      convId = null;
      fork = true;
    }
  }
  const nextSeq = rows.length ? rows[rows.length - 1].seq + 1 : 0;
  const history = rows.map((r) => ({ role: r.role, content: r.content }) as Anthropic.Beta.BetaMessageParam);

  if (!convId) {
    const { data: conv, error } = await admin.from("conversations").insert({ workspace_id: ws.id, user_id: user.id, title: text.slice(0, 80) }).select("id").single();
    if (error || !conv) return giveUp(500, "Couldn't start a conversation. Try again.");
    convId = conv.id as string;
    if (fork && rows.length) {
      const { error: cErr } = await admin.from("messages").insert(rows.map((r) => ({ conversation_id: convId, seq: r.seq, role: r.role, content: r.content })));
      if (cErr) return giveUp(500, "Couldn't edit that message. Try again.");
    }
  }

  const userTurn: Anthropic.Beta.BetaMessageParam = { role: "user", content: text };
  const now = () => new Date().toISOString();
  const userMsg: ChatMessage = { id: messageId ?? crypto.randomUUID(), role: "user", parts: [{ type: "text", text }], at: now(), seq: nextSeq, ...(voice ? { voice, talkStart } : {}) };
  let emmaParts: ChatPart[] = [];
  const made: Proposal[] = []; // every card shown, saved even if the run stops or fails

  // Stop: /api/emma/stop marks this run, and the run notices here.
  const stop = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enc = new TextEncoder();
      const emit = (ev: AgentEvent) => {
        if (ev.type === "text") emmaParts = pushPart(emmaParts, { type: "text", text: ev.text });
        else if (ev.type === "status") emmaParts = pushPart(emmaParts, { type: "status", label: ev.label });
        else if (ev.type === "source") emmaParts = pushPart(emmaParts, { type: "source", title: ev.title, url: ev.url });
        else if (ev.type === "proposal") {
          made.push(ev.proposal);
          emmaParts = pushPart(emmaParts, { type: "proposal", id: ev.proposal.id });
        } else if (ev.type === "error") emmaParts = pushPart(emmaParts, { type: "error", message: ev.message });
        try { controller.enqueue(enc.encode(JSON.stringify(ev) + "\n")); } catch { /* client went away */ }
      };
      emit({ type: "conversation", id: convId! });

      let tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0 };
      let completed = false;
      let stopped = false;
      const watch = setInterval(async () => {
        const { data } = await admin.from("ai_runs").select("stop_requested_at").eq("id", runId).maybeSingle();
        if (data?.stop_requested_at) stop.abort();
      }, 700);
      try {
        const run = await runAgent({
          model: state.plan.model, ws: ws.data, history: [...history, userTurn],
          searchesLeft: Math.max(0, state.plan.searchesPerMonth - usage.searches), signal: stop.signal, emit, voice,
        });
        clearInterval(watch); // a Stop from here on is too late to matter
        tokens = run.tokens;
        stopped = run.stopped;
        completed = run.stopped ? countsWhenStopped(run) : run.completed && !run.refused;

        // Persist history (append-only). A stopped reply keeps only what was
        // said, as plain text, so no half-finished tool call reaches the model.
        const said = run.text.trim();
        const turns: Anthropic.Beta.BetaMessageParam[] = !run.stopped
          ? [userTurn, ...run.appended]
          : said || run.proposals.length
            ? [userTurn, { role: "assistant", content: [{ type: "text", text: `${said}\n\n(The person stopped this reply before it finished.)`.trim() }] }]
            : [];
        if (turns.length) {
          const { error: mErr } = await admin.from("messages").insert(turns.map((m, i) => ({ conversation_id: convId, seq: nextSeq + i, role: m.role, content: m.content })));
          if (mErr) console.error("[emma] messages insert failed", mErr.message);
        }
        emit({ type: "quota", briefsUsed: usage.briefs + (completed ? 1 : 0), briefsLimit: state.plan.briefsPerMonth, plan: state.plan.id });
        emit({ type: "done", messages: [] });
      } catch (err) {
        emit({ type: "error", message: describeAgentError(err) });
      } finally {
        clearInterval(watch);
        if (made.length) {
          const { error: pErr } = await admin.from("proposals").insert(made.map((p) => ({
            id: p.id, workspace_id: ws.id, conversation_id: convId, kind: p.kind, title: p.title.slice(0, 300),
            summary: p.summary.slice(0, 2000), review_note: p.reviewNote?.slice(0, 2000) ?? null, items: p.items,
          })));
          if (pErr) console.error("[emma] proposals insert failed", pErr.message);
        }
        const emmaMsg: ChatMessage = { id: crypto.randomUUID(), role: "emma", parts: emmaParts, at: now(), ...(stopped ? { stopped } : {}), ...(voice ? { voice } : {}) };
        await admin.from("conversations").update({ display: [...display, userMsg, emmaMsg].slice(-200), updated_at: now() }).eq("id", convId);
        await recordUsage(admin, { userId: user.id, workspaceId: ws.id, kind: "brief", model: state.plan.model, completed, tokens });
        await releaseRun(admin, runId);
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });
  return new Response(stream, { headers: NDJSON });
}

// A stopped reply counts as a brief only if it had already delivered something.
// Its AI cost is recorded either way, so the monthly cost cap still applies.
const countsWhenStopped = (run: AgentRun) => run.proposals.length > 0 || run.text.length >= 400;

// ---------------------------------------------------------------- demo mode

const Block = z.object({ type: z.string() }).passthrough();
const DemoBody = z.object({
  text: z.string().trim().min(1).max(4000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.union([z.string().max(20000), z.array(Block).max(60)]) })).max(80),
  workspace: z.object({ profile: z.object({ name: z.string() }).passthrough() }).passthrough(),
  voice: z.boolean().optional(),
});

async function demo(req: Request) {
  // A browser-only demo must never be an open, credit-spending endpoint in production.
  if (process.env.NODE_ENV === "production") return fail(503, "Accounts aren't set up on this server yet.");
  const raw = await readJson(req, 600_000);
  if (isResponse(raw)) return raw;
  const parsed = DemoBody.safeParse(raw);
  if (!parsed.success) return fail(400, "Bad request.");
  const { text, history, workspace, voice } = parsed.data;
  // Only plain user/assistant turns are accepted: no system-role messages can be smuggled in.
  const userTurn: Anthropic.Beta.BetaMessageParam = { role: "user", content: text };
  // Demo mode stops by closing the connection.
  const stop = new AbortController();
  req.signal.addEventListener("abort", () => stop.abort(), { once: true });

  const stream = new ReadableStream<Uint8Array>({
    cancel() { stop.abort(); },
    async start(controller) {
      const enc = new TextEncoder();
      const emit = (ev: AgentEvent) => { try { controller.enqueue(enc.encode(JSON.stringify(ev) + "\n")); } catch { /* gone */ } };
      try {
        const run = await runAgent({
          model: PLANS.max.model, ws: workspace as unknown as Workspace,
          history: [...(history as Anthropic.Beta.BetaMessageParam[]), userTurn], searchesLeft: 5, signal: stop.signal, emit, voice,
        });
        emit({ type: "usage", usage: { ...run.tokens, requests: 1 } });
        emit({ type: "done", messages: [userTurn, ...run.appended] });
      } catch (err) {
        emit({ type: "error", message: describeAgentError(err) });
      } finally {
        try { controller.close(); } catch { /* closed */ }
      }
    },
  });
  return new Response(stream, { headers: NDJSON });
}
