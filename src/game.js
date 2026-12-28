import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { BokehPass } from "three/addons/postprocessing/BokehPass.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { Reflector } from "three/addons/objects/Reflector.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";
import { createMusic } from "./music.js";

const $ = (id) => document.getElementById(id);
const V3 = THREE.Vector3;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let rnd = Math.random;
function seed(s) {
  rnd = () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = (a, b) => a + rnd() * (b - a);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const angDiff = (a, b) => {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
};
const d2D = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const _v = new V3(),
  _v2 = new V3(),
  _d = new V3(),
  _r = new V3(),
  _u = new V3();

// ---------------- RENDERER ----------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.autoClear = true;
document.body.prepend(renderer.domElement);
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.05, 900);
camera.rotation.order = "YXZ";
const pmrem = new THREE.PMREMGenerator(renderer);
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer && composer.setSize(innerWidth, innerHeight);
});

// ---------------- AUDIO (synthesized in WebAudio, no files) ----------------
// Signal chain:
//   source → [HRTF panner for world sounds] → sfx bus → muffle (low-pass) → master → compressor → speakers
//                                          ↘ reverb send → convolver (outdoor) ↗
// The muffle filter closes after nearby explosions (temporary deafness) and at very low health.
let AC, master, sfx, muffle, verb, noiseBuf, MUSIC;
let musicOn = true;
try {
  musicOn = localStorage.getItem("if_music") !== "off";
} catch {}
const MUSIC_VOL = 0.5;
// mode the soundtrack should be in for the current game state
const musicModeFor = (state) =>
  ({ menu: "menu", cutscene: "cine", playing: "calm", paused: "calm", done: "victory", dead: "defeat" })[
    state
  ] || "menu";

function impulseResponse(seconds, decay) {
  const len = AC.sampleRate * seconds,
    b = AC.createBuffer(2, len, AC.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return b;
}
function initAudio() {
  if (AC) {
    AC.resume();
    return;
  }
  AC = new (window.AudioContext || window.webkitAudioContext)();
  document.body.classList.add("audio-on");
  const comp = AC.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 10;
  comp.ratio.value = 4;
  comp.attack.value = 0.003;
  comp.release.value = 0.25;
  comp.connect(AC.destination);
  master = AC.createGain();
  master.gain.value = 0.6;
  master.connect(comp);
  muffle = AC.createBiquadFilter();
  muffle.type = "lowpass";
  muffle.frequency.value = 20000;
  muffle.connect(master);
  sfx = AC.createGain();
  sfx.connect(muffle);
  verb = AC.createConvolver();
  verb.buffer = impulseResponse(2.2, 3);
  const wet = AC.createGain();
  wet.gain.value = 0.35;
  verb.connect(wet).connect(muffle);
  noiseBuf = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  MUSIC = createMusic(AC);
  MUSIC.setVolume(musicOn ? MUSIC_VOL : 0);
  MUSIC.setMode(musicModeFor(G.state), 3);
  startAmbience();
}

// Where a sound goes: optional world position (3D, HRTF) and how much feeds the reverb.
function route(pos, wet = 0.2, ref = 8) {
  const g = AC.createGain();
  let tail = g;
  if (pos) {
    const p = AC.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "inverse";
    p.refDistance = ref;
    p.rolloffFactor = 1;
    p.maxDistance = 800;
    if (p.positionX) {
      p.positionX.value = pos.x;
      p.positionY.value = pos.y;
      p.positionZ.value = pos.z;
    } else p.setPosition(pos.x, pos.y, pos.z);
    g.connect(p);
    tail = p;
  }
  tail.connect(sfx);
  const send = AC.createGain();
  send.gain.value = wet;
  tail.connect(send).connect(verb);
  return g;
}
// The listener is the camera: position and facing, updated every frame.
const _ld = new V3();
function updateListener() {
  const L = AC.listener;
  const d = camera.getWorldDirection(_ld),
    p = camera.position;
  if (L.positionX) {
    L.positionX.value = p.x;
    L.positionY.value = p.y;
    L.positionZ.value = p.z;
    L.forwardX.value = d.x;
    L.forwardY.value = d.y;
    L.forwardZ.value = d.z;
    L.upX.value = 0;
    L.upY.value = 1;
    L.upZ.value = 0;
  } else {
    L.setPosition(p.x, p.y, p.z);
    L.setOrientation(d.x, d.y, d.z, 0, 1, 0);
  }
}

function noise(dur, freq, vol, when = 0, type = "lowpass", dest = sfx, q = 0.7) {
  const t = AC.currentTime + when,
    s = AC.createBufferSource();
  s.buffer = noiseBuf;
  const f = AC.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = AC.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(dest);
  s.start(t, Math.random());
  s.stop(t + dur + 0.05);
}
function tone(f0, f1, dur, vol, type = "sine", when = 0, dest = sfx) {
  const t = AC.currentTime + when,
    o = AC.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = AC.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + dur + 0.05);
}

// The player's own weapon: five layers, close and loud
function gunshot(v, crack, thump, tail) {
  const out = route(null, 0.45);
  noise(0.035, crack, 1.1 * v, 0, "highpass", out); // supersonic crack
  noise(0.16, 4200, 0.9 * v, 0, "lowpass", out); // muzzle blast
  tone(thump, 38, 0.14, 0.95 * v, "sine", 0, out); // chest thump
  tone(2400, 1900, 0.02, 0.06 * v, "square", 0.012, out); // bolt carrier clack
  noise(tail, 700, 0.16 * v, 0.04, "lowpass", out); // decay
  noise(0.4, 500, 0.08 * v, 0.28, "lowpass", out); // echo off the hills
}
// Temporary deafness after a close blast: muffled world plus a ringing tone
function deafen(sec) {
  if (sec <= 0.2) return;
  G.deafT = Math.max(G.deafT || 0, sec);
  const g = AC.createGain();
  g.connect(master);
  tone(3600, 3500, sec, 0.035, "sine", 0, g);
}

const SND = {
  rifle(d = 0, pos) {
    if (!AC) return;
    if (!pos) return gunshot(1, 7000, 150, 0.9);
    // someone else's rifle: darker with distance, echo arrives later from further away
    const out = route(pos, clamp(0.15 + d / 150, 0.15, 0.8)),
      cut = Math.max(900, 9000 / (1 + d * 0.04));
    noise(0.06, cut, 1.2, 0, "lowpass", out);
    tone(140, 45, 0.12, 0.6, "triangle", 0, out);
    noise(0.25, cut * 0.4, 0.25, 0.12 + d / 600, "lowpass", out);
  },
  dmr() {
    AC && gunshot(1.25, 6500, 120, 1.4);
  },
  pistol() {
    AC && gunshot(0.75, 8000, 220, 0.5);
  },
  smg() {
    AC && gunshot(0.7, 9000, 190, 0.45);
  },
  lmg() {
    AC && gunshot(1.15, 6000, 110, 1.1);
  },
  shotgun() {
    if (!AC) return;
    gunshot(1.4, 4000, 80, 1.5);
    noise(0.25, 1800, 0.6, 0, "lowpass", route(null, 0.5)); // wider, rougher blast
  },
  pump() {
    if (!AC) return;
    noise(0.05, 1500, 0.25, 0, "bandpass");
    tone(700, 400, 0.04, 0.25, "square", 0.12);
  },
  rocket() {
    if (!AC) return;
    const out = route(null, 0.4);
    noise(0.7, 2500, 0.5, 0, "bandpass", out);
    tone(420, 110, 0.6, 0.25, "sawtooth", 0, out);
  },
  thunder() {
    if (!AC) return;
    const out = route(null, 0.8);
    noise(3.5, 220, 0.9, 0, "lowpass", out);
    tone(55, 22, 3, 0.5, "sine", 0, out);
  },
  click() {
    AC && tone(1800, 1200, 0.03, 0.2, "square");
  },
  // magazine change, timed to the reload animation
  reload(t) {
    if (!AC) return;
    const out = route(null, 0.1);
    tone(2600, 2000, 0.02, 0.12, "square", t * 0.18, out); // mag release
    noise(0.12, 1400, 0.18, t * 0.24, "bandpass", out); // old mag slides out
    noise(0.06, 500, 0.12, t * 0.42, "lowpass", out); // it hits the ground
    noise(0.08, 1100, 0.2, t * 0.62, "bandpass", out); // new mag slides in
    tone(900, 500, 0.04, 0.3, "square", t * 0.72, out); // palm seats it
    tone(3200, 2400, 0.03, 0.18, "square", t * 0.86, out); // bolt release
    tone(1800, 1400, 0.03, 0.14, "square", t * 0.9, out);
  },
  hit(head) {
    AC && tone(head ? 3400 : 2400, head ? 3000 : 2300, 0.07, 0.25);
  },
  boom(d = 0, pos) {
    if (!AC) return;
    const out = route(pos || null, 0.6, 14),
      cut = Math.max(400, 4000 / (1 + d * 0.02));
    noise(0.08, cut * 2, 1.4, 0, "lowpass", out); // shock front
    tone(90, 24, 1.1, 1.2, "sine", 0, out); // sub-bass
    noise(2.2, cut * 0.3, 0.9, 0.03, "lowpass", out); // rolling rumble
    for (let i = 0; i < 6; i++) noise(0.05, 2500, 0.12, 0.25 + Math.random() * 0.9, "bandpass", out); // debris
    if (d < 12) deafen(2.6 * (1 - d / 12));
  },
  hurt() {
    if (!AC) return;
    noise(0.12, 300, 0.5);
    tone(200, 90, 0.12, 0.2);
  },
  step(sprint) {
    if (!AC) return;
    const gr = G.mission ? G.mission.ground : "dirt",
      v = sprint ? 0.09 : 0.06;
    if (gr === "concrete") {
      noise(0.05, 1800, v, 0, "bandpass");
      tone(180, 120, 0.04, v * 0.6);
    } else {
      for (let i = 0; i < 3; i++) noise(0.04, gr === "sand" ? 900 : 1300, v * 0.6, i * 0.015, "bandpass"); // grit
      noise(0.08, 300, v);
    }
  },
  // near miss: a crack and a whizz passing one ear
  whiz() {
    if (!AC) return;
    const p = AC.createStereoPanner();
    p.pan.value = R(-0.9, 0.9);
    p.connect(sfx);
    noise(0.03, 3000, 0.45, 0, "highpass", p);
    noise(0.16, 1800, 0.22, 0.01, "bandpass", p, 3);
  },
  tink() {
    AC && tone(R(3800, 4600), 3400, 0.05, 0.035, "triangle");
  },
  heartbeat() {
    if (!AC) return;
    tone(65, 40, 0.12, 0.35);
    tone(60, 38, 0.12, 0.25, "sine", 0.22);
  },
  beep() {
    AC && tone(1500, 1500, 0.08, 0.15, "square");
  },
  type() {
    AC && tone(1200, 1100, 0.015, 0.04, "square");
  },
};

// ---- vehicle engines: saw + sub-octave + rumble; the helicopter adds blade "thwop" ----
let eng = null;
function engineStart(type) {
  if (!AC) return;
  engineStop();
  const o = AC.createOscillator(),
    sub = AC.createOscillator(),
    f = AC.createBiquadFilter(),
    g = AC.createGain(),
    subG = AC.createGain(),
    n = AC.createBufferSource(),
    nf = AC.createBiquadFilter(),
    ng = AC.createGain();
  o.type = "sawtooth";
  sub.type = "square";
  f.type = "lowpass";
  f.frequency.value = type === "heli" ? 300 : 520;
  g.gain.value = 0.06;
  subG.gain.value = 0.5;
  n.buffer = noiseBuf;
  n.loop = true;
  nf.type = "lowpass";
  nf.frequency.value = 180;
  ng.gain.value = type === "tank" ? 0.18 : 0.1;
  o.connect(f);
  sub.connect(subG).connect(f);
  n.connect(nf).connect(ng).connect(f);
  f.connect(g);
  let lfo = null;
  if (type === "heli") {
    // amplitude modulation at the blade-pass rate
    const am = AC.createGain(),
      depth = AC.createGain();
    am.gain.value = 0.6;
    depth.gain.value = 0.5;
    lfo = AC.createOscillator();
    lfo.frequency.value = 2;
    lfo.connect(depth).connect(am.gain);
    g.connect(am).connect(sfx);
    lfo.start();
  } else g.connect(sfx);
  o.start();
  sub.start();
  n.start();
  eng = { o, sub, n, lfo };
}
function engineStop() {
  if (!eng) return;
  for (const k of ["o", "sub", "n", "lfo"]) eng[k] && eng[k].stop();
  eng = null;
}

// ---- ambience: wind with gusts, rain at night, birds at dawn, crickets, distant war ----
let amb = null;
function startAmbience() {
  if (!AC || !G.mission) return;
  stopAmbience();
  const M = G.mission,
    nodes = [];
  const bed = (freq, type, vol) => {
    const s = AC.createBufferSource(),
      f = AC.createBiquadFilter(),
      g = AC.createGain();
    s.buffer = noiseBuf;
    s.loop = true;
    f.type = type;
    f.frequency.value = freq;
    g.gain.value = vol;
    s.connect(f).connect(g).connect(sfx);
    s.start();
    nodes.push(s);
    return g;
  };
  const wind = bed(320, "lowpass", 0.05),
    gust = AC.createOscillator(),
    gd = AC.createGain();
  gust.frequency.value = 0.07;
  gd.gain.value = 0.03;
  gust.connect(gd).connect(wind.gain);
  gust.start();
  nodes.push(gust);
  if (M.time === "night") bed(1500, "highpass", 0.07); // rain hiss
  amb = { nodes, t: 2, kind: M.time };
}
function stopAmbience() {
  if (amb)
    for (const n of amb.nodes)
      try {
        n.stop();
      } catch {}
  amb = null;
}
function updateAmbience(dt) {
  if (!amb || (amb.t -= dt) > 0) return;
  amb.t = R(2.5, 7);
  const c = camera.position,
    near = new V3(c.x + R(-30, 30), 6, c.z + R(-30, 30));
  if (amb.kind === "dawn" && Math.random() < 0.7) {
    const out = route(near, 0.3, 20);
    const n = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) tone(R(2500, 4500), R(3000, 5200), 0.06, 0.05, "sine", i * 0.09, out); // birdsong
  } else if (amb.kind === "night" && Math.random() < 0.6) {
    const out = route(near, 0.2, 20);
    for (let i = 0; i < 4; i++) tone(4200, 4300, 0.03, 0.025, "square", i * 0.06, out); // crickets
  }
  if (Math.random() < 0.55 && G.state !== "menu") {
    // the war elsewhere: far explosions and bursts of fire
    const far = new V3(c.x + R(-300, 300), 5, c.z + R(-300, 300)),
      out = route(far, 0.9, 60);
    if (Math.random() < 0.45) {
      tone(70, 25, 1.4, 0.8, "sine", 0, out);
      noise(2.5, 250, 0.6, 0, "lowpass", out);
    } else {
      const k = 3 + Math.floor(Math.random() * 5);
      for (let i = 0; i < k; i++) noise(0.05, 1200, 0.7, i * 0.11, "lowpass", out);
    }
  }
}
// per-frame: listener, deafness/low-health muffle, ambience, heartbeat
let heartT = 0;
function updateAudioFX(dt) {
  if (!AC) return;
  updateListener();
  G.deafT = Math.max(0, (G.deafT || 0) - dt);
  let cut = 20000;
  if (G.deafT > 0) cut = 350 + (1 - Math.min(1, G.deafT / 2.6)) * 4000;
  const playing = G.state === "playing";
  if (playing && P.hp < 30) cut = Math.min(cut, 1500 + P.hp * 80);
  if (G.underwater) cut = Math.min(cut, 500);
  muffle.frequency.setTargetAtTime(cut, AC.currentTime, 0.08);
  updateAmbience(dt);
  if (playing && P.hp < 35 && (heartT -= dt) <= 0) {
    heartT = 0.55 + P.hp / 70;
    SND.heartbeat();
    const v = $("vignette");
    v.classList.remove("beat");
    void v.offsetWidth;
    v.classList.add("beat");
  }
}

// ---------------- PROCEDURAL TEXTURES ----------------
function canvasTex(size, draw, rep = 1) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const x = c.getContext("2d");
  draw(x, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.repeat.set(rep, rep);
  return t;
}
function grain(x, s, amt) {
  const im = x.getImageData(0, 0, s, s),
    d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amt;
    d[i] += n;
    d[i + 1] += n;
    d[i + 2] += n;
  }
  x.putImageData(im, 0, 0);
}
function blotch(x, s, n, col, maxR) {
  for (let i = 0; i < n; i++) {
    const r = Math.random() * maxR * s,
      gx = Math.random() * s,
      gy = Math.random() * s;
    for (const [ox, oy] of [
      [0, 0],
      [s, 0],
      [-s, 0],
      [0, s],
      [0, -s],
    ]) {
      const g = x.createRadialGradient(gx + ox, gy + oy, 0, gx + ox, gy + oy, r);
      g.addColorStop(0, col);
      g.addColorStop(1, "rgba(0,0,0,0)");
      x.fillStyle = g;
      x.fillRect(gx + ox - r, gy + oy - r, 2 * r, 2 * r);
    }
  }
}
function ground(base, light, dark) {
  return (x, s) => {
    x.fillStyle = base;
    x.fillRect(0, 0, s, s);
    blotch(x, s, 40, light, 0.25);
    blotch(x, s, 40, dark, 0.2);
    grain(x, s, 34);
    for (let i = 0; i < 900; i++) {
      x.fillStyle = `rgba(${Math.random() < 0.5 ? "0,0,0" : "255,255,255"},${Math.random() * 0.25})`;
      x.fillRect(Math.random() * s, Math.random() * s, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
  };
}
let T = {};
function makeTextures() {
  T.sand = canvasTex(512, ground("#c4a77a", "rgba(222,200,160,.5)", "rgba(140,110,70,.35)"), 90);
  T.dirt = canvasTex(512, ground("#5e5242", "rgba(120,105,80,.45)", "rgba(40,32,24,.45)"), 90);
  T.concrete = canvasTex(
    512,
    (x, s) => {
      ground("#6d6c68", "rgba(150,150,145,.35)", "rgba(40,40,38,.4)")(x, s);
      x.strokeStyle = "rgba(0,0,0,.35)";
      x.lineWidth = 2;
      for (let i = 0; i <= 4; i++) {
        x.beginPath();
        x.moveTo(0, (i * s) / 4);
        x.lineTo(s, (i * s) / 4);
        x.moveTo((i * s) / 4, 0);
        x.lineTo((i * s) / 4, s);
        x.stroke();
      }
    },
    60,
  );
  T.plaster = canvasTex(512, (x, s) => {
    x.fillStyle = "#e8e2d6";
    x.fillRect(0, 0, s, s);
    blotch(x, s, 50, "rgba(120,100,70,.18)", 0.2);
    grain(x, s, 22);
    x.strokeStyle = "rgba(60,50,40,.35)";
    for (let i = 0; i < 14; i++) {
      x.lineWidth = Math.random() * 1.5;
      x.beginPath();
      let px = Math.random() * s,
        py = Math.random() * s;
      x.moveTo(px, py);
      for (let k = 0; k < 6; k++) {
        px += (Math.random() - 0.5) * 40;
        py += Math.random() * 30;
        x.lineTo(px, py);
      }
      x.stroke();
    }
    const g = x.createLinearGradient(0, s * 0.75, 0, s);
    g.addColorStop(0, "rgba(70,55,40,0)");
    g.addColorStop(1, "rgba(70,55,40,.45)");
    x.fillStyle = g;
    x.fillRect(0, s * 0.75, s, s * 0.25);
  });
  T.wall = canvasTex(512, (x, s) => {
    x.fillStyle = "#9b978e";
    x.fillRect(0, 0, s, s);
    blotch(x, s, 40, "rgba(50,50,45,.25)", 0.2);
    grain(x, s, 30);
    x.strokeStyle = "rgba(0,0,0,.3)";
    x.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      x.beginPath();
      x.moveTo(0, (i * s) / 8);
      x.lineTo(s, (i * s) / 8);
      x.stroke();
      for (let k = 0; k < 4; k++) {
        const ox = ((k + (i % 2) * 0.5) * s) / 4;
        x.beginPath();
        x.moveTo(ox, (i * s) / 8);
        x.lineTo(ox, ((i + 1) * s) / 8);
        x.stroke();
      }
    }
  });
  T.wood = canvasTex(256, (x, s) => {
    x.fillStyle = "#8a6a43";
    x.fillRect(0, 0, s, s);
    for (let i = 0; i < 6; i++) {
      x.fillStyle = `rgba(0,0,0,${0.05 + Math.random() * 0.12})`;
      x.fillRect(0, (i * s) / 6, s, s / 6 - 3);
      x.fillStyle = "rgba(30,20,10,.6)";
      x.fillRect(0, (i * s) / 6 + s / 6 - 3, s, 3);
    }
    for (let i = 0; i < 80; i++) {
      x.strokeStyle = "rgba(50,30,15,.2)";
      x.beginPath();
      const y = Math.random() * s;
      x.moveTo(0, y);
      x.bezierCurveTo(s * 0.3, y + 4, s * 0.6, y - 4, s, y);
      x.stroke();
    }
    x.strokeStyle = "rgba(40,25,10,.8)";
    x.lineWidth = 10;
    x.strokeRect(5, 5, s - 10, s - 10);
    x.beginPath();
    x.moveTo(5, 5);
    x.lineTo(s - 5, s - 5);
    x.stroke();
    grain(x, s, 20);
  });
  T.metal = canvasTex(256, (x, s) => {
    x.fillStyle = "#8a8a86";
    x.fillRect(0, 0, s, s);
    for (let i = 0; i < s; i += 16) {
      x.fillStyle = "rgba(0,0,0,.18)";
      x.fillRect(i, 0, 5, s);
    }
    blotch(x, s, 20, "rgba(120,60,20,.35)", 0.2);
    grain(x, s, 25);
  });
  T.fabric = canvasTex(
    128,
    (x, s) => {
      x.fillStyle = "#bbb";
      x.fillRect(0, 0, s, s);
      for (let i = 0; i < s; i += 2) {
        x.fillStyle = `rgba(0,0,0,${Math.random() * 0.12})`;
        x.fillRect(0, i, s, 1);
        x.fillRect(i, 0, 1, s);
      }
      blotch(x, s, 12, "rgba(0,0,0,.18)", 0.3);
      grain(x, s, 30);
    },
    3,
  );
  T.bag = canvasTex(128, (x, s) => {
    x.fillStyle = "#a8966e";
    x.fillRect(0, 0, s, s);
    for (let i = 0; i < s; i += 3) {
      x.fillStyle = "rgba(0,0,0,.12)";
      x.fillRect(0, i, s, 1);
      x.fillRect(i, 0, 1, s);
    }
    grain(x, s, 30);
  });
  const sprite = (inner, outer) =>
    canvasTex(128, (x, s) => {
      const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, inner);
      g.addColorStop(0.4, outer);
      g.addColorStop(1, "rgba(0,0,0,0)");
      x.fillStyle = g;
      x.fillRect(0, 0, s, s);
    });
  T.flash = sprite("rgba(255,250,220,1)", "rgba(255,170,60,.7)");
  // billowing smoke: clusters of soft blobs instead of one flat gradient
  const cloud = (rgb, a) =>
    canvasTex(128, (x, s) => {
      for (let i = 0; i < 22; i++) {
        const ang = Math.random() * 6.28,
          d = Math.random() * s * 0.22,
          cx = s / 2 + Math.cos(ang) * d,
          cy = s / 2 + Math.sin(ang) * d,
          r = s * (0.12 + Math.random() * 0.16),
          g = x.createRadialGradient(cx, cy, 0, cx, cy, r),
          sh = 0.75 + Math.random() * 0.35;
        g.addColorStop(0, `rgba(${rgb.map((v) => Math.min(255, v * sh) | 0)},${a * 0.5})`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        x.fillStyle = g;
        x.beginPath();
        x.arc(cx, cy, r, 0, 7);
        x.fill();
      }
    });
  T.smoke = cloud([200, 196, 188], 0.85);
  T.dust = cloud([196, 176, 145], 0.8);
  T.blood = sprite("rgba(120,0,0,.95)", "rgba(90,0,0,.5)");
  T.fire = sprite("rgba(255,240,180,1)", "rgba(255,110,20,.8)");
  T.blackSmoke = cloud([34, 32, 30], 0.9);
  T.asphalt = T.concrete;
  T.paint = T.metal;
  T.scorch = canvasTex(256, (x, s) => {
    x.clearRect(0, 0, s, s);
    const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(8,7,6,.95)");
    g.addColorStop(0.45, "rgba(20,17,14,.8)");
    g.addColorStop(1, "rgba(30,25,20,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, s, s);
    // radial blast streaks
    x.strokeStyle = "rgba(10,8,6,.5)";
    for (let i = 0; i < 40; i++) {
      const a = Math.random() * 6.28,
        r0 = s * 0.12,
        r1 = s * (0.3 + Math.random() * 0.2);
      x.lineWidth = 1 + Math.random() * 3;
      x.beginPath();
      x.moveTo(s / 2 + Math.cos(a) * r0, s / 2 + Math.sin(a) * r0);
      x.lineTo(s / 2 + Math.cos(a) * r1, s / 2 + Math.sin(a) * r1);
      x.stroke();
    }
  });
  T.pool = canvasTex(256, (x, s) => {
    x.clearRect(0, 0, s, s);
    x.fillStyle = "rgba(70,4,4,.85)";
    for (let i = 0; i < 9; i++) {
      const r = s * (0.08 + Math.random() * 0.16);
      x.beginPath();
      x.arc(s / 2 + (Math.random() - 0.5) * s * 0.35, s / 2 + (Math.random() - 0.5) * s * 0.35, r, 0, 6.28);
      x.fill();
    }
  });
  // palm frond: leaflets fanning out from a midrib, alpha-cut
  T.frond = canvasTex(256, (x, s) => {
    x.clearRect(0, 0, s, s);
    for (let i = 0; i < 46; i++) {
      const y = s - (i / 46) * s,
        len = s * 0.46 * Math.sin((i / 46) * Math.PI * 0.95 + 0.15);
      for (const side of [-1, 1]) {
        x.strokeStyle = `hsl(${78 + Math.random() * 18},${38 + Math.random() * 15}%,${22 + Math.random() * 14}%)`;
        x.lineWidth = 3 + Math.random() * 2;
        x.beginPath();
        x.moveTo(s / 2, y);
        x.quadraticCurveTo(s / 2 + side * len * 0.5, y - 8, s / 2 + side * len, y - 26 - Math.random() * 10);
        x.stroke();
      }
    }
    x.strokeStyle = "#5c5a2c";
    x.lineWidth = 4;
    x.beginPath();
    x.moveTo(s / 2, s);
    x.lineTo(s / 2, 0);
    x.stroke();
  });
  T.grass = canvasTex(128, (x, s) => {
    x.clearRect(0, 0, s, s);
    for (let i = 0; i < 16; i++) {
      const bx = 8 + Math.random() * (s - 16),
        lean = (Math.random() - 0.5) * 40,
        h = s * (0.45 + Math.random() * 0.5);
      x.strokeStyle = `hsl(${40 + Math.random() * 30},${30 + Math.random() * 25}%,${28 + Math.random() * 22}%)`;
      x.lineWidth = 2 + Math.random() * 2;
      x.beginPath();
      x.moveTo(bx, s);
      x.quadraticCurveTo(bx + lean * 0.3, s - h * 0.6, bx + lean, s - h);
      x.stroke();
    }
  });
  T.grass.wrapS = T.grass.wrapT = THREE.ClampToEdgeWrapping;
  // swap in photo-scanned textures where they loaded
  for (const k in PBR) {
    const t = PBR[k],
      g = ["sand", "dirt", "concrete"].includes(k);
    const rp = g ? 150 : 1;
    for (const m of [t, t.userData.nor, t.userData.rough]) m.repeat.set(rp, rp);
    T[k] = t;
  }
  // shared effect / foliage materials (need the textures above)
  MAT.debris = mat("#3a332b", 0.95);
  MAT.brass = mat("#c8a050", 0.3, 1);
  MAT.frond = windy(
    new THREE.MeshStandardMaterial({
      map: T.frond,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.75,
    }),
    0.05,
  );
}

const GEO = {},
  MAT = {};
const geo = (k, f) => GEO[k] || (GEO[k] = f());
const mat = (c, r = 0.8, m = 0) => {
  const k = c + r + m;
  return MAT[k] || (MAT[k] = new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m }));
};
const cloth = (c) =>
  MAT["cl" + c] ||
  (MAT["cl" + c] = new THREE.MeshStandardMaterial({
    color: c,
    roughness: 0.95,
    map: T.fabric,
    bumpMap: T.fabric,
    bumpScale: 0.8,
  }));
const skinMat = (c) =>
  MAT["sk" + c] ||
  (MAT["sk" + c] = new THREE.MeshPhysicalMaterial({
    color: c,
    roughness: 0.5,
    sheen: 0.4,
    sheenColor: new THREE.Color("#ff8f70"),
    sheenRoughness: 0.6,
  }));
const camoMat = (cols) => {
  const k = "camo" + cols.join();
  if (MAT[k]) return MAT[k];
  const t = canvasTex(
    256,
    (x, s) => {
      x.fillStyle = cols[0];
      x.fillRect(0, 0, s, s);
      for (let c = 1; c < cols.length; c++) {
        x.fillStyle = cols[c];
        for (let i = 0; i < 22; i++) {
          const cx = Math.random() * s,
            cy = Math.random() * s;
          x.beginPath();
          for (let a = 0; a < 6.28; a += 0.5) {
            const r = 8 + Math.random() * 22,
              px = cx + Math.cos(a) * r,
              py = cy + Math.sin(a) * r * 0.7;
            a === 0 ? x.moveTo(px, py) : x.lineTo(px, py);
          }
          x.fill();
        }
      }
      grain(x, s, 25);
      for (let i = 0; i < s; i += 2) {
        x.fillStyle = "rgba(0,0,0,.06)";
        x.fillRect(0, i, s, 1);
      }
    },
    2,
  );
  return (MAT[k] = new THREE.MeshStandardMaterial({
    map: t,
    roughness: 0.95,
    bumpMap: T.fabric,
    bumpScale: 0.8,
  }));
};
const WHITE = new THREE.Color("#ffffff");
// ---------------- WIND ----------------
// One shared time uniform; vertices sway in proportion to their height above the mesh origin.
const WIND = { value: 0 };
function windy(material, amp) {
  material.onBeforeCompile = (sh) => {
    sh.uniforms.uWind = WIND;
    sh.vertexShader = ("uniform float uWind;\n" + sh.vertexShader).replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      vec4 wSeed = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
      #ifdef USE_INSTANCING
        wSeed = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
      #endif
      float wPh = uWind * 1.7 + wSeed.x * 0.31 + wSeed.z * 0.23;
      float wBend = max(transformed.y, 0.0) * ${amp.toFixed(3)};
      transformed.x += (sin(wPh) + 0.35 * sin(wPh * 2.7)) * wBend;
      transformed.z += cos(wPh * 0.8) * wBend * 0.6;`,
    );
  };
  material.customProgramCacheKey = () => "wind" + amp;
  return material;
}

// Photo-scanned PBR sets carry their normal/roughness maps in userData; canvas fallbacks use bump mapping
const texMat = (t, c = "#fff", rep = [1, 1], r = 0.9) => {
  const cl = (x) => {
    const tt = x.clone();
    tt.repeat.set(rep[0], rep[1]);
    tt.needsUpdate = true;
    return tt;
  };
  const m = new THREE.MeshStandardMaterial({ map: cl(t), color: c, roughness: r });
  if (t.userData.nor) {
    m.normalMap = cl(t.userData.nor);
    m.roughnessMap = cl(t.userData.rough);
    m.roughness = 1;
    m.color.lerp(WHITE, 0.55);
  } else {
    m.bumpMap = m.map;
    m.bumpScale = 1;
  }
  return m;
};
// Ground: blend the texture at two scales by low-frequency noise and add big light/dark patches,
// so the 80x tiling disappears and the ground reads like real terrain. One cheap pass, fine on LOW.
function groundify(material) {
  material.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
      float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float gNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + 1.0), f.x), f.y);
      }`,
      )
      .replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
        float gk = gNoise(vMapUv * 0.15) * 0.6 + gNoise(vMapUv * 0.6) * 0.4;
        vec4 sampledDiffuseColor = mix(texture2D(map, vMapUv), texture2D(map, vMapUv * 0.37 + vec2(0.31, 0.71)), smoothstep(0.35, 0.65, gk));
        float gPatch = gNoise(vMapUv * 0.035 + 3.7) * 0.7 + gNoise(vMapUv * 0.11) * 0.3;
        sampledDiffuseColor.rgb *= mix(vec3(0.66, 0.63, 0.6), vec3(1.15, 1.1, 1.03), gPatch);
        diffuseColor *= sampledDiffuseColor;
      #endif`,
      );
  };
  material.customProgramCacheKey = () => "ground";
  return material;
}
const pbrSimple = (t, extra = {}) =>
  new THREE.MeshStandardMaterial(
    Object.assign(
      { map: t, roughness: 0.85 },
      t.userData.nor
        ? { normalMap: t.userData.nor, roughnessMap: t.userData.rough, roughness: 1 }
        : { bumpMap: t },
      extra,
    ),
  );

// ---------------- HUMAN MODEL ----------------
function makeHuman(o) {
  const g = new THREE.Group(),
    H = { group: g };
  const U = o.camo ? camoMat(o.camo) : cloth(o.uniform),
    Pn = o.camo ? camoMat(o.camo) : cloth(o.pants || o.uniform),
    S = skinMat(o.skin),
    Gr = cloth(o.gear || "#3a3a30"),
    B = mat("#1b1a17", 0.75),
    Mk = cloth(o.maskCol || "#2a2a2a");
  const add = (par, ge, m, x, y, z, part, rx = 0, ry = 0, rz = 0) => {
    const me = new THREE.Mesh(ge, m);
    me.position.set(x, y, z);
    me.rotation.set(rx, ry, rz);
    me.castShadow = true;
    me.userData.part = part;
    par.add(me);
    return me;
  };
  const grp = (par, x, y, z) => {
    const q = new THREE.Group();
    q.position.set(x, y, z);
    par.add(q);
    return q;
  };
  const hips = (H.hips = grp(g, 0, 0.95, 0));
  add(
    hips,
    geo("pelvis", () => new THREE.BoxGeometry(0.34, 0.2, 0.22)),
    Pn,
    0,
    0,
    0,
    "body",
  );
  const torso = (H.torso = grp(hips, 0, 0.08, 0));
  add(
    torso,
    geo("chest", () => new THREE.CapsuleGeometry(0.17, 0.3, 6, 16)),
    U,
    0,
    0.27,
    0,
    "body",
  );
  add(
    torso,
    geo("shoulders", () => new THREE.CapsuleGeometry(0.09, 0.34, 4, 8)),
    U,
    0,
    0.5,
    0,
    "body",
    0,
    0,
    Math.PI / 2,
  );
  if (o.vest !== false) {
    add(
      torso,
      geo("vest", () => new THREE.BoxGeometry(0.4, 0.4, 0.3)),
      Gr,
      0,
      0.3,
      0,
      "body",
    );
    for (const px of [-0.12, 0, 0.12])
      add(
        torso,
        geo("pouch", () => new THREE.BoxGeometry(0.09, 0.12, 0.06)),
        Gr,
        px,
        0.2,
        0.17,
        "body",
      );
    add(
      torso,
      geo("belt", () => new THREE.BoxGeometry(0.38, 0.06, 0.26)),
      B,
      0,
      0,
      0,
      "body",
    );
    add(
      torso,
      geo("pack", () => new THREE.BoxGeometry(0.3, 0.32, 0.12)),
      Gr,
      0,
      0.32,
      -0.2,
      "body",
    );
  }
  add(
    torso,
    geo("neck", () => new THREE.CylinderGeometry(0.055, 0.06, 0.12, 10)),
    o.mask ? Mk : S,
    0,
    0.64,
    0,
    "head",
  );
  const head = (H.head = grp(torso, 0, 0.79, 0));
  add(
    head,
    geo("head", () => {
      const q = new THREE.SphereGeometry(0.115, 32, 24);
      q.scale(0.9, 1.08, 1);
      return q;
    }),
    o.mask ? Mk : S,
    0,
    0,
    0,
    "head",
  );
  for (const sx of [-0.1, 0.1])
    add(
      head,
      geo("ear", () => new THREE.SphereGeometry(0.025, 8, 6)),
      S,
      sx,
      0,
      0,
      "head",
    );
  if (o.mask)
    add(
      head,
      geo("eyeband", () => new THREE.BoxGeometry(0.16, 0.05, 0.05)),
      S,
      0,
      0.025,
      0.09,
      "head",
    );
  else {
    add(
      head,
      geo("nose", () => new THREE.BoxGeometry(0.03, 0.05, 0.04)),
      S,
      0,
      0,
      0.11,
      "head",
    );
    for (const sx of [-0.04, 0.04])
      add(
        head,
        geo("brow", () => new THREE.BoxGeometry(0.042, 0.009, 0.012)),
        mat("#1d1712", 1),
        sx,
        0.05,
        0.1,
        "head",
      );
    add(
      head,
      geo("mouth", () => new THREE.BoxGeometry(0.042, 0.007, 0.01)),
      mat("#5a2e26", 0.8),
      0,
      -0.047,
      0.1,
      "head",
    );
    add(
      head,
      geo("hair", () => new THREE.SphereGeometry(0.118, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.45)),
      mat(o.hair || "#1d1712", 1),
      0,
      0.01,
      -0.005,
      "head",
    );
    if (o.beard)
      add(
        head,
        geo(
          "beard",
          () =>
            new THREE.SphereGeometry(
              0.108,
              14,
              10,
              -Math.PI * 0.25,
              Math.PI * 1.5,
              Math.PI * 0.55,
              Math.PI * 0.35,
            ),
        ),
        mat("#1d1712", 1),
        0,
        -0.005,
        0.008,
        "head",
        0,
        Math.PI,
        0,
      );
  }
  for (const sx of [-0.037, 0.037])
    add(
      head,
      geo("eye", () => new THREE.SphereGeometry(0.013, 8, 6)),
      mat("#0d0d0d", 0.2),
      sx,
      0.025,
      0.098,
      "head",
    );
  if (o.helmet) {
    add(
      head,
      geo("helmet", () => new THREE.SphereGeometry(0.145, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55)),
      Gr,
      0,
      0.03,
      -0.005,
      "head",
    );
    add(
      head,
      geo("nvmount", () => new THREE.BoxGeometry(0.05, 0.04, 0.03)),
      B,
      0,
      0.1,
      0.13,
      "head",
    );
  }
  const arm = (side) => {
    const sh = grp(torso, side * 0.24, 0.5, 0);
    add(
      sh,
      geo("uarm", () => new THREE.CapsuleGeometry(0.06, 0.2, 4, 8)),
      U,
      0,
      -0.14,
      0,
      "limb",
    );
    const el = grp(sh, 0, -0.29, 0);
    add(
      el,
      geo("farm", () => new THREE.CapsuleGeometry(0.05, 0.18, 4, 8)),
      U,
      0,
      -0.13,
      0,
      "limb",
    );
    add(
      el,
      geo("hand", () => new THREE.SphereGeometry(0.048, 10, 8)),
      o.gloves ? B : S,
      0,
      -0.28,
      0,
      "limb",
    );
    return [sh, el];
  };
  [H.lArm, H.lElbow] = arm(1);
  [H.rArm, H.rElbow] = arm(-1);
  const leg = (side) => {
    const hp = grp(hips, side * 0.1, -0.06, 0);
    add(
      hp,
      geo("thigh", () => new THREE.CapsuleGeometry(0.08, 0.28, 4, 8)),
      Pn,
      0,
      -0.21,
      0,
      "limb",
    );
    const kn = grp(hp, 0, -0.43, 0);
    add(
      kn,
      geo("shin", () => new THREE.CapsuleGeometry(0.065, 0.28, 4, 8)),
      Pn,
      0,
      -0.2,
      0,
      "limb",
    );
    add(
      kn,
      geo("boot", () => new THREE.BoxGeometry(0.11, 0.1, 0.25)),
      B,
      0,
      -0.41,
      0.04,
      "limb",
    );
    return [hp, kn];
  };
  [H.lLeg, H.lKnee] = leg(1);
  [H.rLeg, H.rKnee] = leg(-1);
  if (o.rifle) {
    const r = (H.rifle = grp(torso, -0.05, 0.3, 0.24)),
      gm = mat("#1e1e1e", 0.45, 0.6),
      wd = mat(o.gunCol || "#4e3720", 0.7);
    add(
      r,
      geo("rbody", () => new THREE.BoxGeometry(0.05, 0.08, 0.5)),
      gm,
      0,
      0,
      0.05,
      "gun",
    );
    add(
      r,
      geo("rstock", () => new THREE.BoxGeometry(0.045, 0.1, 0.22)),
      wd,
      0,
      -0.02,
      -0.3,
      "gun",
    );
    add(
      r,
      geo("rguard", () => new THREE.BoxGeometry(0.055, 0.065, 0.2)),
      wd,
      0,
      -0.005,
      0.25,
      "gun",
    );
    add(
      r,
      geo("rbar", () => new THREE.CylinderGeometry(0.012, 0.012, 0.3, 6)),
      gm,
      0,
      0.01,
      0.43,
      "gun",
      Math.PI / 2,
    );
    add(
      r,
      geo("rmag", () => new THREE.BoxGeometry(0.035, 0.17, 0.06)),
      gm,
      0,
      -0.11,
      0.1,
      "gun",
      0.35,
    );
    H.muzzle = grp(r, 0, 0.01, 0.6);
    H.rArm.rotation.set(-0.45, 0, 0.5);
    H.rElbow.rotation.set(-1.25, 0, 0);
    H.lArm.rotation.set(-1.05, 0, -0.55);
    H.lElbow.rotation.set(-0.45, 0, 0);
  }
  return H;
}
function walkAnim(H, w, amt) {
  const s = Math.sin(w) * 0.6 * amt;
  H.lLeg.rotation.x = s;
  H.rLeg.rotation.x = -s;
  H.lKnee.rotation.x = Math.max(0, Math.sin(w + 1.2)) * 0.9 * amt;
  H.rKnee.rotation.x = Math.max(0, Math.sin(w + 1.2 + Math.PI)) * 0.9 * amt;
  H.hips.position.y = 0.95 - Math.abs(Math.cos(w)) * 0.03 * amt;
}

// ---------------- GAME STATE ----------------
const G = { state: "menu", diff: 1, missionIdx: 0 };
const P = { pos: new V3(), vel: new V3(), yaw: 0, pitch: 0 };
const keys = {},
  mouse = { left: false, right: false, dx: 0 };

// ---------------- LEVEL BUILDER ----------------
const TIMES = {
  dawn: {
    elev: 7,
    az: 115,
    sun: 0xffc896,
    int: 2.6,
    hemi: [0xbcd0f0, 0x6b5a40, 0.7],
    fog: 0xd8c4a8,
    fogD: 0.0058,
    exp: 0.62,
  },
  noon: {
    elev: 58,
    az: 200,
    sun: 0xfff3e0,
    int: 3.2,
    hemi: [0xcfe0ff, 0x7a6a50, 0.8],
    fog: 0xc7cfd6,
    fogD: 0.0048,
    exp: 0.55,
  },
  dusk: {
    elev: 4,
    az: 255,
    sun: 0xff9050,
    int: 2.2,
    hemi: [0x8c8fc0, 0x4a3a30, 0.55],
    fog: 0xa08276,
    fogD: 0.0072,
    exp: 0.7,
  },
  night: {
    night: true,
    sun: 0x8fa8ff,
    int: 0.4,
    hemi: [0x34426a, 0x101018, 0.8],
    fog: 0x05070c,
    fogD: 0.02,
    exp: 1.0,
  },
};

// Planar reflections (water, pools, rain puddles): a second camera mirrored under the plane renders the
// scene into a texture. Ripples, Fresnel, fog and a soft noisy edge are added here. HIGH and up only.
const MirrorShader = {
  uniforms: THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      color: { value: null },
      tDiffuse: { value: null },
      textureMatrix: { value: null },
      time: { value: 0 },
      ripple: { value: 0.01 },
      edge: { value: 0 },
      strength: { value: 0.9 },
    },
  ]),
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW; varying vec2 vL;
    #include <common>
    #include <fog_pars_vertex>
    void main() {
      vUv = textureMatrix * vec4(position, 1.0); vL = uv; vW = (modelMatrix * vec4(position, 1.0)).xyz;
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
  fragmentShader: `uniform vec3 color; uniform sampler2D tDiffuse; uniform float time, ripple, edge, strength;
    varying vec4 vUv; varying vec3 vW; varying vec2 vL;
    #include <common>
    #include <fog_pars_fragment>
    void main() {
      vec2 w = vec2(sin(vW.x * 0.9 + time * 1.3) + sin(vW.z * 1.7 - time * 1.1),
                    cos(vW.z * 0.8 + time) + sin(vW.x * 1.9 + vW.z * 0.6 + time * 0.7)) * ripple;
      vec4 p = vUv; p.xy += w * p.w;
      vec3 refl = texture2DProj(tDiffuse, p).rgb;
      vec3 V = normalize(cameraPosition - vW);
      float fr = 0.04 + 0.96 * pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0);
      vec3 col = mix(color, refl, clamp(strength * (0.3 + 0.7 * fr), 0.0, 1.0));
      float a = 1.0;
      if (edge > 0.0) {
        float n = sin(vW.x * 3.1) * sin(vW.z * 2.7) * 0.06 + sin(vW.x * 7.3 + vW.z * 5.9) * 0.03;
        // shallow water: looking down you see the (lit) ground through it, at grazing angles the mirror
        a = smoothstep(0.5, 0.5 - edge, length(vL - 0.5) + n) * mix(0.45, 1.0, fr);
      }
      gl_FragColor = vec4(col, a);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      #include <fog_fragment>
    }`,
};
let MIRROR_FRAME = 0,
  MIRRORING = false;
const MIRRORS = [];
// geometry lies in XY and is laid flat here; returns null on LOW so callers keep their plain material
function makeMirror(geometry, color, o = {}) {
  if (quality === "LOW") return null;
  const k = quality === "HIGH" ? 0.5 : 0.75,
    pr = renderer.getPixelRatio();
  const m = new Reflector(geometry, {
    color,
    textureWidth: Math.round(innerWidth * pr * k),
    textureHeight: Math.round(innerHeight * pr * k),
    clipBias: 0.003,
    multisample: 0,
    shader: MirrorShader,
  });
  const u = m.material.uniforms;
  u.time = WIND; // shared clock, already advanced every frame
  u.ripple.value = o.ripple ?? 0.01;
  u.edge.value = o.edge ?? 0;
  u.strength.value = o.strength ?? 0.9;
  m.material.fog = true;
  if (o.edge) Object.assign(m.material, { transparent: true, depthWrite: false });
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 1;
  // render the mirror view once per frame only (GTAO/DOF re-render the scene) and never inside another mirror
  const draw = m.onBeforeRender;
  m.onBeforeRender = function (...a) {
    if (MIRRORING || m.userData.f === MIRROR_FRAME) return;
    m.userData.f = MIRROR_FRAME;
    MIRRORING = true;
    draw.apply(this, a);
    MIRRORING = false;
  };
  MIRRORS.push(m);
  return m;
}
// harbour / lake water: a real mirror on HIGH+, the old dark glossy plane on LOW
function waterPlane(L, w, d, x, z, col) {
  const m = makeMirror(new THREE.PlaneGeometry(w, d), col, { ripple: 0.004, strength: 0.85 });
  if (m) {
    m.position.set(x, 0.08, z);
    return L.deco(m);
  }
  const p = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshStandardMaterial({
      color: col,
      roughness: 0.06,
      metalness: 0.7,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -16,
    }),
  );
  p.rotation.x = -Math.PI / 2;
  p.position.set(x, 0.08, z);
  return L.deco(p);
}
// Fake volumetric light: an open additive cone under a lamp, brightest at the bulb, soft at the rim
const CONE_MAT = new THREE.ShaderMaterial({
  uniforms: { col: { value: new THREE.Color(1, 0.8, 0.55) } },
  vertexShader: `varying float vY; varying vec3 vN, vV;
    void main() { vY = uv.y; vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `uniform vec3 col; varying float vY; varying vec3 vN, vV;
    void main() { float rim = pow(abs(dot(normalize(vN), normalize(vV))), 1.5);
      gl_FragColor = vec4(col * rim * vY * vY * 0.22, 1.0); }`,
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
});

// Weathering in world space: dirt splashed up the base, rain streaks running down, sun-bleached tops
function grime(m) {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader =
      "varying vec3 vGW;\n" +
      sh.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vGW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vGW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif`,
      );
    sh.fragmentShader = (
      "varying vec3 vGW;\n" +
      "float gh(float n){ return fract(sin(n) * 43758.5453); }\n" +
      sh.fragmentShader
    ).replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      float gu = vGW.x + vGW.z;
      float gCol = floor(gu * 3.0);
      float streak = smoothstep(0.62, 1.0, gh(gCol)) * (0.55 + 0.45 * sin(vGW.y * 0.9 + gh(gCol + 7.0) * 6.0));
      float gBase = 1.0 - smoothstep(0.0, 1.3, vGW.y);
      float gPatch = gh(floor(gu * 0.6) + floor(vGW.y * 0.5) * 13.0);
      diffuseColor.rgb *= (1.0 - 0.35 * gBase) * (1.0 - 0.2 * streak) * (0.92 + 0.12 * gPatch);`,
    );
  };
  m.customProgramCacheKey = () => "grime";
  return m;
}
function makeLevel(scene) {
  const L = {
    scene,
    solid: new THREE.Group(),
    colliders: [],
    enemies: [],
    interacts: {},
    updaters: [],
    towers: {},
    targets: {},
    spawns: [],
    inst: { win: [], sill: [], door: [], bag: [], tank: [], ac: [], leaf: [], step: [] },
  };
  scene.add(L.solid);
  const dummy = new THREE.Object3D();
  const pushInst = (list, x, y, z, ry, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    list.push(dummy.matrix.clone());
  };
  const mesh = (ge, m, x, y, z, ry = 0) => {
    const me = new THREE.Mesh(ge, m);
    me.position.set(x, y, z);
    me.rotation.y = ry;
    me.castShadow = me.receiveShadow = true;
    return me;
  };
  L.solidAdd = (me, collide = true) => {
    L.solid.add(me);
    if (collide) {
      me.updateMatrixWorld(true);
      L.colliders.push(new THREE.Box3().setFromObject(me));
    }
    return me;
  };
  L.deco = (me) => {
    scene.add(me);
    return me;
  };
  L.blocker = (x, z, w, h, d) => {
    const me = new THREE.Mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      mat("#000"),
    );
    me.scale.set(w, h, d);
    me.position.set(x, h / 2, z);
    me.visible = false;
    return L.solidAdd(me);
  };

  L.building = (x, z, w, d, h, o = {}) => {
    const col = o.col || pick(o.cols || ["#d2b88f", "#c9a97f", "#d9c7a3", "#bfa27b", "#cdb08a"]);
    // shared per (texture, colour, rounded tiling) so same-looking walls batch into one instanced draw
    const rx = Math.max(1, Math.round(w / 5)),
      ry = Math.max(1, Math.round(h / 5)),
      mk = `bld|${(o.tex || T.plaster).uuid}|${col}|${rx}|${ry}`,
      m = (MAT[mk] ||= grime(texMat(o.tex || T.plaster, col, [rx, ry])));
    // a share of intact buildings can be entered
    const enter = !o.ruin && !o.plain && w >= 6 && d >= 6 && h >= 3 && rnd() < (o.enter ?? 0.45);
    const hl = enter
      ? L.house(x, z, w, d, h, grime(texMat(o.tex || T.plaster, col, [0.2, 0.2])), pick([0, 2, 3]), m)
      : null;
    if (!enter) {
      const b = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        m,
        x,
        h / 2,
        z,
      );
      b.scale.set(w, h, d);
      b.userData.inst = true;
      L.solidAdd(b);
    }
    // trims: base plinth, a cornice under the parapet and a thin band at every floor line
    const trim = (MAT.trim ||= texMat(T.wall, "#a89b84", [3, 0.4]));
    const band = (y, hh, grow) => {
      const b = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        trim,
        x,
        y,
        z,
      );
      b.scale.set(w + grow, hh, d + grow);
      b.userData.inst = true;
      L.solidAdd(b, false);
    };
    if (!enter) band(0.3, 0.6, 0.14);
    band(h - 0.12, 0.24, 0.36);
    for (let f = 1; f < Math.floor(h / 3.1); f++) band(f * 3.1 + 0.05, 0.1, 0.16);
    // parapet
    const pm = m,
      pt = 0.25,
      ph = 0.45;
    for (const [px, pz, sw, sd] of [
      [0, d / 2 - pt / 2, w, pt],
      [0, -d / 2 + pt / 2, w, pt],
      [w / 2 - pt / 2, 0, pt, d],
      [-w / 2 + pt / 2, 0, pt, d],
    ]) {
      const p = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        pm,
        x + px,
        h + ph / 2,
        z + pz,
      );
      p.scale.set(sw, ph, sd);
      p.userData.inst = true;
      L.solidAdd(p, false);
    }
    if (o.ruin) {
      for (let i = 0; i < 4; i++) {
        const bw = R(1, w * 0.4),
          bh = R(0.5, 2.5);
        const p = mesh(
          geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
          m,
          x + R(-w / 2 + bw / 2, w / 2 - bw / 2),
          h + bh / 2,
          z + R(-d / 2 + 0.5, d / 2 - 0.5),
        );
        p.scale.set(bw, bh, R(0.3, 1));
        p.userData.inst = true;
        L.solidAdd(p, false);
      }
      for (let i = 0; i < 6; i++)
        L.rock(
          x + R(-w / 2 - 2, w / 2 + 2),
          z + (rnd() < 0.5 ? -1 : 1) * (d / 2 + R(0.5, 2)),
          R(0.3, 0.9),
          "#77736c",
        );
    }
    if (!o.ruin) {
      if (rnd() < 0.55)
        pushInst(L.inst.tank, x + R(-w / 2 + 1, w / 2 - 1), h + 0.6, z + R(-d / 2 + 1, d / 2 - 1), 0);
      for (let i = 0; i < 3; i++)
        if (rnd() < 0.5)
          pushInst(
            L.inst.ac,
            x + R(-w / 2 + 0.8, w / 2 - 0.8),
            h + 0.3,
            z + R(-d / 2 + 0.8, d / 2 - 0.8),
            R(0, 3),
          );
    }
    const floors = Math.max(1, Math.floor(h / 3.1)),
      doorFace = Math.floor(rnd() * 4),
      shutCol = rnd() < 0.5;
    if (!o.plain && !o.ruin && h > 4)
      for (const [qx, qz] of [
        [x + w / 2 + 0.08, z + d / 2 + 0.08],
        [x - w / 2 - 0.08, z - d / 2 - 0.08],
      ])
        if (rnd() < 0.6) pushInst(L.inst.pipeV, qx, h / 2, qz, 0, 1, h, 1);
    const faces = [
      [0, d / 2 + 0.04, 0, w],
      [0, -d / 2 - 0.04, Math.PI, w],
      [w / 2 + 0.04, 0, Math.PI / 2, d],
      [-w / 2 - 0.04, 0, -Math.PI / 2, d],
    ];
    faces.forEach(([fx, fz, ry, len], fi) => {
      const n = Math.max(1, Math.floor((len - 1) / 3.2)),
        doorI = Math.floor(n / 2);
      for (let i = 0; i < n; i++) {
        const u = -len / 2 + ((i + 0.5) * len) / n;
        const cs = Math.cos(ry),
          sn = Math.sin(ry);
        const px = x + fx + u * cs,
          pz = z + fz - u * sn;
        for (let f = 0; f < floors; f++) {
          if (f === 0 && hl) {
            // ground floor of an enterable house: real openings, so only the sill is added
            if (!hl[fi][i].door) pushInst(L.inst.sill, px, 1.0, pz, ry);
            continue;
          }
          if (f === 0 && fi === doorFace && i === doorI) {
            pushInst(L.inst.door, px, 1.1, pz, ry);
            continue;
          }
          if (rnd() < 0.15) continue;
          pushInst(L.inst.win, px, f * 3.1 + 1.7, pz, ry);
          pushInst(L.inst.sill, px, f * 3.1 + 1.05, pz, ry);
          if (o.plain) continue;
          // stone lintel over every window, painted wooden shutters on some
          pushInst(L.inst.lintel, px, f * 3.1 + 2.43, pz, ry);
          if (rnd() < 0.3) {
            const list = shutCol ? L.inst.shutG : L.inst.shutB,
              open = rnd() < 0.6 ? 0.78 : 0.28;
            for (const k of [-1, 1])
              pushInst(list, px + k * open * cs, f * 3.1 + 1.7, pz - k * open * sn, ry);
          }
        }
      }
    });
    if (!o.ruin && !o.plain) {
      L.dress(x, z, w, d, h);
      (L.blds ||= []).push([x, z, w, d, h]);
    }
    if (o.ruin && rnd() < 0.45)
      L.rubble(x + (rnd() < 0.5 ? -1 : 1) * (w / 2 + 1.2), z + R(-d / 3, d / 3), R(1.5, 2.6));
  };
  L.wall = (x, z, w, d, h = 3, c = "#a8a399") => {
    const me = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      // shared per rounded tiling so same-sized walls batch into one draw call
      (MAT[`wall|${c}|${Math.max(1, Math.round(Math.max(w, d) / 4))}|${Math.max(1, Math.round(h / 4))}`] ||=
        grime(
          texMat(T.wall, c, [Math.max(1, Math.round(Math.max(w, d) / 4)), Math.max(1, Math.round(h / 4))]),
        )),
      x,
      h / 2,
      z,
    );
    me.scale.set(w, h, d);
    me.userData.inst = true;
    return L.solidAdd(me);
  };
  L.crate = (x, z, s = 1.1, y = 0) => {
    const me = mesh(
      geo("crate", () => new THREE.BoxGeometry(1, 1, 1)),
      MAT.crate || (MAT.crate = pbrSimple(T.wood)),
      x,
      y + s / 2,
      z,
      R(-0.2, 0.2),
    );
    me.scale.setScalar(s);
    me.userData.inst = true;
    L.solidAdd(me);
    if (rnd() < 0.35 && !y) L.crate(x + R(-0.1, 0.1), z + R(-0.1, 0.1), s * 0.85, s);
  };
  L.barrel = (x, z) => {
    const me = mesh(
      geo("barrel", () => new THREE.CylinderGeometry(0.3, 0.3, 0.9, 16)),
      mat(pick(["#3f4a33", "#6a2a1f", "#2d4a6b", "#55524a"]), 0.5, 0.6),
      x,
      0.45,
      z,
    );
    me.userData.inst = true;
    L.solidAdd(me);
  };
  L.bags = (x, z, len, rot = 0) => {
    const w = rot ? 0.7 : len,
      d = rot ? len : 0.7;
    L.blocker(x, z, w, 0.95, d);
    for (let row = 0; row < 4; row++) {
      const n = Math.round(len / 0.55);
      for (let i = 0; i < n; i++) {
        const u = -len / 2 + ((i + 0.5 + (row % 2) * 0.5) * len) / n;
        if (u > len / 2) continue;
        pushInst(
          L.inst.bag,
          x + (rot ? 0 : u),
          0.12 + row * 0.22,
          z + (rot ? u : 0),
          (rot ? Math.PI / 2 : 0) + R(-0.15, 0.15),
          1,
          1,
          1,
          R(-0.05, 0.05),
          R(-0.05, 0.05),
        );
      }
    }
  };
  L.rock = (x, z, s = 1, c = "#8a7b66", collide = false, yOff = 0) => {
    const v = Math.floor(rnd() * 4);
    const rg = geo("rock" + v, () => {
      const q = new THREE.IcosahedronGeometry(1, 3),
        ps = q.attributes.position,
        o = v * 13.7;
      for (let i = 0; i < ps.count; i++) {
        _v.fromBufferAttribute(ps, i);
        const n =
          1 + fbm(_v.x * 1.3 + o, _v.z * 1.3 + _v.y * 0.7) * 0.45 + vnoise(_v.x * 4 + o, _v.y * 4) * 0.08;
        _v.multiplyScalar(n);
        _v.y = Math.max(_v.y, -0.35);
        ps.setXYZ(i, _v.x, _v.y, _v.z);
      }
      q.computeVertexNormals();
      return q;
    });
    const rm = MAT["rock" + c] || (MAT["rock" + c] = texMat(T.wall, c, [1.5, 1.5], 1));
    const me = mesh(rg, rm, x, s * 0.3 + yOff, z, R(0, 6));
    me.scale.set(s * R(0.8, 1.4), s * R(0.5, 0.9), s * R(0.8, 1.3));
    me.rotation.x = R(-0.3, 0.3);
    me.userData.inst = true;
    collide ? L.solidAdd(me) : L.deco(me);
  };
  L.truck = (x, z, rot = 0, c = "#3f3a30", noBlock = false) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    const body = mat(c, 0.75, 0.3),
      dark = mat("#141414", 0.9),
      glass = mat("#1a2026", 0.15, 0.6);
    const b = (w, h, d, px, py, pz, m) => {
      const me = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        m,
        px,
        py,
        pz,
      );
      me.scale.set(w, h, d);
      g.add(me);
    };
    b(2.3, 1.6, 2.0, 0, 1.4, 2.2, body);
    b(2.1, 0.7, 0.08, 0, 1.85, 3.21, glass);
    b(2.4, 0.4, 6.4, 0, 0.75, 0, dark);
    b(2.4, 0.9, 4.0, 0, 1.4, -1.1, body);
    b(2.2, 0.8, 3.8, 0, 1.6, -1.1, dark);
    for (const [wx, wz] of [
      [1.15, 2.2],
      [-1.15, 2.2],
      [1.15, -2.2],
      [-1.15, -2.2],
      [1.15, -0.9],
      [-1.15, -0.9],
    ]) {
      const wh = mesh(
        geo("wheel", () => new THREE.CylinderGeometry(0.48, 0.48, 0.35, 16)),
        dark,
        wx,
        0.48,
        wz,
      );
      wh.rotation.z = Math.PI / 2;
      g.add(wh);
    }
    L.deco(g);
    const s = Math.abs(Math.sin(rot)) > 0.5;
    if (!noBlock) L.blocker(x, z, s ? 6.4 : 2.5, 2.2, s ? 2.5 : 6.4);
    return g;
  };
  // civilian sedan: extruded side profile, glass greenhouse, B-pillar, lights, bumpers, hubcaps
  const profile = (pts, width) => {
    const sh = new THREE.Shape(pts.map(([a, b]) => new THREE.Vector2(a, b)));
    const q = new THREE.ExtrudeGeometry(sh, {
      depth: width,
      bevelEnabled: true,
      bevelSize: 0.04,
      bevelThickness: 0.04,
      bevelSegments: 2,
    });
    q.translate(0, 0, -width / 2);
    q.rotateY(-Math.PI / 2); // profile X becomes the car's length (+Z = front)
    return q;
  };
  L.car = (x, z, rot = 0) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    const col = pick(["#8c1f1a", "#d9d6cf", "#2d4f6e", "#c9b38a", "#3a3a3a", "#7a8a8c", "#b8a23a"]),
      body =
        MAT["car" + col] ||
        (MAT["car" + col] = new THREE.MeshPhysicalMaterial({
          color: col,
          roughness: 0.45,
          metalness: 0.4,
          clearcoat: 0.6,
          clearcoatRoughness: 0.35,
        })),
      glass = (MAT.carGlass ||= new THREE.MeshPhysicalMaterial({
        color: "#11161a",
        roughness: 0.05,
        metalness: 0.6,
      })),
      dark = mat("#121212", 0.9),
      chrome = mat("#9a9a96", 0.25, 0.9);
    const shell = new THREE.Mesh(
      geo("sedanBody", () =>
        profile(
          [
            [-2.2, 0.32],
            [2.2, 0.32],
            [2.26, 0.62],
            [2.12, 0.86],
            [0.95, 0.96],
            [0.25, 1.38],
            [-1.15, 1.4],
            [-1.85, 0.98],
            [-2.24, 0.92],
            [-2.27, 0.55],
          ],
          1.62,
        ),
      ),
      body,
    );
    const gh = new THREE.Mesh(
      geo("sedanGlass", () =>
        profile(
          [
            [0.9, 0.97],
            [0.27, 1.35],
            [-1.12, 1.37],
            [-1.8, 0.98],
          ],
          1.66,
        ),
      ),
      glass,
    );
    for (const me of [shell, gh]) {
      me.castShadow = me.receiveShadow = true;
      g.add(me);
    }
    const b = (w, h, d, px, py, pz, m) => {
      const me = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        m,
        px,
        py,
        pz,
      );
      me.scale.set(w, h, d);
      g.add(me);
    };
    b(1.76, 0.42, 0.08, 0, 1.16, -0.42, body); // B-pillar
    b(1.8, 0.16, 0.18, 0, 0.42, 2.3, chrome); // bumpers
    b(1.8, 0.16, 0.18, 0, 0.42, -2.32, chrome);
    for (const sx of [-0.62, 0.62]) {
      b(0.36, 0.12, 0.05, sx, 0.72, 2.27, lampMat("#fff2d0", 0.6));
      b(0.34, 0.12, 0.05, sx, 0.75, -2.3, lampMat("#c01810", 0.5));
    }
    b(0.6, 0.14, 0.04, 0, 0.62, 2.29, dark); // grille
    for (const [wx, wz] of [
      [0.82, 1.38],
      [-0.82, 1.38],
      [0.82, -1.38],
      [-0.82, -1.38],
    ]) {
      const wh = mesh(
        geo("cwheel", () => new THREE.CylinderGeometry(0.34, 0.34, 0.24, 18)),
        dark,
        wx,
        0.34,
        wz,
      );
      wh.rotation.z = Math.PI / 2;
      g.add(wh);
      const hub = mesh(
        geo("chub", () => new THREE.CylinderGeometry(0.2, 0.2, 0.26, 12)),
        chrome,
        wx,
        0.34,
        wz,
      );
      hub.rotation.z = Math.PI / 2;
      g.add(hub);
    }
    L.deco(g);
    const s = Math.abs(Math.sin(rot)) > 0.5;
    L.blocker(x, z, s ? 4.4 : 1.9, 1.5, s ? 1.9 : 4.4);
  };
  L.container = (x, z, rot = 0, c, y = 0) => {
    const s = Math.abs(Math.sin(rot)) > 0.5;
    const me = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      texMat(T.metal, c || pick(["#7a3b2a", "#2f5a6b", "#5d6b3a", "#8a6d2f"]), [3, 1], 0.6),
      x,
      1.3 + y,
      z,
    );
    me.scale.set(s ? 2.4 : 6, 2.6, s ? 6 : 2.4);
    L.solidAdd(me);
  };
  L.palm = (x, z) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const tm = (MAT.palmTrunk ||= texMat(T.wood, "#7a6446", [1, 2])), // one shared material so palms batch
      lm = MAT.frond;
    const h = R(6, 9),
      lean = R(-0.15, 0.15);
    let top = new V3();
    for (let i = 0; i < 6; i++) {
      const s = mesh(
        geo("ptrunk", () => new THREE.CylinderGeometry(0.17, 0.22, 1.6, 8)),
        tm,
        lean * i * i * 0.08,
        (i * h) / 6 + h / 12,
        0,
      );
      s.userData.inst = true;
      g.add(s);
      top.set(s.position.x, (i * h) / 6 + h / 6, 0);
    }
    for (let i = 0; i < 12; i++) {
      const f = new THREE.Mesh(
        geo("frond", () => {
          const q = new THREE.PlaneGeometry(1.7, 3.4, 2, 6);
          q.translate(0, 1.7, 0);
          const p = q.attributes.position;
          for (let k = 0; k < p.count; k++) {
            const yy = p.getY(k);
            p.setZ(k, -yy * yy * 0.09);
            p.setX(k, p.getX(k) * (1 - yy / 3.6));
          }
          q.computeVertexNormals();
          return q;
        }),
        lm,
      );
      f.position.copy(top);
      f.rotation.set(-1.1 + R(-0.35, 0.35), (i / 12) * Math.PI * 2 + R(-0.2, 0.2), 0, "YXZ");
      f.castShadow = true;
      f.userData.inst = true;
      g.add(f);
    }
    L.deco(g);
    L.blocker(x, z, 0.4, 3, 0.4);
  };
  L.deadTree = (x, z) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const tm = mat("#3e3529", 1);
    const t = mesh(
      geo("dtrunk", () => new THREE.CylinderGeometry(0.12, 0.25, 5, 7)),
      tm,
      0,
      2.5,
      0,
    );
    t.userData.inst = true;
    g.add(t);
    for (let i = 0; i < 5; i++) {
      const b = mesh(
        geo("dbranch", () => {
          const q = new THREE.CylinderGeometry(0.03, 0.08, 2.2, 5);
          q.translate(0, 1.1, 0);
          return q;
        }),
        tm,
        0,
        R(2.2, 4.5),
        0,
      );
      b.rotation.set(R(0.5, 1.1), R(0, 6.3), 0, "YXZ");
      b.userData.inst = true;
      g.add(b);
    }
    L.deco(g);
    L.blocker(x, z, 0.4, 3, 0.4);
  };
  L.lamp = (x, z, lightOn = true) => {
    const pole = mesh(
      geo("pole", () => new THREE.CylinderGeometry(0.07, 0.09, 5, 8)),
      mat("#2a2a2a", 0.6, 0.6),
      x,
      2.5,
      z,
    );
    L.solidAdd(pole);
    const head = mesh(
      geo("lhead", () => new THREE.BoxGeometry(0.5, 0.15, 0.3)),
      new THREE.MeshStandardMaterial({
        color: "#222",
        emissive: "#ffd9a0",
        emissiveIntensity: lightOn ? 3 : 0,
      }),
      x,
      5,
      z,
    );
    L.deco(head);
    if (lightOn) {
      const l = new THREE.PointLight(0xffc98a, 60, 30, 2);
      l.position.set(x, 4.8, z);
      scene.add(l);
      // light shaft under the bulb (open cone, uv.y = 1 at the top)
      if (quality !== "LOW")
        L.deco(
          mesh(
            geo("lcone", () => new THREE.CylinderGeometry(0.2, 2.6, 4.9, 20, 1, true)),
            CONE_MAT,
            x,
            2.5,
            z,
          ),
        ).castShadow = false;
    }
  };
  L.table = (x, z, id, label) => {
    const tm = mat("#5a4330", 0.8);
    const top = mesh(
      geo("ttop", () => new THREE.BoxGeometry(1.4, 0.06, 0.8)),
      tm,
      x,
      0.78,
      z,
    );
    L.solidAdd(top, false);
    for (const [lx, lz] of [
      [0.62, 0.34],
      [-0.62, 0.34],
      [0.62, -0.34],
      [-0.62, -0.34],
    ])
      L.deco(
        mesh(
          geo("tleg", () => new THREE.BoxGeometry(0.06, 0.78, 0.06)),
          tm,
          x + lx,
          0.39,
          z + lz,
        ),
      );
    const lap = mesh(
      geo("lbase", () => new THREE.BoxGeometry(0.4, 0.025, 0.28)),
      mat("#1c1c1c", 0.4, 0.5),
      x,
      0.825,
      z,
    );
    L.deco(lap);
    const scr = mesh(
      geo("lscr", () => new THREE.BoxGeometry(0.4, 0.27, 0.015)),
      new THREE.MeshStandardMaterial({ color: "#111", emissive: "#4fa3ff", emissiveIntensity: 1.6 }),
      x,
      0.96,
      z - 0.15,
    );
    scr.rotation.x = -0.25;
    L.deco(scr);
    L.blocker(x, z, 1.4, 0.8, 0.8);
    L.interacts[id] = { pos: new V3(x, 0, z), label, hold: 2.2, prog: 0, done: false, mesh: scr };
  };
  L.shed = (x, z) => {
    const m = texMat(T.metal, "#7a7468", [2, 1], 0.7);
    for (const [px, pz, w, d] of [
      [0, -2, 5, 0.2],
      [-2.5, 0, 0.2, 4],
      [2.5, 0, 0.2, 4],
    ]) {
      const me = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        m,
        x + px,
        1.4,
        z + pz,
      );
      me.scale.set(w, 2.8, d);
      L.solidAdd(me);
    }
    const roof = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      m,
      x,
      2.85,
      z,
    );
    roof.scale.set(5.4, 0.1, 4.4);
    L.solidAdd(roof, false);
  };
  L.tower = (x, z, id) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const m = mat("#9a9a96", 0.5, 0.8),
      H = 22;
    for (const [sx, sz] of [
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ]) {
      const leg = mesh(
        geo("tleg2", () => new THREE.CylinderGeometry(0.07, 0.1, H, 6)),
        m,
        sx * 0.9,
        H / 2,
        sz * 0.9,
      );
      leg.rotation.set(-sz * 0.045, 0, sx * 0.045);
      g.add(leg);
    }
    for (let y = 2; y < H; y += 2.5) {
      const s = 1.9 * (1 - (y / H) * 0.55);
      for (const [rz, ry] of [
        [0, 0],
        [0, Math.PI / 2],
      ]) {
        const br = mesh(
          geo("brace", () => new THREE.CylinderGeometry(0.035, 0.035, 1, 4)),
          m,
          0,
          y,
          0,
        );
        br.scale.y = s * 1.2;
        br.rotation.set(0, ry, Math.PI / 2 + 0.6);
        g.add(br);
      }
    }
    const dish = mesh(
      geo("dish", () => new THREE.SphereGeometry(1.8, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.32)),
      new THREE.MeshStandardMaterial({
        color: "#d8d8d2",
        roughness: 0.4,
        metalness: 0.4,
        side: THREE.DoubleSide,
      }),
      0,
      H,
      0.6,
    );
    dish.rotation.x = Math.PI / 2.4;
    g.add(dish);
    const blink = mesh(
      geo("blink", () => new THREE.SphereGeometry(0.15, 8, 6)),
      new THREE.MeshStandardMaterial({ color: "#f00", emissive: "#f00", emissiveIntensity: 4 }),
      0,
      H + 1.2,
      0,
    );
    g.add(blink);
    const box = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      mat("#4a4f45", 0.6, 0.4),
      0,
      0.7,
      1.3,
    );
    box.scale.set(0.8, 1.4, 0.4);
    g.add(box);
    L.deco(g);
    L.blocker(x, z, 2.2, 3, 2.2);
    L.towers[id] = g;
    L.interacts[id] = {
      pos: new V3(x, 0, z + 1.8),
      label: "plant C4 charge",
      hold: 3,
      prog: 0,
      done: false,
      onDone() {
        const c4 = mesh(
          geo("c4", () => new THREE.BoxGeometry(0.3, 0.2, 0.1)),
          new THREE.MeshStandardMaterial({ color: "#c9b48a", emissive: "#f00", emissiveIntensity: 0.6 }),
          0,
          1.2,
          1.0,
        );
        g.add(c4);
      },
    };
    L.updaters.push((dt) => (blink.visible = ((performance.now() / 600) | 0) % 2 === 0));
  };
  // parked / extraction helicopter: same model as the flyable gunship, rotor idling
  L.heli = (x, z) => {
    const h = makeHeliModel();
    h.g.position.set(x, 0, z);
    h.blur.material.opacity = 0.3;
    h.g.userData.blur = h.blur;
    const blob = contactShadow();
    blob.scale.set(FOOTPRINT.heli[0], 1, FOOTPRINT.heli[1]);
    blob.position.y = 0.03;
    h.g.add(blob);
    L.deco(h.g);
    L.blocker(x, z, 2.4, 3, 6);
    L.updaters.push((dt) => {
      h.rotorG.rotation.y += dt * 18;
      h.tailG.rotation.x += dt * 30;
      h.blink.visible = performance.now() % 1200 < 120;
    });
    return h.g;
  };
  // ---- generic solid box (ships, cranes, gantries) ----
  L.box = (x, y, z, w, h, d, m, collide = true) => {
    const b = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      m,
      x,
      y,
      z,
    );
    b.scale.set(w, h, d);
    b.userData.inst = true;
    return L.solidAdd(b, collide);
  };
  L.silo = (x, z, r, h, c = "#9a958a") => {
    L.solidAdd(
      mesh(
        geo(`silo${r}_${h}`, () => new THREE.CylinderGeometry(r, r, h, 24)),
        texMat(T.wall, c, [3, h / 4]),
        x,
        h / 2,
        z,
      ),
    );
    L.solidAdd(
      mesh(
        geo(`siloCap${r}`, () => new THREE.ConeGeometry(r * 1.05, r * 0.6, 24)),
        mat("#6d6a62", 0.6, 0.4),
        x,
        h + r * 0.3,
        z,
      ),
      false,
    );
  };
  // ---- forge press: glowing machine that takes a thermite charge ----
  L.machine = (x, z, id) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const body = mat("#5b5a52", 0.5, 0.7),
      hot = new THREE.MeshStandardMaterial({ color: "#331100", emissive: "#ff5a10", emissiveIntensity: 2.5 });
    const b = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      body,
      0,
      1.4,
      0,
    );
    b.scale.set(3.2, 2.8, 4);
    g.add(b);
    g.add(
      mesh(
        geo("mcyl", () => new THREE.CylinderGeometry(0.9, 0.9, 3.4, 16)),
        body,
        0,
        4.4,
        0,
      ),
    );
    const glow = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      hot,
      0,
      1.1,
      2.02,
    );
    glow.scale.set(2, 0.6, 0.05);
    g.add(glow);
    L.solidAdd(g);
    L.towers[id] = g;
    L.interacts[id] = {
      pos: new V3(x, 0, z + 3),
      label: "plant thermite charge",
      hold: 3,
      prog: 0,
      done: false,
      onDone() {
        const c = mesh(
          geo("c4", () => new THREE.BoxGeometry(0.3, 0.2, 0.1)),
          new THREE.MeshStandardMaterial({ color: "#c9b48a", emissive: "#f00", emissiveIntensity: 0.6 }),
          0,
          1.6,
          2.06,
        );
        g.add(c);
      },
    };
  };
  // ---- destructible targets: only explosions (grenades, shells, rockets) can kill them ----
  L.target = (id, g, r, hp, label) => (L.targets[id] = { id, g, r, hp, max: hp, alive: true, label });
  // anti-aircraft gun: tracks and shoots at the player's helicopter inside 140 m
  L.aagun = (x, z, id) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const dk = mat("#2f332b", 0.6, 0.5),
      steel = mat("#4a4d48", 0.4, 0.8);
    g.add(
      mesh(
        geo("aaBase", () => new THREE.CylinderGeometry(1.6, 1.9, 0.6, 16)),
        dk,
        0,
        0.3,
        0,
      ),
    );
    const turret = new THREE.Group();
    turret.position.y = 0.6;
    g.add(turret);
    turret.add(
      mesh(
        geo("aaBody", () => new RoundedBoxGeometry(1.6, 1.1, 1.8, 2, 0.12)),
        dk,
        0,
        0.6,
        0,
      ),
    );
    const pitch = new THREE.Group();
    pitch.position.set(0, 1.0, 0.2);
    pitch.rotation.x = -0.6;
    turret.add(pitch);
    for (const sx of [-0.35, 0.35])
      pitch.add(
        mesh(
          geo("aaBarrel", () =>
            new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8).rotateX(Math.PI / 2).translate(0, 0, 1.6),
          ),
          steel,
          sx,
          0,
          0,
        ),
      );
    L.solid.add(g); // in the solid group so bullets and rockets hit it
    L.bags(x, z + 3.6, 5, 0);
    L.bags(x, z - 3.6, 5, 0);
    L.bags(x + 3.6, z, 5, 1);
    L.blocker(x, z, 3, 2, 3);
    const t = L.target(id, g, 2, 260, "AA gun");
    let cd = R(0, 1);
    L.updaters.push((dt) => {
      if (!t.alive) return;
      const v = P.vehicle && P.vehicle.type === "heli" && P.vehicle.alive ? P.vehicle : null;
      if (v && v.pos.distanceTo(g.position) < 140) {
        const dx = v.pos.x - x,
          dz = v.pos.z - z,
          dh = Math.hypot(dx, dz);
        turret.rotation.y += angDiff(Math.atan2(dx, dz), turret.rotation.y) * Math.min(1, dt * 3);
        pitch.rotation.x = -Math.atan2(v.pos.y - 1.6, dh);
        if ((cd -= dt) <= 0) {
          cd = 0.9;
          const from = pitch.getWorldPosition(new V3()),
            burst = v.pos.clone().add(new V3(R(-4, 4), R(-3, 3), R(-4, 4)));
          tracer(from, burst);
          puff(burst, T.smoke, 2.2, 1.2, 0.2); // flak cloud
          SND.rifle(dh, from);
          if (rnd() < 0.55) {
            v.damage(8);
            G.shake = Math.max(G.shake, 0.3);
          }
        }
      } else turret.rotation.y += dt * 0.3; // idle radar sweep
    });
  };
  // armoured weapons truck: hidden until the convoy starts, then drives north up the highway
  L.convoyTruck = (id, x, z) => {
    const g = L.truck(x, z, Math.PI, "#4a4536", true);
    L.solid.add(g);
    g.visible = false;
    const t = L.target(id, g, 3, 200, "weapons truck");
    L.updaters.push((dt) => {
      if (!t.alive || !G.convoyGo || G.state !== "playing") return;
      g.visible = true;
      g.position.z -= 3.6 * dt;
      if (g.position.z < -150) {
        G.failReason = "A weapons truck escaped up Route 9. The Jackal's guns reached the coast.";
        endMission(false);
      }
    });
  };
  L.free = (cx, cz, half, m = 1.3) => {
    for (let i = 0; i < 120; i++) {
      const x = cx + R(-half, half),
        z = cz + R(-half, half);
      if (!L.colliders.some((b) => x > b.min.x - m && x < b.max.x + m && z > b.min.z - m && z < b.max.z + m))
        return { x, z };
    }
    return { x: cx, z: cz };
  };
  L.enemy = (x, z, group, rot, y = 0) => L.enemies.push({ x, z, group, rot, y });
  L.road = (x, z, w, d, t = T.dirt) => {
    const me = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      Object.assign(texMat(t, "#ffffff", [w / 6, d / 6], 1), {
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    );
    me.rotation.x = -Math.PI / 2;
    me.position.set(x, 0.02, z);
    me.receiveShadow = true;
    scene.add(me);
  };
  // ===================== CITY / INDUSTRIAL SET DRESSING =====================
  // Everything below is built from primitives + canvas textures; repeated parts go through L.inst
  // so a whole district costs a handful of draw calls.
  const B = (g, w, h, d, px, py, pz, m, ry = 0) => {
    const me = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      m,
      px,
      py,
      pz,
      ry,
    );
    me.scale.set(w, h, d);
    g.add(me);
    return me;
  };
  const C = (g, rt, rb, h, px, py, pz, m, seg = 16) => {
    const me = mesh(
      geo(`cyl${rt}_${rb}_${seg}`, () => new THREE.CylinderGeometry(rt, rb, 1, seg)),
      m,
      px,
      py,
      pz,
    );
    me.scale.y = h;
    g.add(me);
    return me;
  };
  // a beam between two points (scaffold poles, truss members, mast bracing), instanced
  const beam = (list, a, b, t = 0.08) => {
    const len = a.distanceTo(b);
    dummy.position.copy(a).add(b).multiplyScalar(0.5);
    dummy.quaternion.setFromUnitVectors(_up, _v.copy(b).sub(a).normalize());
    dummy.scale.set(t, len, t);
    dummy.updateMatrix();
    list.push(dummy.matrix.clone());
  };
  const _up = new V3(0, 1, 0);
  Object.assign(L.inst, {
    rub: [],
    balc: [],
    rail: [],
    dish: [],
    pole: [],
    steel: [],
    red: [],
    white: [],
    awn: [],
    lintel: [],
    shutG: [],
    shutB: [],
    pipeV: [],
  });
  const shopNames = [
    ["SAHEL TEA HOUSE", "#2f5d73"],
    ["AL-NOOR PHARMACY", "#2f6b45"],
    ["KHARZAN MOBILE", "#7a2f2f"],
    ["BAKERY · FRESH", "#8a5a1f"],
    ["GOLDEN TAILOR", "#5a3f73"],
    ["CITY HOTEL", "#2f3f73"],
  ];
  // shop sign: Latin name + a line of invented script glyphs (not a real language)
  const signMat = (i) =>
    (MAT["sign" + i] ||= new THREE.MeshStandardMaterial({
      roughness: 0.7,
      map: canvasTex(256, (x, s) => {
        const [name, bg] = shopNames[i];
        x.fillStyle = bg;
        x.fillRect(0, 0, s, s);
        x.strokeStyle = "#e8d9a8";
        x.lineWidth = 6;
        x.strokeRect(8, 8, s - 16, s - 16);
        x.fillStyle = "#f2e6c4";
        x.font = "bold 30px Oswald, sans-serif";
        x.textAlign = "center";
        x.fillText(name, s / 2, s * 0.72, s - 30);
        x.lineWidth = 5;
        x.lineCap = "round";
        for (let k = 0; k < 9; k++) {
          const gx = 30 + k * 22;
          x.beginPath();
          x.moveTo(gx, 95);
          x.quadraticCurveTo(gx + 8, 60 + (k % 3) * 8, gx + 16, 95);
          x.stroke();
          if (k % 2) x.fillRect(gx + 5, 52, 5, 5);
        }
        // sun-faded, dirty
        x.fillStyle = "rgba(60,40,20,.25)";
        for (let k = 0; k < 40; k++)
          x.fillRect(Math.random() * s, Math.random() * s, 3, 12 + Math.random() * 30);
      }),
    }));

  // ---- burning car wreck: charred shell, fire sprites, black smoke column, flickering light ----
  L.wreck = (x, z, rot = 0, burning = true) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    const char = (MAT.char ||= texMat(T.metal, "#2a2420", [2, 1], 0.95)),
      rust = (MAT.rust ||= texMat(T.metal, "#6a3a22", [2, 1], 0.9)),
      dark = mat("#0c0b0a", 1);
    B(g, 1.8, 0.55, 4.3, 0, 0.55, 0, rust).rotation.z = 0.04;
    B(g, 1.6, 0.08, 1.9, 0, 1.38, -0.2, char).rotation.x = 0.05; // caved roof
    for (const sx of [-0.78, 0.78]) {
      B(g, 0.07, 0.55, 0.07, sx, 1.1, 0.75, char).rotation.x = -0.35; // A-pillars, glass gone
      B(g, 0.07, 0.5, 0.07, sx, 1.1, -1.15, char).rotation.x = 0.3;
    }
    B(g, 1.5, 0.3, 1.2, 0, 0.95, 1.4, char).rotation.x = -0.25; // buckled bonnet
    for (const [wx, wz] of [
      [0.85, 1.35],
      [-0.85, 1.35],
      [0.85, -1.35],
      [-0.85, -1.35],
    ]) {
      const rim = C(g, 0.26, 0.26, 0.2, wx, 0.22, wz, dark, 10); // tyres burnt off, sitting on rims
      rim.rotation.z = Math.PI / 2;
    }
    g.rotation.z = R(-0.06, 0.06);
    L.deco(g);
    L.blocker(
      x,
      z,
      Math.abs(Math.sin(rot)) > 0.5 ? 4.3 : 1.9,
      1.4,
      Math.abs(Math.sin(rot)) > 0.5 ? 1.9 : 4.3,
    );
    L.rubble(x + R(-2, 2), z + R(-2, 2), 1.6, 10);
    if (!burning) return g;
    const flames = [];
    for (let i = 0; i < 5; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: T.fire, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      s.position.set(R(-0.6, 0.6), R(0.9, 1.4), R(-1.4, 1.4));
      g.add(s);
      flames.push(s);
    }
    const light = new THREE.PointLight(0xff7a2a, 60, 14, 2);
    light.position.set(0, 2, 0);
    g.add(light);
    const top = new V3(x, 2.2, z);
    let st = 0;
    L.updaters.push((dt) => {
      const t = performance.now() / 1000;
      flames.forEach((f, i) => f.scale.setScalar(0.9 + 0.5 * Math.sin(t * 9 + i * 2.1) + R(0, 0.25)));
      light.intensity = 45 + Math.sin(t * 13) * 12 + R(0, 15);
      if ((st -= dt) <= 0) {
        st = 0.16;
        puff(top.clone().add(_v.set(R(-0.5, 0.5), 0, R(-0.5, 0.5))), T.blackSmoke, R(1.4, 2.2), 4.5, 2.2);
      }
    });
    return g;
  };

  // ---- rubble: broken concrete chunks + a couple of rocks ----
  L.rubble = (x, z, r = 2.5, n = 18) => {
    for (let i = 0; i < n; i++) {
      const a = R(0, 6.28),
        d = Math.sqrt(rnd()) * r,
        s = R(0.15, 0.6) * (1 - d / (r * 1.4));
      pushInst(
        L.inst.rub,
        x + Math.cos(a) * d,
        s * 0.3,
        z + Math.sin(a) * d,
        R(0, 6),
        s * R(0.8, 1.6),
        s * R(0.4, 0.9),
        s,
        R(-0.5, 0.5),
        R(-0.5, 0.5),
      );
    }
    for (let i = 0; i < 2; i++) L.rock(x + R(-r, r) * 0.5, z + R(-r, r) * 0.5, R(0.3, 0.7), "#8d857a");
  };

  // ---- concrete jersey barrier ----
  L.barrier = (x, z, rot = 0) => {
    const g = geo("jersey", () => {
      const sh = new THREE.Shape();
      sh.moveTo(-0.3, 0);
      sh.lineTo(0.3, 0);
      sh.lineTo(0.12, 0.3);
      sh.lineTo(0.1, 0.85);
      sh.lineTo(-0.1, 0.85);
      sh.lineTo(-0.12, 0.3);
      sh.closePath();
      const q = new THREE.ExtrudeGeometry(sh, { depth: 3, bevelEnabled: false });
      q.translate(0, 0, -1.5);
      return q;
    });
    const me = mesh(g, (MAT.jersey ||= texMat(T.concrete, "#b9b4a8", [1, 1])), x, 0, z, rot);
    L.solidAdd(me);
  };

  // ---- facade dressing for town buildings: balconies, dishes, wall AC, shop signs, awnings ----
  L.dress = (x, z, w, d, h) => {
    const floors = Math.max(1, Math.floor(h / 3.1));
    const faces = [
      [0, d / 2, 0, w],
      [0, -d / 2, Math.PI, w],
      [w / 2, 0, Math.PI / 2, d],
      [-w / 2, 0, -Math.PI / 2, d],
    ];
    faces.forEach(([fx, fz, ry, len]) => {
      const cs = Math.cos(ry),
        sn = Math.sin(ry),
        at = (u, out) => [x + fx + u * cs + sn * out, z + fz - u * sn + cs * out];
      // balconies on upper floors
      for (let f = 1; f < floors; f++)
        if (rnd() < 0.35) {
          const u = R(-len / 2 + 1.5, len / 2 - 1.5),
            [bx, bz] = at(u, 0.55),
            [rx, rz] = at(u, 1.05);
          pushInst(L.inst.balc, bx, f * 3.1 + 0.05, bz, ry);
          pushInst(L.inst.rail, rx, f * 3.1 + 0.55, rz, ry);
        }
      // wall-mounted AC boxes
      if (floors > 1 && rnd() < 0.5) {
        const [ax, az] = at(R(-len / 2 + 0.8, len / 2 - 0.8), 0.4);
        pushInst(L.inst.ac, ax, R(1, floors - 1) * 3.1 + 0.6, az, ry, 0.8, 0.8, 0.8);
      }
      // ground floor shop: sign board + striped awning
      if (len > 5 && rnd() < 0.3) {
        const u = R(-len / 2 + 2, len / 2 - 2),
          [sx, sz] = at(u, 0.08),
          sign = mesh(
            geo("sign", () => new THREE.PlaneGeometry(2.4, 0.9)),
            signMat((rnd() * 6) | 0),
            sx,
            2.75,
            sz,
            ry,
          );
        L.solidAdd(sign, false);
        const [wx, wz] = at(u, 0.7);
        pushInst(L.inst.awn, wx, 2.2, wz, ry);
      }
    });
    if (rnd() < 0.45)
      pushInst(L.inst.dish, x + R(-w / 2 + 1, w / 2 - 1), h + 0.6, z + R(-d / 2 + 1, d / 2 - 1), R(0, 6));
  };

  // ---- militia banner: original emblem (a jackal head inside a broken ring), hangs and ripples ----
  L.banner = (x, y, z, ry, w = 3, h = 2) => {
    const m = (MAT.banner ||= (() => {
      const mm = new THREE.MeshStandardMaterial({
        side: THREE.DoubleSide,
        roughness: 0.95,
        map: canvasTex(256, (c, s) => {
          c.fillStyle = "#b8922c";
          c.fillRect(0, 0, s, s);
          c.fillStyle = "rgba(80,50,10,.25)";
          for (let k = 0; k < 30; k++) c.fillRect(0, Math.random() * s, s, 2);
          c.strokeStyle = "#141210";
          c.lineWidth = 12;
          c.beginPath();
          c.arc(s / 2, s / 2, 78, 0.3, Math.PI * 2 - 0.3);
          c.stroke();
          c.fillStyle = "#141210";
          c.beginPath(); // stylised jackal head: ears, snout
          c.moveTo(98, 92);
          c.lineTo(112, 150);
          c.lineTo(128, 178);
          c.lineTo(144, 150);
          c.lineTo(158, 92);
          c.lineTo(138, 118);
          c.lineTo(118, 118);
          c.closePath();
          c.fill();
        }),
      });
      // hanging cloth: the further below the rod, the more it sways
      mm.onBeforeCompile = (sh) => {
        sh.uniforms.uWind = WIND;
        sh.vertexShader = ("uniform float uWind;\n" + sh.vertexShader).replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          float hang = clamp(1.0 - uv.y, 0.0, 1.0);
          transformed.z += sin(uWind * 2.3 + position.x * 1.7 + position.y) * 0.18 * hang;`,
        );
      };
      mm.customProgramCacheKey = () => "banner";
      return mm;
    })());
    const me = mesh(
      geo("bannerG", () => new THREE.PlaneGeometry(1, 1, 12, 8)),
      m,
      x,
      y,
      z,
      ry,
    );
    me.scale.set(w, h, 1);
    L.deco(me);
  };

  // ---- power poles with sagging cables ----
  L.wires = (pts, hgt = 7) => {
    const wm = (MAT.wire ||= new THREE.LineBasicMaterial({ color: 0x111111 }));
    pts.forEach(([px, pz]) => {
      beam(L.inst.pole, new V3(px, 0, pz), new V3(px, hgt, pz), 0.22);
      beam(L.inst.pole, new V3(px - 0.8, hgt - 0.4, pz), new V3(px + 0.8, hgt - 0.4, pz), 0.12);
    });
    for (let i = 0; i < pts.length - 1; i++)
      for (const off of [-0.7, 0, 0.7]) {
        const a = new V3(pts[i][0] + off, hgt - 0.35, pts[i][1]),
          b = new V3(pts[i + 1][0] + off, hgt - 0.35, pts[i + 1][1]),
          line = [];
        for (let k = 0; k <= 12; k++) {
          const t = k / 12;
          line.push(
            a
              .clone()
              .lerp(b, t)
              .add(_v.set(0, -Math.sin(t * Math.PI) * 0.9, 0)),
          );
        }
        L.deco(new THREE.Line(new THREE.BufferGeometry().setFromPoints(line), wm));
      }
  };

  // ---- courtyard: patterned tiles, arcades with striped arches, bronze statue on a plinth ----
  const arcadeGeo = (len, hgt, n) =>
    geo(`arcade${len}_${hgt}_${n}`, () => {
      const sh = new THREE.Shape();
      sh.moveTo(-len / 2, 0);
      sh.lineTo(len / 2, 0);
      sh.lineTo(len / 2, hgt);
      sh.lineTo(-len / 2, hgt);
      sh.closePath();
      const bay = len / n,
        r = bay * 0.32;
      for (let i = 0; i < n; i++) {
        const cx = -len / 2 + bay * (i + 0.5),
          hole = new THREE.Path();
        hole.moveTo(cx - r, 0);
        hole.lineTo(cx - r, 2.6);
        hole.absarc(cx, 2.6, r, Math.PI, 0, true);
        hole.lineTo(cx + r, 0);
        hole.closePath();
        sh.holes.push(hole);
      }
      return new THREE.ExtrudeGeometry(sh, { depth: 0.7, bevelEnabled: false });
    });
  const ablaq = () =>
    (MAT.ablaq ||= new THREE.MeshStandardMaterial({
      roughness: 0.85,
      map: canvasTex(
        256,
        (c, s) => {
          for (let i = 0; i < 16; i++) {
            c.fillStyle = i % 2 ? "#b4563a" : "#e2d2b0"; // alternating red and cream courses
            c.fillRect(0, (i * s) / 16, s, s / 16);
          }
          c.fillStyle = "rgba(0,0,0,.08)";
          for (let k = 0; k < 400; k++) c.fillRect(Math.random() * s, Math.random() * s, 2, 2);
        },
        1,
      ),
    }));
  L.courtyard = (cx, cz, size = 26) => {
    const tile = (MAT.tile ||= new THREE.MeshStandardMaterial({
      roughness: 0.8,
      map: canvasTex(
        256,
        (c, s) => {
          c.fillStyle = "#cdb99a";
          c.fillRect(0, 0, s, s);
          c.strokeStyle = "#8a5a3a";
          c.lineWidth = 6;
          c.strokeRect(0, 0, s, s);
          c.beginPath(); // eight-point star motif
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2,
              rr = k % 2 ? 50 : 100;
            c.lineTo(s / 2 + Math.cos(a) * rr, s / 2 + Math.sin(a) * rr);
          }
          c.closePath();
          c.stroke();
          c.fillStyle = "rgba(60,40,20,.12)";
          for (let k = 0; k < 300; k++) c.fillRect(Math.random() * s, Math.random() * s, 3, 3);
        },
        size / 4,
      ),
      polygonOffset: true,
      polygonOffsetFactor: -3,
    }));
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(size, size), tile);
    fl.rotation.x = -Math.PI / 2;
    fl.position.set(cx, 0.03, cz);
    fl.receiveShadow = true;
    L.deco(fl);
    // arcades on three sides (the fourth stays open as the entrance)
    const hgt = 6.5;
    for (const [ox, oz, ry] of [
      [0, -size / 2, 0],
      [-size / 2, 0, Math.PI / 2],
      [size / 2, 0, -Math.PI / 2],
    ]) {
      const a = mesh(arcadeGeo(size, hgt, 6), ablaq(), cx + ox, 0, cz + oz, ry);
      a.translateZ(-0.35);
      L.solidAdd(a);
      // upper storey with windows and a cornice
      const up = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        (MAT.court2 ||= texMat(T.plaster, "#d8c6a2", [4, 1])),
        0,
        0,
        0,
      );
      up.position.copy(a.position).setY(hgt + 1.6);
      up.rotation.y = ry;
      up.scale.set(size, 3.2, 0.9);
      L.solidAdd(up, false);
      for (let i = 0; i < 6; i++) {
        const u = -size / 2 + (size / 6) * (i + 0.5);
        pushInst(
          L.inst.win,
          up.position.x + Math.cos(ry) * u + Math.sin(ry) * 0.5,
          hgt + 1.7,
          up.position.z - Math.sin(ry) * u + Math.cos(ry) * 0.5,
          ry,
        );
      }
    }
    // statue: stepped plinth, bronze figure with an outstretched arm (an invented "founder" figure)
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    const stone = (MAT.plinth ||= texMat(T.wall, "#b7ab95", [1, 1])),
      bronze = (MAT.bronze ||= new THREE.MeshStandardMaterial({
        color: "#3e4a3c",
        roughness: 0.45,
        metalness: 0.85,
      }));
    B(g, 4.2, 0.5, 4.2, 0, 0.25, 0, stone);
    B(g, 3.2, 0.5, 3.2, 0, 0.75, 0, stone);
    B(g, 2.2, 2.4, 2.2, 0, 2.2, 0, stone);
    B(g, 2.6, 0.3, 2.6, 0, 3.55, 0, stone);
    const fig = new THREE.Group();
    fig.position.y = 3.7;
    g.add(fig);
    const cap = (r, l, px, py, pz, rx = 0, rz = 0) => {
      const me = mesh(
        geo(`cap${r}_${l}`, () => new THREE.CapsuleGeometry(r, l, 4, 10)),
        bronze,
        px,
        py,
        pz,
      );
      me.rotation.set(rx, 0, rz);
      fig.add(me);
    };
    cap(0.32, 1.6, -0.25, 1.1, 0); // legs
    cap(0.32, 1.6, 0.3, 1.1, 0.15, -0.12);
    cap(0.62, 1.4, 0, 2.9, 0); // torso + coat
    cap(0.28, 0.3, 0, 4.15, 0); // head
    cap(0.2, 1.4, 1.1, 3.5, 0.2, 0, -1.25); // outstretched arm
    cap(0.2, 1.2, -0.75, 2.8, 0, 0, 0.25);
    fig.rotation.y = R(0, 6);
    fig.traverse((o) => (o.castShadow = true));
    L.deco(g);
    L.blocker(cx, cz, 4.2, 3.5, 4.2);
    // construction clutter around it
    L.crate(cx - 6, cz + 4);
    L.bags(cx + 5, cz + 5, 2.2, 0);
    const tarp = mesh(
      geo("tarp", () => new THREE.PlaneGeometry(2.6, 1.8)),
      mat("#2f5f8a", 0.9),
      cx - 4,
      0.05,
      cz - 5,
    );
    tarp.rotation.x = -Math.PI / 2;
    L.deco(tarp);
  };

  // ---- minaret-style tower, optionally wrapped in scaffolding ----
  L.minaret = (x, z, h = 22, scaffold = true) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const st = (MAT.minaret ||= texMat(T.plaster, "#e0d2b6", [2, 6]));
    C(g, 1.25, 1.4, h * 0.55, 0, h * 0.275, 0, st, 8);
    C(g, 1.0, 1.15, h * 0.35, 0, h * 0.55 + h * 0.175, 0, st, 8);
    C(g, 1.7, 1.5, 0.35, 0, h * 0.55, 0, ablaq(), 12); // balcony rings
    C(g, 1.5, 1.3, 0.3, 0, h * 0.9, 0, ablaq(), 12);
    C(g, 0.8, 0.8, 2.2, 0, h * 0.9 + 1.2, 0, st, 12);
    const dome = mesh(
      geo("minDome", () => new THREE.SphereGeometry(0.9, 16, 8, 0, 6.29, 0, Math.PI / 2)),
      st,
      0,
      h * 0.9 + 2.3,
      0,
    );
    g.add(dome);
    C(g, 0.03, 0.05, 1.5, 0, h * 0.9 + 3.6, 0, mat("#9a8a5a", 0.4, 0.8), 6); // spire
    L.solidAdd(g, false);
    L.blocker(x, z, 2.6, h, 2.6);
    if (!scaffold) return;
    const r = 2.1,
      lv = Math.floor((h * 0.8) / 2);
    for (const [sx, sz] of [
      [-r, -r],
      [r, -r],
      [r, r],
      [-r, r],
    ])
      beam(L.inst.pole, new V3(x + sx, 0, z + sz), new V3(x + sx, lv * 2 + 1, z + sz), 0.07);
    for (let i = 1; i <= lv; i++) {
      const y = i * 2;
      for (const [a, b] of [
        [
          [-r, -r],
          [r, -r],
        ],
        [
          [r, -r],
          [r, r],
        ],
        [
          [r, r],
          [-r, r],
        ],
        [
          [-r, r],
          [-r, -r],
        ],
      ]) {
        beam(L.inst.pole, new V3(x + a[0], y, z + a[1]), new V3(x + b[0], y, z + b[1]), 0.06);
        if (i % 2) beam(L.inst.pole, new V3(x + a[0], y - 2, z + a[1]), new V3(x + b[0], y, z + b[1]), 0.05); // diagonal brace
      }
    }
  };

  // ---- tower crane ----
  L.crane = (x, z, h = 30, ry = 0) => {
    const s = 0.9,
      top = new V3(x, h, z);
    for (let i = 0; i < Math.floor(h / 2); i++) {
      const y0 = i * 2,
        y1 = y0 + 2;
      for (const [a, b] of [
        [-s, -s],
        [s, -s],
        [s, s],
        [-s, s],
      ]) {
        beam(L.inst.steel, new V3(x + a, y0, z + b), new V3(x + a, y1, z + b), 0.12);
      }
      beam(L.inst.steel, new V3(x - s, y0, z - s), new V3(x + s, y1, z - s), 0.06);
      beam(L.inst.steel, new V3(x + s, y0, z + s), new V3(x - s, y1, z + s), 0.06);
      beam(L.inst.steel, new V3(x - s, y0, z + s), new V3(x - s, y1, z - s), 0.06);
      beam(L.inst.steel, new V3(x + s, y0, z - s), new V3(x + s, y1, z + s), 0.06);
    }
    const dir = new V3(Math.sin(ry), 0, Math.cos(ry)),
      jib = top.clone().addScaledVector(dir, 22),
      back = top.clone().addScaledVector(dir, -8);
    beam(L.inst.steel, back, jib, 0.7);
    beam(L.inst.steel, top.clone().setY(h + 4), jib.clone().setY(h + 0.3), 0.08); // tie bars
    beam(L.inst.steel, top.clone().setY(h + 4), back.clone().setY(h + 0.3), 0.08);
    beam(L.inst.steel, top.clone(), top.clone().setY(h + 4), 0.3);
    const g = new THREE.Group();
    B(g, 2.2, 1.6, 2.2, back.x, h - 0.4, back.z, mat("#5a5a58", 0.8)); // counterweight
    B(g, 1.8, 1.6, 1.8, top.x + dir.x * 1.5, h - 1, top.z + dir.z * 1.5, mat("#c9a227", 0.6, 0.3)); // cab
    const hook = jib.clone().addScaledVector(dir, -6);
    L.deco(g);
    L.deco(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([hook, hook.clone().setY(h * 0.45)]),
        (MAT.wire ||= new THREE.LineBasicMaterial({ color: 0x111111 })),
      ),
    );
    L.blocker(x, z, s * 2 + 0.3, h, s * 2 + 0.3);
  };

  // ---- radio mast: red/white lattice with a blinking aircraft warning light ----
  L.mast = (x, z, h = 40) => {
    const w0 = 1.6;
    const corner = (y, k) => {
      const w = w0 * (1 - (y / h) * 0.6),
        a = (k / 3) * Math.PI * 2;
      return new V3(x + Math.cos(a) * w, y, z + Math.sin(a) * w);
    };
    for (let i = 0; i < Math.floor(h / 2.5); i++) {
      const y0 = i * 2.5,
        y1 = y0 + 2.5,
        list = Math.floor(i / 2) % 2 ? L.inst.white : L.inst.red;
      for (let k = 0; k < 3; k++) {
        beam(list, corner(y0, k), corner(y1, k), 0.14);
        beam(list, corner(y0, k), corner(y1, (k + 1) % 3), 0.05);
      }
    }
    const lamp = mesh(
      geo("mlamp", () => new THREE.SphereGeometry(0.25, 8, 6)),
      new THREE.MeshBasicMaterial({ color: 0xff2010 }),
      x,
      h + 0.3,
      z,
    );
    L.deco(lamp);
    L.updaters.push(() => (lamp.visible = ((performance.now() / 700) | 0) % 2 === 0));
    L.blocker(x, z, 3, h, 3);
  };

  // ---- clock tower with a domed top ----
  L.clockTower = (x, z, h = 18) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const st = (MAT.ctower ||= texMat(T.wall, "#cbb38c", [1, 4]));
    B(g, 3.4, h, 3.4, 0, h / 2, 0, st);
    B(g, 4, 0.4, 4, 0, h * 0.7, 0, st);
    B(g, 3.8, 0.5, 3.8, 0, h + 0.25, 0, st);
    const face = (MAT.clock ||= new THREE.MeshStandardMaterial({
      roughness: 0.6,
      map: canvasTex(128, (c, s) => {
        c.fillStyle = "#efe6cf";
        c.beginPath();
        c.arc(64, 64, 60, 0, 7);
        c.fill();
        c.strokeStyle = "#2a2418";
        c.lineWidth = 5;
        c.stroke();
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2;
          c.fillStyle = "#2a2418";
          c.fillRect(64 + Math.cos(a) * 48 - 3, 64 + Math.sin(a) * 48 - 3, 6, 6);
        }
        c.lineWidth = 6;
        c.beginPath(); // stopped at the moment the shelling began
        c.moveTo(64, 64);
        c.lineTo(64, 26);
        c.moveTo(64, 64);
        c.lineTo(92, 74);
        c.stroke();
      }),
      transparent: true,
    }));
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2,
        f = mesh(
          geo("clockG", () => new THREE.CircleGeometry(1.2, 24)),
          face,
          Math.sin(a) * 1.72,
          h * 0.85,
          Math.cos(a) * 1.72,
          a,
        );
      g.add(f);
    }
    // open belfry: four corner posts, then a gold dome
    for (const [px, pz] of [
      [-1.4, -1.4],
      [1.4, -1.4],
      [1.4, 1.4],
      [-1.4, 1.4],
    ])
      B(g, 0.5, 3, 0.5, px, h + 2, pz, st);
    B(g, 3.8, 0.4, 3.8, 0, h + 3.7, 0, st);
    const dome = mesh(
      geo("cdome", () => new THREE.SphereGeometry(1.7, 20, 10, 0, 6.29, 0, Math.PI / 2)),
      mat("#b8913a", 0.35, 0.8),
      0,
      h + 3.9,
      0,
    );
    g.add(dome);
    L.solidAdd(g, false);
    L.blocker(x, z, 3.4, h, 3.4);
  };

  // ---- refinery / processing plant: steel frame tower, tanks, conveyor, big rusty pipe ----
  const rustPipe = () => (MAT.pipe ||= texMat(T.metal, "#8a6244", [6, 1], 0.7));
  L.pipe = (pts, r = 0.5) => {
    const curve = new THREE.CatmullRomCurve3(
      pts.map((p) => new V3(...p)),
      false,
      "catmullrom",
      0.05,
    );
    const me = new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 12, r, 12), rustPipe());
    me.castShadow = me.receiveShadow = true;
    L.deco(me);
    // supports wherever the pipe runs above head height
    for (let i = 0; i <= 8; i++) {
      const p = curve.getPoint(i / 8);
      if (p.y > 1.5) beam(L.inst.steel, new V3(p.x, 0, p.z), new V3(p.x, p.y - r, p.z), 0.18);
    }
  };
  L.refinery = (x, z) => {
    const fw = 8,
      levels = 5,
      lh = 4.5;
    // main frame: columns, floor beams, cross bracing
    for (let i = 0; i < levels; i++) {
      const y0 = i * lh,
        y1 = y0 + lh;
      for (const [a, b] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ])
        beam(
          L.inst.steel,
          new V3(x + (a * fw) / 2, y0, z + (b * fw) / 2),
          new V3(x + (a * fw) / 2, y1, z + (b * fw) / 2),
          0.35,
        );
      beam(L.inst.steel, new V3(x - fw / 2, y0, z - fw / 2), new V3(x + fw / 2, y1, z - fw / 2), 0.15);
      beam(L.inst.steel, new V3(x + fw / 2, y0, z + fw / 2), new V3(x - fw / 2, y1, z + fw / 2), 0.15);
      const deck = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        (MAT.grate ||= texMat(T.metal, "#4a4a46", [3, 3], 0.6)),
        x,
        y1,
        z,
      );
      deck.scale.set(fw + 0.6, 0.15, fw + 0.6);
      L.solidAdd(deck, false);
    }
    const g = new THREE.Group();
    const tankM = (MAT.ptank ||= texMat(T.metal, "#a8a49a", [2, 2], 0.5));
    C(g, 1.6, 1.6, 8, x + 1.8, levels * lh + 4, z - 1.5, tankM); // process vessels on the roof
    C(g, 1.1, 1.1, 6, x - 2.2, levels * lh + 3, z + 1.6, tankM);
    C(g, 0.6, 0.7, 14, x - 2.6, levels * lh + 7, z - 2.4, rustPipe()); // flare stack
    // the stack burns off gas: a flickering flame with smoke trailing away
    const flame = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: T.fire, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    flame.position.set(x - 2.6, levels * lh + 15.2, z - 2.4);
    L.deco(flame);
    L.updaters.push(() => flame.scale.set(2.2 + R(0, 0.6), 3.4 + R(0, 1.2), 1));
    L.smokeColumn(x - 2.6, z - 2.4, 4, levels * lh + 16.5);
    // plant sign: an invented company mark (red ring + flame)
    const signM = (MAT.plantSign ||= new THREE.MeshStandardMaterial({
      roughness: 0.6,
      map: canvasTex(256, (c, s) => {
        c.fillStyle = "#e7e1d2";
        c.fillRect(0, 0, s, s);
        c.strokeStyle = "#b02a20";
        c.lineWidth = 22;
        c.beginPath();
        c.arc(s / 2, s / 2, 92, 0, 7);
        c.stroke();
        c.fillStyle = "#b02a20";
        c.beginPath();
        c.moveTo(128, 60);
        c.quadraticCurveTo(175, 130, 128, 190);
        c.quadraticCurveTo(85, 130, 128, 60);
        c.fill();
      }),
    }));
    const sg = mesh(
      geo("psign", () => new THREE.PlaneGeometry(4, 4)),
      signM,
      x,
      levels * lh - 2,
      z + fw / 2 + 0.3,
    );
    g.add(sg);
    L.deco(g);
    // lower level is walled: a blocky pump house you can take cover behind
    L.building(x, z, fw - 1, fw - 1, 3.6, { cols: ["#7f7a70"], tex: T.metal, plain: true });
    // conveyor: inclined truss from the ground up to the third deck
    const c0 = new V3(x + 30, 0.5, z + 6),
      c1 = new V3(x + fw / 2, lh * 3, z + 1);
    // conveyor: two steel stringers with a dark rubber belt between them
    const side = _up.clone().cross(_v.copy(c1).sub(c0)).normalize().multiplyScalar(0.8);
    beam(L.inst.steel, c0.clone().add(side), c1.clone().add(side), 0.3);
    beam(L.inst.steel, c0.clone().sub(side), c1.clone().sub(side), 0.3);
    const belt = mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      mat("#1d1c1b", 0.95),
      0,
      0,
      0,
    );
    belt.position.copy(c0).add(c1).multiplyScalar(0.5);
    belt.lookAt(c1); // local +Z runs up the slope, X stays level
    belt.scale.set(1.4, 0.15, c0.distanceTo(c1));
    L.deco(belt);
    for (let i = 1; i < 6; i++) {
      const p = c0.clone().lerp(c1, i / 6);
      beam(L.inst.steel, new V3(p.x, 0, p.z), p, 0.25);
    }
    L.pipe(
      [
        [x - fw / 2 - 1, 1, z - 2],
        [x - fw / 2 - 1, 6, z - 2],
        [x - 14, 6, z - 2],
        [x - 22, 6, z + 6],
        [x - 22, 1.5, z + 12],
      ],
      0.7,
    );
    L.silo(x + 14, z - 10, 3.5, 9, "#b4aea0");
    L.container(x + 12, z + 10, 0);
    L.container(x + 12, z + 10, 0, undefined, 2.6);
    L.container(x - 12, z - 12, Math.PI / 2);
    for (let i = 0; i < 6; i++) L.barrel(x + 6 + R(-2, 2), z + 9 + R(-2, 2));
  };
  // a war burning somewhere else: tall black columns on the horizon
  L.smokeColumn = (x, z, size = 10, y = 0) => {
    const base = new V3(x, y, z);
    let t = 0;
    L.updaters.push((dt) => {
      if ((t -= dt) > 0) return;
      t = 0.45;
      puff(
        base.clone().add(_v.set(R(-2, 2), R(0, 3), R(-2, 2))),
        T.blackSmoke,
        size * R(0.7, 1.1),
        14,
        size * 0.35,
      );
    });
  };
  // ===================== ENTERABLE HOUSES =====================
  // Ground floor is hollow: extruded wall panels with a door notch and window holes, a furnished room,
  // and (single-storey houses) a staircase up to the roof through a stairwell gap.
  L.houses = [];
  const WT = 0.25; // wall thickness
  const wallPanel = (len, hgt, door, wins) =>
    geo(
      `wp${len.toFixed(2)}_${hgt.toFixed(2)}_${door == null ? "x" : door.toFixed(2)}_${wins.map((u) => u.toFixed(2)).join(",")}`,
      () => {
        const sh = new THREE.Shape();
        sh.moveTo(-len / 2, 0);
        if (door != null) {
          sh.lineTo(door - 0.6, 0);
          sh.lineTo(door - 0.6, 2.3);
          sh.lineTo(door + 0.6, 2.3);
          sh.lineTo(door + 0.6, 0);
        }
        sh.lineTo(len / 2, 0);
        sh.lineTo(len / 2, hgt);
        sh.lineTo(-len / 2, hgt);
        sh.closePath();
        for (const u of wins) {
          const hole = new THREE.Path();
          hole.moveTo(u - 0.5, 1.05);
          hole.lineTo(u + 0.5, 1.05);
          hole.lineTo(u + 0.5, 2.35);
          hole.lineTo(u - 0.5, 2.35);
          hole.closePath();
          sh.holes.push(hole);
        }
        const q = new THREE.ExtrudeGeometry(sh, { depth: WT, bevelEnabled: false });
        q.translate(0, 0, -WT / 2);
        return q;
      },
    );
  const box3 = (x0, y0, z0, x1, y1, z1) =>
    L.colliders.push(
      new THREE.Box3(
        new V3(Math.min(x0, x1), y0, Math.min(z0, z1)),
        new V3(Math.max(x0, x1), y1, Math.max(z0, z1)),
      ),
    );
  const rugMat = () =>
    (MAT.rug ||= new THREE.MeshStandardMaterial({
      roughness: 1,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      map: canvasTex(128, (c, s) => {
        c.fillStyle = "#7a2a22";
        c.fillRect(0, 0, s, s);
        c.strokeStyle = "#d9b77a";
        c.lineWidth = 6;
        c.strokeRect(8, 8, s - 16, s - 16);
        c.strokeStyle = "#2a3a5a";
        c.lineWidth = 4;
        c.strokeRect(20, 20, s - 40, s - 40);
        c.fillStyle = "#d9b77a";
        for (let i = 0; i < 4; i++) {
          c.beginPath();
          c.moveTo(s / 2, 30 + i * 18);
          c.lineTo(s / 2 + 18, 46 + i * 18);
          c.lineTo(s / 2, 62 + i * 18);
          c.lineTo(s / 2 - 18, 46 + i * 18);
          c.fill();
        }
      }),
    }));
  // returns { faces:[{u, door}] per face } so the window instancer can skip the openings
  L.house = (x, z, w, d, h, wallMat, doorFace, boxMat) => {
    const gh = h <= 4.3 ? h : 3.2,
      single = gh === h,
      hx = w / 2,
      hz = d / 2;
    const faces = [
      [0, hz - WT / 2, 0, w, w],
      [0, -hz + WT / 2, Math.PI, w, w],
      [hx - WT / 2, 0, Math.PI / 2, d, d - 2 * WT],
      [-hx + WT / 2, 0, -Math.PI / 2, d, d - 2 * WT],
    ];
    const layout = faces.map(([, , , len], fi) => {
      const n = Math.max(1, Math.floor((len - 1) / 3.2)),
        doorI = Math.floor(n / 2),
        list = [];
      for (let i = 0; i < n; i++)
        list.push({ u: -len / 2 + ((i + 0.5) * len) / n, door: fi === doorFace && i === doorI });
      return list;
    });
    faces.forEach(([fx, fz, ry, len, plen], fi) => {
      const door = layout[fi].find((o) => o.door),
        wins = layout[fi].filter((o) => !o.door && Math.abs(o.u) + 0.6 < plen / 2).map((o) => o.u);
      const me = mesh(wallPanel(plen, gh, door ? door.u : null, wins), wallMat, x + fx, 0, z + fz, ry);
      L.solidAdd(me, false);
      // colliders: one slab per wall, split around the door
      const cs = Math.cos(ry),
        sn = Math.sin(ry),
        seg = (u0, u1) => {
          const ax = x + fx + u0 * cs,
            az = z + fz - u0 * sn,
            bx = x + fx + u1 * cs,
            bz = z + fz - u1 * sn,
            ox = Math.abs(sn) * (WT / 2),
            oz = Math.abs(cs) * (WT / 2);
          box3(
            Math.min(ax, bx) - ox,
            0,
            Math.min(az, bz) - oz,
            Math.max(ax, bx) + ox,
            gh,
            Math.max(az, bz) + oz,
          );
        };
      if (door) {
        seg(-plen / 2, door.u - 0.6);
        seg(door.u + 0.6, plen / 2);
        // half-open wooden door leaf, hinged on the inside face and swung into the room
        pushInst(
          L.inst.leaf,
          x + fx + (door.u + 0.6) * cs - (sn * WT) / 2,
          1.1,
          z + fz - (door.u + 0.6) * sn - (cs * WT) / 2,
          ry - 1.25,
        );
      } else seg(-plen / 2, plen / 2);
    });
    // upper storeys stay solid above the ground-floor ceiling
    if (!single) {
      const up = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        boxMat,
        x,
        gh + (h - gh) / 2,
        z,
      );
      up.scale.set(w, h - gh, d);
      L.solidAdd(up);
    }
    // floor
    const fl = mesh(
      geo("hfloor", () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
      (MAT.hfloor ||= texMat(T.concrete, "#b9a88c", [2, 2])),
      x,
      0.03,
      z,
    );
    fl.scale.set(w - 2 * WT, 1, d - 2 * WT);
    L.deco(fl);
    // ---- staircase along the back wall (single storey only) ----
    const nSteps = Math.ceil(h / 0.3),
      run = 0.32,
      sLen = nSteps * run,
      x0 = x - hx + WT + 0.05,
      sz0 = z - hz + WT,
      sz1 = sz0 + 1.05,
      stairs = single && w - 2 * WT >= sLen + 1.2 && d >= 6;
    if (stairs) {
      const rise = h / nSteps;
      for (let i = 1; i <= nSteps; i++) {
        const a = x0 + (i - 1) * run,
          top = i * rise;
        pushInst(L.inst.step, a + run / 2, top / 2, (sz0 + sz1) / 2, 0, run, top, sz1 - sz0);
        box3(a, 0, sz0, a + run, top, sz1);
      }
    }
    // ---- roof slab (with a stairwell gap over the stairs) ----
    if (single) {
      const slab = (ax, az, bx, bz) => {
        if (bx - ax < 0.05 || bz - az < 0.05) return;
        const s = mesh(
          geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
          (MAT.roofSlab ||= texMat(T.concrete, "#9d968a", [2, 2])),
          (ax + bx) / 2,
          h - 0.1,
          (az + bz) / 2,
        );
        s.scale.set(bx - ax, 0.2, bz - az);
        L.solidAdd(s);
      };
      if (stairs) {
        slab(x - hx, sz1 + 0.05, x + hx, z + hz);
        slab(x0 + sLen + 0.5, z - hz, x + hx, sz1 + 0.05);
      } else slab(x - hx, z - hz, x + hx, z + hz);
    }
    // ---- furniture, kept to the front of the room so the stairs and door stay clear ----
    const fz0 = sz1 + 0.4, // front area starts here
      side = doorFace === 3 ? 1 : -1, // wall without the door (left or right)
      wallX = x + side * (hx - WT),
      wood = (MAT.furnWood ||= new THREE.MeshStandardMaterial({
        map: T.wood,
        color: "#8a6a48",
        roughness: 0.7,
      })),
      fabric = cloth(pick(["#6a4a3a", "#3f4f5f", "#5f5a3a", "#7a6a5a"]));
    const piece = (w_, h_, d_, px, py, pz, m, collide = false) => {
      const me = mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        m,
        px,
        py,
        pz,
      );
      me.scale.set(w_, h_, d_);
      L.solidAdd(me, collide);
      return me;
    };
    // table + chairs in the middle (the intel file goes on this table)
    const tx = x + R(-0.4, 0.4) - side * 0.6,
      tz = Math.max(fz0 + 0.9, z + R(-0.3, 0.6));
    piece(1.2, 0.05, 0.7, tx, 0.76, tz, wood);
    for (const [lx, lz] of [
      [-0.55, -0.3],
      [0.55, -0.3],
      [-0.55, 0.3],
      [0.55, 0.3],
    ])
      piece(0.05, 0.74, 0.05, tx + lx, 0.37, tz + lz, wood);
    box3(tx - 0.6, 0, tz - 0.35, tx + 0.6, 0.8, tz + 0.35);
    for (const cz of [-0.65, 0.65]) {
      piece(0.42, 0.05, 0.42, tx, 0.46, tz + cz, wood);
      piece(0.42, 0.5, 0.05, tx, 0.72, tz + cz * 1.3, wood);
      for (const lx of [-0.18, 0.18]) piece(0.04, 0.44, 0.04, tx + lx, 0.22, tz + cz, wood);
    }
    const rug = new THREE.Mesh(
      geo("rugG", () => new THREE.PlaneGeometry(2.2, 1.6).rotateX(-Math.PI / 2)),
      rugMat(),
    );
    rug.position.set(tx, 0.04, tz);
    L.deco(rug);
    // sofa or bed against the side wall
    const bz = Math.min(z + hz - WT - 1.1, Math.max(fz0 + 1.1, z + 0.4)),
      bx = wallX - side * 0.5;
    if (rnd() < 0.5) {
      piece(0.9, 0.35, 2.0, bx, 0.18, bz, wood, true);
      piece(0.86, 0.18, 1.94, bx, 0.44, bz, cloth("#d8d2c4"));
      piece(0.6, 0.12, 0.35, bx, 0.58, bz - 0.75, cloth("#efe9dc"));
      piece(0.88, 0.06, 1.2, bx, 0.55, bz + 0.3, fabric); // blanket
    } else {
      piece(0.85, 0.42, 1.9, bx, 0.21, bz, fabric, true);
      piece(0.25, 0.5, 1.9, wallX - side * 0.12, 0.6, bz, fabric);
      for (const e of [-0.95, 0.95]) piece(0.85, 0.3, 0.18, bx, 0.55, bz + e, fabric);
    }
    // cabinet with clutter on the opposite side, if the door is not there
    if (doorFace !== (side === 1 ? 3 : 2)) {
      const cx = x - side * (hx - WT - 0.25),
        cz = Math.min(z + hz - WT - 0.8, fz0 + 0.8);
      piece(0.45, 1.8, 1.2, cx, 0.9, cz, wood, true);
      for (let i = 0; i < 3; i++)
        piece(
          0.3,
          0.18,
          R(0.2, 0.35),
          cx,
          1.85 + i * 0.001,
          cz + R(-0.4, 0.4),
          mat(pick(["#7a3b2a", "#2f5a6b", "#c9b38a"]), 0.8),
        );
    }
    // a bare bulb hanging from the ceiling
    const bulb = mesh(
      geo("bulb", () => new THREE.SphereGeometry(0.06, 10, 8)),
      lampMat("#ffe2a8", 2.2),
      x,
      gh - 0.55,
      z + 0.4,
    );
    L.deco(bulb);
    L.deco(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new V3(x, gh - 0.2, z + 0.4),
          new V3(x, gh - 0.5, z + 0.4),
        ]),
        (MAT.wire ||= new THREE.LineBasicMaterial({ color: 0x111111 })),
      ),
    );
    L.houses.push({ x, z, w, d, h, stairs, sx0: x0, sz: sz0, table: new V3(tx, 0.82, tz) });
    return layout;
  };
  // ===================== SEA SET PIECES =====================
  const steelM = () => (MAT.platSteel ||= texMat(T.metal, "#5a5650", [3, 3], 0.6));
  // straight stair along -Z: bottom at (x, z0) at height y0, climbing to y1
  L.stairs = (x, z0, y0, y1, width = 1.6) => {
    const n = Math.ceil((y1 - y0) / 0.3),
      rise = (y1 - y0) / n,
      run = 0.32;
    for (let i = 1; i <= n; i++) {
      const za = z0 - (i - 1) * run,
        top = y0 + i * rise;
      pushInst(L.inst.step, x, (top - 0.4 + top) / 2 - 0.0, za - run / 2, 0, width, 0.4, run);
      L.colliders.push(new THREE.Box3(new V3(x - width / 2, -30, za - run), new V3(x + width / 2, top, za)));
    }
    for (const sx of [-1, 1])
      beam(
        L.inst.steel,
        new V3(x + (sx * width) / 2, y0 + 1, z0),
        new V3(x + (sx * width) / 2, y1 + 1, z0 - n * run),
        0.05,
      );
    return z0 - n * run;
  };
  // offshore platform: deck on four legs, derrick, accommodation block, helipad, flare boom
  L.platform = (cx, cz) => {
    const DY = 8,
      W = 36,
      D = 28;
    L.box(cx, DY - 0.3, cz, W, 0.6, D, steelM());
    for (const [lx, lz] of [
      [-14, -10],
      [14, -10],
      [-14, 10],
      [14, 10],
    ]) {
      const leg = mesh(
        geo("leg", () => new THREE.CylinderGeometry(1.4, 1.7, 34, 16)),
        (MAT.leg ||= texMat(T.metal, "#7a5a3a", [2, 8], 0.7)),
        cx + lx,
        DY - 17,
        cz + lz,
      );
      L.solidAdd(leg);
      for (let k = 0; k < 2; k++)
        beam(
          L.inst.steel,
          new V3(cx + lx, -12 + k * 9, cz + lz),
          new V3(cx - lx * 0.0 + lx * -1, -4 + k * 9, cz + lz),
          0.3,
        ); // cross bracing
    }
    // railings round the deck edge
    for (const [ax, az, bx, bz] of [
      [-W / 2, -D / 2, W / 2, -D / 2],
      [-W / 2, D / 2, -2, D / 2],
      [2, D / 2, W / 2, D / 2],
      [-W / 2, -D / 2, -W / 2, D / 2],
      [W / 2, -D / 2, W / 2, D / 2],
    ])
      beam(L.inst.steel, new V3(cx + ax, DY + 1, cz + az), new V3(cx + bx, DY + 1, cz + bz), 0.06);
    // accommodation block with a lit window strip
    L.box(cx - 10, DY + 2.5, cz - 7, 12, 5, 9, (MAT.accom ||= texMat(T.metal, "#d8d2c4", [3, 2], 0.6)));
    L.box(cx - 10, DY + 3.4, cz - 2.45, 11, 0.6, 0.1, lampMat("#ffe0a0", 0.9), false);
    // helipad on the roof of the block
    const pad = new THREE.Mesh(
      new THREE.CircleGeometry(4.2, 32).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({
        roughness: 0.8,
        map: canvasTex(256, (c, s) => {
          c.fillStyle = "#3a3e3a";
          c.fillRect(0, 0, s, s);
          c.strokeStyle = "#e8c440";
          c.lineWidth = 10;
          c.beginPath();
          c.arc(s / 2, s / 2, s * 0.42, 0, 7);
          c.stroke();
          c.fillStyle = "#f2f2ea";
          c.font = "bold 150px Oswald, sans-serif";
          c.textAlign = "center";
          c.fillText("H", s / 2, s * 0.7);
        }),
      }),
    );
    pad.position.set(cx - 10, DY + 5.03, cz - 7);
    L.deco(pad);
    // derrick: tapering lattice tower with a crown block
    const dx = cx + 9,
      dz = cz - 6;
    for (let i = 0; i < 11; i++) {
      const y0 = DY + i * 2.6,
        y1 = y0 + 2.6,
        w0 = 3 - i * 0.22,
        w1 = 3 - (i + 1) * 0.22;
      for (const [a, b] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]) {
        beam(L.inst.steel, new V3(dx + a * w0, y0, dz + b * w0), new V3(dx + a * w1, y1, dz + b * w1), 0.16);
      }
      beam(L.inst.steel, new V3(dx - w0, y0, dz - w0), new V3(dx + w1, y1, dz - w1), 0.07);
      beam(L.inst.steel, new V3(dx + w0, y0, dz + w0), new V3(dx - w1, y1, dz + w1), 0.07);
    }
    L.box(dx, DY + 29, dz, 1.6, 1.2, 1.6, steelM(), false);
    L.box(dx, DY + 0.6, dz, 6.5, 1.2, 6.5, steelM());
    // flare boom off the north side
    beam(L.inst.steel, new V3(cx - 16, DY, cz - 14), new V3(cx - 26, DY + 14, cz - 30), 0.6);
    const flame = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: T.fire, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    flame.position.set(cx - 26.5, DY + 15.5, cz - 31);
    L.deco(flame);
    L.updaters.push(() => flame.scale.set(3 + R(0, 1), 5 + R(0, 2), 1));
    L.smokeColumn(cx - 26.5, cz - 31, 4, DY + 17);
    // deck clutter: containers, crates, pipes
    L.container(cx + 4, cz + 6, 0, "#2f5a6b", DY);
    L.container(cx - 4, cz + 9, Math.PI / 2, "#8a6d2f", DY);
    L.container(cx + 12, cz + 8, Math.PI / 2, undefined, DY);
    for (const [x, z] of [
      [cx - 2, cz - 3],
      [cx + 3, cz - 9],
      [cx - 15, cz + 6],
      [cx + 15, cz - 1],
    ])
      L.crate(x, z, 1.1, DY);
    L.pipe(
      [
        [cx - 3, DY + 0.6, cz - 12],
        [cx + 6, DY + 0.6, cz - 12],
        [cx + 7, DY + 3, cz - 10],
      ],
      0.35,
    );
    // pontoon dock on the south side and the stair up to the deck
    // the stair must top out exactly at the deck edge, so its foot is placed from the step count
    const sz0 = cz + D / 2 + Math.ceil((DY - 0.4) / 0.3) * 0.32;
    L.box(cx, 0.15, sz0 + 2.5, 16, 0.5, 5, (MAT.pontoon ||= texMat(T.wood, "#6a5a48", [4, 1])));
    L.stairs(cx, sz0, 0.4, DY, 1.8);
    for (const sx of [-6, 6]) L.box(cx + sx, -1, sz0 + 5, 0.5, 3, 0.5, steelM()); // mooring posts
    return DY;
  };
  // enemy gunboat: circles a point, guns at the player in range; can drop depth charges on a shallow sub
  L.gunboat = (id, cx, cz, rad, speed, phase = 0, depthCharges = false) => {
    const m = makeBoatModel(true),
      g = m.g;
    L.solid.add(g);
    const t = L.target(id, g, 3.2, 320, "gunboat");
    let a = phase,
      cd = R(1, 2),
      dc = 4;
    // searchlights only at night (a fixed light count per level keeps shaders from recompiling)
    const searchlight = L.night ? new THREE.SpotLight(0xfff2d0, 300, 90, 0.18, 0.5, 1.2) : null;
    if (searchlight) {
      searchlight.position.set(0, 2.6, 0.5);
      searchlight.target.position.set(0, -4, 25);
      g.add(searchlight, searchlight.target);
    }
    L.updaters.push((dt) => {
      if (!t.alive) {
        g.position.y = Math.max(-3, g.position.y - dt * 0.3); // sinking
        if (searchlight) searchlight.intensity = 0;
        return;
      }
      a += (speed / rad) * dt * (G.alarm ? 1.5 : 1);
      g.position.set(
        cx + Math.cos(a) * rad,
        waveH(cx + Math.cos(a) * rad, cz + Math.sin(a) * rad) - 0.25,
        cz + Math.sin(a) * rad,
      );
      g.rotation.y = -a + (speed > 0 ? Math.PI : 0);
      g.rotation.z = Math.sin(WIND.value * 1.3 + phase) * 0.05;
      if (G.state !== "playing") return;
      const tp = aimTarget(),
        dist = g.position.distanceTo(tp),
        deepSub = P.vehicle && P.vehicle.type === "sub" && P.vehicle.pos.y < -4;
      if (!deepSub && dist < 75 && (cd -= dt) <= 0) {
        cd = R(0.9, 1.6) / G.diff;
        const muz = m.muzzle.getWorldPosition(new V3());
        m.gun.lookAt(tp);
        const hit = Math.random() < 0.38 - dist * 0.003;
        tracer(muz, tp.clone().add(_v.set(R(-1, 1), R(-0.5, 0.5), R(-1, 1)).multiplyScalar(hit ? 0.2 : 2)));
        SND.rifle(dist, muz);
        if (hit) damagePlayer(R(4, 8) * G.diff, g.position);
      }
      // depth charges: roll one off the stern when a sub is close and not deep enough
      const v = P.vehicle;
      if (
        depthCharges &&
        v &&
        v.type === "sub" &&
        (dc -= dt) <= 0 &&
        d2D(g.position, v.pos) < 28 &&
        v.pos.y > -13
      ) {
        dc = 3.5;
        const drop = g.position.clone();
        SND.beep();
        setTimeout(() => {
          if (G.state !== "playing") return;
          const at = new V3(drop.x + R(-3, 3), Math.max(v.pos.y, -14), drop.z + R(-3, 3));
          explode(at, false);
          puff(at.clone().setY(1), T.smoke, 7, 2.5, 4);
          G.shake = Math.max(G.shake, 0.8);
          if (P.vehicle === v && v.pos.distanceTo(at) < 9) v.hurt(22 * (1 - v.pos.distanceTo(at) / 9) + 6);
        }, 1800);
      }
    });
    return t;
  };
  // naval mine on a chain: drifts gently, detonates when a hull comes close
  L.mine = (x, y, z) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const shell = new THREE.Mesh(
      geo("mineG", () => new THREE.SphereGeometry(0.9, 16, 12)),
      mat("#2a2c2a", 0.5, 0.7),
    );
    g.add(shell);
    for (let i = 0; i < 8; i++) {
      const sp = new THREE.Mesh(
        geo("spike", () => new THREE.CylinderGeometry(0.06, 0.1, 0.5, 6)),
        mat("#3a3a36", 0.5, 0.7),
      );
      const a = (i / 8) * Math.PI * 2,
        e = i % 2 ? 0.5 : -0.4;
      sp.position.set(Math.cos(a) * Math.cos(e) * 1.0, Math.sin(e) * 1.0, Math.sin(a) * Math.cos(e) * 1.0);
      sp.lookAt(0, 0, 0);
      sp.rotateX(Math.PI / 2);
      g.add(sp);
    }
    L.deco(g);
    L.deco(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new V3(x, y - 0.9, z), new V3(x, -24, z)]),
        (MAT.wire ||= new THREE.LineBasicMaterial({ color: 0x111111 })),
      ),
    );
    let live = true;
    L.updaters.push(() => {
      if (!live) return;
      g.position.y = y + Math.sin(WIND.value * 0.8 + x) * 0.3;
      const v = P.vehicle;
      if (v && (v.type === "sub" || v.type === "boat") && v.pos.distanceTo(g.position) < 3.6) {
        live = false;
        L.scene.remove(g);
        explode(g.position.clone(), false);
        v.hurt(45);
        G.shake = 1;
        notice("MINE!");
      }
    });
  };
  // kelp forest: tall swaying ribbons on the seabed
  L.kelp = (cx, cz, n = 40, spread = 20) => {
    const m = (MAT.kelp ||= windy(
      new THREE.MeshStandardMaterial({ color: "#2f5a2a", roughness: 0.9, side: THREE.DoubleSide }),
      0.5,
    ));
    for (let i = 0; i < n; i++) {
      const h = R(6, 14),
        me = new THREE.Mesh(
          geo("kelpG", () => new THREE.PlaneGeometry(0.5, 1, 1, 8).translate(0, 0.5, 0)),
          m,
        );
      me.scale.set(1, h, 1);
      me.position.set(cx + R(-spread, spread), -24, cz + R(-spread, spread));
      me.rotation.y = R(0, 6);
      L.deco(me);
    }
  };
  // sunken freighter on its side
  L.shipwreck = (x, z, rot = 0) => {
    const g = new THREE.Group();
    g.position.set(x, -20, z);
    g.rotation.set(0.1, rot, 0.9);
    const rust = (MAT.wreckRust ||= texMat(T.metal, "#5a3a26", [6, 2], 0.95));
    const B2 = (w, h, d, px, py, pz) => {
      const me = new THREE.Mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        rust,
      );
      me.scale.set(w, h, d);
      me.position.set(px, py, pz);
      g.add(me);
    };
    B2(8, 6, 40, 0, 0, 0);
    B2(6, 5, 8, 0, 5, -12);
    B2(1, 8, 1, 0, 9, 4);
    L.deco(g);
  };
  // concrete submarine pen cut into a rocky island; open to the south
  L.subpen = (cx, cz) => {
    const conc = (MAT.penConc ||= grime(texMat(T.concrete, "#8d8a82", [4, 3]))),
      wall = (x, y, z, w, h, d) => L.box(x, y, z, w, h, d, conc);
    wall(cx - 15, -7, cz - 10, 4, 34, 60); // side walls from the seabed up
    wall(cx + 15, -7, cz - 10, 4, 34, 60);
    wall(cx, -7, cz - 41, 34, 34, 4); // back wall
    wall(cx, 11, cz - 10, 34, 2.5, 60); // roof
    // walkways along both walls, with crates and lamps
    for (const sx of [-1, 1]) {
      L.box(cx + sx * 11.5, 0.8, cz - 12, 3, 0.4, 50, conc);
      for (let i = 0; i < 3; i++) L.crate(cx + sx * 11.5, cz - 30 + i * 14, 1, 1);
      const lamp = new THREE.PointLight(0xffa040, 120, 30, 2);
      lamp.position.set(cx + sx * 11, 8, cz - 12);
      L.deco(lamp);
      L.box(cx + sx * 12.9, 8, cz - 12, 0.2, 0.3, 1.2, lampMat("#ffb060", 2), false);
    }
    // the island: giant rocks piled around the pen
    for (let i = 0; i < 26; i++) {
      const a = R(0, Math.PI * 2),
        r = R(22, 46);
      if (Math.sin(a) > 0.55) continue; // keep the mouth (south) clear
      const sc = R(8, 15);
      L.rock(cx + Math.cos(a) * r, cz - 10 + Math.sin(a) * r * 1.1, sc, "#5e5a52", true, -sc * 0.8); // sunk deep so no gap shows underwater
    }
    // warning stencil over the mouth
    const sign = mesh(
      geo("penSign", () => new THREE.PlaneGeometry(10, 1.6)),
      stencil("PEN 2 · RESTRICTED", 512, 96, "rgba(230,200,60,.9)"),
      cx,
      9,
      cz + 20.1,
    );
    L.deco(sign);
  };
  // the target: a diesel-electric attack submarine moored in the pen
  L.kraken = (id, x, z) => {
    const g = new THREE.Group();
    g.position.set(x, -1.6, z);
    const hull = (MAT.krakenHull ||= new THREE.MeshStandardMaterial({
      color: "#1c2024",
      roughness: 0.55,
      metalness: 0.4,
    }));
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(3.2, 30, 8, 24).rotateX(Math.PI / 2), hull);
    g.add(body);
    const sail = new THREE.Mesh(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      hull,
    );
    sail.scale.set(2.2, 4.5, 7);
    sail.position.set(0, 4.5, 4);
    g.add(sail);
    for (const sx of [-1, 1]) {
      const pl = new THREE.Mesh(
        geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
        hull,
      );
      pl.scale.set(3.5, 0.2, 1.4);
      pl.position.set(sx * 2.4, 5.5, 4.5);
      g.add(pl);
    }
    decalPlane(
      g,
      stencil("S-41 KRAKEN", 512, 96, "rgba(200,200,190,.8)"),
      4,
      0.8,
      3.22,
      1.2,
      8,
      0,
      Math.PI / 2,
    );
    g.traverse((o) => (o.castShadow = true));
    L.solid.add(g);
    L.updaters.push(() => (g.position.y = -1.6 + waveH(x, z) * 0.3));
    return L.target(id, g, 16, 900, "submarine Kraken");
  };
  // ---- Act IV props ----
  // market stall: four posts, a counter with produce crates and a striped cloth awning
  const PRODUCE = ["#c8502a", "#d8a02a", "#6a9a3a", "#a83a3a", "#e0c070", "#7a4a2a"];
  L.stall = (x, z, ry = 0) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = ry;
    const wood = (MAT.stallWood ||= texMat(T.wood, "#7a5a3a", [1, 1])),
      cc = pick(["#a8322a", "#2a6a8a", "#c08a2a", "#3a7a4a", "#8a3a6a", "#d0c8b0"]),
      cloth = (MAT["stallCloth" + cc] ||= mat(cc, 0.95));
    for (const [px, pz] of [
      [-1.4, -1],
      [1.4, -1],
      [-1.4, 1],
      [1.4, 1],
    ])
      g.add(
        mesh(
          geo("stallPost", () => new THREE.CylinderGeometry(0.05, 0.05, 2.5, 6)),
          wood,
          px,
          1.25,
          pz,
        ),
      );
    g.add(
      mesh(
        geo("stallTop", () => new THREE.BoxGeometry(3, 0.08, 1.4)),
        wood,
        0,
        0.9,
        -0.2,
      ),
    );
    g.add(
      mesh(
        geo("stallFront", () => new THREE.BoxGeometry(3, 0.85, 0.06)),
        wood,
        0,
        0.45,
        0.48,
      ),
    );
    const aw = mesh(
      geo("awning", () => new THREE.BoxGeometry(3.3, 0.04, 2.6)),
      cloth,
      0,
      2.45,
      0.15,
    );
    aw.rotation.x = 0.42;
    g.add(aw);
    let k;
    for (let i = 0; i < 4; i++)
      g.add(
        mesh(
          geo("produce", () => new THREE.BoxGeometry(0.55, 0.22, 0.4)),
          (MAT["produce" + (k = pick(PRODUCE))] ||= mat(k, 0.9)),
          -1.05 + i * 0.7,
          1.05,
          -0.2,
          R(-0.2, 0.2),
        ),
      );
    g.traverse((m) => m.isMesh && (m.userData.inst = true));
    L.solid.add(g);
    g.updateMatrixWorld(true);
    L.colliders.push(new THREE.Box3().setFromObject(g).expandByScalar(-0.3));
    return g;
  };
  // militia weapons cache: crates, ammo cans and a rifle rack under a tarp; plant C4 and it goes up
  L.cache = (id, x, z) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = R(0, 6.3);
    const wood = (MAT.crate ||= pbrSimple(T.wood)),
      can = mat("#3d4a2c", 0.6, 0.5),
      tarp = mat("#4a5a3a", 0.95);
    for (const [cx, cy, cz, sc] of [
      [-0.7, 0.45, 0, 0.9],
      [0.35, 0.45, 0.1, 0.9],
      [-0.2, 1.25, 0.05, 0.7],
      [1.2, 0.35, -0.5, 0.7],
    ]) {
      const c = mesh(
        geo("crate", () => new THREE.BoxGeometry(1, 1, 1)),
        wood,
        cx,
        cy,
        cz,
        R(-0.3, 0.3),
      );
      c.scale.setScalar(sc);
      g.add(c);
    }
    for (let i = 0; i < 5; i++)
      g.add(
        mesh(
          geo("ammoCan", () => new THREE.BoxGeometry(0.3, 0.2, 0.16)),
          can,
          -1.3 + i * 0.32,
          0.1,
          0.75,
          R(-0.2, 0.2),
        ),
      );
    const t = mesh(
      geo("cacheTarp", () => new THREE.BoxGeometry(2.6, 0.04, 1.8)),
      tarp,
      -0.1,
      1.68,
      0.05,
    );
    t.rotation.z = 0.12;
    g.add(t);
    const c4 = mesh(
      geo("c4", () => new THREE.BoxGeometry(0.3, 0.2, 0.1)),
      new THREE.MeshStandardMaterial({ color: "#222", emissive: "#f33", emissiveIntensity: 0 }),
      0.35,
      0.95,
      0.56,
    );
    g.add(c4);
    L.solid.add(g);
    g.updateMatrixWorld(true);
    L.colliders.push(new THREE.Box3().setFromObject(g).expandByScalar(-0.2));
    L.interacts[id] = {
      pos: new V3(x, 0, z),
      label: "plant C4 on the weapons cache",
      hold: 2.5,
      prog: 0,
      done: false,
      onDone() {
        c4.material.emissiveIntensity = 4;
        notice("C4 PLANTED — 3 SECONDS");
        SND.beep();
        setTimeout(() => {
          if (G.state !== "playing") return;
          explode(g.position.clone().setY(1), false, true);
          setTimeout(() => G.state === "playing" && explode(g.position.clone().setY(2.5), false, true), 250);
          const burnt = mat("#1d1b18", 0.95);
          g.traverse((m) => m.isMesh && (m.material = burnt));
          G.shake = 0.8;
          notice("WEAPONS CACHE DESTROYED");
        }, 3000);
      },
    };
  };
  // fuel tank on a concrete pad — a destroyable target
  L.fuelTank = (id, x, z) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.add(
      mesh(
        geo("ftPad", () => new THREE.BoxGeometry(8, 0.3, 8)),
        texMat(T.concrete, "#8a8780", [2, 2]),
        0,
        0.15,
        0,
      ),
    );
    g.add(
      mesh(
        geo("ftBody", () => new THREE.CylinderGeometry(3, 3, 6, 24)),
        texMat(T.metal, "#c9c4b8", [3, 2]),
        0,
        3.3,
        0,
      ),
    );
    g.add(
      mesh(
        geo("ftCap", () => new THREE.SphereGeometry(3, 24, 8, 0, 6.3, 0, 0.6)),
        mat("#b8b2a6", 0.5, 0.6),
        0,
        5.6,
        0,
      ),
    );
    g.add(
      mesh(
        geo("ftBand", () => new THREE.CylinderGeometry(3.03, 3.03, 0.5, 24)),
        mat("#b03a2a", 0.7),
        0,
        4.6,
        0,
      ),
    );
    L.solid.add(g);
    g.updateMatrixWorld(true);
    L.colliders.push(new THREE.Box3().setFromObject(g));
    L.target(id, g, 3.2, 260, "fuel tank");
  };
  // business jet that starts taxiing down the runway when G.jetGo is set; it escapes at z < -130
  L.jet = (id, x, z) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const white = mat("#e8e6e0", 0.35, 0.3),
      dark = mat("#1c2026", 0.25, 0.5),
      stripe = mat("#2a3a5a", 0.4, 0.3);
    const body = mesh(
      geo("jetBody", () => new THREE.CapsuleGeometry(1.25, 13, 6, 16).rotateX(Math.PI / 2)),
      white,
      0,
      2.3,
      0,
    );
    g.add(body);
    g.add(
      mesh(
        geo("jetStripe", () => new THREE.BoxGeometry(2.56, 0.25, 12)),
        stripe,
        0,
        2.1,
        0.5,
      ),
    );
    g.add(
      mesh(
        geo("jetCockpit", () => new THREE.BoxGeometry(1.6, 0.5, 1.2)),
        dark,
        0,
        2.95,
        -6.4,
      ),
    );
    const wing = mesh(
      geo("jetWing", () => new THREE.BoxGeometry(17, 0.22, 3)),
      white,
      0,
      1.7,
      0.6,
    );
    g.add(wing);
    g.add(
      mesh(
        geo("jetTailF", () => new THREE.BoxGeometry(0.25, 3.4, 2.4)),
        stripe,
        0,
        4.2,
        7.2,
      ),
    );
    g.add(
      mesh(
        geo("jetTailH", () => new THREE.BoxGeometry(6, 0.18, 1.6)),
        white,
        0,
        5.8,
        7.6,
      ),
    );
    for (const sx of [-1.9, 1.9])
      g.add(
        mesh(
          geo("jetEng", () => new THREE.CylinderGeometry(0.6, 0.55, 2.8, 14).rotateX(Math.PI / 2)),
          dark,
          sx,
          2.8,
          5,
        ),
      );
    for (const [wx, wz] of [
      [0, -5],
      [-1.6, 1],
      [1.6, 1],
    ])
      g.add(
        mesh(
          geo("jetWheel", () => new THREE.CylinderGeometry(0.4, 0.4, 0.3, 12).rotateZ(Math.PI / 2)),
          dark,
          wx,
          0.4,
          wz,
        ),
      );
    L.solid.add(g);
    const t = L.target(id, g, 5, 420, "private jet");
    let v = 0;
    L.updaters.push((dt) => {
      if (!t.alive || !G.jetGo || G.state !== "playing") return;
      v = Math.min(4.5, v + dt * 0.5);
      g.position.z -= v * dt;
      if (g.position.z < -130) {
        G.failReason =
          "The jet lifted off over the dunes. Whoever was aboard is now beyond Ironclad's reach.";
        endMission(false);
      }
    });
  };
  L.bannerOn = (n) => {
    const tall = (L.blds || []).filter((b) => b[4] >= 5 && b[2] > 4);
    for (let i = 0; i < n && tall.length; i++) {
      const [x, z, w, d, h] = tall.splice((rnd() * tall.length) | 0, 1)[0];
      L.banner(x, h - 1.4, z + d / 2 + 0.12, 0, Math.min(3, w * 0.4), 2);
    }
  };
  // Procedural instancing: every static prop flagged userData.inst that shares a geometry + material
  // with others becomes one InstancedMesh (palms alone drop from ~18 draw calls per tree to 2 per map).
  L.autoInstance = () => {
    scene.updateMatrixWorld(true);
    const groups = new Map();
    scene.traverse((o) => {
      if (!o.isMesh || !o.userData.inst || o.isInstancedMesh) return;
      const k = o.geometry.uuid + "|" + o.material.uuid;
      (groups.get(k) || groups.set(k, []).get(k)).push(o);
    });
    let saved = 0;
    for (const list of groups.values()) {
      if (list.length < 3) continue;
      const im = new THREE.InstancedMesh(list[0].geometry, list[0].material, list.length);
      let solid = false;
      list.forEach((o, i) => {
        im.setMatrixAt(i, o.matrixWorld);
        for (let p = o.parent; p; p = p.parent) if (p === L.solid) solid = true;
        o.parent.remove(o);
      });
      im.castShadow = list[0].castShadow;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      (solid ? L.solid : scene).add(im); // inside L.solid it still stops bullets and blocks line of sight
      saved += list.length - 1;
    }
    L.instSaved = saved;
  };
  L.finish = () => {
    L.autoInstance();
    const winMat = new THREE.MeshStandardMaterial({ color: "#16191c", roughness: 0.15, metalness: 0.7 }),
      sillMat = mat("#b5ab98", 0.9),
      doorMat = new THREE.MeshStandardMaterial({ map: T.wood, color: "#6a5038", roughness: 0.85 }),
      bagMat = new THREE.MeshStandardMaterial({ map: T.bag, bumpMap: T.bag, roughness: 1 });
    const inst = (g, m, list, shadow = true) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(g, m, list.length);
      list.forEach((mm, i) => im.setMatrixAt(i, mm));
      im.castShadow = shadow;
      im.receiveShadow = true;
      scene.add(im);
    };
    // after dark some rooms are lit: warm emissive panes (HDR, so bloom picks them up)
    const litK = { night: 0.3, dusk: 0.18 }[L.time] || 0,
      lit = new Set(L.inst.win.filter(() => R(0, 1) < litK));
    inst(
      geo("win", () => new THREE.BoxGeometry(1.0, 1.3, 0.12)),
      winMat,
      L.inst.win.filter((w) => !lit.has(w)),
      false,
    );
    inst(
      geo("win", () => new THREE.BoxGeometry(1.0, 1.3, 0.12)),
      (MAT.litWin ||= new THREE.MeshStandardMaterial({
        color: "#2a2116",
        roughness: 0.3,
        emissive: "#ffb066",
        emissiveIntensity: 2.2,
      })),
      [...lit],
      false,
    );
    inst(
      geo("sill", () => new THREE.BoxGeometry(1.25, 0.1, 0.3)),
      sillMat,
      L.inst.sill,
      false,
    );
    inst(
      geo("door", () => new THREE.BoxGeometry(1.2, 2.2, 0.14)),
      doorMat,
      L.inst.door,
      false,
    );
    inst(
      geo("wtank", () => new THREE.CylinderGeometry(0.6, 0.6, 1.2, 20)),
      mat("#c9c6bd", 0.45, 0.6),
      L.inst.tank,
    );
    inst(
      geo("acunit", () => new RoundedBoxGeometry(0.9, 0.6, 0.7, 2, 0.05)),
      mat("#a8a8a2", 0.5, 0.5),
      L.inst.ac,
    );
    inst(
      geo("bag", () => {
        const q = new THREE.CapsuleGeometry(0.11, 0.3, 3, 8);
        q.rotateZ(Math.PI / 2);
        q.scale(1, 0.95, 1.4);
        return q;
      }),
      bagMat,
      L.inst.bag,
    );
    const concreteM = (MAT.rubble ||= texMat(T.concrete, "#a39d92", [1, 1]));
    inst(
      geo("rubG", () => new THREE.DodecahedronGeometry(0.5, 0)),
      concreteM,
      L.inst.rub,
    );
    inst(
      geo("balcG", () => new THREE.BoxGeometry(2.2, 0.15, 1.1)),
      concreteM,
      L.inst.balc,
    );
    const railM = (MAT.railM ||= new THREE.MeshStandardMaterial({
      color: "#2b2b2a",
      roughness: 0.6,
      metalness: 0.6,
      side: THREE.DoubleSide,
      alphaTest: 0.5,
      map: canvasTex(128, (c, s) => {
        c.fillStyle = "#fff";
        c.fillRect(0, 0, s, 10);
        c.fillRect(0, s - 8, s, 8);
        for (let i = 0; i < 9; i++) c.fillRect(i * 16 + 4, 0, 5, s);
      }),
    }));
    railM.map.repeat.set(2, 1);
    inst(
      geo("railG", () => new THREE.PlaneGeometry(2.2, 1.0)),
      railM,
      L.inst.rail,
      false,
    );
    inst(
      geo("dishG", () => {
        const q = new THREE.SphereGeometry(0.55, 14, 6, 0, Math.PI * 2, 0, 0.7);
        q.rotateX(-1.1);
        return q;
      }),
      (MAT.dish ||= new THREE.MeshStandardMaterial({
        color: "#d9d6cf",
        roughness: 0.5,
        metalness: 0.3,
        side: THREE.DoubleSide,
      })),
      L.inst.dish,
    );
    inst(
      geo("awnG", () => {
        const q = new THREE.BoxGeometry(2.6, 0.05, 1.3);
        q.rotateX(-0.35); // slopes down away from the wall
        return q;
      }),
      (MAT.awn ||= new THREE.MeshStandardMaterial({
        roughness: 0.95,
        map: canvasTex(128, (c, s) => {
          for (let i = 0; i < 8; i++) {
            c.fillStyle = i % 2 ? "#e9e1cc" : "#a8402e";
            c.fillRect((i * s) / 8, 0, s / 8, s);
          }
        }),
      })),
      L.inst.awn,
    );
    inst(
      geo("lintelG", () => new THREE.BoxGeometry(1.35, 0.16, 0.16)),
      (MAT.trim ||= texMat(T.wall, "#a89b84", [3, 0.4])),
      L.inst.lintel,
      false,
    );
    const shutGeo = geo("shutG", () => new THREE.BoxGeometry(0.52, 1.32, 0.05));
    inst(shutGeo, (MAT.shutG ||= texMat(T.wood, "#3f6a4a", [0.5, 1], 0.8)), L.inst.shutG, false);
    inst(shutGeo, (MAT.shutB ||= texMat(T.wood, "#3a5a7a", [0.5, 1], 0.8)), L.inst.shutB, false);
    inst(
      geo("pipeVG", () => new THREE.CylinderGeometry(0.06, 0.06, 1, 8)),
      mat("#6a6660", 0.5, 0.5),
      L.inst.pipeV,
      false,
    );
    inst(
      geo("spole", () => new THREE.CylinderGeometry(0.5, 0.5, 1, 6)),
      mat("#4b4238", 0.9),
      L.inst.pole,
    );
    inst(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      mat("#4d4842", 0.55, 0.75),
      L.inst.steel,
    );
    inst(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      mat("#b8322a", 0.6, 0.3),
      L.inst.red,
      false,
    );
    inst(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      mat("#e6e2da", 0.6, 0.3),
      L.inst.white,
      false,
    );
    inst(
      geo("leafG", () => new THREE.BoxGeometry(1.15, 2.2, 0.06).translate(-0.575, 0, 0)),
      doorMat,
      L.inst.leaf,
    );
    inst(
      geo("unit", () => new THREE.BoxGeometry(1, 1, 1)),
      (MAT.stepM ||= texMat(T.concrete, "#a59f94", [1, 1])),
      L.inst.step,
    );
  };
  return L;
}

function town(L, cx, cz, half, tries, o = {}) {
  const rects = (o.keep || []).slice();
  for (let i = 0; i < tries; i++) {
    const w = R(o.minW || 6, o.maxW || 12),
      d = R(o.minW || 6, o.maxW || 12),
      h = R(o.minH || 3.2, o.maxH || 7.5);
    const x = cx + R(-half, half),
      z = cz + R(-half, half),
      m = o.street || 3.5;
    const r = { x0: x - w / 2 - m, z0: z - d / 2 - m, x1: x + w / 2 + m, z1: z + d / 2 + m };
    if (rects.some((q) => r.x0 < q.x1 && r.x1 > q.x0 && r.z0 < q.z1 && r.z1 > q.z0)) continue;
    rects.push(r);
    L.building(x, z, w, d, h, o);
  }
}
function props(L, cx, cz, half, n) {
  for (let i = 0; i < n; i++) {
    const p = L.free(cx, cz, half);
    const r = rnd();
    r < 0.55
      ? L.crate(p.x, p.z, R(0.9, 1.2))
      : r < 0.85
        ? L.barrel(p.x, p.z)
        : L.bags(p.x, p.z, R(2, 4), rnd() < 0.5 ? 1 : 0);
  }
}

// ---------------- MISSIONS ----------------
const SKINS = ["#c69c7b", "#a87656", "#8d5a3f", "#e0b896", "#6b4430", "#b98a66"];
const MISSIONS = [
  {
    name: "DUST VEIL",
    place: "Al-Rahim Village, Kharzan",
    time: "dawn",
    clock: "05:42",
    ground: "sand",
    start: [0, 95],
    yaw: 0,
    style: {
      uniforms: ["#6b5a3e", "#4f4a3a", "#7a6b55", "#3d3a33", "#5b4b3a", "#6d6250"],
      pants: ["#3b3428", "#4a4237", "#2f2c27"],
      gear: ["#4a4436", "#3a3a30", "#5a4e38"],
      tints: ["#a8a088", "#b0a690", "#9c9682"],
      camos: [["#7a6b4f", "#5a4a35", "#9a8a6a", "#3d3428"]],
      helmet: 0.15,
      mask: 0.65,
      maskCols: ["#8b7d65", "#2b2b2b", "#5a3a2a"],
    },
    brief: [
      "Sgt. Rafi Karim, Task Force Ironclad.",
      'A militia cell led by "The Jackal" has taken Al-Rahim. HUMINT says his courier left a laptop in the village square with the location of a weapons cache.',
      "Move in at first light, clear the village, recover the intel and get to the helicopter. Expect a counter-attack once they know we have it.",
    ],
    build(L) {
      L.road(0, 0, 8, 260);
      town(L, 0, -5, 44, 70, {
        keep: [
          { x0: -5, z0: -200, x1: 5, z1: 200 },
          { x0: -11, z0: -13, x1: 11, z1: 9 },
        ],
      });
      L.table(3, -2, "intel", "recover the intel");
      L.crate(-4, 3);
      L.barrel(-6, -6);
      L.car(6, -9, 0.1);
      L.truck(-7, 46, 0.1);
      L.car(7, 22, Math.PI / 2);
      L.bags(0, 31, 5, 0);
      L.bags(-9, -19, 4, 1);
      props(L, 0, -5, 42, 22);
      L.wreck(1.8, 58, 0.25);
      L.wreck(-2.2, -38, 2.9);
      L.wreck(-1.5, 75, 1.4, false);
      L.wires([-90, -60, -30, 0, 30, 60, 90].map((z) => [4.4, z]));
      for (let i = 0; i < 6; i++) {
        const p = L.free(0, -5, 40, 2.5);
        L.rubble(p.x, p.z, R(1.2, 2.2), 12);
      }
      const ct = L.free(0, -5, 34, 4);
      L.clockTower(ct.x, ct.z, 16);
      L.bannerOn(3);
      L.smokeColumn(-90, -130, 12);
      L.smokeColumn(140, -70, 9);
      L.barrier(-2.5, 28, 0.3);
      L.barrier(2.6, 34, -0.2);
      for (let i = 0; i < 40; i++) {
        const x = R(-110, 110),
          z = R(-110, 110);
        if (Math.abs(x) < 50 && Math.abs(z) < 50) continue;
        L.palm(x, z);
      }
      for (let i = 0; i < 8; i++) {
        const p = L.free(0, -5, 40, 3);
        L.palm(p.x, p.z);
      }
      for (let i = 0; i < 60; i++) L.rock(R(-120, 120), R(-120, 120), R(0.4, 2.2), "#9c8564", true);
      for (let i = 0; i < 12; i++) {
        const p = L.free(0, -5, 38, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.heli(0, -80);
      L.spawns = [
        [-60, -40],
        [60, -40],
        [-50, -95],
        [50, -95],
        [0, -115],
        [-75, 10],
        [75, 10],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 36], r: 9, text: "Move to the edge of the village" },
      { type: "kill", group: "A", text: "Clear the village of hostiles" },
      { type: "interact", ids: ["intel"], text: "Recover the intel in the village square" },
      {
        type: "reach",
        pos: [0, -80],
        r: 7,
        text: "Get to the extraction helicopter",
        onStart() {
          notice("ENEMY REINFORCEMENTS INBOUND");
          spawnWave(8);
        },
      },
    ],
  },
  {
    name: "SILENT HOUR",
    place: "Qasr Compound, Northern Kharzan",
    time: "night",
    clock: "02:15",
    ground: "dirt",
    start: [0, 92],
    yaw: 0,
    flashlight: true,
    style: {
      uniforms: ["#2a2d28", "#33302a", "#25282b", "#3a3630"],
      pants: ["#1f1f1d", "#2b2a26"],
      gear: ["#232520", "#2e2b25"],
      tints: ["#5a5c58", "#64645e"],
      camos: [["#2a2d28", "#1c1e1b", "#3a3a32"]],
      helmet: 0.4,
      mask: 0.8,
      maskCols: ["#1b1b1b", "#2e2a25"],
    },
    brief: [
      "A UN aid engineer, Dr. Lena Varga, was taken from a convoy 3 days ago. She is being held in a guarded compound outside Qasr.",
      "Go in under darkness. Their sentries cannot see far at night — but your flashlight (F) gives you away. Neutralise the guards, free the hostage and walk her to the LZ alive.",
    ],
    build(L) {
      const cz = -15,
        hs = 28;
      L.wall(0, cz - hs, hs * 2, 0.5, 3.4);
      L.wall(-hs, cz, 0.5, hs * 2, 3.4);
      L.wall(hs, cz, 0.5, hs * 2, 3.4);
      L.wall(-15.5, cz + hs, 25, 0.5, 3.4);
      L.wall(15.5, cz + hs, 25, 0.5, 3.4);
      L.building(-14, -32, 10, 8, 4.2, { cols: ["#8f8577", "#9a8f80"] });
      L.building(-15, -8, 9, 10, 3.6, { cols: ["#8f8577"] });
      L.building(13, -4, 8, 8, 4, { cols: ["#9a8f80"] });
      L.shed(14, -30);
      L.container(0, -36, 0);
      L.container(-4, 2, Math.PI / 2);
      L.truck(6, 20, 0.2, "#2c2c28");
      props(L, 0, -15, 24, 18);
      for (const [lx, lz] of [
        [-25, -40],
        [25, -40],
        [-25, 10],
        [25, 10],
        [0, -15],
      ])
        L.lamp(lx, lz);
      L.lamp(-5, 15);
      L.lamp(5, 15);
      for (let i = 0; i < 45; i++) {
        const x = R(-120, 120),
          z = R(-120, 120);
        if (Math.abs(x) < 36 && z < 20 && z > -50) continue;
        rnd() < 0.5 ? L.deadTree(x, z) : L.rock(x, z, R(0.6, 2.5), "#575048", true);
      }
      L.enemy(-5, 18, "A", 0);
      L.enemy(5, 18, "A", 0);
      for (let i = 0; i < 8; i++) {
        const p = L.free(0, -15, 24, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.hostage = [14, -30.3];
      L.interacts.hostage = {
        pos: new V3(14, 0, -29.5),
        label: "free the hostage",
        hold: 2,
        prog: 0,
        done: false,
        onDone() {
          G.hostage.follow = true;
          notice("HOSTAGE SECURED");
        },
      };
      L.heli(-70, 75);
      L.spawns = [
        [-35, -75],
        [35, -75],
        [0, -85],
        [-80, -10],
        [80, -10],
        [70, 55],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 24], r: 8, text: "Approach the compound gate" },
      { type: "kill", group: "A", text: "Eliminate the compound guards" },
      { type: "interact", ids: ["hostage"], text: "Free the hostage in the metal shed" },
      {
        type: "escort",
        pos: [-70, 75],
        r: 9,
        text: "Escort the hostage to the LZ",
        onStart() {
          notice("ENEMY QRF APPROACHING");
          spawnWave(8);
        },
      },
    ],
  },
  {
    name: "BROKEN SIGNAL",
    place: "Hadar Ridge Radar Station",
    time: "dusk",
    clock: "18:47",
    ground: "dirt",
    start: [0, 92],
    yaw: 0,
    style: {
      uniforms: ["#4b5240", "#556048", "#40463a", "#5a5a4c"],
      pants: ["#3a4032", "#47493c"],
      gear: ["#3b4030", "#2e3328"],
      tints: ["#8a9472", "#949a7c"],
      camos: [["#556048", "#3b4232", "#6b6a50", "#2a2e24"]],
      helmet: 0.9,
      mask: 0.25,
      maskCols: ["#2b2b2b"],
    },
    brief: [
      "Private military contractors working for The Jackal run a radar station on Hadar Ridge. As long as it stands, our air support stays grounded.",
      "Get inside, plant C4 on both radar towers and hold the area until the charges blow. Then exfil to the helicopter.",
    ],
    build(L) {
      L.road(0, 30, 8, 140);
      for (const [x, z, w, d] of [
        [-30, -25, 0.6, 50],
        [30, -25, 0.6, 50],
        [-18, -50, 24, 0.6],
        [18, -50, 24, 0.6],
        [-20, 0, 20, 0.6],
        [20, 0, 20, 0.6],
      ])
        L.wall(x, z, w, d, 1.3, "#8f8b80");
      L.tower(-20, -34, "towerA");
      L.tower(20, -38, "towerB");
      L.building(-14, -12, 8, 6, 3, { cols: ["#8e8b82"], tex: T.wall });
      L.building(12, -16, 9, 6, 3, { cols: ["#8e8b82"], tex: T.wall });
      L.building(0, -42, 10, 6, 3.2, { cols: ["#7d7a72"], tex: T.wall });
      L.container(-6, -26, 0);
      L.container(8, -28, Math.PI / 2);
      L.container(-24, -10, Math.PI / 2);
      L.container(23, -10, 0);
      L.bags(-20, -28, 4, 0);
      L.bags(20, -32, 4, 0);
      L.truck(-4, 8, 0);
      L.truck(14, -2, Math.PI / 2, "#3a3d33");
      props(L, 0, -25, 26, 20);
      L.lamp(-10, -20, false);
      L.lamp(10, -30, false);
      L.mast(0, -64, 46);
      for (let i = 0; i < 80; i++) {
        const x = R(-120, 120),
          z = R(-120, 120);
        if (Math.abs(x) < 34 && z < 5 && z > -55) continue;
        if (Math.hypot(x, z + 64) < 6) continue; // comms mast
        rnd() < 0.25 ? L.deadTree(x, z) : L.rock(x, z, R(0.6, 3.5), "#6d6152", true);
      }
      for (let i = 0; i < 14; i++) {
        const p = L.free(0, -25, 27, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.heli(-12, 86);
      L.spawns = [
        [-60, -80],
        [60, -80],
        [0, -95],
        [-85, -25],
        [85, -25],
        [-70, 30],
        [70, 30],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 6], r: 10, text: "Infiltrate the radar station" },
      { type: "interact", ids: ["towerA", "towerB"], text: "Plant C4 on both radar towers" },
      {
        type: "survive",
        time: 45,
        every: 11,
        n: 4,
        text: "Defend the charges until detonation",
        onStart() {
          notice("CHARGES ARMED — HOLD THE AREA");
        },
        onComplete() {
          for (const id of ["towerA", "towerB"]) {
            const t = G.towers[id];
            explode(t.position.clone().setY(2), false);
            explode(t.position.clone().setY(12), false);
            let k = 0;
            const dir = id === "towerA" ? 1 : -1;
            G.updaters.push((dt) => {
              if (k < 1) {
                k = Math.min(1, k + dt * 0.5);
                t.rotation.z = dir * k * k * 1.45;
              }
            });
          }
          notice("RADAR DESTROYED");
        },
      },
      { type: "reach", pos: [-12, 86], r: 8, text: "Exfil to the helicopter" },
    ],
  },
  {
    name: "LAST STAND",
    place: "Old Town, Kharzan City",
    time: "noon",
    clock: "12:30",
    ground: "concrete",
    start: [0, 0],
    yaw: 0,
    style: {
      uniforms: ["#5a5d60", "#4a4c4f", "#6a6a66", "#55504a"],
      pants: ["#3a3b3d", "#46443f"],
      gear: ["#2f3133", "#3c3a35"],
      tints: ["#9a9a98", "#a4a29c", "#8e8e8c"],
      camos: [["#6a6a66", "#4a4c4f", "#8a8a86", "#2e2f31"]],
      helmet: 0.7,
      mask: 0.5,
      maskCols: ["#222", "#4a4540"],
    },
    brief: [
      "The Jackal's forces are pushing into Old Town. Your squad's helicopter went down and you are the last one holding the crash site.",
      "Hold the sandbag position against every wave. When the area is clear, the rescue helicopter will land in the plaza to the north-east.",
    ],
    build(L) {
      L.road(0, 0, 10, 260, T.asphalt);
      L.road(0, 0, 260, 10, T.asphalt);
      town(L, 0, 0, 85, 110, {
        keep: [
          { x0: -16, z0: -16, x1: 16, z1: 16 },
          { x0: -6, z0: -200, x1: 6, z1: 200 },
          { x0: -200, z0: -6, x1: 200, z1: 6 },
          { x0: 20, z0: -42, x1: 42, z1: -20 },
          { x0: -50, z0: 18, x1: -18, z1: 50 }, // courtyard
          { x0: 23, z0: 53, x1: 37, z1: 67 }, // crane yard
          { x0: 39, z0: 9, x1: 53, z1: 23 }, // clock tower
        ],
        ruin: true,
        cols: ["#9b968c", "#8d877c", "#a8a196", "#7f7a72"],
        minH: 4,
        maxH: 11,
      });
      L.bags(0, -9, 9, 0);
      L.bags(0, 9, 9, 0);
      L.bags(-9, 0, 9, 1);
      L.bags(9, 0, 9, 1);
      L.crate(-6, -6);
      L.crate(6, 6);
      L.barrel(5, -6);
      const wreck = L.heli(4, 6);
      wreck.rotation.set(0.15, 0.6, 0.35);
      wreck.position.y = -0.4;
      wreck.userData.blur.visible = false; // rotor is dead
      L.updaters.length = 0;
      L.courtyard(-34, 34, 26);
      L.smokeColumn(-120, -100, 14);
      L.smokeColumn(110, 120, 11);
      L.smokeColumn(60, -140, 12);
      L.banner(-34, 8.1, 21.6, 0, 3, 2.2);
      L.minaret(-46, 47.5, 22, true);
      L.minaret(-22, 47.5, 20, false);
      L.crane(30, 60, 30, -2.2);
      L.clockTower(46, 16, 18);
      L.wreck(2.6, -32, 0.15);
      L.wreck(-30, -2.4, 1.65);
      L.wreck(-2.4, 46, 3.05);
      for (const [bx, bz, br] of [
        [-3, -22, 0.2],
        [2.5, -24, -0.3],
        [22, 2.6, 1.4],
        [24, -2.4, 1.8],
      ])
        L.barrier(bx, bz, br);
      L.wires(
        [-80, -50, -20, 20, 50, 80].map((z) => [5.2, z]),
        8,
      );
      for (let i = 0; i < 14; i++) {
        const p = L.free(0, 0, 70, 2);
        rnd() < 0.5 ? L.car(p.x, p.z, rnd() < 0.5 ? 0 : Math.PI / 2) : L.crate(p.x, p.z);
      }
      for (let i = 0; i < 60; i++) {
        const p = L.free(0, 0, 80, 0.5);
        L.rock(p.x, p.z, R(0.3, 1.0), "#7c776f");
      }
      props(L, 0, 0, 60, 25);
      L.heliSpot = [31, -31];
      L.spawns = [
        [-70, -70],
        [70, -70],
        [-70, 70],
        [70, 70],
        [0, -85],
        [0, 85],
        [-85, 0],
        [85, 0],
      ];
    },
    objectives: () => [
      { type: "waves", count: 5, text: "Hold the crash site" },
      {
        type: "reach",
        pos: [31, -31],
        r: 8,
        text: "Get to the rescue helicopter",
        onStart() {
          notice("RESCUE BIRD ON STATION");
          const h = G.L.heli(31, -31);
          G.scene.add(h);
          G.updaters.push(...G.L.updaters.splice(0));
        },
      },
    ],
  },
  // ======================= ACT II · THE TRAITOR =======================
  {
    name: "IRON CONVOY",
    place: "Route 9 Checkpoint, Dasht Desert",
    time: "noon",
    clock: "12:05",
    ground: "sand",
    start: [40, 90],
    yaw: 0.35,
    grenades: 6,
    style: {
      uniforms: ["#7a6a4c", "#5e5440", "#857559", "#4a4234"],
      pants: ["#3f382b", "#4c4538"],
      gear: ["#4a4436", "#5a4e38"],
      tints: ["#b0a084", "#a49478"],
      camos: [["#8a7a58", "#665a40", "#a89870", "#3d3428"]],
      helmet: 0.5,
      mask: 0.6,
      maskCols: ["#8b7d65", "#3a2a20"],
    },
    brief: [
      "Three weeks after Old Town, the Jackal has gone silent — but his weapons keep moving. Armoured trucks run Route 9 through the Dasht Desert toward the coast.",
      "Take the Route 9 checkpoint, then ambush the convoy when it drives through. Grenades, the RHINO tank and helicopter rockets can kill a truck; rifles cannot. You carry six grenades.",
      "If a single truck gets past the northern end of the highway, the mission fails.",
    ],
    build(L) {
      L.road(0, 0, 9, 340, T.asphalt);
      L.building(26, -10, 10, 8, 4.2, { cols: ["#cbb89a"] });
      L.building(30, 10, 8, 7, 3.6, { cols: ["#bfa27b"] });
      L.building(-22, 6, 9, 8, 3.8, { cols: ["#d2b88f"] });
      L.table(16, -6, "manifest", "take the convoy manifest");
      L.bags(7, -2, 6, 1);
      L.bags(-7, 4, 6, 1);
      L.container(18, 20, 0);
      L.container(38, -24, Math.PI / 2);
      L.truck(14, 28, 0.4);
      L.car(36, -2, Math.PI / 2);
      for (const z of [-62, 58]) L.car(3.5, z, 0.2);
      props(L, 22, 0, 18, 14);
      for (let i = 0; i < 70; i++) {
        const x = R(-130, 130),
          z = R(-130, 130);
        if (Math.abs(x) < 10 || (x > 5 && x < 45 && Math.abs(z) < 35)) continue;
        if ((x > -80 && x < -12 && z > -42 && z < -2) || Math.hypot(x + 70, z - 22) < 6) continue; // refinery, mast
        const r = rnd();
        r < 0.55 ? L.rock(x, z, R(0.5, 2.6), "#a08a68", true) : r < 0.8 ? L.palm(x, z) : L.deadTree(x, z);
      }
      L.refinery(-50, -20);
      L.mast(-70, 22, 42);
      L.wires(
        [-120, -80, -40, 0, 40, 80, 120].map((z) => [7, z]),
        7,
      );
      L.enemy(20, -2, "A"); // Viper
      for (let i = 0; i < 9; i++) {
        const p = L.free(22, 2, 18, 2);
        L.enemy(p.x, p.z, "A");
      }
      [150, 162, 174].forEach((z, i) => L.convoyTruck(`truck${i + 1}`, -2, z));
      L.heli(-45, -75);
      L.spawns = [
        [-60, -40],
        [60, -50],
        [-70, 40],
        [70, 30],
        [0, -110],
        [-40, -110],
        [40, -100],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [14, 18], r: 10, text: "Reach the Route 9 checkpoint" },
      { type: "kill", group: "A", text: "Take the checkpoint" },
      {
        type: "destroy",
        ids: ["truck1", "truck2", "truck3"],
        text: "Destroy the weapons convoy (grenades · tank · rockets)",
        onStart() {
          G.convoyGo = true;
          notice("CONVOY INBOUND FROM THE SOUTH");
          spawnWave(4);
        },
      },
      { type: "interact", ids: ["manifest"], text: "Take the manifest from the checkpoint office" },
      {
        type: "reach",
        pos: [-45, -75],
        r: 8,
        text: "Exfil to Valkyrie's helicopter",
        onStart() {
          notice("ENEMY QRF INBOUND");
          spawnWave(7);
        },
      },
    ],
  },
  {
    name: "BLACK TIDE",
    place: "Port Sahel Harbour",
    time: "night",
    clock: "02:50",
    ground: "concrete",
    start: [0, 92],
    yaw: 0,
    alarm: {
      n: 7,
      radio: [["MALIK", "They've seen us — the alarm is up! The whole port is waking up!"]],
    },
    style: {
      uniforms: ["#23272a", "#2d2f2c", "#1f2326", "#33302a"],
      pants: ["#1c1d1e", "#26262a"],
      gear: ["#202326", "#2a2925"],
      tints: ["#55595c", "#5e6062"],
      camos: [["#2a2e30", "#1a1c1e", "#3a3c3a"]],
      helmet: 0.6,
      mask: 0.7,
      maskCols: ["#1b1b1b"],
    },
    brief: [
      "The convoy manifest pointed to Port Sahel, where the cargo ship Al-Mansur is unloading under armed guard. Officially it carries grain.",
      "This operation is off the books. Plant a GPS tracker on the ship's hull, then copy the records from the harbour office.",
      "STEALTH: your rifle is suppressed, but if a guard spots you the alarm brings reinforcements. Finish undetected for a GHOST bonus. Keep your flashlight (F) off.",
    ],
    build(L) {
      // dark water beyond the quay
      waterPlane(L, 700, 320, 0, -222, "#0a1820");
      L.blocker(0, -61, 600, 4, 1.5); // quay edge
      // the Al-Mansur
      const hull = mat("#3a1f1c", 0.7, 0.4),
        dark = mat("#141414", 0.8, 0.3),
        white = mat("#c9c7c0", 0.6, 0.2);
      L.box(0, 3, -70, 84, 8, 15, hull);
      L.box(0, 7.2, -70, 84.4, 0.4, 15.4, dark);
      L.box(30, 12, -70, 14, 9, 13, white);
      L.box(30, 17.2, -70, 14.6, 1.2, 13.6, dark);
      L.box(24, 20, -70, 2.4, 6, 2.4, mat("#7a2a20", 0.6, 0.3));
      for (let i = 0; i < 6; i++)
        for (const z of [-67.5, -72.5]) {
          L.container(-30 + i * 8.5, z, 0, undefined, 6.1);
          if (rnd() < 0.5) L.container(-30 + i * 8.5, z, 0, undefined, 8.7);
        }
      // dock gantry cranes
      const cm = mat("#c48a1a", 0.6, 0.5);
      for (const cx of [-22, 8]) {
        for (const [lx, lz] of [
          [-3, -50],
          [3, -50],
          [-3, -58],
          [3, -58],
        ])
          L.box(cx + lx, 10, lz, 0.8, 20, 0.8, cm);
        L.box(cx, 20.5, -64, 1.2, 1.2, 30, cm, false);
        L.box(cx, 19, -50, 7, 1, 1, cm, false);
        L.box(cx, 19, -58, 7, 1, 1, cm, false);
      }
      // tracker point on the hull
      const tr = new THREE.Mesh(
        geo("c4", () => new THREE.BoxGeometry(0.3, 0.2, 0.1)),
        new THREE.MeshStandardMaterial({ color: "#222", emissive: "#3f8", emissiveIntensity: 0 }),
      );
      tr.position.set(4, 2, -62.45);
      L.deco(tr);
      L.interacts.tracker = {
        pos: new V3(4, 0, -59.6),
        label: "plant the GPS tracker",
        hold: 2.5,
        prog: 0,
        done: false,
        onDone() {
          tr.material.emissiveIntensity = 3;
        },
      };
      // container yard maze
      for (let x = -48; x <= 48; x += 8)
        for (let z = -42; z <= 18; z += 10) {
          if (Math.abs(x) < 5 || rnd() < 0.3 || (x < -28 && z < -26)) continue;
          L.container(x, z, Math.PI / 2);
          if (rnd() < 0.45) L.container(x, z, Math.PI / 2, undefined, 2.6);
        }
      L.building(-40, -42, 12, 8, 5, { cols: ["#8a8a84"], tex: T.wall });
      L.table(-40, -35.5, "terminal", "start the manifest download");
      L.truck(20, 30, 0.3, "#2c2c28");
      L.truck(-18, 32, -0.2, "#2c2c28");
      for (const [lx, lz] of [
        [-30, -54],
        [30, -54],
        [0, -54],
        [-52, 0],
        [52, 0],
        [0, 26],
        [-40, -30],
        [-12, 62],
        [14, 48],
        [30, 80],
      ])
        L.lamp(lx, lz);
      L.enemy(-10, -55, "A");
      L.enemy(20, -55, "A");
      for (let i = 0; i < 12; i++) {
        const p = L.free(0, -15, 46, 1.5);
        L.enemy(p.x, p.z, "A");
      }
      L.heli(70, 60);
      L.spawns = [
        [-70, -40],
        [70, -40],
        [-80, 20],
        [80, 20],
        [-60, 50],
        [60, 50],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 24], r: 10, text: "Slip into the container yard" },
      { type: "interact", ids: ["tracker"], text: "Plant a tracker on the hull of the Al-Mansur" },
      { type: "interact", ids: ["terminal"], text: "Start the download in the harbour office" },
      { type: "hack", id: "terminal", time: 40, r: 8, every: 10, n: 3, text: "Guard the terminal" },
      { type: "reach", pos: [70, 60], r: 9, text: "Reach the extraction helicopter" },
    ],
  },
  {
    name: "ASHFALL",
    place: "The Forge, Zahra Mountains",
    time: "dusk",
    clock: "18:50",
    ground: "dirt",
    start: [4, 114],
    yaw: 0,
    startVehicle: 0,
    style: {
      uniforms: ["#3d4044", "#474a4e", "#34373a", "#505050"],
      pants: ["#2e3033", "#3a3a3c"],
      gear: ["#2a2c2e", "#353535"],
      tints: ["#7e8288", "#888a8e"],
      camos: [["#4a4d52", "#33363a", "#5e6064", "#24262a"]],
      helmet: 0.95,
      mask: 0.3,
      maskCols: ["#222"],
    },
    brief: [
      "The tracker led to an old cement works in the Zahra Mountains — the Forge. Black Meridian is building guided rockets there, aimed at the Kharzan City peace summit.",
      "Valkyrie is wounded, so YOU fly the Hornet gunship. Knock out the three anti-aircraft guns with rockets (right mouse), land at the LZ and go in on foot.",
      "Burn both weapon presses with thermite, hold until they melt, then fly out.",
    ],
    build(L) {
      L.road(0, 40, 10, 120);
      L.building(0, -38, 26, 16, 10, { cols: ["#8d887c"], tex: T.wall });
      L.building(-26, -30, 10, 12, 6, { cols: ["#7d786e"], tex: T.wall });
      L.building(26, -26, 10, 10, 7, { cols: ["#857f74"], tex: T.wall });
      L.silo(-16, -56, 3.2, 16);
      L.silo(-8, -58, 3.2, 16);
      L.silo(0, -58, 3.2, 16);
      L.silo(16, -54, 1.3, 30, "#7a6f66");
      L.machine(-7, -24, "forgeA");
      L.machine(7, -24, "forgeB");
      L.container(-20, -10, 0);
      L.container(20, -12, Math.PI / 2);
      L.truck(-12, 2, 0.2);
      L.truck(14, 4, -0.4);
      L.bags(0, 8, 8, 0);
      L.bags(-14, -14, 5, 1);
      props(L, 0, -12, 24, 16);
      L.aagun(-48, -22, "aa1");
      L.aagun(48, -30, "aa2");
      L.aagun(0, -86, "aa3");
      for (let i = 0; i < 90; i++) {
        const x = R(-130, 130),
          z = R(-130, 130);
        if (Math.abs(x) < 40 && z < 50 && z > -95) continue;
        rnd() < 0.3 ? L.deadTree(x, z) : L.rock(x, z, R(0.8, 4), "#6a5e50", true);
      }
      L.enemy(0, -18, "A"); // Silk
      for (let i = 0; i < 13; i++) {
        const p = L.free(0, -12, 26, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.spawns = [
        [-50, -60],
        [50, -60],
        [-60, 0],
        [60, 0],
        [0, -100],
      ];
    },
    objectives: () => [
      {
        type: "destroy",
        ids: ["aa1", "aa2", "aa3"],
        text: "Destroy the 3 AA guns (helicopter rockets: right mouse)",
      },
      { type: "reach", pos: [0, 24], r: 12, onFoot: true, text: "Land at the LZ and climb out (E)" },
      { type: "kill", group: "A", text: "Clear the Forge" },
      { type: "interact", ids: ["forgeA", "forgeB"], text: "Plant thermite on both weapon presses" },
      {
        type: "survive",
        time: 30,
        every: 10,
        n: 4,
        text: "Hold until the presses melt",
        onStart() {
          notice("THERMITE BURNING");
        },
        onComplete() {
          for (const id of ["forgeA", "forgeB"]) {
            const g = G.towers[id];
            explode(g.position.clone().setY(1.5), false);
            explode(g.position.clone().setY(4), false);
            g.traverse((m) => m.isMesh && (m.material = mat("#1d1b18", 0.95)));
          }
          notice("THE FORGE IS DESTROYED");
        },
      },
      { type: "takeoff", text: "Board your gunship and take off" },
    ],
  },
  {
    name: "DAWNBREAK",
    place: "Qal'at Sabr Fortress, Border Zone",
    time: "dawn",
    clock: "05:51",
    ground: "sand",
    start: [0, 92],
    yaw: 0,
    style: {
      uniforms: ["#4a3a2c", "#56463a", "#3e3226", "#5c4c3c"],
      pants: ["#2e261e", "#3a3028"],
      gear: ["#3a2e24", "#2c2420"],
      tints: ["#8a7460", "#94806c"],
      camos: [["#6a5440", "#4a3a2c", "#806a54", "#2c2218"]],
      helmet: 0.8,
      mask: 0.5,
      maskCols: ["#2a2a2a", "#5a3a2a"],
    },
    brief: [
      "Viktor Rasul — the Jackal — is in Qal'at Sabr, a four-hundred-year-old fortress on the border. He crosses at sunrise unless we stop him.",
      "Blow the main gate, storm the courtyard and take down the Jackal at the keep. His last loyalists will counter-attack; hold until Valkyrie lands outside the gate.",
      "This is the final mission of Act II.",
    ],
    build(L) {
      const wc = "#b49a74",
        H = 7;
      L.road(0, 50, 10, 110);
      L.wall(0, -80, 80, 2, H, wc);
      L.wall(-40, -40, 2, 80, H, wc);
      L.wall(40, -40, 2, 80, H, wc);
      L.wall(-22, 0, 36, 2, H, wc);
      L.wall(22, 0, 36, 2, H, wc);
      const gate = L.wall(0, 0, 8, 1.4, H - 1, "#5a4630"),
        gateBox = L.colliders[L.colliders.length - 1];
      gate.userData.inst = false; // the gate opens later, keep it a real mesh
      for (const [tx, tz] of [
        [-40, 0],
        [40, 0],
        [-40, -80],
        [40, -80],
      ])
        L.building(tx, tz, 7, 7, 11, { cols: [wc] });
      L.building(-7, 2, 5, 5, 9, { cols: [wc] });
      L.building(7, 2, 5, 5, 9, { cols: [wc] });
      L.building(0, -58, 22, 16, 10, { cols: ["#a88f6a"] });
      L.building(-27, -62, 10, 14, 6, { cols: [wc] });
      L.building(27, -58, 10, 12, 6, { cols: [wc] });
      L.truck(-18, -24, 0.3);
      L.truck(16, -30, -1.2);
      L.container(-26, -12, 0);
      L.bags(-10, -20, 6, 0);
      L.bags(12, -14, 6, 0);
      L.bags(0, -36, 8, 0);
      props(L, 0, -26, 28, 18);
      for (const [px, pz] of [
        [-30, -40],
        [30, -40],
        [-18, -70],
        [18, -72],
      ])
        L.palm(px, pz);
      for (let i = 0; i < 50; i++) {
        const x = R(-130, 130),
          z = R(-130, 130);
        if (Math.abs(x) < 48 && z < 12 && z > -90) continue;
        if (Math.abs(x) < 8 && z > 0) continue;
        rnd() < 0.5 ? L.palm(x, z) : L.rock(x, z, R(0.5, 2.4), "#a08a68", true);
      }
      // the Jackal (boss, first enemy) and his bodyguard
      L.enemy(0, -46, "B");
      for (const [ex, ez] of [
        [-8, -46],
        [8, -46],
        [-14, -44],
        [14, -44],
        [0, -41],
      ])
        L.enemy(ex, ez, "B");
      for (let i = 0; i < 12; i++) {
        const p = L.free(0, -22, 30, 2);
        if (p.z < -40) continue;
        L.enemy(p.x, p.z, "A");
      }
      L.interacts.gate = {
        pos: new V3(0, 0, 2.2),
        label: "plant the breaching charge",
        hold: 3,
        prog: 0,
        done: false,
        onDone() {
          explode(new V3(0, 2, -0.5), false, true);
          gate.position.y = -100; // blown away: out of sight and out of raycasts
          const i = G.colliders.indexOf(gateBox);
          if (i >= 0) G.colliders.splice(i, 1);
          G.shake = 1.2;
          notice("GATE BREACHED");
        },
      };
      L.spawns = [
        [-30, -70],
        [30, -70],
        [-32, -20],
        [32, -20],
        [-30, -40],
        [30, -40],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 12], r: 9, text: "Reach the fortress gate" },
      { type: "interact", ids: ["gate"], text: "Blow the main gate" },
      { type: "kill", group: "A", text: "Storm the courtyard" },
      { type: "kill", group: "B", text: "Take down the Jackal at the keep" },
      { type: "waves", count: 3, text: "Hold the keep" },
      {
        type: "reach",
        pos: [0, 40],
        r: 8,
        text: "Get to Valkyrie outside the gate",
        onStart() {
          notice("VALKYRIE ON STATION");
          const h = G.L.heli(0, 40);
          G.scene.add(h);
          G.updaters.push(...G.L.updaters.splice(0));
        },
      },
    ],
  },
];

// ---------------- STORY (original) ----------------
const STORY = [
  {
    intro: [
      {
        from: [-70, 26, 85],
        to: [-42, 18, 55],
        look: [0, 4, 0],
        lines: [
          ["NARR", "Kharzan. Eleven months after the ceasefire collapsed."],
          [
            "NARR",
            "A warlord known only as The Jackal has filled the vacuum — with guns, fear, and a plan nobody has worked out yet.",
          ],
          ["NARR", "Task Force Ironclad was formed to find out what that plan is."],
        ],
      },
      {
        from: [42, 16, 38],
        to: [16, 10, 10],
        look: [0, 2, 0],
        lines: [
          [
            "NOOR",
            "Overlord to Ironclad. Our source says the Jackal's courier left a laptop in the Al-Rahim village square.",
          ],
          [
            "NOOR",
            "The courier is Faris Qadir. They call him the Scorpion. He holds this village through fear.",
          ],
          ["NOOR", "Whatever is on that drive, he wants it back. Get to it first."],
        ],
        lookTo: [3, 1, -2],
      },
      {
        from: [10, 3, 104],
        to: [4, 2.2, 100],
        look: [0, 1.4, 95],
        lines: [
          ["MALIK", "Hawk in position. Lot of movement on those rooftops, Sarge."],
          ["REYES", "Patch ready. Charges, bandages, and one very bad attitude."],
          ["KARIM", "Keep it tight. We go in, we get the drive, we go home. All of us."],
        ],
      },
      {
        from: [4, 2.2, 108],
        to: [0.5, 1.8, 98],
        look: [0, 2, 40],
        lines: [
          [
            "HADDAD",
            "Kestrel holding north of the village. I'll be at the LZ — don't keep me waiting, Sergeant.",
          ],
          ["KARIM", "Copy, Kestrel. Ironclad moving."],
        ],
      },
    ],
    radio: {
      1: [
        ["NOOR", "Movement in the village. Those are the Jackal's men. Weapons free."],
        [
          "MALIK",
          "The Scorpion is in there somewhere. Red scarf, big rifle. Drop him and this village breaks.",
        ],
      ],
      2: [
        ["REYES", "Scorpion is down! The rest of them are running."],
        ["NOOR", "Village is clear. The laptop is in the square — grab it."],
      ],
      3: [
        ["KARIM", "Overlord, I have the drive. It's encrypted. One file name: PROJECT EMBER."],
        ["JACKAL", "You have taken something of mine, soldier. I will take something of yours."],
        ["MALIK", "That voice... that was him. That was the Jackal himself."],
        ["NOOR", "Enemy trucks inbound from the south. Get to Kestrel, now!"],
      ],
    },
    outro:
      "The drive gave up two secrets: the name of Dr. Lena Varga — a UN radar engineer kidnapped three days ago — and the compound where she is being held. Whatever Project Ember is, the Jackal needs her to finish it.",
  },
  {
    intro: [
      {
        from: [34, 16, 26],
        to: [22, 11, 12],
        look: [0, 2, -15],
        lines: [
          [
            "NARR",
            "Qasr, Northern Kharzan. Two fifteen in the morning. A storm is rolling in from the mountains.",
          ],
          ["NOOR", "Dr. Lena Varga. Radar specialist with the UN. Taken from an aid convoy three days ago."],
          [
            "NOOR",
            "The drive you recovered says she designed something for the Jackal. We need to know what.",
          ],
        ],
      },
      {
        from: [28, 7, -52],
        to: [19, 4.5, -40],
        look: [14, 1, -30],
        lines: [
          ["NOOR", "She's held in a metal shed inside the compound. The Jackal needs her alive — for now."],
          ["KARIM", "Then we bring her home before he gets what he wants."],
          ["MALIK", "Rain will cover our footsteps. Thunder will cover our shots."],
        ],
      },
      {
        from: [-3, 1.9, 101],
        to: [0, 1.7, 94],
        look: [0, 2, 20],
        lines: [
          ["REYES", "Patch on overwatch with Kestrel. I've got a med kit with her name on it."],
          [
            "NOOR",
            "Their sentries are half blind in the dark. Your flashlight changes that — use it wisely.",
          ],
          ["HADDAD", "Kestrel is dark at the LZ, south-west of you. Lights off, engines warm."],
        ],
      },
    ],
    radio: {
      1: [
        ["NOOR", "Two sentries on the gate. Take them down."],
        ["MALIK", "Left one is mine."],
      ],
      2: [["NOOR", "Compound is clear. Get to the shed."]],
      3: [
        ["VARGA", "Who are you? ...Thank God. I didn't think anyone was coming."],
        [
          "VARGA",
          "Listen to me — Ember is a radar network on Hadar Ridge. It blinds your aircraft. I built the base design. I refused to finish the targeting code.",
        ],
        ["KARIM", "Stay behind me, Doctor. We're walking out of here."],
        ["NOOR", "Enemy reaction force coming from the north. Move!"],
      ],
    },
    outro:
      "Dr. Varga confirmed the worst: Project Ember is a radar network on Hadar Ridge, built on her stolen designs to blind coalition aircraft. Without air cover, Kharzan City cannot be defended. The towers have to fall.",
  },
  {
    intro: [
      {
        from: [-80, 38, 35],
        to: [-45, 30, 5],
        look: [0, 10, -35],
        lines: [
          ["NARR", "Hadar Ridge. Eighteen forty-seven."],
          ["VARGA", "Two towers feed the whole network. Destroy both and Ember goes dark."],
          ["VARGA", "Hit the junction boxes at the base of each tower. The structure will do the rest."],
        ],
      },
      {
        from: [8, 4.5, -23],
        to: [24, 9, -27],
        look: [20, 14, -38],
        lines: [
          [
            "NOOR",
            "The site is guarded by Black Meridian — private contractors. Trained, armoured, expensive.",
          ],
          [
            "NOOR",
            "Their commander is Dragan Voss. He has sold out three governments. Tonight he works for the Jackal.",
          ],
          ["REYES", "C4 is prepped. Somebody keep them off my back while I wire it."],
        ],
      },
      {
        from: [-6, 2.5, 98],
        to: [0, 1.8, 92],
        look: [0, 3, 0],
        lines: [
          ["HADDAD", "I'll set down at the foot of the ridge. When those towers fall, I'm your ride out."],
          ["KARIM", "Hawk, overwatch. Patch, with me. Let us turn off the lights."],
        ],
      },
    ],
    radio: {
      1: [
        ["NOOR", "You're inside. Charges on both towers, Karim."],
        ["VOSS", "Ironclad. I've read your file, Sergeant. You should have stayed a peacekeeper."],
      ],
      2: [
        ["NOOR", "Charges armed. Forty-five seconds — hold them off!"],
        ["REYES", "Timer is running! Do not let them near those towers!"],
      ],
      3: [
        [
          "JACKAL",
          "You broke my eyes, Sergeant. So now I will come for your heart. Kharzan City burns tonight.",
        ],
        ["NOOR", "...Karim, get to Kestrel. We have a problem."],
      ],
    },
    outro:
      "Ember went dark and coalition jets returned to the sky — but the Jackal had already launched his offensive on Kharzan City. Kestrel was sent into Old Town to pull out the last civilians. Karim went with it.",
  },
  {
    intro: [
      {
        from: [-70, 42, 70],
        to: [-32, 28, 32],
        look: [0, 2, 0],
        lines: [
          ["NARR", "Old Town, Kharzan City. Twelve thirty."],
          [
            "NARR",
            "The Jackal's offensive hit the city at dawn. Kestrel went in to pull out the last civilians.",
          ],
          ["HADDAD", "Mayday, mayday! Kestrel is hit — we're going down in Old Town!"],
        ],
      },
      {
        from: [11, 3, 15],
        to: [7.5, 2.4, 11],
        look: [4, 1, 6],
        lines: [
          ["KARIM", "Haddad! Omar, talk to me!"],
          ["HADDAD", "Rafi... tell Mira... tell her Kestrel was on time."],
          ["KARIM", "...Overlord. The pilot is gone."],
        ],
      },
      {
        from: [-20, 12, -20],
        to: [-10, 8, -12],
        look: [0, 1, 0],
        lines: [
          ["NOOR", "I'm sorry, Karim. Hawk and Patch are pinned down across the river. You're on your own."],
          ["NOOR", "A rescue bird is on its way. You have to hold that crash site until it lands."],
        ],
      },
      {
        from: [0, 1.7, 5],
        to: [0, 1.7, 1],
        look: [0, 1.7, -30],
        lines: [
          ["JACKAL", "Alone at last, Sergeant. My Iron Wolf is coming for you."],
          ["KARIM", "Come and find out."],
        ],
      },
    ],
    radio: {
      0: [["NOOR", "Hostiles closing from every street. Hold the line!"]],
      1: [
        ["NOOR", "Rescue bird is down in the plaza, north-east of you. Go, Karim — go!"],
        ["MALIK", "We see you, Sarge. Patch is already arguing with the pilot. Get over here."],
      ],
    },
    waveRadio: {
      3: [["NOOR", "Halfway there, Karim. Stay alive."]],
      5: [
        ["JACKAL", "Enough! Kael — finish him!"],
        ["KAEL", "Walls fall. Men fall. I do not."],
      ],
    },
    waveBoss: {
      name: 'BASHIR "IRON WOLF" KAEL',
      key: "KAEL",
      hp: 900,
      tint: "#3a1d1a",
      taunt: "I have broken stronger men than you!",
    },
    outro:
      "Old Town held. The Iron Wolf fell in the plaza, and the offensive broke on the streets of Kharzan City. Coalition forces retook the city within a week, and Lt. Omar Haddad was buried with honours. But the Jackal had vanished — and one question kept Noor awake at night: how did he always know where Ironclad would strike next?",
  },
  // ======================= ACT II STORY =======================
  {
    intro: [
      {
        from: [110, 45, 150],
        to: [70, 30, 110],
        look: [0, 2, 0],
        lines: [
          ["NARR", "Three weeks after Old Town. The Jackal has vanished — but his weapons have not."],
          [
            "NARR",
            "Every day, armoured trucks run Route 9 through the Dasht Desert toward the coast. Today, Ironclad is waiting for them.",
          ],
        ],
      },
      {
        from: [46, 2.4, 98],
        to: [42, 2, 94],
        look: [30, 1.6, 60],
        lines: [
          [
            "BRANDT",
            "Overlord, this is Major Brandt, coalition liaison. Command confirms three trucks with a heavy escort. They pass the Route 9 checkpoint at noon.",
          ],
          [
            "NOOR",
            "Thank you, Major. Karim — take the checkpoint first, then hit the convoy as it rolls through. No truck reaches the coast.",
          ],
          [
            "VALKYRIE",
            "Valkyrie on station. Kestrel's callsign is retired, so you're stuck with me, Sergeant.",
          ],
          ["KARIM", "Haddad would have liked you. Stay high until we call."],
        ],
      },
      {
        from: [34, 7, 30],
        to: [26, 4.5, 16],
        look: [20, 1.5, -6],
        lines: [
          ["VIPER", "Move faster! The Jackal pays for cargo, not for excuses."],
          ["VIPER", "Anyone who stops that convoy answers to me."],
          [
            "REYES",
            "Viper. Tariq Hassan. He moves every gun the Jackal owns — I've patched up what he leaves behind.",
          ],
        ],
      },
    ],
    radio: {
      0: [["MALIK", "Checkpoint ahead. I count ten, maybe more. Viper is with them."]],
      1: [["NOOR", "Take the checkpoint. The convoy will not wait for you."]],
      2: [
        ["NOOR", "Convoy is moving! Three trucks on the highway, coming up from the south."],
        ["KARIM", "Grenades, the tank, rockets — whatever it takes. Nothing gets through."],
        ["MALIK", "Hit the lead truck and the others will bunch up behind it."],
      ],
      3: [
        [
          "NOOR",
          "Good work. There should be a manifest in the checkpoint office. Find out where those guns were going.",
        ],
      ],
      4: [
        [
          "KARIM",
          "Overlord... this manifest carries a coalition logistics stamp. Someone on our side is moving these weapons.",
        ],
        ["NOOR", "...Say nothing more on this channel. Get to Valkyrie. Now."],
        ["VALKYRIE", "LZ is hot, but I'm coming in anyway. Move!"],
      ],
    },
    outro:
      "The convoy burned on Route 9. The manifest carried a coalition logistics stamp, and its destination was Port Sahel, where a cargo ship called the Al-Mansur was waiting. That night Noor stopped sending reports through official channels. Somebody inside the coalition was working for the Jackal.",
  },
  {
    intro: [
      {
        from: [-90, 30, 30],
        to: [-60, 22, 0],
        look: [0, 5, -65],
        lines: [
          ["NARR", "Port Sahel. Two fifty in the morning."],
          [
            "NARR",
            "The Al-Mansur docked six hours ago. Officially it carries grain. Nobody unloads grain under armed guard in the middle of the night.",
          ],
        ],
      },
      {
        from: [36, 7, -44],
        to: [22, 6, -48],
        look: [0, 6, -70],
        lines: [
          ["NOOR", "Karim, this one is off the books. Only you, me and Hawk know you are here."],
          [
            "NOOR",
            "Plant a tracker on the hull, then get into the harbour office and copy their records. I need to know who signed that manifest.",
          ],
          ["KARIM", "And if they spot us?"],
          [
            "NOOR",
            "Then the whole port wakes up. Stay in the shadows. Your rifle is suppressed, but it is not silent.",
          ],
        ],
      },
      {
        from: [2, 1.8, 100],
        to: [1, 1.8, 95],
        look: [0, 3, 0],
        lines: [
          ["MALIK", "Rain is our friend tonight. Their sentries can't see past their own boots."],
          ["KARIM", "Lights off. We move between the containers."],
        ],
      },
    ],
    radio: {
      0: [["MALIK", "Container yard ahead. The patrols walk in pairs. Wait for them to turn."]],
      1: [["NOOR", "The hull, Karim. Dockside, middle of the ship."]],
      2: [["NOOR", "Tracker is live. Now the harbour office, on the west side of the yard."]],
      3: [
        ["NOOR", "Download started. It needs time, and it needs you standing next to that terminal."],
        ["MALIK", "Movement on the quay. I'll keep their heads down."],
      ],
      4: [
        ["NOOR", "I have it. Payments to the Jackal... authorised by Major Elias Brandt."],
        ["KARIM", "Brandt. The liaison. He's been in every briefing since Al-Rahim."],
        ["NOOR", "That is how the Jackal always knew. Get out before Brandt learns what we found."],
      ],
    },
    outro:
      "The tracker led inland, to an old cement works in the Zahra Mountains that the Jackal's men called the Forge. Major Brandt vanished the same night, taking the security plans for the Kharzan City peace summit with him. Whatever the Forge was building, it was meant for that summit.",
  },
  {
    intro: [
      {
        from: [-100, 50, 50],
        to: [-70, 38, 15],
        look: [0, 8, -35],
        lines: [
          ["NARR", "The Zahra Mountains. Eighteen fifty."],
          [
            "NARR",
            "The Forge was a cement works once. Now it builds guided rockets, and three anti-aircraft guns stand watch over it.",
          ],
        ],
      },
      {
        from: [7, 4, 123],
        to: [5, 3.3, 118],
        look: [0, 2, 112],
        lines: [
          [
            "VALKYRIE",
            "I took a round in the shoulder at Port Sahel, so the Hornet is yours today, Sergeant.",
          ],
          [
            "VALKYRIE",
            "Engine first. Wait for one hundred percent, then hold Space to climb. W flies forward, A and D turn.",
          ],
          ["VALKYRIE", "Left mouse is the chin gun. Right mouse fires rockets — the AA guns need rockets."],
          ["KARIM", "And landing?"],
          ["VALKYRIE", "Hold C and come down gently. Once you're on the ground, E lets you climb out."],
        ],
      },
      {
        from: [-34, 5, -12],
        to: [-40, 3.5, -19],
        look: [-48, 2, -22],
        lines: [
          ["SILK", "Black Meridian, guns hot. If a helicopter crosses that ridge, bring it down."],
          [
            "VARGA",
            "Karim, it's Lena Varga. Those rockets use guidance chips built from my stolen designs. Burn the presses and nothing they build will ever find a target.",
          ],
        ],
      },
    ],
    radio: {
      0: [["NOOR", "Three AA guns around the factory. Keep moving and hit them with rockets."]],
      1: [["VALKYRIE", "Sky's clear! Put her down at the LZ in front of the factory, then climb out."]],
      2: [["MALIK", "Hawk here, watching through the drone. Guards are pouring out of the main hall."]],
      3: [["VARGA", "The two presses in front of the main hall. Thermite on both."]],
      4: [["NOOR", "Thermite is burning. Hold them off until the presses melt."]],
      5: [
        [
          "KARIM",
          "Silk talked before she went down. Rasul and Brandt are at Qal'at Sabr. They cross the border at dawn.",
        ],
        ["NOOR", "Then get back in the air. We end this at sunrise."],
      ],
    },
    outro:
      "The Forge melted from the inside, and the rockets meant for the peace summit never left the mountains. Before she died, Mara Devereux gave up the last secret she had to sell: Viktor Rasul and Major Brandt were hiding at Qal'at Sabr, an old fortress on the border, ready to escape at first light.",
  },
  {
    intro: [
      {
        from: [90, 45, 70],
        to: [55, 32, 35],
        look: [0, 5, -40],
        lines: [
          ["NARR", "Qal'at Sabr. The border. Five fifty-one."],
          [
            "NARR",
            "Four hundred years old, built to stop invading armies. This morning it shelters the man who started this war.",
          ],
        ],
      },
      {
        from: [4, 1.8, 99],
        to: [2, 1.8, 95],
        look: [0, 3, 40],
        lines: [
          [
            "NOOR",
            "Border police picked up Brandt at the crossing an hour ago. He talked. The Jackal is inside with his last loyal men.",
          ],
          ["NOOR", "This ends today, Rafi."],
          ["REYES", "Breaching charge is ready. Just tell me which wall you hate the most."],
          ["MALIK", "Three years chasing a voice on the radio. Let's finally see his face."],
          ["KARIM", "For Haddad. For Al-Rahim. Ironclad — move."],
        ],
      },
      {
        from: [0, 9, -22],
        to: [0, 6, -34],
        look: [0, 3, -48],
        lines: [
          ["JACKAL", "So you came, Sergeant. Of course you did."],
          [
            "JACKAL",
            "I gave this country order when the world gave it nothing. Come, then. Let us see whose line breaks first.",
          ],
        ],
      },
    ],
    radio: {
      0: [["MALIK", "Those walls are thick. The gate is the weak point."]],
      1: [["REYES", "Charge is on the gate. Get back — fire in the hole!"]],
      2: [["NOOR", "The courtyard is full of his guards. Clear it."]],
      3: [
        ["MALIK", "He's at the keep. Rasul himself — I can see him."],
        ["JACKAL", "No more voices on the radio, Sergeant. Face me."],
      ],
      4: [["NOOR", "The Jackal is down! His men are counter-attacking. Hold until Valkyrie arrives!"]],
      5: [["VALKYRIE", "Valkyrie inbound, landing outside the gate. Come home, Ironclad."]],
    },
    waveRadio: {
      2: [["MALIK", "More of them, coming off the towers!"]],
      3: [["NOOR", "Last push. Hold on!"]],
    },
    outro:
      "Viktor Rasul died at the foot of his own fortress as the sun rose over the border. Without him, his militias surrendered one by one. Major Brandt faced a coalition court, and two weeks later the Kharzan peace accord was signed in the city Omar Haddad had died defending.",
  },
];
const EPILOGUE =
  "Sergeant Rafi Karim did not go to the signing ceremony. He went to a small house in Kharzan City and gave a seven-year-old girl named Mira the flight wings her father had worn. In Valkyrie's cockpit, next to her own photographs, there is now a child's drawing of a bird. Task Force Ironclad was stood down — until the next time it is needed.";
const PI = Math.PI;
const VEHICLES = [
  [
    ["jeep", 7, 89, PI],
    ["tank", -10, 90, PI],
    ["heli", 24, 100, PI],
    ["apc", -22, 100, PI],
  ],
  [
    ["jeep", 7, 86, PI],
    ["tank", -10, 88, PI],
    ["heli", 24, 100, PI],
  ],
  [
    ["jeep", 7, 86, PI],
    ["tank", -26, 96, PI],
    ["heli", 24, 100, PI],
  ],
  [
    ["jeep", 0, -24, PI],
    ["tank", -26, 0, PI / 2],
    ["heli", 0, 28, PI],
  ],
  [
    ["jeep", 52, 92, PI],
    ["tank", 28, 94, PI],
    ["apc", 62, 80, PI],
    ["heli", 70, 104, PI],
  ],
  [
    ["jeep", 14, 92, PI],
    ["heli", -30, 100, PI],
  ],
  [["heli", 0, 112, PI]],
  [
    ["jeep", 10, 92, PI],
    ["tank", -14, 94, PI],
    ["apc", -28, 92, PI],
    ["heli", 30, 104, PI],
  ],
];
const BOSSES = [
    {
      name: 'FARIS "SCORPION" QADIR',
      key: "QADIR",
      hp: 450,
      tint: "#6a3a2a",
      taunt: "You walk into my village? The desert will swallow you whole!",
    },
    null,
    {
      name: "DRAGAN VOSS",
      key: "VOSS",
      hp: 700,
      tint: "#2a2d33",
      taunt: "Black Meridian — kill them all. No witnesses, no refunds.",
    },
    null,
    {
      name: 'TARIQ "VIPER" HASSAN',
      key: "VIPER",
      hp: 600,
      tint: "#5a4a1a",
      taunt: "You want my trucks? Come and take them!",
    },
    null,
    {
      name: 'MARA "SILK" DEVEREUX',
      key: "SILK",
      hp: 800,
      tint: "#3a2a3a",
      taunt: "Nobody touches the Forge. Nobody walks out of here.",
    },
    {
      name: 'VIKTOR RASUL — "THE JACKAL"',
      key: "JACKAL",
      hp: 1300,
      tint: "#2a2018",
      taunt: "Finally, face to face. Come, Sergeant!",
    },
  ],
  ALLIES = [
    ["MALIK", "REYES"],
    ["MALIK"],
    ["MALIK", "REYES"],
    [],
    ["MALIK", "REYES"],
    ["MALIK"],
    [],
    ["MALIK", "REYES"],
  ];
// ======================= ACT III · THE DEEP =======================
const ACT3_STYLE = {
  uniforms: ["#1f2a33", "#26313a", "#1b232a", "#2c353c"],
  pants: ["#171c20", "#20262b"],
  gear: ["#1a1f23", "#252a2e"],
  tints: ["#4f5a63", "#58626a"],
  camos: [["#2a3640", "#1c252c", "#3a4650", "#141a1f"]],
  helmet: 0.6,
  mask: 0.55,
  maskCols: ["#1a1a1a", "#2a3038"],
};
MISSIONS.push(
  {
    name: "IRON TIDE",
    place: "Harbinger Platform, Gulf of Sahel",
    time: "dawn",
    clock: "05:20",
    ground: "concrete",
    sea: true,
    start: [0, 150],
    yaw: 0,
    startVehicle: 0,
    style: ACT3_STYLE,
    brief: [
      "Six weeks after the accord. Account 7731 led Noor to Meridian Maritime — the shipping arm of Black Meridian — and to the last eighteen crates from the Forge. They went to sea.",
      "The Harbinger oil platform refuels a submarine Meridian bought from a scrapyard navy: the S-41 Kraken. Its patrol route is on a server in the platform's control room.",
      "Take the patrol boat in, sink the three gunboats guarding the platform (left mouse MG, right mouse rockets), tie up at the pontoon, climb to the deck and download the route. Then get clear.",
    ],
    build(L) {
      L.platform(0, -40);
      const n1 = L.solid.children.length,
        n2 = L.scene.children.length;
      L.table(-10, -2.2 - 40 + 2, "route", "download the Kraken's route");
      for (const o of [...L.solid.children.slice(n1), ...L.scene.children.slice(n2)]) o.position.y += 8;
      L.gunboat("gb1", -30, 10, 26, 7, 0);
      L.gunboat("gb2", 34, 0, 24, -8, 2);
      L.gunboat("gb3", 0, 55, 30, 6, 4);
      for (let i = 0; i < 4; i++) L.mine(R(-60, 60), -1.2, R(70, 110));
      L.shipwreck(-50, 60, 0.6);
      L.kelp(-30, 40, 50, 30);
      L.kelp(40, 80, 40, 25);
      L.enemy(0, -36, "A", 0, 8); // Harpoon
      for (const [x, z] of [
        [-6, -30],
        [8, -28],
        [-14, -44],
        [12, -48],
        [4, -50],
        [-4, -42],
        [15, -34],
        [-16, -30],
        [-8, -52],
      ])
        L.enemy(x, z, "A", undefined, 8);
      L.spawns = [];
    },
    objectives: () => [
      {
        type: "destroy",
        ids: ["gb1", "gb2", "gb3"],
        text: "Sink the 3 gunboats (LMB machine gun · RMB rockets)",
      },
      {
        type: "reach",
        pos: [0, -30],
        r: 6,
        onFoot: true,
        minY: 6,
        text: "Tie up at the pontoon (E to leave the boat) and climb to the deck",
      },
      { type: "kill", group: "A", text: "Clear the platform" },
      { type: "interact", ids: ["route"], text: "Download the Kraken's patrol route" },
      { type: "reach", pos: [0, 116], r: 14, text: "Get back to the boat and run south" },
    ],
  },
  {
    name: "DEEP SILENCE",
    place: "Kraken Rock Sub Pen, Sahel Coast",
    time: "night",
    clock: "01:40",
    ground: "concrete",
    sea: true,
    start: [0, 150],
    yaw: 0,
    startVehicle: 0,
    style: ACT3_STYLE,
    brief: [
      "The route led to Kraken Rock: a Cold War submarine pen blasted into a coastal island. The Kraken sails at dawn with the Forge rockets aboard. Target: the accord ceremony on the Kharzan City waterfront.",
      "Manta's mini-sub gets you in. Dive (C), surface (SPACE). Below four metres the patrol boats cannot see you — but they will drop depth charges if you run shallow near them. Mind the mines in the channel.",
      "Get inside the pen and put torpedoes (left mouse) into the Kraken until she breaks. Right mouse pings sonar. Then get back to open water.",
    ],
    build(L) {
      L.subpen(0, -30);
      L.kraken("kraken", 0, -38);
      L.gunboat("pb1", -20, 40, 28, 6, 0, true);
      L.gunboat("pb2", 22, 70, 24, -7, 2, true);
      L.gunboat("pb3", 0, 14, 14, 5, 4, true);
      for (const [x, y, z] of [
        [-8, -6, 95],
        [10, -10, 90],
        [-14, -4, 70],
        [4, -12, 62],
        [16, -7, 50],
        [-6, -9, 38],
        [12, -3, 28],
        [-12, -14, 22],
      ])
        L.mine(x, y, z);
      L.shipwreck(30, 110, -0.4);
      L.kelp(-25, 90, 60, 25);
      L.kelp(25, 50, 50, 20);
      for (const [x, z] of [
        [-11.5, -55],
        [-11.5, -35],
        [11.5, -50],
        [11.5, -30],
        [-11.5, -22],
        [11.5, -20],
      ])
        L.enemy(x, z, "A", Math.PI, 1);
      L.spawns = [];
    },
    objectives: () => [
      { type: "reach", pos: [0, -2], r: 12, text: "Dive under the patrols and slip into the sub pen" },
      {
        type: "destroy",
        ids: ["kraken"],
        text: "Torpedo the Kraken (left mouse)",
        onComplete() {
          G.alarm = true;
          notice("KRAKEN BREAKING UP — GET OUT");
        },
      },
      { type: "reach", pos: [0, 114], r: 16, text: "Escape to open water" },
    ],
  },
);
STORY.push(
  {
    intro: [
      {
        from: [60, 14, 160],
        to: [30, 10, 90],
        look: [0, 8, -40],
        lines: [
          ["NARR", "Six weeks after the Kharzan peace accord. The war was over — on paper."],
          ["NARR", "Account 7731 was still paying. The money led to the sea."],
        ],
      },
      {
        from: [-40, 30, -10],
        to: [-20, 22, -70],
        look: [0, 10, -40],
        lines: [
          [
            "NOOR",
            "Ironclad, this is Overlord. Meet the Harbinger. Meridian Maritime refuels a submarine here — the Kraken.",
          ],
          [
            "MANTA",
            "Lieutenant Rook, navy. Call me Manta. That boat is a forty-year-old diesel hunter-killer. Quiet, nasty, and now it's carrying your rockets.",
          ],
          ["KARIM", "Then we find out where it's going. Ironclad moving."],
        ],
      },
    ],
    radio: {
      0: [
        [
          "MANTA",
          "Three gunboats on the perimeter. They'll come at you in circles — keep moving and give them the MG.",
        ],
      ],
      1: [
        [
          "NOOR",
          "Perimeter clear. Tie up at the pontoon and take the stairs — the control room is on the main deck.",
        ],
      ],
      2: [
        ["HARPOON", "You're a long way from the desert, soldier. Out here, the sea buries what I shoot."],
        ["MANTA", "That's Niko Vale — Harpoon. Ex-navy diver. Don't let him flank you on the deck."],
      ],
      3: [
        [
          "NOOR",
          "Deck is yours. The server is in the control room by the accommodation block. Pull the route.",
        ],
      ],
      4: [
        ["KARIM", "Route's downloading... it ends at a place called Kraken Rock."],
        [
          "MANTA",
          "A Cold War sub pen. If she's there, she sails at dawn. Get to the boat, Sergeant — the whole gulf heard that.",
        ],
      ],
    },
    outro:
      "The Harbinger burned behind them as the sun came up. The patrol route ended at Kraken Rock, an island pen built to hide submarines from satellites. The Kraken's next destination was written in a captain's hand on the last page: the Kharzan City waterfront, the morning of the accord ceremony.",
  },
  {
    intro: [
      {
        from: [30, 6, 190],
        to: [8, 3, 150],
        look: [0, 0, 120],
        lines: [
          ["NARR", "Kraken Rock. One hour forty minutes after midnight."],
          [
            "MANTA",
            "My little boat is yours, Sergeant. She's slow, she's quiet, and she carries four eels. Bring her back.",
          ],
        ],
      },
      {
        from: [0, 18, 60],
        to: [0, 10, 0],
        look: [0, 2, -30],
        lines: [
          [
            "TRIDENT",
            "This is Commander Idris Kane of the Kraken. To whoever is listening on this channel — the accord dies at sunrise.",
          ],
          ["NOOR", "Kane. Ex-navy, cashiered for selling sonar codes. He works for whoever pays most."],
          ["KARIM", "Then tonight nobody pays him. Diving."],
        ],
      },
    ],
    radio: {
      0: [
        [
          "MANTA",
          "Patrol boats with searchlights. Stay below four metres and they're blind. Shallow near them and they'll roll depth charges.",
        ],
      ],
      1: [
        [
          "MANTA",
          "You're in the pen. She's moored dead ahead. Put the eels into her — she'll need more than one.",
        ],
        ["TRIDENT", "Intruder in the pen! Crew to stations — cast off, cast off!"],
      ],
      2: [
        ["NOOR", "Kraken is breaking up! Secondary explosions — those are the rockets going with her!"],
        ["MANTA", "Then GO. Full ahead, keep her deep, and don't stop until the water turns blue."],
      ],
    },
    outro:
      "The Kraken went down in her own pen with the last of the Forge's rockets inside her. At sunrise the accord ceremony began on the Kharzan City waterfront, and nobody in the crowd knew how close it had come. Commander Kane was pulled from the water by a fishing boat and handed to Noor. He asked for a lawyer. Noor asked him about account 7731.",
  },
);
BOSSES.push(
  {
    name: 'NIKO "HARPOON" VALE',
    key: "HARPOON",
    hp: 700,
    tint: "#1e2a30",
    taunt: "You're a long way from the desert, soldier!",
  },
  null,
);
ALLIES.push([], []);
VEHICLES.push([["boat", 0, 150, Math.PI]], [["sub", 0, 150, Math.PI]]);

// ======================= ACT IV · THE BOARD =======================
const ACTS = {
  0: "ACT I · THE JACKAL'S WAR",
  4: "ACT II · THE TRAITOR",
  8: "ACT III · THE DEEP",
  10: "ACT IV · THE BOARD",
};
const ACT4_STYLE = {
  uniforms: ["#2e2f2c", "#3a3934", "#282a2c", "#44423c"],
  pants: ["#1e1f20", "#2a2a28"],
  gear: ["#1f2022", "#2c2b28"],
  tints: ["#6a6c6e", "#74746e"],
  camos: [["#3a3c3a", "#26282a", "#50504a", "#1a1c1e"]],
  helmet: 0.55,
  mask: 0.45,
  maskCols: ["#1b1b1b", "#3a3530"],
};
const extractHeli = (x, z) => () => {
  notice("VALKYRIE ON STATION");
  G.scene.add(G.L.heli(x, z));
  G.updaters.push(...G.L.updaters.splice(0));
};
MISSIONS.push(
  {
    name: "GRAND BAZAAR",
    place: "Souq Al-Nour, Kharzan City",
    time: "noon",
    clock: "12:40",
    ground: "concrete",
    start: [0, 96],
    yaw: 0,
    style: ACT4_STYLE,
    brief: [
      "Commander Kane's lawyer walked out of a coalition jail with a sealed envelope — Kane's confession, naming the Board. He is selling it today, in the middle of the busiest market in Kharzan City.",
      "The buyer is Silas Crowe, the Board's fixer, with a dozen contractors dressed as shoppers. Civilians have been cleared from the souq by a fake gas-leak alarm. You have minutes.",
      "Push down the market street, take the briefcase from Crowe in the old plaza, and hold until Valkyrie can land.",
    ],
    build(L) {
      L.road(0, 10, 10, 240);
      const street = { x0: -9, z0: -200, x1: 9, z1: 200 },
        plaza = { x0: -20, z0: -56, x1: 20, z1: -18 };
      // shop-houses wall to wall along the market street, then the rest of the old city behind them
      const cols = ["#d6c4a2", "#cdb48c", "#e0d2b4", "#c2a47c", "#b8a07e"];
      for (const sx of [-1, 1])
        for (let z = 74; z > -14; z -= 9.5) L.building(sx * 13.5, z, 7, 9, R(6, 12), { cols, enter: 0.3 });
      town(L, 0, -5, 62, 120, {
        keep: [{ x0: -17.5, z0: -14, x1: 17.5, z1: 200 }, street, plaza],
        minH: 5,
        maxH: 13,
        street: 2.5,
        cols,
      });
      for (let z = 58; z > -14; z -= 7) {
        L.stall(-6.2, z + R(-1, 1), Math.PI / 2);
        if (rnd() < 0.8) L.stall(6.2, z + R(-1, 1), -Math.PI / 2);
      }
      L.courtyard(0, -37, 30);
      L.minaret(15, -52, 28, false);
      L.clockTower(-15, -50, 18);
      L.table(0, -31, "case", "grab the confession briefcase"); // in front of the plaza statue
      for (const [x, z, r] of [
        [-3, 66, 0.2],
        [4, 24, -0.1],
        [-4, -4, 0.3],
      ])
        L.car(x, z, r);
      L.wreck(3, 40, 2.6);
      L.truck(-12, -26, 0.4, "#5a4a3a");
      L.bags(0, 8, 6, 0);
      L.bags(-8, -22, 4, 1);
      L.bags(8, -22, 4, 1);
      L.barrier(-3, 76, 0.3);
      L.barrier(3, 80, -0.2);
      props(L, 0, -37, 16, 10);
      props(L, 0, 20, 7, 14);
      L.wires(
        [80, 60, 40, 20, 0, -20].map((z) => [-7.5, z]),
        6.5,
      );
      L.wires(
        [80, 60, 40, 20, 0, -20].map((z) => [7.5, z]),
        6.5,
      );
      L.bannerOn(5);
      L.smokeColumn(-80, -60, 9);
      for (const [lx, lz] of [
        [-8, 50],
        [8, 30],
        [-8, 10],
        [-12, -30],
        [12, -44],
      ])
        L.lamp(lx, lz, false);
      for (let i = 0; i < 6; i++) {
        const p = L.free(0, -37, 14, 2.5);
        L.palm(p.x, p.z);
      }
      L.enemy(0, -42, "A"); // Crowe
      for (const [x, z] of [
        [-5, -40],
        [5, -40],
        [-3, 34],
        [3, 14],
        [-2, 0],
      ])
        L.enemy(x, z, "A");
      for (let i = 0; i < 9; i++) {
        const p = L.free(0, 0, 40, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.spawns = [
        [-40, -70],
        [40, -70],
        [0, -95],
        [-50, -20],
        [50, -20],
        [-45, 30],
        [45, 30],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 62], r: 9, text: "Enter the souq" },
      { type: "kill", group: "A", text: "Fight through the market to Crowe" },
      { type: "interact", ids: ["case"], text: "Grab the briefcase in the old plaza" },
      {
        type: "survive",
        time: 45,
        every: 9,
        n: 4,
        text: "Hold the plaza until Valkyrie can land",
        onStart() {
          notice("BOARD CONTRACTORS CLOSING IN");
        },
      },
      {
        type: "reach",
        pos: [0, -24],
        r: 9,
        text: "Board Valkyrie in the plaza",
        onStart: extractHeli(0, -22),
      },
    ],
  },
  {
    name: "RED RUNWAY",
    place: "Wadi Faris Airstrip, Southern Border",
    time: "dusk",
    clock: "19:05",
    ground: "sand",
    start: [8, 112],
    yaw: 0,
    startVehicle: 0,
    style: ACT4_STYLE,
    brief: [
      "Kane's confession names a private airstrip at Wadi Faris. Tonight a Board jet is fuelling there to fly one passenger out of the country — someone the Board cannot afford to lose.",
      "You get the Rhino tank. Shell the three fuel tanks so they cannot top the jet up, then leave the tank and clear the hangars on foot.",
      "Copy the flight plan from the hangar office. If the jet starts rolling, stop it — tank shells, grenades or a lot of rifle rounds. It must not take off.",
    ],
    build(L) {
      L.road(-30, -30, 24, 260, T.concrete);
      const line = mat("#e8e4d8", 0.9);
      for (let z = 80; z > -150; z -= 14) L.box(-30, 0.04, z, 0.6, 0.06, 7, line, false);
      L.road(2, 20, 10, 50);
      L.road(30, 60, 8, 120);
      L.building(30, -30, 26, 20, 11, { cols: ["#8a877e"], tex: T.metal, plain: true });
      L.building(30, -62, 22, 18, 10, { cols: ["#7e7a70"], tex: T.metal, plain: true });
      L.building(30, 14, 7, 7, 15, { cols: ["#c9c2b2"], plain: true });
      L.box(30, 15.8, 14, 8.4, 2.4, 8.4, mat("#1a2830", 0.1, 0.7), false);
      L.box(30, 17.2, 14, 9, 0.4, 9, mat("#5a5a56", 0.6, 0.4), false);
      L.mast(42, 24, 34);
      L.table(30, -18.6, "log", "copy the flight plan");
      L.fuelTank("f1", 58, 4);
      L.fuelTank("f2", 60, -12);
      L.fuelTank("f3", 58, -28);
      L.pipe([
        [54, 0.6, 4],
        [50, 0.6, -12],
        [54, 0.6, -28],
      ]);
      L.jet("jet", -30, 40);
      L.container(14, -44, 0);
      L.container(14, -50, 0, undefined, 2.6);
      L.truck(12, -8, 0.4, "#4a4536");
      L.truck(46, 40, -0.3, "#4a4536");
      L.car(18, 30, 1.2);
      L.wreck(-6, -80, 1.1);
      L.bags(16, -22, 6, 1);
      L.bags(16, -38, 5, 1);
      L.barrier(26, 72, 0.2);
      L.barrier(34, 74, -0.1);
      props(L, 30, -46, 20, 16);
      for (const [lx, lz] of [
        [-16, 40],
        [-16, 0],
        [-16, -40],
        [-16, -80],
        [18, -18],
        [18, -50],
      ])
        L.lamp(lx, lz);
      L.wires([110, 80, 50, 20].map((z) => [36, z]));
      for (let i = 0; i < 50; i++) {
        const x = R(-130, 130),
          z = R(-130, 130);
        if (x > -50 && x < 72 && z < 100) continue;
        rnd() < 0.45 ? L.palm(x, z) : L.rock(x, z, R(0.6, 2.8), "#a08a68", true);
      }
      L.smokeColumn(-110, 60, 8);
      L.enemy(30, -40, "A"); // Hawk
      for (let i = 0; i < 13; i++) {
        const p = L.free(28, -34, 22, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.heli(60, 90);
      L.spawns = [
        [70, -70],
        [-10, -100],
        [80, 30],
        [60, -90],
        [-60, -40],
        [0, -120],
      ];
    },
    objectives: () => [
      { type: "destroy", ids: ["f1", "f2", "f3"], text: "Shell the 3 fuel tanks with the tank cannon" },
      {
        type: "reach",
        pos: [20, -18],
        r: 10,
        onFoot: true,
        text: "Leave the tank (E) and move on the hangars",
      },
      { type: "kill", group: "A", text: "Clear the hangars" },
      { type: "interact", ids: ["log"], text: "Copy the flight plan in the hangar office" },
      {
        type: "destroy",
        ids: ["jet"],
        text: "The jet is rolling — stop it before it takes off!",
        onStart() {
          G.jetGo = true;
          notice("JET TAXIING");
          spawnWave(5);
        },
      },
      { type: "reach", pos: [60, 90], r: 9, text: "Get to the extraction helicopter" },
    ],
  },
  {
    name: "LAST LIGHT",
    place: "Villa Serein, Lake Aurel",
    time: "night",
    clock: "03:10",
    ground: "dirt",
    start: [0, 96],
    yaw: 0,
    flashlight: true,
    alarm: {
      n: 8,
      radio: [
        ["NOOR", "You're blown, Karim — the whole villa is waking up. Get the ledger and get her out!"],
      ],
    },
    style: ACT4_STYLE,
    brief: [
      "The flight plan had one passenger: M. Devereux. Silk did not die at the Forge. She walked out of the fire and into the Board's protection, and tonight she is at their lake villa across the border.",
      "We have no authority here. Go in quiet — suppressed rifle, flashlight off, no alarms. Copy the Board's ledger from the study, then detain Devereux and walk her to the boathouse LZ.",
      "Her bodyguard is Anton Kral, called Cerberus. He does not sleep. This is the final mission of the campaign.",
    ],
    build(L) {
      waterPlane(L, 700, 300, 0, -230, "#0a1620");
      L.blocker(0, -82, 600, 4, 1.5);
      const wc = "#e6dfd0",
        cz = -30,
        hs = 34;
      L.wall(0, cz - hs, hs * 2, 0.6, 3, wc);
      L.wall(-hs, cz, 0.6, hs * 2, 3, wc);
      L.wall(hs, cz, 0.6, hs * 2, 3, wc);
      L.wall(-19, cz + hs, 30, 0.6, 3, wc);
      L.wall(19, cz + hs, 30, 0.6, 3, wc);
      L.building(0, -48, 24, 14, 8, { cols: [wc], enter: 0 });
      L.building(-16, -42, 9, 10, 5, { cols: ["#ddd5c4"], enter: 1 });
      L.building(17, -40, 9, 12, 5, { cols: ["#ddd5c4"], enter: 0 });
      L.box(0, 8.3, -48, 25, 0.6, 15, mat("#6a3a2a", 0.8), false);
      L.courtyard(0, -24, 26);
      const pool = mat("#2a7aa0", 0.05, 0.2);
      L.box(0, 0.05, -24, 10, 0.1, 5, pool, false);
      // second mirror in this level (the harbour is the first), so only on ULTRA+
      const pm =
        quality !== "HIGH" && makeMirror(new THREE.PlaneGeometry(9.8, 4.8), "#1d5a78", { ripple: 0.006 });
      if (pm) (pm.position.set(0, 0.105, -24), L.deco(pm));
      L.table(-8, -34, "ledger", "copy the Board's ledger");
      L.shed(-60, -66);
      L.box(-60, 0.4, -76, 6, 0.3, 10, texMat(T.wood, "#6a4a30", [2, 2]));
      for (const [px, pz] of [
        [-10, -14],
        [10, -14],
        [-24, -24],
        [24, -24],
        [-26, -6],
        [26, -6],
      ])
        L.palm(px, pz);
      for (const [lx, lz] of [
        [-6, 6],
        [6, 6],
        [-20, -20],
        [20, -20],
        [0, -36],
        [-30, -60],
        [-50, -60],
      ])
        L.lamp(lx, lz);
      L.car(-8, 14, 0.2);
      L.car(8, 16, -0.3);
      L.truck(22, 18, 0.1, "#1c1c1c");
      for (let i = 0; i < 55; i++) {
        const x = R(-130, 130),
          z = R(-80, 130);
        if (Math.abs(x) < 42 && z < 10 && z > -72) continue;
        rnd() < 0.6 ? L.deadTree(x, z) : L.rock(x, z, R(0.6, 2.6), "#575048", true);
      }
      L.enemy(10, -36, "A"); // Cerberus
      L.enemy(-5, 6, "A", 0);
      L.enemy(5, 6, "A", 0);
      for (let i = 0; i < 10; i++) {
        const p = L.free(0, -30, 30, 2);
        L.enemy(p.x, p.z, "A");
      }
      L.hostage = [14, -30.5];
      L.interacts.hostage = {
        pos: new V3(14, 0, -29.6),
        label: "detain Mara Devereux",
        hold: 2,
        prog: 0,
        done: false,
        onDone() {
          G.hostage.follow = true;
          notice("DEVEREUX IN CUSTODY");
        },
      };
      L.heli(-60, -60);
      L.spawns = [
        [-60, 40],
        [60, 40],
        [70, -40],
        [-80, -20],
        [0, 90],
        [50, 80],
      ];
    },
    objectives: () => [
      { type: "reach", pos: [0, 26], r: 8, text: "Reach the villa gate unseen" },
      { type: "interact", ids: ["ledger"], text: "Copy the Board's ledger in the study" },
      { type: "interact", ids: ["hostage"], text: "Detain Mara Devereux in the east wing" },
      {
        type: "escort",
        pos: [-60, -60],
        r: 9,
        text: "Walk Devereux to the boathouse LZ",
        onStart() {
          notice("BOARD SECURITY RESPONDING");
          spawnWave(8);
        },
      },
    ],
  },
);
STORY.push(
  {
    intro: [
      {
        from: [0, 30, 120],
        to: [0, 14, 60],
        look: [0, 4, -20],
        lines: [
          [
            "NARR",
            "Kharzan City, three months after the accord. The souq had reopened. Life was coming back.",
          ],
          ["NARR", "Kane's confession was for sale — and the Board had sent its fixer to buy it."],
        ],
      },
      {
        from: [-24, 10, -10],
        to: [-10, 6, -30],
        look: [0, 2, -37],
        lines: [
          [
            "NOOR",
            "Overlord to Ironclad. Silas Crowe is in the old plaza. The briefcase is on the table in front of him.",
          ],
          ["CROWE", "Gas leak, they said. Nobody in the market. Perfect — nobody to see me close the deal."],
          ["KARIM", "Then let's ruin his afternoon. Ironclad, push down the street."],
        ],
      },
    ],
    radio: {
      0: [["MALIK", "Stalls on both sides — watch the rooftops, they love the high ground."]],
      1: [
        ["CROWE", "Ironclad? Here? Somebody in that coalition talks too much."],
        ["REYES", "That's Crowe, in the plaza! Grey suit, rifle — not a shopper."],
      ],
      2: [["NOOR", "Crowe is down. Get the briefcase before his people regroup."]],
      3: [
        ["KARIM", "Got it. Kane's handwriting, a lot of names... and an airstrip."],
        ["VALKYRIE", "Hornet inbound. The plaza is too hot to land — keep them off it for me."],
      ],
      4: [["VALKYRIE", "Coming down in the plaza. Don't keep me waiting, Sergeant."]],
    },
    outro:
      "The confession was twelve pages long. It named a retired general, two shipping magnates, a banker in a neutral capital — the Board. And on the last page, in Kane's shaking hand: a private airstrip at Wadi Faris, and a flight booked for tonight.",
  },
  {
    intro: [
      {
        from: [100, 20, 140],
        to: [60, 12, 100],
        look: [-30, 3, 30],
        lines: [
          ["NARR", "Wadi Faris. A strip of asphalt in the desert that appears on no map."],
          [
            "NOOR",
            "One jet on the apron, fuel trucks, a dozen contractors. Somebody important is leaving tonight.",
          ],
        ],
      },
      {
        from: [-60, 8, 60],
        to: [-40, 5, 50],
        look: [-30, 2, 40],
        lines: [
          [
            "HAWK",
            "Tanks topped up in twenty minutes, then we're wheels up. Tell the passenger to stay in the cabin.",
          ],
          ["KARIM", "Twenty minutes. Rhino's warm. Let's take their fuel first."],
        ],
      },
    ],
    radio: {
      0: [["NOOR", "Three fuel tanks east of the hangars. Shell them and that jet goes nowhere far."]],
      1: [["NOOR", "Fuel is burning. Leave the Rhino and take the hangars on foot."]],
      2: [
        ["HAWK", "Ironclad! Get the passenger aboard — we go now, fuel or no fuel!"],
        ["MALIK", "That's the pilot, Hawk. Ex-air force, now flies for the Board."],
      ],
      3: [["NOOR", "The flight plan is on the terminal by the hangar door. Copy it."]],
      4: [
        ["KARIM", "Passenger manifest: M. Devereux. Noor... that's Silk."],
        ["NOOR", "Silk is dead! — Karim, the jet's moving! Stop that plane!"],
      ],
      5: [["VALKYRIE", "Jet's burning on the runway. Nice. Your ride's at the north pad."]],
    },
    outro:
      "The jet burned at the end of the runway. The cabin was empty — the passenger had never boarded. But the flight plan had a second leg, filed under the same name: Villa Serein, on Lake Aurel, just across the border. Mara 'Silk' Devereux was alive, and the Board was hiding her.",
  },
  {
    intro: [
      {
        from: [40, 12, 130],
        to: [20, 7, 70],
        look: [0, 4, -30],
        lines: [
          ["NARR", "Lake Aurel. A neutral country. No war, no Ironclad — officially."],
          [
            "NOOR",
            "This is off every book we have, Karim. If they catch you here, the coalition never heard of you.",
          ],
        ],
      },
      {
        from: [26, 5, -18],
        to: [18, 3, -28],
        look: [12, 1.5, -36],
        lines: [
          ["SILK", "They will come for me, Anton. Ironclad always comes."],
          ["CERBERUS", "Let them. This house has one way in, and I am standing in it."],
          ["KARIM", "Two ways, actually. Ironclad moving — quiet."],
        ],
      },
    ],
    radio: {
      0: [["NOOR", "Gate guards ahead. Lights off, suppressed shots only — keep it quiet."]],
      1: [["NOOR", "The study is in the west wing, left of the pool. The ledger is on the desk terminal."]],
      2: [
        ["KARIM", "Ledger copied. Accounts, names, dates — everything the Board ever paid for."],
        ["NOOR", "Devereux is in the east wing. Bring her out alive. She's the only one who can testify."],
      ],
      3: [
        ["SILK", "Sergeant Karim. You really don't know when to stop."],
        ["KARIM", "Never had a reason to. Walk."],
        ["CERBERUS", "Nobody takes her! Every man to the boathouse!"],
      ],
    },
    outro:
      "Valkyrie lifted off over the black water with Mara Devereux in the back, cuffed and silent. Two weeks later she testified in a closed court for nine hours. The Board's ledger did the rest: a general arrested at his country club, two shipping companies frozen, a bank in a neutral capital closed overnight. Account 7731 finally stopped paying.",
  },
);
BOSSES.push(
  {
    name: 'SILAS "CROWE" MERRICK',
    key: "CROWE",
    hp: 650,
    tint: "#3a3a3e",
    taunt: "You're interrupting a business meeting!",
  },
  {
    name: 'RAINER "HAWK" STOLZ',
    key: "HAWK",
    hp: 650,
    tint: "#3e3a30",
    taunt: "I've flown out of worse places than this!",
  },
  {
    name: 'ANTON "CERBERUS" KRAL',
    key: "CERBERUS",
    hp: 850,
    tint: "#202224",
    taunt: "You came a long way to die, soldier.",
  },
);
ALLIES.push(["MALIK", "REYES"], ["MALIK"], []);
VEHICLES.push(
  [],
  [
    ["tank", 8, 112, PI],
    ["jeep", -4, 112, PI],
  ],
  [],
);

// Older missions gain a weapons-cache side job: [mission, objective slot, search area, radio]
const CACHES = {
  0: [
    3,
    [0, -5, 36],
    [["NOOR", "Karim, the Jackal's people stored rifles in the village. Blow the cache before you leave."]],
  ],
  1: [
    2,
    [0, -15, 22],
    [["MALIK", "Crates of rifles by the wall — that's how they arm the patrols. Rig it."]],
  ],
  2: [
    3,
    [0, -25, 25],
    [["NOOR", "Before you exfil: there's an ammo dump inside the fence. Leave them nothing."]],
  ],
  4: [4, [22, 2, 16], [["REYES", "Viper's men cached weapons at the checkpoint. One charge should do it."]]],
  6: [3, [0, -12, 22], [["NOOR", "Black Meridian rifles stacked by the presses. Destroy them first."]]],
  7: [
    4,
    [0, -26, 26],
    [["KARIM", "His last loyalists will go for that arms cache. Blow it before they reach it."]],
  ],
};
MISSIONS.forEach((m, i) => {
  const cache = CACHES[i];
  if (!cache) return;
  const [at, [cx, cz, half], line] = cache,
    build = m.build,
    objs = m.objectives,
    st = STORY[i],
    radio = {};
  m.build = (L) => {
    build(L);
    const p = L.free(cx, cz, half, 2.5);
    L.cache("cache", p.x, p.z);
  };
  m.objectives = () => {
    const list = objs();
    list.splice(at, 0, { type: "interact", ids: ["cache"], text: "Destroy the weapons cache (plant C4)" });
    return list;
  };
  // shift the scripted radio lines so each still plays on its own objective
  for (const [k, v] of Object.entries(st.radio)) radio[+k >= at ? +k + 1 : k] = v;
  radio[at] = line;
  st.radio = radio;
});
MISSIONS.forEach((m, i) => {
  const st = STORY[i],
    of = m.objectives;
  m.intro = st.intro;
  m.outro = st.outro;
  m.vehicles = VEHICLES[i];
  m.boss = BOSSES[i];
  m.allies = ALLIES[i];
  m.objectives = () =>
    of().map((o, j) =>
      Object.assign(
        o,
        { radio: st.radio[j] },
        o.type === "waves" && st.waveRadio ? { waveRadio: st.waveRadio, waveBoss: st.waveBoss } : {},
      ),
    );
});

const CHAR = {
  NARR: { n: "", c: "#d8d4c8", p: 0.9, r: 0.95 },
  KARIM: { n: "SGT. KARIM", c: "#e8b84a", p: 0.8, r: 1 },
  NOOR: { n: "CAPT. NOOR", c: "#7fc8ff", p: 1.2, r: 1.02, f: 1 },
  HADDAD: { n: "KESTREL", c: "#9fe07a", p: 1, r: 1.1 },
  JACKAL: { n: "THE JACKAL", c: "#ff6a5a", p: 0.45, r: 0.85 },
  VARGA: { n: "DR. VARGA", c: "#e0a0ff", p: 1.35, r: 1.05, f: 1 },
};
Object.assign(CHAR, {
  MALIK: { n: "CPL. MALIK", c: "#6fd0c0", p: 0.85, r: 0.95 },
  REYES: { n: "SPC. REYES", c: "#ffb3c7", p: 1.3, r: 1.08, f: 1 },
  QADIR: { n: "SCORPION", c: "#ff9a4a", p: 0.6, r: 0.95 },
  VOSS: { n: "DRAGAN VOSS", c: "#c0c8d8", p: 0.55, r: 0.9 },
  KAEL: { n: "IRON WOLF", c: "#ff4a3a", p: 0.4, r: 0.85 },
  VALKYRIE: { n: "VALKYRIE", c: "#8fe6d6", p: 1.15, r: 1.05, f: 1 },
  BRANDT: { n: "MAJ. BRANDT", c: "#b8c4a0", p: 0.7, r: 0.95 },
  VIPER: { n: "VIPER", c: "#ffcf4a", p: 0.65, r: 1.0 },
  SILK: { n: "SILK", c: "#e0a8d0", p: 1.05, r: 0.92, f: 1 },
  OKAFOR: { n: "PVT. OKAFOR", c: "#a8d88a", p: 0.75, r: 1 },
  SATO: { n: "PVT. SATO", c: "#a8d88a", p: 0.95, r: 1.05 },
  DIAZ: { n: "CPL. DIAZ", c: "#a8d88a", p: 0.7, r: 1 },
  ROY: { n: "PVT. ROY", c: "#a8d88a", p: 1.05, r: 1.08 },
  ARMOR: { n: "RHINO-2", c: "#d8c87a", p: 0.7, r: 0.95 },
  EAGLE: { n: "EAGLE-1", c: "#8fd0ff", p: 1.1, r: 1.05, f: 1 },
  CROWE: { n: "CROWE", c: "#c8c8b0", p: 0.75, r: 1.05 },
  HAWK: { n: "HAWK", c: "#ffb070", p: 0.9, r: 1.08 },
  CERBERUS: { n: "CERBERUS", c: "#ff5050", p: 0.35, r: 0.85 },
});
let voiceOn = true;
try {
  voiceOn = localStorage.getItem("if_voice") !== "off";
} catch {}
function speak(who, text) {
  if (!voiceOn || !window.speechSynthesis) return;
  const ch = CHAR[who],
    u = new SpeechSynthesisUtterance(text);
  u.pitch = ch.p;
  u.rate = ch.r;
  const vs = speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang)),
    fem = vs.filter((v) =>
      /female|zira|samantha|victoria|karen|susan|hazel|libby|aria|jenny|fiona|moira/i.test(v.name),
    ),
    male = vs.filter((v) => !fem.includes(v));
  const pool = ch.f ? (fem.length ? fem : vs) : male.length ? male : vs;
  if (pool.length) u.voice = pool[Object.keys(CHAR).indexOf(who) % pool.length];
  speechSynthesis.speak(u);
}
const DOSSIER = [
  {
    k: "KARIM",
    name: "SGT. RAFI KARIM",
    call: '"IRONCLAD-2"',
    role: "Squad leader · Task Force Ironclad (you)",
    age: "31",
    origin: "Chattogram, Bangladesh",
    bio: [
      "Grew up on the docks of Chattogram, unloading cargo ships with his father before dawn and studying at night. Joined the army at nineteen.",
      "Served two UN peacekeeping tours in Kharzan before the ceasefire collapsed. He learned the language, ate in the villages, and knew many of the families the Jackal later drove out.",
      "Recruited into Task Force Ironclad after carrying two wounded soldiers four kilometres through enemy lines during the Battle of Sarif Pass.",
    ],
    traits:
      'Calm under fire, stubborn, quietly funny. Refuses to leave anyone behind — the one order he has never followed is "fall back without them."',
    missions: "All missions",
    quote: "Nobody gets left in the sand. Not today.",
  },
  {
    k: "NOOR",
    name: "CAPT. AYESHA NOOR",
    call: '"OVERLORD"',
    role: "Intelligence officer · mission commander",
    age: "36",
    origin: "Toronto, Canada (Kharzani refugee family)",
    bio: [
      "Born in Toronto to parents who fled Kharzan with nothing but a suitcase of photographs. Studied signals intelligence and graduated top of her class.",
      "Built the network of informants inside Kharzan that gives Ironclad its eyes. She has listened to more of the Jackal's intercepted calls than anyone alive.",
      "Her uncle's village was burned by the Jackal's militia in the first month of the war. She has never mentioned it on the radio.",
    ],
    traits: "Precise and cold on the radio, warm off it. Trusts data before people — except for Karim.",
    missions: "All missions (radio)",
    quote: "Intelligence wins wars. Courage just finishes them.",
  },
  {
    k: "HADDAD",
    name: "LT. OMAR HADDAD",
    call: '"KESTREL"',
    role: "Helicopter pilot",
    age: "34",
    origin: "Kharzan City, Kharzan",
    bio: [
      "Flew medical evacuation helicopters for the Kharzani Red Crescent before the war. When the city hospitals were shelled, he volunteered for Ironclad the same day.",
      "Has a six-year-old daughter, Mira, and talks about her on every single flight. Keeps her drawing of a bird taped to his cockpit.",
      "Shot down over Old Town while evacuating civilians in the final mission.",
    ],
    traits: "Talks constantly, jokes under pressure, never late. Fearless in the air, terrified of spiders.",
    missions: "Missions 1–4",
    quote: "Kestrel is never late. Kestrel is fashionably on time.",
  },
  {
    k: "MALIK",
    name: "CPL. TARIQ MALIK",
    call: '"HAWK"',
    role: "Designated marksman · AI squadmate",
    age: "28",
    origin: "Birmingham, United Kingdom",
    bio: [
      "A national-level competition shooter who joined the army after a recruiter watched him hit a target at 900 metres in a crosswind.",
      "Lost his spotter and best friend in an ambush two years ago. Since then he hates working alone — though he will never admit it.",
      "Fights beside you in missions 1–3: he picks targets carefully and almost never misses.",
    ],
    traits: "Quiet, patient, dry sense of humour. Counts every shot he fires out loud.",
    missions: "Missions 1–3 (fights with you)",
    quote: "One shot. One less problem.",
  },
  {
    k: "REYES",
    name: "SPC. SOFIA REYES",
    call: '"PATCH"',
    role: "Combat medic & demolitions · AI squadmate",
    age: "26",
    origin: "Cebu, Philippines",
    bio: [
      "A nursing student who joined the military after working typhoon relief and realising she was calm when everyone else panicked.",
      'Doubles as the team\'s explosives expert because, in her words, "bandages and bombs are both about timing."',
      "Keeps a small notebook with the name of every person she has ever treated. It is almost full.",
    ],
    traits: "Fast-talking, cheerful, terrifyingly fearless. Fires short, aggressive bursts.",
    missions: "Missions 1 and 3 (fights with you)",
    quote: "Hold still. This is either going to sting or explode.",
  },
  {
    k: "VARGA",
    name: "DR. LENA VARGA",
    call: "CIVILIAN",
    role: "UN radar engineer · hostage",
    age: "44",
    origin: "Budapest, Hungary",
    bio: [
      "Designed the civilian air-traffic radar for Kharzan's airports under a UN programme. Her system safely landed thousands of aid flights.",
      "Kidnapped because Project Ember is built on her designs. She deliberately sabotaged the targeting code and lied about why it would not work.",
      "After her rescue she gives Ironclad the exact weak points of the Hadar Ridge towers.",
    ],
    traits: "Brilliant, sarcastic, braver than she believes. Hates guns, loves bad coffee.",
    missions: "Missions 2–3",
    quote: "I built it to land planes, not to blind them.",
  },
  {
    k: "JACKAL",
    name: "VIKTOR RASUL",
    call: '"THE JACKAL"',
    role: "Warlord · main antagonist",
    age: "52",
    origin: "Qasr, Northern Kharzan",
    bio: [
      "A former colonel of Kharzan's army. When the ceasefire collapsed he took the northern garrisons, their weapons and their soldiers, and declared himself protector of the north.",
      "Controls the smuggling routes across the border. Uses radio intercepts to taunt his enemies — he wants them to know he is listening.",
      "His voice is scarred from a chemical burn. No coalition soldier has ever seen his face.",
    ],
    traits: "Patient, theatrical, ruthless. Plans in years, not days.",
    missions: "All missions (voice) · final boss of Mission 8 (1300 HP)",
    quote: "Every border is just a line someone was too afraid to cross.",
  },
  {
    k: "QADIR",
    name: "FARIS QADIR",
    call: '"THE SCORPION"',
    role: "Courier & enforcer · boss of Mission 1",
    age: "39",
    origin: "Al-Rahim, Kharzan",
    bio: [
      "A smuggler who knows every trail through the desert. He carries the Jackal's secrets between militia cells.",
      "Holds Al-Rahim village through fear. Wears a red scarf so the villagers always know when he is watching.",
      "Boss fight: 450 HP, heavier armour and better aim than normal fighters.",
    ],
    traits: "Cruel, proud, loud. Believes the desert protects him.",
    missions: "Mission 1",
    quote: "The desert keeps my secrets. So will you.",
  },
  {
    k: "VOSS",
    name: "DRAGAN VOSS",
    call: "BLACK MERIDIAN",
    role: "PMC commander · boss of Mission 3",
    age: "47",
    origin: "Unknown — holds five passports",
    bio: [
      "A former special forces officer who now runs Black Meridian, a private military company that sells protection to the highest bidder.",
      "Has worked for — and betrayed — three governments. Was hired by the Jackal to guard the Ember radar towers on Hadar Ridge.",
      "Boss fight: 700 HP, dark armour, commands well-trained contractors.",
    ],
    traits: 'Cold, professional, contemptuous of "idealists." Reads his enemies\' files before every job.',
    missions: "Mission 3",
    quote: "I do not take sides. I take payment.",
  },
  {
    k: "KAEL",
    name: "BASHIR KAEL",
    call: '"IRON WOLF"',
    role: "Shock-troop commander · boss of Mission 4",
    age: "35",
    origin: "Outskirts of Kharzan City",
    bio: [
      "A former underground fighter turned commander of the Jackal's shock troops. Leads every assault from the front.",
      "Leads the final wave against Karim at the Old Town crash site.",
      "Boss fight: 900 HP, the toughest enemy of Act I.",
    ],
    traits: "Brutal, fearless, loyal to the Jackal above all.",
    missions: "Mission 4 (final wave)",
    quote: "Walls fall. Men fall. I do not.",
  },
  {
    k: "VALKYRIE",
    name: "CAPT. SANA IQBAL",
    call: '"VALKYRIE"',
    role: "Helicopter pilot · Act II",
    age: "29",
    origin: "Lahore, Pakistan",
    bio: [
      "A search-and-rescue pilot who has flown in sandstorms, monsoons and mountain blizzards. She volunteered to replace Kestrel the day after Old Town.",
      "Never met Omar Haddad, but read every one of his flight logs before her first mission. She keeps his habit of being exactly on time.",
      "Wounded at Port Sahel; talks Karim through flying the Hornet himself in Mission 7.",
    ],
    traits: "Dry humour, perfect calm on the radio, hates being called 'ma'am'.",
    missions: "Missions 5–8",
    quote: "I don't do late. I don't do lost. Get in.",
  },
  {
    k: "BRANDT",
    name: "MAJ. ELIAS BRANDT",
    call: "COALITION LIAISON",
    role: "Liaison officer to Overlord",
    age: "44",
    origin: "Hamburg, Germany",
    bio: [
      "Staff officer attached to Task Force Ironclad as the link between field teams and coalition headquarters.",
      "Sits in on every briefing and always asks for the full operation timetable — 'for coordination'.",
      "Rarely seen in the field. His reports are always on time and always perfectly accurate.",
    ],
    traits: "Polite, precise, forgettable. Nobody can remember him ever being wrong.",
    missions: "Act II",
    quote: "Information is only dangerous in the wrong hands.",
  },
  {
    k: "VIPER",
    name: "TARIQ HASSAN",
    call: '"VIPER"',
    role: "Arms smuggler · boss of Mission 5",
    age: "41",
    origin: "Port Sahel, Kharzan",
    bio: [
      "A dock worker who became the Jackal's quartermaster. Moves weapons by truck, boat and bribe.",
      "Commands the Route 9 checkpoint personally whenever a big shipment goes through.",
      "Boss fight: 600 HP. Fights from behind cover and calls in his escort.",
    ],
    traits: "Greedy, loud, nervous under pressure. Loyal only to the next payment.",
    missions: "Mission 5",
    quote: "Everything has a price. Even you, Sergeant.",
  },
  {
    k: "SILK",
    name: "MARA DEVEREUX",
    call: '"SILK"',
    role: "Black Meridian director · boss of Mission 7",
    age: "45",
    origin: "Marseille, France",
    bio: [
      "Took control of Black Meridian after Dragan Voss died on Hadar Ridge. Turned the company from guards-for-hire into weapons manufacturers.",
      "Runs the Forge in the Zahra Mountains, building guided rockets from Dr. Varga's stolen guidance designs.",
      "Boss fight: 800 HP, heavily armoured, never fights without her contractors.",
    ],
    traits: "Elegant, cold, always calculating the exit. Sells information as easily as weapons.",
    missions: "Mission 7",
    quote: "Wars end. Contracts don't.",
  },
];
function sub(who, text) {
  const ch = CHAR[who],
    el = $("sub");
  el.innerHTML = (ch.n ? `<b style="color:${ch.c}">${ch.n}</b>` : "") + text;
  el.style.fontStyle = ch.n ? "normal" : "italic";
  el.style.opacity = 1;
}
const radioQ = [];
let radioT = 0;
function radio(lines) {
  radioQ.push(...lines);
}
function updateRadio(dt) {
  if (radioT > 0) {
    radioT -= dt;
    if (radioT <= 0 && !radioQ.length) $("sub").style.opacity = 0;
    return;
  }
  if (radioQ.length) {
    const [w, t] = radioQ.shift();
    sub(w, t);
    speak(w, t);
    radioT = Math.max(3, t.length * 0.07);
  }
}
function playCutscene(shots, done) {
  for (const s of shots) {
    let t = 0;
    s.times = s.lines.map(([, txt]) => {
      const st = t;
      t += Math.max(3.2, txt.length * 0.068);
      return st;
    });
    s.dur = t;
  }
  G.state = "cutscene";
  MUSIC && MUSIC.setMode("cine", 2);
  G.cs = { shots, i: 0, t: 0, li: -1, done };
  show(null);
  $("hud").classList.add("hidden");
  $("cine").classList.add("on");
  radioQ.length = 0;
  radioT = 0;
  const M = G.mission,
    ct = $("cineTitle");
  ct.innerHTML = `<b>${M.name}</b><span>${M.place.toUpperCase()} · ${M.clock}</span>`;
  ct.style.opacity = 1;
  setTimeout(() => (ct.style.opacity = 0), 3500);
}
function endCutscene() {
  const cs = G.cs;
  if (!cs) return;
  G.cs = null;
  window.speechSynthesis && speechSynthesis.cancel();
  $("cine").classList.remove("on");
  $("cineTitle").style.opacity = 0;
  $("sub").style.opacity = 0;
  cs.done();
}
function updateCutscene(dt) {
  const cs = G.cs,
    s = cs.shots[cs.i];
  cs.t += dt;
  const k = clamp(cs.t / s.dur, 0, 1),
    e = k * k * (3 - 2 * k);
  camera.position.set(...s.from).lerp(_v.set(...s.to), e);
  camera.lookAt(_v2.set(...s.look).lerp(_d.set(...(s.lookTo || s.look)), e));
  G.csFocus = camera.position.distanceTo(_v2);
  let li = 0;
  s.times.forEach((st, i) => {
    if (cs.t >= st) li = i;
  });
  if (li !== cs.li) {
    cs.li = li;
    const [w, t] = s.lines[li];
    sub(w, t);
    window.speechSynthesis && speechSynthesis.cancel();
    speak(w, t);
  }
  if (cs.t >= s.dur) {
    cs.i++;
    cs.t = 0;
    cs.li = -1;
    if (cs.i >= cs.shots.length) endCutscene();
  }
}

// ---------------- REAL SOLDIER MODEL ----------------
let SOLDIER = null;
// ---------------- ASSAULT RIFLE (shared by viewmodel, allies and menu hero) ----------------
// Built barrel-forward along -Z, in metres. The optic window centre sits at y = 0.078.
function buildAR() {
  const g = new THREE.Group(),
    metal = (MAT.arMetal ||= new THREE.MeshStandardMaterial({
      color: "#2a2c2e",
      roughness: 0.42,
      metalness: 0.75,
    })),
    poly = (MAT.arPoly ||= new THREE.MeshStandardMaterial({
      color: "#7a6a50", // flat dark earth furniture
      roughness: 0.82,
      metalness: 0.02,
    })),
    dark = (MAT.arDark ||= new THREE.MeshStandardMaterial({
      color: "#0c0c0d",
      roughness: 0.6,
      metalness: 0.4,
    }));
  const box = (w, h, d, x, y, z, m, r = 0.004, rx = 0) => {
    const me = new THREE.Mesh(
      geo(`arb${w}_${h}_${d}_${r}`, () => new RoundedBoxGeometry(w, h, d, 2, r)),
      m,
    );
    me.position.set(x, y, z);
    me.rotation.x = rx;
    me.castShadow = true;
    g.add(me);
    return me;
  };
  const cyl = (r1, r2, l, x, y, z, m, seg = 16) => {
    const me = new THREE.Mesh(
      geo(`arc${r1}_${r2}_${l}_${seg}`, () => new THREE.CylinderGeometry(r1, r2, l, seg)),
      m,
    );
    me.rotation.x = Math.PI / 2;
    me.position.set(x, y, z);
    me.castShadow = true;
    g.add(me);
    return me;
  };
  // receivers
  box(0.052, 0.05, 0.28, 0, 0.02, 0.02, metal);
  box(0.048, 0.046, 0.2, 0, -0.026, 0.04, metal);
  box(0.044, 0.05, 0.07, 0, -0.062, -0.03, metal);
  box(0.003, 0.018, 0.05, 0.027, 0.024, 0.0, dark, 0.001); // ejection port
  cyl(0.008, 0.008, 0.03, 0.03, 0.03, 0.06, metal, 8).rotation.set(0, 0, Math.PI / 2); // forward assist
  box(0.05, 0.008, 0.02, 0, 0.048, 0.15, metal, 0.002); // charging handle
  box(0.012, 0.004, 0.07, 0, -0.056, 0.065, metal, 0.001); // trigger guard
  box(0.006, 0.02, 0.006, 0, -0.05, 0.06, dark, 0.001); // trigger
  // free-float handguard with M-LOK slots
  cyl(0.03, 0.03, 0.3, 0, 0.012, -0.33, metal, 8);
  for (const s of [-1, 1])
    for (let i = 0; i < 5; i++) box(0.002, 0.008, 0.03, s * 0.029, 0.005, -0.21 - i * 0.055, dark, 0.001);
  // full-length top rail with teeth
  box(0.022, 0.008, 0.6, 0, 0.046, -0.18, metal, 0.001);
  const teeth = new THREE.InstancedMesh(
    geo("railTooth", () => new THREE.BoxGeometry(0.026, 0.005, 0.007)),
    metal,
    30,
  );
  const d = new THREE.Object3D();
  for (let i = 0; i < 30; i++) {
    d.position.set(0, 0.052, 0.11 - i * 0.02);
    d.updateMatrix();
    teeth.setMatrixAt(i, d.matrix);
  }
  g.add(teeth);
  // barrel, gas block, flash hider
  cyl(0.011, 0.011, 0.16, 0, 0.012, -0.56, metal, 12);
  box(0.03, 0.03, 0.03, 0, 0.012, -0.5, metal);
  cyl(0.016, 0.016, 0.055, 0, 0.012, -0.645, dark, 12);
  for (let i = 0; i < 3; i++) cyl(0.017, 0.017, 0.004, 0, 0.012, -0.63 - i * 0.014, metal, 12);
  // grip, buffer tube, adjustable stock
  box(0.034, 0.11, 0.045, 0, -0.085, 0.1, poly, 0.006, -0.3);
  cyl(0.016, 0.016, 0.17, 0, 0.012, 0.245, metal, 12);
  box(0.042, 0.075, 0.17, 0, 0.0, 0.34, poly, 0.01);
  box(0.03, 0.035, 0.12, 0, -0.045, 0.37, poly, 0.008, 0.25);
  box(0.044, 0.105, 0.022, 0, -0.012, 0.43, dark, 0.006);
  // holographic sight: base, frame posts, hood, glass and a glowing reticle
  box(0.04, 0.012, 0.1, 0, 0.056, -0.04, poly, 0.003);
  for (const s of [-1, 1]) box(0.005, 0.04, 0.07, s * 0.022, 0.08, -0.05, poly, 0.002);
  box(0.05, 0.006, 0.075, 0, 0.101, -0.05, poly, 0.002);
  const glass = new THREE.Mesh(
    geo("holoGlass", () => new THREE.PlaneGeometry(0.038, 0.034)),
    (MAT.holoGlass ||= new THREE.MeshPhysicalMaterial({
      color: "#6fb4a8",
      transparent: true,
      opacity: 0.18,
      roughness: 0.05,
      metalness: 0.2,
      depthWrite: false,
    })),
  );
  glass.position.set(0, 0.078, -0.072);
  g.add(glass);
  const reticle = new THREE.Mesh(
    geo("holoRing", () => new THREE.RingGeometry(0.0042, 0.0052, 24)),
    (MAT.reticle ||= new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 0.3, 0.2), toneMapped: false })),
  );
  reticle.position.set(0, 0.078, -0.071);
  g.add(reticle);
  const dot = new THREE.Mesh(
    geo("holoDot", () => new THREE.CircleGeometry(0.0009, 8)),
    MAT.reticle,
  );
  dot.position.copy(reticle.position);
  g.add(dot);
  // back-up iron sight (folded)
  box(0.02, 0.01, 0.025, 0, 0.056, 0.09, metal, 0.002);
  // curved 30-round magazine
  const mag = new THREE.Mesh(
    geo("arMag", () => {
      const s = new THREE.Shape();
      s.moveTo(-0.034, 0);
      s.lineTo(0.034, 0);
      s.quadraticCurveTo(0.04, -0.09, 0.062, -0.17);
      s.lineTo(-0.008, -0.17);
      s.quadraticCurveTo(-0.028, -0.09, -0.034, 0);
      const q = new THREE.ExtrudeGeometry(s, {
        depth: 0.03,
        bevelEnabled: true,
        bevelSize: 0.003,
        bevelThickness: 0.003,
        bevelSegments: 1,
      });
      q.translate(0, 0, -0.015);
      q.rotateY(Math.PI / 2);
      return q;
    }),
    poly,
  );
  mag.position.set(0, -0.08, -0.03);
  mag.castShadow = true;
  g.add(mag);
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.012, -0.68);
  g.add(muzzle);
  return { g, mag, muzzle };
}

// ---------------- OPERATOR GEAR ----------------
// Bolted onto the skinned soldier's bones. Bones are in centimetres, so each gear group is scaled x100
// and authored in metres (bone space: +Y up the bone, +Z toward the face/chest).
const GEAR_MAT = {};
function gearMats() {
  if (GEAR_MAT.knit) return GEAR_MAT;
  GEAR_MAT.knit = camoMat(["#2b2b29", "#3b3a35", "#1d1d1c", "#4a4740"]);
  GEAR_MAT.lens = new THREE.MeshPhysicalMaterial({
    color: "#050505",
    roughness: 0.04,
    metalness: 0.9,
    clearcoat: 1,
  });
  GEAR_MAT.frame = mat("#121212", 0.5, 0.3);
  GEAR_MAT.cup = mat("#3d3e36", 0.6, 0.1);
  GEAR_MAT.vest = cloth("#2f302a");
  GEAR_MAT.pouch = cloth("#3a3b33");
  GEAR_MAT.helmet = paintMat("#4a4c3e");
  GEAR_MAT.tape = new THREE.MeshStandardMaterial({
    map: canvasTex(256, (x, s) => {
      x.fillStyle = "#3a3d30";
      x.fillRect(0, 0, s, s);
      x.fillStyle = "#c9c3a8";
      x.font = "700 60px Oswald, sans-serif";
      x.textAlign = "center";
      x.fillText("IRONCLAD", s / 2, s / 2 + 22);
    }),
    roughness: 0.9,
  });
  GEAR_MAT.tape.map.repeat.set(1, 0.25); // only the strip with the lettering
  GEAR_MAT.tape.map.offset.set(0, 0.375);
  return GEAR_MAT;
}
function equipGear(root, o) {
  const M = gearMats(),
    bone = (n) => root.getObjectByName("mixamorig" + n) || root.getObjectByName("mixamorig:" + n);
  const mount = (b) => {
    const grp = new THREE.Group();
    grp.scale.setScalar(100);
    if (b) b.add(grp);
    return grp;
  };
  const part = (grp, gk, mk, m, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) => {
    const me = new THREE.Mesh(geo(gk, mk), m);
    me.position.set(x, y, z);
    me.scale.set(sx, sy, sz);
    me.rotation.set(rx, ry, rz);
    me.castShadow = true;
    grp.add(me);
    return me;
  };
  const rb = (w, h, d, r = 0.01) => [`grb${w}_${h}_${d}_${r}`, () => new RoundedBoxGeometry(w, h, d, 2, r)];
  const head = mount(bone("Head"));
  if (o.mask)
    part(head, "gMask", () => new THREE.SphereGeometry(0.098, 24, 16), M.knit, 0, 0.085, 0.012, 0.9, 1.12, 1);
  if (o.helmet) {
    part(
      head,
      "gHelm",
      () => new THREE.SphereGeometry(0.12, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
      M.helmet,
      0,
      0.1,
      -0.005,
      1,
      0.95,
      1.08,
    );
    part(head, ...rb(0.04, 0.03, 0.02, 0.004), M.frame, 0, 0.19, 0.11); // NVG mount
  }
  if (o.cap) {
    part(
      head,
      "gWatchCap",
      () => new THREE.SphereGeometry(0.1, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.5),
      M.knit,
      0,
      CAP.y,
      CAP.z,
      CAP.sx,
      CAP.sy,
      CAP.sz,
    );
  }
  if (o.glasses) {
    for (const s of [-1, 1]) {
      part(head, ...rb(0.046, 0.026, 0.008, 0.004), M.lens, s * 0.031, 0.103, 0.094, 1, 1, 1, 0, s * 0.12);
      part(head, ...rb(0.004, 0.006, 0.1, 0.001), M.frame, s * 0.072, 0.104, 0.048);
    }
    part(head, ...rb(0.016, 0.005, 0.006, 0.001), M.frame, 0, 0.108, 0.097);
  }
  if (o.headset) {
    for (const s of [-1, 1]) {
      part(
        head,
        "gCup",
        () => new THREE.CylinderGeometry(0.036, 0.04, 0.032, 20),
        M.cup,
        s * 0.1,
        0.088,
        0,
        1,
        1,
        1,
        0,
        0,
        Math.PI / 2,
      );
      part(
        head,
        "gCap",
        () => new THREE.CylinderGeometry(0.024, 0.024, 0.012, 16),
        M.frame,
        s * 0.12,
        0.088,
        0,
        1,
        1,
        1,
        0,
        0,
        Math.PI / 2,
      );
    }
    part(head, "gBand", () => new THREE.TorusGeometry(0.104, 0.007, 6, 24, Math.PI), M.frame, 0, 0.088, 0);
    // boom mic from the left cup to the mouth
    const a = new V3(-0.1, 0.075, 0.02),
      b = new V3(-0.03, 0.045, 0.105),
      mic = part(head, "gMic", () => new THREE.CylinderGeometry(0.003, 0.003, 1, 6), M.frame, 0, 0, 0);
    mic.position.lerpVectors(a, b, 0.5);
    mic.scale.y = a.distanceTo(b);
    mic.quaternion.setFromUnitVectors(new V3(0, 1, 0), b.clone().sub(a).normalize());
    part(head, "gMicTip", () => new THREE.SphereGeometry(0.009, 8, 6), M.frame, b.x, b.y, b.z);
  }
  if (o.vest) {
    const chest = mount(bone("Spine2"));
    part(chest, ...rb(0.3, 0.3, 0.05, 0.015), M.vest, 0, 0.04, 0.12);
    part(chest, ...rb(0.3, 0.3, 0.05, 0.015), M.vest, 0, 0.04, -0.11);
    for (const s of [-1, 1]) {
      part(chest, ...rb(0.05, 0.15, 0.22, 0.01), M.vest, s * 0.155, -0.04, 0.005);
      part(chest, ...rb(0.05, 0.03, 0.25, 0.008), M.vest, s * 0.08, 0.19, 0.005);
    }
    for (const x of [-0.08, 0, 0.08]) {
      part(chest, ...rb(0.07, 0.11, 0.045, 0.008), M.pouch, x, -0.045, 0.165);
      part(chest, ...rb(0.058, 0.02, 0.03, 0.004), GEAR_MAT.frame, x, 0.018, 0.165); // magazine tops
    }
    part(chest, ...rb(0.06, 0.12, 0.05, 0.008), M.pouch, -0.17, 0.0, -0.03); // radio
    part(chest, "gTape", () => new THREE.PlaneGeometry(0.16, 0.04), M.tape, 0, 0.14, 0.146);
  }
}

const MODEL_ROT = Math.PI;
function makeEnemyRifle() {
  const r = new THREE.Group(),
    gm = mat("#1e1e1e", 0.45, 0.6),
    wd = mat("#4e3720", 0.7);
  const add = (ge, m, x, y, z, rx = 0) => {
    const me = new THREE.Mesh(ge, m);
    me.position.set(x, y, z);
    me.rotation.x = rx;
    me.castShadow = true;
    me.userData.part = "gun";
    r.add(me);
  };
  add(
    geo("rbody", () => new THREE.BoxGeometry(0.05, 0.08, 0.5)),
    gm,
    0,
    0,
    0.05,
  );
  add(
    geo("rstock", () => new THREE.BoxGeometry(0.045, 0.1, 0.22)),
    wd,
    0,
    -0.02,
    -0.3,
  );
  add(
    geo("rguard", () => new THREE.BoxGeometry(0.055, 0.065, 0.2)),
    wd,
    0,
    -0.005,
    0.25,
  );
  add(
    geo("rbar", () => new THREE.CylinderGeometry(0.012, 0.012, 0.3, 6)),
    gm,
    0,
    0.01,
    0.43,
    Math.PI / 2,
  );
  add(
    geo("rmag", () => new THREE.BoxGeometry(0.035, 0.17, 0.06)),
    gm,
    0,
    -0.11,
    0.1,
    0.35,
  );
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.01, 0.6);
  r.add(muzzle);
  r.userData.muzzle = muzzle;
  return r;
}
function worldAR() {
  const r = new THREE.Group(),
    ar = buildAR();
  ar.g.rotation.y = Math.PI; // world rifles point barrel +Z
  ar.g.position.z = 0.06;
  r.add(ar.g);
  r.traverse((m) => m.isMesh && (m.userData.part = "gun"));
  r.userData.muzzle = ar.muzzle;
  return r;
}
// ---- real faces: a scanned human head (Lee Perry-Smith, Infinite-Realities, CC BY 3.0) replaces the
// model's helmet-visor head. Loaded on HIGH and above only; LOW keeps the original head.
let FACE = null;
const FACE_TINTS = ["#e9d2c2", "#e0bea4", "#cc9f80", "#ad7d5c", "#8a5c40", "#694432"];
async function loadFace(tl) {
  const [g, col, nor] = await Promise.all([
    new GLTFLoader().loadAsync("assets/face/head.glb"),
    tl.loadAsync("assets/face/head_col.jpg"),
    tl.loadAsync("assets/face/head_nor.jpg"),
  ]);
  let src;
  g.scene.traverse((o) => o.isMesh && (src = o.geometry));
  // keep head + neck, drop the scanned shoulders (the uniform collar hides the cut)
  const p = src.attributes.position,
    idx = src.index.array,
    keep = [],
    ok = (i) => p.getY(i) > FACE_CUT.y && Math.abs(p.getX(i)) < FACE_CUT.x;
  for (let i = 0; i < idx.length; i += 3)
    if (ok(idx[i]) && ok(idx[i + 1]) && ok(idx[i + 2])) keep.push(idx[i], idx[i + 1], idx[i + 2]);
  const geo = src.clone();
  geo.setIndex(keep);
  geo.scale(FACE_FIT.s, FACE_FIT.s, FACE_FIT.s).translate(0, FACE_FIT.y, FACE_FIT.z);
  geo.computeBoundingSphere();
  col.colorSpace = THREE.SRGBColorSpace;
  return { geo, col, nor, mats: {} };
}
const CAP = { y: 0.12, z: -0.012, sx: 0.92, sy: 0.85, sz: 1.08 };
const FACE_CUT = { y: -2.3, x: 2.3 }, // in scan units
  FACE_FIT = { s: 0.042, y: 0.025, z: -0.006 }; // scan units -> head-bone metres
function addFace(root, head, gear) {
  if (!FACE || !head || gear.mask) return;
  const tint = pick(FACE_TINTS),
    m = (FACE.mats[tint] ||= new THREE.MeshStandardMaterial({
      map: FACE.col,
      normalMap: FACE.nor,
      color: tint,
      roughness: 0.66,
      metalness: 0,
    }));
  // collapse the original head (and its visor) into the neck, then undo that scale for everything we mount
  const k = 0.002;
  head.scale.setScalar(k);
  for (const c of head.children) if (!c.isBone) c.scale.multiplyScalar(1 / k);
  const fg = new THREE.Group();
  fg.scale.setScalar(100 / k);
  const f = new THREE.Mesh(FACE.geo, m);
  f.castShadow = f.receiveShadow = true;
  f.frustumCulled = false;
  fg.add(f);
  head.add(fg);
}
const RIFLE_POSE = { p: [0, 0.12, 0.04], r: [Math.PI / 2, 0, 0] };
// procedural layer on top of the mocap clips: recoil, hit flinch, breathing and a death crumple
const POSE_BONES = [
  "Spine1",
  "Spine2",
  "Neck",
  "Head",
  "LeftUpLeg",
  "RightUpLeg",
  "LeftLeg",
  "RightLeg",
  "LeftArm",
  "RightArm",
];
// slumped pose reached at the end of a death fall: [bone, x, y, z] radians, applied on top of the last frame
const CRUMPLE = [
  ["LeftUpLeg", -0.7, 0, 0.1],
  ["RightUpLeg", -0.45, 0, -0.1],
  ["LeftLeg", 1.2, 0, 0],
  ["RightLeg", 0.9, 0, 0],
  ["Spine1", 0.35, 0.15, 0],
  ["Spine2", 0.25, 0, 0],
  ["Head", 0.5, 0.3, 0.2],
  ["LeftArm", 0.4, 0, 0.7],
  ["RightArm", 0.4, 0, -0.7],
];
const _qe = new THREE.Euler(),
  _qq = new THREE.Quaternion();
function poseLayer(u, speed, dt) {
  const b = u.h.bones;
  if (!b || !b.Spine2) return;
  u.recoil = Math.max(0, (u.recoil || 0) - dt * 9);
  u.breath = (u.breath ?? R(0, 6)) + dt;
  if (speed < 0.3) b.Spine2.rotateX(Math.sin(u.breath * 1.7) * 0.025);
  if (u.recoil > 0) {
    b.Spine2.rotateX(-0.12 * u.recoil);
    b.RightArm.rotateX(-0.1 * u.recoil);
  }
  if (u.flinch > 0) {
    const k = Math.sin(u.flinch * Math.PI);
    b.Spine1.rotateX(-0.3 * k);
    b.Spine1.rotateZ((u.flinchSide || 1) * 0.25 * k);
    b.Head.rotateX(-0.35 * k);
  }
}
function crumple(u, k) {
  const b = u.h.bones;
  if (!b || !u.deathQ) return;
  for (const [n, x, y, z] of CRUMPLE) {
    const bn = b[n];
    if (!bn) continue;
    _qq.setFromEuler(_qe.set(x * k, y * k, z * k));
    bn.quaternion.copy(u.deathQ[n]).multiply(_qq);
  }
}
function makeRealSoldier(st) {
  const root = SkeletonUtils.clone(SOLDIER.scene),
    tint = st.tints ? pick(st.tints) : "#ffffff";
  root.traverse((m) => {
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      if (m.name.includes("vanguard_Mesh")) {
        m.material = m.material.clone();
        m.material.color.set(tint);
      }
    }
  });
  const g = new THREE.Group();
  root.rotation.y = MODEL_ROT;
  g.add(root);
  const bone = (n) => root.getObjectByName("mixamorig" + n) || root.getObjectByName("mixamorig:" + n);
  const mixer = new THREE.AnimationMixer(root),
    acts = {};
  for (const c of SOLDIER.animations) acts[c.name] = mixer.clipAction(c);
  acts.Idle.play();
  mixer.update(Math.random() * 3);
  // operators carry the AR; militia keep their wooden-stock rifles
  const gear = { ...(st.gear || { vest: rnd() < 0.6, headset: rnd() < 0.25 }) };
  // the scan's eyes are closed, so every bare face gets ballistic eye-pro; bare scalps get a watch cap
  if (FACE && !gear.mask) ((gear.glasses = true), (gear.cap = !gear.helmet));
  equipGear(root, gear);
  addFace(root, bone("Head"), gear);
  const rifle = st.unarmed ? null : st.ar ? worldAR() : makeEnemyRifle(),
    hand = bone("RightHand");
  if (rifle) {
    hand.add(rifle);
    rifle.scale.setScalar(100);
    rifle.position.set(...RIFLE_POSE.p).multiplyScalar(100);
    rifle.rotation.set(...RIFLE_POSE.r);
  }
  return {
    group: g,
    root,
    mixer,
    acts,
    cur: "Idle",
    head: bone("Head"),
    bones: Object.fromEntries(POSE_BONES.map((n) => [n, bone(n)])),
    muzzle: rifle && rifle.userData.muzzle,
    rifle,
  };
}

// bounce on impact: body hits the ground, rebounds slightly, settles
function easeOutBounce(x) {
  if (x < 0.6) return (x / 0.6) ** 2;
  const b = x - 0.8;
  return 1 - Math.max(0, 0.04 - b * b);
}
function makeTag(text, color) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 96;
  const x = c.getContext("2d");
  x.font = "600 44px Oswald, sans-serif";
  x.textAlign = "center";
  x.lineWidth = 8;
  x.strokeStyle = "rgba(0,0,0,.85)";
  x.strokeText(text, 256, 62);
  x.fillStyle = color;
  x.fillText(text, 256, 62);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true, sizeAttenuation: false }),
  );
  sp.scale.set(0.16, 0.03, 1);
  sp.renderOrder = 999;
  sp.raycast = () => {};
  return sp;
}

// ---------------- ENEMY ----------------
const _tp = new V3();
const aimTarget = () => (P.vehicle ? _tp.copy(P.vehicle.pos).setY(P.vehicle.pos.y + 1.5) : camera.position);
class Enemy {
  constructor(x, z, group, o = {}) {
    const st = G.mission.style;
    this.real = !!SOLDIER;
    this.h = this.real
      ? makeRealSoldier(
          o.boss ? { tints: [o.boss.tint], gear: { vest: true, glasses: true, headset: true } } : st,
        )
      : makeHuman({
          uniform: pick(st.uniforms),
          pants: pick(st.pants),
          skin: pick(SKINS),
          gear: pick(st.gear),
          helmet: rnd() < st.helmet,
          mask: rnd() < st.mask,
          maskCol: pick(st.maskCols),
          beard: rnd() < 0.5,
          rifle: true,
          gloves: rnd() < 0.5,
          camo: st.camos && rnd() < 0.6 ? pick(st.camos) : null,
        });
    this.g = this.h.group;
    this.g.position.set(x, o.y || 0, z);
    this.g.rotation.y = o.rot ?? R(0, 6.28);
    this.g.traverse((m) => {
      if (m.isMesh) m.userData.enemy = this;
    });
    G.scene.add(this.g);
    Object.assign(this, {
      hp: 100,
      group,
      dead: false,
      deadT: 0,
      state: "idle",
      home: new V3(x, 0, z),
      losT: Math.random() * 0.3,
      canSee: false,
      lastSeen: null,
      fireCd: R(0.6, 1.4),
      burst: 0,
      burstT: 0,
      strafe: rnd() < 0.5 ? 1 : -1,
      strafeT: R(1, 3),
      walk: 0,
      ptarget: null,
      ptimer: R(1, 5),
      react: 0,
      pause: false,
      flashT: 0,
      nadeCd: R(8, 20),
    });
    this.flash = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: T.flash,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
      }),
    );
    this.flash.scale.setScalar(0.45);
    this.flash.visible = false;
    this.flash.raycast = () => {};
    this.h.muzzle.add(this.flash);
    if (o.boss) {
      this.boss = o.boss;
      this.hp = this.maxHp = o.boss.hp;
      this.g.scale.setScalar(1.12);
      this.tag = makeTag(o.boss.name, "#ff6a5a");
      this.tag.position.y = 2.15;
      this.g.add(this.tag);
    }
    if (o.alert) this.alert();
  }
  alert() {
    if (this.dead || this.state === "alert") return;
    if (this.boss && !this.taunted) {
      this.taunted = true;
      radio([[this.boss.key, this.boss.taunt]]);
    }
    this.state = "alert";
    this.react = R(0.35, 0.8) / G.diff;
    this.lastSeen = P.pos.clone();
  }
  damage(d, head, point, by) {
    if (this.dead) return;
    this.hp -= d;
    this.alert();
    this.lastSeen = P.pos.clone();
    puff(point, T.blood, 0.35, 0.3);
    this.flinch = 1;
    this.flinchSide = Math.random() < 0.5 ? -1 : 1;
    if (this.hp <= 0) this.die(head, by);
  }
  die(head, by) {
    this.dead = true;
    this.flash.visible = false;
    // fall away from the player: backwards if facing them, forwards if shot from behind
    const pos = this.g.position,
      ry = this.g.rotation.y,
      facing = Math.sin(ry) * (P.pos.x - pos.x) + Math.cos(ry) * (P.pos.z - pos.z) > 0;
    this.g.rotation.order = "YXZ";
    this.fallDir = facing ? -1 : 1;
    this.fallTwist = R(-0.5, 0.5);
    this.fallSpeed = head ? 2.4 : 1.7;
    this.baseY = pos.y;
    groundDecal(
      pos.x + Math.sin(ry) * this.fallDir * 0.9,
      pos.y,
      pos.z + Math.cos(ry) * this.fallDir * 0.9,
      R(1.2, 1.8),
      T.pool,
      3,
    );
    const who = this.boss ? this.boss.name : "Hostile";
    if (this.tag) this.tag.visible = false;
    if (by) feed(`${CHAR[by].n} <em>⟶</em> ${who}`);
    else {
      G.kills++;
      if (head) G.heads++;
      const pts = (this.boss ? 1000 : 100) + (head ? 50 : 0);
      G.score += pts;
      pop(`+${pts}${head ? " HEADSHOT" : ""}`);
      feed(`Sgt. Karim <em>⟶</em> ${who}${head ? " ◉" : ""}`);
      addStreakKill();
    }
    if (this.boss) notice(`${this.boss.name} ELIMINATED`);
    if (this.real) {
      this.h.mixer.stopAllAction();
      this.deathQ = Object.fromEntries(
        Object.entries(this.h.bones).map(([n, b]) => [n, b ? b.quaternion.clone() : null]),
      );
    } else {
      // procedural fallback model only: the skinned soldier has no lArm/lElbow handles
      this.h.lArm.rotation.set(R(-2.5, -1.5), 0, R(-1, 0));
      this.h.rArm.rotation.set(R(-2.5, -1.5), 0, R(0, 1));
      this.h.lElbow.rotation.x = this.h.rElbow.rotation.x = -0.3;
    }
    if (rnd() < 0.4) {
      const it = G.mission.time;
      dropAmmo(this.g.position, it);
    }
  }
  sight(dist, dx, dz) {
    if (P.vehicle && P.vehicle.type === "sub" && P.vehicle.pos.y < -4) return false; // a deep sub is invisible
    // stealth missions played in daylight (TIME option): guards are drowsier so sneaking stays possible
    let range = G.mission.time === "night" ? (G.flashlight ? 60 : 26) : G.mission.alarm ? 30 : 80;
    if (this.state === "alert") range *= 1.5;
    if (P.crouch) range *= 0.75;
    if (dist > range) return false;
    if (this.state === "idle" && dist > 9 && Math.abs(angDiff(Math.atan2(dx, dz), this.g.rotation.y)) > 1.15)
      return false;
    this.h.head.getWorldPosition(_v);
    return los(_v, aimTarget());
  }
  shoot(dist) {
    this.recoil = 1;
    this.lastShot = G.time; // shows on the radar for two seconds
    const muz = this.h.muzzle.getWorldPosition(_v2.set(0, 0, 0)).clone();
    this.flash.visible = true;
    this.flash.material.rotation = Math.random() * 6;
    this.flashT = 0.05;
    SND.rifle(dist, muz);
    muzzleLight(muz);
    let p = 0.48 - dist * 0.0095;
    if (P.crouch) p *= 0.7;
    if (P.moving) p *= 0.75;
    if (P.sprint) p *= 0.7;
    p = clamp(p, 0.05, 0.5) * G.diff * (this.boss ? 1.5 : 1);
    const hit = Math.random() < p;
    const end = aimTarget()
      .clone()
      .add(_v.set(R(-1, 1), R(-0.6, 0.4), R(-1, 1)).multiplyScalar(hit ? 0.15 : 1.4));
    tracer(muz, end.clone().sub(muz).multiplyScalar(1.4).add(muz));
    if (hit) damagePlayer(R(6, 11) * G.diff * (this.boss ? 1.6 : 1), this.g.position);
    else if (dist < 45 && Math.random() < 0.5) SND.whiz();
  }
  update(dt) {
    const pos = this.g.position;
    if (this.dead) {
      if (this.deadT < 1) {
        this.deadT = Math.min(1, this.deadT + dt * this.fallSpeed);
        const k = easeOutBounce(this.deadT);
        this.g.rotation.x = this.fallDir * k * 1.5;
        this.g.rotation.z = this.fallTwist * k;
        pos.y = (this.baseY || 0) + k * 0.12;
        if (!this.real) this.h.lKnee.rotation.x = this.h.rKnee.rotation.x = k * 0.4;
        else crumple(this, Math.min(1, this.deadT * 1.6));
      }
      return;
    }
    if (this.flashT > 0 && (this.flashT -= dt) <= 0) this.flash.visible = false;
    if (this.flinch > 0) {
      this.flinch = Math.max(0, this.flinch - dt * 5);
      if (!this.real) this.g.rotation.x = -Math.sin(this.flinch * Math.PI) * 0.2;
    }
    const tp = P.pos,
      dx = tp.x - pos.x,
      dz = tp.z - pos.z,
      dist = Math.hypot(dx, dz) || 0.01;
    if ((this.losT -= dt) <= 0) {
      this.losT = R(0.15, 0.3);
      this.canSee = this.sight(dist, dx, dz);
      if (this.canSee) {
        this.lastSeen = tp.clone();
        if (this.state === "idle") {
          this.alert();
          alertAround(pos, 25);
        }
      }
    }
    const mv = _v.set(0, 0, 0);
    let speed = 1.2;
    if (this.state === "alert") {
      const aim = this.canSee ? tp : this.lastSeen || tp,
        ax = aim.x - pos.x,
        az = aim.z - pos.z,
        ad = Math.hypot(ax, az) || 0.01;
      this.g.rotation.y += angDiff(Math.atan2(ax, az), this.g.rotation.y) * Math.min(1, dt * 6);
      if ((this.strafeT -= dt) <= 0) {
        this.strafe *= -1;
        this.strafeT = R(1.2, 3);
        this.pause = rnd() < 0.35;
      }
      if (!this.canSee) {
        if (ad > 3) {
          mv.set(ax / ad, 0, az / ad);
          speed = 3.2;
        }
      } else if (dist > 32) {
        mv.set(dx / dist, 0, dz / dist);
        speed = 3.2;
      } else if (dist < 8) {
        mv.set(-dx / dist, 0, -dz / dist);
        speed = 2;
      } else if (!this.pause) {
        mv.set((-dz / dist) * this.strafe, 0, (dx / dist) * this.strafe);
        speed = 1.8;
      }
      if (this.canSee && G.state === "playing") {
        if ((this.react -= dt) <= 0) {
          if (this.burst > 0) {
            if ((this.burstT -= dt) <= 0) {
              this.shoot(dist);
              this.burst--;
              this.burstT = 0.11;
            }
          } else if ((this.fireCd -= dt) <= 0) {
            this.burst = 3 + Math.floor(Math.random() * 3);
            this.fireCd = R(1.0, 2.2) / G.diff;
          }
        }
      } else this.burst = 0;
      if (this.canSee && dist > 10 && dist < 28 && (this.nadeCd -= dt) <= 0 && G.nadeT <= 0) {
        this.nadeCd = R(15, 30);
        G.nadeT = 7 / G.diff;
        enemyGrenade(this);
      }
    } else {
      if ((this.ptimer -= dt) <= 0) {
        this.ptimer = R(3, 8);
        this.ptarget = rnd() < 0.6 ? new V3(this.home.x + R(-7, 7), 0, this.home.z + R(-7, 7)) : null;
      }
      if (this.ptarget) {
        const px = this.ptarget.x - pos.x,
          pz = this.ptarget.z - pos.z,
          pd = Math.hypot(px, pz);
        if (pd < 0.5) this.ptarget = null;
        else {
          mv.set(px / pd, 0, pz / pd);
          this.g.rotation.y += angDiff(Math.atan2(px, pz), this.g.rotation.y) * Math.min(1, dt * 3);
        }
      }
    }
    if (mv.lengthSq() > 0) {
      const ox = pos.x,
        oz = pos.z;
      pos.addScaledVector(mv, speed * dt);
      collide(pos, 0.35, pos.y);
      const gy = groundAt(pos.x, pos.z, pos.y, 0.25);
      if (gy < pos.y - 0.6)
        pos.set(ox, pos.y, oz); // edge of a deck or roof: stop instead of falling
      else pos.y = gy;
      this.anim(speed, dt);
    } else this.anim(0, dt);
  }
  anim(speed, dt) {
    if (!this.real) {
      if (speed > 0) {
        this.walk += dt * speed * 2.8;
        walkAnim(this.h, this.walk, 1);
      } else walkAnim(this.h, 0, 0);
      return;
    }
    const h = this.h,
      want = speed > 2.5 ? "Run" : speed > 0.3 ? "Walk" : "Idle";
    if (want !== h.cur) {
      const a = h.acts[want];
      a.enabled = true;
      a.setEffectiveTimeScale(1);
      a.setEffectiveWeight(1);
      a.time = 0;
      a.play();
      h.acts[h.cur].crossFadeTo(a, 0.25, true);
      h.cur = want;
    }
    h.mixer.update(dt);
    poseLayer(this, speed, dt);
  }
}

function makeHostage(x, z) {
  if (SOLDIER) {
    // same scanned-face skinned model as the soldiers, unarmed and in light civilian grey
    const r = makeRealSoldier({ tints: ["#b9c2cc"], gear: {}, unarmed: true });
    r.group.position.set(x, 0, z);
    G.scene.add(r.group);
    return {
      h: r,
      follow: false,
      update(dt) {
        const p = r.group.position;
        let want = "Idle";
        if (this.follow) {
          const dx = P.pos.x - p.x,
            dz = P.pos.z - p.z,
            d = Math.hypot(dx, dz);
          if (d > 2.8) {
            const sp = d > 8 ? 5 : 2.2;
            p.x += (dx / d) * sp * dt;
            p.z += (dz / d) * sp * dt;
            collide(p, 0.35, 0);
            r.group.rotation.y += angDiff(Math.atan2(dx, dz), r.group.rotation.y) * Math.min(1, dt * 6);
            want = d > 8 ? "Run" : "Walk";
          }
        }
        if (want !== r.cur) {
          const a = r.acts[want];
          a.reset().play();
          r.acts[r.cur].crossFadeTo(a, 0.25, true);
          r.cur = want;
        }
        r.mixer.update(dt);
      },
    };
  }
  const h = makeHuman({
    uniform: "#8a9aa8",
    pants: "#3d4654",
    skin: "#e0b896",
    vest: false,
    hair: "#5a3a22",
  });
  h.group.position.set(x, 0, z);
  h.group.rotation.y = 0;
  G.scene.add(h.group);
  h.hips.position.y = 0.5;
  h.lLeg.rotation.x = h.rLeg.rotation.x = -1.45;
  h.lKnee.rotation.x = h.rKnee.rotation.x = 1.5;
  h.lArm.rotation.x = h.rArm.rotation.x = 0.5;
  h.lElbow.rotation.x = h.rElbow.rotation.x = -0.4;
  h.head.rotation.x = 0.35;
  return {
    h,
    follow: false,
    walk: 0,
    stood: false,
    update(dt) {
      if (!this.follow) return;
      const g = this.h.group,
        p = g.position;
      if (!this.stood) {
        this.stood = true;
        h.head.rotation.x = 0;
        h.lArm.rotation.set(0.1, 0, -0.1);
        h.rArm.rotation.set(0.1, 0, 0.1);
        h.lElbow.rotation.x = h.rElbow.rotation.x = -0.3;
      }
      const dx = P.pos.x - p.x,
        dz = P.pos.z - p.z,
        d = Math.hypot(dx, dz);
      if (d > 2.8) {
        const sp = d > 8 ? 5 : 3.4;
        p.x += (dx / d) * sp * dt;
        p.z += (dz / d) * sp * dt;
        collide(p, 0.35, 0);
        g.rotation.y += angDiff(Math.atan2(dx, dz), g.rotation.y) * Math.min(1, dt * 6);
        this.walk += dt * sp * 2.8;
        walkAnim(h, this.walk, 1);
      } else walkAnim(h, 0, 0);
    },
  };
}

// ---------------- ALLIES (AI squad) ----------------
const ALLY_DEF = {
  MALIK: {
    name: 'CPL. MALIK "HAWK"',
    tint: "#5a5f66",
    acc: 0.5,
    dmg: 45,
    rate: [1.2, 2.2],
    burst: 1,
    gear: { mask: true, glasses: true, headset: true, vest: true },
  },
  REYES: {
    name: 'SPC. REYES "PATCH"',
    tint: "#6f7866",
    acc: 0.32,
    dmg: 26,
    rate: [0.9, 1.8],
    burst: 4,
    gear: { helmet: true, glasses: true, headset: true, vest: true },
  },
  // extra riflemen of the support team
  OKAFOR: {
    name: 'PVT. OKAFOR "ANVIL"',
    tint: "#5d6352",
    acc: 0.4,
    dmg: 34,
    rate: [1, 2],
    burst: 3,
    gear: { helmet: true, vest: true },
  },
  SATO: {
    name: 'PVT. SATO "WRENCH"',
    tint: "#646a5c",
    acc: 0.4,
    dmg: 34,
    rate: [1, 2],
    burst: 3,
    gear: { helmet: true, vest: true, headset: true },
  },
  DIAZ: {
    name: 'CPL. DIAZ "BRICK"',
    tint: "#585e50",
    acc: 0.35,
    dmg: 30,
    rate: [0.8, 1.6],
    burst: 5,
    gear: { helmet: true, vest: true },
  },
  ROY: {
    name: 'PVT. ROY "SPARKS"',
    tint: "#60665a",
    acc: 0.45,
    dmg: 40,
    rate: [1.3, 2.4],
    burst: 2,
    gear: { vest: true, headset: true },
  },
};
const SQUAD = ["OKAFOR", "SATO", "DIAZ", "ROY"];
const BARKS = {
  MALIK: {
    kill: ["Target down.", "One shot. One less problem.", "Got him.", "Hostile neutralised."],
    contact: ["Contact! Engaging.", "Eyes on hostiles.", "Movement, ten o'clock."],
  },
  REYES: {
    kill: ["Tango down!", "He is not getting up.", "Scratch one!"],
    contact: ["Contact front!", "They spotted us!", "Hostiles, moving in!"],
  },
  OKAFOR: { kill: ["Down he goes.", "Got one!"], contact: ["Hostiles left side!"] },
  SATO: { kill: ["Target eliminated."], contact: ["I see them — engaging!"] },
  DIAZ: { kill: ["That's a kill.", "Stay down!"], contact: ["Laying down fire!"] },
  ROY: { kill: ["Hit him!"], contact: ["Enemy, enemy!"] },
  ARMOR: {
    kill: ["Rhino: target destroyed.", "Rhino: splash one."],
    contact: ["Rhino: traversing, target acquired."],
  },
  EAGLE: {
    kill: ["Eagle: good effect on target.", "Eagle: scratch that one."],
    contact: ["Eagle: I have hostiles in the open."],
  },
};
let barkT = 0;
function bark(key, kind) {
  if (barkT > 0 || radioQ.length || radioT > 0) return;
  const l = BARKS[key] && BARKS[key][kind];
  if (!l) return;
  barkT = 7;
  radio([[key, l[Math.floor(Math.random() * l.length)]]]);
}
const _d2 = new V3();
class Ally {
  constructor(key, x, z, slot) {
    const d = (this.d = ALLY_DEF[key]);
    this.key = key;
    this.slot = slot;
    this.real = !!SOLDIER;
    this.h = this.real
      ? makeRealSoldier({ tints: [d.tint], ar: true, gear: d.gear })
      : makeHuman({
          uniform: "#5f6a52",
          skin: pick(SKINS),
          gear: "#3b4030",
          helmet: true,
          rifle: true,
          camo: ["#6a6450", "#4f4a3a", "#857c60", "#3a3529"],
        });
    this.g = this.h.group;
    this.g.position.set(x, 0, z);
    this.g.rotation.y = Math.PI;
    G.scene.add(this.g);
    const tag = makeTag(d.name, "#8fe07a");
    tag.position.y = 2.25;
    this.g.add(tag);
    this.flash = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: T.flash,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
      }),
    );
    this.flash.scale.setScalar(0.45);
    this.flash.visible = false;
    this.flash.raycast = () => {};
    this.h.muzzle.add(this.flash);
    Object.assign(this, {
      walk: 0,
      target: null,
      scanT: R(0, 0.4),
      fireCd: R(1, 2),
      burst: 0,
      burstT: 0,
      flashT: 0,
      hadTarget: false,
    });
  }
  update(dt) {
    const pos = this.g.position,
      side = this.slot % 2 ? 1 : -1,
      row = Math.floor(this.slot / 2),
      y = P.yaw,
      fx = -Math.sin(y),
      fz = -Math.cos(y),
      rx = Math.cos(y),
      rz = -Math.sin(y);
    const back = 3.5 + row * 3.2,
      wide = 3 + row * 1.6;
    const want = _v.set(P.pos.x - fx * back + rx * side * wide, 0, P.pos.z - fz * back + rz * side * wide);
    let dx = want.x - pos.x,
      dz = want.z - pos.z,
      d = Math.hypot(dx, dz),
      speed = 0;
    if (d > 45) {
      pos.set(want.x, 0, want.z);
      collide(pos, 0.35, 0);
      d = 0;
    }
    if (d > 2) {
      speed = d > 9 ? 4.8 : 2.6;
      pos.x += (dx / d) * speed * dt;
      pos.z += (dz / d) * speed * dt;
      collide(pos, 0.35, 0);
    }
    if ((this.scanT -= dt) <= 0) {
      this.scanT = 0.4;
      this.target = null;
      let best = 55;
      const eye = this.h.head.getWorldPosition(new V3());
      for (const e of G.enemies) {
        if (e.dead) continue;
        const ed = d2D(e.g.position, pos);
        if (ed < best) {
          e.h.head.getWorldPosition(_d2);
          if (los(eye, _d2)) {
            best = ed;
            this.target = e;
          }
        }
      }
      if (this.target && !this.hadTarget) bark(this.key, "contact");
      this.hadTarget = !!this.target;
    }
    const face = this.target ? this.target.g.position : speed ? want : null;
    if (face)
      this.g.rotation.y +=
        angDiff(Math.atan2(face.x - pos.x, face.z - pos.z), this.g.rotation.y) * Math.min(1, dt * 6);
    if (this.target && !this.target.dead) {
      if (this.burst > 0) {
        if ((this.burstT -= dt) <= 0) {
          this.shoot();
          this.burst--;
          this.burstT = 0.12;
        }
      } else if ((this.fireCd -= dt) <= 0) {
        this.burst = this.d.burst;
        this.fireCd = R(...this.d.rate);
      }
    }
    if (this.flashT > 0 && (this.flashT -= dt) <= 0) this.flash.visible = false;
    Enemy.prototype.anim.call(this, speed, dt);
  }
  shoot() {
    this.recoil = 1;
    const e = this.target;
    if (!e || e.dead) return;
    const muz = this.h.muzzle.getWorldPosition(new V3());
    this.flash.visible = true;
    this.flashT = 0.05;
    SND.rifle(d2D(this.g.position, P.pos), muz);
    muzzleLight(muz);
    alertAround(this.g.position, 40);
    const dist = d2D(e.g.position, this.g.position),
      hit = Math.random() < clamp(this.d.acc - dist * 0.004, 0.08, 0.7);
    const end = e.g.position
      .clone()
      .setY(hit ? 1.3 : R(0.5, 2.5))
      .add(new V3(hit ? 0 : R(-1, 1), 0, hit ? 0 : R(-1, 1)));
    tracer(muz, end);
    if (hit) {
      e.damage(this.d.dmg * (e.boss ? 0.5 : 1), false, end, this.key);
      if (e.dead) bark(this.key, "kill");
    }
  }
}

// ---------------- SUPPORT: allied armour and gunship (AI, live in G.allies) ----------------
// per mission: allied tanks that roll with the squad, gunships that orbit the fight
const SUPPORT = {
  0: { tank: 1, heli: 1 },
  3: { tank: 1, heli: 2 },
  4: { tank: 2, heli: 1 },
  7: { tank: 2, heli: 1 },
  10: { heli: 1 },
  11: { heli: 1 },
};
function nearestEnemy(from, range, eyeY) {
  let best = null,
    bd = range;
  const eye = _v3.set(from.x, eyeY, from.z);
  for (const e of G.enemies) {
    if (e.dead) continue;
    const d = d2D(e.g.position, from);
    if (d < bd && los(eye, e.g.position.clone().setY(1.4))) ((bd = d), (best = e));
  }
  return best;
}
const _v3 = new V3();
class SupportTank {
  constructor(x, z, slot) {
    const m = (this.m = makeTank());
    this.g = m.g;
    this.g.position.set(x, 0, z);
    this.heading = this.g.rotation.y = Math.PI;
    this.slot = slot;
    this.key = "ARMOR";
    const tag = makeTag(slot ? "RHINO-3" : "RHINO-2", "#d8c87a");
    tag.position.y = 4.2;
    this.g.add(tag);
    G.scene.add(this.g);
    Object.assign(this, { speed: 0, scanT: 0, fireCd: R(2, 4), target: null, hadTarget: false });
  }
  update(dt) {
    const pos = this.g.position,
      side = this.slot ? 1 : -1,
      y = P.yaw;
    // hold a slot 12 m behind and to the side of the player
    const wx = P.pos.x + Math.sin(y) * 12 + Math.cos(y) * side * 9,
      wz = P.pos.z + Math.cos(y) * 12 - Math.sin(y) * side * 9,
      dx = wx - pos.x,
      dz = wz - pos.z,
      d = Math.hypot(dx, dz);
    let want = 0;
    if (d > 70) pos.set(wx, 0, wz);
    else if (d > 7) {
      const turn = angDiff(Math.atan2(dx, dz), this.heading);
      this.heading += clamp(turn, -0.7 * dt, 0.7 * dt);
      if (Math.abs(turn) < 0.7) want = d > 25 ? 7 : 3.5;
    }
    this.speed += (want - this.speed) * Math.min(1, dt * 1.5);
    pos.x += Math.sin(this.heading) * this.speed * dt;
    pos.z += Math.cos(this.heading) * this.speed * dt;
    collide(pos, 2.6, 0);
    this.g.rotation.y = this.heading;
    for (const t of this.m.tracks) t.map && (t.map.offset.y -= this.speed * dt * 0.25);
    if ((this.scanT -= dt) <= 0) {
      this.scanT = 0.7;
      this.target = nearestEnemy(pos, 80, 3);
      if (this.target && !this.hadTarget) bark(this.key, "contact");
      this.hadTarget = !!this.target;
    }
    const t = this.target;
    if (t && !t.dead) {
      const aim = angDiff(
        Math.atan2(t.g.position.x - pos.x, t.g.position.z - pos.z) - this.heading,
        this.m.turret.rotation.y,
      );
      this.m.turret.rotation.y += clamp(aim, -1.1 * dt, 1.1 * dt);
      if ((this.fireCd -= dt) <= 0 && Math.abs(aim) < 0.08) {
        this.fireCd = R(4, 6);
        const muz = this.m.muzzle.getWorldPosition(new V3()),
          hit = t.g.position.clone().add(new V3(R(-1.5, 1.5), 0.6, R(-1.5, 1.5)));
        muzzleLight(muz);
        puff(muz, T.smoke, 1.6, 1.4, 1);
        tracer(muz, hit);
        SND.boom(d2D(pos, P.pos) + 20, muz);
        setTimeout(() => {
          if (G.state !== "playing") return;
          explode(hit, false, false, this.key);
          if (t.dead) bark(this.key, "kill");
        }, 180);
      }
    } else this.m.turret.rotation.y += angDiff(0, this.m.turret.rotation.y) * Math.min(1, dt);
  }
}
class SupportHeli {
  constructor(slot) {
    const m = (this.m = makeHeliModel());
    this.g = m.g;
    m.blur.material.opacity = 0.3;
    this.slot = slot;
    this.key = "EAGLE";
    this.ang = slot * Math.PI;
    this.c = P.pos.clone();
    const tag = makeTag(slot ? "EAGLE-2" : "EAGLE-1", "#8fd0ff");
    tag.position.y = 3.6;
    this.g.add(tag);
    G.scene.add(this.g);
    Object.assign(this, {
      scanT: 0,
      burst: 0,
      burstT: 0,
      gunCd: R(2, 4),
      rocketCd: R(6, 9),
      target: null,
      hadTarget: false,
    });
  }
  update(dt) {
    const m = this.m,
      g = this.g;
    m.rotorG.rotation.y += dt * 30;
    m.tailG.rotation.x += dt * 45;
    // orbit 45 m around the squad at 30 m, banking into the turn
    this.c.lerp(this.target && !this.target.dead ? this.target.g.position : P.pos, Math.min(1, dt * 0.3));
    this.ang += dt * 0.22;
    const r = 45,
      x = this.c.x + Math.cos(this.ang) * r,
      z = this.c.z + Math.sin(this.ang) * r;
    g.position.set(x, 30 + this.slot * 6 + Math.sin(this.ang * 3) * 1.5, z);
    g.rotation.set(0.12, Math.atan2(-Math.sin(this.ang), Math.cos(this.ang)), -0.25, "YXZ");
    if ((this.scanT -= dt) <= 0) {
      this.scanT = 0.6;
      this.target = nearestEnemy(g.position, 110, g.position.y);
      if (this.target && !this.hadTarget) bark(this.key, "contact");
      this.hadTarget = !!this.target;
    }
    const t = this.target;
    if (!t || t.dead) return;
    const muz = m.muzzle.getWorldPosition(new V3());
    if (this.burst > 0) {
      if ((this.burstT -= dt) <= 0) {
        this.burst--;
        this.burstT = 0.09;
        const hit = Math.random() < 0.3,
          end = t.g.position.clone().add(new V3(hit ? 0 : R(-2, 2), hit ? 1.2 : 0.05, hit ? 0 : R(-2, 2)));
        tracer(muz, end);
        SND.rifle(d2D(g.position, P.pos) + 15, muz);
        if (hit) {
          t.damage(t.boss ? 20 : 40, false, end, this.key);
          if (t.dead) bark(this.key, "kill");
        } else puff(end, G.mission.ground === "sand" ? T.dust : T.smoke, 0.4, 0.6);
      }
    } else if ((this.gunCd -= dt) <= 0) ((this.burst = 10), (this.gunCd = R(3, 5)));
    if ((this.rocketCd -= dt) <= 0) {
      this.rocketCd = R(8, 12);
      const from = (Math.random() < 0.5 ? m.muzzleL : m.muzzleR).getWorldPosition(new V3()),
        to = t.g.position.clone().add(new V3(R(-2, 2), 0.3, R(-2, 2)));
      SND.rocket();
      tracer(from, to);
      puff(from, T.smoke, 1.2, 1, 1);
      setTimeout(() => G.state === "playing" && explode(to, false, false, this.key), 350);
    }
  }
}

// ---------------- PHYSICS ----------------
function hash2(x, z) {
  const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return v - Math.floor(v);
}
function vnoise(x, z) {
  const xi = Math.floor(x),
    zi = Math.floor(z),
    xf = x - xi,
    zf = z - zi,
    u = xf * xf * (3 - 2 * xf),
    v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi),
    b = hash2(xi + 1, zi),
    c = hash2(xi, zi + 1),
    d = hash2(xi + 1, zi + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}
function fbm(x, z) {
  let t = 0,
    a = 0.5,
    f = 1;
  for (let i = 0; i < 5; i++) {
    t += a * vnoise(x * f, z * f);
    f *= 2;
    a *= 0.5;
  }
  return t;
}
function collide(p, r, feet, self) {
  for (const v of G.vehicles || []) {
    if (v === self || Math.abs(v.pos.y - feet) > 2.5) continue;
    const dx = p.x - v.pos.x,
      dz = p.z - v.pos.z,
      rr = r + v.def.r * 0.85,
      d2 = dx * dx + dz * dz;
    if (d2 < rr * rr && d2 > 1e-6) {
      const d = Math.sqrt(d2);
      p.x += (dx / d) * (rr - d);
      p.z += (dz / d) * (rr - d);
    }
  }
  for (const b of G.colliders) {
    if (b.max.y <= feet + 0.45 || b.min.y > feet + 1.6) continue;
    const cx = clamp(p.x, b.min.x, b.max.x),
      cz = clamp(p.z, b.min.z, b.max.z),
      dx = p.x - cx,
      dz = p.z - cz,
      d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 > 1e-9) {
      const d = Math.sqrt(d2),
        k = (r - d) / d;
      p.x += dx * k;
      p.z += dz * k;
    } else {
      const l = p.x - b.min.x,
        rr = b.max.x - p.x,
        n = p.z - b.min.z,
        f = b.max.z - p.z,
        m = Math.min(l, rr, n, f);
      if (m === l) p.x = b.min.x - r;
      else if (m === rr) p.x = b.max.x + r;
      else if (m === n) p.z = b.min.z - r;
      else p.z = b.max.z + r;
    }
  }
  p.x = clamp(p.x, -125, 125);
  p.z = clamp(p.z, -125, 125);
}
function groundAt(x, z, feet, r) {
  let g = 0;
  for (const b of G.colliders)
    if (b.max.y <= feet + 0.45 && x + r > b.min.x && x - r < b.max.x && z + r > b.min.z && z - r < b.max.z)
      g = Math.max(g, b.max.y);
  return g;
}
const ray = new THREE.Raycaster();
function los(a, b) {
  _d.subVectors(b, a);
  const dist = _d.length();
  ray.set(a, _d.normalize());
  ray.far = dist;
  return ray.intersectObject(G.solid, true).length === 0;
}
function alertAround(pos, r) {
  for (const e of G.enemies) if (!e.dead && d2D(e.g.position, pos) < r) e.alert();
}

// ---------------- EFFECTS ----------------
const FX = [];
function addFX(obj, life, upd, sharedMat = false) {
  G.scene.add(obj);
  FX.push({ obj, life, t: 0, upd, sharedMat });
}
function updateFX(dt) {
  for (let i = FX.length - 1; i >= 0; i--) {
    const f = FX[i];
    f.t += dt;
    f.upd && f.upd(f, f.t / f.life, dt);
    if (f.t >= f.life) {
      G.scene.remove(f.obj);
      if (!f.sharedMat && f.obj.material) f.obj.material.dispose();
      FX.splice(i, 1);
    }
  }
}
function puff(p, map, size, life, rise = 0.4) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false }));
  s.position.copy(p);
  s.scale.setScalar(size);
  s.material.rotation = Math.random() * 6;
  addFX(s, life, (f, k, dt) => {
    s.scale.setScalar(size * (1 + k * 2));
    s.material.opacity = 1 - k;
    s.position.y += rise * dt;
  });
}
function tracer(a, b) {
  const g = new THREE.BufferGeometry().setFromPoints([a, b]);
  const l = new THREE.Line(
    g,
    new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.8 }),
  );
  addFX(l, 0.06, (f, k) => {
    l.material.opacity = 0.8 * (1 - k);
    if (k >= 0.99) g.dispose();
  });
}
const decals = [];
// bullets chip away at targets such as gunboats (explosions still do most of the work)
function bulletTarget(h, dmg) {
  for (let o = h.object; o; o = o.parent)
    for (const t of Object.values(G.targets || {}))
      if (t.g === o && t.alive && (t.label === "gunboat" || t.label === "private jet")) {
        t.hp -= dmg * 0.6;
        hitmarker(false);
        if (t.hp <= 0) destroyTarget(t);
        return true;
      }
  return false;
}
function impact(h) {
  if (G.mission.sea && h.object === G.groundMesh) {
    puff(h.point.clone().setY(h.point.y + 0.3), T.smoke, R(0.5, 0.9), 0.7, 1.2);
    return;
  }
  const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new V3(0, 1, 0);
  const p = h.point.clone().addScaledVector(n, 0.02);
  puff(p, G.mission.ground === "sand" ? T.dust : T.smoke, 0.25, 0.5);
  const dm = new THREE.Mesh(
    geo("decal", () => new THREE.CircleGeometry(0.05, 8)),
    mat("#151310", 1),
  );
  dm.position.copy(p);
  dm.lookAt(p.clone().add(n));
  G.scene.add(dm);
  decals.push(dm);
  if (decals.length > 60) G.scene.remove(decals.shift());
}
// Flat ground decal that grows into place; kept in the shared decal ring buffer
function groundDecal(x, y, z, size, map, grow = 0.15) {
  const m = new THREE.Mesh(
    geo("flatDecal", () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    (MAT["decal_" + map.uuid] ||= new THREE.MeshStandardMaterial({
      map,
      transparent: true,
      depthWrite: false,
      roughness: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    })),
  );
  m.position.set(x, y + 0.02, z);
  m.rotation.y = R(0, 6.28);
  m.scale.setScalar(0.01);
  m.receiveShadow = true;
  G.scene.add(m);
  decals.push(m);
  if (decals.length > 60) G.scene.remove(decals.shift());
  let t = 0;
  G.updaters.push((dt) => {
    if (t >= 1) return;
    t = Math.min(1, t + dt / grow);
    m.scale.setScalar(size * (1 - Math.pow(1 - t, 3)));
  });
}
function explode(pos, hurtPlayer = true, byPlayer = false, by = null) {
  if (MP.active && byPlayer) mpSend("boom", { x: pos.x, y: pos.y, z: pos.z });
  const dist = pos.distanceTo(P.pos);
  const gy = groundAt(pos.x, pos.z, pos.y + 0.5, 0.2);
  if (pos.y - gy < 1.5) groundDecal(pos.x, gy, pos.z, R(3.5, 4.5), T.scorch, 0.12);
  // flying debris
  for (let i = 0; i < 10; i++) {
    const d = new THREE.Mesh(
      geo("debris", () => new THREE.TetrahedronGeometry(0.09)),
      MAT.debris,
    );
    d.position.copy(pos).y += 0.4;
    const v = new V3(R(-6, 6), R(5, 11), R(-6, 6)),
      spin = new V3(R(-9, 9), R(-9, 9), R(-9, 9));
    addFX(
      d,
      R(1.2, 2),
      (f, k, dt) => {
        v.y -= 22 * dt;
        d.position.addScaledVector(v, dt);
        d.rotation.x += spin.x * dt;
        d.rotation.z += spin.z * dt;
        if (d.position.y < gy) {
          d.position.y = gy;
          v.multiplyScalar(0.4);
          v.y = Math.abs(v.y) * 0.5;
        }
      },
      true,
    );
  }
  SND.boom(dist, pos);
  G.shake = Math.max(G.shake, clamp(1.4 - dist / 25, 0, 1.4));
  const light = new THREE.PointLight(0xffa040, 4000, 40, 2);
  light.position.copy(pos).y += 1;
  addFX(light, 0.4, (f, k) => (light.intensity = 4000 * (1 - k)));
  const fire = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: T.fire,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    }),
  );
  fire.position.copy(pos).y += 1;
  addFX(fire, 0.5, (f, k) => {
    fire.scale.setScalar(2 + k * 7);
    fire.material.opacity = 1 - k;
  });
  for (let i = 0; i < 8; i++)
    puff(
      pos.clone().add(new V3(R(-1.5, 1.5), R(0.5, 2.5), R(-1.5, 1.5))),
      T.smoke,
      R(2, 3.5),
      R(2, 3.5),
      1.2,
    );
  for (const e of G.enemies) {
    if (e.dead) continue;
    const d = e.g.position.distanceTo(pos);
    if (d < 8) {
      e.damage(220 * (1 - d / 8) * (by && e.boss ? 0.3 : 1), false, e.g.position.clone().setY(1.2), by); // bosses stay the player's fight
      if (byPlayer && e.dead) hitmarker(true);
    } else if (d < 30) e.alert();
  }
  if (by) return; // support fire: never wrecks the player's vehicles or mission targets
  for (const v of G.vehicles || [])
    if (v.alive) {
      const d = v.pos.distanceTo(pos);
      if (d < 9) v.hurt(110 * (1 - d / 9) * (v.type === "tank" ? 0.3 : 1));
    }
  for (const t of Object.values(G.targets || {}))
    if (t.alive && t.g.visible) {
      const d = Math.max(0, t.g.position.distanceTo(pos) - t.r);
      if (d < 6) {
        t.hp -= 230 * (1 - d / 6);
        if (t.hp <= 0) destroyTarget(t);
        else if (byPlayer) hitmarker(false);
      }
    }
  if (hurtPlayer && !P.vehicle && dist < 8) damagePlayer(130 * (1 - dist / 8), pos);
}
function destroyTarget(t) {
  t.alive = false;
  explode(t.g.position.clone().setY(1.5), false, true);
  const burnt = mat("#1d1b18", 0.95);
  t.g.traverse((m) => {
    if (m.isMesh) m.material = burnt;
  });
  t.g.rotation.z += R(-0.15, 0.15);
  let k = 0;
  G.updaters.push((dt) => {
    if ((k -= dt) <= 0) {
      k = 0.35;
      puff(t.g.position.clone().add(new V3(R(-1, 1), 2, R(-1, 1))), T.smoke, 2.5, 3.5, 1.6);
    }
  });
  notice(`${t.label.toUpperCase()} DESTROYED`);
  feed(`Sgt. Karim <em>⟶</em> ${t.label}`);
  G.score += 300;
}
function dropAmmo(p) {
  const m = new THREE.Mesh(
    geo("ammo", () => new THREE.BoxGeometry(0.3, 0.18, 0.2)),
    mat("#3b4a2c", 0.6, 0.3),
  );
  m.position.set(p.x + R(-0.5, 0.5), 0.09, p.z + R(-0.5, 0.5));
  m.castShadow = true;
  G.scene.add(m);
  G.pickups.push(m);
}

// ---------------- WEAPONS & VIEWMODEL ----------------
const WEAP = {
  rifle: {
    name: "KR-7 CARBINE",
    dmg: 34,
    head: 3,
    rpm: 720,
    mag: 30,
    res: 210,
    spread: 0.035,
    adsSpread: 0.003,
    recoil: 0.014,
    auto: true,
    reload: 2.1,
    fov: 52,
    snd: "rifle",
  },
  dmr: {
    name: "VX-14 MARKSMAN",
    dmg: 80,
    head: 2.5,
    rpm: 170,
    mag: 10,
    res: 50,
    spread: 0.05,
    adsSpread: 0.0004,
    recoil: 0.045,
    auto: false,
    reload: 2.6,
    fov: 20,
    snd: "dmr",
    scope: true,
  },
  smg: {
    name: "MX-9 VECTOR SMG",
    dmg: 24,
    head: 2.6,
    rpm: 1000,
    mag: 32,
    res: 256,
    spread: 0.03,
    adsSpread: 0.006,
    recoil: 0.009,
    auto: true,
    reload: 1.7,
    fov: 58,
    snd: "smg",
  },
  shotgun: {
    name: "SG-12 BREACHER",
    dmg: 19,
    head: 1.6,
    pellets: 9,
    rpm: 75,
    mag: 7,
    res: 42,
    spread: 0.075,
    adsSpread: 0.045,
    recoil: 0.07,
    auto: false,
    reload: 2.8,
    fov: 60,
    snd: "shotgun",
  },
  lmg: {
    name: "HL-6 SAW",
    dmg: 38,
    head: 2.6,
    rpm: 650,
    mag: 100,
    res: 300,
    spread: 0.05,
    adsSpread: 0.006,
    recoil: 0.016,
    auto: true,
    reload: 4.2,
    fov: 50,
    snd: "lmg",
    slow: 0.85, // heavy: walk speed multiplier
  },
  pistol: {
    name: "P-9 SIDEARM",
    dmg: 45,
    head: 2.5,
    rpm: 380,
    mag: 12,
    res: 72,
    spread: 0.03,
    adsSpread: 0.008,
    recoil: 0.03,
    auto: false,
    reload: 1.4,
    fov: 64,
    snd: "pistol",
  },
};
const vmScene = new THREE.Scene(),
  vmRoot = new THREE.Group();
vmScene.add(vmRoot);
const vmHemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1),
  vmSun = new THREE.DirectionalLight(0xffffff, 2);
vmScene.add(vmHemi, vmSun, vmSun.target);
const vmFlashLight = new THREE.PointLight(0xffb060, 0, 3, 2);
vmFlashLight.position.set(0.1, 0, -0.7);
vmRoot.add(vmFlashLight);
const VM = {};
function buildViewmodels() {
  const metal = mat("#55585b", 0.35, 0.7),
    poly = mat("#6b6250", 0.7, 0.05),
    glove = cloth("#5e4f3c"), // coyote-brown gloves read against the dark rifle
    sleeve = camoMat(["#2c2d2a", "#3a3b36", "#1e1f1d", "#46463f"]),
    lens = new THREE.MeshStandardMaterial({
      color: "#330000",
      emissive: "#ff2020",
      emissiveIntensity: 0.4,
      roughness: 0.1,
    });
  const box = (g, w, h, d, x, y, z, m, rx = 0) => {
    const me = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    me.position.set(x, y, z);
    me.rotation.x = rx;
    g.add(me);
    return me;
  };
  const cyl = (g, r, l, x, y, z, m) => {
    const me = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 12), m);
    me.rotation.x = Math.PI / 2;
    me.position.set(x, y, z);
    g.add(me);
    return me;
  };
  // gloved hands that actually wrap the grip / handguard, on tapered sleeves with a cuff
  const pad = mat("#2b2a26", 0.9),
    finger = (h, len, x, y, z, rx, ry, rz) => {
      const f = new THREE.Mesh(
        geo("vmFinger" + len, () => new THREE.CapsuleGeometry(0.0085, len, 3, 8)),
        glove,
      );
      f.position.set(x, y, z);
      f.rotation.set(rx, ry, rz);
      h.add(f);
      return f;
    },
    sleeveOf = (g, x, y, z, dir, len) => {
      const s = new THREE.Group();
      s.position.set(x, y, z);
      s.quaternion.setFromUnitVectors(new V3(0, -1, 0), new V3(...dir).normalize()); // sleeve runs back toward the elbow
      const fa = new THREE.Mesh(
        geo("vmSleeve" + len, () =>
          new THREE.CylinderGeometry(0.036, 0.05, len, 14).translate(0, -len / 2, 0),
        ),
        sleeve,
      );
      s.add(fa);
      const cuff = new THREE.Mesh(
        geo("vmCuff", () => new THREE.CylinderGeometry(0.039, 0.039, 0.035, 14)),
        pad,
      );
      cuff.position.y = -0.01;
      s.add(cuff);
      g.add(s);
    };
  const arms = (g, rx, ry, rz, lx, ly, lz) => {
    // right hand on the pistol grip (grip leans back ~0.3 rad)
    const r = new THREE.Group();
    r.position.set(rx, ry, rz);
    r.rotation.x = -0.3;
    g.add(r);
    r.add(
      mesh(
        geo("vmPalm", () => new RoundedBoxGeometry(0.05, 0.085, 0.045, 2, 0.012)),
        glove,
        0.006,
        0,
        0.03,
      ),
    );
    r.add(
      mesh(
        geo("vmKnuckle", () => new RoundedBoxGeometry(0.054, 0.07, 0.012, 2, 0.005)),
        pad,
        0.008,
        -0.008,
        -0.03,
      ),
    );
    for (let k = 0; k < 4; k++)
      finger(r, 0.034 - (k === 3 ? 0.008 : 0), 0.004, 0.026 - k * 0.019, -0.022, 0, 0, Math.PI / 2);
    finger(r, 0.04, -0.026, 0.03, 0.0, 0.9, 0, 0.25); // thumb over the side
    sleeveOf(g, rx + 0.01, ry - 0.04, rz + 0.05, [0.3, -0.45, 1], 0.4);
    // left hand cupping the handguard: palm underneath, fingers up the far side, thumb along the near side
    const l = new THREE.Group();
    l.position.set(lx, ly, lz);
    g.add(l);
    l.add(
      mesh(
        geo("vmPalmL", () => new RoundedBoxGeometry(0.06, 0.03, 0.085, 2, 0.01)),
        glove,
        0,
        -0.008,
        0,
      ),
    );
    for (let k = 0; k < 4; k++) finger(l, 0.03, 0.03, 0.018, -0.03 + k * 0.02, 0, 0, 0.35);
    finger(l, 0.045, -0.03, 0.02, 0.01, Math.PI / 2, 0, 0.1);
    sleeveOf(g, lx - 0.02, ly - 0.03, lz + 0.04, [-0.35, -0.4, 1], 0.5);
  };
  const mesh = (ge, m, x, y, z) => {
    const me = new THREE.Mesh(ge, m);
    me.position.set(x, y, z);
    return me;
  };
  const flash = (muzzle) => {
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: T.flash,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
      }),
    );
    s.scale.setScalar(0.22);
    s.visible = false;
    muzzle.add(s);
    return s;
  };
  // rifle: shared assault-rifle model plus first-person arms
  let g = new THREE.Group();
  const ar = buildAR();
  g.add(ar.g);
  arms(g, 0.0, -0.095, 0.1, 0.0, -0.045, -0.3);
  // ADS puts the holo-sight reticle (y 0.078 x scale 0.8) exactly on the screen centre
  g.userData = { hip: new V3(0.17, -0.16, -0.36), ads: new V3(0, -0.0624, -0.24), muzzle: ar.muzzle };
  g.userData.flash = flash(ar.muzzle);
  g.userData.mag = ar.mag;
  g.scale.setScalar(0.8);
  VM.rifle = g;
  vmRoot.add(g);
  // pistol
  g = new THREE.Group();
  box(g, 0.034, 0.04, 0.2, 0, 0.03, -0.05, metal);
  box(g, 0.032, 0.11, 0.05, 0, -0.04, 0.02, poly, -0.2);
  box(g, 0.006, 0.012, 0.01, 0, 0.056, -0.14, metal);
  arms(g, 0.0, -0.06, 0.04, -0.01, -0.07, 0.0);
  g.userData = {
    hip: new V3(0.15, -0.14, -0.33),
    ads: new V3(0, -0.058, -0.28),
    muzzle: new THREE.Object3D(),
  };
  g.userData.muzzle.position.set(0, 0.03, -0.17);
  g.add(g.userData.muzzle);
  g.userData.flash = flash(g.userData.muzzle);
  g.visible = false;
  VM.pistol = g;
  vmRoot.add(g);
  // marksman rifle
  g = new THREE.Group();
  box(g, 0.055, 0.08, 0.5, 0, 0, 0, metal);
  box(g, 0.06, 0.07, 0.3, 0, 0, -0.38, poly);
  cyl(g, 0.013, 0.4, 0, 0.012, -0.7, metal);
  cyl(g, 0.022, 0.08, 0, 0.012, -0.92, metal);
  const dmrMag = box(g, 0.04, 0.12, 0.08, 0, -0.09, -0.05, metal, 0.12);
  box(g, 0.05, 0.11, 0.28, 0, -0.02, 0.32, poly);
  box(g, 0.036, 0.11, 0.045, 0, -0.085, 0.1, poly, -0.3);
  cyl(g, 0.03, 0.32, 0, 0.09, -0.05, metal);
  cyl(g, 0.038, 0.06, 0, 0.09, -0.23, metal);
  cyl(g, 0.036, 0.05, 0, 0.09, 0.12, metal);
  arms(g, 0.0, -0.095, 0.1, 0.0, -0.045, -0.36);
  g.userData = { hip: new V3(0.17, -0.16, -0.38), ads: new V3(0, -0.09, -0.2), muzzle: new THREE.Object3D() };
  g.userData.muzzle.position.set(0, 0.012, -0.96);
  g.add(g.userData.muzzle);
  g.userData.flash = flash(g.userData.muzzle);
  g.userData.mag = dmrMag;
  g.scale.setScalar(0.8);
  g.visible = false;
  VM.dmr = g;
  vmRoot.add(g);
  // ---- new primaries: built at the same scale/sight height as the carbine so ADS lines up ----
  const black = mat("#1f2022", 0.45, 0.6),
    tan = mat("#8a7a5c", 0.75, 0.05),
    wood =
      MAT.gunWood ||
      (MAT.gunWood = new THREE.MeshStandardMaterial({ map: T.wood, color: "#7a5434", roughness: 0.6 }));
  // red-dot sight centred at y = 0.078: a housing ring plus a glowing dot that is the reticle
  const redDot = (g, z) => {
    box(g, 0.035, 0.012, 0.06, 0, 0.042, z, black);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.0022, 6, 24), black);
    ring.position.set(0, 0.078, z);
    g.add(ring);
    box(g, 0.006, 0.03, 0.02, 0, 0.055, z, black);
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.0016, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xff2a2a }),
    );
    dot.position.set(0, 0.078, z);
    g.add(dot);
  };
  const finish = (g, key, muzzleZ, muzzleY, hip, mag) => {
    g.userData = { hip, ads: new V3(0, -0.0624, -0.24), muzzle: new THREE.Object3D(), mag };
    g.userData.muzzle.position.set(0, muzzleY, muzzleZ);
    g.add(g.userData.muzzle);
    g.userData.flash = flash(g.userData.muzzle);
    g.scale.setScalar(0.8);
    g.visible = false;
    VM[key] = g;
    vmRoot.add(g);
  };
  // SMG: stubby receiver, long suppressor, vertical grip, folding stock
  g = new THREE.Group();
  box(g, 0.05, 0.07, 0.32, 0, 0, -0.05, black);
  box(g, 0.052, 0.02, 0.3, 0, 0.042, -0.06, metal); // top rail
  cyl(g, 0.022, 0.26, 0, 0.005, -0.33, black); // suppressor
  box(g, 0.04, 0.05, 0.14, 0, -0.03, -0.2, tan); // handguard
  box(g, 0.028, 0.09, 0.03, 0, -0.08, -0.22, tan, 0.1); // vertical grip
  const smgMag = box(g, 0.032, 0.16, 0.045, 0, -0.1, -0.06, black, 0.05);
  box(g, 0.034, 0.1, 0.045, 0, -0.07, 0.07, tan, -0.25); // pistol grip
  box(g, 0.012, 0.05, 0.22, 0.02, 0.0, 0.22, metal); // folding stock arms
  box(g, 0.012, 0.05, 0.22, -0.02, 0.0, 0.22, metal);
  box(g, 0.05, 0.08, 0.02, 0, -0.01, 0.33, black);
  redDot(g, -0.05);
  arms(g, 0.0, -0.095, 0.1, 0.0, -0.06, -0.22);
  finish(g, "smg", -0.47, 0.005, new V3(0.16, -0.155, -0.34), smgMag);
  // SHOTGUN: long barrel over a magazine tube, pump fore-end, wooden stock, bead sight
  g = new THREE.Group();
  box(g, 0.05, 0.075, 0.28, 0, 0, 0, black);
  cyl(g, 0.014, 0.6, 0, 0.022, -0.43, metal); // barrel
  cyl(g, 0.013, 0.5, 0, -0.015, -0.38, black); // mag tube
  const pump = box(g, 0.045, 0.045, 0.16, 0, -0.012, -0.3, wood);
  box(g, 0.045, 0.1, 0.24, 0, -0.03, 0.27, wood, -0.12); // stock
  box(g, 0.036, 0.09, 0.04, 0, -0.07, 0.1, wood, -0.3);
  for (let i = 0; i < 4; i++) cyl(g, 0.008, 0.035, 0.03, 0.0, -0.05 + i * 0.03, mat("#b03020", 0.5)); // shell carrier
  box(g, 0.006, 0.01, 0.006, 0, 0.042, -0.72, metal);
  redDot(g, -0.12);
  arms(g, 0.0, -0.095, 0.1, 0.0, -0.06, -0.3);
  finish(g, "shotgun", -0.74, 0.022, new V3(0.17, -0.16, -0.36), null);
  VM.shotgun.userData.pump = pump;
  // LMG: heavy receiver, finned barrel shroud, box magazine, folded bipod, carry handle
  g = new THREE.Group();
  box(g, 0.065, 0.09, 0.42, 0, 0, -0.02, black);
  box(g, 0.068, 0.025, 0.4, 0, 0.055, -0.02, metal);
  for (let i = 0; i < 6; i++) box(g, 0.06, 0.06, 0.012, 0, 0.0, -0.3 - i * 0.035, black); // cooling fins
  cyl(g, 0.016, 0.62, 0, 0.0, -0.52, metal);
  cyl(g, 0.026, 0.07, 0, 0.0, -0.85, black); // flash hider
  const box_ = box(g, 0.1, 0.12, 0.12, 0.02, -0.1, -0.05, mat("#3d4230", 0.8)); // 100-round box
  box(g, 0.04, 0.03, 0.18, 0, 0.1, -0.08, black); // carry handle
  box(g, 0.012, 0.012, 0.3, 0.025, -0.03, -0.55, metal); // folded bipod legs
  box(g, 0.012, 0.012, 0.3, -0.025, -0.03, -0.55, metal);
  box(g, 0.05, 0.1, 0.28, 0, -0.02, 0.3, black);
  box(g, 0.036, 0.11, 0.045, 0, -0.08, 0.12, black, -0.3);
  redDot(g, 0.06);
  arms(g, 0.0, -0.095, 0.12, 0.0, -0.05, -0.32);
  finish(g, "lmg", -0.9, 0.0, new V3(0.18, -0.17, -0.38), box_);
}

const QUALITY = {
  LOW: { pr: 0.85, shadow: 0, bloom: false, smaa: false, grass: 1000, clutter: 350 }, // shadow 0 = off
  HIGH: { pr: 1.5, shadow: 2048, bloom: true, smaa: true, grass: 4000, clutter: 1400 },
  ULTRA: { pr: 2, shadow: 4096, bloom: true, smaa: true, grass: 8000, clutter: 2400, ao: true },
  EXTREME: { pr: 2.5, shadow: 4096, bloom: true, smaa: true, grass: 14000, clutter: 3600, ao: true },
};
let timeOfDay = "MISSION";
try {
  timeOfDay = localStorage.getItem("if_tod") || "MISSION";
} catch {}
let quality = "HIGH",
  primary = "rifle"; // slot-1 weapon chosen in the menu
try {
  primary = localStorage.getItem("if_primary") || "rifle";
} catch {}
if (!["rifle", "smg", "shotgun", "lmg"].includes(primary)) primary = "rifle";
// first launch: pick a level the machine can hold (integrated / software GPUs and small CPUs start on LOW)
function autoQuality() {
  try {
    const gl = renderer.getContext(),
      ext = gl.getExtension("WEBGL_debug_renderer_info"),
      gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "";
    if (
      (navigator.maxTouchPoints > 0 && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) || // phones
      /swiftshader|llvmpipe|software|intel|mali|adreno|powervr|vivante/i.test(gpu) ||
      (navigator.hardwareConcurrency || 8) <= 4 ||
      (navigator.deviceMemory || 8) <= 4
    )
      return "LOW";
  } catch {}
  return "HIGH";
}
try {
  quality = localStorage.getItem("if_quality") || autoQuality();
} catch {}
if (!QUALITY[quality]) quality = "HIGH";
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    tint: { value: new V3(1, 1, 1) },
    sat: { value: 1.1 },
    contrast: { value: 1.08 },
    vig: { value: 0.35 },
    grain: { value: 0.035 },
    time: { value: 0 },
    dmg: { value: 0 },
    sunPos: { value: new THREE.Vector2(-9, -9) },
    sunVis: { value: 0 },
    aspect: { value: 1.78 },
    rays: { value: 1 },
    shadowCol: { value: new V3(0, 0, 0) },
    highCol: { value: new V3(0, 0, 0) },
  },
  vertexShader:
    "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec3 tint; uniform float sat, contrast, vig, grain, time, dmg, sunVis, aspect, rays; uniform vec2 sunPos; uniform vec3 shadowCol, highCol; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){ vec2 uv = vUv; vec4 c = texture2D(tDiffuse, uv);
      if (dmg > 0.0){ vec2 o = (uv - 0.5) * 0.008 * dmg; c.r = texture2D(tDiffuse, uv + o).r; c.b = texture2D(tDiffuse, uv - o).b; }
      vec3 col = c.rgb * tint; float l = dot(col, vec3(0.2126, 0.7152, 0.0722)); col = mix(vec3(l), col, sat - dmg * 0.7); col = (col - 0.5) * contrast + 0.5;
      // split toning: tint shadows and highlights separately (teal-orange film look), then a soft filmic shoulder
      float lum = clamp(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
      col += shadowCol * (1.0 - smoothstep(0.0, 0.5, lum)) + highCol * smoothstep(0.45, 1.0, lum);
      col = col / (1.0 + max(col - 0.85, 0.0) * 0.4);
      if (sunVis > 0.001) {
        vec2 a = vec2(aspect, 1.0), d = (uv - sunPos) * a;
        col += vec3(1.0, 0.86, 0.62) * sunVis * (0.3 / (1.0 + dot(d, d) * 70.0) + 0.05 * smoothstep(0.5, 0.0, abs(d.x)) / (1.0 + abs(d.y) * 300.0));
        // god rays: march toward the sun and gather bright sky pixels (light shafts through gaps)
        if (rays > 0.0) {
          vec2 st = (sunPos - uv) / 24.0; vec2 q = uv + st * h(uv + time); float w = 1.0, acc = 0.0;
          for (int i = 0; i < 24; i++) { vec3 s = texture2D(tDiffuse, q).rgb; acc += smoothstep(0.75, 1.3, dot(s, vec3(0.333))) * w; w *= 0.94; q += st; }
          col += vec3(1.0, 0.8, 0.55) * acc * sunVis * rays * 0.045;
        }
        vec2 axis = vec2(0.5) - sunPos;
        for (int i = 0; i < 4; i++) {
          float f = float(i), k = 0.55 + f * 0.48, r = 0.03 + mod(f * 0.037, 0.09);
          float g = length((uv - (sunPos + axis * 2.0 * k)) * a);
          col += vec3(0.5 + 0.3 * sin(f * 2.1), 0.6, 0.9 - 0.25 * f) * sunVis * 0.06 * smoothstep(r, r * 0.55, g);
        }
      }
      col *= 1.0 - vig * smoothstep(0.3, 0.85, distance(uv, vec2(0.5)));
      col += (h(uv * vec2(1920.0, 1080.0) + time) - 0.5) * grain;
      gl_FragColor = vec4(col, c.a); }`,
};
let composer, worldPass, vmPass, bloomPass, gradePass, smaaPass, aoPass, dofPass;
function setupComposer() {
  composer = new EffectComposer(renderer);
  worldPass = new RenderPass(new THREE.Scene(), camera);
  vmPass = new RenderPass(vmScene, camera);
  vmPass.clear = false;
  vmPass.clearDepth = true;
  bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.3, 0.5, 1.4);
  gradePass = new ShaderPass(GradeShader);
  smaaPass = new SMAAPass(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
  aoPass = new GTAOPass(new THREE.Scene(), camera, innerWidth, innerHeight);
  aoPass.blendIntensity = 0.9;
  dofPass = new BokehPass(new THREE.Scene(), camera, { focus: 20, aperture: 0.0004, maxblur: 0.007 });
  dofPass.enabled = false;
  for (const p of [worldPass, aoPass, vmPass, dofPass, bloomPass, new OutputPass(), gradePass, smaaPass])
    composer.addPass(p);
  applyQuality();
}
// low-FPS guard: if a level can't hold ~30 fps, step down one level (once per few seconds) and remember it
const PERF = { t: 0, n: 0, cool: 8 };
function perfWatch(dt) {
  if ((PERF.cool -= dt) > 0) return;
  PERF.t += dt;
  PERF.n++;
  if (PERF.t < 4) return;
  const fps = PERF.n / PERF.t,
    lv = ["LOW", "HIGH", "ULTRA", "EXTREME"],
    i = lv.indexOf(quality);
  PERF.t = PERF.n = 0;
  if (fps >= 28) return;
  if (i <= 0) {
    // already LOW: render fewer pixels instead (weak phones / old PCs), down to 0.55
    const pr = renderer.getPixelRatio();
    if (pr > 0.6) (renderer.setPixelRatio(Math.max(0.55, pr - 0.15)), (PERF.cool = 4));
    return;
  }
  quality = lv[i - 1];
  try {
    localStorage.setItem("if_quality", quality);
  } catch {}
  applyQuality();
  $("gfx")
    .querySelectorAll("button")
    .forEach((b) => (b.className = b.textContent === quality ? "on" : ""));
  notice(`LOW FPS — GRAPHICS SET TO ${quality}`);
  PERF.cool = 4;
}
function applyQuality() {
  const q = QUALITY[quality],
    pr = Math.min(devicePixelRatio || 1, q.pr);
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight);
  composer.setPixelRatio(pr);
  composer.setSize(innerWidth, innerHeight);
  bloomPass.enabled = q.bloom;
  smaaPass.enabled = q.smaa;
  aoPass.enabled = !!q.ao;
  gradePass.uniforms.rays.value = q.ao ? 1 : q.bloom ? 0.7 : 0; // sun shafts; LOW renders without the composer
  if (G.sun && G.sun.castShadow !== q.shadow > 0) {
    // turning shadows on/off changes every lit shader, so they recompile once
    G.sun.castShadow = q.shadow > 0;
    G.scene.traverse((o) => o.material && [].concat(o.material).forEach((m) => (m.needsUpdate = true)));
  }
  if (G.sun && q.shadow) {
    G.sun.shadow.mapSize.setScalar(q.shadow);
    if (G.sun.shadow.map) {
      G.sun.shadow.map.dispose();
      G.sun.shadow.map = null;
    }
  }
}

function fire() {
  const w = WEAP[P.cur],
    s = P.ammo[P.cur];
  P.shotFired = true;
  if (s.mag <= 0) {
    SND.click();
    P.fireCd = 0.3;
    if (s.res > 0) startReload();
    return;
  }
  s.mag--;
  P.fireCd = 60 / w.rpm;
  G.shots++;
  SND[w.snd]();
  const vm = VM[P.cur];
  vm.userData.flash.visible = true;
  vm.userData.flash.material.rotation = Math.random() * 6;
  vm.userData.flash.scale.setScalar(R(0.16, 0.3));
  P.flashT = 0.04;
  ejectCasing();
  G.worldFlash.intensity = 30;
  vmFlashLight.intensity = 3;
  const rec = w.recoil * (1 - P.ads * 0.35) * (P.crouch ? 0.7 : 1);
  P.pitch += rec;
  P.yaw += (Math.random() - 0.5) * rec * 0.6;
  P.kick = 1;
  const spread = w.spread * (P.moving ? 1.8 : 1) * (P.crouch ? 0.7 : 1) * (1 - P.ads) + w.adsSpread * P.ads;
  alertAround(P.pos, G.mission.alarm ? 14 : 60); // stealth missions: suppressed weapons
  camera.updateMatrixWorld();
  const targets = [
    G.solid,
    G.groundMesh,
    ...G.enemies.filter((e) => !e.dead).map((e) => e.g),
    ...mpTargets(),
  ];
  // shotguns fire several pellets; damage falls off past 15 m
  for (let i = 0; i < (w.pellets || 1); i++) {
    camera.getWorldDirection(_d);
    _r.setFromMatrixColumn(camera.matrixWorld, 0);
    _u.setFromMatrixColumn(camera.matrixWorld, 1);
    _d.addScaledVector(_r, (Math.random() - 0.5) * 2 * spread)
      .addScaledVector(_u, (Math.random() - 0.5) * 2 * spread)
      .normalize();
    ray.set(camera.position, _d);
    ray.far = w.pellets ? 60 : 400;
    const h = ray.intersectObjects(targets, true)[0];
    if (!h) continue;
    const e = h.object.userData.enemy,
      dmg = w.pellets ? w.dmg * clamp(1.4 - h.distance / 25, 0.25, 1) : w.dmg;
    if (e && !e.dead) hitEnemy(e, h, dmg, w.head);
    else if (!bulletTarget(h, dmg) && i < 4) impact(h);
    if (MP.active && i === 0)
      mpSend("sh", { tx: +h.point.x.toFixed(1), ty: +h.point.y.toFixed(1), tz: +h.point.z.toFixed(1) });
  }
  if (w.pellets) P.pumpT = 0.5;
}
// Brass casing flung out of the ejection port, bouncing on the ground
function ejectCasing() {
  const c = new THREE.Mesh(
    geo("casing", () => new THREE.CylinderGeometry(0.006, 0.006, 0.028, 6)),
    MAT.brass,
  );
  camera.updateMatrixWorld();
  _r.setFromMatrixColumn(camera.matrixWorld, 0);
  _u.setFromMatrixColumn(camera.matrixWorld, 1);
  camera.getWorldDirection(_d);
  c.position
    .copy(camera.position)
    .addScaledVector(_r, 0.12)
    .addScaledVector(_u, -0.06)
    .addScaledVector(_d, 0.3);
  const v = _r.clone().multiplyScalar(R(1.8, 2.6)).addScaledVector(_u, R(1.6, 2.4)).add(P.vel),
    floor = P.pos.y + 0.01;
  let spin = R(15, 30);
  addFX(
    c,
    1.6,
    (f, k, dt) => {
      v.y -= 20 * dt;
      c.position.addScaledVector(v, dt);
      c.rotation.x += spin * dt;
      c.rotation.z += spin * 0.6 * dt;
      if (c.position.y < floor) {
        c.position.y = floor;
        v.multiplyScalar(0.35);
        if (v.y < -0.8) SND.tink();
        v.y = Math.abs(v.y);
        spin *= 0.5;
      }
    },
    true,
  );
}
const shootTargets = () => [
  G.solid,
  G.groundMesh,
  ...G.enemies.filter((e) => !e.dead).map((e) => e.g),
  ...mpTargets(),
];
const mpTargets = () => (MP.active ? [...MP.remotes.values()].filter((r) => !r.dead).map((r) => r.g) : []);
function hitEnemy(e, h, dmg, headMult) {
  let part = h.object.userData.part;
  if (!part) {
    const hy = h.point.y - e.g.position.y;
    part = hy > 1.5 ? "head" : hy < 0.85 ? "limb" : "body";
  }
  const m = part === "head" ? headMult : part === "limb" ? 0.75 : part === "gun" ? 0.5 : 1;
  e.damage(dmg * m, part === "head", h.point);
  G.hits++;
  hitmarker(e.dead, part === "head");
}
function startReload() {
  const w = WEAP[P.cur],
    s = P.ammo[P.cur];
  if (P.reloading > 0 || s.mag >= w.mag || s.res <= 0) return;
  P.reloading = w.reload;
  SND.reload(w.reload);
}
function switchWeapon(k) {
  if (k === P.cur || P.switching > 0) return;
  P.cur = k;
  P.reloading = 0;
  P.switching = 0.4;
}
function throwGrenade() {
  if (P.grenades <= 0 || P.reloading > 0) return;
  P.grenades--;
  camera.getWorldDirection(_d);
  const m = new THREE.Mesh(
    geo("gren", () => new THREE.SphereGeometry(0.07, 10, 8)),
    mat("#3c4630", 0.6, 0.3),
  );
  m.castShadow = true;
  m.position.copy(camera.position).addScaledVector(_d, 0.6);
  G.scene.add(m);
  G.grenades.push({
    m,
    v: _d
      .clone()
      .multiplyScalar(17)
      .add(new V3(0, 4, 0))
      .add(P.vel),
    t: 2.4,
  });
}
function enemyGrenade(e) {
  const s = e.g.position.clone().setY(1.6),
    tgt = P.pos.clone().add(new V3(R(-2.5, 2.5), 0, R(-2.5, 2.5))),
    t = 1.4;
  const v = new V3((tgt.x - s.x) / t, (0.07 - s.y + 11 * t * t) / t, (tgt.z - s.z) / t);
  const m = new THREE.Mesh(
    geo("gren", () => new THREE.SphereGeometry(0.07, 10, 8)),
    mat("#3c4630", 0.6, 0.3),
  );
  m.position.copy(s);
  m.castShadow = true;
  G.scene.add(m);
  G.grenades.push({ m, v, t: 2.8, enemy: true });
}
function updateGrenades(dt) {
  for (let i = G.grenades.length - 1; i >= 0; i--) {
    const g = G.grenades[i],
      p = g.m.position;
    g.v.y -= 22 * dt;
    const prev = p.clone();
    p.addScaledVector(g.v, dt);
    if (p.y < 0.07) {
      p.y = 0.07;
      g.v.y *= -0.35;
      g.v.x *= 0.6;
      g.v.z *= 0.6;
    }
    for (const b of G.colliders)
      if (b.containsPoint(p)) {
        p.copy(prev);
        g.v.x *= -0.4;
        g.v.z *= -0.4;
        g.v.y *= 0.5;
        break;
      }
    if ((g.t -= dt) <= 0) {
      G.scene.remove(g.m);
      G.grenades.splice(i, 1);
      explode(p.clone(), true, !g.enemy);
    }
  }
}

Object.assign(CHAR, {
  MANTA: { n: "LT. ROOK · MANTA", c: "#6fb7ff", p: 1.1, r: 1.02, f: 1 },
  TRIDENT: { n: "CMDR. KANE", c: "#9ab0c0", p: 0.5, r: 0.9 },
  HARPOON: { n: "HARPOON", c: "#7fd6e0", p: 0.6, r: 1.0 },
});
DOSSIER.push(
  {
    k: "MANTA",
    name: "LT. SANA ROOK",
    call: '"MANTA"',
    role: "Navy submariner · Act III",
    age: "34",
    origin: "Karachi, Pakistan",
    bio: [
      "Grew up on the Karachi waterfront, daughter of a lighthouse keeper. Joined the navy at eighteen and qualified on submarines before she was twenty-five.",
      "Commanded the coalition's only mini-sub detachment in the Gulf of Sahel. When Noor needed someone who could think like a submarine captain, Rook was the only name on the list.",
      "Lends Karim her mini-sub for Kraken Rock — and spends the whole mission on the radio sounding like she wants it back.",
    ],
    traits: "Precise, warm, allergic to waste. Talks to her boat like it can hear her.",
    missions: "Missions 9–10",
    quote: "Deep is safe. Quiet is safer. Fast is for people who don't plan.",
  },
  {
    k: "TRIDENT",
    name: "CMDR. IDRIS KANE",
    call: '"TRIDENT"',
    role: "Captain of the S-41 Kraken · Act III",
    age: "52",
    origin: "Unknown — three passports",
    bio: [
      "A former navy submarine commander dismissed after selling sonar codes to a private buyer. He has captained boats for smugglers, militias and governments ever since.",
      "Meridian Maritime bought him with the Kraken: an old diesel hunter-killer from a scrapyard navy, refitted with Black Meridian money.",
      "His orders were simple: deliver the Forge rockets to the Kharzan City waterfront on the morning of the accord.",
    ],
    traits: "Patient, cold, theatrical on the radio. Believes every war is just a contract with a deadline.",
    missions: "Missions 9–10",
    quote: "Everyone above the surface is in a hurry. That is why they lose.",
  },
);

// ---------------- INTEL FILES ----------------
// One hidden document per mission, usually on a table inside an enterable house.
// Together they tell the story behind the story; all eight unlock a secret file in the epilogue.
const INTEL = [
  {
    title: "COURIER'S NOTE",
    from: "Found in Al-Rahim · handwritten, unsigned",
    text: [
      "The engineer arrives Thursday. Keep her blindfolded until the compound — she must not see the road.",
      "The foreigner pays in gold, not dinars. He asked twice whether Ironclad has a new commander. I told him nothing. He already knew.",
      "Burn this.",
    ],
  },
  {
    title: "VARGA'S NOTEBOOK",
    from: "Found in Qasr · torn pages, pencil",
    text: [
      "Day 2. They want my phased-array work. They call it Ember, as if a name makes it smaller.",
      "Day 3. A man checks my calculations every night. Polite. Coalition accent. He knew the frequency our jets use for approach — that is not public.",
      "If anyone finds this: the towers share one cooling plant. Kill the plant and the whole ridge goes dark.",
    ],
  },
  {
    title: "BLACK MERIDIAN INVOICE",
    from: "Found on Hadar Ridge · printed, stamped PAID",
    text: [
      "Client: Kharzan Reconstruction Fund — account ending 7731.",
      "Services: site security, Hadar Ridge (40 contractors, 90 days). Hazard rate applied.",
      "Approved by: D. Voss. Countersigned: M.B.",
      'Note in the margin: "Reconstruction money paying for the war. Clean."',
    ],
  },
  {
    title: "A LETTER TO MIRA",
    from: "Found in Old Town · in Kestrel's flight bag",
    text: [
      "Mira, my little bird — if Mummy is reading this to you, Daddy is flying late again.",
      "The city is very loud tonight, but I can see the river from up here, and it looks like the one in your drawing.",
      "Keep my wings safe for me. When this is over I will teach you to fly a real one. That is a promise.",
    ],
  },
  {
    title: "LOGISTICS MEMO 4471",
    from: "Found at the Route 9 checkpoint · coalition letterhead",
    text: [
      "Priority movement, no inspection: 18 crates, 'agricultural pumps', Route 9 to Port Sahel.",
      "Escort: local militia (paid). Coalition patrols to be re-tasked north for the window 0200–0600.",
      "Authorised: Maj. M. Brandt, Liaison Office.",
      "The same initials as the Black Meridian invoice. Noor will want to see this.",
    ],
  },
  {
    title: "AL-MANSUR SHIP'S LOG",
    from: "Found at Port Sahel · ship's office",
    text: [
      "Cargo received: 18 crates from the Route 9 convoy. Manifest says pumps. Crew says they hum when the sun is on them.",
      "Contact ashore: a woman they call Silk. She pays the crew double to forget her face.",
      "Destination after unloading: inland, 'the Forge'. Buyer: Rasul. Broker: Silk. Insurance: Brandt.",
    ],
  },
  {
    title: "BRANDT'S DECRYPTED MESSAGE",
    from: "Found at the Forge · recovered from a burned laptop",
    text: [
      "To Silk. Summit security plans delivered. Rockets launch during the opening speech.",
      "When the coalition retaliates, Rasul takes the blame and I lead the response. A hero for the cameras, a promotion for me, contracts for Meridian.",
      "Rasul thinks we are partners. Let him.",
    ],
  },
  {
    title: "THE JACKAL'S JOURNAL",
    from: "Found in Qal'at Sabr · the commander's quarters",
    text: [
      "I was a colonel. I believed in a country with borders and laws. Then the ceasefire died and nobody came.",
      "Brandt came. He brought money, guns, and a promise that the north would be mine. I see now he was selling me the way he sold everything else.",
      "If I fall at dawn, let them remember that the war was bought, not born.",
    ],
  },
];
const SECRET_FILE =
  "CLASSIFIED — ADDENDUM. Six weeks after the accord, Captain Noor received an anonymous bank statement. Account 7731 of the Kharzan Reconstruction Fund was still active. Since Brandt's arrest it had paid out four times — to a shipping company in a country with no coalition troops and no war yet. Noor put the statement in a folder marked IRONCLAD and locked it in her desk.";
const intelFound = () => {
  try {
    return JSON.parse(localStorage.getItem("if_intel")) || {};
  } catch {
    return {};
  }
};
function collectIntel(idx) {
  const f = intelFound();
  f[idx] = true;
  try {
    localStorage.setItem("if_intel", JSON.stringify(f));
  } catch {}
  G.intelGot = true;
  const doc = INTEL[idx],
    el = $("doc");
  el.innerHTML = `<small>INTEL RECOVERED · ${Object.keys(f).length}/${INTEL.length}</small><b>${doc.title}</b><i>${doc.from}</i>${doc.text.map((t) => `<p>${t}</p>`).join("")}`;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 14000);
  SND.beep();
  G.score += 250;
  feed("Sgt. Karim <em>⟶</em> intel recovered");
}
// a glowing folder on a table inside one of the houses (or somewhere quiet if the map has none)
function placeIntel(L, idx) {
  let p;
  if (L.houses.length) {
    const h = L.houses[Math.floor(rnd() * L.houses.length)];
    p = h.table.clone();
  } else {
    const f = L.free(0, 0, 30, 1.5);
    L.crate(f.x, f.z, 1);
    p = new V3(f.x, 1.06, f.z);
  }
  L.intelPos = p;
  const g = new THREE.Group();
  g.position.copy(p);
  const folder = new THREE.Mesh(
    geo("folder", () => new THREE.BoxGeometry(0.32, 0.03, 0.24)),
    mat("#b8903a", 0.8),
  );
  const paper = new THREE.Mesh(
    geo("paper", () => new THREE.BoxGeometry(0.28, 0.01, 0.2)),
    mat("#eee6d2", 0.9),
  );
  paper.position.y = 0.02;
  paper.rotation.y = 0.15;
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: T.flash,
      color: 0xffd27a,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.5,
    }),
  );
  glow.scale.setScalar(0.7);
  glow.position.y = 0.1;
  g.add(folder, paper, glow);
  L.scene.add(g);
  const got = !!intelFound()[idx];
  if (got) glow.visible = false; // already in the archive: still there, no longer highlighted
  L.updaters.push(() => {
    if (!g.parent || G.state !== "playing") return;
    glow.material.opacity = 0.35 + 0.25 * Math.sin(performance.now() / 300);
    if (P.pos.distanceTo(_v.set(p.x, P.pos.y, p.z)) < 1.4 && Math.abs(P.pos.y + 0.8 - p.y) < 1.5) {
      g.parent.remove(g);
      collectIntel(idx);
    }
  });
}
function renderIntelArchive() {
  const f = intelFound();
  $("igrid").innerHTML =
    INTEL.map((d, i) =>
      f[i]
        ? `<div class="dcard" data-i="${i}" style="--c:#d9b45a"><b>${String(i + 1).padStart(2, "0")} · ${d.title}</b><small>${d.from}</small><div class="more">${d.text.map((t) => `<p>${t}</p>`).join("")}</div></div>`
        : `<div class="dcard locked" style="--c:#555"><b>${String(i + 1).padStart(2, "0")} · ???</b><small>Not recovered — search the houses in ${MISSIONS[i].name}</small></div>`,
    ).join("") +
    (Object.keys(f).length === INTEL.length
      ? `<div class="dcard on" style="--c:#c0392b"><b>SECRET FILE</b><div class="more"><p>${FINAL_SECRET}</p></div></div>`
      : "");
  $("icount").textContent = `${Object.keys(f).length} / ${INTEL.length} RECOVERED`;
}

INTEL.push(
  {
    title: "HARBINGER FUEL LOG",
    from: "Found on the Harbinger platform · clipboard",
    text: [
      "Diesel, 140 tonnes, to S-41. Signed for by Cmdr. I. Kane. Paid from account 7731.",
      "Next window: Kraken Rock, Pen 2. Tide at 0130. No lights on the approach.",
      'Someone has written underneath: "Last job. After this I disappear."',
    ],
  },
  {
    title: "KANE'S SAILING ORDERS",
    from: "Found at Kraken Rock · sealed envelope",
    text: [
      "Cargo: 18 units, Forge pattern. Target: waterfront, accord ceremony, 0700.",
      "On completion proceed to rendezvous Point Ash. Payment on arrival.",
      "Orders issued by: the Board. Not Meridian. Not Brandt. The Board.",
    ],
  },
);
INTEL.push(
  {
    title: "CROWE'S PHONE",
    from: "Found in Souq Al-Nour · cracked screen, still unlocked",
    text: [
      'Last message, unsent: "Deal done. Envelope to the airstrip. Tell H. to keep the engines warm."',
      "Contacts list: GENERAL, SHIPPING 1, SHIPPING 2, BANK, and one saved only as a silk-moth emoji.",
    ],
  },
  {
    title: "HANGAR FUEL DOCKET",
    from: "Found at Wadi Faris · hangar office clipboard",
    text: [
      "Jet N-77B. Fuel: full. Catering: one passenger, vegetarian, no alcohol. Destination field left blank.",
      'Pencilled in the margin: "Second leg — Aurel. She doesn\'t fly with us. She drives."',
    ],
  },
  {
    title: "THE LEDGER — PAGE ONE",
    from: "Found at Villa Serein · printed from the study terminal",
    text: [
      "Account 7731. Opened eleven years ago with four signatures. Every war in Kharzan since then appears in it as a line item.",
      'The last entry is dated the morning you arrived: "Security, Villa Serein — paid in full." Somebody knew you were coming. Noor has started a new folder.',
    ],
  },
);
const ACT4_EPILOGUE =
  "Task Force Ironclad was stood down for the last time. Malik opened a garage in Kharzan City. Reyes went back to medical school. Noor kept the IRONCLAD folder in a locked drawer and never opened it again. Karim flew home to Chattogram, and this time he stayed.";
const CREDITS_HTML = `<div class="credits"><img src="assets/th-logo.png" alt="TH logo" /><div><small>DEVELOPED BY TH TEAM · DESIGNED BY</small><b>MD. TOWFIQ BIN HASAN</b><a href="https://towfiqbinhasan.com" target="_blank" rel="noopener">towfiqbinhasan.com</a><small>Head scan: Lee Perry-Smith by Infinite-Realities (CC BY 3.0)</small></div></div>`;
const ACT3_EPILOGUE =
  "Task Force Ironclad was stood down for the second time. Manta got her boat back with one torpedo still aboard and a long list of complaints. Karim went home to Chattogram for a month and watched the cargo ships come in at dawn, the way he had as a boy.";
const FINAL_SECRET =
  "CLASSIFIED — ADDENDUM II. Kane never named the Board. But the sailing orders were printed on paper from a hotel in a neutral capital, and the hotel's guest list for that week included a retired coalition general, two shipping magnates and a woman registered under the name M. Devereux — six weeks after Silk was declared dead at the Forge. Noor added the list to the IRONCLAD folder. It is getting thicker.";

// ---------------- SEA: ocean surface, underwater, boats & submarine ----------------
// Gerstner waves: [dirX, dirZ, wavelength, amplitude, steepness]. The same set drives the GPU surface
// and waveH() on the CPU, so boats ride the waves you see.
const WAVES = [
  [1, 0.25, 42, 0.42, 0.55],
  [0.6, -0.8, 23, 0.26, 0.5],
  [-0.35, 0.94, 12, 0.13, 0.45],
  [0.85, 0.5, 6.5, 0.06, 0.35],
].map(([x, z, L, A, Q]) => {
  const n = Math.hypot(x, z),
    k = (2 * Math.PI) / L;
  return { dx: x / n, dz: z / n, k, c: Math.sqrt(9.8 / k), A, Q };
});
function waveH(x, z) {
  const t = WIND.value;
  let h = 0;
  for (const w of WAVES) h += w.A * Math.sin(w.k * (w.dx * x + w.dz * z - w.c * t));
  return h;
}
function makeOcean(night) {
  const g = new THREE.PlaneGeometry(1400, 1400, 280, 280);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.MeshPhysicalMaterial({
    color: night ? "#06202a" : "#0c4252",
    roughness: 0.1,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  let wv = "",
    nv = "";
  for (const w of WAVES) {
    const f = `(${w.k.toFixed(4)} * (dot(vec2(${w.dx.toFixed(4)}, ${w.dz.toFixed(4)}), position.xz) - ${w.c.toFixed(4)} * uTime))`;
    wv += `gD += vec3(${(w.Q * w.A * w.dx).toFixed(4)} * cos(${f}), ${w.A.toFixed(4)} * sin(${f}), ${(w.Q * w.A * w.dz).toFixed(4)} * cos(${f}));\n`;
    nv += `gS += vec2(${(w.A * w.k * w.dx).toFixed(4)}, ${(w.A * w.k * w.dz).toFixed(4)}) * cos(${f});\n`;
  }
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = WIND;
    sh.vertexShader = ("uniform float uTime;\nvarying float vH;\n" + sh.vertexShader)
      .replace(
        "#include <beginnormal_vertex>",
        `vec2 gS = vec2(0.0);\n${nv}vec3 objectNormal = normalize(vec3(-gS.x, 1.0, -gS.y));`,
      )
      .replace(
        "#include <begin_vertex>",
        `vec3 gD = vec3(0.0);\n${wv}vec3 transformed = position + gD;\nvH = gD.y;`,
      );
    // white foam on the crests, a little brighter where the slope breaks
    sh.fragmentShader = ("varying float vH;\n" + sh.fragmentShader).replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.92, 0.95), smoothstep(0.42, 0.85, vH) * 0.55);
      diffuseColor.rgb += vec3(0.0, 0.05, 0.05) * smoothstep(-0.2, 0.6, vH);`,
    );
  };
  m.customProgramCacheKey = () => "ocean";
  const o = new THREE.Mesh(g, m);
  o.receiveShadow = true;
  return o;
}
// above / below the surface: fog, grade and hearing all change when the camera dips under
const SEA = { under: false };
function updateUnderwater() {
  if (!G.mission || !G.mission.sea || !G.scene) return;
  const under = camera.position.y < waveH(camera.position.x, camera.position.z) - 0.05;
  if (under === SEA.under) return;
  SEA.under = under;
  const f = G.scene.fog,
    u = gradePass.uniforms;
  if (under) {
    SEA.fog = [f.color.getHex(), f.density];
    SEA.tint = u.tint.value.clone();
    SEA.bg = G.scene.background;
    G.scene.background = f.color;
    f.color.set(G.mission.time === "night" ? 0x07303a : 0x0a3d4c);
    f.density = 0.055;
    u.tint.value.set(0.7, 1.0, 1.08);
  } else {
    f.color.setHex(SEA.fog[0]);
    f.density = SEA.fog[1];
    u.tint.value.copy(SEA.tint);
    G.scene.background = SEA.bg;
  }
  G.underwater = under;
}

// ---- patrol boat (also used, retinted, for enemy gunboats) ----
function makeBoatModel(enemy = false) {
  const g = new THREE.Group(),
    [b, c] = vparts(g),
    hullM = paintMat(enemy ? "#2b2f33" : "#4a5560"),
    deck = mat("#3a3c3a", 0.85),
    dark = mat("#151515", 0.85),
    metal = mat("#3a3b3a", 0.4, 0.8),
    glass = new THREE.MeshPhysicalMaterial({ color: "#2a3a44", roughness: 0.05, metalness: 0.4 });
  // V-hull from an extruded cross-section, tapered to a bow
  const sh = new THREE.Shape();
  sh.moveTo(0, -0.2);
  sh.lineTo(1.25, 0.35);
  sh.lineTo(1.3, 1.1);
  sh.lineTo(-1.3, 1.1);
  sh.lineTo(-1.25, 0.35);
  sh.closePath();
  const hg = new THREE.ExtrudeGeometry(sh, { depth: 7.5, bevelEnabled: false });
  hg.translate(0, 0, -3.9);
  const ps = hg.attributes.position;
  for (let i = 0; i < ps.count; i++) {
    const z = ps.getZ(i);
    if (z > 1.5) {
      const k = 1 - ((z - 1.5) / 2.1) * 0.85; // narrow toward the bow
      ps.setX(i, ps.getX(i) * k);
      ps.setY(i, ps.getY(i) + (z - 1.5) * 0.12);
    }
  }
  hg.computeVertexNormals();
  const hull = new THREE.Mesh(hg, hullM);
  hull.castShadow = hull.receiveShadow = true;
  g.add(hull);
  b(2.3, 0.08, 6.2, 0, 1.12, -0.5, deck);
  b(1.8, 1.0, 1.8, 0, 1.65, -0.6, hullM); // wheelhouse
  b(1.7, 0.5, 0.05, 0, 2.0, 0.32, glass, -0.35);
  b(1.9, 0.08, 2.0, 0, 2.18, -0.65, deck);
  c(0.03, 0.03, 1.4, 0.6, 2.9, -1.1, metal, "y", 6); // radar mast
  b(0.8, 0.06, 0.12, 0.6, 3.5, -1.1, dark);
  for (const sx of [-1.1, 1.1]) {
    b(0.05, 0.45, 5.6, sx, 1.4, -0.4, metal); // rails
    b(0.4, 0.8, 0.3, sx * 0.4, 1.2, -4.0, dark); // outboards
  }
  decalPlane(g, stencil(enemy ? "MM-7" : "IC · 31"), 1.2, 0.28, 1.27, 0.75, 0.6, 0, Math.PI / 2);
  c(0.04, 0.04, 0.5, 0, 1.4, 2.2, metal, "y");
  const gun = subGroup(g, 0, 1.7, 2.2),
    [gb, gc] = vparts(gun);
  gb(0.14, 0.18, 0.7, 0, 0.05, 0.1, metal);
  gc(0.03, 0.03, 0.9, 0, 0.08, 0.85, metal, "z");
  gb(0.5, 0.35, 0.04, 0, 0.05, 0.3, hullM);
  const muzzle = subGroup(gun, 0, 0.08, 1.35);
  return { g, wheels: [], gun, muzzle };
}
// ---- mini-submarine ----
function makeSubModel() {
  const g = new THREE.Group(),
    [b, c] = vparts(g),
    hull = paintMat("#2c3438"),
    dark = mat("#121414", 0.8),
    glow = lampMat("#9fe6ff", 1.6);
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.95, 5.2, 8, 20).rotateX(Math.PI / 2), hull);
  body.position.y = 0.95;
  body.castShadow = true;
  g.add(body);
  b(0.9, 0.9, 1.8, 0, 2.0, 0.4, hull); // sail
  b(0.12, 0.8, 1.2, 0, 2.6, 0.2, hull);
  c(0.06, 0.06, 1.0, 0.2, 2.9, 0.6, dark, "y", 8); // periscope
  for (const sx of [-1, 1]) {
    b(1.2, 0.08, 0.6, sx * 1.0, 1.0, -2.7, hull); // dive planes
    b(0.6, 0.06, 0.5, sx * 1.1, 1.9, 0.6, hull);
  }
  b(0.08, 1.4, 0.6, 0, 1.0, -3.2, hull); // rudder
  c(0.55, 0.55, 0.5, 0, 0.95, -3.55, dark, "z", 18); // shrouded propeller
  const port = new THREE.Mesh(new THREE.CircleGeometry(0.35, 20), glow);
  port.position.set(0, 1.05, 3.55);
  g.add(port);
  // headlight for the dark water
  const lamp = new THREE.SpotLight(0xcfefff, 0, 45, 0.5, 0.6, 1.4);
  lamp.position.set(0, 1.0, 3.4);
  lamp.target.position.set(0, 0.6, 12);
  g.add(lamp, lamp.target);
  const muzzle = subGroup(g, 0, 0.6, 3.6);
  return { g, wheels: [], muzzle, lamp };
}

// boat & sub movement: planar driving on the water, the sub can also change depth
function updateWaterCraft(v, dt, k, thr, st) {
  const sub = v.type === "sub",
    max = sub ? 10 : 22,
    acc = sub ? 4 : 9;
  if (thr) v.speed += thr * acc * dt;
  else v.speed *= 1 - Math.min(1, 0.7 * dt);
  v.speed = clamp(v.speed, -max * 0.35, max);
  v.heading += st * (sub ? 0.6 : 1.0) * dt * clamp(Math.abs(v.speed) / 4, 0.25, 1) * Math.sign(v.speed || 1);
  v.pos.x += Math.sin(v.heading) * v.speed * dt;
  v.pos.z += Math.cos(v.heading) * v.speed * dt;
  const surf = waveH(v.pos.x, v.pos.z);
  if (sub) {
    const up = (k.Space || k.ShiftLeft ? 1 : 0) - (k.KeyC || k.ControlLeft ? 1 : 0);
    v.depthV += (up * 3 - v.depthV) * Math.min(1, dt * 2);
    v.pos.y = clamp(v.pos.y + v.depthV * dt, -20, surf - 0.7);
    if (v.pos.y > surf - 1.2) v.pos.y += (surf - 0.7 - v.pos.y) * Math.min(1, dt * 3); // ride the swell when surfaced
    v.lamp.intensity = v.pos.y < -2 && P.vehicle === v ? 400 : 0;
  } else v.pos.y = surf - 0.25;
  collide(v.pos, v.def.r, v.pos.y - (sub ? 0 : 1), v);
  // pitch and roll from the wave slope under the hull
  const fx = Math.sin(v.heading),
    fz = Math.cos(v.heading),
    front = waveH(v.pos.x + fx * 3, v.pos.z + fz * 3),
    back = waveH(v.pos.x - fx * 3, v.pos.z - fz * 3),
    left = waveH(v.pos.x + fz * 1.2, v.pos.z - fx * 1.2),
    right = waveH(v.pos.x - fz * 1.2, v.pos.z + fx * 1.2),
    surfaced = !sub || v.pos.y > surf - 1.3;
  const pitch = surfaced ? -Math.atan2(front - back, 6) - (sub ? 0 : v.speed * 0.006) : -v.depthV * 0.08,
    roll = surfaced ? Math.atan2(left - right, 2.4) - st * Math.abs(v.speed) * 0.012 : -st * 0.1;
  v.g.rotation.x += (pitch - v.g.rotation.x) * Math.min(1, dt * 4);
  v.g.rotation.z += (roll - v.g.rotation.z) * Math.min(1, dt * 4);
  // wake foam behind a boat, bubbles behind a diving sub
  if (Math.abs(v.speed) > 3 && Math.random() < dt * 18) {
    const p = v.pos.clone().add(_v.set(-fx * 3.8 + R(-0.6, 0.6), 0, -fz * 3.8 + R(-0.6, 0.6)));
    if (sub && !surfaced) puff(p.setY(v.pos.y + 0.9), T.smoke, R(0.2, 0.4), 1.6, 1.5);
    else puff(p.setY(surf + 0.15), T.smoke, R(0.8, 1.6), 1.8, 0.05);
  }
}

// ---- torpedo: runs straight at the sub's depth, explodes on contact or after its run ----
function fireTorpedo(v) {
  const m = v.muzzle.getWorldPosition(new V3()),
    dir = new V3(Math.sin(v.heading), 0, Math.cos(v.heading)),
    me = new THREE.Mesh(
      geo("torp", () => new THREE.CapsuleGeometry(0.16, 1.6, 4, 10).rotateX(Math.PI / 2)),
      mat("#4a5052", 0.4, 0.7),
    );
  me.position.copy(m);
  me.lookAt(m.clone().add(dir));
  G.scene.add(me);
  SND.rocket();
  let life = 7,
    bub = 0;
  G.updaters.push((dt) => {
    if (!me.parent) return;
    life -= dt;
    me.position.addScaledVector(dir, 26 * dt);
    if ((bub -= dt) <= 0) {
      bub = 0.05;
      puff(me.position.clone(), T.smoke, 0.25, 1.2, 1.2);
    }
    const p = me.position,
      hitT = Object.values(G.targets).some(
        (t) => t.alive && t.g.visible && Math.hypot(t.g.position.x - p.x, t.g.position.z - p.z) < t.r + 1,
      ),
      hitWall = G.colliders.some(
        (b) =>
          p.x > b.min.x && p.x < b.max.x && p.z > b.min.z && p.z < b.max.z && p.y < b.max.y && p.y > b.min.y,
      );
    if (life <= 0 || hitT || hitWall) {
      G.scene.remove(me);
      explode(p.clone(), false, true);
      puff(p.clone().setY(waveH(p.x, p.z) + 0.5), T.smoke, 6, 2.5, 3); // water column
    }
  });
}

// ---- war going on around you: jets overhead, artillery glow on the horizon, AA tracers at night ----
function warAmbience(M) {
  let jetT = R(8, 18),
    flashT = R(2, 5);
  const night = M.time === "night" || M.time === "dusk";
  G.updaters.push((dt) => {
    if (G.state !== "playing" && G.state !== "cutscene") return;
    if ((jetT -= dt) <= 0) {
      jetT = R(25, 45);
      flyover();
    }
    if ((flashT -= dt) <= 0) {
      flashT = R(2.5, 6);
      const a = R(0, 6.28),
        r = R(260, 420),
        p = new V3(camera.position.x + Math.cos(a) * r, R(4, 30), camera.position.z + Math.sin(a) * r);
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: T.flash,
          color: 0xffb070,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
      );
      s.position.copy(p);
      const size = R(40, 90);
      addFX(s, R(0.4, 0.9), (f, k) => {
        s.scale.setScalar(size * (0.6 + k));
        s.material.opacity = (1 - k) * (night ? 0.9 : 0.35);
      });
      if (night && rnd() < 0.5)
        for (let i = 0; i < 6; i++) {
          const from = p.clone().setY(0),
            to = from.clone().add(new V3(R(-40, 40), R(120, 220), R(-40, 40)));
          setTimeout(() => G.scene && tracer(from, to), i * 120);
        }
    }
  });
}
function flyover() {
  const g = new THREE.Group(),
    body = mat("#59606a", 0.5, 0.6);
  const f = new THREE.Mesh(new THREE.ConeGeometry(0.7, 9, 10).rotateX(Math.PI / 2), body);
  g.add(f);
  const w = new THREE.Mesh(new THREE.BoxGeometry(8, 0.12, 2.4), body);
  w.position.z = -1;
  g.add(w);
  const t = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.8, 1.4), body);
  t.position.set(0, 0.9, -3.6);
  g.add(t);
  const burn = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: T.fire, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  burn.position.z = -4.8;
  burn.scale.setScalar(2.2);
  g.add(burn);
  const a = R(0, 6.28),
    c = camera.position,
    start = new V3(c.x + Math.cos(a) * 700, R(90, 140), c.z + Math.sin(a) * 700),
    end = new V3(c.x - Math.cos(a) * 700, start.y, c.z - Math.sin(a) * 700);
  const wing = new V3(-Math.sin(a) * 18, 0, Math.cos(a) * 18);
  const pair = [g, g.clone()];
  pair.forEach((j, i) => {
    j.position.copy(start).addScaledVector(wing, i);
    j.lookAt(end.clone().addScaledVector(wing, i));
    addFX(j, 7, (fx, k) => (j.position.lerpVectors(start, end, k).addScaledVector(wing, i).y += i * 6), true);
  });
  // engine roar swelling as they pass overhead
  if (AC) {
    const out = route(null, 0.5);
    const s = AC.createBufferSource(),
      fl = AC.createBiquadFilter(),
      gn = AC.createGain(),
      t0 = AC.currentTime;
    s.buffer = noiseBuf;
    s.loop = true;
    fl.type = "lowpass";
    fl.frequency.setValueAtTime(300, t0);
    fl.frequency.linearRampToValueAtTime(2500, t0 + 3.5);
    fl.frequency.linearRampToValueAtTime(250, t0 + 7);
    gn.gain.setValueAtTime(0.0001, t0);
    gn.gain.exponentialRampToValueAtTime(0.5, t0 + 3.4);
    gn.gain.exponentialRampToValueAtTime(0.0001, t0 + 7);
    s.connect(fl).connect(gn).connect(out);
    s.start(t0);
    s.stop(t0 + 7.1);
  }
}

// ---------------- VEHICLES ----------------
const VDEF = {
  jeep: {
    name: "MULE 4x4",
    armor: 0.5,
    r: 1.9,
    camD: 7.5,
    camH: 2.2,
    help: "W/S drive · A/D steer · SPACE brake · LMB mounted MG · E exit",
  },
  tank: {
    name: "RHINO TANK",
    armor: 0.06,
    r: 3.1,
    camD: 12,
    camH: 3.4,
    help: "W/S drive · A/D turn · LMB 120mm cannon · RMB coax MG · E exit",
  },
  apc: {
    name: "BISON 8x8 APC",
    armor: 0.18,
    r: 2.6,
    camD: 11,
    camH: 3.4,
    help: "W/S drive · A/D steer · SPACE brake · LMB 30mm autocannon · RMB anti-tank missile · E exit",
  },
  boat: {
    name: "SEA WOLF PATROL BOAT",
    armor: 0.4,
    r: 2.4,
    camD: 10,
    camH: 3,
    help: "W/S throttle · A/D steer · LMB machine gun · RMB rocket · E leave the boat",
  },
  sub: {
    name: "MANTA MINI-SUB",
    armor: 0.35,
    r: 2.2,
    camD: 9,
    camH: 2.4,
    help: "W/S throttle · A/D steer · C dive · SPACE rise · LMB torpedo · RMB sonar ping · E exit (surface first)",
  },
  heli: {
    name: "HORNET GUNSHIP",
    armor: 0.3,
    r: 3.6,
    camD: 16,
    camH: 3.5,
    help: "Wait for ENGINE 100% · SPACE/SHIFT climb · C descend · W/S fly · A/D turn · LMB gun · RMB rockets · E exit (land first)",
  },
};
function vparts(g) {
  const b = (w, h, d, x, y, z, m, rx = 0, ry = 0, rz = 0) => {
    const me = new THREE.Mesh(
      geo("rbox", () => new RoundedBoxGeometry(1, 1, 1, 3, 0.08)),
      m,
    );
    me.scale.set(w, h, d);
    me.position.set(x, y, z);
    me.rotation.set(rx, ry, rz);
    me.castShadow = me.receiveShadow = true;
    g.add(me);
    return me;
  };
  const c = (r1, r2, l, x, y, z, m, axis = "x", seg = 24) => {
    const me = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, l, seg), m);
    if (axis === "x") me.rotation.z = Math.PI / 2;
    if (axis === "z") me.rotation.x = Math.PI / 2;
    me.position.set(x, y, z);
    me.castShadow = me.receiveShadow = true;
    g.add(me);
    return me;
  };
  return [b, c];
}
const paintMat = (c) => {
  const t = T.paint,
    col = new THREE.Color(c);
  if (t.userData.nor) col.lerp(WHITE, 0.45);
  return new THREE.MeshPhysicalMaterial(
    Object.assign(
      { color: col, map: t, roughness: 0.75, metalness: 0.35, clearcoat: 0.15, clearcoatRoughness: 0.8 },
      t.userData.nor
        ? {
            normalMap: t.userData.nor,
            roughnessMap: t.userData.rough,
            normalScale: new THREE.Vector2(0.7, 0.7),
          }
        : { bumpMap: t, bumpScale: 0.3 },
    ),
  );
};
const subGroup = (par, x, y, z) => {
  const q = new THREE.Group();
  q.position.set(x, y, z);
  par.add(q);
  return q;
};
// Stencilled lettering on a transparent decal (vehicle numbers, unit markings)
function stencil(text, w = 512, h = 128, color = "rgba(225,220,200,.85)") {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d");
  x.font = `700 ${h * 0.7}px Oswald, sans-serif`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillStyle = color;
  x.fillText(text, w / 2, h / 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({
    map: t,
    transparent: true,
    roughness: 0.8,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
}
const decalPlane = (g, mat_, w, h, x, y, z, rx = 0, ry = 0) => {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat_);
  p.position.set(x, y, z);
  p.rotation.set(rx, ry, 0, "YXZ");
  g.add(p);
  return p;
};
// Off-road tyre: tread blocks drawn around the circumference
function tyreMat() {
  if (MAT.tyre) return MAT.tyre;
  const t = canvasTex(256, (x, s) => {
    x.fillStyle = "#1b1b1b";
    x.fillRect(0, 0, s, s);
    x.fillStyle = "#0a0a0a";
    for (let i = 0; i < 16; i++) {
      const u = (i / 16) * s;
      x.fillRect(u, 0, s / 40, s * 0.45);
      x.fillRect(u + s / 32, s * 0.55, s / 40, s * 0.45);
    }
  });
  return (MAT.tyre = new THREE.MeshStandardMaterial({
    map: t,
    bumpMap: t,
    bumpScale: 2,
    roughness: 0.95,
    color: "#4a4a4a",
  }));
}
// Tank track: link plates repeating along the belt; each tank gets its own copy so it can scroll
function trackMat() {
  const t = canvasTex(128, (x, s) => {
    x.fillStyle = "#1e1d1b";
    x.fillRect(0, 0, s, s);
    x.fillStyle = "#353330";
    for (let i = 0; i < 4; i++) x.fillRect(0, i * (s / 4) + 4, s, s / 4 - 10);
    x.fillStyle = "#0c0c0b";
    x.fillRect(s * 0.45, 0, s * 0.1, s);
  });
  t.repeat.set(1, 14);
  return new THREE.MeshStandardMaterial({
    map: t,
    bumpMap: t,
    bumpScale: 3,
    roughness: 0.85,
    metalness: 0.4,
  });
}
// Soft dark blob under a vehicle so it reads as touching the ground even when the sun is low
function contactShadow() {
  const m = (MAT.blob ||= new THREE.MeshBasicMaterial({
    map: canvasTex(128, (x, s) => {
      x.clearRect(0, 0, s, s);
      const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, "rgba(0,0,0,.8)");
      g.addColorStop(0.6, "rgba(0,0,0,.45)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      x.fillStyle = g;
      x.fillRect(0, 0, s, s);
    }),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  }));
  return new THREE.Mesh(
    geo("vblob", () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    m,
  );
}
const FOOTPRINT = {
  jeep: [2.7, 4.9],
  tank: [4.6, 7.8],
  heli: [3.6, 9.5],
  apc: [3.6, 8.2],
  boat: [2.8, 8],
  sub: [2.2, 7.5],
};
const lampMat = (c, i = 2) =>
  new THREE.MeshStandardMaterial({ color: "#fff", emissive: c, emissiveIntensity: i });

function makeJeep() {
  const g = new THREE.Group(),
    [b, c] = vparts(g),
    paint = paintMat("#56603f"),
    dark = mat("#161616", 0.85),
    metal = mat("#3a3a3a", 0.35, 0.85),
    seat = cloth("#2e2a24"),
    canvas = cloth("#5b5640");
  const glass = new THREE.MeshPhysicalMaterial({
    color: "#8fa3b0",
    roughness: 0.05,
    transparent: true,
    opacity: 0.3,
  });
  // body
  b(1.9, 0.45, 4.1, 0, 0.8, 0, paint);
  b(1.88, 0.3, 1.5, 0, 1.15, 1.3, paint, -0.05);
  b(1.9, 0.5, 1.7, 0, 1.25, -1.2, paint);
  b(1.9, 0.14, 0.9, 0, 1.08, 0.2, paint); // door sills
  // grille, bumper, winch, headlights with guards
  for (let i = 0; i < 7; i++) b(0.06, 0.36, 0.05, -0.36 + i * 0.12, 0.98, 2.08, dark);
  b(2.05, 0.16, 0.2, 0, 0.62, 2.16, metal);
  c(0.08, 0.08, 0.55, 0, 0.7, 2.25, dark, "x", 12);
  for (const sx of [-0.68, 0.68]) {
    c(0.11, 0.11, 0.06, sx, 1.05, 2.08, lampMat("#ffeec8", 1.6), "z");
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.012, 6, 16), metal);
    ring.position.set(sx, 1.05, 2.12);
    g.add(ring);
  }
  // fender flares, mirrors, tail lights
  for (const sx of [-1, 1]) {
    for (const z of [1.35, -1.35]) b(0.24, 0.08, 1.1, sx * 1.03, 0.98, z, dark);
    b(0.04, 0.04, 0.25, sx * 0.98, 1.5, 0.6, metal);
    b(0.15, 0.11, 0.03, sx * 1.1, 1.58, 0.56, dark);
    b(0.1, 0.16, 0.04, sx * 0.82, 1.1, -2.07, lampMat("#ff2a1a", 1.2));
  }
  // windscreen and roll cage
  b(1.8, 0.65, 0.04, 0, 1.62, 0.52, glass, -0.25);
  b(1.86, 0.06, 0.08, 0, 1.94, 0.44, metal, -0.25);
  for (const sx of [-0.88, 0.88]) {
    c(0.04, 0.04, 1.1, sx, 1.6, -0.55, metal, "y");
    c(0.035, 0.035, 1.6, sx, 2.15, -1.3, metal, "z");
  }
  b(1.8, 0.07, 0.07, 0, 2.15, -0.55, metal);
  b(1.8, 0.07, 0.07, 0, 2.15, -2.05, metal);
  // seats, stowage, jerrycans, spare wheel, antenna
  for (const sx of [-0.45, 0.45]) {
    b(0.5, 0.12, 0.5, sx, 1.1, -0.1, seat);
    b(0.5, 0.55, 0.12, sx, 1.4, -0.38, seat);
  }
  b(1.2, 0.3, 0.6, 0, 1.65, -1.6, canvas, 0, 0, 0.02);
  for (const sx of [-0.62, 0.62]) b(0.2, 0.36, 0.28, sx, 1.3, -2.15, paintMat("#4a5236"));
  c(0.42, 0.42, 0.28, 0, 1.25, -2.2, tyreMat(), "z");
  c(0.008, 0.004, 2.4, -0.85, 2.9, -1.95, metal, "y", 4);
  // unit marking on the hood
  decalPlane(g, stencil("IC · 07"), 0.9, 0.22, 0, 1.305, 1.3, -Math.PI / 2 + 0.05);
  // mounted MG
  c(0.05, 0.05, 0.45, 0, 1.95, -0.9, metal, "y");
  const gun = subGroup(g, 0, 2.2, -0.9),
    [gb, gc] = vparts(gun);
  gb(0.14, 0.18, 0.7, 0, 0.1, 0.1, metal);
  gc(0.03, 0.03, 0.9, 0, 0.12, 0.85, metal, "z");
  gc(0.045, 0.045, 0.12, 0, 0.12, 1.28, dark, "z");
  gb(0.12, 0.14, 0.18, 0.12, 0.05, 0.05, mat("#3b3d2e", 0.8)); // ammo can
  gb(0.5, 0.35, 0.04, 0, 0.05, 0.3, paint);
  const muzzle = subGroup(gun, 0, 0.12, 1.35),
    wheels = [],
    front = [];
  for (const [x, z] of [
    [0.98, 1.35],
    [-0.98, 1.35],
    [0.98, -1.35],
    [-0.98, -1.35],
  ]) {
    const piv = subGroup(g, x, 0.45, z),
      w = subGroup(piv, 0, 0, 0),
      [, wc] = vparts(w);
    wc(0.45, 0.45, 0.32, 0, 0, 0, tyreMat(), "x", 28);
    wc(0.26, 0.26, 0.34, 0, 0, 0, metal, "x", 12);
    wc(0.08, 0.08, 0.36, 0, 0, 0, dark, "x", 8);
    wheels.push(w);
    if (z > 0) front.push(piv);
  }
  return { g, wheels, front, gun, muzzle };
}

function makeTank() {
  const g = new THREE.Group(),
    [b, c] = vparts(g),
    paint = paintMat("#5a5e44"),
    dark = mat("#1b1b1a", 0.9),
    metal = mat("#2e2e2c", 0.45, 0.8),
    rubber = mat("#151515", 0.95),
    tracks = [];
  // hull
  b(3.0, 0.8, 6.2, 0, 1.15, 0, paint);
  b(3.0, 0.5, 1.3, 0, 1.15, 3.35, paint, 0.55);
  b(3.0, 0.5, 0.9, 0, 1.1, -3.3, paint, -0.4);
  for (const s of [-1, 1]) {
    // running gear: track belt, 7 road wheels, sprocket and idler, side skirt
    const tm = trackMat();
    tracks.push(tm);
    b(0.75, 0.85, 6.9, s * 1.8, 0.55, 0, tm);
    for (let i = 0; i < 7; i++) {
      const z = -2.7 + i * 0.9;
      c(0.36, 0.36, 0.16, s * 2.19, 0.46, z, rubber, "x", 20);
      c(0.24, 0.24, 0.18, s * 2.2, 0.46, z, metal, "x", 12);
    }
    c(0.42, 0.42, 0.3, s * 2.12, 0.7, 3.2, metal, "x", 12);
    c(0.38, 0.38, 0.3, s * 2.12, 0.66, -3.25, metal, "x", 16);
    b(0.1, 0.55, 6.2, s * 2.3, 1.0, 0.1, paint);
    for (let i = 0; i < 6; i++) c(0.03, 0.03, 0.04, s * 2.36, 1.12, -2.5 + i * 1.0, metal, "x", 6); // skirt bolts
    b(0.85, 0.08, 7.0, s * 1.8, 1.3, 0, paint);
    // stowage boxes, headlights, tow hooks, fuel drums
    b(0.5, 0.38, 1.3, s * 1.75, 1.55, -1.4, mat("#3d3a2c", 0.8));
    c(0.1, 0.1, 0.1, s * 1.2, 1.45, 3.45, lampMat("#ffeec8", 1.4), "z");
    b(0.12, 0.2, 0.18, s * 0.9, 0.8, 3.75, metal);
    c(0.28, 0.28, 0.9, s * 0.8, 1.55, -3.5, mat("#3a3d2e", 0.7, 0.3), "x");
  }
  // engine deck grilles
  for (let i = 0; i < 8; i++) b(2.0, 0.04, 0.08, 0, 1.57, -1.6 - i * 0.18, dark);
  // driver hatch with periscopes
  c(0.36, 0.36, 0.08, -0.6, 1.58, 2.4, paint, "y");
  for (const x of [-0.85, -0.6, -0.35]) b(0.16, 0.08, 0.1, x, 1.62, 2.75, mat("#1a242c", 0.1, 0.8));
  // turret
  const turret = subGroup(g, 0, 1.55, -0.3),
    [tb, tc] = vparts(turret);
  tb(2.5, 0.75, 3.0, 0, 0.38, 0, paint);
  tb(2.1, 0.6, 1.0, 0, 0.32, 1.85, paint, -0.35);
  tb(2.3, 0.5, 0.8, 0, 0.35, -1.85, paint);
  for (const s of [-1, 1]) {
    // reactive armour bricks and smoke grenade launchers
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 2; j++) tb(0.08, 0.22, 0.4, s * 1.3, 0.25 + j * 0.26, 0.9 - i * 0.45, paint);
    for (let i = 0; i < 4; i++) {
      const l = tc(0.06, 0.06, 0.3, s * 1.1, 0.75, 1.0 - i * 0.14, dark, "z", 8);
      l.rotation.set(-0.6, 0, s * 0.5);
    }
  }
  // stowage basket around the turret rear
  for (const s of [-1, 1]) tb(0.04, 0.4, 1.0, s * 1.15, 0.5, -2.6, metal);
  tb(2.34, 0.04, 0.04, 0, 0.7, -3.1, metal);
  tb(2.2, 0.3, 0.9, 0, 0.35, -2.6, mat("#4a4636", 0.9));
  // commander cupola with MG, gunner sight, antennas
  tc(0.42, 0.45, 0.25, 0.55, 0.85, -0.3, paint, "y");
  tb(0.1, 0.12, 0.6, 0.55, 1.1, 0.05, metal);
  tc(0.02, 0.02, 0.6, 0.55, 1.13, 0.5, metal, "z", 6);
  tc(0.25, 0.25, 0.3, -0.6, 0.85, 0.2, metal, "y");
  tb(0.4, 0.3, 0.35, -0.75, 0.9, 1.0, paint);
  tb(0.3, 0.18, 0.02, -0.75, 0.92, 1.18, mat("#1a242c", 0.05, 0.9));
  tc(0.015, 0.008, 2.5, -0.9, 1.9, -1.2, metal, "y", 4);
  tc(0.015, 0.008, 1.8, 0.9, 1.5, -1.4, metal, "y", 4);
  // gun barrel with thermal sleeve rings, fume extractor and muzzle brake
  const barrel = subGroup(turret, 0, 0.45, 1.9),
    [bb, bc] = vparts(barrel);
  bc(0.13, 0.11, 4.4, 0, 0, 2.2, metal, "z");
  bc(0.2, 0.2, 0.9, 0, 0, 1.1, metal, "z");
  for (let i = 0; i < 4; i++) bc(0.135, 0.135, 0.05, 0, 0, 1.8 + i * 0.6, dark, "z");
  bc(0.18, 0.18, 0.45, 0, 0, 2.9, metal, "z");
  bb(0.32, 0.22, 0.4, 0, 0, 4.45, dark);
  bc(0.03, 0.03, 0.6, 0.45, 0.1, 1.3, metal, "z");
  decalPlane(g, stencil("RHINO 21"), 1.3, 0.32, 1.52, 1.25, 0.6, 0, Math.PI / 2);
  decalPlane(g, stencil("RHINO 21"), 1.3, 0.32, -1.52, 1.25, 0.6, 0, -Math.PI / 2);
  return {
    g,
    turret,
    barrel,
    tracks,
    muzzle: subGroup(barrel, 0, 0, 4.7),
    muzzle2: subGroup(barrel, 0.45, 0.1, 1.65),
    wheels: [],
  };
}

// 8-wheeled armoured personnel carrier with a remote weapon station
function makeAPC() {
  const g = new THREE.Group(),
    [b, c] = vparts(g),
    paint = paintMat("#5c5f48"),
    dark = mat("#171716", 0.9),
    metal = mat("#3a3b38", 0.4, 0.8),
    glass = new THREE.MeshPhysicalMaterial({ color: "#3a4a52", roughness: 0.05, metalness: 0.3 });
  // hull: belly, upper box, sloped glacis, sloped side armour, flat roof
  b(2.5, 0.7, 6.6, 0, 1.0, 0, paint);
  b(2.7, 0.9, 5.2, 0, 1.75, -0.5, paint);
  b(2.6, 0.12, 1.9, 0, 1.6, 2.75, paint, 0.42); // glacis plate
  b(2.4, 0.5, 0.4, 0, 1.15, 3.3, paint, -0.3); // nose
  for (const sx of [-1, 1]) {
    b(0.14, 0.75, 6.0, sx * 1.42, 1.25, 0, paint, 0, 0, sx * 0.25); // angled side armour
    for (let i = 0; i < 4; i++) b(0.05, 0.12, 0.3, sx * 1.52, 1.95, -2.4 + i * 1.5, dark); // stowage hooks
    b(0.1, 0.18, 0.06, sx * 1.0, 1.25, 3.47, lampMat("#ffeec8", 1.4)); // headlights
    b(0.12, 0.14, 0.04, sx * 1.15, 1.4, -3.32, lampMat("#ff2a1a", 1.1));
    for (let k = 0; k < 3; k++) c(0.06, 0.06, 0.3, sx * (0.95 - k * 0.14), 2.35, 1.45, dark, "z", 8); // smoke launchers
  }
  b(2.6, 0.08, 5.0, 0, 2.24, -0.55, mat("#4e513d", 0.85)); // roof plate
  b(1.0, 0.24, 0.2, -0.55, 2.0, 1.9, glass, 0.3); // driver vision block
  for (const [hx, hz] of [
    [0.65, -1.2],
    [-0.65, -1.2],
    [0, -2.4],
  ])
    c(0.32, 0.32, 0.08, hx, 2.3, hz, paint, "y", 18); // hatches
  b(1.8, 1.3, 0.12, 0, 1.6, -3.35, paint); // rear ramp
  b(0.9, 0.05, 0.05, 0, 1.6, -3.43, metal);
  decalPlane(g, stencil("IC · 21"), 1.2, 0.28, 1.5, 1.7, 0.8, 0, Math.PI / 2);
  decalPlane(g, stencil("IC · 21"), 1.2, 0.28, -1.5, 1.7, 0.8, 0, -Math.PI / 2);
  c(0.008, 0.004, 2.6, 1.1, 3.5, -2.8, metal, "y", 4); // antennas
  c(0.008, 0.004, 2.0, -1.1, 3.2, -2.8, metal, "y", 4);
  // remote weapon station: rotating mount, 30 mm cannon, sensor box
  c(0.55, 0.6, 0.25, 0, 2.38, 0.2, metal, "y", 20);
  const gun = subGroup(g, 0, 2.75, 0.2),
    [gb, gc] = vparts(gun);
  gb(0.8, 0.45, 0.9, 0, 0, 0, paint);
  gb(0.3, 0.3, 0.3, 0.55, 0.05, 0.2, dark); // optics box
  gb(0.22, 0.12, 0.04, 0.55, 0.05, 0.36, glass);
  gc(0.06, 0.06, 1.6, 0, 0.02, 1.1, metal, "z", 12);
  gc(0.085, 0.085, 0.25, 0, 0.02, 1.9, dark, "z", 12); // muzzle brake
  gc(0.1, 0.1, 0.35, -0.45, 0.1, 0.2, mat("#55583f", 0.8), "z", 10); // missile tube
  const muzzle = subGroup(gun, 0, 0.02, 2.05),
    wheels = [],
    front = [];
  for (const z of [2.3, 0.95, -1.15, -2.5])
    for (const x of [1.3, -1.3]) {
      const piv = subGroup(g, x, 0.55, z),
        w = subGroup(piv, 0, 0, 0),
        [, wc] = vparts(w);
      wc(0.55, 0.55, 0.42, 0, 0, 0, tyreMat(), "x", 28);
      wc(0.3, 0.3, 0.44, 0, 0, 0, metal, "x", 10);
      wc(0.1, 0.1, 0.46, 0, 0, 0, dark, "x", 8);
      wheels.push(w);
      if (z > 0) front.push(piv);
    }
  return { g, wheels, front, gun, muzzle };
}
function makeHeliModel() {
  const g = new THREE.Group(),
    [b, c] = vparts(g),
    paint = paintMat("#3b4034"),
    dk = mat("#141414", 0.6, 0.5),
    metal = mat("#3a3a3a", 0.35, 0.8),
    gl = new THREE.MeshPhysicalMaterial({
      color: "#1a242c",
      roughness: 0.04,
      metalness: 0.5,
      clearcoat: 1,
      transparent: true,
      opacity: 0.85,
    });
  // tapered attack-helicopter fuselage (lathe profile: radius, length)
  const body = new THREE.Mesh(
    geo("hFuse", () => {
      const pts = [
        [0, 3.5],
        [0.35, 3.3],
        [0.7, 2.8],
        [0.95, 1.9],
        [1.05, 0.6],
        [1.05, -0.8],
        [0.9, -2.0],
        [0.55, -2.9],
        [0.35, -3.4],
      ]
        .reverse() // lathe profiles run bottom-to-top so the normals face outward
        .map(([r, y]) => new THREE.Vector2(r, y));
      const q = new THREE.LatheGeometry(pts, 24);
      q.rotateX(Math.PI / 2);
      return q;
    }),
    paint,
  );
  body.position.y = 1.9;
  body.scale.set(0.78, 1, 1);
  body.castShadow = body.receiveShadow = true;
  g.add(body);
  // tandem cockpit canopies with frames
  for (const [y, z, s] of [
    [2.55, 1.85, 1],
    [2.85, 0.55, 1.05],
  ]) {
    const cp = new THREE.Mesh(
      geo("hCanopy", () => new THREE.SphereGeometry(0.55, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2)),
      gl,
    );
    cp.position.set(0, y, z);
    cp.scale.set(0.95 * s, 0.85 * s, 1.5 * s);
    g.add(cp);
    b(0.04, 0.05, 1.6 * s, 0, y + 0.46 * s, z, dk);
  }
  // nose sensor turret
  const ball = new THREE.Mesh(
    geo("hBall", () => new THREE.SphereGeometry(0.3, 16, 12)),
    dk,
  );
  ball.position.set(0, 1.55, 3.25);
  g.add(ball);
  c(0.12, 0.12, 0.04, 0, 1.58, 3.54, lampMat("#3a6070", 0.6), "z");
  // engine nacelles with intakes and exhausts
  for (const s of [-1, 1]) {
    c(0.32, 0.3, 2.0, s * 0.75, 2.75, -0.6, paint, "z");
    c(0.24, 0.24, 0.05, s * 0.75, 2.75, 0.42, dk, "z");
    c(0.2, 0.26, 0.4, s * 0.85, 2.75, -1.75, dk, "z");
  }
  // stub wings, rocket pods, missiles
  for (const s of [-1, 1]) {
    const w = b(1.7, 0.08, 0.75, s * 1.4, 1.95, 0.1, paint);
    w.rotation.z = s * -0.06;
    b(0.12, 0.3, 0.4, s * 1.55, 1.78, 0.15, dk);
    c(0.2, 0.2, 1.3, s * 1.55, 1.52, 0.2, dk, "z");
    c(0.16, 0.16, 0.02, s * 1.55, 1.52, 0.86, mat("#050505", 0.9), "z");
    for (const dy of [-0.09, 0.09]) {
      c(0.065, 0.065, 0.95, s * 2.12, 1.65 + dy, 0.2, mat("#c9c7b8", 0.6, 0.2), "z", 10);
      const nose = new THREE.Mesh(
        geo("hMslNose", () => new THREE.ConeGeometry(0.065, 0.16, 10)),
        dk,
      );
      nose.rotation.x = Math.PI / 2;
      nose.position.set(s * 2.12, 1.65 + dy, 0.75);
      g.add(nose);
    }
    b(0.08, 0.9, 0.08, s * 1.0, 0.9, 1.2, dk); // main gear strut
    c(0.28, 0.28, 0.16, s * 1.05, 0.29, 1.2, mat("#1a1a1a", 0.9), "x", 18);
  }
  // tail boom, fin, stabiliser, tail wheel
  c(0.22, 0.5, 5.2, 0, 2.2, -5.4, paint, "z");
  const fin = b(0.12, 1.8, 1.0, 0, 3.0, -8.0, paint);
  fin.rotation.x = 0.25;
  b(2.0, 0.06, 0.5, 0, 2.3, -7.4, paint);
  b(0.06, 0.6, 0.06, 0, 0.6, -7.3, dk);
  c(0.14, 0.14, 0.1, 0, 0.17, -7.3, mat("#1a1a1a", 0.9), "x", 12);
  // markings and navigation lights
  for (const s of [-1, 1])
    decalPlane(g, stencil("IRONCLAD"), 1.6, 0.4, s * 0.31, 2.35, -4.5, 0, (s * Math.PI) / 2);
  b(0.08, 0.06, 0.12, -2.25, 1.95, 0.1, lampMat("#ff2020", 3));
  b(0.08, 0.06, 0.12, 2.25, 1.95, 0.1, lampMat("#20ff40", 3));
  const blink = b(0.12, 0.08, 0.12, 0, 3.15, -1.6, lampMat("#ff1010", 6));
  // main rotor: mast, hub, four tapered blades
  c(0.14, 0.18, 0.4, 0, 3.15, 0, dk, "y");
  const rotor = subGroup(g, 0, 3.4, 0),
    blur = new THREE.Mesh(
      new THREE.CircleGeometry(6.6, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: "#1a1a1a",
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
  rotor.add(blur);
  const hub = new THREE.Mesh(
    geo("hHub", () => new THREE.CylinderGeometry(0.35, 0.35, 0.14, 12)),
    metal,
  );
  rotor.add(hub);
  for (let i = 0; i < 4; i++) {
    const bl = new THREE.Mesh(
      geo("hBlade", () => {
        const q = new THREE.BoxGeometry(0.34, 0.05, 6.4, 1, 1, 4);
        const p = q.attributes.position;
        for (let k = 0; k < p.count; k++) p.setX(k, p.getX(k) * (1 - Math.abs(p.getZ(k)) / 9)); // taper to the tip
        q.computeVertexNormals();
        return q;
      }),
      dk,
    );
    bl.position.set(Math.sin((i * Math.PI) / 2) * 3.4, 0, Math.cos((i * Math.PI) / 2) * 3.4);
    bl.rotation.set(0, (i * Math.PI) / 2, 0.06);
    bl.castShadow = true;
    rotor.add(bl);
  }
  const tail = subGroup(g, 0.22, 3.2, -8.1);
  for (let i = 0; i < 4; i++) {
    const bl = new THREE.Mesh(
      geo("tblade", () => new THREE.BoxGeometry(0.03, 1.4, 0.14)),
      dk,
    );
    bl.rotation.x = (i * Math.PI) / 4;
    tail.add(bl);
  }
  // chin cannon
  const chin = subGroup(g, 0, 1.05, 2.4),
    [cb, cc] = vparts(chin);
  cb(0.3, 0.22, 0.4, 0, 0, 0.05, dk);
  cc(0.035, 0.035, 1.0, 0, 0, 0.6, metal, "z", 8);
  cc(0.06, 0.06, 0.12, 0, 0, 1.05, dk, "z", 8);
  return {
    g,
    rotorG: rotor,
    blur,
    tailG: tail,
    chin,
    blink,
    muzzle: subGroup(chin, 0, 0, 1.12),
    muzzleL: subGroup(g, -1.55, 1.52, 0.9),
    muzzleR: subGroup(g, 1.55, 1.52, 0.9),
    wheels: [],
  };
}
class Vehicle {
  constructor(type, x, z, rot = 0) {
    Object.assign(
      this,
      type === "jeep"
        ? makeJeep()
        : type === "tank"
          ? makeTank()
          : type === "apc"
            ? makeAPC()
            : type === "boat"
              ? makeBoatModel()
              : type === "sub"
                ? makeSubModel()
                : makeHeliModel(),
    );
    Object.assign(this, {
      type,
      def: VDEF[type],
      pos: new V3(x, 0, z),
      heading: rot,
      speed: 0,
      steer: 0,
      vel: new V3(),
      hp: 100,
      alive: true,
      cd: 0,
      cd2: 0,
      rotor: 0,
      turretYaw: 0,
      side: false,
      depthV: 0,
      water: type === "boat" || type === "sub",
    });
    this.g.rotation.order = "YXZ";
    G.scene.add(this.g);
    this.blob = contactShadow();
    this.blob.visible = !this.water;
    G.scene.add(this.blob);
    this.sync();
  }
  sync() {
    this.g.position.copy(this.pos);
    this.g.rotation.y = this.heading;
    // contact shadow stays on the ground and shrinks as the helicopter climbs
    const gy = groundAt(this.pos.x, this.pos.z, this.pos.y, 1),
      k = Math.max(0.001, 1 - (this.pos.y - gy) / 25),
      [w, l] = FOOTPRINT[this.type];
    this.blob.position.set(this.pos.x, gy + 0.03, this.pos.z);
    this.blob.rotation.y = this.heading;
    this.blob.scale.set(w * k, 1, l * k);
  }
  damage(d) {
    this.hurt(d * this.def.armor);
  }
  hurt(d) {
    if (!this.alive) return;
    this.hp -= d;
    if (this.hp <= 0) this.destroy();
  }
  destroy() {
    this.alive = false;
    this.hp = 0;
    explode(this.pos.clone().setY(this.pos.y + 1.5), false, true);
    const burnt = mat("#1d1b18", 0.95);
    this.g.traverse((m) => {
      if (m.isMesh) m.material = burnt;
    });
    let t = 0;
    G.updaters.push((dt) => {
      if ((t -= dt) <= 0) {
        t = 0.3;
        puff(this.pos.clone().add(new V3(R(-1, 1), 1.5, R(-1, 1))), T.smoke, 2, 3, 1.5);
      }
    });
    if (P.vehicle === this) {
      exitVehicle(true);
      damagePlayer(40, this.pos);
    }
  }
  update(dt) {
    const k = P.vehicle === this && this.alive ? keys : {},
      thr = (k.KeyW ? 1 : 0) - (k.KeyS ? 1 : 0),
      st = (k.KeyA ? 1 : 0) - (k.KeyD ? 1 : 0);
    if (this.water) {
      if (this.alive) updateWaterCraft(this, dt, k, thr, st);
      else this.pos.y = Math.max(-6, this.pos.y - dt * 0.4); // wreck sinks
      this.g.position.copy(this.pos);
      this.g.rotation.y = this.heading;
      return;
    }
    if (this.type !== "heli") {
      const tank = this.type === "tank",
        apc = this.type === "apc",
        max = tank ? 8 : apc ? 15 : 24,
        acc = tank ? 4 : apc ? 6 : 10;
      if (thr)
        this.speed +=
          thr * acc * dt * (Math.sign(thr) !== Math.sign(this.speed) && Math.abs(this.speed) > 0.5 ? 2.2 : 1);
      else this.speed *= 1 - Math.min(1, (tank ? 2.5 : 0.9) * dt);
      if (k.Space) this.speed *= 1 - Math.min(1, 4 * dt);
      this.speed = clamp(this.speed, tank ? -4 : -8, max);
      if (tank) this.heading += st * 0.9 * dt;
      else {
        this.steer += (st * 0.55 - this.steer) * Math.min(1, dt * 6);
        this.heading += (this.steer * this.speed * 0.09 * dt) / (1 + Math.abs(this.speed) * 0.03);
      }
      const old = this.pos.clone();
      this.pos.x += Math.sin(this.heading) * this.speed * dt;
      this.pos.z += Math.cos(this.heading) * this.speed * dt;
      collide(this.pos, this.def.r, 0, this);
      const exp = Math.abs(this.speed * dt);
      if (exp > 0.001 && this.pos.distanceTo(old) < exp * 0.5) {
        if (Math.abs(this.speed) > 8 && P.vehicle === this) G.shake = 0.5;
        this.speed *= -0.2;
      }
      for (const w of this.wheels) w.rotation.x += (this.speed * dt) / 0.45;
      if (this.tracks) for (const t of this.tracks) t.map.offset.y -= this.speed * dt * 0.25;
      if (this.front) for (const f of this.front) f.rotation.y = this.steer;
      if (tank && P.vehicle === this) {
        this.turretYaw += clamp(angDiff(P.yaw + Math.PI - this.heading, this.turretYaw), -1.2 * dt, 1.2 * dt);
        this.turret.rotation.y = this.turretYaw;
        this.barrel.rotation.x = clamp(-(P.pitch + 0.12), -0.35, 0.12);
      }
    } else {
      const on = P.vehicle === this && this.alive;
      let up = (k.Space || k.ShiftLeft ? 1 : 0) - (k.KeyC || k.ControlLeft ? 1 : 0);
      if (this.landed && thr > 0 && up === 0) up = 0.7; // W on the ground lifts off
      this.rotor = clamp(this.rotor + (on ? dt / 1.5 : -dt / 4), 0, 1);
      this.blur.material.opacity = Math.max(0, this.rotor - 0.4) * 0.45;
      this.rotorG.rotation.y += dt * 30 * this.rotor;
      this.blink.visible = this.rotor > 0.1 && performance.now() % 1200 < 120;
      this.tailG.rotation.x += dt * 45 * this.rotor;
      if (this.alive && this.rotor > 0.9) {
        this.heading += st * 1.3 * dt;
        _v2.set(Math.sin(this.heading) * thr * 30, up * 10, Math.cos(this.heading) * thr * 30);
        this.vel.lerp(_v2, Math.min(1, dt * 1.2));
      } else {
        this.vel.x *= 1 - dt * 0.5;
        this.vel.z *= 1 - dt * 0.5;
        this.vel.y -= 9.8 * dt;
      }
      this.pos.addScaledVector(this.vel, dt);
      this.pos.y = Math.min(this.pos.y, 90);
      collide(this.pos, this.def.r, this.pos.y, this);
      const gnd = groundAt(this.pos.x, this.pos.z, this.pos.y, 1.5);
      if (this.pos.y <= gnd) {
        if (this.vel.y < -12 && this.alive) this.hurt(500);
        this.pos.y = gnd;
        this.vel.y = Math.max(0, this.vel.y);
        if (this.rotor < 0.75) {
          this.vel.x *= 0.8;
          this.vel.z *= 0.8;
        }
      }
      const air = this.pos.y > gnd + 0.3;
      this.landed = !air;
      if (this.rotor > 0.7 && this.pos.y - gnd < 18 && Math.random() < dt * 14 * this.rotor) {
        const a = Math.random() * 6.28,
          rr = R(3, 9);
        puff(
          new V3(this.pos.x + Math.cos(a) * rr, gnd + 0.4, this.pos.z + Math.sin(a) * rr),
          G.mission.ground === "sand" ? T.dust : T.smoke,
          R(1.5, 3),
          1.2,
          0.6,
        );
      }
      this.g.rotation.x += ((air ? thr * 0.22 : 0) - this.g.rotation.x) * Math.min(1, dt * 3);
      this.g.rotation.z += ((air ? -st * 0.12 : 0) - this.g.rotation.z) * Math.min(1, dt * 3);
    }
    if (Math.abs(this.speed) > 3 || this.vel.length() > 5)
      for (const e of G.enemies)
        if (
          !e.dead &&
          Math.abs(this.pos.y - e.g.position.y) < 2 &&
          d2D(e.g.position, this.pos) < this.def.r + 0.4
        ) {
          e.damage(300, false, e.g.position.clone().setY(1));
          if (P.vehicle === this) {
            G.hits++;
            hitmarker(true);
          }
        }
    if (
      this.type !== "heli" &&
      Math.abs(this.speed) > 4 &&
      G.mission.ground !== "concrete" &&
      Math.random() < dt * 10
    )
      puff(
        this.pos
          .clone()
          .add(new V3(-Math.sin(this.heading) * 2.5 + R(-0.8, 0.8), 0.4, -Math.cos(this.heading) * 2.5)),
        T.dust,
        R(1, 2),
        1.2,
        0.4,
      );
    if (this.type === "tank" && P.vehicle === this && Math.random() < dt * (thr ? 8 : 2))
      puff(
        this.pos.clone().add(new V3(-Math.sin(this.heading) * 3.4, 1.4, -Math.cos(this.heading) * 3.4)),
        T.smoke,
        0.8,
        1.5,
        0.8,
      );
    this.sync();
  }
}
function nearVehicle() {
  let best = null,
    bd = 2.5;
  for (const v of G.vehicles) {
    if (!v.alive || Math.abs(v.pos.y - P.pos.y) > 2.5) continue;
    const d = d2D(v.pos, P.pos) - v.def.r;
    if (d < bd) {
      bd = d;
      best = v;
    }
  }
  return best;
}
function enterVehicle(v) {
  P.vehicle = v;
  P.yaw = v.heading + Math.PI;
  P.pitch = -0.18;
  P.ads = 0;
  P.sprint = false;
  P.moving = false;
  P.reloading = 0;
  mouse.left = mouse.right = false;
  camera.fov = 70;
  camera.updateProjectionMatrix();
  notice(v.type === "heli" ? "ENGINE STARTING — THEN HOLD SPACE" : v.def.name);
  SND.beep();
  engineStart(v.type);
}
function exitVehicle(force) {
  const v = P.vehicle;
  if (!v) return;
  if (!force && v.type === "sub" && v.pos.y < waveH(v.pos.x, v.pos.z) - 1.5) {
    notice("SURFACE FIRST (SPACE)");
    return;
  }
  if (!force && v.type === "heli" && v.pos.y - groundAt(v.pos.x, v.pos.z, v.pos.y, 1.5) > 3) {
    notice("LAND FIRST");
    return;
  }
  P.vehicle = null;
  engineStop();
  const side = v.heading + Math.PI / 2;
  P.pos.set(v.pos.x + Math.sin(side) * (v.def.r + 1.2), v.pos.y, v.pos.z + Math.cos(side) * (v.def.r + 1.2));
  collide(P.pos, 0.4, P.pos.y);
  P.vel.set(0, 0, 0);
  P.yaw = v.heading + Math.PI;
  P.pitch = 0;
  camera.fov = 75;
  camera.updateProjectionMatrix();
}
function vehicleAim() {
  camera.updateMatrixWorld();
  camera.getWorldDirection(_d);
  ray.set(camera.position, _d);
  ray.far = 700;
  const h = ray.intersectObjects(shootTargets(), true)[0];
  return h ? h.point.clone() : camera.position.clone().addScaledVector(_d, 700);
}
function vehicleMG(muzzle, dmg) {
  const m = muzzle.getWorldPosition(new V3()),
    dir = G.aimPt.clone().sub(m).normalize();
  dir.x += (Math.random() - 0.5) * 0.02;
  dir.y += (Math.random() - 0.5) * 0.02;
  dir.z += (Math.random() - 0.5) * 0.02;
  dir.normalize();
  ray.set(m, dir);
  ray.far = 600;
  const h = ray.intersectObjects(shootTargets(), true)[0];
  tracer(m, h ? h.point : m.clone().addScaledVector(dir, 600));
  puff(m, T.flash, 0.5, 0.05, 0);
  SND.rifle();
  alertAround(P.pos, 80);
  G.shots++;
  if (!h) return;
  const e = h.object.userData.enemy;
  if (e && !e.dead) hitEnemy(e, h, dmg, 2);
  else if (!bulletTarget(h, dmg)) impact(h);
}
function fireShell(muzzle, speed, rocket) {
  const m = muzzle.getWorldPosition(new V3()),
    dir = G.aimPt.clone().sub(m).normalize();
  const mesh = new THREE.Mesh(
    geo("shell", () => new THREE.CylinderGeometry(0.07, 0.07, 0.7, 6).rotateX(Math.PI / 2)),
    new THREE.MeshBasicMaterial({ color: rocket ? "#ffb060" : "#fff2c0" }),
  );
  mesh.position.copy(m);
  mesh.lookAt(G.aimPt);
  G.scene.add(mesh);
  G.shells.push({ mesh, dir, speed, life: 5, rocket });
  puff(m, T.fire, rocket ? 0.8 : 2.2, 0.12, 0);
  puff(m, T.smoke, rocket ? 1 : 3, 1.5, 0.6);
  if (rocket) SND.rocket();
  else {
    SND.boom(6);
    G.shake = Math.max(G.shake, 0.5);
  }
  alertAround(P.pos, 120);
  G.shots++;
}
function updateShells(dt) {
  for (let i = G.shells.length - 1; i >= 0; i--) {
    const s = G.shells[i],
      p = s.mesh.position,
      step = s.speed * dt;
    ray.set(p, s.dir);
    ray.far = step;
    const h = ray.intersectObjects(shootTargets(), true)[0];
    s.life -= dt;
    if (s.rocket) puff(p.clone(), T.smoke, 0.5, 0.8, 0.3);
    if (h || s.life <= 0 || p.y < 0) {
      G.scene.remove(s.mesh);
      s.mesh.material.dispose();
      G.shells.splice(i, 1);
      explode(h ? h.point.clone() : p.clone(), true, true);
      continue;
    }
    p.addScaledVector(s.dir, step);
  }
}
function updateDriving(dt) {
  const v = P.vehicle;
  P.pitch = clamp(P.pitch, -1.1, 0.5);
  v.cd -= dt;
  v.cd2 -= dt;
  G.aimPt = vehicleAim();
  if (v.alive) {
    if (v.type === "jeep" || v.type === "apc" || v.type === "boat") v.gun.lookAt(G.aimPt);
    if (v.type === "heli") v.chin.lookAt(G.aimPt);
    if (mouse.left && v.cd <= 0) {
      if (v.type === "tank") {
        v.cd = 2.4;
        fireShell(v.muzzle, 170, false);
      } else if (v.type === "sub") {
        v.cd = 2.2;
        fireTorpedo(v);
      } else if (v.type === "apc") {
        v.cd = 0.24; // 30 mm: slower than the MG, hits much harder
        vehicleMG(v.muzzle, 80);
        G.shake = Math.max(G.shake, 0.12);
      } else {
        v.cd = v.type === "heli" ? 0.07 : 0.1;
        vehicleMG(v.muzzle, v.type === "heli" ? 45 : 38);
      }
    }
    if (mouse.right && v.cd2 <= 0) {
      if (v.type === "tank") {
        v.cd2 = 0.1;
        vehicleMG(v.muzzle2, 34);
      } else if (v.type === "apc" || v.type === "boat") {
        v.cd2 = v.type === "boat" ? 1.5 : 3;
        fireShell(v.muzzle, 120, true);
      } else if (v.type === "sub") {
        v.cd2 = 8;
        G.droneT = Math.max(G.droneT || 0, 8); // sonar ping paints every contact on the radar
        tone(1200, 1150, 1.6, 0.18, "sine");
        notice("SONAR PING");
      } else if (v.type === "heli") {
        v.cd2 = 0.4;
        v.side = !v.side;
        fireShell(v.side ? v.muzzleL : v.muzzleR, 110, true);
      }
    }
  }
  if (G.time - P.lastHit > 4 && P.hp < 100) P.hp = Math.min(100, P.hp + 30 * dt);
  if (eng) {
    const f = v.type === "heli" ? 16 + v.rotor * 16 : (v.type === "tank" ? 26 : 34) + Math.abs(v.speed) * 4;
    eng.o.frequency.value = f;
    eng.sub.frequency.value = f / 2;
    if (eng.lfo) eng.lfo.frequency.value = 1 + v.rotor * 5.5; // blade-pass "thwop" speeds up with the rotor
  }
}
function vehicleCamera() {
  const v = P.vehicle;
  P.pos.copy(v.pos);
  const t = _v.copy(v.pos);
  t.y += v.def.camH;
  const cp = Math.cos(P.pitch),
    fx = -Math.sin(P.yaw) * cp,
    fy = Math.sin(P.pitch),
    fz = -Math.cos(P.yaw) * cp,
    d = v.def.camD;
  camera.position.set(t.x - fx * d, Math.max(v.type === "sub" ? -22 : 0.6, t.y - fy * d), t.z - fz * d);
  // a dived sub keeps the chase camera under the surface too, so you see the hull and not black water
  if (v.type === "sub" && v.pos.y < waveH(v.pos.x, v.pos.z) - 1.2)
    camera.position.y = Math.min(camera.position.y, waveH(camera.position.x, camera.position.z) - 0.4);
  camera.rotation.set(P.pitch, P.yaw, 0);
  if (G.shake > 0) {
    camera.position.x += R(-1, 1) * G.shake * 0.15;
    camera.position.y += R(-1, 1) * G.shake * 0.15;
    G.shake = Math.max(0, G.shake - G.dt * 1.5);
  }
  camera.updateMatrixWorld();
}

// ---------------- PLAYER ----------------
function damagePlayer(d, from) {
  if (G.state !== "playing") return;
  if (P.vehicle) {
    P.vehicle.damage(d);
    return;
  }
  P.hp -= d;
  P.lastHit = G.time;
  SND.hurt();
  const a = Math.atan2(from.x - P.pos.x, from.z - P.pos.z),
    f = Math.atan2(-Math.sin(P.yaw), -Math.cos(P.yaw));
  const el = $("dmgDir");
  el.style.transform = `rotate(${-angDiff(a, f)}rad)`;
  el.firstElementChild.style.transition = "none";
  el.firstElementChild.style.opacity = 1;
  requestAnimationFrame(() => {
    el.firstElementChild.style.transition = "opacity .8s";
    el.firstElementChild.style.opacity = 0;
  });
  if (P.hp <= 0) MP.active ? mpDie() : endMission(false);
}
function updatePlayer(dt) {
  let fx = 0,
    fz = 0;
  if (keys.KeyW) fz -= 1;
  if (keys.KeyS) fz += 1;
  if (keys.KeyA) fx -= 1;
  if (keys.KeyD) fx += 1;
  P.crouch = !!(keys.KeyC || keys.ControlLeft);
  P.sprint = !!keys.ShiftLeft && fz < 0 && !P.crouch && P.ads < 0.3 && P.reloading <= 0 && !mouse.left;
  // in the sea, at water level and not standing on a deck: swimming
  P.swim = !!(G.mission.sea && P.pos.y < 0.1);
  if (P.swim) P.sprint = false;
  let speed = P.swim ? 2.2 : P.crouch ? 2.3 : P.sprint ? 7.2 : 4.5;
  speed *= (1 - P.ads * 0.45) * (WEAP[P.cur].slow || 1);
  const len = Math.hypot(fx, fz);
  if (len) {
    fx /= len;
    fz /= len;
  }
  const s = Math.sin(P.yaw),
    c = Math.cos(P.yaw),
    wx = fx * c + fz * s,
    wz = -fx * s + fz * c;
  const acc = P.onGround ? 12 : 2.5;
  P.vel.x += (wx * speed - P.vel.x) * Math.min(1, acc * dt);
  P.vel.z += (wz * speed - P.vel.z) * Math.min(1, acc * dt);
  if (keys.Space && P.onGround) {
    P.vel.y = 7;
    P.onGround = false;
  }
  P.vel.y -= 22 * dt;
  P.pos.addScaledVector(P.vel, dt);
  collide(P.pos, 0.4, P.pos.y);
  const g = groundAt(P.pos.x, P.pos.z, P.pos.y, 0.3);
  if (P.pos.y <= g) {
    if (P.vel.y < -14) damagePlayer((-P.vel.y - 14) * 8, P.pos);
    if (!P.onGround && P.vel.y < -3) P.land = Math.min(1, -P.vel.y / 12); // landing dip strength
    P.pos.y = g;
    P.vel.y = 0;
    P.onGround = true;
  } else if (P.pos.y > g + 0.05) P.onGround = false;
  P.moving = len > 0 && Math.hypot(P.vel.x, P.vel.z) > 1;
  P.eye += ((P.swim ? 0.3 + waveH(P.pos.x, P.pos.z) : P.crouch ? 1.05 : 1.65) - P.eye) * Math.min(1, dt * 10);
  if (P.moving && P.onGround) {
    P.bobT += dt * (P.sprint ? 13 : P.crouch ? 6 : 9);
    if (Math.sin(P.bobT) * Math.sin(P.bobT - dt * 9) < 0 && !P.crouch) SND.step(P.sprint);
  }
  const bobA = P.moving && P.onGround ? (P.sprint ? 1.5 : 1) * (1 - P.ads * 0.85) : 0;
  P.pitch = clamp(P.pitch, -1.5, 1.5);
  // strafe lean and landing dip, both eased
  P.tilt = (P.tilt || 0) + (fx - (P.tilt || 0)) * Math.min(1, dt * 6);
  P.land = Math.max(0, (P.land || 0) - dt * 3.5);
  const dip = Math.sin(Math.min(1, P.land) * Math.PI) * 0.09;
  camera.rotation.set(P.pitch - dip * 0.15, P.yaw, Math.sin(P.bobT) * 0.004 * bobA - P.tilt * 0.012);
  camera.position.set(P.pos.x, P.pos.y + P.eye + Math.abs(Math.cos(P.bobT)) * 0.035 * bobA - dip, P.pos.z);
  if (G.shake > 0) {
    camera.position.x += R(-1, 1) * G.shake * 0.08;
    camera.position.y += R(-1, 1) * G.shake * 0.08;
    G.shake = Math.max(0, G.shake - dt * 1.5);
  }
  if (G.time - P.lastHit > 4 && P.hp < 100) P.hp = Math.min(100, P.hp + 30 * dt);
  for (let i = G.pickups.length - 1; i >= 0; i--) {
    const m = G.pickups[i];
    if (d2D(m.position, P.pos) < 1.3) {
      G.scene.remove(m);
      G.pickups.splice(i, 1);
      const pa = P.ammo[primary];
      pa.res = Math.min(WEAP[primary].res + WEAP[primary].mag, pa.res + Math.ceil(WEAP[primary].mag));
      P.ammo.pistol.res = Math.min(96, P.ammo.pistol.res + 12);
      P.ammo.dmr.res = Math.min(60, P.ammo.dmr.res + 10);
      pop("+AMMO");
      SND.beep();
    }
  }
  P.bobA = bobA;
}
function updateWeapon(dt) {
  const w = WEAP[P.cur],
    s = P.ammo[P.cur],
    vm = VM[P.cur];
  for (const k in VM) VM[k].visible = k === P.cur && !(w.scope && P.ads > 0.75) && !P.swim;
  if (w.scope && P.ads > 0.75 && !keys.ShiftLeft) {
    P.pitch += Math.sin(G.time * 1.3) * 0.00025;
    P.yaw += Math.cos(G.time * 0.9) * 0.0002;
  }
  P.fireCd -= dt;
  if (P.switching > 0) P.switching -= dt;
  if (P.reloading > 0 && (P.reloading -= dt) <= 0) {
    const take = Math.min(w.mag - s.mag, s.res);
    s.mag += take;
    s.res -= take;
  }
  const adsT = mouse.right && P.reloading <= 0 && P.switching <= 0 ? 1 : 0;
  P.ads += (adsT - P.ads) * Math.min(1, dt * 12);
  if (
    mouse.left &&
    !P.swim &&
    P.switching <= 0 &&
    P.reloading <= 0 &&
    P.fireCd <= 0 &&
    (w.auto || !P.shotFired)
  )
    fire();
  if (P.flashT > 0 && (P.flashT -= dt) <= 0) {
    vm.userData.flash.visible = false;
    G.worldFlash.intensity = 0;
    vmFlashLight.intensity = 0;
  }
  const fov = 75 + (w.fov - 75) * P.ads;
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  P.kick = Math.max(0, P.kick - dt * 14);
  P.sprintK += ((P.sprint ? 1 : 0) - P.sprintK) * Math.min(1, dt * 8);
  P.swayX += (clamp(-mouse.dx * 0.0004, -0.04, 0.04) - P.swayX) * Math.min(1, dt * 8);
  mouse.dx = 0;
  const t = _v.lerpVectors(vm.userData.hip, vm.userData.ads, P.ads);
  t.x += Math.sin(P.bobT) * 0.012 * P.bobA + P.swayX * (1 - P.ads * 0.8);
  t.y += -Math.abs(Math.cos(P.bobT)) * 0.012 * P.bobA;
  t.z += P.kick * 0.045 * (1 - P.ads * 0.5);
  const rp = P.reloading > 0 ? 1 - P.reloading / w.reload : 0,
    rs = Math.sin(rp * Math.PI);
  t.y -= rs * 0.1 + P.switching * 0.6 + P.sprintK * 0.04 + (P.land || 0) * 0.04;
  t.x -= P.sprintK * 0.06;
  // reload choreography: tilt → magazine drops out → new one slides in → palm-seat jolt
  const mag = vm.userData.mag;
  if (mag) {
    mag.userData.y ??= mag.position.y;
    const out = rp < 0.22 ? 0 : rp < 0.42 ? (rp - 0.22) / 0.2 : rp < 0.72 ? 1 - (rp - 0.42) / 0.3 : 0;
    mag.position.y = mag.userData.y - out * out * 0.32;
    mag.rotation.z = out * 0.5;
    mag.visible = !(rp > 0.4 && rp < 0.48); // swap moment: old mag gone, new one appears
    if (rp > 0.72 && rp < 0.84) t.y += Math.sin(((rp - 0.72) / 0.12) * Math.PI) * 0.018;
  }
  // shotgun pump: fore-end racks back and forward after each shot
  const pump = vm.userData.pump;
  if (pump) {
    pump.userData.z ??= pump.position.z;
    P.pumpT = Math.max(0, P.pumpT - dt);
    const k = P.pumpT > 0 && P.pumpT < 0.35 ? Math.sin((1 - P.pumpT / 0.35) * Math.PI) : 0;
    pump.position.z = pump.userData.z + k * 0.09;
    if (P.pumpT > 0.3 && P.pumpT - dt <= 0.3) SND.pump();
  }
  // weapon inspect (V): slow roll to show the side of the gun
  P.inspect = Math.max(0, (P.inspect || 0) - dt);
  const ins = Math.sin((1 - P.inspect / 2.6) * Math.PI) * (P.inspect > 0 ? 1 : 0);
  t.x -= ins * 0.06;
  t.y += ins * 0.03;
  vm.position.copy(t);
  vm.rotation.set(
    P.kick * 0.05 - rs * 0.6 - P.sprintK * 0.2 + ins * 0.25,
    P.sprintK * 0.7 + P.swayX * 2 + ins * 0.9,
    rs * 0.4 + P.sprintK * 0.25 - (P.tilt || 0) * 0.06 + ins * 0.5,
  );
  vmRoot.position.copy(camera.position);
  vmRoot.quaternion.copy(camera.quaternion);
  vmSun.position.copy(camera.position).add(_v2.set(0.4, 1, 0.3));
  vmSun.target.position.copy(camera.position);
  vmSun.target.updateMatrixWorld();
}

// ---------------- OBJECTIVES ----------------
const curObj = () => G.objectives && G.objectives[G.objIndex];
function startObjective(i) {
  G.objIndex = i;
  const o = curObj();
  if (!o) {
    endMission(true);
    return;
  }
  Object.assign(o, { t: 0, spawnT: 0, wave: 0, between: 2 });
  o.onStart && o.onStart();
  o.radio && radio(o.radio);
  renderObjectives();
}
function checkObjective(dt) {
  const o = curObj();
  if (!o) return;
  const M = G.mission;
  // stealth missions: the first enemy that spots you raises the alarm
  if (M.alarm && !G.alarm && G.enemies.some((e) => e.state === "alert" && !e.dead)) {
    G.alarm = true;
    notice("ALARM RAISED — REINFORCEMENTS INBOUND");
    SND.beep();
    spawnWave(M.alarm.n);
    radio(M.alarm.radio);
  }
  let done = false;
  switch (o.type) {
    case "reach":
      done =
        !(o.onFoot && P.vehicle) &&
        (o.minY == null || P.pos.y >= o.minY) &&
        Math.hypot(P.pos.x - o.pos[0], P.pos.z - o.pos[1]) < o.r;
      break;
    case "destroy": {
      const left = o.ids.filter((id) => G.targets[id].alive).length;
      o.extra = ` (${o.ids.length - left}/${o.ids.length})`;
      done = left === 0;
      break;
    }
    case "hack": {
      // progress only counts while the player guards the terminal
      const near = !P.vehicle && d2D(P.pos, G.interacts[o.id].pos) < o.r;
      if (near) o.t += dt;
      if ((o.spawnT -= dt) <= 0) {
        spawnWave(o.n);
        o.spawnT = o.every;
      }
      o.extra = ` — ${Math.floor((o.t / o.time) * 100)}%${near ? "" : " · GET BACK TO THE TERMINAL"}`;
      done = o.t >= o.time;
      break;
    }
    case "takeoff": {
      const v = P.vehicle;
      if (G.vehicles.some((h) => h.type === "heli" && h.alive))
        done = !!(v && v.type === "heli" && v.pos.y - groundAt(v.pos.x, v.pos.z, v.pos.y, 1.5) > 12);
      else {
        // gunship lost: fall back to a pickup at the LZ
        if (!o.fallback) {
          o.fallback = true;
          o.text = "Your gunship is gone — get to the LZ, Valkyrie is coming";
          o.type = "reach";
          o.pos = [0, 24];
          o.r = 10;
          radio([["VALKYRIE", "I saw that. Hold on, Sergeant — I'm coming to get you myself."]]);
          renderObjectives();
        }
      }
      break;
    }
    case "kill": {
      const n = G.enemies.filter((e) => e.group === o.group && !e.dead).length;
      o.extra = n ? ` (${n} left)` : "";
      done = n === 0;
      break;
    }
    case "interact":
      done = o.ids.every((id) => G.interacts[id].done);
      o.extra =
        o.ids.length > 1 ? ` (${o.ids.filter((id) => G.interacts[id].done).length}/${o.ids.length})` : "";
      break;
    case "survive":
      o.t += dt;
      if ((o.spawnT -= dt) <= 0) {
        spawnWave(o.n);
        o.spawnT = o.every;
      }
      o.extra = ` — ${Math.ceil(o.time - o.t)}s`;
      done = o.t >= o.time;
      break;
    case "waves": {
      const alive = G.enemies.some((e) => !e.dead);
      if (!alive) {
        if (o.wave >= o.count) done = true;
        else if ((o.between -= dt) <= 0) {
          o.wave++;
          o.between = 4;
          spawnWave(4 + o.wave * 2, o.wave === o.count ? o.waveBoss : null);
          notice(`WAVE ${o.wave} / ${o.count}`);
          o.waveRadio && o.waveRadio[o.wave] && radio(o.waveRadio[o.wave]);
        }
      }
      o.extra = ` — wave ${Math.max(1, o.wave)}/${o.count}`;
      break;
    }
    case "escort":
      done =
        Math.hypot(P.pos.x - o.pos[0], P.pos.z - o.pos[1]) < o.r &&
        Math.hypot(G.hostage.h.group.position.x - o.pos[0], G.hostage.h.group.position.z - o.pos[1]) <
          o.r + 3;
      break;
  }
  if (o.extra !== o._lastExtra) {
    o._lastExtra = o.extra;
    renderObjectives();
  }
  if (done) {
    o.onComplete && o.onComplete();
    G.score += 250;
    if (G.objIndex < G.objectives.length - 1) notice("OBJECTIVE COMPLETE");
    SND.beep();
    startObjective(G.objIndex + 1);
  }
}
function spawnWave(n, boss) {
  const sp = G.L.spawns
    .map(([x, z]) => ({ x, z, d: Math.hypot(x - P.pos.x, z - P.pos.z) }))
    .filter((s) => s.d > 35)
    .sort((a, b) => b.d - a.d);
  const pool = sp.slice(0, Math.max(2, Math.ceil(sp.length * 0.7)));
  for (let i = 0; i < n; i++) {
    const s = pool[i % pool.length] || { x: 0, z: -100 };
    const p = { x: s.x + R(-4, 4), z: s.z + R(-4, 4) };
    collide(p, 0.4, 0);
    G.enemies.push(new Enemy(p.x, p.z, "W", { alert: true, boss: boss && i === 0 ? boss : null }));
  }
}
function objectiveTarget() {
  const o = curObj();
  if (!o) return null;
  if (o.type === "reach" || o.type === "escort") return new V3(o.pos[0], 2, o.pos[1]);
  if (o.type === "hack") return G.interacts[o.id].pos.clone().setY(1.5);
  if (o.type === "destroy") {
    const live = o.ids.map((id) => G.targets[id]).filter((t) => t.alive && t.g.visible);
    live.sort((a, b) => d2D(a.g.position, P.pos) - d2D(b.g.position, P.pos));
    return live.length ? live[0].g.position.clone().setY(3.5) : null;
  }
  if (o.type === "interact") {
    let best = null,
      bd = 1e9;
    for (const id of o.ids) {
      const it = G.interacts[id];
      if (it.done) continue;
      const d = d2D(it.pos, P.pos);
      if (d < bd) {
        bd = d;
        best = it.pos;
      }
    }
    return best && best.clone().setY(1.5);
  }
  if (o.type === "kill") {
    const al = G.enemies.filter((e) => e.group === o.group && !e.dead);
    if (al.length <= 3 && al.length) {
      al.sort((a, b) => d2D(a.g.position, P.pos) - d2D(b.g.position, P.pos));
      return al[0].g.position.clone().setY(2.1);
    }
  }
  return null;
}
function interactTarget() {
  const o = curObj();
  let tgt = null;
  if (!P.vehicle && o && o.type === "interact")
    for (const id of o.ids) {
      const it = G.interacts[id];
      if (!it.done && d2D(P.pos, it.pos) < 2.4) tgt = it;
    }
  return tgt;
}
function updateInteract(dt) {
  const tgt = interactTarget(),
    pr = $("prompt"),
    bar = $("bar");
  if (!tgt) {
    bar.classList.add("hidden");
    const v = !P.vehicle && nearVehicle();
    pr.classList.toggle("hidden", !v);
    if (v) pr.textContent = `Press [E] to enter ${v.def.name}`;
    return;
  }
  pr.classList.remove("hidden");
  pr.textContent = `Hold [E] to ${tgt.label}`;
  if (keys.KeyE) {
    tgt.prog += dt;
    bar.classList.remove("hidden");
    bar.firstElementChild.style.width = `${Math.min(100, (tgt.prog / tgt.hold) * 100)}%`;
    if (tgt.prog >= tgt.hold) {
      tgt.done = true;
      SND.beep();
      tgt.onDone && tgt.onDone();
      if (tgt.mesh) tgt.mesh.material.emissiveIntensity = 0.2;
    }
  } else {
    tgt.prog = 0;
    bar.classList.add("hidden");
  }
}

// ---------------- HUD ----------------
function renderObjectives() {
  $("objText").innerHTML = G.objectives
    .map((o, i) =>
      i < G.objIndex
        ? `<div class="done">✓ ${o.text}</div>`
        : i === G.objIndex
          ? `<div>▸ ${o.text}${o.extra || ""}</div>`
          : "",
    )
    .join("");
}
let noticeTimer;
function notice(t) {
  const n = $("notice");
  n.textContent = t;
  n.style.opacity = 1;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (n.style.opacity = 0), 2600);
}
function pop(t) {
  const d = document.createElement("div");
  d.textContent = t;
  $("pops").appendChild(d);
  setTimeout(() => d.remove(), 1000);
}
function feed(html) {
  const d = document.createElement("div");
  d.innerHTML = html;
  $("feed").prepend(d);
  setTimeout(() => d.remove(), 4500);
}
let hmT;
function hitmarker(kill, head) {
  const h = $("hitm");
  h.className = kill ? "kill" : "";
  void h.offsetWidth; // restart the CSS pop animation
  h.classList.add("pulse");
  h.style.opacity = 1;
  SND.hit(head);
  clearTimeout(hmT);
  hmT = setTimeout(() => (h.style.opacity = 0), kill ? 250 : 120);
}
const compassInner = $("compassInner");
(() => {
  const lbl = { 0: "N", 45: "NE", 90: "E", 135: "SE", 180: "S", 225: "SW", 270: "W", 315: "NW" };
  let h = "";
  for (let d = -360; d <= 720; d += 15) {
    const n = ((d % 360) + 360) % 360;
    h += `<span class="${lbl[n] ? "c" : ""}">${lbl[n] || (n % 45 ? "·" : n)}</span>`;
  }
  compassInner.innerHTML = h;
})();
function updateHUD() {
  const w = WEAP[P.cur],
    s = P.ammo[P.cur];
  const am = $("aMag");
  if (P.vehicle) {
    const v = P.vehicle;
    $("wName").textContent = v.def.name;
    $("aBar").style.setProperty("--fill", "0%");
    am.textContent = `${Math.max(0, Math.ceil(v.hp))}%`;
    am.className = v.hp < 30 ? "low" : "";
    $("aRes").textContent =
      v.type === "tank"
        ? v.cd > 0
          ? "RELOADING"
          : "CANNON READY"
        : v.type === "heli"
          ? v.rotor < 0.9
            ? `ENGINE ${Math.round((v.rotor / 0.9) * 100)}%`
            : `ALT ${Math.round(v.pos.y)}m`
          : v.type === "sub"
            ? `DEPTH ${Math.max(0, Math.round(-v.pos.y))}m · ${v.cd > 0 ? "LOADING" : "TORPEDO READY"}`
            : `${Math.round(Math.abs(v.speed) * 3.6)} km/h`;
    $("gren").textContent = v.def.help;
  } else {
    $("wName").textContent = w.name;
    am.textContent = P.reloading > 0 ? "--" : s.mag;
    am.className = s.mag <= w.mag * 0.25 ? "low" : "";
    $("aRes").textContent = s.res;
    // magazine strip: one tick per round, drawn as a gradient so it never adds DOM nodes
    const full = P.reloading > 0 ? 0 : s.mag / w.mag;
    $("aBar").style.setProperty("--fill", `${full * 100}%`);
    $("aBar").style.setProperty("--seg", `${100 / Math.min(w.mag, 40)}%`);
    $("gren").textContent =
      ("◆ ".repeat(P.grenades).trim() || "—") +
      (P.drone ? "  ·  [4] DRONE" : "") +
      (P.arty ? "  ·  [5] ARTILLERY" : "") +
      (G.droneT > 0 ? `  ·  DRONE ${Math.ceil(G.droneT)}s` : "");
  }
  $("score").textContent = G.score;
  $("hpFill").style.width = `${Math.max(0, P.hp)}%`;
  $("hpFill").style.background = P.hp < 35 ? "var(--bad)" : "var(--txt)";
  const bs = G.enemies.find((e) => e.boss && !e.dead && e.state === "alert");
  $("boss").classList.toggle("hidden", !bs);
  if (bs) {
    $("boss").firstElementChild.textContent = bs.boss.name;
    $("boss").querySelector("i").style.width = `${Math.max(0, (bs.hp / bs.maxHp) * 100)}%`;
  }
  $("vignette").style.opacity = clamp((100 - P.hp) / 80, 0, 0.95);
  const spread = w.spread * (P.moving ? 1.8 : 1) * 600 * (1 - P.ads) + 6,
    cr = $("cross").children;
  cr[0].style.top = `${-spread - 9}px`;
  cr[1].style.top = `${spread}px`;
  cr[2].style.left = `${-spread - 9}px`;
  cr[3].style.left = `${spread}px`;
  $("cross").style.opacity = P.ads > 0.6 || P.sprint ? 0 : 1;
  $("scope").style.opacity = P.ads * 0.8;
  $("scopeO").style.opacity = w.scope && P.ads > 0.75 ? 1 : 0;
  $("nade").classList.toggle("hidden", !G.grenades.some((g) => g.enemy && d2D(g.m.position, P.pos) < 9));
  const heading = ((((-P.yaw * 180) / Math.PI) % 360) + 360) % 360,
    cw = $("compass").clientWidth;
  compassInner.style.transform = `translateX(${cw / 2 - (heading + 360) * 2 - 15}px)`;
  const mk = $("marker"),
    tg = objectiveTarget();
  if (tg) {
    const dist = Math.round(Math.hypot(tg.x - P.pos.x, tg.z - P.pos.z));
    _v.copy(tg).project(camera);
    let x = (_v.x * 0.5 + 0.5) * innerWidth,
      y = (-_v.y * 0.5 + 0.5) * innerHeight;
    if (_v.z > 1) {
      x = innerWidth - x;
      y = innerHeight - 40;
    }
    mk.style.left = `${clamp(x, 30, innerWidth - 30)}px`;
    mk.style.top = `${clamp(y, 60, innerHeight - 20)}px`;
    mk.lastElementChild.textContent = `${dist}m`;
    mk.classList.remove("hidden");
  } else mk.classList.add("hidden");
}

// ---------------- LEVEL LOAD ----------------
// Procedural instancing of the horizon: trees and boulders on the hills outside the play area,
// placed on the real terrain height. Three draw calls, no shadows, count scales with quality.
function horizonScatter(scene, M, terrH) {
  const n = { LOW: 150, HIGH: 500, ULTRA: 900, EXTREME: 1300 }[quality] || 500,
    d = new THREE.Object3D(),
    sand = M.ground === "sand",
    urban = M.ground === "concrete";
  const rockG = geo("farRock", () => {
      const q = new THREE.IcosahedronGeometry(1, 1),
        p = q.attributes.position;
      for (let i = 0; i < p.count; i++) {
        _v.fromBufferAttribute(p, i);
        _v.multiplyScalar(1 + vnoise(_v.x * 2.1, _v.z * 2.1 + _v.y) * 0.3);
        p.setXYZ(i, _v.x, Math.max(_v.y, -0.3), _v.z);
      }
      q.computeVertexNormals();
      return q;
    }),
    trunkG = geo("farTrunk", () => {
      // palm: tall leaning trunk; dead tree: short trunk with three bare branches (both one geometry)
      const t = new THREE.CylinderGeometry(0.16, 0.24, 7, 6).translate(0, 3.5, 0);
      t.rotateZ(0.06);
      return t;
    }),
    snagG = geo("farSnag", () => {
      const parts = [new THREE.CylinderGeometry(0.1, 0.22, 4.5, 6).translate(0, 2.25, 0)];
      for (let i = 0; i < 3; i++)
        parts.push(
          new THREE.CylinderGeometry(0.03, 0.07, 2, 5)
            .translate(0, 1, 0)
            .rotateX(0.8)
            .rotateY(i * 2.1)
            .translate(0, 2.4 + i * 0.6, 0),
        );
      return BufferGeometryUtils.mergeGeometries(parts);
    }),
    crownG = geo("farCrown", () => {
      const parts = [];
      for (let i = 0; i < 7; i++)
        parts.push(
          new THREE.PlaneGeometry(1.4, 3, 1, 3)
            .translate(0, 1.5, 0)
            .rotateX(-1.15)
            .rotateY((i / 7) * Math.PI * 2),
        );
      return BufferGeometryUtils.mergeGeometries(parts).translate(0.42, 7, 0);
    });
  const lists = { rock: [], tree: [], crown: [] },
    treeG = sand ? trunkG : snagG;
  for (let i = 0; i < n; i++) {
    const a = R(0, Math.PI * 2),
      r = 135 + Math.pow(rnd(), 0.7) * 300,
      x = Math.cos(a) * r,
      z = Math.sin(a) * r,
      y = terrH(x, z);
    d.position.set(x, y - 0.4, z);
    d.rotation.set(0, R(0, 6.3), 0);
    const rock = urban || rnd() < (sand ? 0.55 : 0.45);
    if (rock) {
      const sc = R(1.5, 7) * (r > 300 ? 1.6 : 1);
      d.scale.set(sc * R(0.8, 1.4), sc * R(0.45, 0.9), sc * R(0.8, 1.3));
      d.rotation.x = R(-0.2, 0.2);
    } else d.scale.setScalar(R(0.8, 1.3));
    d.updateMatrix();
    if (rock) lists.rock.push(d.matrix.clone());
    else {
      lists.tree.push(d.matrix.clone());
      if (sand) lists.crown.push(d.matrix.clone());
    }
  }
  const add = (g, m, list) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(g, m, list.length);
    list.forEach((mm, i) => im.setMatrixAt(i, mm));
    im.receiveShadow = true;
    im.computeBoundingSphere();
    scene.add(im);
  };
  add(rockG, (MAT.farRock ||= texMat(T.wall, sand ? "#9c8462" : "#5f574c", [2, 2], 1)), lists.rock);
  add(treeG, sand ? (MAT.palmTrunk ||= texMat(T.wood, "#7a6446", [1, 2])) : mat("#3e3529", 1), lists.tree);
  add(crownG, MAT.frond, lists.crown);
}
function loadMission(idx, forMenu = false) {
  const idx_ = idx;
  const M = MISSIONS[idx];
  // time-of-day override from the menu (the menu backdrop always uses the mission's own time)
  M.baseTime ??= M.time;
  M.time = !forMenu && timeOfDay !== "MISSION" ? timeOfDay.toLowerCase() : M.baseTime;
  seed(idx * 977 + 13);
  MIRRORS.splice(0).forEach((m) => m.dispose());
  PERF.cool = 8;
  FX.length = 0;
  decals.length = 0;
  const scene = new THREE.Scene(),
    tm = TIMES[M.time];
  scene.fog = new THREE.FogExp2(tm.fog, tm.fogD);
  renderer.toneMappingExposure = tm.exp;
  const GR = {
    dawn: [[1.06, 1.0, 0.9], 1.12, 1.06, 0.35],
    noon: [[1, 1, 0.98], 1.05, 1.1, 0.3],
    dusk: [[1.1, 0.95, 0.88], 1.15, 1.08, 0.4],
    night: [[0.82, 0.95, 1.12], 0.75, 1.05, 0.55],
  }[M.time];
  gradePass.uniforms.tint.value.set(...GR[0]);
  gradePass.uniforms.sat.value = GR[1];
  gradePass.uniforms.contrast.value = GR[2];
  gradePass.uniforms.vig.value = GR[3];
  const SPLIT = {
    dawn: [
      [-0.01, 0.005, 0.03],
      [0.035, 0.015, -0.02],
    ],
    noon: [
      [-0.01, 0.0, 0.02],
      [0.02, 0.012, -0.012],
    ],
    dusk: [
      [0.0, -0.005, 0.03],
      [0.025, 0.01, -0.02],
    ],
    night: [
      [-0.012, 0.004, 0.03],
      [0.0, 0.01, 0.02],
    ],
  }[M.time];
  gradePass.uniforms.shadowCol.value.set(...SPLIT[0]);
  gradePass.uniforms.highCol.value.set(...SPLIT[1]);
  // emissive bloom: after dark the threshold drops so lamps, lit windows and muzzle flashes glow
  const BL = { night: [0.75, 0.6, 0.85], dusk: [0.45, 0.55, 1.1] }[M.time] || [0.3, 0.5, 1.4];
  [bloomPass.strength, bloomPass.radius, bloomPass.threshold] = BL;
  const hemi = new THREE.HemisphereLight(tm.hemi[0], tm.hemi[1], tm.hemi[2]);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(tm.sun, tm.int);
  sun.castShadow = QUALITY[quality].shadow > 0;
  sun.shadow.mapSize.setScalar(QUALITY[quality].shadow || 512);
  Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 400 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);
  const sunDir = new V3();
  if (!tm.night) {
    sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - tm.elev), THREE.MathUtils.degToRad(tm.az));
    const H = HDR[M.time];
    if (H) {
      scene.background = H.bg;
      scene.environment = H.env;
      scene.backgroundIntensity = 1;
      scene.environmentIntensity = 0.85;
      scene.fog.color.copy(H.fog);
      hemi.intensity *= 0.5;
    } else {
      const sky = new Sky();
      sky.scale.setScalar(10000);
      const u = sky.material.uniforms;
      u.turbidity.value = M.time === "noon" ? 6 : 10;
      u.rayleigh.value = M.time === "noon" ? 1.2 : 2.5;
      u.mieCoefficient.value = 0.005;
      u.mieDirectionalG.value = 0.85;
      u.sunPosition.value.copy(sunDir);
      const skyScene = new THREE.Scene();
      skyScene.add(sky);
      scene.environment = pmrem.fromScene(skyScene, 0.04).texture;
      scene.add(sky);
      scene.environmentIntensity = 1.0;
    }
  } else {
    sunDir.set(-0.4, 0.8, -0.3).normalize();
    scene.background = new THREE.Color(0x05070c);
    const sg = new THREE.BufferGeometry(),
      sp = [];
    for (let i = 0; i < 2000; i++) {
      const v = new V3().randomDirection();
      v.y = Math.abs(v.y) + 0.05;
      v.normalize().multiplyScalar(700);
      sp.push(v.x, v.y, v.z);
    }
    sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
    scene.add(
      new THREE.Points(
        sg,
        new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false }),
      ),
    );
    const moon = new THREE.Mesh(
      new THREE.SphereGeometry(14, 20, 16),
      new THREE.MeshBasicMaterial({ color: 0xdde6ff, fog: false }),
    );
    moon.position.copy(sunDir).multiplyScalar(650);
    scene.add(moon);
  }
  const gt = T[M.ground];
  const gm = new THREE.Mesh(
    new THREE.PlaneGeometry(320, 320),
    groundify(pbrSimple(gt, { roughness: M.time === "night" ? 0.62 : 1 })),
  ); // rain-wet ground at night: lower roughness so lamps leave glossy streaks
  gt.repeat.set(80, 80);
  if (gt.userData.nor) {
    gt.userData.nor.repeat.set(80, 80);
    gt.userData.rough.repeat.set(80, 80);
  }
  gm.rotation.x = -Math.PI / 2;
  if (M.sea) gm.position.y = -24; // the sand floor becomes the seabed
  gm.receiveShadow = true;
  scene.add(gm);
  const mc = { sand: "#b09068", dirt: "#5b5045", concrete: "#7b766d" }[M.ground];
  {
    // distant dunes / mountains: flat inside the play area, rising into fog beyond it
    const idx = idx_;
    const tg = new THREE.PlaneGeometry(1400, 1400, 220, 220);
    tg.rotateX(-Math.PI / 2);
    const ps = tg.attributes.position,
      cols = new Float32Array(ps.count * 3),
      c0 = new THREE.Color(mc),
      c1 = new THREE.Color(M.ground === "sand" ? "#c9a678" : "#6e6558"),
      cc = new THREE.Color();
    const amp = M.ground === "sand" ? 38 : 75,
      sm = (a, b, x) => {
        const t = clamp((x - a) / (b - a), 0, 1);
        return t * t * (3 - 2 * t);
      };
    const terrH = (x, z) => {
      const r = Math.hypot(x, z),
        k = sm(150, 430, r),
        ridge = 1 - Math.abs(fbm(x * 0.0045 + idx * 7, z * 0.0045));
      return (
        (M.sea ? -24 : -0.6) +
        k *
          (ridge * ridge * amp +
            fbm(x * 0.02, z * 0.02) * 5 +
            sm(380, 650, r) * 90 * (0.5 + 0.5 * fbm(x * 0.002, z * 0.002)))
      );
    };
    for (let i = 0; i < ps.count; i++) {
      const hgt = terrH(ps.getX(i), ps.getZ(i));
      ps.setY(i, hgt);
      cc.copy(c0).lerp(c1, clamp(hgt / (amp * 1.2), 0, 1));
      cols[i * 3] = cc.r;
      cols[i * 3 + 1] = cc.g;
      cols[i * 3 + 2] = cc.b;
    }
    tg.setAttribute("color", new THREE.BufferAttribute(cols, 3));
    tg.computeVertexNormals();
    const tm2 = groundify(texMat(gt, "#ffffff", [260, 260], 1));
    tm2.vertexColors = true;
    tm2.color.set("#ffffff");
    const terr = new THREE.Mesh(tg, tm2);
    terr.receiveShadow = true;
    scene.add(terr);
    if (!M.sea) horizonScatter(scene, M, terrH);
  }
  const L = makeLevel(scene);
  L.night = M.time === "night";
  L.time = M.time;
  let ocean = null;
  if (M.sea) {
    ocean = makeOcean(M.time === "night");
    scene.add(ocean);
  }
  M.build(L);
  L.finish();
  // rain puddles on night maps: one merged mirror, only on open ground (nothing solid above the spot)
  if (M.time === "night" && !M.sea && !MIRRORS.length && quality !== "LOW") {
    const disks = [],
      ray = new THREE.Raycaster(),
      down = new V3(0, -1, 0);
    for (let tries = 0; disks.length < 14 && tries < 90; tries++) {
      const x = R(-55, 55),
        z = R(-55, 55);
      ray.set(new V3(x, 30, z), down);
      const hit = ray.intersectObject(L.solid, true)[0];
      if (hit && hit.point.y > 0.05) continue;
      disks.push(new THREE.CircleGeometry(R(1.2, 3.4), 24).scale(1, R(0.5, 1), 1).translate(x, -z, 0));
    }
    const pm =
      disks.length &&
      makeMirror(BufferGeometryUtils.mergeGeometries(disks), "#0b0e12", {
        ripple: 0.004,
        edge: 0.14,
        strength: 0.8,
      });
    if (pm) ((pm.position.y = 0.025), scene.add(pm));
  }
  if (!forMenu) placeIntel(L, idx);
  if (M.ground !== "concrete") {
    const n = QUALITY[quality].grass,
      im = new THREE.InstancedMesh(
        geo("tuft", () => new THREE.PlaneGeometry(0.8, 0.55).translate(0, 0.27, 0)),
        windy(
          new THREE.MeshStandardMaterial({
            map: T.grass,
            alphaTest: 0.5,
            side: THREE.DoubleSide,
            color: M.ground === "sand" ? "#d8c79a" : "#b9b88a",
            roughness: 1,
          }),
          0.22,
        ),
        n,
      );
    const d = new THREE.Object3D();
    const blocked = (px, pz) =>
      L.houses.some((h) => Math.abs(px - h.x) < h.w / 2 + 0.3 && Math.abs(pz - h.z) < h.d / 2 + 0.3);
    for (let i = 0; i < n; i++) {
      d.position.set(R(-140, 140), 0, R(-140, 140));
      if (blocked(d.position.x, d.position.z)) d.position.y = -5; // hide tufts that landed indoors
      d.rotation.set(0, R(0, 6), 0);
      d.scale.setScalar(R(0.6, 1.6));
      d.updateMatrix();
      im.setMatrixAt(i, d.matrix);
    }
    scene.add(im);
  }
  if (!M.sea) {
    // static ground clutter: stones everywhere, dry shrubs off-road — two draw calls total
    const n = QUALITY[quality].clutter,
      blocked = (px, pz) =>
        L.houses.some((h) => Math.abs(px - h.x) < h.w / 2 + 0.6 && Math.abs(pz - h.z) < h.d / 2 + 0.6),
      d = new THREE.Object3D(),
      put = (im, i, s, flat) => {
        d.position.set(R(-150, 150), 0, R(-150, 150));
        if (blocked(d.position.x, d.position.z)) d.position.y = -5;
        d.rotation.set(R(-0.2, 0.2), R(0, 6.3), 0);
        d.scale.set(s * R(0.8, 1.3), s * flat, s * R(0.8, 1.3));
        d.updateMatrix();
        im.setMatrixAt(i, d.matrix);
      };
    const sg = geo("pebble", () => {
      const q = new THREE.IcosahedronGeometry(1, 1),
        ps = q.attributes.position;
      for (let i = 0; i < ps.count; i++) {
        _v.fromBufferAttribute(ps, i);
        _v.multiplyScalar(1 + vnoise(_v.x * 3, _v.z * 3 + _v.y) * 0.35);
        ps.setXYZ(i, _v.x, Math.max(_v.y, -0.2), _v.z);
      }
      q.computeVertexNormals();
      return q;
    });
    const stones = new THREE.InstancedMesh(
      sg,
      texMat(T.wall, { sand: "#6e5a40", dirt: "#4a4238", concrete: "#5a5650" }[M.ground], [1, 1], 1),
      n,
    );
    for (let i = 0; i < n; i++) {
      const sc = R(0.06, 0.45) * (rnd() < 0.08 ? 2.5 : 1),
        fl = R(0.45, 0.8);
      put(stones, i, sc, fl);
      // big stones block (or, if under 0.45 m tall, act as a step); pebbles stay walk-through
      if (sc > 0.4 && d.position.y === 0) {
        const hw = sc * 1.1,
          p = d.position;
        L.colliders.push(
          new THREE.Box3(new V3(p.x - hw, 0, p.z - hw), new V3(p.x + hw, sc * fl * 1.15, p.z + hw)),
        );
      }
    }
    stones.receiveShadow = true;
    scene.add(stones);
    if (M.ground !== "concrete") {
      const m = Math.floor(n / 3),
        bush = new THREE.InstancedMesh(
          geo("bush", () => {
            const parts = [0, 1, 2].map((k) =>
              new THREE.PlaneGeometry(1.4, 0.9).translate(0, 0.42, 0).rotateY((k * Math.PI) / 3),
            );
            return BufferGeometryUtils.mergeGeometries(parts);
          }),
          windy(
            new THREE.MeshStandardMaterial({
              map: T.grass,
              alphaTest: 0.5,
              side: THREE.DoubleSide,
              color: M.ground === "sand" ? "#9c8a5e" : "#7d7a52",
              roughness: 1,
            }),
            0.12,
          ),
          m,
        );
      for (let i = 0; i < m; i++) put(bush, i, R(0.6, 1.5), R(0.7, 1.2));
      scene.add(bush);
    }
  }

  if (M.time === "night") {
    const n = 2500,
      rg = new THREE.BufferGeometry(),
      ra = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) {
      const x = R(-35, 35),
        y = R(0, 25),
        z = R(-35, 35);
      ra.set([x, y, z, x + 0.05, y - 0.7, z + 0.02], i * 6);
    }
    rg.setAttribute("position", new THREE.BufferAttribute(ra, 3));
    const rain = new THREE.LineSegments(
      rg,
      new THREE.LineBasicMaterial({ color: "#9fb4d0", transparent: true, opacity: 0.35 }),
    );
    rain.frustumCulled = false;
    scene.add(rain);
    let boltT = R(6, 14);
    const baseHemi = hemi.intensity;
    L.updaters.push((dt) => {
      const a = rg.attributes.position.array,
        c = camera.position;
      for (let i = 0; i < n; i++) {
        const o = i * 6;
        let x = a[o],
          y = a[o + 1] - dt * 22,
          z = a[o + 2];
        if (y < 0) y += 25;
        if (x - c.x > 35) x -= 70;
        else if (x - c.x < -35) x += 70;
        if (z - c.z > 35) z -= 70;
        else if (z - c.z < -35) z += 70;
        a[o] = x;
        a[o + 1] = y;
        a[o + 2] = z;
        a[o + 3] = x + 0.05;
        a[o + 4] = y - 0.7;
        a[o + 5] = z + 0.02;
      }
      rg.attributes.position.needsUpdate = true;
      if ((boltT -= dt) <= 0) {
        boltT = R(8, 18);
        hemi.intensity = baseHemi * 9;
        setTimeout(() => (hemi.intensity = baseHemi * 3), 90);
        setTimeout(() => (hemi.intensity = baseHemi), 220);
        setTimeout(() => SND.thunder(), 900);
      }
    });
  }
  if (M.time !== "night") {
    const n = 700,
      pg = new THREE.BufferGeometry(),
      arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = R(-30, 30);
      arr[i * 3 + 1] = R(0, 12);
      arr[i * 3 + 2] = R(-30, 30);
    }
    pg.setAttribute("position", new THREE.BufferAttribute(arr, 3));
    const pts = new THREE.Points(
      pg,
      new THREE.PointsMaterial({
        map: T.dust,
        size: 0.09,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        color: M.ground === "sand" ? "#e8d6b0" : "#cfc8bb",
      }),
    );
    pts.frustumCulled = false;
    scene.add(pts);
    L.updaters.push((dt) => {
      const a = pg.attributes.position.array,
        c = camera.position;
      for (let i = 0; i < n; i++) {
        let x = a[i * 3] + dt * 1.2,
          z = a[i * 3 + 2] + dt * 0.4;
        a[i * 3 + 1] += Math.sin(performance.now() * 0.001 + i) * dt * 0.2;
        if (x - c.x > 30) x -= 60;
        if (x - c.x < -30) x += 60;
        if (z - c.z > 30) z -= 60;
        if (z - c.z < -30) z += 60;
        a[i * 3] = x;
        a[i * 3 + 2] = z;
      }
      pg.attributes.position.needsUpdate = true;
    });
  }
  Object.assign(G, {
    scene,
    L,
    mission: M,
    solid: L.solid,
    colliders: L.colliders,
    interacts: L.interacts,
    towers: L.towers,
    targets: L.targets,
    alarm: false,
    streak: 0,
    intelGot: false,
    droneT: 0,
    convoyGo: false,
    jetGo: false,
    failReason: null,
    updaters: L.updaters.splice(0),
    houses: L.houses,
    intelPos: L.intelPos,
    sun,
    sunDir,
    groundMesh: ocean || gm,
    underwater: false,
    enemies: [],
    grenades: [],
    pickups: [],
    kills: 0,
    heads: 0,
    shots: 0,
    hits: 0,
    score: 0,
    time: 0,
    shake: 0,
    hostage: null,
    flashlight: !!M.flashlight,
    nadeT: 6,
    vehicles: [],
    shells: [],
    aimPt: new V3(),
    allies: [],
    objectives: null,
    objIndex: 0,
  });
  L.enemies.forEach((e, i) =>
    G.enemies.push(new Enemy(e.x, e.z, e.group, { rot: e.rot, y: e.y, boss: i === 0 ? M.boss : null })),
  );
  if (L.hostage) G.hostage = makeHostage(L.hostage[0], L.hostage[1]);
  for (const [t, x, z, r] of M.vehicles || []) G.vehicles.push(new Vehicle(t, x, z, r));
  (M.allies || []).forEach((k, i) =>
    G.allies.push(new Ally(k, M.start[0] + (i ? 3 : -3), M.start[1] + 3.5, i)),
  );
  if (!forMenu) {
    // the rest of the support team joins loud missions; fewer bodies on weak hardware
    if (M.allies && M.allies.length && !M.alarm && !M.sea)
      SQUAD.slice(0, { LOW: 1, HIGH: 3 }[quality] ?? 4).forEach((k, j) =>
        G.allies.push(new Ally(k, M.start[0] + R(-5, 5), M.start[1] + 7 + j * 2, M.allies.length + j)),
      );
    const sup = SUPPORT[idx];
    if (sup) {
      const lim = quality === "LOW" ? 1 : 2;
      for (let i = 0; i < Math.min(sup.tank || 0, lim); i++)
        G.allies.push(new SupportTank(M.start[0] + (i ? 10 : -10), M.start[1] + 14, i));
      for (let i = 0; i < Math.min(sup.heli || 0, lim); i++) G.allies.push(new SupportHeli(i));
      setTimeout(
        () =>
          G.mission === M &&
          !MP.active &&
          radio([
            ...(sup.heli ? [["EAGLE", "Eagle-1 on station. I have eyes on your sector, Ironclad."]] : []),
            ...(sup.tank ? [["ARMOR", "Rhino-2 rolling with you. Point and we shoot."]] : []),
          ]),
        9000,
      );
    }
  }
  barkT = 0;
  SEA.under = false;
  if (!forMenu && !M.alarm) warAmbience(M);
  engineStop();
  G.menuHero = null;
  if (forMenu) setupMenuHero();
  scene.add(camera);
  G.worldFlash = new THREE.PointLight(0xffb060, 0, 14, 2);
  G.worldFlash.position.set(0.2, -0.1, -0.8);
  camera.add(G.worldFlash);
  G.flashPool = [0, 1, 2].map(() => {
    const l = new THREE.PointLight(0xffb060, 0, 16, 2);
    l.userData.t = 0;
    scene.add(l);
    return l;
  });
  G.torch = new THREE.SpotLight(0xfff2d8, 0, 60, 0.38, 0.5, 1.6);
  G.torch.position.set(0.2, -0.15, 0);
  G.torch.target.position.set(0.2, -0.15, -1);
  camera.add(G.torch, G.torch.target);
  vmHemi.color.set(tm.hemi[0]);
  vmHemi.groundColor.set(tm.hemi[1]);
  vmHemi.intensity = tm.night ? 1.2 : 2.2;
  vmSun.color.set(tm.sun);
  vmSun.intensity = tm.night ? 0.8 : 2.5;
  vmScene.environment = scene.environment;
  vmScene.environmentIntensity = 0.5;
  // player
  Object.assign(P, {
    vehicle: null,
    hp: 100,
    lastHit: -10,
    yaw: M.yaw,
    pitch: 0,
    eye: 1.65,
    onGround: true,
    crouch: false,
    sprint: false,
    moving: false,
    ads: 0,
    reloading: 0,
    fireCd: 0,
    switching: 0,
    kick: 0,
    bobT: 0,
    bobA: 0,
    swayX: 0,
    sprintK: 0,
    flashT: 0,
    grenades: M.grenades || 3,
    shotFired: false,
    drone: false,
    arty: false,
    cur: primary,
    pumpT: 0,
    ammo: Object.fromEntries(Object.entries(WEAP).map(([k, w]) => [k, { mag: w.mag, res: w.res }])),
  });
  P.pos.set(M.start[0], 0, M.start[1]);
  P.vel.set(0, 0, 0);
  camera.fov = 75;
  camera.updateProjectionMatrix();
}

// ---------------- FLOW ----------------
const show = (id) => {
  for (const o of ["menu", "brief", "pause", "end", "dossier", "intelArch", "mp", "rev"])
    $(o).classList.toggle("hidden", o !== id);
  $("hud").classList.toggle("hidden", id !== null);
};
function openBrief(i) {
  G.missionIdx = i;
  const M = MISSIONS[i];
  $("bMeta").textContent =
    `MISSION ${String(i + 1).padStart(2, "0")} · ${M.place.toUpperCase()} · ${M.clock}`;
  $("bName").textContent = M.name;
  $("bText").innerHTML =
    M.brief.map((p) => `<p>${p}</p>`).join("") +
    (M.allies.length
      ? `<p><b style="color:var(--ok)">SQUAD:</b> ${M.allies.map((k) => ALLY_DEF[k].name).join(", ")}</p>`
      : '<p><b style="color:var(--bad)">SQUAD:</b> none — you are alone.</p>') +
    (M.boss || M.objectives()[0].waveBoss
      ? `<p><b style="color:#ff6a5a">HIGH VALUE TARGET:</b> ${(M.boss || M.objectives()[0].waveBoss).name}</p>`
      : "");
  $("bObj").innerHTML = M.objectives()
    .map((o) => `<li>${o.text}</li>`)
    .join("");
  show("brief");
}
function deploy() {
  initAudio();
  loadMission(G.missionIdx);
  lock();
  camera.fov = 50;
  camera.updateProjectionMatrix();
  playCutscene(G.mission.intro, startPlay);
}
function startPlay() {
  G.state = "playing";
  MUSIC && MUSIC.setMode("calm", 3);
  show(null);
  camera.fov = 75;
  camera.updateProjectionMatrix();
  G.objectives = G.mission.objectives();
  startObjective(0);
  if (G.mission.startVehicle != null) enterVehicle(G.vehicles[G.mission.startVehicle]);
  else if (G.mission.vehicles.length)
    setTimeout(
      () => G.state === "playing" && !P.vehicle && notice("VEHICLES NEARBY — WALK UP, PRESS E"),
      6500,
    );
  const M = G.mission,
    intro = $("intro");
  const clk =
    M.time === M.baseTime ? M.clock : { dawn: "05:40", noon: "12:30", dusk: "18:50", night: "02:15" }[M.time];
  typeIntro(intro, [M.name, M.place, `${clk} · SGT. RAFI KARIM · TASK FORCE IRONCLAD`]);
  startAmbience();
  $("mName").textContent = `${String(G.missionIdx + 1).padStart(2, "0")} · ${M.name}`;
  $("nv").classList.toggle("hidden", M.time !== "night");
  lock();
}
// mission card types itself out, one character at a time, with a soft key tick
function typeIntro(el, lines) {
  const id = (el._typeId = (el._typeId || 0) + 1),
    spans = lines.map((_, i) => `<${i ? "span" : "b"}></${i ? "span" : "b"}>`);
  el.innerHTML = spans.join("") + '<i class="caret"></i>';
  el.style.transition = "none";
  el.style.opacity = 1;
  const nodes = [...el.children];
  let li = 0,
    ci = 0;
  const step = () => {
    if (el._typeId !== id) return;
    if (li >= lines.length) {
      setTimeout(() => {
        if (el._typeId !== id) return;
        el.style.transition = "opacity 1.5s";
        el.style.opacity = 0;
      }, 3200);
      return;
    }
    nodes[li].textContent = lines[li].slice(0, ++ci);
    if (lines[li][ci - 1] !== " ") SND.type();
    if (ci >= lines[li].length) {
      li++;
      ci = 0;
      return setTimeout(step, 260);
    }
    setTimeout(step, li ? 22 : 55);
  };
  step();
}
function muzzleLight(pos) {
  if (!G.flashPool) return;
  const l = G.flashPool.reduce((a, b) => (a.userData.t < b.userData.t ? a : b));
  l.position.copy(pos);
  l.userData.t = 0.05;
}
function lock() {
  if (TOUCH) {
    // no pointer lock on touch screens: "resume" just unpauses
    if (G.state === "paused") ((G.state = "playing"), show(null));
    return;
  }
  const p = renderer.domElement.requestPointerLock();
  if (p && p.catch) p.catch(() => {});
}
function endMission(win) {
  if (G.state !== "playing") return;
  G.state = win ? "done" : "dead";
  const ghost = win && G.mission.alarm && !G.alarm;
  if (ghost) G.score += 1500;
  if (MUSIC) {
    MUSIC.sting(win);
    MUSIC.setMode(win ? "victory" : "defeat", 1);
  }
  document.exitPointerLock();
  engineStop();
  setTimeout(
    () => {
      $("eTitle").textContent = win
        ? "MISSION COMPLETE"
        : G.failReason
          ? "MISSION FAILED"
          : "KILLED IN ACTION";
      $("eTitle").style.color = win ? "var(--ok)" : "var(--bad)";
      $("eMeta").textContent = `${String(G.missionIdx + 1).padStart(2, "0")} · ${G.mission.name}`;
      const acc = G.shots ? Math.round((G.hits / G.shots) * 100) : 0,
        t = Math.floor(G.time);
      const last = G.missionIdx >= MISSIONS.length - 1,
        act2 = G.missionIdx === 7,
        act3 = G.missionIdx === 9;
      // the Act III secret needs every intel file from missions 1-10
      const allIntel = Object.keys(intelFound()).filter((k) => k < 10).length >= 10;
      const epi = last ? ACT4_EPILOGUE : act3 ? ACT3_EPILOGUE : act2 ? EPILOGUE : "";
      $("eStory").innerHTML = win
        ? `<p class="story">${G.mission.outro}</p>${epi ? `<p class="story">${epi}</p>` : ""}` +
          (act2 ? `<p class="story secret">${SECRET_FILE}</p>` : "") +
          (act3 && allIntel ? `<p class="story secret">${FINAL_SECRET}</p>` : "") +
          (last ? CREDITS_HTML : "")
        : G.failReason
          ? `<p class="story">${G.failReason}</p>`
          : '<p class="story">"Karim is down! I repeat — Karim is down!" — Capt. Noor, Overlord</p>';
      if (win) speak("NARR", G.mission.outro + (epi ? " " + epi : ""));
      let medal = "";
      if (win) {
        const stars = missionStars(acc, ghost),
          best = saveProgress(G.missionIdx, G.score, stars);
        medal = `<div class="medal">${starText(stars)}<small>BEST ${best.score} · ${starText(best.stars)}</small></div>`;
        renderCards();
      }
      $("eStats").innerHTML = [
        ["TIME", `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`],
        ["KILLS", G.kills],
        ["HEADSHOTS", G.heads],
        ["ACCURACY", acc + "%"],
        ["INTEL", G.intelGot || intelFound()[G.missionIdx] ? "FOUND" : "MISSED"],
        ["SCORE", G.score],
        ...(G.mission.alarm ? [["STEALTH", ghost ? "GHOST +1500" : "DETECTED"]] : []),
      ]
        .map(([k, v]) => `<div>${k}<b>${v}</b></div>`)
        .join("");
      $("eStory").insertAdjacentHTML("afterbegin", medal);
      $("eNext").classList.toggle("hidden", !win || G.missionIdx >= MISSIONS.length - 1);
      show("end");
      if (win && G.missionIdx >= MISSIONS.length - 1)
        $("eMeta").textContent = "CAMPAIGN COMPLETE — THE BOARD IS BROKEN";
    },
    win ? 600 : 1400,
  );
}
function toMenu() {
  if (MP.active) mpLeave();
  document.exitPointerLock();
  engineStop();
  stopAmbience();
  G.cs = null;
  $("cine").classList.remove("on");
  $("sub").style.opacity = 0;
  radioQ.length = 0;
  radioT = 0;
  window.speechSynthesis && speechSynthesis.cancel();
  G.state = "menu";
  MUSIC && MUSIC.setMode("menu", 2);
  loadMission(0, true);
  show("menu");
}

document.addEventListener("pointerlockchange", () => {
  if (document.pointerLockElement) {
    if (G.state === "paused") {
      G.state = "playing";
      show(null);
    }
  } else if (G.state === "playing") {
    G.state = "paused";
    show("pause");
    for (const k in keys) keys[k] = false;
    mouse.left = mouse.right = false;
  }
});
document.addEventListener("mousemove", (e) => {
  if (G.state !== "playing" || !document.pointerLockElement) return;
  const s = (0.0022 * camera.fov) / 75;
  P.yaw -= e.movementX * s;
  P.pitch -= e.movementY * s;
  mouse.dx += e.movementX;
});
document.addEventListener("mousedown", (e) => {
  if (G.state !== "playing" || TOUCH) return;
  if (!document.pointerLockElement) {
    lock();
    return;
  }
  if (e.button === 0) {
    mouse.left = true;
    P.shotFired = false;
  }
  if (e.button === 2) mouse.right = true;
});
document.addEventListener("mouseup", (e) => {
  if (e.button === 0) mouse.left = false;
  if (e.button === 2) mouse.right = false;
});
document.addEventListener("contextmenu", (e) => e.preventDefault());
const ORDER = () => [primary, "pistol", "dmr"];
document.addEventListener("wheel", (e) => {
  if (G.state === "playing" && !P.vehicle)
    switchWeapon(ORDER()[(ORDER().indexOf(P.cur) + (e.deltaY > 0 ? 1 : 2)) % 3]);
});
addEventListener("keydown", (e) => {
  if (G.state === "cutscene" && (e.code === "Space" || e.code === "Enter" || e.code === "Escape")) {
    e.preventDefault();
    endCutscene();
    return;
  }
  keys[e.code] = true;
  if (G.state !== "playing") return;
  if (e.code === "KeyE" && !e.repeat) {
    if (P.vehicle) exitVehicle();
    else if (!interactTarget()) {
      const v = nearVehicle();
      if (v) enterVehicle(v);
    }
  }
  if (P.vehicle && e.code !== "KeyF") {
    if (e.code === "Space" || e.code === "ControlLeft") e.preventDefault();
    return;
  }
  if (e.code === "KeyR") startReload();
  if (e.code === "Digit1") switchWeapon(primary);
  if (e.code === "Digit2") switchWeapon("pistol");
  if (e.code === "Digit3") switchWeapon("dmr");
  if (e.code === "Digit4") useDrone();
  if (e.code === "Digit5") useArtillery();
  if (e.code === "KeyG") throwGrenade();
  if (e.code === "KeyF") G.flashlight = !G.flashlight;
  if (e.code === "KeyV" && !P.vehicle && P.reloading <= 0 && !(P.inspect > 0) && P.ads < 0.2) P.inspect = 2.6;
  if (e.code === "Space" || e.code === "ControlLeft") e.preventDefault();
});
addEventListener("keyup", (e) => (keys[e.code] = false));
$("deploy").onclick = deploy;
$("resume").onclick = () => lock();
$("restart").onclick = () => openBrief(G.missionIdx);
$("eRetry").onclick = () => openBrief(G.missionIdx);
$("eNext").onclick = () => openBrief(G.missionIdx + 1);
document.querySelectorAll("[data-menu]").forEach((b) => (b.onclick = toMenu));
renderCards();
$("cards").onclick = (e) => {
  const c = e.target.closest(".card");
  if (c) openBrief(+c.dataset.i);
};
const optRow = (id, opts, cur, set) =>
  opts.forEach((n) => {
    const b = document.createElement("button");
    b.textContent = n;
    b.className = n === cur ? "on" : "";
    b.onclick = () => {
      set(n);
      $(id)
        .querySelectorAll("button")
        .forEach((x) => (x.className = x === b ? "on" : ""));
    };
    $(id).appendChild(b);
  });
// on-screen FPS counter, so players can check a real phone / old PC themselves
let fpsOn = false;
try {
  fpsOn = localStorage.getItem("if_fps") === "on";
} catch {}
const FPS = { n: 0, t: performance.now() };
function fpsTick() {
  if (!fpsOn) return;
  FPS.n++;
  const now = performance.now();
  if (now - FPS.t < 500) return;
  $("fps").textContent = `${Math.round((FPS.n * 1000) / (now - FPS.t))} FPS · ${quality}`;
  FPS.n = 0;
  FPS.t = now;
}
$("fps").classList.toggle("hidden", !fpsOn);
optRow("fpsRow", ["OFF", "ON"], fpsOn ? "ON" : "OFF", (n) => {
  fpsOn = n === "ON";
  $("fps").classList.toggle("hidden", !fpsOn);
  try {
    localStorage.setItem("if_fps", fpsOn ? "on" : "off");
  } catch {}
});
const GUN_KEYS = { CARBINE: "rifle", SMG: "smg", SHOTGUN: "shotgun", LMG: "lmg" };
optRow(
  "gun",
  Object.keys(GUN_KEYS),
  Object.keys(GUN_KEYS).find((k) => GUN_KEYS[k] === primary),
  (n) => {
    primary = GUN_KEYS[n];
    try {
      localStorage.setItem("if_primary", primary);
    } catch {}
  },
);
optRow("tod", ["MISSION", "DAWN", "NOON", "DUSK", "NIGHT"], timeOfDay, (n) => {
  timeOfDay = n;
  try {
    localStorage.setItem("if_tod", n);
  } catch {}
});
optRow("gfx", ["LOW", "HIGH", "ULTRA", "EXTREME"], quality, (n) => {
  quality = n;
  try {
    localStorage.setItem("if_quality", n);
  } catch {}
  applyQuality();
});
optRow("mus", ["ON", "OFF"], musicOn ? "ON" : "OFF", (n) => {
  musicOn = n === "ON";
  MUSIC && MUSIC.setVolume(musicOn ? MUSIC_VOL : 0);
  try {
    localStorage.setItem("if_music", musicOn ? "on" : "off");
  } catch {}
});
// browsers only start audio after a user gesture
addEventListener("pointerdown", initAudio, { once: true });
addEventListener("keydown", initAudio, { once: true });
optRow("vox", ["ON", "OFF"], voiceOn ? "ON" : "OFF", (n) => {
  voiceOn = n === "ON";
  try {
    localStorage.setItem("if_voice", voiceOn ? "on" : "off");
  } catch {}
});
$("dgrid").innerHTML = DOSSIER.map(
  (
    d,
    i,
  ) => `<div class="dcard" data-i="${i}" style="--c:${CHAR[d.k].c}"><b>${d.name}</b><small>${d.call} · ${d.role}</small>
  <div class="more"><dl><dt>AGE · ORIGIN</dt><dd>${d.age} · ${d.origin}</dd><dt>BACKGROUND</dt><dd>${d.bio.map((p) => `<p>${p}</p>`).join("")}</dd><dt>PERSONALITY</dt><dd>${d.traits}</dd><dt>APPEARS IN</dt><dd>${d.missions}</dd></dl>
  <q>${d.quote}</q><div class="row"><button class="btn ghost" data-say="${i}">▶ PLAY VOICE</button></div></div></div>`,
).join("");
$("dgrid").onclick = (e) => {
  const say = e.target.closest("[data-say]");
  if (say) {
    const d = DOSSIER[+say.dataset.say];
    window.speechSynthesis && speechSynthesis.cancel();
    speak(d.k, d.quote);
    return;
  }
  const c = e.target.closest(".dcard");
  if (!c || c.classList.contains("on")) return;
  $("dgrid")
    .querySelectorAll(".dcard")
    .forEach((x) => x.classList.remove("on"));
  c.classList.add("on");
  c.scrollIntoView({ behavior: "smooth", block: "nearest" });
};
$("openDossier").onclick = () => show("dossier");
$("dBack").onclick = () => show("menu");
$("openIntel").onclick = () => {
  renderIntelArchive();
  show("intelArch");
};
$("iBack").onclick = () => show("menu");
$("igrid").onclick = (e) => {
  const c = e.target.closest(".dcard[data-i]");
  if (c) c.classList.toggle("on");
};
const DIFFS = [
  ["RECRUIT", 0.6],
  ["REGULAR", 1],
  ["VETERAN", 1.5],
];
DIFFS.forEach(([n, v]) => {
  const b = document.createElement("button");
  b.textContent = n;
  b.className = v === G.diff ? "on" : "";
  b.onclick = () => {
    G.diff = v;
    $("diff")
      .querySelectorAll("button")
      .forEach((x) => (x.className = x === b ? "on" : ""));
  };
  $("diff").appendChild(b);
});

// ---------------- SUN FLARE ----------------
// Project the sun to screen space and fade the flare when buildings or terrain block it.
let flareT = 0,
  sunBlocked = true;
function updateSunFlare(dt) {
  const u = gradePass.uniforms;
  u.aspect.value = innerWidth / innerHeight;
  const ok = G.sun && G.mission && G.mission.time !== "night" && G.state !== "menu" && P.ads < 0.5;
  let target = 0;
  if (ok) {
    camera.getWorldDirection(_d);
    const facing = _d.dot(G.sunDir);
    _v2.copy(camera.position).addScaledVector(G.sunDir, 400).project(camera);
    u.sunPos.value.set(_v2.x * 0.5 + 0.5, _v2.y * 0.5 + 0.5);
    if ((flareT -= dt) <= 0) {
      flareT = 0.15;
      ray.set(camera.position, G.sunDir);
      ray.far = 300;
      sunBlocked = ray.intersectObjects([G.solid, G.groundMesh], true).length > 0;
    }
    if (facing > 0 && !sunBlocked && Math.abs(_v2.x) < 1.2 && Math.abs(_v2.y) < 1.2) target = 0.8 * facing;
  }
  u.sunVis.value += (target - u.sunVis.value) * Math.min(1, dt * 6);
}

// ---------------- MENU POSTER SCENE ----------------
// Masked operator in the foreground, a squad-mate behind him, a gunship circling, smoke and embers.
function setupMenuHero() {
  if (!SOLDIER) return;
  const hero = makeRealSoldier({
    tints: ["#5c6c80"], // blue-grey cancels the brown base texture → charcoal black-ops
    ar: true,
    gear: { headset: true, vest: true }, // bare face on the poster: the scanned head reads best unmasked
  });
  hero.group.position.set(3, 0, 70);
  // studio-style lighting: cool key from the camera side, warm fire-coloured rim from behind
  const key = new THREE.SpotLight(0xdfe6ff, 90, 14, 0.45, 0.6, 1.5);
  key.position.set(5.5, 3.2, 75);
  key.target.position.set(3, 1.2, 70);
  const rim = new THREE.PointLight(0xff8a40, 40, 8, 1.6);
  rim.position.set(1.2, 2.4, 67.5);
  G.scene.add(key, key.target, rim);
  hero.group.rotation.y = -0.45;
  G.scene.add(hero.group);
  const mate = makeRealSoldier({
    tints: ["#4a4c44"],
    ar: true,
    gear: { helmet: true, glasses: true, headset: true, vest: true },
  });
  mate.group.position.set(-1.5, 0, 61);
  mate.group.rotation.y = 0.4;
  G.scene.add(mate.group);
  const heli = makeHeliModel();
  heli.blur.material.opacity = 0.35;
  G.scene.add(heli.g);
  // gritty, desaturated poster grade
  gradePass.uniforms.sat.value = 0.72;
  gradePass.uniforms.contrast.value = 1.18;
  gradePass.uniforms.vig.value = 0.55;
  let t = 0,
    smokeT = 0;
  G.updaters.push((dt) => {
    t += dt;
    hero.mixer.update(dt);
    mate.mixer.update(dt);
    const a = t * 0.12;
    heli.g.position.set(-12 + Math.cos(a) * 40, 30 + Math.sin(t * 0.5) * 1.5, 10 + Math.sin(a) * 25);
    heli.g.rotation.set(0.12, -a, -0.15, "YXZ"); // nose down, banking into the turn
    heli.rotorG.rotation.y += dt * 30;
    heli.tailG.rotation.x += dt * 45;
    heli.blink.visible = t % 1.2 < 0.12;
    if ((smokeT -= dt) <= 0) {
      smokeT = 0.35;
      puff(new V3(R(-8, 10), R(0.2, 1.5), R(50, 66)), T.smoke, R(3, 6), R(5, 8), 0.3);
      puff(new V3(R(-4, 8), R(0.1, 1.0), R(56, 68)), T.fire, R(0.05, 0.1), 2.5, 1.2); // embers
    }
  });
  G.menuHero = hero;
}

// ---------------- RADAR ----------------
// Rotating minimap: allies always, enemies only when they fire, can see you, or the recon drone is up.
const RADAR_RANGE = 60;
let radarT = 0;
function updateRadar(dt) {
  if ((radarT -= dt) > 0) return;
  radarT = 0.08;
  const cv = $("radar"),
    x = cv.getContext("2d"),
    S = cv.width,
    c = S / 2,
    k = (c - 8) / RADAR_RANGE,
    cy = Math.cos(P.yaw),
    sy = Math.sin(P.yaw);
  // world offset -> radar pixels, player facing up
  const toR = (px, pz) => {
    const dx = px - P.pos.x,
      dz = pz - P.pos.z;
    return [c + (dx * cy - dz * sy) * k, c - (-dx * sy - dz * cy) * k];
  };
  const inside = (u, v) => (u - c) ** 2 + (v - c) ** 2 < (c - 6) ** 2;
  x.clearRect(0, 0, S, S);
  x.save();
  x.beginPath();
  x.arc(c, c, c - 2, 0, Math.PI * 2);
  x.clip();
  x.fillStyle = "rgba(10,14,12,.62)";
  x.fillRect(0, 0, S, S);
  // range rings and sweep
  x.strokeStyle = "rgba(140,200,150,.18)";
  for (const r of [0.33, 0.66]) {
    x.beginPath();
    x.arc(c, c, (c - 8) * r, 0, Math.PI * 2);
    x.stroke();
  }
  const sw = (performance.now() / 1000) * 2.2,
    grad = x.createConicGradient ? x.createConicGradient(sw, c, c) : null;
  if (grad) {
    grad.addColorStop(0, "rgba(120,220,140,.22)");
    grad.addColorStop(0.12, "rgba(120,220,140,0)");
    grad.addColorStop(1, "rgba(120,220,140,0)");
    x.fillStyle = grad;
    x.fillRect(0, 0, S, S);
  }
  const dot = (u, v, r, col) => {
    x.fillStyle = col;
    x.beginPath();
    x.arc(u, v, r, 0, Math.PI * 2);
    x.fill();
  };
  for (const v of G.vehicles) {
    if (!v.alive) continue;
    const [u, w] = toR(v.pos.x, v.pos.z);
    if (inside(u, w)) {
      x.fillStyle = "rgba(200,200,190,.7)";
      x.fillRect(u - 3, w - 3, 6, 6);
    }
  }
  for (const a of G.allies) {
    const [u, w] = toR(a.g.position.x, a.g.position.z);
    if (inside(u, w)) dot(u, w, 3.2, "#6fe08a");
  }
  const drone = G.droneT > 0;
  for (const e of G.enemies) {
    if (e.dead) continue;
    const seen = drone || (e.state === "alert" && e.canSee) || G.time - (e.lastShot || -9) < 2;
    if (!seen) continue;
    const [u, w] = toR(e.g.position.x, e.g.position.z);
    if (inside(u, w)) dot(u, w, e.boss ? 4.5 : 3.2, e.boss ? "#ff3a2a" : "#ff6a5a");
  }
  if (MP.active)
    for (const r of MP.remotes.values()) {
      if (r.dead || G.time - r.shotT > 2) continue;
      const [u, w] = toR(r.g.position.x, r.g.position.z);
      if (inside(u, w)) dot(u, w, 3.2, "#ff6a5a");
    }
  // objective: yellow diamond, pinned to the rim when out of range
  const t = objectiveTarget();
  if (t) {
    let [u, w] = toR(t.x, t.z);
    const d = Math.hypot(u - c, w - c),
      lim = c - 10;
    if (d > lim) {
      u = c + ((u - c) / d) * lim;
      w = c + ((w - c) / d) * lim;
    }
    x.fillStyle = "#e8b84a";
    x.beginPath();
    x.moveTo(u, w - 5);
    x.lineTo(u + 5, w);
    x.lineTo(u, w + 5);
    x.lineTo(u - 5, w);
    x.fill();
  }
  x.restore();
  // player arrow
  x.fillStyle = "#fff";
  x.beginPath();
  x.moveTo(c, c - 7);
  x.lineTo(c + 5, c + 5);
  x.lineTo(c, c + 2);
  x.lineTo(c - 5, c + 5);
  x.fill();
  x.strokeStyle = drone ? "rgba(255,110,90,.9)" : "rgba(200,190,160,.5)";
  x.lineWidth = 2;
  x.beginPath();
  x.arc(c, c, c - 2, 0, Math.PI * 2);
  x.stroke();
}

// ---------------- KILLSTREAKS ----------------
// 5 kills: RECON DRONE (key 4) reveals every hostile on radar for 25 s.
// 10 kills: ARTILLERY STRIKE (key 5) drops seven shells where you aim.
function addStreakKill() {
  G.streak = (G.streak || 0) + 1;
  if (G.streak === 5) {
    P.drone = true;
    notice("RECON DRONE READY — PRESS 4");
    SND.beep();
  }
  if (G.streak === 10) {
    P.arty = true;
    notice("ARTILLERY STRIKE READY — PRESS 5");
    SND.beep();
  }
}
function useDrone() {
  if (!P.drone || G.state !== "playing") return;
  P.drone = false;
  G.droneT = 25;
  notice("RECON DRONE ONLINE");
  radio([["NOOR", "Drone is up. I'm marking every hostile on your radar."]]);
}
function useArtillery() {
  if (!P.arty || G.state !== "playing") return;
  camera.updateMatrixWorld();
  camera.getWorldDirection(_d);
  ray.set(camera.position, _d);
  ray.far = 220;
  const h = ray.intersectObjects([G.solid, G.groundMesh], true)[0];
  if (!h) {
    notice("NO TARGET — AIM AT THE GROUND");
    return;
  }
  P.arty = false;
  const c = h.point.clone();
  notice("ARTILLERY INBOUND — GET CLEAR");
  radio([["NOOR", "Fire mission confirmed. Shells inbound — danger close!"]]);
  // marker smoke where the strike lands
  puff(c.clone().setY(0.5), T.smoke, 3, 4, 0.8);
  let t = 2.2,
    n = 0;
  G.updaters.push((dt) => {
    if (n >= 7 || G.state !== "playing") return;
    if ((t -= dt) > 0) return;
    t = R(0.35, 0.6);
    n++;
    const p = c.clone().add(new V3(R(-9, 9), 0, R(-9, 9)));
    p.y = groundAt(p.x, p.z, 50, 0.2);
    tone(1400, 300, 0.5, 0.06, "sine"); // incoming whistle
    setTimeout(() => G.state === "playing" && explode(p, true, true), 450);
  });
}

// ---------------- CAMPAIGN PROGRESS ----------------
// Best score and medal per mission, kept in this browser.
function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem("if_progress")) || {};
  } catch {
    return {};
  }
}
function saveProgress(idx, score, stars) {
  const pr = loadProgress(),
    old = pr[idx] || { score: 0, stars: 0 };
  pr[idx] = { score: Math.max(old.score, score), stars: Math.max(old.stars, stars) };
  try {
    localStorage.setItem("if_progress", JSON.stringify(pr));
  } catch {}
  return pr[idx];
}
function starText(n) {
  return "★".repeat(n) + "☆".repeat(3 - n);
}
// 1 star for finishing, +1 for 35% accuracy, +1 for 5 headshots (or a ghost run on stealth missions)
function missionStars(acc, ghost) {
  return 1 + (acc >= 35 ? 1 : 0) + (G.heads >= 5 || ghost ? 1 : 0);
}
function renderCards() {
  const pr = loadProgress();
  $("cards").innerHTML = MISSIONS.map(
    (m, i) =>
      (ACTS[i] ? `<div class="act">${ACTS[i]}</div>` : "") +
      `<div class="card" data-i="${i}"><b>${String(i + 1).padStart(2, "0")} · ${m.name}</b><small>${m.place} · ${m.clock}</small>` +
      (pr[i] ? `<em class="best">${starText(pr[i].stars)} · BEST ${pr[i].score}</em>` : "") +
      `</div>`,
  ).join("");
}

// ---------------- ADAPTIVE MUSIC ----------------
let musicT = 0;
function updateMusicIntensity(dt) {
  if (!MUSIC || (musicT -= dt) > 0) return;
  musicT = 0.5;
  let heat = 0;
  for (const e of G.enemies)
    if (!e.dead && e.state === "alert" && e.g.position.distanceTo(P.pos) < 90) heat += e.canSee ? 0.35 : 0.15;
  if (G.time - P.lastHit < 3) heat += 0.3;
  MUSIC.setMode(heat > 0.1 ? "combat" : "calm", 4);
  MUSIC.setIntensity(heat);
}

// ---------------- LOOP ----------------
const clock = new THREE.Clock();
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, clock.getDelta());
  WIND.value += dt;
  MIRROR_FRAME++;
  fpsTick();
  updateAudioFX(dt);
  if (G.flashPool)
    for (const l of G.flashPool) l.intensity = (l.userData.t = Math.max(0, l.userData.t - dt)) > 0 ? 260 : 0;
  if (MP.active) mpTick(dt);
  if (G.state === "playing") {
    perfWatch(dt);
    G.time += dt;
    G.dt = dt;
    if (P.vehicle) updateDriving(dt);
    else {
      updatePlayer(dt);
      updateWeapon(dt);
    }
    for (const v of G.vehicles) v.update(dt);
    if (P.vehicle) vehicleCamera();
    if (G.mission.sea) updateUnderwater();
    updateShells(dt);
    for (const e of G.enemies) e.update(dt);
    G.hostage && G.hostage.update(dt);
    updateGrenades(dt);
    for (const f of G.updaters) f(dt);
    for (const a of G.allies) a.update(dt);
    updateFX(dt);
    updateInteract(dt);
    checkObjective(dt);
    updateRadio(dt);
    G.nadeT -= dt;
    barkT -= dt;
    updateMusicIntensity(dt);
    updateRadar(dt);
    if (G.droneT > 0) G.droneT -= dt;
    if (G.state === "playing") updateHUD();
    G.torch.intensity = G.flashlight ? 120 : 0;
  } else if (G.state === "cutscene") {
    updateCutscene(dt);
    for (const f of G.updaters) f(dt);
    updateFX(dt);
  } else if (G.state === "menu") {
    G.time = (G.time || 0) + dt;
    if (window.__camOv) {
      camera.position.copy(__camOv.p); // test hook: close-up checks of faces/gear
      camera.lookAt(__camOv.t);
    } else if (G.menuHero) {
      // poster framing: operator on the right third, slow handheld drift
      const s = Math.sin(G.time * 0.25);
      camera.position.set(3.0 + s * 0.1, 1.5, 72.2);
      camera.lookAt(2.0 + s * 0.04, 1.4, 70.3);
      if (camera.fov !== 50) {
        camera.fov = 50;
        camera.updateProjectionMatrix();
      }
    } else {
      const a = G.time * 0.05;
      camera.position.set(Math.sin(a) * 70, 22, Math.cos(a) * 70);
      camera.lookAt(0, 4, 0);
    }
    for (const f of G.updaters) f(dt);
    updateFX(dt);
  } else if (G.state === "dead") {
    camera.position.y = Math.max(0.3, camera.position.y - dt * 2);
    camera.rotation.z = Math.min(1.2, camera.rotation.z + dt);
    updateFX(dt);
  }
  if (G.sun) {
    const c =
      G.state === "menu"
        ? _v2.set(0, 0, 0)
        : G.state === "cutscene"
          ? _v2.copy(camera.position).setY(0)
          : P.pos;
    G.sun.position.copy(c).addScaledVector(G.sunDir, 150);
    G.sun.target.position.copy(c);
  }
  if (G.scene) {
    worldPass.scene = aoPass.scene = dofPass.scene = G.scene;
    dofPass.enabled = (G.state === "cutscene" || (G.state === "menu" && !!G.menuHero)) && quality !== "LOW";
    if (dofPass.enabled) dofPass.uniforms.focus.value = G.state === "menu" ? 2.3 : G.csFocus || 20;
    vmPass.enabled = (G.state === "playing" || G.state === "paused") && !P.vehicle;
    gradePass.uniforms.time.value = performance.now() % 1000;
    updateSunFlare(dt);
    gradePass.uniforms.dmg.value = G.state === "playing" ? clamp((70 - P.hp) / 70, 0, 1) : 0;
    if (quality === "LOW" && !dofPass.enabled) {
      // old PCs and phones: draw straight to the screen and skip the whole post-processing chain
      renderer.render(G.scene, camera);
      if (vmPass.enabled) {
        renderer.autoClear = false;
        renderer.clearDepth();
        renderer.render(vmScene, camera);
        renderer.autoClear = true;
      }
    } else composer.render(dt);
  }
}

const PBR = {},
  HDR = {};
THREE.DefaultLoadingManager.onProgress = (url, done, total) => {
  const pct = Math.round((done / total) * 100);
  $("lfill").style.width = pct + "%";
  $("lmsg").textContent = `LOADING ASSETS · ${pct}%`;
};
// ======================= ONLINE MULTIPLAYER (Supabase auth + realtime) =======================
// Accounts are Supabase email/password users (callsign + career stats live in user_metadata);
// rooms are realtime channels: presence = who is in, broadcast = positions, shots, hits, kills.
// The anon key is public by design — Supabase protects data with row-level security, and we store none.
const SB_URL = "https://nleidnbngegakqprtqdq.supabase.co",
  SB_KEY = "sb_publishable_6jB9iCRnYbeVMDchwHxZQQ_XjCqzVOs";
const MP_KILLS = 20,
  MP_MAX = 8,
  MP_MAPS = [0, 1, 2, 3, 4, 5, 6, 7]; // land maps only — the sea maps need vehicles
// invite links look like th-cod.vercel.app/?room=KZU5 — log in and you land straight in that room
let INVITE =
  (new URLSearchParams(location.search).get("room") || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4) || null;
const inviteURL = () => `${location.origin}${location.pathname}?room=${MP.code}`;
const MP = { active: false, remotes: new Map(), k: 0, d: 0, sendT: 0, lastBy: null, lastByT: 0, map: 0 };
let SB = null;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cleanName = (s) =>
  String(s || "")
    .replace(/[^\w .-]/g, "")
    .trim()
    .slice(0, 16) || "SOLDIER";
async function getSB() {
  if (SB) return SB;
  if (!SB_URL || !SB_KEY) throw new Error("Multiplayer server is not configured yet.");
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.57.4/+esm");
  SB = createClient(SB_URL, SB_KEY, { realtime: { params: { eventsPerSecond: 40 } } });
  return SB;
}
const mpMsg = (t, bad) => {
  $("mpMsg").textContent = t;
  $("mpMsg").style.color = bad ? "var(--bad)" : "var(--dim)";
};

// ---- account screen ----
async function openMP() {
  initAudio();
  show("mp");
  $("mpAuth").classList.add("hidden");
  $("mpLobby").classList.add("hidden");
  mpMsg("Connecting…");
  try {
    const sb = await getSB();
    const {
      data: { session },
    } = await sb.auth.getSession();
    session ? enterLobby(session.user) : showAuth();
  } catch (e) {
    mpMsg(e.message, true);
  }
}
function showAuth() {
  $("mpAuth").classList.remove("hidden");
  $("mpLobby").classList.add("hidden");
  mpMsg("Log in, or create a new account (one per player).");
}
async function mpAuth(signup) {
  const email = $("mpEmail").value.trim(),
    pass = $("mpPass").value,
    name = cleanName($("mpName").value);
  if (!email || pass.length < 6) return mpMsg("Enter an email and a password of 6+ characters.", true);
  mpMsg(signup ? "Creating account…" : "Logging in…");
  const btns = [$("mpLogin"), $("mpSignup")];
  btns.forEach((b) => (b.disabled = true)); // one request at a time — a double click trips Supabase's rate limit
  try {
    const sb = await getSB();
    const r = signup
      ? await sb.auth.signUp({
          email,
          password: pass,
          options: { data: { callsign: name, kills: 0, deaths: 0, matches: 0, wins: 0 } },
        })
      : await sb.auth.signInWithPassword({ email, password: pass });
    if (r.error) return mpMsg(friendlyAuth(r.error.message), true);
    if (!r.data.session)
      return mpMsg("Account created — open the confirmation link in your email, then press LOG IN.");
    enterLobby(r.data.user);
  } catch (e) {
    mpMsg(e.message, true);
  } finally {
    btns.forEach((b) => (b.disabled = false));
  }
}
const friendlyAuth = (m) =>
  /not confirmed/i.test(m)
    ? "Email not confirmed yet — open the link Supabase emailed you, then press LOG IN."
    : /security purposes|rate limit/i.test(m)
      ? "Too many tries — wait a minute, then press LOG IN (your account may already exist)."
      : /already registered/i.test(m)
        ? "This email already has an account — press LOG IN instead."
        : /invalid login/i.test(m)
          ? "Wrong email or password."
          : m;

// ---- lobby: live room list (presence on one shared channel) ----
function enterLobby(user) {
  MP.user = user;
  MP.name = cleanName(user.user_metadata?.callsign || user.email.split("@")[0]);
  const m = user.user_metadata || {};
  $("mpAuth").classList.add("hidden");
  $("mpLobby").classList.remove("hidden");
  $("mpWho").textContent = MP.name;
  $("mpStats").textContent =
    `KILLS ${m.kills || 0} · DEATHS ${m.deaths || 0} · K/D ${((m.kills || 0) / Math.max(1, m.deaths || 0)).toFixed(2)} · MATCHES ${m.matches || 0} · WINS ${m.wins || 0}`;
  mpMsg(INVITE ? `Joining room ${INVITE}…` : "Pick a map and create a room, or join one below.");
  if (INVITE)
    setTimeout(() => {
      if (!INVITE || MP.active) return;
      mpMsg(`Room ${INVITE} isn't open any more — ask for a new invite, or create a room.`, true);
      INVITE = null;
      history.replaceState(null, "", location.pathname);
    }, 6000);
  $("mpMaps").innerHTML = MP_MAPS.map(
    (i) => `<button class="${i === MP.map ? "on" : ""}" data-m="${i}">${esc(MISSIONS[i].name)}</button>`,
  ).join("");
  if (MP.lobby) return mpTrackLobby(null);
  MP.lobby = SB.channel("lobby", { config: { presence: { key: user.id } } });
  MP.lobby
    .on("presence", { event: "sync" }, renderRooms)
    .subscribe((s) => s === "SUBSCRIBED" && mpTrackLobby(null));
}
const mpTrackLobby = (room) => MP.lobby && MP.lobby.track({ name: MP.name, room, map: room ? MP.map : null });
function renderRooms() {
  if (!MP.lobby) return;
  const rooms = {};
  for (const list of Object.values(MP.lobby.presenceState()))
    for (const p of list)
      if (p.room) ((rooms[p.room] ||= { map: p.map, n: 0, names: [] }).n++, rooms[p.room].names.push(p.name));
  if (INVITE && !MP.active && rooms[INVITE] && rooms[INVITE].n < MP_MAX) {
    const code = INVITE;
    INVITE = null;
    history.replaceState(null, "", location.pathname);
    return mpStart(code, +rooms[code].map);
  }
  const rows = Object.entries(rooms);
  $("mpRooms").innerHTML = rows.length
    ? rows
        .map(
          ([code, r]) =>
            `<div class="room"><b>${esc(code)}</b><span>${esc(MISSIONS[r.map]?.name || "?")} · ${r.n}/${MP_MAX} · ${esc(r.names.join(", "))}</span>` +
            (r.n < MP_MAX
              ? `<button class="btn" data-join="${esc(code)}" data-map="${+r.map}">JOIN</button>`
              : "<i>FULL</i>") +
            "</div>",
        )
        .join("")
    : '<div class="room"><span>No open rooms yet — create one and tell your friends the code.</span></div>';
}
async function mpLogout() {
  if (MP.lobby) await MP.lobby.unsubscribe();
  MP.lobby = null;
  await SB.auth.signOut();
  showAuth();
}

// ---- match ----
function mpStart(code, map) {
  if (!MP_MAPS.includes(map)) return;
  MP.code = code;
  MP.map = map;
  initAudio();
  G.missionIdx = map;
  loadMission(map);
  const M = G.mission;
  // strip the campaign out of the map: no AI, allies, vehicles or objectives — enemy posts become spawn points
  MP.spawns = G.enemies.map((e) => e.g.position.clone());
  for (const e of G.enemies) G.scene.remove(e.g);
  for (const a of G.allies) G.scene.remove(a.g);
  for (const v of G.vehicles) G.scene.remove(v.g);
  if (G.hostage) G.scene.remove(G.hostage.h.group);
  Object.assign(G, { enemies: [], allies: [], vehicles: [], hostage: null, mp: true, mpDeadT: 0 });
  for (let i = 0; MP.spawns.length < 6 && i < 8; i++) {
    const a = (i / 8) * Math.PI * 2,
      x = M.start[0] + Math.cos(a) * 16,
      z = M.start[1] + Math.sin(a) * 16;
    MP.spawns.push(new V3(x, groundAt(x, z, 20, 0.4), z));
  }
  Object.assign(MP, { active: true, k: 0, d: 0, sendT: 0, lastBy: null, started: performance.now() });
  MP.room = SB.channel("room:" + code, {
    config: { broadcast: { self: false }, presence: { key: MP.user.id } },
  });
  MP.room
    .on("broadcast", { event: "st" }, ({ payload }) => mpState(payload))
    .on("broadcast", { event: "sh" }, ({ payload }) => mpShotFx(payload))
    .on("broadcast", { event: "hit" }, ({ payload }) => mpHit(payload))
    .on("broadcast", { event: "kill" }, ({ payload }) => mpKillFeed(payload))
    .on("broadcast", { event: "boom" }, ({ payload }) => {
      MP.lastBy = payload.id; // their grenade or artillery: our own explode() does the damage on our side
      MP.lastByT = performance.now();
      MP.lastHead = false;
      explode(new V3(payload.x, payload.y, payload.z), true, false);
    })
    .on("broadcast", { event: "end" }, ({ payload }) => mpEnd(payload.name))
    .on("presence", { event: "leave" }, ({ key }) => mpDrop(key))
    .subscribe((s) => s === "SUBSCRIBED" && MP.room.track({ name: MP.name }));
  mpTrackLobby(code);
  G.state = "playing";
  MUSIC && MUSIC.setMode("calm", 3);
  show(null);
  camera.fov = 75;
  camera.updateProjectionMatrix();
  G.objectives = [
    { type: "mp", text: `FREE-FOR-ALL · ROOM ${code} · FIRST TO ${MP_KILLS} KILLS (TAB = SCORES)` },
  ];
  startObjective(0);
  startAmbience();
  $("mName").textContent = `ONLINE · ${M.name}`;
  $("nv").classList.toggle("hidden", M.time !== "night");
  $("kfeed").innerHTML = "";
  $("copyInvite").classList.remove("hidden");
  $("copyInvite").textContent = "COPY INVITE LINK";
  $("restart").classList.add("hidden"); // restart would load the campaign mid-match
  navigator.clipboard?.writeText(inviteURL()).then(
    () => notice(`ROOM ${code} — INVITE LINK COPIED, SEND IT TO YOUR FRIENDS`),
    () => notice(`ROOM ${code} — ESC → COPY INVITE LINK`),
  );
  mpRespawn();
  lock();
}
const mpSend = (event, payload) =>
  MP.room && MP.room.send({ type: "broadcast", event, payload: { ...payload, id: MP.user.id } });
function mpRespawn() {
  // spawn at the post farthest from everyone else
  let best = MP.spawns[0],
    bd = -1;
  for (const s of MP.spawns) {
    let d = 1e9;
    for (const r of MP.remotes.values()) if (!r.dead) d = Math.min(d, s.distanceTo(r.g.position));
    d += Math.random() * 8;
    if (d > bd) ((bd = d), (best = s));
  }
  P.pos.copy(best);
  P.vel.set(0, 0, 0);
  P.yaw = Math.random() * Math.PI * 2;
  P.pitch = 0;
  P.hp = 100;
  P.lastHit = -10;
  P.grenades = 2;
  P.reloading = 0;
  for (const [k, w] of Object.entries(WEAP)) P.ammo[k] = { mag: w.mag, res: w.res };
  camera.rotation.z = 0;
  G.mpDeadT = 0;
  $("mpDead").classList.add("hidden");
  if (G.state === "mpdead") G.state = "playing";
}
// called from damagePlayer when hp hits zero in an online match
function mpDie() {
  const by = MP.lastBy && performance.now() - MP.lastByT < 6000 ? MP.lastBy : null;
  MP.d++;
  G.state = "mpdead";
  G.mpDeadT = 4;
  mpSend("kill", { by, victim: MP.user.id, head: !!MP.lastHead });
  mpKillFeed({ by, victim: MP.user.id, head: !!MP.lastHead, local: true });
  $("mpDead").classList.remove("hidden");
  $("mpDeadBy").textContent = by ? `KILLED BY ${MP.remotes.get(by)?.name || "ENEMY"}` : "YOU DIED";
  SND.hurt();
}
function mpHit(p) {
  if (p.to !== MP.user.id || G.state !== "playing") return;
  const r = MP.remotes.get(p.id);
  MP.lastBy = p.id;
  MP.lastByT = performance.now();
  MP.lastHead = !!p.head;
  damagePlayer(clamp(+p.dmg || 0, 0, 150), r ? r.g.position.clone().setY(1.4) : P.pos); // never trust the sender's number blindly
}
function mpKillFeed(p) {
  const nm = (id) => (id === MP.user.id ? MP.name : MP.remotes.get(id)?.name || "?");
  if (p.by === MP.user.id && p.victim !== MP.user.id) {
    MP.k++;
    G.kills++;
    G.score += 100;
    hitmarker(true, p.head);
    notice(`ELIMINATED ${nm(p.victim)} · ${MP.k}/${MP_KILLS}`);
    if (MP.k >= MP_KILLS) {
      mpSend("end", { name: MP.name });
      mpEnd(MP.name);
    }
  }
  const el = document.createElement("div");
  el.innerHTML = p.by
    ? `<b>${esc(nm(p.by))}</b> ${p.head ? "⌖" : "✦"} ${esc(nm(p.victim))}`
    : `${esc(nm(p.victim))} died`;
  if (p.by === MP.user.id || p.victim === MP.user.id) el.className = "me";
  $("kfeed").prepend(el);
  setTimeout(() => el.remove(), 6000);
}
function mpShotFx(p) {
  const r = MP.remotes.get(p.id);
  if (!r) return;
  const a = r.h.muzzle.getWorldPosition(new V3()),
    b = new V3(p.tx, p.ty, p.tz);
  tracer(a, b);
  muzzleLight(a);
  SND.rifle(a.distanceTo(P.pos), a);
  r.shotT = G.time;
}
function mpState(s) {
  if (!MP.active) return;
  let r = MP.remotes.get(s.id);
  if (!r) {
    if (MP.remotes.size >= MP_MAX - 1) return;
    r = new RemotePlayer(s.id, cleanName(s.n));
    MP.remotes.set(s.id, r);
    notice(`${r.name} JOINED`);
  }
  r.apply(s);
}
function mpDrop(id) {
  const r = MP.remotes.get(id);
  if (!r) return;
  G.scene && G.scene.remove(r.g);
  MP.remotes.delete(id);
  notice(`${r.name} LEFT`);
}
class RemotePlayer {
  constructor(id, name) {
    this.id = id;
    this.name = name;
    this.real = !!SOLDIER;
    this.h = this.real
      ? makeRealSoldier({ tints: ["#9aa6b8"], gear: { vest: true, headset: true }, ar: true })
      : makeHuman({ uniform: "#5a6470", pants: "#3a4048", skin: SKINS[0], helmet: true, rifle: true });
    this.g = this.h.group;
    this.g.traverse((m) => m.isMesh && (m.userData.enemy = this)); // lets fire()/hitEnemy() hit us unchanged
    const tag = makeTag(name, "#ffb35a");
    tag.position.y = 2.15;
    this.g.add(tag);
    Object.assign(this, {
      to: new V3(),
      yaw: 0,
      mv: 0,
      dead: false,
      k: 0,
      d: 0,
      seen: 0,
      shotT: -9,
      walk: 0,
    });
    G.scene.add(this.g);
  }
  apply(s) {
    this.to.set(+s.x || 0, +s.y || 0, +s.z || 0);
    this.yaw = +s.yaw || 0;
    this.mv = +s.mv || 0;
    this.k = s.k | 0;
    this.d = s.d | 0;
    this.seen = performance.now();
    if (this.dead !== !!s.dead) {
      this.dead = !!s.dead;
      this.g.visible = !this.dead;
      if (!this.dead) this.g.position.copy(this.to); // respawned: snap, don't slide across the map
    }
  }
  update(dt) {
    const p = this.g.position;
    p.lerp(this.to, Math.min(1, dt * 12));
    this.g.rotation.y += angDiff(this.yaw + Math.PI, this.g.rotation.y) * Math.min(1, dt * 12);
    if (!this.real) {
      this.walk += dt * this.mv * 2.8;
      walkAnim(this.h, this.walk, this.mv > 0.3 ? 1 : 0);
      return;
    }
    const h = this.h,
      want = this.mv > 4 ? "Run" : this.mv > 0.3 ? "Walk" : "Idle";
    if (want !== h.cur) {
      const a = h.acts[want];
      a.enabled = true;
      a.setEffectiveTimeScale(1);
      a.setEffectiveWeight(1);
      a.time = 0;
      a.play();
      h.acts[h.cur].crossFadeTo(a, 0.25, true);
      h.cur = want;
    }
    h.mixer.update(dt);
  }
  damage(d, head, point) {
    if (this.dead) return;
    puff(point, T.blood, 0.35, 0.3);
    mpSend("hit", { to: this.id, dmg: Math.round(d), head: !!head });
  }
  alert() {}
}
// runs every frame while online, whatever the local state (dead players still see the match)
function mpTick(dt) {
  for (const r of MP.remotes.values()) {
    r.update(dt);
    if (performance.now() - r.seen > 8000) mpDrop(r.id);
  }
  if (G.state === "mpdead") {
    G.time += dt;
    camera.position.y = Math.max(P.pos.y + 0.3, camera.position.y - dt * 2);
    camera.rotation.z = Math.min(1.2, camera.rotation.z + dt);
    updateFX(dt);
    $("mpDeadT").textContent = `RESPAWN IN ${Math.ceil(G.mpDeadT)}`;
    if ((G.mpDeadT -= dt) <= 0) mpRespawn();
  }
  if ((MP.sendT -= dt) <= 0 && G.state !== "done") {
    MP.sendT = 0.1; // 10 Hz keeps a full 8-player room inside Supabase's free realtime quota
    const v = MP.lastPos ? Math.hypot(P.pos.x - MP.lastPos.x, P.pos.z - MP.lastPos.z) / 0.1 : 0;
    MP.lastPos = P.pos.clone();
    mpSend("st", {
      n: MP.name,
      x: +P.pos.x.toFixed(2),
      y: +P.pos.y.toFixed(2),
      z: +P.pos.z.toFixed(2),
      yaw: +P.yaw.toFixed(3),
      mv: +v.toFixed(1),
      dead: G.state === "mpdead",
      k: MP.k,
      d: MP.d,
    });
  }
  $("sboard").classList.toggle("hidden", !keys.Tab && G.state !== "done");
  if (keys.Tab || G.state === "done") renderScores();
}
function renderScores() {
  const rows = [{ name: MP.name, k: MP.k, d: MP.d, me: true }, ...MP.remotes.values()].sort(
    (a, b) => b.k - a.k,
  );
  $("sboard").innerHTML =
    `<h3>ROOM ${esc(MP.code)} · ${esc(G.mission.name)}</h3><table><tr><th>PLAYER</th><th>K</th><th>D</th></tr>` +
    rows
      .map(
        (r) => `<tr class="${r.me ? "me" : ""}"><td>${esc(r.name)}</td><td>${r.k}</td><td>${r.d}</td></tr>`,
      )
      .join("") +
    "</table>";
}
async function mpSaveStats(won) {
  try {
    const m = MP.user.user_metadata || {};
    const data = {
      kills: (m.kills || 0) + MP.k,
      deaths: (m.deaths || 0) + MP.d,
      matches: (m.matches || 0) + 1,
      wins: (m.wins || 0) + (won ? 1 : 0),
    };
    const r = await SB.auth.updateUser({ data });
    if (r.data?.user) MP.user = r.data.user;
  } catch {}
}
function mpEnd(winner) {
  if (G.state === "done") return;
  const won = winner === MP.name;
  G.state = "done";
  document.exitPointerLock();
  MUSIC && (MUSIC.sting(won), MUSIC.setMode(won ? "victory" : "defeat", 1));
  mpSaveStats(won);
  MP.saved = true;
  $("mpDead").classList.add("hidden");
  setTimeout(() => {
    $("eMeta").textContent = `ONLINE · ROOM ${MP.code} · ${G.mission.name}`;
    $("eTitle").textContent = won ? "VICTORY" : "MATCH OVER";
    $("eTitle").style.color = won ? "var(--ok)" : "var(--bad)";
    $("eStory").innerHTML = `<p class="story">${esc(winner)} reached ${MP_KILLS} kills.</p>`;
    renderScores();
    $("eStats").innerHTML = $("sboard").innerHTML;
    $("eNext").style.display = $("eRetry").style.display = "none";
    show("end");
  }, 1500);
}
function mpLeave() {
  if (!MP.saved && MP.k + MP.d > 0) mpSaveStats(false);
  MP.saved = false;
  MP.active = false;
  G.mp = false;
  if (MP.room) MP.room.unsubscribe();
  MP.room = null;
  for (const id of [...MP.remotes.keys()]) mpDrop(id);
  mpTrackLobby(null);
  $("mpDead").classList.add("hidden");
  $("sboard").classList.add("hidden");
  $("copyInvite").classList.add("hidden");
  $("restart").classList.remove("hidden");
  $("eNext").style.display = $("eRetry").style.display = "";
}
$("openMP").onclick = openMP;
$("copyInvite").onclick = () =>
  navigator.clipboard?.writeText(inviteURL()).then(
    () => ($("copyInvite").textContent = "LINK COPIED ✓"),
    () => prompt("Copy this invite link:", inviteURL()),
  );
$("mpBack").onclick = () => show("menu");

// ---- reviews (Supabase table "reviews", see supabase/reviews.sql) ----
const REV = { stars: 5, user: null };
const revMsg = (t, bad) => {
  $("revMsg").textContent = t;
  $("revMsg").style.color = bad ? "var(--bad)" : "var(--dim)";
};
const starStr = (n) => "★".repeat(n) + "☆".repeat(5 - n);
function revSetStars(n) {
  REV.stars = n;
  $("revStars")
    .querySelectorAll("button")
    .forEach((b, i) => b.classList.toggle("on", i < n));
}
for (let i = 1; i <= 5; i++) {
  const b = document.createElement("button");
  b.textContent = "★";
  b.setAttribute("aria-label", i + " stars");
  b.onclick = () => revSetStars(i);
  $("revStars").appendChild(b);
}
revSetStars(5);
async function openRev() {
  initAudio();
  show("rev");
  $("revForm").classList.add("hidden");
  $("revLoginRow").classList.add("hidden");
  revMsg("Loading reviews…");
  try {
    const sb = await getSB();
    const {
      data: { session },
    } = await sb.auth.getSession();
    REV.user = session?.user || null;
    $("revForm").classList.toggle("hidden", !REV.user);
    $("revLoginRow").classList.toggle("hidden", !!REV.user);
    const { data, error } = await sb
      .from("reviews")
      .select("user_id,callsign,rating,body,created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    renderReviews(data);
    revMsg(REV.user ? "Rate the game — you can update your review any time." : "");
  } catch (e) {
    revMsg(/reviews/.test(e.message || "") ? "Reviews are not set up on the server yet." : e.message, true);
  }
}
function renderReviews(list) {
  const box = $("revList");
  box.textContent = "";
  const avg = list.length ? list.reduce((a, r) => a + r.rating, 0) / list.length : 0;
  $("revAvg").textContent = list.length
    ? `${starStr(Math.round(avg))}  ${avg.toFixed(1)} / 5 · ${list.length} REVIEW${list.length > 1 ? "S" : ""}`
    : "NO REVIEWS YET — BE THE FIRST";
  for (const r of list) {
    // textContent only: review text comes from other players
    const d = document.createElement("div"),
      b = document.createElement("b"),
      st = document.createElement("span"),
      p = document.createElement("p");
    d.className = "rv";
    b.textContent = r.callsign;
    st.textContent = starStr(r.rating);
    p.textContent = r.body;
    d.append(b, st, p);
    box.appendChild(d);
    if (REV.user && r.user_id === REV.user.id) (revSetStars(r.rating), ($("revText").value = r.body));
  }
}
async function sendRev() {
  if (!REV.user) return;
  const btn = $("revSend");
  btn.disabled = true;
  revMsg("Posting…");
  try {
    const sb = await getSB();
    const { error } = await sb.from("reviews").upsert({
      user_id: REV.user.id,
      callsign: cleanName(REV.user.user_metadata?.callsign || REV.user.email.split("@")[0]),
      rating: REV.stars,
      body: $("revText").value.trim().slice(0, 300),
    });
    if (error) throw error;
    await openRev();
    revMsg("Thanks — your review is posted ✓");
  } catch (e) {
    revMsg(e.message, true);
  } finally {
    btn.disabled = false;
  }
}
$("openRev").onclick = openRev;
$("revSend").onclick = sendRev;
$("revLogin").onclick = openMP;
$("revBack").onclick = () => show("menu");
$("mpLogin").onclick = () => mpAuth(false);
$("mpSignup").onclick = () => mpAuth(true);
$("mpOut").onclick = mpLogout;
$("mpMaps").onclick = (e) => {
  const b = e.target.closest("[data-m]");
  if (!b) return;
  MP.map = +b.dataset.m;
  $("mpMaps")
    .querySelectorAll("button")
    .forEach((o) => (o.className = o === b ? "on" : ""));
};
$("mpCreate").onclick = () =>
  mpStart(
    Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[(Math.random() * 32) | 0]).join(""),
    MP.map,
  );
$("mpRooms").onclick = (e) => {
  const b = e.target.closest("[data-join]");
  if (b) mpStart(b.dataset.join, +b.dataset.map);
};
$("mpJoin").onclick = () => {
  const code = $("mpCode").value.trim().toUpperCase();
  const list = MP.lobby ? Object.values(MP.lobby.presenceState()).flat() : [];
  const host = list.find((p) => p.room === code);
  host ? mpStart(code, +host.map) : mpMsg("No room with that code is open right now.", true);
};
addEventListener("keydown", (e) => {
  if (e.code === "Tab" && MP.active) e.preventDefault();
});

// Android app back button (android/MainActivity.java): true = handled in the game, false = let the app close
window.ifBack = () => {
  if (G.state === "playing") {
    G.state = "paused";
    show("pause");
    for (const c in keys) keys[c] = false;
    mouse.left = mouse.right = false;
    return true;
  }
  if (G.state === "cutscene") return (endCutscene(), true);
  if (G.state === "paused") return (lock(), true);
  if (G.state === "mpdead") return true;
  const open = ["brief", "dossier", "intelArch", "mp", "end"].find(
    (id) => !$(id).classList.contains("hidden"),
  );
  if (!open) return false;
  open === "end" || open === "brief" ? toMenu() : show("menu");
  return true;
};
// ======================= TOUCH CONTROLS (phones, tablets, the Android app) =======================
// Left thumb: floating joystick (push far forward = sprint). Right thumb: drag anywhere to look;
// the FIRE button also steers while held, like most mobile shooters. Buttons replay the keyboard
// keys, so every keyboard action (vehicles, interact, grenades…) works unchanged.
// some Android WebViews report a "fine" pointer even on a touchscreen, so the user agent counts too
const TOUCH =
  matchMedia("(pointer: coarse)").matches ||
  (navigator.maxTouchPoints > 0 && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent));
if (TOUCH) (document.body.classList.add("touch"), ($("skip").textContent = "TAP · SKIP ▸"));
if (/; wv\)/.test(navigator.userAgent)) $("getApk").remove(); // already inside the Android app
const TP = new Map(); // pointerId -> { kind: "stick" | "look" | "btn", x, y, ox, oy, key }
const tKey = (code, down) => dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code }));
function setStick(dx, dy) {
  const r = 55,
    x = clamp(dx / r, -1.6, 1.6),
    y = clamp(dy / r, -1.6, 1.6);
  keys.KeyW = y < -0.3;
  keys.KeyS = y > 0.3;
  keys.KeyA = x < -0.3;
  keys.KeyD = x > 0.3;
  keys.ShiftLeft = y < -1.25; // thumb pushed past the ring = sprint
  const k = $("tKnob"),
    l = Math.min(1, Math.hypot(x, y)) * r,
    a = Math.atan2(y, x);
  k.style.transform = `translate(${Math.cos(a) * l}px, ${Math.sin(a) * l}px)`;
}
function tLook(p, e) {
  const s = (0.0055 * camera.fov) / 75;
  P.yaw -= (e.clientX - p.x) * s;
  P.pitch = clamp(P.pitch - (e.clientY - p.y) * s, -1.45, 1.45);
  p.x = e.clientX;
  p.y = e.clientY;
}
if (TOUCH) {
  const pad = $("touch");
  pad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    initAudio();
    if (G.state !== "playing") return;
    const b = e.target.closest("[data-k]"),
      p = { x: e.clientX, y: e.clientY };
    pad.setPointerCapture(e.pointerId);
    if (b) {
      const k = b.dataset.k;
      p.kind = "btn";
      p.key = k;
      b.classList.add("on");
      p.el = b;
      if (k === "fire") mouse.left = true;
      else if (k === "aim") mouse.right = !mouse.right;
      else if (k === "crouch") keys.KeyC = !keys.KeyC;
      else if (k === "swap") switchWeapon(ORDER()[(ORDER().indexOf(P.cur) + 1) % 3]);
      else if (k === "pause") {
        G.state = "paused";
        show("pause");
        for (const c in keys) keys[c] = false;
        mouse.left = mouse.right = false;
      } else tKey(k, true);
    } else if (e.clientX < innerWidth * 0.4) {
      p.kind = "stick";
      p.ox = e.clientX;
      p.oy = e.clientY;
      const s = $("tStick");
      s.style.left = e.clientX - 60 + "px";
      s.style.top = e.clientY - 60 + "px";
      s.classList.add("on");
    } else p.kind = "look";
    TP.set(e.pointerId, p);
  });
  pad.addEventListener("pointermove", (e) => {
    const p = TP.get(e.pointerId);
    if (!p || G.state !== "playing") return;
    if (p.kind === "stick") setStick(e.clientX - p.ox, e.clientY - p.oy);
    else if (p.kind === "look" || p.key === "fire") tLook(p, e);
  });
  const up = (e) => {
    const p = TP.get(e.pointerId);
    if (!p) return;
    TP.delete(e.pointerId);
    if (p.kind === "stick") {
      setStick(0, 0);
      $("tStick").classList.remove("on");
      $("tStick").style.left = $("tStick").style.top = "";
    } else if (p.kind === "btn") {
      p.el.classList.remove("on");
      if (p.key === "fire") mouse.left = false;
      else if (!["aim", "crouch", "swap", "pause"].includes(p.key)) tKey(p.key, false);
    }
  };
  pad.addEventListener("pointerup", up);
  pad.addEventListener("pointercancel", up);
  addEventListener("pointerdown", () => G.state === "cutscene" && endCutscene()); // tap to skip cutscenes
  // phone browsers: go fullscreen + landscape on the first tap (the Android app already is)
  addEventListener(
    "pointerdown",
    () => {
      const d = document.documentElement;
      if (!document.fullscreenElement && d.requestFullscreen)
        d.requestFullscreen()
          .then(() => screen.orientation?.lock?.("landscape"))
          .catch(() => {});
    },
    { once: true },
  );
}

await (async () => {
  // LOW (phones, old PCs) loads 1K textures and skips the HDR skies: ~4 MB instead of ~42 MB, and no
  // float-texture/PMREM work at startup — that load was what froze weak machines on the loading screen
  const lite = quality === "LOW",
    texDir = lite ? "assets/tex/lo/" : "assets/tex/";
  const tl = new THREE.TextureLoader(),
    rl = new RGBELoader().setDataType(THREE.FloatType);
  await Promise.all(
    ["sand", "dirt", "concrete", "plaster", "wall", "metal", "paint", "wood", "asphalt"].map(async (k) => {
      try {
        const [d, n, r] = await Promise.all(
          ["diff", "nor", "rough"].map((m) => tl.loadAsync(`${texDir}${k}_${m}.jpg`)),
        );
        for (const t of [d, n, r]) {
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.anisotropy = lite ? 2 : renderer.capabilities.getMaxAnisotropy();
        }
        d.colorSpace = THREE.SRGBColorSpace;
        d.userData.nor = n;
        d.userData.rough = r;
        PBR[k] = d;
      } catch (e) {
        console.warn("PBR texture missing:", k);
      }
    }),
  );
  await Promise.all(
    (lite ? [] : ["noon", "dawn", "dusk"]).map(async (k) => {
      try {
        const t = await rl.loadAsync(`assets/hdri/${k}.hdr`);
        t.mapping = THREE.EquirectangularReflectionMapping;
        // fog colour = average sky radiance just above the horizon, so terrain fades into the real sky
        const { data, width, height } = t.image,
          fog = new THREE.Color(0, 0, 0);
        let n = 0;
        // cap the sun's radiance: raw values overflow half-float render targets in bloom and turn the frame black
        for (let i = 0; i < data.length; i++) if (i % 4 !== 3) data[i] = Math.min(data[i], 48);
        t.needsUpdate = true;
        for (let y = Math.floor(height * 0.44); y < height * 0.49; y++)
          for (let x = 0; x < width; x += 4) {
            const i = (y * width + x) * 4;
            fog.r += Math.min(data[i], 3);
            fog.g += Math.min(data[i + 1], 3);
            fog.b += Math.min(data[i + 2], 3);
            n++;
          }
        fog.multiplyScalar(1 / n);
        HDR[k] = { bg: t, env: pmrem.fromEquirectangular(t).texture, fog };
      } catch (e) {
        console.warn("HDRI missing:", k);
      }
    }),
  );
})();
if (quality !== "LOW")
  FACE = await loadFace(new THREE.TextureLoader()).catch((e) => (console.warn("face", e), null));
SOLDIER = await new GLTFLoader().loadAsync("assets/soldier.glb").catch((e) => {
  console.warn("Soldier model failed to load, using fallback", e);
  return null;
});
// clips key every bone's scale; drop the head's so addFace() can keep the original head collapsed
if (SOLDIER && FACE)
  for (const c of SOLDIER.animations) c.tracks = c.tracks.filter((t) => !/Head\.scale$/.test(t.name));
makeTextures();
buildViewmodels();
setupComposer();
loadMission(0, true);
G.state = "menu";
G.time = 0;
show("menu");
$("lmsg").textContent = "READY";
$("loader").classList.add("done");
if (INVITE) openMP();
loop();
window.__G = G;
window.__P = P;
// test hooks (headless checks)

window.__dbg = {
  FX,
  MIRRORS,
  decals,
  music: () => MUSIC && MUSIC.mode,
  startObjective,
  explode,
  V3,
  houses: () => G.houses,
  FACE: () => FACE,
  camera,
  renderer,
  MP,
  useSB: (c) => (SB = c), // tests swap in a fake realtime client
};
