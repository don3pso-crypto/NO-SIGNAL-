import { useEffect, useRef, type RefObject } from "react";
import type { Game } from "../game/game";

/**
 * Приборы FPV: авиагоризонт, лента курса, угол места и цели рисуются на 2D-холсте
 * (60 fps без перерисовки React), а крупные числа обновляются через ref 12 раз в секунду.
 */
export default function Hud({ gRef, visible, clean }: { gRef: RefObject<Game | null>; visible: boolean; clean: boolean }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const spd = useRef<HTMLSpanElement>(null);
  const agl = useRef<HTMLSpanElement>(null);
  const asl = useRef<HTMLSpanElement>(null);
  const dist = useRef<HTMLSpanElement>(null);
  const best = useRef<HTMLSpanElement>(null);
  const tim = useRef<HTMLSpanElement>(null);
  const tc = useRef<HTMLSpanElement>(null);
  const vol = useRef<HTMLSpanElement>(null);
  const lq = useRef<HTMLDivElement>(null);
  const lqt = useRef<HTMLSpanElement>(null);
  const thr = useRef<HTMLDivElement>(null);
  const prox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let raf = 0, lastTxt = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const g = gRef.current;
      const c = cv.current;
      if (!g || !c || !visible || clean || !g.tele) return;
      const w = innerWidth, h = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      }
      const x = c.getContext("2d")!;
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, w, h);
      const T = g.tele, cx = w / 2, cy = h / 2;
      const hideAuto = T.auto;

      // --- Угловые засечки вокруг кадра
      x.strokeStyle = "rgba(239,233,218,0.42)";
      x.lineWidth = 1.2;
      const m = 20, a = 16;
      for (const [x0, y0, dx, dy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) {
        x.beginPath();
        x.moveTo(x0 + dx * a, y0); x.lineTo(x0, y0); x.lineTo(x0, y0 + dy * a);
        x.stroke();
      }

      // --- Лента курса сверху по центру
      const cw = 300, ch = 28, hy = 28;
      x.save();
      x.beginPath(); x.rect(cx - cw / 2, hy - 8, cw, ch + 12); x.clip();
      x.strokeStyle = "rgba(239,233,218,0.5)";
      x.fillStyle = "rgba(239,233,218,0.82)";
      x.font = '600 11px "Sofia Sans Extra Condensed Variable", sans-serif';
      x.textAlign = "center";
      const yawDeg = ((-T.yaw % 360) + 360) % 360;
      const span = 70; // degrees visible
      for (let d = -60; d <= 60; d += 5) {
        const deg = Math.round(yawDeg / 5) * 5 + d;
        const delta = deg - yawDeg;
        const px = cx + (delta / span) * (cw / 2);
        const norm = ((deg % 360) + 360) % 360;
        const major = norm % 15 === 0;
        x.beginPath();
        x.moveTo(px, hy + (major ? 2 : 8)); x.lineTo(px, hy + 16);
        x.strokeStyle = "rgba(239,233,218," + (major ? 0.62 : 0.26) + ")";
        x.stroke();
        if (norm % 30 === 0) {
          const names: Record<number, string> = { 0: "С", 90: "В", 180: "Ю", 270: "З" };
          const label = names[norm] || String(norm / 10 | 0);
          x.fillText(label, px, hy - 2);
        }
      }
      x.restore();
      // указатель курса
      x.fillStyle = "#e8a33b";
      x.beginPath(); x.moveTo(cx - 5, hy + 17); x.lineTo(cx + 5, hy + 17); x.lineTo(cx, hy + 11); x.closePath(); x.fill();
      x.font = '600 12px "Martian Mono", monospace';
      x.textAlign = "center";
      x.fillStyle = "rgba(239,233,218,0.85)";
      x.fillText(String(Math.round(yawDeg)).padStart(3, "0") + "°", cx, hy + 41);

      // --- Авиагоризонт в ручных режимах
      if (!hideAuto && (T.mode === "angle" || T.mode === "acro") && !T.crashed) {
        x.save();
        x.translate(cx, cy);
        x.rotate(T.roll);
        const focal = h * 0.95;
        x.strokeStyle = "rgba(239,233,218,0.34)";
        x.lineWidth = 1;
        x.font = '10px "Martian Mono", monospace';
        x.fillStyle = "rgba(239,233,218,0.55)";
        for (const deg of [-30, -20, -10, 0, 10, 20, 30]) {
          const y2 = (T.pitch - (deg * Math.PI) / 180) * focal;
          const half = deg === 0 ? 92 : deg % 20 === 0 ? 66 : 42;
          if (Math.abs(y2) > h * 0.32) continue;
          x.globalAlpha = 0.85 - Math.abs(y2) / (h * 0.5);
          x.beginPath();
          if (deg === 0) { x.moveTo(-half - 30, y2); x.lineTo(-16, y2); x.moveTo(16, y2); x.lineTo(half + 30, y2); }
          else if (deg > 0) { x.moveTo(-half, y2); x.lineTo(-half * 0.62, y2); x.moveTo(half * 0.62, y2); x.lineTo(half, y2); x.moveTo(-half, y2); x.lineTo(-half, y2 + 5); x.moveTo(half, y2); x.lineTo(half, y2 + 5); }
          else { x.moveTo(-half, y2); x.lineTo(-half * 0.62, y2); x.moveTo(half * 0.62, y2); x.lineTo(half, y2); x.moveTo(-half, y2); x.lineTo(-half, y2 - 5); x.moveTo(half, y2); x.lineTo(half, y2 - 5); }
          x.stroke();
          if (deg !== 0 && Math.abs(deg) <= 20) { x.fillText(String(Math.abs(deg)), -half - 18, y2 + 3); x.fillText(String(Math.abs(deg)), half + 4, y2 + 3); }
        }
        x.restore();
        // Силуэт дрона (неподвижный индекс)
        x.strokeStyle = "rgba(232,163,59,0.88)"; x.lineWidth = 1.6;
        x.beginPath();
        x.moveTo(cx - 34, cy); x.lineTo(cx - 12, cy); x.lineTo(cx - 6, cy + 6);
        x.moveTo(cx + 34, cy); x.lineTo(cx + 12, cy); x.lineTo(cx + 6, cy + 6);
        x.stroke();
      }

      // Маленький прицел в кино-режиме
      if (T.mode === "cine" && !T.crashed) {
        x.strokeStyle = "rgba(239,233,218,0.42)"; x.lineWidth = 1;
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 2;
          x.beginPath(); x.moveTo(cx + Math.cos(a) * 9, cy + Math.sin(a) * 9); x.lineTo(cx + Math.cos(a) * 15, cy + Math.sin(a) * 15); x.stroke();
        }
        x.fillStyle = "rgba(232,163,59,0.85)";
        x.fillRect(cx - 1, cy - 1, 2, 2);
      }

      // Полоса высоты справа от центра (приборная шкала высоты)
      if (!hideAuto || T.mode !== "cine") {
        const bx = cx + 170, bh = 160, t = Math.max(0, Math.min(1, T.agl / 60));
        x.strokeStyle = "rgba(239,233,218,0.25)"; x.lineWidth = 1;
        x.beginPath(); x.moveTo(bx, cy - bh / 2); x.lineTo(bx, cy + bh / 2); x.stroke();
        for (let i = 0; i <= 6; i++) {
          const yy = cy + bh / 2 - (i / 6) * bh;
          x.beginPath(); x.moveTo(bx, yy); x.lineTo(bx + (i % 3 === 0 ? 8 : 4), yy); x.stroke();
        }
        const yy = cy + bh / 2 - t * bh;
        x.fillStyle = T.agl < 3 ? "#dc4c2e" : "#e8a33b";
        x.fillRect(bx - 2, yy - 1.5, 14, 3);
      }

      if (now - lastTxt > 85) {
        lastTxt = now;
        const set = (r: RefObject<HTMLElement | null>, v: string) => { if (r.current && r.current.textContent !== v) r.current.textContent = v; };
        set(spd, String(Math.round(T.speed)));
        set(agl, (T.agl < 10 ? T.agl.toFixed(1) : T.agl.toFixed(0)));
        set(asl, (T.asl >= 0 ? "+" : "") + T.asl.toFixed(0));
        const km = T.dist / 1000;
        set(dist, km < 1 ? Math.round(T.dist).toString() : km.toFixed(2));
        set(best, (T.best / 1000).toFixed(2) + " км");
        const sec = Math.floor(T.time), mm = String(Math.floor(sec / 60)).padStart(2, "0"), ss = String(sec % 60).padStart(2, "0");
        set(tim, `${mm}:${ss}`);
        const cs = Math.floor((T.time % 1) * 10);
        set(tc, `00:${mm}:${ss}.${cs}`);
        set(vol, T.volts.toFixed(1) + " В");
        if (thr.current) thr.current.style.height = Math.max(3, Math.min(100, T.thr * 100)) + "%";
        const lqv = Math.max(0, Math.min(100, Math.round(T.lq)));
        if (lq.current) lq.current.style.transform = `scaleX(${lqv / 100})`;
        set(lqt, lqv + "%");
        if (prox.current) {
          const on = T.prox < 2.6 && !T.crashed;
          prox.current.style.opacity = on ? String(0.45 + 0.55 * Math.abs(Math.sin(now * 0.012))) : "0";
        }
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [gRef, visible, clean]);

  if (!visible || clean) return null;
  const tmode = gRef.current?.tele?.mode ?? "cine";
  const auto = gRef.current?.drone?.auto ?? true;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 hud-shadow">
      <div className="vignette absolute inset-0" />
      <canvas ref={cv} className="absolute inset-0 w-full h-full" />

      {/* Верх-лево: запись и режим */}
      <div className="absolute left-10 top-8 flex flex-col gap-1.5">
        <div className="flex items-center gap-2 mono text-[12px] tracking-wider">
          <span className="rec-dot inline-block h-2.5 w-2.5 rounded-full bg-[#dc4c2e]" />
          <span className="font-semibold">REC</span>
          <span ref={tc} className="mono text-[var(--ink)]">00:00:00.0</span>
        </div>
        <div className="flex items-center gap-2 mt-1">
          <span className="mono text-[11px] font-semibold tracking-[0.16em] px-2 py-0.5 border border-[rgba(239,233,218,0.4)] bg-black/20">
            {auto ? "АВТОПИЛОТ" : tmode === "cine" ? "КИНО" : tmode === "angle" ? "ГОРИЗОНТ" : "АКРО"}
          </span>
          <span className="label hide-mob">ПОТОК · ∞</span>
        </div>
      </div>

      {/* Верх-право: связь */}
      <div className="absolute right-10 top-8 flex flex-col items-end gap-1.5">
        <div className="mono text-[11px] tracking-widest text-[var(--ink-soft)]">
          КАНАЛ АНАЛОГ · 5.8 ГГц
        </div>
        <div className="flex items-center gap-2">
          <span ref={lqt} className="mono text-[12px]">99%</span>
          <div className="w-20 h-2 border border-[rgba(239,233,218,0.45)] bg-black/25 overflow-hidden">
            <div ref={lq} className="h-full w-full bg-[var(--amber)] origin-left" />
          </div>
        </div>
      </div>

      {/* Предупреждение о близости */}
      <div ref={prox} className="absolute left-1/2 top-[28%] -translate-x-1/2 opacity-0 transition-opacity">
        <div className="mono text-[11px] tracking-[0.32em] px-3 py-1 border border-[var(--alert)] text-[var(--alert)] bg-black/30">БЛИЗОСТЬ</div>
      </div>

      {/* Низ-лево: скорость и высоты */}
      <div className="absolute left-11 bottom-13 flex items-end gap-4">
        <div className="relative w-[3px] h-[86px] bg-white/15 overflow-hidden">
          <div ref={thr} className="absolute bottom-0 left-0 w-full bg-[var(--amber)]" style={{ height: "50%" }} />
        </div>
        <div>
          <div className="flex items-baseline gap-2">
            <span ref={spd} className="disp text-[74px] leading-none font-bold tracking-tight">0</span>
            <span className="mono text-[11px] text-[var(--ink-soft)]">КМ/Ч</span>
          </div>
          <div className="mt-3 flex gap-6 mono text-[12px]">
            <div>
              <span className="label block mb-0.5">НАД ЗЕМЛЁЙ</span>
              <span><b ref={agl} className="text-[15px]">0</b> м</span>
            </div>
            <div className="hide-mob">
              <span className="label block mb-0.5">НУЛЬ У.М.</span>
              <span><b ref={asl} className="text-[15px]">+0</b> м</span>
            </div>
          </div>
        </div>
      </div>

      {/* Низ-право: дистанция (главный счётчик бесконечности) */}
      <div className="absolute right-11 bottom-13 text-right">
        <div className="label mb-1">ПУТЬ БЕЗ КОНЦА</div>
        <div className="flex items-baseline justify-end gap-2">
          <span ref={dist} className="disp text-[54px] leading-none font-bold text-[var(--amber)]">0</span>
          <span className="mono text-[11px] text-[var(--ink-soft)]">м / км</span>
        </div>
        <div className="mt-2 mono text-[11.5px] text-[var(--ink-soft)]">
          ЛУЧШИЙ <b ref={best} className="text-[var(--ink)]">0.00 км</b>
          <span className="mx-2 text-[var(--ink-faint)]">|</span>
          <b ref={tim} className="text-[var(--ink)]">00:00</b>
        </div>
        <div className="mt-1 mono text-[11px] text-[var(--ink-faint)]">АКБ <span ref={vol}>25.2 В</span></div>
      </div>
    </div>
  );
}
