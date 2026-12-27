// =====================================================================
//  IRON FRONT — procedural orchestral soundtrack (original, synthesized in WebAudio)
//
//  Sections:  strings · choir · piano · ostinato (low strings) · brass · lead theme
//             · drum kit · taiko ensemble · fx (risers, braams)
//  Modes:     menu · cine · calm · combat · victory · defeat
//  Each mode has its own chord progression; combat intensity (0..1) brings in
//  the ostinato, brass, kit and taiko so a firefight builds the music up.
// =====================================================================

const BPM = 92;
const STEP = 60 / BPM / 4; // one 16th note, in seconds
const LOOKAHEAD = 0.15;

// Progressions, one chord per two bars. root = MIDI note, q = quality (m minor, M major)
const PROG = {
  menu: [
    [38, "m"],
    [34, "M"],
    [41, "M"],
    [36, "M"],
  ], // Dm – B♭ – F – C
  cine: [
    [38, "m"],
    [34, "M"],
    [43, "m"],
    [33, "M"],
  ], // Dm – B♭ – Gm – A
  calm: [
    [38, "m"],
    [43, "m"],
    [34, "M"],
    [33, "M"],
  ], // Dm – Gm – B♭ – A
  combat: [
    [38, "m"],
    [34, "M"],
    [36, "M"],
    [33, "M"],
  ], // Dm – B♭ – C – A
  victory: [
    [38, "M"],
    [34, "M"],
    [36, "M"],
    [38, "M"],
  ], // D – B♭ – C – D (heroic major)
  defeat: [
    [38, "m"],
    [43, "m"],
    [38, "m"],
    [33, "M"],
  ],
};
// Main theme over eight bars: [step, semitones from D4, length in steps]
const THEME = [
  [0, 0, 6],
  [6, 3, 2],
  [8, 7, 8],
  [16, 5, 4],
  [20, 3, 4],
  [24, 2, 8],
  [32, 0, 6],
  [38, 3, 2],
  [40, 7, 6],
  [46, 8, 2],
  [48, 10, 8],
  [56, 7, 8],
  [64, 12, 6],
  [70, 10, 2],
  [72, 8, 8],
  [80, 7, 4],
  [84, 5, 4],
  [88, 3, 8],
  [96, 2, 6],
  [102, 5, 2],
  [104, 10, 8],
  [112, 7, 16],
];
const OSTINATO = [0, 0, 12, 0, 0, 0, 7, 0, 0, 0, 12, 0, 10, 0, 7, 0];

// Gains per section for every mode:
//         strings choir piano ostin brass lead  kit  taiko fx
const MIX = {
  menu: [0.5, 0.32, 0.12, 0, 0.22, 0.38, 0, 0.28, 0.22],
  cine: [0.55, 0.4, 0, 0.12, 0.3, 0, 0, 0.45, 0.4],
  calm: [0.3, 0.12, 0.45, 0, 0, 0, 0, 0, 0.08],
  combat: [0.38, 0.1, 0, 0.5, 0.42, 0, 0.42, 0.55, 0.4],
  victory: [0.55, 0.4, 0.2, 0, 0.45, 0.42, 0, 0.3, 0.2],
  defeat: [0.45, 0.35, 0.3, 0, 0, 0, 0, 0.15, 0],
  off: [0, 0, 0, 0, 0, 0, 0, 0, 0],
};
const SECTIONS = ["strings", "choir", "piano", "ostinato", "brass", "lead", "kit", "taiko", "fx"];

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

