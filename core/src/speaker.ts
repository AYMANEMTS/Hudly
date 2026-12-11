// Reads an answer aloud WHILE it is being written: each finished sentence goes to the TTS
// right away (in parallel), and the audio is sent to the UI in order. So the voice starts
// about one sentence after the text starts, instead of after the whole answer.

import type { ServerMessage } from "../../shared/protocol.ts";
import { chunkSentences, mostlyArabicScript, speakable, textToSpeech, type SpeakSettings } from "./voice.ts";

/** Long answers: read about this much, then point to the screen. */
const MAX_SPOKEN_CHARS = 700;
/** Wait for at least this much text before cutting the first / next piece (short first = starts sooner). */
const FIRST_PIECE = 20;
const NEXT_PIECE = 90;

export class Speaker {
  private raw = "";
  private cut = 0;
  private seq = 0;
  private spoken = 0;
  private overflow = false;
  private checkedScript = false;
  private stopped = false;
  private failed = false;
  private chain: Promise<void> = Promise.resolve();

  private readonly id: string;
  private readonly voice: SpeakSettings;
  private readonly send: (msg: ServerMessage) => void;
  private readonly signal: AbortSignal;

  constructor(id: string, voice: SpeakSettings, send: (msg: ServerMessage) => void, signal: AbortSignal) {
    this.id = id;
    this.voice = voice;
    this.send = send;
    this.signal = signal;
  }

  /** Feed streamed text as it arrives. */
  feed(delta: string): void {
    this.raw += delta;
    this.flush(false);
  }

  /** The answer is complete: speak what's left, then tell the UI the voice is done. */
  finish(): Promise<void> {
    this.flush(true);
    if (!this.stopped && this.overflow) this.enqueue("L baqi kteb lik f l'écran.");
    const seq = this.seq++;
    this.chain = this.chain.then(() => this.send({ type: "speech", id: this.id, seq, audio: null, last: true }));
    return this.chain;
  }

  /** Where the next piece can end: after a sentence, outside a code block. */
  private boundary(): number {
    let best = -1;
    for (const m of this.raw.slice(this.cut).matchAll(/[.!?…](?=\s)|\n/g)) {
      const end = this.cut + m.index + m[0].length;
      const fences = (this.raw.slice(0, end).match(/```/g) ?? []).length;
      if (fences % 2 === 0) best = end;
    }
    return best;
  }

  private flush(final: boolean): void {
    if (this.stopped) return;
    const end = final ? this.raw.length : this.boundary();
    if (end <= this.cut) return;
    if (!final && end - this.cut < (this.seq === 0 ? FIRST_PIECE : NEXT_PIECE)) return;
    const text = speakable(this.raw.slice(this.cut, end));
    this.cut = end;
    if (!text) return;

    // The voice can't read Arabic script: decide once, on the first real piece.
    if (!this.checkedScript) {
      this.checkedScript = true;
      if (mostlyArabicScript(text)) {
        this.stopped = true;
        this.send({
          type: "tool",
          id: this.id,
          name: "Sout ma kay9rach l3arbiya: kteb b 7rouf latin bach tsme3 l jawab",
        });
        this.send({ type: "speech", id: this.id, seq: this.seq++, audio: null, last: true });
        return;
      }
    }

    for (const chunk of chunkSentences(text)) {
      if (this.spoken >= MAX_SPOKEN_CHARS) {
        this.overflow = true;
        return;
      }
      this.spoken += chunk.length;
      this.enqueue(chunk);
    }
  }

  private enqueue(text: string): void {
    const seq = this.seq++;
    // Start synthesizing now (in parallel); send in order.
    const audio = textToSpeech(this.voice, text, this.signal).catch((err: unknown) => {
      if (!this.failed && !this.signal.aborted) {
        this.failed = true;
        this.send({ type: "tool", id: this.id, name: err instanceof Error ? err.message : String(err) });
      }
      return null;
    });
    this.chain = this.chain.then(async () => {
      const mp3 = await audio;
      if (!this.signal.aborted) this.send({ type: "speech", id: this.id, seq, audio: mp3, last: false });
    });
  }

  /** Stop feeding (e.g. the turn failed); still closes the voice for the UI. */
  abort(): void {
    this.stopped = true;
  }
}
