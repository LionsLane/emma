// The rendered transcript, shared by server (persisted in conversations.display)
// and client (live stream).

export type ChatPart =
  | { type: "text"; text: string }
  | { type: "status"; label: string }
  | { type: "proposal"; id: string }
  | { type: "source"; title: string; url: string }
  | { type: "error"; message: string };

export interface ChatMessage {
  id: string;
  role: "user" | "emma";
  parts: ChatPart[];
  at: string;
  seq?: number; // user messages: where this turn starts in the model history
  stopped?: boolean; // emma messages: the person stopped this reply
  unsent?: boolean; // browser only: the server never accepted this message
  replaces?: string; // browser only: what an unsent edit was replacing
  voice?: boolean; // said or heard in "Talk to EMMA"
  talkStart?: boolean; // user messages: the first thing said in a voice conversation
}

export const messageText = (m: ChatMessage) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("");

// Append a part, merging streamed text into the running text part.
export function pushPart(parts: ChatPart[], part: ChatPart): ChatPart[] {
  const last = parts[parts.length - 1];
  if (part.type === "text" && last?.type === "text") return [...parts.slice(0, -1), { type: "text", text: last.text + part.text }];
  return [...parts, part];
}

// Editing a sent message starts a new thread that keeps everything before it.
// Returns the history `seq` to cut at: rows below it are copied across.
export function historyCut(rows: { seq: number; role: string; content: unknown }[], display: ChatMessage[], index: number): number {
  const end = rows.length ? rows[rows.length - 1].seq + 1 : 0;
  const own = display[index]?.seq;
  if (own !== undefined) return Math.min(own, end);
  // Messages saved before `seq` existed: line user turns up with history, newest first.
  let cut = end;
  let r = rows.length - 1;
  for (let i = display.length - 1; i >= index; i--) {
    const m = display[i];
    if (m.role !== "user") continue;
    if (m.seq !== undefined) {
      cut = Math.min(cut, m.seq);
      while (r >= 0 && rows[r].seq >= cut) r--;
      continue;
    }
    const text = messageText(m);
    let k = r;
    while (k >= 0 && !(rows[k].role === "user" && rows[k].content === text)) k--;
    if (k >= 0) {
      cut = Math.min(cut, rows[k].seq);
      r = k - 1;
    }
  }
  return cut;
}
