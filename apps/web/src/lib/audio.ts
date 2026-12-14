"use client";

type AudioContextConstructor = typeof AudioContext;

let audioCtx: AudioContext | null = null;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & { webkitAudioContext?: AudioContextConstructor };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

function getOrCreateAudioContext(): AudioContext | null {
  if (audioCtx && audioCtx.state !== "closed") {
    return audioCtx;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  audioCtx = new Ctor();
  return audioCtx;
}

export function isAudioUnlocked(): boolean {
  return Boolean(audioCtx && audioCtx.state === "running");
}

/**
 * Unlocks Web Audio API on the first user interaction (click/keydown).
 * Returns true if AudioContext is running, false if blocked or unavailable.
 */
export async function unlockAudio(): Promise<boolean> {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return false;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    return ctx.state === "running";
  } catch {
    return false;
  }
}

export interface PlayChimeResult {
  played: boolean;
  blocked: boolean;
}

/**
 * Plays a short two-tone chime when a new order arrives.
 * Reports `blocked: true` when browser autoplay policy prevents audio playback.
 */
export async function playOrderChime(): Promise<PlayChimeResult> {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) {
      return { played: false, blocked: false };
    }

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        return { played: false, blocked: true };
      }
    }

    if (ctx.state !== "running") {
      return { played: false, blocked: true };
    }

    const now = ctx.currentTime;
    const notes = [
      { freq: 587.33, start: 0, duration: 0.14 },
      { freq: 880, start: 0.11, duration: 0.22 },
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.14, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + note.start);
      osc.stop(now + note.start + note.duration + 0.02);
    }

    return { played: true, blocked: false };
  } catch {
    return { played: false, blocked: true };
  }
}
