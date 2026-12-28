"use client";

import { hostOf, safeHref } from "@/lib/safe";
import { Fragment, useEffect, useRef, useState } from "react";
import { useEmma, type ChatMessage } from "@/lib/store";
import { messageText } from "@/lib/chat";
import { useDictation, VOICE_LANGS } from "@/lib/dictation";
import { Markdown } from "./Markdown";
import { ProposalCard } from "./ProposalCard";
import { Orb } from "./Orb";
import { IconCalendar, IconChart, IconPen, IconSearch, IconSend, IconUsers, IconMail, IconMegaphone, IconMic, IconStop } from "./icons";
import { useHealth } from "./health";

export const QUICK_COMMANDS = [
  { icon: IconCalendar, label: "Build a calendar", prompt: "Build a content calendar for the next four weeks. Use our key dates and keep every sector in the mix." },
  { icon: IconPen, label: "Write a blog", prompt: "Write a blog post for our strongest offering, then save it to the library with three social cut-downs." },
  { icon: IconUsers, label: "Nurture leads", prompt: "Look at our open leads and propose the next touch for each hot and warm lead, plus tasks for the team." },
  { icon: IconMegaphone, label: "Plan a campaign", prompt: "Plan a paid campaign for the offering with the most headroom. Recommend the budget split and write the ads." },
  { icon: IconMail, label: "Draft a sequence", prompt: "Draft an email follow-up sequence for new enquiries that haven't booked yet." },
  { icon: IconChart, label: "Analyse last month", prompt: "Analyse our marketing performance. What's working, what isn't, and where should next month's budget go?" },
  { icon: IconSearch, label: "Find prospects", prompt: "Find 8 real businesses in Nairobi worth calling for our corporate offering. Only include contact details you can source." },
];

export function Thread({ messages }: { messages: ChatMessage[] }) {
  const busy = useEmma((s) => s.busy);
  const end = useRef<HTMLDivElement>(null);
  const lastLen = JSON.stringify(messages[messages.length - 1]?.parts ?? []).length;

  useEffect(() => {
    const mark = useEmma.getState().talkMark;
    if (mark && messages.some((m) => m.id === mark)) return; // about to jump to a spoken conversation instead
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, lastLen]);

  return (
    <div className="chat" aria-live="polite">
      {messages.map((m, idx) => {
        // A heading marks where each spoken conversation starts, so it can be found and jumped to.
        const spoken = m.talkStart ? <TalkHeading key={`talk-${m.id}`} id={m.id} /> : null;
        if (m.role === "user") return <Fragment key={m.id}>{spoken}<UserMessage message={m} /></Fragment>;
        const running = busy && idx === messages.length - 1 && !m.stopped;
        return (
          <Fragment key={m.id}>
            {spoken}
            <div className="msg emma">
              <Orb size={30} busy={running} />
              <div className="bubble">
                <span className="sr-only">EMMA said: </span>
                <EmmaParts message={m} live={running} />
              </div>
            </div>
          </Fragment>
        );
      })}
      <div ref={end} className="chat-end" />
    </div>
  );
}

function TalkHeading({ id }: { id: string }) {
  const marked = useEmma((s) => s.talkMark === id);
  const setMark = useEmma((s) => s.setTalkMark);
  const ref = useRef<HTMLHeadingElement>(null);
  // Straight after a voice conversation, go to where it began. After the thread's own auto-scroll.
  useEffect(() => {
    if (!marked) return;
    const t = window.setTimeout(() => {
      ref.current?.scrollIntoView({ block: "start" });
      ref.current?.focus({ preventScroll: true });
      setMark(null);
    }, 500);
    return () => window.clearTimeout(t);
  }, [marked, setMark]);
  return <h2 ref={ref} tabIndex={-1} className="talk-heading"><IconMic />Spoken conversation with EMMA</h2>;
}

