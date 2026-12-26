import { useEffect, useRef, useState } from "react";
import type { Game, QId } from "../game/game";
import { GFX, type Gfx, type GfxId } from "../game/post";
import type { Mode } from "../game/drone";

/* ---------------------- Телевизионный снег (canvas -> video-like loop) ---------------------- */
export function NoiseVideo({ active, opacity = 0.16 }: { active: boolean; opacity?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!active) return;
    let raf = 0, last = 0;
    const c = ref.current!;
    const w = (c.width = 320), h = (c.height = 180);
    const ctx = c.getContext("2d")!;
    const img = ctx.createImageData(w, h);
    const d = img.data;
    const step = (t: number) => {
      raf = requestAnimationFrame(step);
      if (t - last < 42) return;
      last = t;
      for (let i = 0; i < d.length; i += 4) {
        const v = (Math.random() * 255) | 0;
        d[i] = v; d[i + 1] = v; d[i + 2] = Math.min(255, v + 8); d[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [active]);
  if (!active) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-30 overflow-hidden">
      <div className="absolute inset-0 backdrop-blur-[9px] bg-[#0c0d0b]/45" />
      <canvas ref={ref} className="absolute inset-0 h-full w-full mix-blend-screen" style={{ opacity, imageRendering: "pixelated" }} />
      <div className="absolute inset-0" style={{ background: "repeating-linear-gradient(180deg, rgba(0,0,0,0) 0 2px, rgba(0,0,0,.22) 2px 3px)" }} />
      <div className="absolute inset-0" style={{ background: "radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,.62) 100%)" }} />
    </div>
  );
}

/* ---------------------- Экран загрузки ---------------------- */
export function LoadingScreen({ p, s, err, onRetry }: { p: number; s: string; err: string | null; onRetry: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#11120f] text-[var(--ink)]">
      <div className="pointer-events-none absolute inset-0 opacity-[0.06]" style={{ backgroundImage: "linear-gradient(rgba(239,233,218,.7) 1px, transparent 1px), linear-gradient(90deg, rgba(239,233,218,.7) 1px, transparent 1px)", backgroundSize: "48px 48px" }} />
      <div className="relative w-[min(520px,88vw)]">
        <div className="mono text-[11px] tracking-[0.3em] text-[var(--amber)] mb-3">СИСТЕМА НЕПРЕРЫВНОГО ПОЛЁТА · ПОТОК-01</div>
        <div className="disp text-[96px] leading-[0.85] font-extrabold tracking-tight">ПОТОК</div>
        <div className="mono text-[11px] text-[var(--ink-soft)] mt-4 tracking-widest uppercase">
          {err ? "СБОЙ ИНИЦИАЛИЗАЦИИ" : "ПОДГОТОВКА МАРШРУТА"}
        </div>
        <div className="mt-3 h-[3px] w-full bg-white/10 overflow-hidden">
          <div className="h-full bg-[var(--amber)] transition-all duration-200" style={{ width: `${Math.round((err ? 0 : p) * 100)}%` }} />
        </div>
        <div className="mt-3 flex justify-between mono text-[12px]">
          <span className={err ? "text-[var(--alert)]" : "text-[var(--ink)]"}>{err || s || "Связь с бортом…"}</span>
          <span className="mono text-[var(--amber)]">{Math.round((err ? 0 : p) * 100)}%</span>
        </div>
        <div className="mt-8 text-[13px] leading-relaxed text-[var(--ink-soft)] font-sans" style={{ fontFamily: "system-ui, sans-serif" }}>
          {err
            ? "Проверьте, включено ли аппаратное ускорение в браузере (WebGL2 и плавающие текстуры)."
            : "Один мир, бесконечная дорога: утренний туман, сосновый бор, линии электропередачи и бетонные гиганты. Фотосканы реальной природы встречаются с процедурной геометрией прямо перед носом дрона."}
        </div>
        {err && (
          <button className="btn-inst mt-6 justify-center" onClick={onRetry}>ПОВТОРИТЬ ЗАГРУЗКУ</button>
        )}
      </div>
      <div className="absolute bottom-6 mono text-[10px] tracking-widest text-white/35">WEBGL2 · HDR FLOAT · ФОТОСКАНЫ POLY HAVEN · ФИЗИКА НА CPU</div>
    </div>
  );
}

/* ---------------------- Главное меню ---------------------- */
export function MainMenu({ gRef, onFly }: { gRef: React.RefObject<Game | null>; onFly: (m: Mode) => void }) {
  const [mode, setMode] = useState<Mode>(gRef.current?.o.mode ?? "cine");
  const pick = (m: Mode) => { setMode(m); gRef.current?.setOpt({ mode: m }); };

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.code === "Enter" || e.code === "Space") {
        const g = gRef.current;
        if (!g || g.phase !== "menu") return;
        e.preventDefault();
        onFly(mode);
      }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [mode, onFly, gRef]);

  const desc: Record<Mode, string> = {
    cine: "Камера стабилизирована подвесом, полёт мягкий — летите куда смотрите.",
    angle: "Дрон сам держит горизонт и выравнивается, но вы крените его и делаете повороты.",
    acro: "Прямой отклик винтов. Пираэты, флипы и петли — без подстраховки.",
  };

  return (
    <div className="fixed inset-0 z-20 flex flex-col justify-between p-[clamp(20px,4vw,56px)]">
      <div className="pointer-events-none absolute inset-0" style={{ background: "linear-gradient(90deg, rgba(12,13,11,.78) 0%, rgba(12,13,11,.52) 32%, rgba(12,13,11,.08) 62%, rgba(12,13,11,0) 100%), linear-gradient(0deg, rgba(12,13,11,.55), transparent 28%)" }} />

      <div className="relative z-10 fade-up max-w-[560px]">
        <div className="flex items-center gap-3 mono text-[11px] tracking-[0.26em] text-[var(--amber)]">
          <span className="inline-block h-2 w-2 bg-[var(--amber)]" />
          FPV · БЕСКОНЕЧНЫЙ МАРШРУТ
        </div>
        <h1 className="disp text-[clamp(96px,14vw,190px)] leading-[0.82] font-black tracking-[-0.02em] mt-4">ПОТОК</h1>
        <p className="mt-5 max-w-[440px] text-[16px] leading-relaxed text-[var(--ink)]/90" style={{ fontFamily: "system-ui, -apple-system, sans-serif" }}>
          Утренний туман над хвойным бором. Мокрый асфальт, гудящие провода и бетон, возникающий из белесой дымки. Дорога нигде не кончается — карта вырастает перед носом дрона.
        </p>

        <div className="mt-8 w-[min(480px,90vw)]">
          <div className="label mb-2.5">РЕЖИМ ПОЛЁТА НА СТАРТЕ</div>
          <div className="seg light w-fit">
            <button className={mode === "cine" ? "on" : ""} onClick={() => pick("cine")}>Кино</button>
            <button className={mode === "angle" ? "on" : ""} onClick={() => pick("angle")}>Горизонт</button>
            <button className={mode === "acro" ? "on" : ""} onClick={() => pick("acro")}>Акро</button>
          </div>
          <div className="mono text-[11px] text-[var(--ink-soft)] mt-2.5">{desc[mode]}</div>

          <button className="btn-primary mt-6 px-7 py-4" onClick={() => onFly(mode)}>
            <span className="disp text-[46px] leading-none font-black tracking-[0.06em]">ЛЕТЕТЬ</span>
            <span className="flex items-center gap-3">
              <span className="hidden sm:inline mono text-[11px] tracking-widest opacity-70">ВХОД / ПРОБЕЛ</span>
              <span className="text-[34px] leading-none">→</span>
            </span>
          </button>

          <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-2.5 mono text-[10.5px] text-[var(--ink)]/85 bg-black/35 border border-white/10 px-4 py-3 backdrop-blur-sm">
            <div className="flex items-center gap-1.5"><span className="kbd">W</span><span className="kbd">S</span><span className="ml-1 text-[var(--ink-soft)]">тяга</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">A</span><span className="kbd">D</span><span className="ml-1 text-[var(--ink-soft)]">сдвиг</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">МЫШЬ</span><span className="ml-1 text-[var(--ink-soft)]">курс</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">ПРОБЕЛ</span><span className="ml-1 text-[var(--ink-soft)]">вверх</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">SHIFT</span><span className="ml-1 text-[var(--ink-soft)]">форсаж</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">F</span><span className="ml-1 text-[var(--ink-soft)]">фото</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">M</span><span className="ml-1 text-[var(--ink-soft)]">режим</span></div>
            <div className="flex items-center gap-1.5"><span className="kbd">ESC</span><span className="ml-1 text-[var(--ink-soft)]">пауза</span></div>
          </div>
        </div>
      </div>

      <div className="relative z-10 flex justify-end">
        <div className="mono text-[10px] leading-relaxed tracking-wider text-[var(--ink-soft)]/85 text-right">
          ВАРИАНТ А · ОДИН БЕСКОНЕЧНЫЙ МИР · ФОТОСКАНЫ POLY HAVEN (CC0)<br />
          <span className="text-[var(--amber)]/85">ДОРОГА НИКОГДА НЕ КОНЧАЕТСЯ</span>
        </div>
      </div>
    </div>
  );
}

