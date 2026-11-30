// Alert sounds synthesized with Web Audio (no audio files needed).
// Browsers only allow sound after a click on the page, hence unlockAudio().
import type { AlertKind } from '@/lib/types';

let ctx: AudioContext | null = null;

export function unlockAudio() {
  if (!ctx) ctx = new AudioContext();
  void ctx.resume();
  return ctx.state !== 'closed';
}

export const audioReady = () => !!ctx && ctx.state === 'running';

function tone(freq: number, at: number, dur: number, vol: number, type: OscillatorType = 'sine') {
  if (!ctx) return;
  const t0 = ctx.currentTime + at;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}

export function playAlertSound(kind: AlertKind) {
  if (!ctx) return;
  void ctx.resume();
  if (kind === 'sniper') {
    // quick high double-tap, then the entry triad: "this is the one"
    tone(1568, 0, 0.08, 0.35, 'square');
    tone(1568, 0.12, 0.08, 0.35, 'square');
    tone(784, 0.3, 0.18, 0.35, 'triangle');
    tone(988, 0.4, 0.18, 0.35, 'triangle');
    tone(1319, 0.5, 0.4, 0.4, 'triangle');
  } else if (kind === 'entry') {
    // bright rising triad, played twice: "act now"
    [0, 0.45].forEach((o) => {
      tone(784, o, 0.18, 0.35, 'triangle');
      tone(988, o + 0.1, 0.18, 0.35, 'triangle');
      tone(1319, o + 0.2, 0.35, 0.4, 'triangle');
    });
  } else if (kind === 'watch') {
    // soft two-note chime: "have a look"
    tone(659, 0, 0.35, 0.2);
    tone(880, 0.16, 0.5, 0.2);
  } else {
    // low single bell: swing candidate
    tone(523, 0, 0.8, 0.25);
    tone(1046, 0, 0.5, 0.06);
  }
}
