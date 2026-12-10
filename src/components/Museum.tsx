import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { createMuseum, viewpoint, type MuseumHandle, type MuseumState, type Rect } from "@/lib/museum/museum";
import { MUSEUM_MAP, type Exhibit } from "@/lib/museum/map";
import { experimentById } from "@/data/experiments";
import { BlackHole } from "./BlackHole";

interface MuseumProps {
  className?: string;
}

const VOID_MS = 700;
const DOOR = MUSEUM_MAP.exhibits.find((e) => e.kind === "door") ?? null;

/**
 * The explorable ASCII museum. Keys work as soon as it is on screen; a click
 * on an exhibit opens its plaque, a click on the floor walks there. E opens
 * the nearest piece (or enters the black hole doorway), Esc closes it.
 */
export const Museum = ({ className }: MuseumProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<MuseumHandle | null>(null);
  const [near, setNear] = useState<Exhibit | null>(null);
  const [atDoor, setAtDoor] = useState(false);
  const [open, setOpen] = useState<Exhibit | null>(null);
  const [voidRoom, setVoidRoom] = useState<{ from: Rect; phase: "in" | "open" | "out" } | null>(null);
  const openRef = useRef<Exhibit | null>(null);
  openRef.current = open;
  const nearRef = useRef<Exhibit | null>(null);
  nearRef.current = near;
  const atDoorRef = useRef(false);
  atDoorRef.current = atDoor;
  const voidRef = useRef(voidRoom);
  voidRef.current = voidRoom;
  const holdRef = useRef(0);

  const enterVoid = useCallback(() => {
    const h = handleRef.current;
    if (!h || voidRef.current) return;
    const from = h.doorRect();
    if (!from) return;
    h.setHidden(true);
    h.setFocused(false);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setVoidRoom({ from, phase: reduced ? "open" : "in" });
    if (!reduced) window.setTimeout(() => setVoidRoom((v) => (v && v.phase === "in" ? { ...v, phase: "open" } : v)), 30);
  }, []);

  const leaveVoid = useCallback(() => {
    const h = handleRef.current;
    const v = voidRef.current;
    if (!h || !v || v.phase === "out") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const done = () => {
      setVoidRoom(null);
      if (DOOR) {
        const p = viewpoint(DOOR);
        h.placeAt(p.x, p.y, "s");
      }
      h.setHidden(false);
      h.setFocused(true);
    };
    if (reduced) done();
    else {
      setVoidRoom({ ...v, phase: "out" });
      window.setTimeout(done, VOID_MS);
    }
  }, []);

  useEffect(() => {
    if (!canvasRef.current) return;
    const h = createMuseum(canvasRef.current, {
      onState: (s: MuseumState) => {
        setNear(s.near);
        setAtDoor(s.atDoor);
      },
      onEnterDoor: () => enterVoid(),
    });
    h.setFocused(true);
    handleRef.current = h;
    // frame time probe: `__museumFrameMs()` in the console reports ms of work per frame
    const w = window as unknown as { __museumFrameMs?: () => number; __museumScene?: () => string; __museumState?: () => MuseumState; __museum?: MuseumHandle };
    w.__museum = h;
    w.__museumFrameMs = () => h.frameMs();
    w.__museumScene = () => h.scenePng();
    w.__museumState = () => ({ ...h.state });
    return () => {
      h.dispose();
      handleRef.current = null;
    };
  }, [enterVoid]);

  // the plaque takes the keys while it is open
  useEffect(() => {
    if (!voidRef.current) handleRef.current?.setFocused(!open);
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (voidRef.current) {
        if (e.key === "Escape") {
          leaveVoid();
          e.preventDefault();
        } else if ((e.code === "KeyS" || e.code === "ArrowDown") && !holdRef.current) {
          // hold for about a second to walk back out
          holdRef.current = window.setTimeout(() => {
            holdRef.current = 0;
            leaveVoid();
          }, 900);
          e.preventDefault();
        }
        return;
      }
      if (e.key === "Escape" && openRef.current) {
        setOpen(null);
        e.preventDefault();
      } else if ((e.key === "e" || e.key === "E" || e.key === "Enter") && !openRef.current) {
        if (atDoorRef.current) enterVoid();
        else if (nearRef.current) setOpen(nearRef.current);
        e.preventDefault();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if ((e.code === "KeyS" || e.code === "ArrowDown") && holdRef.current) {
        window.clearTimeout(holdRef.current);
        holdRef.current = 0;
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onUp);
    };
  }, [enterVoid, leaveVoid]);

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

  // the void room opens out of the doorway and closes back into it
  let voidStyle: React.CSSProperties | undefined;
  if (voidRoom && canvasRef.current) {
    const fw = canvasRef.current.clientWidth, fh = canvasRef.current.clientHeight;
    const r = voidRoom.from;
    const small = `inset(${r.y0.toFixed(1)}px ${(fw - r.x1).toFixed(1)}px ${(fh - r.y1).toFixed(1)}px ${r.x0.toFixed(1)}px)`;
    voidStyle = {
      clipPath: voidRoom.phase === "open" ? "inset(0px 0px 0px 0px)" : small,
      transition: `clip-path ${VOID_MS}ms cubic-bezier(0.2, 0.7, 0.2, 1)`,
    };
  }

  return (
    <div ref={frameRef} className={cn("relative flex h-full w-full select-none flex-col", className)}>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-label="ASCII museum. Use W A S D or the arrow keys to walk, E to read about the nearest piece or to enter the doorway."
          className="block h-full w-full cursor-pointer outline-none"
          onPointerDown={onPointerDown}
        />
        {voidRoom && (
          <div
            role="region"
            aria-label="The void room: the black hole, full size. Press Escape or hold S to walk back out."
            className="absolute inset-0 z-30 overflow-hidden bg-[#0C0C0C]"
            style={voidStyle}
          >
            <BlackHole />
          </div>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center justify-between gap-4 border-t border-border px-4 text-mono text-[10px] uppercase tracking-widest text-muted-foreground md:px-6">
        <span>{voidRoom ? "Esc or hold S to walk back out" : "WASD / arrows to move · click a piece or press E to read · Esc to close"}</span>
        <span aria-live="polite" className="max-w-[60%] text-right normal-case tracking-normal text-foreground/80">
          {atDoor && !voidRoom ? (
            <span className="uppercase tracking-widest text-accent">Press E to enter the black hole</span>
          ) : near ? (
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
