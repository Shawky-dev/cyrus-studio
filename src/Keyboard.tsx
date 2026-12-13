import { useEffect, useRef } from "react";
import KEYS from "./keys.json"; // [label, x, y, w] per key, from k681-studio's k681-profile.json (MIT)

export type RGB = [number, number, number];
type State = { energy: Float32Array; rings: { x: number; y: number; r: number }[]; last: number };

const PAD = 5, H = 26;
const keys = (KEYS as [string, number, number, number][]).map(([label, x, y, w]) => ({
  label, x: x - PAD, y: y - PAD, w: w + PAD * 2,
  nx: (x + w / 2 - 18) / 620, ny: (y + H / 2 - 17) / 245,
}));
const LEGEND: Record<string, string> = {
  LShift: "Shift", RShift: "Shift", LCtrl: "Ctrl", RCtrl: "Ctrl", LAlt: "Alt", RAlt: "Alt",
  LWin: "Win", Up: "↑", Down: "↓", Left: "←", Right: "→", Backspace: "Back", CapsLock: "Caps",
  Insert: "Ins", Delete: "Del", Space: "",
};
// Snake path: rows top to bottom, alternating direction.
const snake = [...keys.keys()].sort((a, b) => {
  const ra = Math.round(keys[a].ny * 5), rb = Math.round(keys[b].ny * 5);
  return ra - rb || (ra % 2 ? keys[b].nx - keys[a].nx : keys[a].nx - keys[b].nx);
});
const snakePos = new Map(snake.map((k, i) => [k, i]));

