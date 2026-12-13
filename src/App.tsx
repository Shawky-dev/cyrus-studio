import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "@fontsource-variable/bricolage-grotesque";
import "./App.css";
import { Keyboard, type RGB } from "./Keyboard";

// Config page offsets (see src-tauri/src/k681.rs). Effect byte = index in EFFECTS (0 = off, 19 = custom).
const OFF_CUSTOM = 0x09, OFF_EFFECT = 0x0a, OFF_SLEEP = 0x18, TABLE = 0x3a, OFF_CUSTOM_LIGHT = 0x75, CUSTOM = 19;

// [name, has speed, has color], from k681-studio's k681-profile.json
const EFFECTS: [string, boolean, boolean][] = [
  ["Off", false, false],
  ["Static", false, true], ["Breathing", true, true], ["Rainbow", true, false],
  ["Flash away", true, true], ["Raindrops", true, true], ["Rainbow wheel", true, true],
  ["Ripples", true, true], ["Starlight", true, true], ["Fade out", true, true],
  ["Snake", true, true], ["Neon stream", true, true], ["Reactive", true, true],
  ["Sine wave", true, true], ["Scanner", true, true], ["Windmill", true, false],
  ["Waterfall", true, false], ["Blossom", true, false], ["Storm", true, true],
];
const PRESETS: [string, RGB][] = [
  ["Red", [255, 40, 40]], ["Green", [40, 230, 90]], ["Blue", [50, 110, 255]], ["Yellow", [255, 210, 40]],
  ["Magenta", [255, 50, 220]], ["Cyan", [40, 230, 255]], ["White", [255, 255, 255]],
];
const SLEEP = [[2, "1 minute"], [3, "90 seconds"], [4, "2 minutes"], [6, "3 minutes"], [8, "4 minutes"],
  [10, "5 minutes"], [20, "10 minutes"], [30, "15 minutes"], [40, "20 minutes"]] as const;
const MANUAL = `sudo tee /etc/udev/rules.d/70-cyrus-studio.rules <<'EOF'
KERNEL=="hidraw*", ATTRS{idVendor}=="3554", ATTRS{idProduct}=="fa09", TAG+="uaccess"
KERNEL=="hidraw*", ATTRS{idVendor}=="258a", ATTRS{idProduct}=="010c", TAG+="uaccess"
EOF
sudo udevadm control --reload && sudo udevadm trigger`;

const hex = (c: RGB) => "#" + c.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): RGB | null =>
  /^#?[0-9a-f]{6}$/i.test(h) ? (h.replace("#", "").match(/../g)!.map(x => parseInt(x, 16)) as RGB) : null;
const hsv = (h: number, s: number): RGB => {
  const f = (n: number) => { const k = (n + h / 60) % 6; return 255 * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))); };
  return [f(5), f(3), f(1)];
};

/** Five LED-style bars; taller = more. */
function Meter({ label, value, onPick }: { label: string; value: number; onPick: (v: number) => void }) {
  return (
    <div className="control">
      <span id={`m-${label}`}>{label}</span>
      <div className="meter" role="radiogroup" aria-labelledby={`m-${label}`}>
        {[0, 1, 2, 3, 4].map(i => (
          <button key={i} role="radio" aria-checked={i === value} aria-label={`${label} ${i + 1} of 5`}
            className={i <= value ? "lit" : ""} style={{ height: 12 + i * 7 }} onClick={() => onPick(i)} />
        ))}
      </div>
    </div>
  );
}

