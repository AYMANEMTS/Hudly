/** Plays the assistant's spoken answers (MP3 chunks, in order) and exposes a live level for the HUD core. */
export class SpeechPlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private queue: AudioBuffer[] = [];
  private current: AudioBufferSourceNode | null = null;
  private pendingDecode: Promise<void> = Promise.resolve();
  private finished = false;
  /** Which answer is being spoken; chunks for another id are ignored. */
  private turnId: string | null = null;
  onChange: (speaking: boolean) => void = () => {};
  /** Fires when a chunk of `turnId` starts playing (the HUD reveals the text then). */
  onStart: (turnId: string | null) => void = () => {};
  /** >1 plays faster and higher: a younger, livelier voice. */
  pitch = 1;

  get speaking(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  private context(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.data = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /**
   * Browsers only allow sound after the user interacted with the page.
   * Call from a click/key handler so later answers can play on their own.
   */
  unlock(): void {
    const ctx = this.context();
    if (ctx.state === "suspended") void ctx.resume();
  }

  /** Adds a chunk; chunks arrive in order from the core. */
  enqueue(turnId: string, mp3Base64: string | null, last: boolean): void {
    if (this.turnId !== turnId) {
      this.stop();
      this.turnId = turnId;
    }
    if (mp3Base64 === null) {
      // End marker (or nothing to say): just record that the voice is complete.
      this.pendingDecode = this.pendingDecode.then(() => {
        if (this.turnId === turnId) this.finished = last;
      });
      return;
    }
    const ctx = this.context();
    const bytes = Uint8Array.from(atob(mp3Base64), (c) => c.charCodeAt(0));
    // Decode in order so chunk 2 never plays before chunk 1.
    this.pendingDecode = this.pendingDecode.then(async () => {
      if (this.turnId !== turnId) return;
      const buffer = await ctx.decodeAudioData(bytes.buffer).catch(() => null);
      if (!buffer) return; // undecodable chunk: skip it rather than stall the queue
      if (this.turnId !== turnId) return;
      this.queue.push(buffer);
      this.finished = last;
      if (!this.current) void this.playNext();
    });
  }

  private async playNext(): Promise<void> {
    const ctx = this.context();
    const buffer = this.queue.shift();
    if (!buffer) {
      this.current = null;
      this.onChange(false);
      return;
    }
    if (ctx.state === "suspended") await ctx.resume();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.pitch;
    source.connect(this.analyser!);
    source.onended = () => {
      if (this.current === source) void this.playNext();
    };
    this.current = source;
    source.start();
    this.onChange(true);
    this.onStart(this.turnId);
  }

  /** 0..1, how loud the assistant is right now. */
  level(): number {
    if (!this.analyser || !this.data || !this.current) return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let peak = 0;
    for (const v of this.data) peak = Math.max(peak, Math.abs(v - 128));
    return Math.min(1, peak / 64);
  }

  stop(): void {
    this.queue = [];
    this.turnId = null;
    const playing = this.current;
    this.current = null;
    try {
      playing?.stop();
    } catch {
      /* already stopped */
    }
    if (playing) this.onChange(false);
  }

  get done(): boolean {
    return this.finished && !this.speaking;
  }
}
