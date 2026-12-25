import { useRef, useState } from "react";
import type { Game } from "../game/game";

/** Два сенсорных стика для телефонов и планшетов */
export default function TouchPads({ gRef, onPause, onPhoto }: { gRef: React.RefObject<Game | null>; onPause: () => void; onPhoto?: () => void }) {
  const [l, setL] = useState<{ x: number; y: number } | null>(null);
  const [r, setR] = useState<{ x: number; y: number } | null>(null);
  const ids = useRef<{ l?: number; r?: number }>({});

  const pad = (side: "l" | "r") => {
    const cur = side === "l" ? l : r;
    const upd = (e: React.PointerEvent<HTMLDivElement>) => {
      const r0 = e.currentTarget.getBoundingClientRect();
      const nx = Math.max(-1, Math.min(1, ((e.clientX - r0.left) / r0.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, ((e.clientY - r0.top) / r0.height - 0.5) * 2));
      const g = gRef.current;
      if (g) { g.input.touch.on = true; if (side === "l") { g.input.touch.lx = nx; g.input.touch.ly = ny; } else { g.input.touch.rx = nx; g.input.touch.ry = ny; } }
      if (side === "l") setL({ x: nx, y: ny }); else setR({ x: nx, y: ny });
    };
    return (
      <div
        className="pointer-events-auto absolute bottom-28 h-36 w-36 rounded-full border border-white/25 bg-black/20"
        style={{ [side === "l" ? "left" : "right"]: 24, touchAction: "none" }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); ids.current[side] = e.pointerId; upd(e); }}
        onPointerMove={(e) => { if (ids.current[side] === e.pointerId) upd(e); }}
        onPointerUp={(e) => {
          if (ids.current[side] !== e.pointerId) return;
          ids.current[side] = undefined;
          const g = gRef.current;
          if (g) { if (side === "l") { g.input.touch.lx = 0; g.input.touch.ly = 0; } else { g.input.touch.rx = 0; g.input.touch.ry = 0; } }
          if (ids.current.l === undefined && ids.current.r === undefined && g) g.input.touch.on = false;
          if (side === "l") setL(null); else setR(null);
        }}
      >
        <div className="pointer-events-none absolute h-12 w-12 rounded-full bg-[var(--amber)]/75 -translate-x-1/2 -translate-y-1/2"
          style={{ left: cur ? 72 + cur.x * 44 : 72, top: cur ? 72 + cur.y * 44 : 72 }} />
      </div>
    );
  };
  return (
    <div className="pointer-events-none fixed inset-0 z-30">
      {pad("l")}
      {pad("r")}
      {onPhoto && (
        <button
          onClick={onPhoto}
          className="pointer-events-auto absolute right-28 top-24 mono text-[11px] px-3.5 py-2 bg-black/45 border border-white/30 text-[var(--ink)] flex items-center gap-1.5 active:bg-[var(--amber)] active:text-black"
        >
          <span className="inline-block h-2 w-2 rounded-full bg-[var(--amber)]" />
          ФОТО
        </button>
      )}
      <button onClick={onPause} className="pointer-events-auto absolute right-6 top-24 mono text-[11px] px-3 py-2 bg-black/45 border border-white/30 text-[var(--ink)]">ПАУЗА</button>
    </div>
  );
}
