/**
 * Browser audio for the website voice chat.
 * - MicStream: microphone → 16 kHz 16-bit mono PCM → base64 chunks of a tenth of a second each (what Gemini Live expects).
 * - PcmPlayer: base64 24 kHz 16-bit PCM from the assistant → gapless playback; flush() stops at once
 *   when the visitor interrupts.
 */

const TARGET_RATE = 16_000;
const CHUNK_SAMPLES = 1_600; // a tenth of a second at 16 kHz

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Linear resample of one mono block to 16 kHz. */
function resample(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_RATE) return input;
  const ratio = fromRate / TARGET_RATE;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, input.length - 1);
    out[i] = input[i0] + (input[i1] - input[i0]) * (x - i0);
  }
  return out;
}

const WORKLET = `class ClaritiyMic extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
}
registerProcessor('claritiy-mic', ClaritiyMic);`;

export class MicStream {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioNode | null = null;
  private pending: number[] = [];
  /** Set by stop(). A start() still waiting for the browser then releases the microphone and quits. */
  private stopped = false;
  /** 0..1 loudness of the last block (for the level indicator). */
  level = 0;

  /** chunkSamples: samples per chunk sent (default a tenth of a second; the agent test call uses 40 ms). */
  constructor(private readonly onChunk: (base64Pcm16: string) => void, private readonly chunkSamples: number = CHUNK_SAMPLES) {}

  /**
   * Opens the microphone. Resolves true once it is sending, false when stop() was called meanwhile (the
   * call was refused or hung up while the browser was still opening the microphone): the microphone is
   * then released, never left on, and that is not reported as a microphone failure.
   */
  async start(): Promise<boolean> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (this.stopped) { stream.getTracks().forEach((t) => t.stop()); return false; }
    this.stream = stream;
    const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
    let ctx: AudioContext;
    try {
      ctx = new AC({ sampleRate: TARGET_RATE });
    } catch {
      ctx = new AC();
    }
    this.ctx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const rate = ctx.sampleRate;
    const onBlock = (block: Float32Array) => this.push(resample(block, rate));
    if (ctx.audioWorklet) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      try {
        await ctx.audioWorklet.addModule(url);
      } catch (err) {
        if (this.stopped) return false; // stop() closed the audio context while the module loaded
        throw err;
      } finally {
        URL.revokeObjectURL(url);
      }
      if (this.stopped) return false;
      const node = new AudioWorkletNode(ctx, 'claritiy-mic');
      node.port.onmessage = (e) => onBlock(e.data as Float32Array);
      source.connect(node);
      this.node = node;
    } else {
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (e) => onBlock(new Float32Array(e.inputBuffer.getChannelData(0)));
      source.connect(proc);
      proc.connect(ctx.destination);
      this.node = proc;
    }
    return true;
  }

  private push(samples: Float32Array): void {
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = Math.max(-1, Math.min(1, samples[i]));
      peak = Math.max(peak, Math.abs(v));
      this.pending.push(v < 0 ? v * 0x8000 : v * 0x7fff);
    }
    this.level = peak;
    while (this.pending.length >= this.chunkSamples) {
      const pcm = Int16Array.from(this.pending.splice(0, this.chunkSamples));
      this.onChunk(toBase64(new Uint8Array(pcm.buffer)));
    }
  }

  stop(): void {
    this.stopped = true;
    try { this.node?.disconnect(); } catch { /* already */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.pending = [];
  }
}

export class PcmPlayer {
  private ctx: AudioContext | null = null;
  /** Playback volume, 0.1..2 (the agent's speech volume setting); 1 = as sent. */
  volume = 1;
  private nextAt = 0;
  private sources = new Set<AudioBufferSourceNode>();
  /** True while assistant audio is playing or queued. */
  get speaking(): boolean {
    return this.sources.size > 0;
  }

  private ensure(): AudioContext {
    if (!this.ctx) {
      const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
      try {
        this.ctx = new AC({ sampleRate: 24_000 });
      } catch {
        this.ctx = new AC();
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  /** Call from the click that starts voice chat (browsers only allow audio after a user gesture). */
  unlock(): void {
    this.ensure();
  }

  play(base64Pcm16: string): void {
    const ctx = this.ensure();
    const bin = atob(base64Pcm16);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    if (!pcm.length) return;
    const buf = ctx.createBuffer(1, pcm.length, 24_000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (this.volume !== 1) {
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0.1, Math.min(2, this.volume));
      src.connect(gain);
      gain.connect(ctx.destination);
    } else {
      src.connect(ctx.destination);
    }
    const at = Math.max(ctx.currentTime + 0.02, this.nextAt);
    src.start(at);
    this.nextAt = at + buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }

  /** Stops everything queued (the visitor started talking). */
  flush(): void {
    for (const s of this.sources) {
      try { s.stop(); } catch { /* ended */ }
    }
    this.sources.clear();
    this.nextAt = 0;
  }

  close(): void {
    this.flush();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

/** Resolves once everything queued on the player has played (at most maxMs), e.g. the agent's goodbye. */
export function whenPlaybackDone(player: PcmPlayer | null, maxMs = 15_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      if (!player || !player.speaking || Date.now() - started >= maxMs) resolve();
      else setTimeout(check, 150);
    };
    check();
  });
}
