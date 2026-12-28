"use client";

// Talk to EMMA: a spoken conversation. She greets, listens until you pause,
// answers out loud and listens again. Everything said lands in the chat as text.
// Speech is handled by the browser; EMMA only ever receives and sends text.

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useEmma, type ChatMessage } from "@/lib/store";
import { useDictation, VOICE_LANGS } from "@/lib/dictation";
import { canSpeak, forSpeech, hasVoiceFor, hush, say, sentenceEnd, tones, whenQuiet } from "@/lib/speak";
import { Orb } from "./Orb";
import { IconMic, IconStop } from "./icons";

type Phase = "idle" | "listening" | "thinking" | "speaking" | "paused" | "ended";

// Silence that means "your turn, EMMA". 0: only the button does (for people who need longer).
const PAUSES = [{ ms: 1800, label: "Short" }, { ms: 4000, label: "Long" }, { ms: 0, label: "Only when I press" }];
const END = /^\W*(good ?bye|bye( bye)?|(end|stop|finish) (the |this )?(conversation|chat)|kwaheri)\W*$/i;
const REPEAT = /^\W*(repeat( that)?|say that again|rudia( tena)?)\W*$/i;

const PHRASES = {
  en: {
    greet: "Hi, I'm EMMA. What shall we work on?",
    wait: "Still working on it.",
    quiet: "I'm not hearing anything. Press the button when you're ready.",
    cards: (titles: string[]) => `I've prepared ${titles.length === 1 ? "a proposal" : `${titles.length} proposals`} for you to approve: ${titles.join("; ")}. ${titles.length === 1 ? "It's" : "They're"} in the chat.`,
    left: (n: number) => ` You have ${n} ${n === 1 ? "brief" : "briefs"} left this month.`,
    ended: "Conversation ended. The transcript is in your chat.",
  },
  sw: {
    greet: "Habari, mimi ni EMMA. Nikusaidie vipi?",
    wait: "Bado ninashughulikia.",
    quiet: "Sikusikii. Bonyeza kitufe ukiwa tayari.",
    cards: (titles: string[]) => `Nimekuandalia mapendekezo ya kuidhinisha: ${titles.join("; ")}. Yako kwenye gumzo.`,
    left: (n: number) => ` Umebakiwa na maombi ${n} mwezi huu.`,
    ended: "Mazungumzo yamekwisha. Maandishi yako kwenye gumzo.",
  },
};

const STATUS: Record<Phase, string> = {
  idle: "Ready when you are",
  listening: "Listening. Pause when you've finished.",
  thinking: "EMMA is thinking",
  speaking: "EMMA is speaking",
  paused: "Paused",
  ended: "Conversation ended",
};

