"use client";

// Voice typing with the browser's own speech recognition: the words appear in
// the reply box, the person checks them, then sends. No audio reaches our
// servers and none is stored.

import { useCallback, useEffect, useRef, useState } from "react";

export const VOICE_LANGS = [
  { code: "en-KE", label: "English" },
  { code: "sw-KE", label: "Kiswahili" },
] as const;

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type Ctor = new () => Recognition;
const ctor = (): Ctor | undefined => {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const PROBLEMS: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in your browser's address bar, then try again.",
  "service-not-allowed": "Voice typing is switched off on this device. On iPhone, turn on Siri or Dictation in Settings.",
  "audio-capture": "No microphone found.",
  "network": "Voice typing couldn't reach your browser's speech service. Check your connection, or open EMMA in Chrome, Edge or Safari.",
  "language-not-supported": "This browser can't take that language. Try English.",
};

const join = (a: string, b: string) => (a.trim() ? `${a.replace(/\s+$/, "")} ${b.trimStart()}` : b.trimStart());

export function useDictation(onText: (text: string) => void) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState("");
  const rec = useRef<Recognition | null>(null);
  const wanted = useRef(false);
  const quiet = useRef(0); // restarts in a row that heard nothing
  const out = useRef(onText);
  out.current = onText;

  useEffect(() => setSupported(Boolean(ctor())), []);

  // Throw away the microphone and anything still on its way.
  const cancel = useCallback(() => {
    wanted.current = false;
    const r = rec.current;
    rec.current = null;
    r?.abort();
    setListening(false);
    setProblem("");
  }, []);
  useEffect(() => cancel, [cancel]);

  // Finish the sentence, keeping what is still being transcribed.
  const stop = useCallback(() => {
    wanted.current = false;
    rec.current?.stop();
  }, []);

  const start = useCallback((base: string, lang: string) => {
    const Speech = ctor();
    if (!Speech) {
      setProblem("Voice typing isn't supported in this browser. Use Chrome, Edge or Safari.");
      return;
    }
    cancel();
    setProblem("");
    wanted.current = true;
    quiet.current = 0;
    const begin = (from: string) => {
      const r = new Speech();
      let said = "";
      r.lang = lang;
      r.interimResults = true;
      // Android repeats words in continuous mode, so it runs one phrase at a time.
      r.continuous = !/Android/i.test(navigator.userAgent);
      r.onresult = (e) => {
        if (rec.current !== r) return;
        said = Array.from(e.results, (x) => x[0].transcript).join("");
        quiet.current = 0;
        out.current(join(from, said));
      };
      r.onerror = (e) => {
        if (rec.current !== r || e.error === "no-speech" || e.error === "aborted") return;
        wanted.current = false;
        setProblem(PROBLEMS[e.error] ?? "Voice typing stopped. Try again.");
      };
      r.onend = () => {
        if (rec.current !== r) return;
        if (!said) quiet.current += 1;
        // Browsers end after a pause; keep listening until told to stop.
        if (wanted.current && quiet.current < 3) return begin(join(from, said));
        rec.current = null;
        wanted.current = false;
        setListening(false);
      };
      rec.current = r;
      try {
        r.start();
        setListening(true);
      } catch {
        rec.current = null;
        wanted.current = false;
        setListening(false);
        setProblem("Voice typing couldn't start. Try again.");
      }
    };
    begin(base);
  }, [cancel]);

  return { supported, listening, problem, start, stop, cancel };
}