/* ---------------------- Счётчик кадров ---------------------- */
export function FpsMeter({ gRef }: { gRef: React.RefObject<Game | null> }) {
  const [t, setT] = useState({ on: false, fps: 0, ms: 0, gfx: "" });
  useEffect(() => {
    const id = setInterval(() => { const g = gRef.current; if (!g) return; setT({ on: !!g.o.fps, fps: g.tele.fps, ms: g.tele.ms, gfx: (g.o.gfx || "high").toUpperCase() }); }, 250);
    return () => clearInterval(id);
  }, [gRef]);
  if (!t.on) return null;
  return <div className="fixed top-2 right-2 z-30 mono text-[11px] px-2 py-1 bg-black/55 text-[var(--ink)] pointer-events-none">{t.fps.toFixed(0)} FPS · {t.ms.toFixed(1)} ms · {t.gfx}</div>;
}

/* ---------------------- Расширенная графика (PASS 06) ---------------------- */
const FX_LIST: [keyof Gfx, string, string][] = [
  ["gtao", "GTAO", "контактное затенение по нормалям"],
  ["vol", "Объёмный свет", "лучи по карте теней с учётом прозрачности воздуха"],
  ["pcss", "PCSS тени", "резкие у контакта, мягкие вдали"],
  ["ssr", "SSR отражения", "лужи и мокрый асфальт по буферу глубины"],
  ["pbr", "PBR+", "энергосбережение, отражение неба для всех поверхностей"],
];
export function RenderPanel({ g }: { g: Game }) {
  const [, force] = useState(0);
  const bump = () => force((n) => n + 1);
  useEffect(() => { g.onGfx = bump; return () => { g.onGfx = null; }; }, [g]);
  const id = (g.o.gfx || "high") as GfxId, fx = g.fx;
  const modes: [GfxId, string][] = [["original", "ORIGINAL"], ["high", "HIGH"], ["ultra", "ULTRA"], ["cinematic", "CINEMATIC"]];
  return (
    <div className="md:col-span-2 border border-white/15 p-3">
      <div className="mono text-[11px] mb-1.5 flex justify-between"><span>РЕНДЕР (PASS 06) · КЛАВИША G: ORIGINAL ⇄ CINEMATIC</span><span className="text-[var(--amber)]">{id.toUpperCase()}</span></div>
      <div className="seg">
        {modes.map(([m, l]) => <button key={m} className={id === m ? "on" : ""} onClick={() => { g.setOpt({ gfx: m }); bump(); }}>{l}</button>)}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 mt-2">
        {FX_LIST.map(([k, l, d]) => (
          <label key={k} className="mono text-[11px] flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={!!fx[k]} onChange={(e) => { g.setOpt({ fx: { ...g.fx, [k]: e.target.checked } }); bump(); }} />
            <span>{l}</span><span className="opacity-50">— {d}</span>
          </label>
        ))}
        <label className="mono text-[11px] flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={!!g.o.fps} onChange={(e) => { g.setOpt({ fps: e.target.checked }); bump(); }} />
          <span>Счётчик FPS / мс</span>
        </label>
        {GFX && <span className="mono text-[11px] opacity-50">ORIGINAL — рендер до PASS 06 без изменений.</span>}
      </div>
    </div>
  );
}