const hsl = (h: number, s = 1, l = 0.5): RGB => {
  h = ((h % 360) + 360) % 360;
  const f = (n: number) => {
    const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
};
const ang = (k: (typeof keys)[0]) => (Math.atan2(k.ny - 0.5, (k.nx - 0.5) * 2.5) * 180) / Math.PI;

/** Approximation of each firmware effect: returns [hue override or null, intensity 0..1]. */
function shade(effect: number, k: (typeof keys)[0], i: number, t: number, s: State): [number | null, number] {
  const wave = (v: number) => 0.5 + 0.5 * Math.sin(v);
  switch (effect) {
    case 2: return [null, 0.1 + 0.9 * wave(t * 2 - Math.PI / 2)];
    case 3: return [k.nx * 300 - t * 80, 1];
    case 4: case 5: case 8: return [null, s.energy[i]];
    case 6: return [ang(k) + t * 90, 1];
    case 7: return [null, Math.max(0.05, ...s.rings.map(r => Math.exp(-(((Math.hypot((k.nx - r.x) * 2.5, k.ny - r.y) - r.r) / 0.06) ** 2))))];
    case 9: return [null, 1 - s.energy[i]];
    case 10: {
      const head = (t * 18) % snake.length, d = (head - snakePos.get(i)! + snake.length) % snake.length;
      return [null, d < 10 ? 1 - d / 10 : 0];
    }
    case 11: return [null, wave(k.nx * 9 - t * 4) ** 2];
    case 12: return [null, s.energy[i]];
    case 13: return [null, wave(k.nx * 7 + k.ny * 2 - t * 3)];
    case 14: { const p = 0.5 + 0.55 * Math.sin(t * 1.6); return [null, Math.exp(-(((k.nx - p) / 0.09) ** 2))]; }
    case 15: return [ang(k) * 2 + t * 120, 1];
    case 16: return [k.ny * 280 + t * 90, 1];
    case 17: return [Math.hypot((k.nx - 0.5) * 2.5, k.ny - 0.5) * 420 - t * 100, 1];
    case 18: return [null, wave(((ang(k) * Math.PI) / 180) * 3 - t * 3) ** 3];
    default: return [null, effect === 0 ? 0 : 1];
  }
}

/** Random sparks and ripples need memory between frames. */
function step(effect: number, s: State, dt: number, pressed: number[]) {
  const fade = effect === 8 ? 1.2 : effect === 9 ? 0.6 : 2.5;
  for (let i = 0; i < s.energy.length; i++) s.energy[i] = Math.max(0, s.energy[i] - dt * fade);
  const spark = (rate: number) => { if (Math.random() < rate * dt) s.energy[(Math.random() * keys.length) | 0] = 1; };
  if (effect === 4 || effect === 5) spark(14);
  if (effect === 8 || effect === 9) spark(6);
  if (effect === 12) { pressed.forEach(i => (s.energy[i] = 1)); spark(5); } // fake typing until you type
  if (effect === 7) {
    s.rings = s.rings.map(r => ({ ...r, r: r.r + dt * 0.7 })).filter(r => r.r < 1.4);
    if (Math.random() < dt * 1.3) s.rings.push({ x: Math.random(), y: Math.random(), r: 0 });
  }
  pressed.length = 0;
}

export function Keyboard({ effect, color, brightness, speed }: {
  effect: number; color: RGB | null; brightness: number; speed: number;
}) {
  const glow = useRef<(SVGRectElement | null)[]>([]);
  const legend = useRef<(SVGTextElement | null)[]>([]);
  const props = useRef({ effect, color, brightness, speed });
  props.current = { effect, color, brightness, speed };

  useEffect(() => {
    const s: State = { energy: new Float32Array(keys.length), rings: [], last: performance.now() };
    const pressed: number[] = [];
    const onKey = (e: KeyboardEvent) => {
      const name = e.key.length === 1 ? e.key.toUpperCase() : e.key.replace("Arrow", "").replace("Control", "Ctrl").replace("Escape", "Esc");
      keys.forEach((k, i) => { if (k.label.toUpperCase() === name.toUpperCase() || k.label.slice(1) === name) pressed.push(i); });
    };
    window.addEventListener("keydown", onKey);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let t = 0, raf = 0;
    const draw = (now: number) => {
      const { effect, color, brightness, speed } = props.current;
      const dt = Math.min(0.1, (now - s.last) / 1000) * (0.5 + speed * 0.35);
      s.last = now;
      if (!still) { t += dt; step(effect, s, dt, pressed); }
      const level = ((brightness + 1) / 5) ** 0.8;
      keys.forEach((k, i) => {
        const [hue, a] = shade(effect, k, i, still ? 0.6 : t, s);
        const [r, g, b] = hue !== null ? hsl(hue) : color ?? hsl(i * 47 + t * 25);
        const c = `rgb(${r | 0},${g | 0},${b | 0})`, o = a * level;
        glow.current[i]?.setAttribute("fill", c);
        glow.current[i]?.setAttribute("opacity", o.toFixed(3));
        legend.current[i]?.setAttribute("fill", o > 0.04 ? c : "#4a4f5c");
        legend.current[i]?.setAttribute("fill-opacity", (0.35 + 0.65 * o).toFixed(3));
      });
      raf = requestAnimationFrame(draw); // keeps running when still, so prop changes still redraw
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("keydown", onKey); };
  }, []);

  return (
    <svg className="keyboard" viewBox="4 4 648 274" role="img" aria-label="Lighting preview">
      <defs>
        <filter id="bloom" x="-10%" y="-20%" width="120%" height="140%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
        <linearGradient id="case" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a2d36" />
          <stop offset="1" stopColor="#1b1d24" />
        </linearGradient>
      </defs>
      <rect x="6" y="6" width="644" height="270" rx="18" fill="url(#case)" stroke="#353946" />
      <g filter="url(#bloom)">
        {keys.map((k, i) => (
          <rect key={i} ref={el => { glow.current[i] = el; }} x={k.x - 2} y={k.y - 2} width={k.w + 4} height={H + PAD * 2 + 4} rx="8" />
        ))}
      </g>
      {keys.map((k, i) => (
        <g key={i}>
          <rect x={k.x} y={k.y} width={k.w} height={H + PAD * 2} rx="6" className="cap" />
          <text ref={el => { legend.current[i] = el; }} x={k.x + 6} y={k.y + 14} className="legend">
            {LEGEND[k.label] ?? k.label}
          </text>
        </g>
      ))}
    </svg>
  );
}