export function createMusic(ac) {
  // ---------- routing:  sections → (dry + hall reverb + echo) → bus compressor → out ----------
  const out = ac.createGain();
  out.gain.value = 0.5;
  const bus = ac.createDynamicsCompressor();
  bus.threshold.value = -16;
  bus.ratio.value = 3;
  bus.attack.value = 0.02;
  bus.release.value = 0.3;
  bus.connect(out);
  out.connect(ac.destination);

  const reverb = ac.createConvolver();
  reverb.buffer = impulse(ac, 4.2);
  const wet = ac.createGain();
  wet.gain.value = 0.5;
  reverb.connect(wet).connect(bus);

  const delay = ac.createDelay(1);
  delay.delayTime.value = STEP * 3;
  const fb = ac.createGain();
  fb.gain.value = 0.3;
  const dlp = ac.createBiquadFilter();
  dlp.type = "lowpass";
  dlp.frequency.value = 2500; // darker repeats, like a tape echo
  delay.connect(dlp).connect(fb).connect(delay);
  dlp.connect(reverb);

  const L = {};
  for (const name of SECTIONS) {
    const g = ac.createGain();
    g.gain.value = 0;
    g.connect(bus);
    g.connect(reverb);
    L[name] = g;
  }
  L.piano.connect(delay);
  L.lead.connect(delay);

  const noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
  const nd = noiseBuf.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  // soft saturation for braams
  const drive = ac.createWaveShaper();
  drive.curve = new Float32Array(1024).map((_, i) => Math.tanh(((i / 1023) * 2 - 1) * 3));
  drive.connect(L.fx);

  let mode = "off",
    intensity = 0,
    step = 0,
    next = 0,
    timer = null;

  // ---------- instruments ----------
  function env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  // one oscillator through a filter; cutoff may sweep from c0 to c1 (brass "blare", string swell)
  function voice(dest, type, hz, t, a, peak, d, c0 = 2400, detune = 0, c1 = c0, pan = 0, vib = 0) {
    const o = ac.createOscillator(),
      f = ac.createBiquadFilter(),
      g = ac.createGain(),
      p = ac.createStereoPanner();
    o.type = type;
    o.frequency.value = hz;
    o.detune.value = detune;
    f.type = "lowpass";
    f.frequency.setValueAtTime(c0, t);
    if (c1 !== c0) f.frequency.exponentialRampToValueAtTime(c1, t + a + d * 0.3);
    p.pan.value = pan;
    env(g, t, a, peak, d);
    o.connect(f).connect(g).connect(p).connect(dest);
    let lfo;
    if (vib) {
      // delayed vibrato, like a player leaning into a long note
      lfo = ac.createOscillator();
      const lg = ac.createGain();
      lfo.frequency.value = 5.2;
      lg.gain.setValueAtTime(0, t);
      lg.gain.linearRampToValueAtTime(vib, t + a + 0.4);
      lfo.connect(lg).connect(o.detune);
      lfo.start(t);
      lfo.stop(t + a + d + 0.05);
    }
    o.start(t);
    o.stop(t + a + d + 0.05);
  }
  // string section: five detuned saws spread across the stereo field
  function strings(dest, m, t, a, peak, d, c0 = 700, c1 = 1600) {
    for (let i = 0; i < 5; i++)
      voice(dest, "sawtooth", midiHz(m), t, a, peak / 3, d, c0, (i - 2) * 7, c1, (i - 2) * 0.35);
  }
  // choir: saw through two vowel formants ("ah")
  function choir(m, t, a, peak, d) {
    for (const [f1, q] of [
      [800, 6],
      [1150, 8],
    ]) {
      const o = ac.createOscillator(),
        o2 = ac.createOscillator(),
        bp = ac.createBiquadFilter(),
        g = ac.createGain();
      o.type = o2.type = "sawtooth";
      o.frequency.value = o2.frequency.value = midiHz(m);
      o.detune.value = -6;
      o2.detune.value = 6;
      bp.type = "bandpass";
      bp.frequency.value = f1;
      bp.Q.value = q;
      env(g, t, a, peak, d);
      o.connect(bp);
      o2.connect(bp);
      bp.connect(g).connect(L.choir);
      for (const x of [o, o2]) {
        x.start(t);
        x.stop(t + a + d + 0.05);
      }
    }
  }
  // piano-like: sine fundamental + quiet bell partials, fast attack, long ring
  function piano(m, t, peak) {
    const hz = midiHz(m),
      pan = (m - 66) / 30;
    voice(L.piano, "triangle", hz, t, 0.004, peak, 2.6, 3000, 0, 3000, pan);
    voice(L.piano, "sine", hz * 2, t, 0.004, peak * 0.35, 1.1, 5000, 0, 5000, pan);
    voice(L.piano, "sine", hz * 3.01, t, 0.003, peak * 0.12, 0.5, 6000, 0, 6000, pan);
  }
  function hit(dest, t, hzFrom, hzTo, dur, peak, type = "sine") {
    const o = ac.createOscillator(),
      g = ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(hzFrom, t);
    o.frequency.exponentialRampToValueAtTime(hzTo, t + dur * 0.6);
    env(g, t, 0.004, peak, dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
  function noise(dest, t, dur, peak, type, hz, q = 1, hz2 = hz, a = 0.002) {
    const s = ac.createBufferSource(),
      f = ac.createBiquadFilter(),
      g = ac.createGain();
    s.buffer = noiseBuf;
    s.loop = true;
    f.type = type;
    f.frequency.setValueAtTime(hz, t);
    if (hz2 !== hz) f.frequency.exponentialRampToValueAtTime(hz2, t + dur);
    f.Q.value = q;
    env(g, t, a, peak, dur);
    s.connect(f).connect(g).connect(dest);
    s.start(t, Math.random() * 0.5);
    s.stop(t + a + dur + 0.05);
  }
  // taiko: pitched body + skin slap
  function taiko(t, peak, big) {
    hit(L.taiko, t, big ? 85 : 120, big ? 42 : 62, big ? 1.1 : 0.5, peak);
    noise(L.taiko, t, 0.08, peak * 0.4, "lowpass", 900);
  }

  // ---------- one 16th-note step of the score ----------
  function play(s, t) {
    const bar = Math.floor(s / 16),
      inBar = s % 16,
      prog = PROG[mode] || PROG.menu,
      [root, q] = prog[Math.floor(bar / 2) % prog.length],
      third = q === "m" ? 3 : 4,
      tones = [0, third, 7, 12].map((iv) => root + iv),
      k = intensity,
      chordStart = s % 32 === 0;

    // STRINGS: voice-led chord swell on every change (low root + close upper voicing)
    if (chordStart) {
      const len = STEP * 32;
      strings(L.strings, tones[0], t, len * 0.25, 0.05, len * 0.8, 400, 900);
      for (const m of [tones[1] + 12, tones[2] + 12, tones[0] + 24])
        strings(L.strings, m, t, len * 0.35, 0.035, len * 0.75, 700, 1800);
      // CHOIR: open fifth an octave up
      for (const m of [tones[0] + 24, tones[2] + 24]) choir(m, t, len * 0.4, 0.05, len * 0.7);
    }
    // PIANO: sparse, dotted figure from the chord with an added 9th
    if (inBar === 0 || inBar === 6 || inBar === 10 || (inBar === 14 && bar % 2)) {
      const pool = [tones[0] + 24, tones[1] + 24, tones[2] + 24, tones[0] + 36, root + 26];
      piano(pool[(s * 7 + bar * 3) % pool.length], t, inBar === 0 ? 0.16 : 0.1);
      if (inBar === 0) piano(tones[0] + 12, t, 0.09);
    }
    // OSTINATO: spiccato low strings driving 16ths
    {
      const m = root + 12 + OSTINATO[inBar];
      voice(
        L.ostinato,
        "sawtooth",
        midiHz(m),
        t,
        0.004,
        inBar % 4 === 0 ? 0.2 : 0.12,
        STEP * 0.9,
        1400,
        0,
        500,
      );
      voice(L.ostinato, "sawtooth", midiHz(m - 12), t, 0.004, 0.08, STEP * 0.9, 600);
    }
    // BRASS: low horns swell open on each chord change
    if (chordStart || (mode === "victory" && inBar === 8))
      for (const m of [tones[0] + 12, tones[2] + 12, tones[0] + 24])
        voice(L.brass, "sawtooth", midiHz(m), t, 0.25, 0.07, STEP * 22, 300, 0, 2200, 0, 8);
    // LEAD: solo horn/violin with vibrato carrying the main theme over 8 bars
    {
      const at = s % 128,
        lift = mode === "victory" ? 12 : 0;
      for (const [st, off, len] of THEME)
        if (at === st) {
          let n = off;
          if (mode === "victory" && (n === 3 || n === 8 || n === 10)) n += 1; // major mode
          voice(L.lead, "sawtooth", midiHz(62 + n + lift), t, 0.06, 0.06, STEP * len, 1800, 0, 1800, 0, 14);
          voice(L.lead, "triangle", midiHz(62 + n + lift), t, 0.04, 0.05, STEP * len, 3000, 5, 3000, 0, 14);
        }
    }
    // DRUM KIT: kick / snare / hats, density rises with intensity
    if (inBar === 0 || inBar === 8 || (k > 0.6 && (inBar === 10 || inBar === 3)))
      hit(L.kit, t, 130, 42, 0.35, 0.9);
    if (inBar === 4 || inBar === 12) {
      noise(L.kit, t, 0.18, 0.45, "bandpass", 1900, 0.8);
      hit(L.kit, t, 220, 160, 0.1, 0.25, "triangle");
    }
    if (k > 0.3 && s % 2 === 0) noise(L.kit, t, 0.04, inBar % 4 === 2 ? 0.18 : 0.08, "highpass", 8000);
    if (k > 0.75 && s % 2 === 1) noise(L.kit, t, 0.03, 0.06, "highpass", 9000);
    // TAIKO ENSEMBLE: big hits on the bar, syncopated smaller drums, a fill every 8 bars
    if (inBar === 0) taiko(t, 0.75, true);
    if (inBar === 6 || inBar === 11) taiko(t, 0.4, false);
    if (k > 0.5 && (inBar === 3 || inBar === 14)) taiko(t, 0.3, false);
    if (bar % 8 === 7 && inBar >= 8 && inBar % 2 === 0) taiko(t, 0.25 + inBar * 0.025, inBar === 14);
    // FX: riser into every 8-bar section, braam on the downbeat when the fight is heavy
    if (bar % 8 === 7 && inBar === 0) noise(L.fx, t, STEP * 16, 0.18, "bandpass", 300, 4, 5000, STEP * 15);
    if (bar % 8 === 0 && inBar === 0 && (mode === "cine" || k > 0.6))
      for (const m of [26, 38, 45]) voice(drive, "sawtooth", midiHz(m), t, 0.05, 0.12, 2.6, 120, 0, 900);
  }

  function schedule() {
    while (next < ac.currentTime + LOOKAHEAD) {
      play(step++, next);
      next += STEP;
    }
  }

  // ---------- public API ----------
  function mix(fade = 1.5) {
    const g = MIX[mode] || MIX.off,
      k = mode === "combat" ? intensity : 1,
      scale = [1, 1, 1, 0.3 + 0.7 * k, k, 1, k, 0.4 + 0.6 * k, k];
    SECTIONS.forEach((n, i) => L[n].gain.setTargetAtTime(g[i] * scale[i], ac.currentTime, fade / 3));
  }

  return {
    get mode() {
      return mode;
    },
    setMode(m, fade) {
      if (m === mode) return;
      mode = m;
      if (m !== "off" && !timer) {
        next = ac.currentTime + 0.05;
        step = 0;
        timer = setInterval(schedule, 40);
      }
      mix(fade);
    },
    /** 0 = no enemies aware of the player, 1 = heavy firefight */
    setIntensity(x) {
      x = Math.max(0, Math.min(1, x));
      if (Math.abs(x - intensity) < 0.08) return;
      intensity = x;
      mix(3);
    },
    setVolume(v) {
      out.gain.setTargetAtTime(v, ac.currentTime, 0.2);
    },
    /** Short orchestral sting for mission end: brass chord + choir + taiko */
    sting(win) {
      const t = ac.currentTime + 0.05,
        notes = win ? [50, 57, 62, 66, 69] : [50, 53, 56, 62];
      notes.forEach((m, i) => {
        voice(L.brass, "sawtooth", midiHz(m), t + i * 0.1, 0.08, 0.1, 2.8, 400, 0, 2400, 0, 10);
        choir(m + 12, t + i * 0.1, 0.3, 0.05, 2.6);
      });
      taiko(t, 0.9, true);
      taiko(t + 0.35, 0.6, true);
    },
  };
}

// Synthetic hall reverb: decaying stereo noise with a short pre-delay
function impulse(ac, seconds) {
  const len = ac.sampleRate * seconds,
    pre = Math.floor(ac.sampleRate * 0.02),
    buf = ac.createBuffer(2, len, ac.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = pre; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
  }
  return buf;
}