/* ---------------------- Пауза с настройками ---------------------- */
export function PauseMenu({ gRef, onResume, onMenu }: { gRef: React.RefObject<Game | null>; onResume: () => void; onMenu: () => void }) {
  const g = gRef.current!;
  const [mode, setMode] = useState<Mode>(g.o.mode);
  const [qual, setQual] = useState<QId>(g.o.quality);
  const [sens, setSens] = useState(g.o.sens);
  const [lens, setLens] = useState(g.o.lens);
  const [fov, setFov] = useState(g.o.fov ?? 88);
  const [exposure, setExposure] = useState(g.o.exposure ?? 0.0);
  const [vol, setVol] = useState(g.o.volume);
  const [muted, setMuted] = useState(false);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
      <div className="inst w-[min(860px,95vw)] max-h-[92vh] overflow-y-auto p-6 sm:p-9 relative">
        <div className="flex items-baseline justify-between border-b border-white/15 pb-4">
          <div>
            <div className="mono text-[10px] tracking-[0.28em] text-[var(--amber)]">СИГНАЛ УДЕРЖАН · ПРИБОР ПАУЗЫ</div>
            <h2 className="disp text-[64px] leading-none font-black mt-1">ПАУЗА</h2>
          </div>
          <div className="text-right mono text-[10px] text-[var(--ink-soft)] leading-relaxed hide-mob">
            ДОРОГА ПРОДОЛЖАЕТСЯ<br />ВНЕ ЗАВИСИМОСТИ ОТ НАС
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-8">
          <div className="space-y-2.5">
            <div className="label mb-2">УПРАВЛЕНИЕ ПОЛЁТОМ</div>
            <button className="btn-primary px-5 py-3" onClick={onResume}>
              <span className="disp text-[30px] font-extrabold tracking-wider">ПРОДОЛЖИТЬ</span>
              <span className="mono text-[11px] font-semibold">ESC</span>
            </button>
            <button className="btn-inst" onClick={() => { g.drone.respawn(); onResume(); }}>
              <span>Вернуться на маршрут</span><small>R</small>
            </button>
            <button className="btn-inst" onClick={() => g.newRoute()}>
              <span>Новый бесконечный маршрут</span><small>НОВЫЙ СИД</small>
            </button>
            <button className="btn-inst" onClick={onMenu}>
              <span>В главное меню</span><small>ПРИБОР</small>
            </button>

            <div className="pt-4 label">ПОДСКАЗКИ ПО КЛАВИШАМ</div>
            <div className="mono text-[11px] leading-6 text-[var(--ink-soft)]">
              <div><b className="text-[var(--ink)]">F</b> — фотоснимок 1920×1080 PNG</div>
              <div><b className="text-[var(--ink)]">P</b> — включить / отключить автопилот</div>
              <div><b className="text-[var(--ink)]">M</b> — сменить режим (Кино · Горизонт · Акро)</div>
              <div><b className="text-[var(--ink)]">H</b> — скрыть все приборы (чистое видео)</div>
              <div><b className="text-[var(--ink)]">SHIFT</b> — форсаж до ~135 км/ч (в режиме Кино)</div>
            </div>
          </div>

          <div className="space-y-4">
            <div className="label">НАСТРОЙКИ БОРТА И КАМЕРЫ</div>
            <div>
              <div className="mono text-[11px] mb-1.5 flex justify-between"><span>РЕЖИМ ПОЛЁТА</span><span className="text-[var(--amber)]">{mode === "cine" ? "КИНО" : mode === "angle" ? "ГОРИЗОНТ" : "АКРО"}</span></div>
              <div className="seg">
                <button className={mode === "cine" ? "on" : ""} onClick={() => { setMode("cine"); g.setOpt({ mode: "cine" }); }}>Кино</button>
                <button className={mode === "angle" ? "on" : ""} onClick={() => { setMode("angle"); g.setOpt({ mode: "angle" }); }}>Горизонт</button>
                <button className={mode === "acro" ? "on" : ""} onClick={() => { setMode("acro"); g.setOpt({ mode: "acro" }); }}>Акро</button>
              </div>
            </div>
            <RenderPanel g={g} />
            <div>
              <div className="mono text-[11px] mb-1.5 flex justify-between"><span>ГРАФИКА (ДАЛЬНОСТЬ РАСТЕНИЙ)</span></div>
              <div className="seg">
                {([["auto", "Авто"], ["low", "Низк."], ["medium", "Сред."], ["high", "Выс."]] as [QId, string][]).map(([id, l]) => (
                  <button key={id} className={qual === id ? "on" : ""} onClick={() => { setQual(id); g.setOpt({ quality: id }); }}>{l}</button>
                ))}
              </div>
            </div>
            <div>
              <div className="mono text-[11px] flex justify-between"><span>УГОЛ ОБЗОРА (FOV)</span><span className="text-[var(--amber)]">{Math.round(fov)}°</span></div>
              <input type="range" min={70} max={110} step={1} value={fov} onChange={(e) => { const v = +e.target.value; setFov(v); g.setOpt({ fov: v }); }} />
            </div>
            <div>
              <div className="mono text-[11px] flex justify-between"><span>ЭКСПОЗИЦИЯ КАМЕРЫ</span><span className="text-[var(--amber)]">{exposure === 0 ? "0.0 EV (СТАНДАРТ)" : `${exposure > 0 ? "+" : ""}${exposure.toFixed(1)} EV`}</span></div>
              <input type="range" min={-2.0} max={2.0} step={0.1} value={exposure} onChange={(e) => { const v = +e.target.value; setExposure(v); g.setOpt({ exposure: v }); }} />
            </div>
            <div>
              <div className="mono text-[11px] flex justify-between"><span>ЧУВСТВИТЕЛЬНОСТЬ МЫШИ</span><span className="text-[var(--amber)]">{sens.toFixed(2)}</span></div>
              <input type="range" min={0.25} max={2.5} step={0.05} value={sens} onChange={(e) => { const v = +e.target.value; setSens(v); g.setOpt({ sens: v }); }} />
            </div>
            <div>
              <div className="mono text-[11px] flex justify-between"><span>БОЧКА ЛИНЗЫ (БОДИКАМ)</span><span className="text-[var(--amber)]">{Math.round(lens * 100)}%</span></div>
              <input type="range" min={0} max={1} step={0.02} value={lens} onChange={(e) => { const v = +e.target.value; setLens(v); g.setOpt({ lens: v }); }} />
            </div>
            <div>
              <div className="mono text-[11px] flex justify-between"><span>ГРОМКОСТЬ ЗВУКА</span><span className="text-[var(--amber)]">{muted ? "ВЫКЛ" : Math.round(vol * 100) + "%"}</span></div>
              <input type="range" min={0} max={1} step={0.02} value={muted ? 0 : vol} onChange={(e) => { const v = +e.target.value; setVol(v); setMuted(v === 0); g.setOpt({ volume: v }); }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
