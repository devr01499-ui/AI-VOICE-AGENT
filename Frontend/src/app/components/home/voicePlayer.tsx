import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { VoiceSample } from "./voicePreviewData";

/**
 * One audio player for the whole home page. The hero sphere and the voice gallery share it, so only
 * one preview plays at a time, and the sphere moves with the loudness of whatever is playing
 * (measured live with the Web Audio analyser, not faked).
 */
interface VoicePlayer {
  playing: string | null;          // file of the preview that is playing
  progress: number;                // 0..1 of the playing preview
  level: React.MutableRefObject<number>; // smoothed loudness 0..1, read every frame by the sphere
  toggle: (v: VoiceSample) => void;
  stop: () => void;
}

const Ctx = createContext<VoicePlayer | null>(null);

export function VoicePlayerProvider({ children }: { children: ReactNode }) {
  const [playing, setPlaying] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const level = useRef(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const raf = useRef<number | null>(null);

  const stop = useCallback(() => {
    audio.current?.pause();
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = null;
    level.current = 0;
    setPlaying(null);
    setProgress(0);
  }, []);

  useEffect(() => () => {
    audio.current?.pause();
    if (raf.current) cancelAnimationFrame(raf.current);
    ctx.current?.close().catch(() => undefined);
  }, []);

  const toggle = useCallback((v: VoiceSample) => {
    if (playing === v.file) { stop(); return; }
    stop();
    if (!audio.current) {
      audio.current = new Audio();
      audio.current.preload = "auto";
      // The analyser is wired on the first click (browsers only allow audio after a user gesture).
      try {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AC) {
          ctx.current = new AC();
          const src = ctx.current.createMediaElementSource(audio.current);
          analyser.current = ctx.current.createAnalyser();
          analyser.current.fftSize = 512;
          src.connect(analyser.current);
          analyser.current.connect(ctx.current.destination);
        }
      } catch { analyser.current = null; }
    }
    const a = audio.current;
    ctx.current?.resume().catch(() => undefined);
    a.src = v.file;
    a.currentTime = 0;
    a.onended = () => stop();
    a.onerror = () => stop();
    setPlaying(v.file);
    a.play().catch(() => stop());
    const buf = new Uint8Array(analyser.current?.fftSize ?? 512);
    const tick = () => {
      if (a.duration > 0) setProgress(Math.min(1, a.currentTime / a.duration));
      let target = 0;
      if (analyser.current) {
        analyser.current.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
        target = Math.min(1, Math.sqrt(sum / buf.length) * 4.5);
      } else {
        target = 0.35 + 0.25 * Math.sin(performance.now() / 120); // no analyser: a gentle pulse
      }
      level.current += (target - level.current) * 0.25;
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [playing, stop]);

  return <Ctx.Provider value={{ playing, progress, level, toggle, stop }}>{children}</Ctx.Provider>;
}

export function useVoicePlayer() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useVoicePlayer outside VoicePlayerProvider");
  return v;
}