const spokenText = (m: ChatMessage | undefined) => (m?.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");

// Wait for the previous reply to finish closing before sending the next.
const whenIdle = () =>
  new Promise<void>((resolve) => {
    if (!useEmma.getState().busy) return resolve();
    const off = useEmma.subscribe((s) => {
      if (!s.busy) { off(); resolve(); }
    });
  });

export function Talk() {
  const router = useRouter();
  const account = useEmma((s) => s.account);
  const [phase, setPhase] = useState<Phase>("idle");
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [lang, setLang] = useState<string>(VOICE_LANGS[0].code);
  const [rate, setRate] = useState(1);
  const [pause, setPause] = useState(PAUSES[0].ms);
  const [voiceReady, setVoiceReady] = useState(true);
  const [speaks, setSpeaks] = useState(true);

  const phaseNow = useRef<Phase>("idle");
  const turnNo = useRef(0); // bumped to abandon whatever is in flight
  const firstId = useRef<string | null>(null);
  const lastSaid = useRef("");
  const heardNow = useRef("");
  const silence = useRef<number | undefined>(undefined);
  const audio = useRef<AudioContext | null>(null);
  const main = useRef<HTMLButtonElement>(null);

  const words = PHRASES[lang.startsWith("sw") ? "sw" : "en"];
  const left = account ? Math.max(0, account.limits.briefs - account.usage.briefs) : null;

  const go = (p: Phase) => {
    phaseNow.current = p;
    setPhase(p);
  };

  const voice = useDictation((text) => {
    if (phaseNow.current !== "listening") return;
    heardNow.current = text;
    setHeard(text);
    window.clearTimeout(silence.current);
    if (pause) silence.current = window.setTimeout(() => answer(), pause);
  });

  const listen = () => {
    window.clearTimeout(silence.current);
    heardNow.current = "";
    setHeard("");
    go("listening");
    tones(audio.current, [660, 880]);
    voice.start("", lang);
  };

  const answer = () => {
    const text = heardNow.current.trim();
    if (phaseNow.current === "listening" && text) void turn(text);
  };

  const turn = async (text: string) => {
    const no = ++turnNo.current;
    const current = () => turnNo.current === no;
    window.clearTimeout(silence.current);
    go("thinking");
    voice.cancel();
    if (END.test(text)) return finish();
    if (REPEAT.test(text) && lastSaid.current) {
      go("speaking");
      say(lastSaid.current, lang, rate);
      await whenQuiet();
      if (current()) listen();
      return;
    }
    tones(audio.current, [520]);
    setReply("");
    await whenIdle();
    if (!current()) return;

    let read = 0; // how much of the reply has been queued to be spoken
    const nudge = window.setTimeout(() => { if (current() && !read) say(words.wait, lang, rate); }, 9000);
    const sending = useEmma.getState().send(text.slice(0, 4000), undefined, { voice: true, talkStart: firstId.current === null });
    const [mine, hers] = useEmma.getState().chat.slice(-2);
    firstId.current ??= mine.id;
    const off = useEmma.subscribe((s) => {
      if (!current()) return;
      const soFar = spokenText(s.chat.find((m) => m.id === hers.id));
      setReply(soFar);
      const end = sentenceEnd(soFar, read);
      if (end > read) {
        go("speaking");
        say(soFar.slice(read, end), lang, rate);
        read = end;
      }
    });
    await sending;
    off();
    window.clearTimeout(nudge);
    if (!current()) return;

    const state = useEmma.getState();
    const message = state.chat.find((m) => m.id === hers.id);
    const full = spokenText(message);
    const titles = (message?.parts ?? []).flatMap((p) => (p.type === "proposal" && state.proposals[p.id] ? [state.proposals[p.id].title] : []));
    const problem = message?.parts.find((p) => p.type === "error");
    const extra = [titles.length ? words.cards(titles) : "", problem?.type === "error" ? problem.message : ""].filter(Boolean).join(" ");
    setReply([full, extra].filter(Boolean).join("\n"));
    lastSaid.current = [full, extra].filter(Boolean).join("\n");
    go("speaking");
    say([full.slice(read), extra].filter((s) => s.trim()).join("\n"), lang, rate);
    await whenQuiet();
    if (!current()) return;
    if (problem) go("paused");
    else listen();
  };

  const start = () => {
    if (!canSpeak() || voice.supported === false) return;
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume();
    } catch { /* no tones, the conversation still works */ }
    const no = ++turnNo.current;
    firstId.current = null;
    lastSaid.current = "";
    hush();
    const greeting = words.greet + (left !== null && left <= 5 ? words.left(left) : "");
    setHeard("");
    setReply(greeting);
    go("speaking");
    say(greeting, lang, rate);
    void whenQuiet().then(() => { if (turnNo.current === no) listen(); });
  };

  // Stop whatever EMMA is saying or working on and give the floor back.
  const interrupt = () => {
    turnNo.current += 1;
    hush();
    const state = useEmma.getState();
    if (state.busy) state.stop();
    useEmma.getState().setReedit(null); // the chat shouldn't open an edit box afterwards
    listen();
  };

  const finish = () => {
    turnNo.current += 1;
    window.clearTimeout(silence.current);
    voice.cancel();
    hush();
    const state = useEmma.getState();
    if (state.busy) state.stop();
    useEmma.getState().setReedit(null);
    go("ended");
    if (firstId.current) {
      say(words.ended, lang, rate);
      state.setTalkMark(firstId.current);
      router.push("/app");
    }
  };

  const active = phase !== "idle" && phase !== "ended";
  const primary = () => {
    if (!active) start();
    else if (phase === "listening") answer();
    else if (phase === "paused") listen();
    else interrupt();
  };
  const label = !active ? "Start talking" : phase === "listening" ? "I'm done, answer me" : phase === "paused" ? "Speak again" : "Stop EMMA and let me talk";

  // The microphone gave up: say why, and wait for a press.
  useEffect(() => {
    if (phaseNow.current !== "listening" || voice.listening) return;
    if (heardNow.current.trim()) return void (pause || answer()); // otherwise the pause timer sends it
    go("paused");
    say(voice.problem || words.quiet, voice.problem ? "en-KE" : lang, rate);
  }, [voice.listening, voice.problem]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useEmma.getState().paletteOpen) return;
      if (e.key === "Escape" && phaseNow.current !== "idle" && phaseNow.current !== "ended") finish();
      else if (e.code === "Space" && e.target === document.body) {
        e.preventDefault();
        main.current?.click();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    main.current?.focus();
    const saved = window.localStorage.getItem("emma-voice-lang");
    if (VOICE_LANGS.some((l) => l.code === saved)) setLang(saved!);
    const speed = Number(window.localStorage.getItem("emma-voice-rate"));
    if (speed >= 0.7 && speed <= 1.6) setRate(speed);
    const wait = window.localStorage.getItem("emma-voice-pause");
    if (PAUSES.some((p) => String(p.ms) === wait)) setPause(Number(wait));
    setSpeaks(canSpeak());
    return () => {
      turnNo.current += 1;
      window.clearTimeout(silence.current);
      if (phaseNow.current !== "ended") hush(); // let the goodbye finish
      void audio.current?.close();
      audio.current = null;
    };
  }, []);

  // Voices load after the page does.
  useEffect(() => {
    if (!canSpeak()) return;
    const check = () => setVoiceReady(hasVoiceFor(lang));
    check();
    window.speechSynthesis.addEventListener("voiceschanged", check);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", check);
  }, [lang]);

  const unsupported = voice.supported === false || !speaks;

  return (
    <div className="talk">
      <Orb size={120} busy={phase === "thinking" || phase === "speaking"} />
      {/* Not a live region: a screen reader would talk over EMMA. Tones mark the turns. */}
      <p className={`talk-status ${phase}`}>{phase === "listening" && !pause ? "Listening. Press the button when you've finished." : STATUS[phase]}</p>

      {unsupported && <p className="talk-problem" role="alert">This browser can&apos;t hold a spoken conversation. Open EMMA in Chrome or Safari, or Edge on a computer. You can still type to EMMA.</p>}
      {voice.problem && <p className="talk-problem" role="alert">{voice.problem}</p>}
      {!voiceReady && <p className="talk-problem" role="alert">This device has no {lang.startsWith("sw") ? "Kiswahili" : "English"} voice, so EMMA may sound wrong when reading it. Her words are still written below.</p>}

      {heard && <p className="talk-line you" tabIndex={0} lang={lang}><span className="talk-who">You</span>{heard}</p>}
      {reply && <p className="talk-line" tabIndex={0} lang={lang}><span className="talk-who">EMMA</span>{forSpeech(reply, "shown")}</p>}

      <div className="talk-actions">
        <button ref={main} className="btn ai talk-main" onClick={primary} disabled={unsupported}>
          {active && phase !== "listening" && phase !== "paused" ? <IconStop /> : <IconMic />}
          {label}
        </button>
        {active && <button className="btn talk-end" onClick={finish}>End conversation</button>}
      </div>

      <div className="talk-settings">
        <label>Language
          <select className="select" value={lang} disabled={active} onChange={(e) => { setLang(e.target.value); window.localStorage.setItem("emma-voice-lang", e.target.value); }}>
            {VOICE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
        </label>
        <label>Speaking speed
          <select className="select" value={rate} disabled={active} onChange={(e) => { setRate(Number(e.target.value)); window.localStorage.setItem("emma-voice-rate", e.target.value); }}>
            <option value={0.85}>Slower</option>
            <option value={1}>Normal</option>
            <option value={1.25}>Faster</option>
            <option value={1.5}>Fastest</option>
          </select>
        </label>
        <label>EMMA answers after a pause
          <select className="select" value={pause} disabled={active} onChange={(e) => { setPause(Number(e.target.value)); window.localStorage.setItem("emma-voice-pause", e.target.value); }}>
            {PAUSES.map((p) => <option key={p.ms} value={p.ms}>{p.label}</option>)}
          </select>
        </label>
      </div>

      <div className="talk-help">
        <p>Press <b>Start talking</b>, speak, then pause. EMMA answers out loud and listens again. Two tones mean it&apos;s your turn. If you need longer to speak, change when she answers.</p>
        <p>Press the main button or the Space bar to interrupt her. Say &quot;repeat that&quot; to hear it again. Say &quot;goodbye&quot; or press Escape to finish: the whole conversation is then written in your chat.</p>
        <p>
          Each question counts as one brief from your plan{left !== null ? `, and you have ${left} left this month` : ""}.
          Your browser&apos;s speech service turns your voice into text and reads the replies. EMMA doesn&apos;t record or keep any audio.
        </p>
      </div>
    </div>
  );
}