/** Hue across, saturation down. Brightness is the keyboard's own control. */
function ColorPad({ value, onChange }: { value: [number, number]; onChange: (v: [number, number]) => void }) {
  const pad = useRef<HTMLDivElement>(null);
  const [h, s] = value;
  const pick = (e: React.PointerEvent) => {
    if (e.type === "pointermove" && !e.buttons) return;
    const r = pad.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    onChange([x * 360, 1 - y]);
  };
  const keys = (e: React.KeyboardEvent) => {
    const d: Record<string, [number, number]> = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] };
    if (!d[e.key]) return;
    e.preventDefault();
    onChange([(h + d[e.key][0] + 360) % 360, Math.min(1, Math.max(0, s + d[e.key][1]))]);
  };
  return (
    <div ref={pad} className="pad" tabIndex={0} role="slider" aria-label="Custom color, hue and saturation"
      aria-valuetext={hex(hsv(h, s))} onPointerDown={pick} onPointerMove={pick} onKeyDown={keys}>
      <span className="pad-dot" style={{ left: `${(h / 360) * 100}%`, top: `${(1 - s) * 100}%`, background: hex(hsv(h, s)) }} />
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<number[] | null>(null);
  const [wired, setWired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hs, setHs] = useState<[number, number]>(() => JSON.parse(localStorage.getItem("customHs") ?? "[200, 0.8]"));
  const [hexText, setHexText] = useState("");
  const custom = hsv(...hs);
  // The keyboard can't report its per-key colors over 2.4G, so remember what we last applied.
  const [applied, setApplied] = useState<RGB>(() => JSON.parse(localStorage.getItem("appliedRgb") ?? "[255,255,255]"));
  useEffect(() => { localStorage.setItem("customHs", JSON.stringify(hs)); setHexText(hex(custom)); }, [hs]);

  async function run(task: () => Promise<number[]>) {
    setBusy(true);
    setError("");
    try { setPage(await task()); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  const load = () => run(async () => {
    const s = await invoke<{ page: number[]; wired: boolean }>("read_config");
    setWired(s.wired);
    return s.page;
  });
  const edit = (change: (p: number[]) => void) => {
    const next = [...page!];
    change(next);
    run(() => invoke("write_config", { page: next }));
  };
  const applyCustom = () => run(async () => {
    const rgb = custom.map(Math.round) as RGB;
    const p = await invoke<number[]>("set_solid_color", { rgb });
    setApplied(rgb);
    localStorage.setItem("appliedRgb", JSON.stringify(rgb));
    return p;
  });
  async function grant() {
    setBusy(true);
    setError("");
    try { await invoke("grant_access"); } catch (e) { setBusy(false); setError(`Could not grant access: ${e}`); return; }
    load();
  }
  useEffect(() => { load(); }, []);

  if (!page) {
    const noAccess = error.startsWith("no permission");
    return (
      <main className="empty">
        <Keyboard effect={busy ? 2 : 0} color={[120, 130, 160]} brightness={1} speed={1} />
        {busy ? <p>Looking for your keyboard…</p> : noAccess ? (
          <>
            <h1>Let Cyrus Studio reach your keyboard</h1>
            <p>Linux only lets root talk to it by default. A one-time udev rule gives your user access.</p>
            <button className="primary" onClick={grant}>Grant access</button>
            <details>
              <summary>Run it yourself instead</summary>
              <pre>{MANUAL}</pre>
            </details>
          </>
        ) : (
          <>
            <h1>Keyboard not responding</h1>
            <p>{error}</p>
            <button className="primary" onClick={load}>Try again</button>
          </>
        )}
      </main>
    );
  }

  const effect = page[OFF_EFFECT];
  const isCustom = effect === CUSTOM;
  const [name, hasSpeed, hasColor] = isCustom ? ["Custom color", false, false] : EFFECTS[effect] ?? ["Unknown", false, false];
  const slot = TABLE + (effect - 1) * 2;
  const light = isCustom ? page[OFF_CUSTOM_LIGHT] : page[slot];
  const speed = page[slot + 1] >> 4, color = page[slot + 1] & 0x0f;
  const shown: RGB | null = isCustom ? applied : hasColor ? (PRESETS[color]?.[1] ?? null) : null;
  const accent = shown ? hex(shown) : "#9aa3ff";

  document.documentElement.style.setProperty("--glow", accent);

  return (
    <main aria-busy={busy}>
      <header>
        <h1>Cyrus Studio</h1>
        <span className={`link ${busy ? "busy" : ""}`}>
          {busy ? "Saving to keyboard…" : wired ? "USB cable" : "2.4G receiver"}
        </span>
        <button className="ghost" onClick={load} disabled={busy}>Reload</button>
      </header>

      <section className="stage">
        <Keyboard effect={effect} color={shown} brightness={light} speed={hasSpeed ? speed : 2} />
        <p className="now"><strong>{name}</strong>{effect > 0 && hasSpeed && <> at speed {speed + 1}</>}</p>
      </section>

      {error && <p className="error" role="alert">{error}</p>}

      {/* Writes take 1-5 s over 2.4G; block clicks meanwhile so they don't race on a stale page. */}
      <fieldset disabled={busy}>
        <section aria-labelledby="h-effect">
          <h2 id="h-effect">Effect</h2>
          <div className="effects">
            {EFFECTS.map(([n], i) => (
              <button key={n} className={i === effect ? "on" : ""} aria-pressed={i === effect}
                onClick={() => edit(p => { p[OFF_EFFECT] = i; p[OFF_CUSTOM] = 0; })}>{n}</button>
            ))}
          </div>
        </section>

        <div className="split">
          <section aria-labelledby="h-light" className="panel">
            <h2 id="h-light">Light</h2>
            {effect > 0 ? (
              <div className="meters">
                <Meter label="Brightness" value={light} onPick={v => edit(p => { p[isCustom ? OFF_CUSTOM_LIGHT : slot] = v; })} />
                {hasSpeed && <Meter label="Speed" value={speed} onPick={v => edit(p => { p[slot + 1] = (v << 4) | color; })} />}
              </div>
            ) : <p className="hint">Lighting is off. Pick an effect to turn it on.</p>}
            <div className="control">
              <label htmlFor="sleep">Sleep after</label>
              <select id="sleep" value={page[OFF_SLEEP]} onChange={e => { const v = +e.target.value; edit(p => { p[OFF_SLEEP] = v; }); }}>
                {!SLEEP.some(([hw]) => hw === page[OFF_SLEEP]) && <option value={page[OFF_SLEEP]}>Unknown</option>}
                {SLEEP.map(([hw, text]) => <option key={hw} value={hw}>{text}</option>)}
              </select>
            </div>
          </section>

          <section aria-labelledby="h-color" className="panel">
            <h2 id="h-color">Color</h2>
            {hasColor ? (
              <div className="swatches" role="radiogroup" aria-label="Effect color">
                {PRESETS.map(([n, c], i) => (
                  <button key={n} role="radio" aria-checked={i === color} aria-label={n} title={n}
                    className={`swatch ${i === color ? "on" : ""}`} style={{ background: hex(c) }}
                    onClick={() => edit(p => { p[slot + 1] = (speed << 4) | i; })} />
                ))}
                <button role="radio" aria-checked={color === 7} aria-label="Random" title="Random"
                  className={`swatch random ${color === 7 ? "on" : ""}`}
                  onClick={() => edit(p => { p[slot + 1] = (speed << 4) | 7; })} />
              </div>
            ) : !isCustom && <p className="hint">{effect ? `${name} cycles through its own colors.` : "No color while lighting is off."}</p>}

            <div className="custom">
              <ColorPad value={hs} onChange={setHs} />
              <div className="custom-row">
                <span className="chip" style={{ background: hex(custom) }} />
                <input aria-label="Custom color hex" value={hexText} spellCheck={false}
                  onChange={e => {
                    setHexText(e.target.value);
                    const c = fromHex(e.target.value);
                    if (c) { const mx = Math.max(...c), mn = Math.min(...c); setHs([rgbHue(c), mx ? (mx - mn) / mx : 0]); }
                  }} />
                <button className="primary" onClick={applyCustom} disabled={!wired}>Light all keys</button>
              </div>
              {!wired && <p className="hint">Custom colors need the USB cable. Over 2.4G the keyboard only takes the seven presets.</p>}
            </div>
          </section>
        </div>
      </fieldset>
    </main>
  );
}

function rgbHue([r, g, b]: RGB) {
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  if (!d) return 0;
  const h = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return (h * 60 + 360) % 360;
}
