// Speech in and out, through an OpenAI-compatible provider:
//   speech to text: POST /audio/transcriptions (Whisper-style), or, for providers without it
//                   (e.g. the Gemini gateway), a chat model that accepts audio.
//   text to speech: POST /audio/speech, returns MP3.

import OpenAI, { toFile } from "openai";
import { apiKeyFor, type AppConfig, type OpenAICompatibleProvider, providerReady } from "./config.ts";
import { desktop, ps } from "./desktop/desktop.ts";
import { ProviderError, friendlyError } from "./providers/types.ts";

/** Voice input: which provider model turns speech into text (Settings → Tasks → Listen). */
export interface ListenSettings {
  provider: OpenAICompatibleProvider;
  model: string;
}

/** Voice output: a provider model, or the built-in Windows voice (free, offline, any PC). */
export type SpeakSettings =
  | { kind: "api"; provider: OpenAICompatibleProvider; model: string; voice: string; speed: number }
  | { kind: "windows"; speed: number };

/** OpenAI's voice names: most /audio/speech servers accept these. */
export const OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"];

function voiceProvider(config: AppConfig, id: string, job: string): OpenAICompatibleProvider {
  const p = config.providers[id];
  if (!p || p.type !== "openai-compatible")
    throw new ProviderError(`${job}: "${id}" can't do voice. Pick another one in Settings → Tasks.`);
  if (!providerReady(p)) throw new ProviderError(`${job}: ${p.label ?? id} has no key. Add it in Settings → AI.`);
  return p;
}

/** Null when voice input is off. */
export function listenSettings(config: AppConfig): ListenSettings | null {
  const c = config.tasks.listen;
  if (c === "off") return null;
  return { provider: voiceProvider(config, c.provider, "Listening"), model: c.model };
}

/** Voices to offer for the current speak choice. */
export function voiceOptions(config: AppConfig): string[] {
  const c = config.tasks.speak;
  if (typeof c !== "object") return [];
  // The shipped voice provider may list its own (the freellm gateway has only 3 real ones).
  if (c.provider === config.voice?.provider && config.voice.voices?.length) return config.voice.voices;
  return OPENAI_VOICES;
}

/** Null when the voice is off. */
export function speakSettings(config: AppConfig): SpeakSettings | null {
  const c = config.tasks.speak;
  const speed = config.voice?.ttsSpeed ?? 1;
  if (c === "off") return null;
  if (c === "windows") return { kind: "windows", speed };
  const options = voiceOptions(config);
  const wanted = config.voice?.ttsVoice;
  const voice = wanted && options.includes(wanted) ? wanted : (options[0] ?? "alloy");
  return { kind: "api", provider: voiceProvider(config, c.provider, "Speaking"), model: c.model, voice, speed };
}

function client(p: OpenAICompatibleProvider): OpenAI {
  return new OpenAI({ baseURL: p.baseUrl, apiKey: apiKeyFor(p) ?? "not-needed", maxRetries: 1, timeout: 60_000 });
}

const fail = (what: string, err: unknown): never => {
  const message = err instanceof Error ? err.message : String(err);
  throw new ProviderError(`${what}: ${friendlyError(message).slice(0, 200)}`);
};

/** WAV (base64) → text. */
export async function speechToText(v: ListenSettings, wavBase64: string, signal: AbortSignal): Promise<string> {
  const api = client(v.provider);
  const audio = Buffer.from(wavBase64, "base64");
  try {
    const res = await api.audio.transcriptions.create(
      { file: await toFile(audio, "voice.wav", { type: "audio/wav" }), model: v.model },
      { signal },
    );
    return res.text.trim();
  } catch (err) {
    if (signal.aborted) throw err;
    // No transcription endpoint (404): ask a chat model that understands audio instead.
    if (!(err instanceof OpenAI.APIError && err.status === 404)) fail("Could not understand the voice message", err);
  }
  try {
    const res = await api.chat.completions.create(
      {
        model: v.model,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  "Transcribe this voice message verbatim. Output only the transcript. " +
                  "Moroccan Darija goes in Latin letters with 3, 7, 9 for Arabic sounds. If there is no speech, output nothing.",
              },
              { type: "input_audio", input_audio: { data: wavBase64, format: "wav" } },
            ],
          },
        ],
      },
      { signal },
    );
    return (res.choices[0]?.message?.content ?? "").trim();
  } catch (err) {
    if (signal.aborted) throw err;
    return fail("Could not understand the voice message", err);
  }
}

/**
 * Markdown → something nice to hear: no code, tables, links or emoji, and Darija digits
 * (3, 7, 9 inside words) turned into letters a TTS voice can pronounce.
 */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " (code f l'écran) ")
    .replace(/^\s*\|.*\|\s*$/gm, "") // tables
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#>~]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/(?<=\p{L})3|3(?=\p{L})/gu, "a")
    .replace(/(?<=\p{L})7|7(?=\p{L})/gu, "h")
    .replace(/(?<=\p{L})9|9(?=\p{L})/gu, "q")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** True when most letters are Arabic script, which the TTS can't read. */
export function mostlyArabicScript(text: string): boolean {
  const arabic = (text.match(/\p{Script=Arabic}/gu) ?? []).length;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  return letters > 0 && arabic / letters > 0.3;
}

/** Splits text at sentence ends into pieces of at most ~maxLen characters. */
export function chunkSentences(text: string, maxLen = 280): string[] {
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const s of sentences) {
    if (current && (current + s).length > maxLen) {
      chunks.push(current.trim());
      current = "";
    }
    current += s;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * The voice built into Windows (System.Speech), run in the long-lived desktop helper so each
 * sentence costs no PowerShell start. Returns WAV; the UI plays it like the MP3s.
 */
async function windowsSpeech(text: string, speed: number): Promise<string> {
  const rate = Math.max(-10, Math.min(10, Math.round((speed - 1) * 10)));
  const out = await desktop(
    [
      "Add-Type -AssemblyName System.Speech",
      "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
      "$wav = New-Object System.IO.MemoryStream",
      `try { $synth.Rate = ${rate}; $synth.SetOutputToWaveStream($wav); $synth.Speak(${ps(text)}) } finally { $synth.Dispose() }`,
      "[Convert]::ToBase64String($wav.ToArray())",
    ].join("\n"),
    60_000,
  );
  if (!/^[A-Za-z0-9+/=]{500,}$/.test(out)) throw new Error(out.slice(0, 200) || "Windows returned no audio");
  return out;
}

/** Text → audio (base64): MP3 from a provider, or WAV from Windows. */
export async function textToSpeech(v: SpeakSettings, text: string, signal: AbortSignal): Promise<string> {
  if (v.kind === "windows")
    return windowsSpeech(text, v.speed).catch((err: unknown) => fail("Could not speak the answer", err));
  const api = client(v.provider);
  try {
    const res = await api.audio.speech.create(
      { model: v.model, voice: v.voice as "nova", input: text, response_format: "mp3", speed: v.speed },
      { signal },
    );
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length < 500) throw new Error("the voice service returned no audio");
    return bytes.toString("base64");
  } catch (err) {
    if (signal.aborted) throw err;
    return fail("Could not speak the answer", err);
  }
}