// A sent prompt, which can be changed and sent again.
function UserMessage({ message }: { message: ChatMessage }) {
  const busy = useEmma((s) => s.busy);
  const send = useEmma((s) => s.send);
  const reedit = useEmma((s) => s.reedit);
  const setReedit = useEmma((s) => s.setReedit);
  const original = messageText(message);
  const [draft, setDraft] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const editing = draft !== null;

  // After Stop, open the stopped prompt so it can be rephrased straight away.
  useEffect(() => {
    if (!busy && reedit === message.id) {
      setDraft(original);
      setReedit(null);
    }
  }, [busy, reedit, message.id, original, setReedit]);

  useEffect(() => {
    if (!editing) return;
    const el = box.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
    // Centre it, clear of the reply box docked at the bottom. After the thread's own auto-scroll.
    const t = window.setTimeout(() => el?.closest(".msg")?.scrollIntoView({ behavior: "smooth", block: "center" }), 350);
    return () => window.clearTimeout(t);
  }, [editing]);

  const resend = () => {
    if (!draft?.trim() || busy) return;
    void send(draft, message.id);
    setDraft(null);
  };

  if (draft === null) {
    return (
      <div className="msg user">
        <div className="bubble"><span className="sr-only">You said: </span>{original}</div>
        {!busy && (
          <button className="btn ghost sm msg-edit" onClick={() => setDraft(original)} aria-label="Edit and resend this message" title="Edit and resend">
            <IconPen />Edit
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="msg user editing">
      <div className="bubble">
        <label htmlFor={`edit-${message.id}`} className="sr-only">Edit your message</label>
        <textarea
          id={`edit-${message.id}`}
          ref={box}
          value={draft}
          rows={3}
          maxLength={4000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.nativeEvent.stopImmediatePropagation(); // cancel the edit, don't close the drawer
              setDraft(null);
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              resend();
            }
          }}
        />
        <div className="edit-bar">
          <button className="btn ghost sm" onClick={() => setDraft(null)}>Cancel</button>
          <button className="btn ai sm" onClick={resend} disabled={busy || !draft.trim()}>Send again <IconSend /></button>
        </div>
      </div>
    </div>
  );
}

function EmmaParts({ message, live }: { message: ChatMessage; live: boolean }) {
  const parts = message.parts;
  const lastStatus = parts.map((p) => p.type).lastIndexOf("status");
  const out: React.ReactNode[] = [];
  let sources: { title: string; url: string }[] = [];
  const flushSources = (k: string) => {
    if (sources.length) {
      out.push(
        <div key={k} className="sources">
          {sources.filter((s) => safeHref(s.url)).map((s) => <a key={s.url} href={safeHref(s.url)} target="_blank" rel="noreferrer noopener" title={hostOf(s.url)}>{s.title || hostOf(s.url)}</a>)}
        </div>,
      );
      sources = [];
    }
  };

  parts.forEach((p, i) => {
    if (p.type !== "source") flushSources(`s${i}`);
    if (p.type === "text") out.push(<Markdown key={i} text={p.text} />);
    else if (p.type === "status") {
      // Collapse repeated statuses: only show a status if it differs from the previous one.
      const prev = parts.slice(0, i).reverse().find((x) => x.type === "status");
      if (prev && prev.type === "status" && prev.label === p.label && i !== lastStatus) return;
      out.push(<div key={i} className={`status-line ${live && i === lastStatus ? "live" : ""}`}><span className="spark" />{p.label}{live && i === lastStatus ? "…" : ""}</div>);
    } else if (p.type === "source") sources.push({ title: p.title, url: p.url });
    else if (p.type === "proposal") out.push(<ProposalCard key={i} id={p.id} />);
    else if (p.type === "error") out.push(<div key={i} className="err">{p.message}</div>);
  });
  flushSources("s-end");
  if (live && parts.length === 0) out.push(<span key="t" className="typing"><i /><i /><i /></span>);
  if (message.stopped) out.push(<div key="stopped" className="stopped-note"><IconStop />Stopped</div>);
  return <>{out}</>;
}

export function Composer({ autoFocus = false, placeholder, glow = false, seed }: { autoFocus?: boolean; placeholder?: string; glow?: boolean; seed?: { text: string; n: number } }) {
  const send = useEmma((s) => s.send);
  const stop = useEmma((s) => s.stop);
  const busy = useEmma((s) => s.busy);
  const health = useHealth();
  const [text, setText] = useState("");
  const [lang, setLang] = useState<string>(VOICE_LANGS[0].code);
  const ta = useRef<HTMLTextAreaElement>(null);
  const voice = useDictation((t) => setText(t.slice(0, 4000)));

  useEffect(() => {
    const saved = window.localStorage.getItem("emma-voice-lang");
    if (VOICE_LANGS.some((l) => l.code === saved)) setLang(saved!);
  }, []);

  useEffect(() => {
    if (seed?.text) {
      setText(seed.text);
      ta.current?.focus();
    }
  }, [seed]);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const submit = () => {
    if (!text.trim() || busy) return;
    voice.cancel();
    void send(text);
    setText("");
  };

  const toggleMic = () => {
    if (voice.listening) voice.stop();
    else voice.start(text, lang);
  };

  return (
    <div className={`glass composer ${glow ? "glow" : ""}`}>
      <label htmlFor="emma-input" className="sr-only">Brief EMMA</label>
      <textarea
        id="emma-input"
        ref={ta}
        autoFocus={autoFocus}
        value={text}
        readOnly={voice.listening}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={placeholder ?? "Brief EMMA… e.g. “Next month is gifting month, budget is 80k, we need corporate leads.”"}
        rows={2}
      />
      {voice.listening && <div className="voice-note" role="status"><span className="rec" />Listening. Your browser does the typing; press the mic when you&apos;re done, then check and send.</div>}
      {voice.problem && <div className="voice-note problem" role="alert">{voice.problem}</div>}
      <div className="composer-bar">
        <button
          type="button"
          className={`btn sm mic ${voice.listening ? "on" : ""}`}
          onClick={toggleMic}
          aria-pressed={voice.listening}
          aria-label={voice.listening ? "Stop recording" : "Speak your message"}
          title={voice.listening ? "Stop recording" : "Speak your message. Your browser turns speech into text."}
        >
          {voice.listening ? <IconStop /> : <IconMic />}
          <span>{voice.listening ? "Done" : "Speak"}</span>
        </button>
        {voice.supported && (
          <select
            className="select voice-lang"
            aria-label="Spoken language"
            value={lang}
            disabled={voice.listening}
            onChange={(e) => {
              setLang(e.target.value);
              window.localStorage.setItem("emma-voice-lang", e.target.value);
            }}
          >
            {VOICE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
        )}
        <span className="kbd">{health.connected === false ? "Not connected: add an API key" : "Enter to send · Shift+Enter for a new line"}</span>
        <span className="spacer" />
        {busy ? (
          <button className="btn" onClick={stop} aria-label="Stop EMMA's reply" title="Stop this reply so you can change your message">
            <IconStop />Stop
          </button>
        ) : (
          <button className="btn ai" onClick={submit} disabled={!text.trim()} aria-label="Send to EMMA">
            Send <IconSend />
          </button>
        )}
      </div>
    </div>
  );
}

export function QuickCommands({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="quick">
      {QUICK_COMMANDS.map((q) => (
        <button key={q.label} onClick={() => onPick(q.prompt)}><q.icon />{q.label}</button>
      ))}
    </div>
  );
}
