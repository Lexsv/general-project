// A short original square-wave fanfare. Create audio only from a user gesture.
export const mascotSound = { muted: false };
export function arcadeSound(volume = 1) {
  if (typeof AudioContext === "undefined") return;
  const context = new AudioContext();
  void context.resume().catch(() => {});
  function note(hz: number, end: number, duration: number, delay = 0, type: OscillatorType = "square") {
    const start = context.currentTime + delay;
    const tone = context.createOscillator(),
      envelope = context.createGain();
    tone.type = type;
    tone.frequency.setValueAtTime(hz, start);
    tone.frequency.exponentialRampToValueAtTime(end, start + duration);
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(volume * (type === "square" ? 0.042 : 0.095), start + 0.008);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    tone.connect(envelope).connect(context.destination);
    tone.start(start);
    tone.stop(start + duration);
  }
  return {
    play(event: string) {
      if (event === "swing") note(640, 83, 0.17, 0, "triangle");
      if (event === "jump") note(270, 970, 0.24);
      if (event === "hit") {
        note(145, 35, 0.3, 0, "triangle");
        note(570, 105, 0.16);
      }
      if (event === "crash") {
        note(120, 24, 0.63, 0, "sawtooth");
        note(250, 50, 0.32, 0.12);
      }
      if (event === "look") {
        note(550, 420, 0.12);
        note(660, 970, 0.21, 0.16);
      }
      if (event === "heart") {
        note(988, 988, 0.14);
        note(1319, 1319, 0.39, 0.1);
      }
      if (event === "pop") note(780, 85, 0.14, 0, "triangle");
      if (event === "victory") {
        [
          523, 659, 784, 1047, 0, 784, 1047, 1175, 1319, 0, 1047, 1319, 1568, 0, 0, 1319, 1175, 1047, 880,
          784, 880, 988, 1175, 1568, 2093,
        ].forEach((hz, i) => {
          if (hz) note(hz, hz, i === 24 ? 0.72 : 0.24, i * 0.135);
        });
        [131, 165, 175, 196, 220, 196, 175, 196, 131].forEach((hz, i) =>
          note(hz, hz, 0.55, i * 0.405, "triangle"),
        );
      }
    },
    close() {
      void context.close().catch(() => {});
    },
  };
}
