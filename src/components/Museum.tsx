import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { createMuseum, type MuseumHandle, type MuseumState } from "@/lib/museum/museum";
import type { Exhibit } from "@/lib/museum/map";
import { experimentById } from "@/data/experiments";

interface MuseumProps {
  className?: string;
}

/**
 * The explorable ASCII museum. Keys work as soon as it is on screen; a click
 * on an exhibit opens its plaque, a click on the floor walks there. E opens
 * the nearest piece, Esc closes it.
 */
export const Museum = ({ className }: MuseumProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<MuseumHandle | null>(null);
  const [near, setNear] = useState<Exhibit | null>(null);
  const [open, setOpen] = useState<Exhibit | null>(null);
  const openRef = useRef<Exhibit | null>(null);
  openRef.current = open;
  const nearRef = useRef<Exhibit | null>(null);
  nearRef.current = near;

  useEffect(() => {
    if (!canvasRef.current) return;
    const h = createMuseum(canvasRef.current, {
      onState: (s: MuseumState) => setNear(s.near),
    });
    h.setFocused(true);
    handleRef.current = h;
    // frame time probe: `__museumFrameMs()` in the console reports ms of work per frame
    (window as unknown as { __museumFrameMs?: () => number }).__museumFrameMs = () => h.frameMs();
    return () => {
      h.dispose();
      handleRef.current = null;
    };
  }, []);

  // the plaque takes the keys while it is open
  useEffect(() => {
    handleRef.current?.setFocused(!open);
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && openRef.current) {
        setOpen(null);
        e.preventDefault();
      } else if ((e.key === "e" || e.key === "E" || e.key === "Enter") && !openRef.current && nearRef.current) {
        setOpen(nearRef.current);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const h = handleRef.current;
    if (!h) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const hit = h.exhibitAt(px, py);
    if (hit) {
      setOpen(hit);
      return;
    }
    const p = h.floorAt(px, py);
    if (p) h.walkTo(p.x, p.y);
  }, []);

  const piece = open ? experimentById(open.id) : null;

  return (
    <div className={cn("relative flex h-full w-full select-none flex-col", className)}>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-label="ASCII museum. Use W A S D or the arrow keys to walk, E to read about the nearest piece."
          className="block h-full w-full cursor-pointer outline-none"
          onPointerDown={onPointerDown}
        />
      </div>
      <div className="flex h-8 shrink-0 items-center justify-between gap-4 border-t border-border px-4 text-mono text-[10px] uppercase tracking-widest text-muted-foreground md:px-6">
        <span>WASD / arrows to move · click a piece or press E to read · Esc to close</span>
        <span aria-live="polite" className="max-w-[60%] text-right normal-case tracking-normal text-foreground/80">
          {near ? (
            <>
              <span className="uppercase tracking-widest">{near.index} · {near.title}</span>
              <span className="hidden md:inline"> — {near.blurb}</span>
            </>
          ) : (
            ""
          )}
        </span>
      </div>

      {piece && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="museum-plaque-title"
          className="absolute inset-0 z-20 flex items-center justify-center bg-[#0C0C0C]/70 p-6 backdrop-blur-sm"
          onPointerDown={(e) => e.target === e.currentTarget && setOpen(null)}
        >
          <div className="relative w-full max-w-2xl border border-border bg-[#0C0C0C] p-6 md:p-8">
            <button
              type="button"
              aria-label="Close"
              onClick={() => setOpen(null)}
              className="absolute right-4 top-4 text-muted-foreground transition-colors duration-300 hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
            <h2 id="museum-plaque-title" className="text-display text-2xl md:text-3xl font-bold tracking-tight mb-4">
              <span className="text-accent text-mono text-xs align-top mr-3">{piece.index}</span>
              {piece.title}
            </h2>
            <p className="text-muted-foreground leading-relaxed mb-6">{piece.description}</p>
            <dl className="border-t border-border mb-6">
              {piece.notes.map(([k, v]) => (
                <div key={k} className="grid grid-cols-[6rem_1fr] gap-4 py-3 border-b border-border">
                  <dt className="text-mono text-xs uppercase tracking-widest text-muted-foreground">{k}</dt>
                  <dd className="text-sm text-foreground/85 leading-relaxed">{v}</dd>
                </div>
              ))}
            </dl>
            <a
              href={piece.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-mono text-xs uppercase tracking-widest text-foreground hover:text-accent transition-colors duration-300"
            >
              View source <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
