import { useCallback, useEffect, useRef, useState } from "react";
import { Game, type Opts, type Phase } from "./game/game";
import type { Mode } from "./game/drone";
import Hud from "./ui/Hud";
import { FpsMeter, LoadingScreen, MainMenu, NoiseVideo, PauseMenu } from "./ui/Overlays";
import TouchPads from "./ui/TouchPads";

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [prog, setProg] = useState(0);
  const [progTxt, setProgTxt] = useState("Связь с бортом…");
  const [err, setErr] = useState<string | null>(null);
  const [clean, setClean] = useState(false);
  const [cleanToast, setCleanToast] = useState(false);
  const [note, setNote] = useState("");
  const [hint, setHint] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [lost, setLost] = useState(false);
  const [touch] = useState(() => matchMedia("(pointer: coarse)").matches);
  const [photoFlash, setPhotoFlash] = useState(false);
  const [photoNotice, setPhotoNotice] = useState<{ filename: string; x: number; y: number; z: number; speed: number } | null>(null);

  useEffect(() => {
    let dead = false, timer: ReturnType<typeof setTimeout> | undefined, cleanTimer: ReturnType<typeof setTimeout> | undefined, photoTimer: ReturnType<typeof setTimeout> | undefined;
    let g: Game | null = null;
    setErr(null);
    setProg(0);
    const startOpts: Opts = { env: "mist", quality: "auto", mode: "cine", sens: 1.0, volume: 0.8, lens: 0.58, fov: 88, exposure: 0.0 };
    try {
      g = new Game(canvasRef.current!, startOpts);
    } catch (e) {
      console.error(e);
      setErr("WebGL2 недоступен: " + (e as Error).message);
      return;
    }
    gameRef.current = g;
    (window as unknown as { __g: Game }).__g = g;
    g.onPhase = (p) => {
      if (dead) return;
      setPhase(p);
      document.body.classList.toggle("flying", p === "fly");
      if (p === "fly") {
        setHint(true);
        setTimeout(() => setHint(false), 15000);
      }
    };
    g.onNote = (s) => {
      if (dead) return;
      setNote(s);
      clearTimeout(timer);
      timer = setTimeout(() => setNote(""), 2600);
    };
    g.init((p, s) => { if (!dead) { setProg(p); setProgTxt(s); } }).catch((e) => {
      console.error("INIT FAILED", e);
      if (!dead) setErr(String(e?.message || e));
    });

    const id = setInterval(() => {
      const gg = gameRef.current;
      if (!gg?.tele) return;
      setLost(gg.phase === "fly" && gg.tele.crashed > 1.02 && gg.tele.crashed < 2.1);
    }, 90);
    const hToggle = () => {
      setClean((c) => {
        const n = !c;
        if (n) { setCleanToast(true); clearTimeout(cleanTimer); cleanTimer = setTimeout(() => setCleanToast(false), 2400); }
        return n;
      });
    };
    g.onCleanKey = hToggle;

    g.onPhotoSaved = (info) => {
      setPhotoFlash(true);
      setTimeout(() => setPhotoFlash(false), 85);
      setPhotoNotice(info);
      clearTimeout(photoTimer);
      photoTimer = setTimeout(() => setPhotoNotice(null), 3200);
    };

    return () => {
      dead = true;
      clearInterval(id);
      clearTimeout(timer);
      clearTimeout(cleanTimer);
      clearTimeout(photoTimer);
      gameRef.current?.dispose();
      gameRef.current = null;
      document.body.classList.remove("flying");
    };
  }, [attempt]);

  const handleFly = useCallback((m: Mode) => {
    const g = gameRef.current;
    if (!g) return;
    g.o.mode = m;
    g.drone.mode = m;
    g.fly();
  }, []);

  const handleResume = useCallback(() => {
    gameRef.current?.fly();
  }, []);
  const handleMenu = useCallback(() => {
    gameRef.current?.toMenu();
  }, []);

  // Escape in browser exits pointer lock -> Input.onUnlock calls g.pause()
  // In non-locked mode (e.g. touch or rejected lock), handle Esc manually:
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      const g = gameRef.current;
      if (!g) return;
      if (g.phase === "fly" && !g.input.locked) { g.pause(); }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#11120f]">
      <canvas id="view" ref={canvasRef} />
      <div id="ui" className="contents">
      {touch && phase === "fly" && <TouchPads gRef={gameRef} onPause={() => gameRef.current?.pause()} onPhoto={() => gameRef.current?.takePhoto()} />}
      {phase === "loading" && <LoadingScreen p={prog} s={progTxt} err={err} onRetry={() => setAttempt((a) => a + 1)} />}
      {phase === "menu" && <MainMenu gRef={gameRef} onFly={handleFly} />}
      <Hud gRef={gameRef} visible={phase === "fly"} clean={clean} />
      <FpsMeter gRef={gameRef} />
      <NoiseVideo active={phase === "pause"} />
      {phase === "pause" && <PauseMenu gRef={gameRef} onResume={handleResume} onMenu={handleMenu} />}

      {/* Оптическая вспышка затвора камеры */}
      {photoFlash && (
        <div className="pointer-events-none fixed inset-0 z-40 bg-white/20 transition-opacity duration-100 ease-out" />
      )}

      {/* Ненавязчивое FPV-уведомление о сохранении кадра */}
      {photoNotice && (
        <div className="pointer-events-none fixed top-9 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center fade-up">
          <div className="flex items-center gap-2.5 px-3.5 py-1.5 bg-[#121310]/90 border border-[var(--amber)]/80 backdrop-blur-md shadow-lg shadow-black/50">
            <span className="inline-block h-2 w-2 rounded-full bg-[var(--amber)]" />
            <span className="mono text-[11px] font-semibold text-[var(--ink)] tracking-wider">
              КАДР СОХРАНЁН · 1920×1080 PNG
            </span>
            <span className="mono text-[10px] text-[var(--ink-soft)] tracking-widest pl-1 border-l border-white/20">
              {photoNotice.filename}
            </span>
          </div>
          <div className="mt-1 mono text-[9.5px] text-[var(--ink-soft)] tracking-widest">
            X {photoNotice.x} Z {photoNotice.z} Y {photoNotice.y} · {photoNotice.speed} КМ/Ч
          </div>
        </div>
      )}

      {/* Чистый кадр — подсказка на 2.4 с */}
      {cleanToast && phase === "fly" && (
        <div className="pointer-events-none fixed top-8 left-1/2 -translate-x-1/2 z-30 mono text-[11px] tracking-[0.25em] px-3 py-1.5 bg-black/45 border border-white/20 text-[var(--ink)]">
          ЧИСТЫЙ КАДР · НАЖМИ H ДЛЯ ПРИБОРОВ
        </div>
      )}

      {/* Потеря связи при крушении */}
      {lost && (
        <div className="pointer-events-none fixed inset-0 z-30 flex flex-col items-center justify-center">
          <div className="disp text-[clamp(44px,8vw,110px)] font-black tracking-[0.08em] text-[var(--ink)] drop-shadow-[0_0_22px_rgba(220,76,46,0.8)]">ПОТЕРЯ СВЯЗИ</div>
          <div className="mono text-[12px] tracking-[0.3em] text-[var(--alert)] mt-2">ВОЗВРАТ ДРОНА НА МАРШРУТ…</div>
        </div>
      )}

      {/* Подсказки в начале полёта и уведомления */}
      {phase === "fly" && (
        <>
          {note && (
            <div className="pointer-events-none fixed bottom-36 left-1/2 -translate-x-1/2 z-20 mono text-[12px] tracking-wider px-4 py-2 bg-black/45 border border-white/15 text-[var(--amber)] backdrop-blur-sm transition-opacity">
              {note}
            </div>
          )}
          <div className={`pointer-events-none fixed bottom-4 left-1/2 -translate-x-1/2 z-20 transition-opacity duration-700 ${hint || clean ? "opacity-100" : "opacity-0"}`}>
            <div className="mono text-[10.5px] tracking-wider px-4 py-2 bg-black/45 border border-white/12 text-[var(--ink-soft)] flex flex-wrap justify-center gap-x-4 gap-y-1 whitespace-nowrap">
              <span><b className="text-[var(--ink)]">WASD</b> движение</span>
              <span><b className="text-[var(--ink)]">МЫШЬ</b> {gameRef.current?.o.mode === "cine" ? "курс и тангаж" : "крен / тангаж"}</span>
              <span><b className="text-[var(--ink)]">ПРОБЕЛ/CTRL</b> вверх/вниз</span>
              <span><b className="text-[var(--ink)]">SHIFT</b> форсаж</span>
              <span><b className="text-[var(--ink)]">F</b> фото 1080p</span>
              <span><b className="text-[var(--ink)]">M</b> режим</span>
              <span><b className="text-[var(--ink)]">P</b> автопилот</span>
              <span><b className="text-[var(--ink)]">H</b> чистый кадр</span>
              <span><b className="text-[var(--ink)]">ESC</b> пауза</span>
            </div>
          </div>
        </>
      )}
      </div>
    </div>
  );
}
