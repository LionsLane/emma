"use client";

// Reading EMMA's words aloud with the voices already on the device or browser.

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

// "KES 2,000" or "KES 80k", without the comma that may follow it.
const MONEY = /\bKES\s?(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s?([kKmM])\b)?/g;

// Markdown and web addresses make no sense out loud.
export function forSpeech(text: string, lang = "en-KE"): string {
  const clean = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S*[^\s.,;:!?)]/g, "")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/\|/g, ", ")
    .replace(/[*`~#]|(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, "") // underscores inside words stay
    .replace(/[ \t]+/g, " ");
  return (lang.startsWith("en") ? clean.replace(MONEY, (_, n: string, unit?: string) => `${n}${unit ? (unit.toLowerCase() === "k" ? " thousand" : " million") : ""} shillings`) : clean).trim();
}

// Sentence by sentence, and never too long: some browsers cut long utterances off.
export function chunks(text: string, max = 180): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    const bits = line.split(/([.!?…]+)\s+/); // [sentence, mark, sentence, mark, …]
    for (let i = 0; i < bits.length; i += 2) {
      let s = (bits[i] + (bits[i + 1] ?? "")).trim();
      while (s.length > max) {
        let at = s.lastIndexOf(", ", max);
        if (at < max / 2) at = s.lastIndexOf(" ", max);
        if (at <= 0) at = max;
        out.push(s.slice(0, at + 1).trim());
        s = s.slice(at + 1).trim();
      }
      if (s) out.push(s);
    }
  }
  return out;
}

// Where the last complete sentence after `from` ends, so a reply can be read
// while it is still arriving.
export function sentenceEnd(text: string, from: number): number {
  const marks = /[.!?…]["')\]]?\s|\n/g;
  marks.lastIndex = from;
  let end = from;
  for (let m = marks.exec(text); m; m = marks.exec(text)) end = m.index + m[0].length;
  return end;
}

const norm = (l: string) => l.replace("_", "-").toLowerCase();

function pickVoice(lang: string) {
  const voices = window.speechSynthesis.getVoices();
  const order = lang.startsWith("sw") ? ["sw-ke", "sw-tz", "sw"] : ["en-ke", "en-gb", "en-za", "en-us", "en"];
  for (const want of order) {
    const v = voices.find((x) => norm(x.lang) === want) ?? voices.find((x) => norm(x.lang).startsWith(`${want}-`));
    if (v) return v;
  }
  return undefined;
}

// False only when the device has told us its voices and none speak this language.
export function hasVoiceFor(lang: string): boolean {
  if (!canSpeak()) return false;
  const voices = window.speechSynthesis.getVoices();
  return voices.length === 0 || voices.some((v) => norm(v.lang).startsWith(lang.slice(0, 2)));
}

let queued: SpeechSynthesisUtterance[] = []; // held so the browser can't drop them mid-sentence
let deadline = 0;

export function say(text: string, lang: string, rate = 1) {
  if (!canSpeak()) return;
  for (const part of chunks(forSpeech(text, lang))) {
    const u = new SpeechSynthesisUtterance(part);
    u.lang = lang;
    const v = pickVoice(lang);
    if (v) u.voice = v;
    u.rate = rate;
    u.onend = u.onerror = () => { queued = queued.filter((x) => x !== u); };
    queued.push(u);
    // Longest this could reasonably take, in case the browser never reports the end.
    deadline = Math.max(deadline, Date.now()) + (part.length * 110) / rate + 2000;
    window.speechSynthesis.speak(u);
  }
}

export function hush() {
  queued = [];
  deadline = 0;
  if (canSpeak()) window.speechSynthesis.cancel();
}

// Resolves once everything queued has been said.
export function whenQuiet(): Promise<void> {
  return new Promise((resolve) => {
    if (!canSpeak()) return resolve();
    const check = () => {
      const synth = window.speechSynthesis;
      if (!queued.length || Date.now() > deadline || (!synth.speaking && !synth.pending)) {
        queued = [];
        return resolve();
      }
      window.setTimeout(check, 150);
    };
    window.setTimeout(check, 300);
  });
}

// Short tones, so someone who can't see the screen knows when to speak.
export function tones(ctx: AudioContext | null, notes: number[]) {
  if (!ctx) return;
  notes.forEach((freq, i) => {
    const at = ctx.currentTime + i * 0.12;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.09, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.11);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.12);
  });
}
