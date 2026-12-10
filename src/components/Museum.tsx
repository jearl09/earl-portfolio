import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { createMuseum, type MuseumHandle, type MuseumState } from "@/lib/museum/museum";

interface MuseumProps {
  className?: string;
}

/**
 * The explorable ASCII museum. Keys are only read after the visitor clicks
 * the canvas or presses Enter on the overlay; Esc hands them back.
 */
export const Museum = ({ className }: MuseumProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRef = useRef<MuseumHandle | null>(null);
  const [entered, setEntered] = useState(false);
  const [near, setNear] = useState<MuseumState["near"]>(null);

  useEffect(() => {
    if (!canvasRef.current) return;
    const h = createMuseum(canvasRef.current, {
      onState: (s) => setNear(s.near),
    });
    handleRef.current = h;
    return () => {
      h.dispose();
      handleRef.current = null;
    };
  }, []);

  const enter = useCallback(() => {
    setEntered(true);
    handleRef.current?.setFocused(true);
    canvasRef.current?.focus();
  }, []);
  const leave = useCallback(() => {
    setEntered(false);
    handleRef.current?.setFocused(false);
  }, []);

  useEffect(() => {
    if (!entered) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") leave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entered, leave]);

  return (
    <div className={cn("relative h-full w-full select-none", className)}>
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="ASCII museum. Use W A S D or the arrow keys to walk."
        className="block h-full w-full outline-none"
        onPointerDown={enter}
        onBlur={leave}
      />
      {!entered && (
        <div className="absolute inset-0 flex items-end justify-center pb-12 md:pb-16">
          <button
            type="button"
            onClick={enter}
            onKeyDown={(e) => e.key === "Enter" && enter()}
            className="pointer-events-auto border border-foreground/40 bg-[#0C0C0C]/80 px-6 py-3 text-mono text-xs uppercase tracking-widest text-foreground backdrop-blur-sm transition-colors duration-300 hover:border-accent hover:text-accent"
          >
            Enter museum
          </button>
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between px-4 pb-3 text-mono text-[10px] uppercase tracking-widest text-muted-foreground md:px-6">
        <span>{entered ? "WASD / arrows to move · E to inspect · Esc to leave" : "Click to enter"}</span>
        <span aria-live="polite" className="text-foreground/80">
          {near ? `${near.index} · ${near.title}` : ""}
        </span>
      </div>
    </div>
  );
};
