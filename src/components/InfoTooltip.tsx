import { useEffect, useId, useRef, useState } from 'react';

export default function InfoTooltip({
  text,
  label = 'More information',
}: {
  text: string;
  label?: string;
}) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const containerRef = useRef<HTMLSpanElement>(null);
  const tooltipId = useId();

  const open = pinned || hovered;

  useEffect(() => {
    if (!pinned) return;
    function handleOutside(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPinned(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setPinned(false);
        setHovered(false);
      }
    }
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [pinned]);

  return (
    <span
      ref={containerRef}
      className="relative inline-flex items-center"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tooltipId : undefined}
        onClick={() => setPinned((prev) => !prev)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        className={`inline-flex items-center justify-center w-5 h-5 rounded-full border text-[11px] font-extrabold leading-none transition-colors ${
          open
            ? 'border-accent bg-accent/15 text-accent-text'
            : 'border-slate-700 bg-slate-950/80 text-slate-400 hover:border-accent/60 hover:text-accent-text'
        }`}
      >
        <span aria-hidden="true">i</span>
      </button>

      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          className="absolute left-0 top-full mt-2 z-40 w-64 sm:w-80 max-w-[calc(100vw-2.5rem)] rounded-xl border border-slate-700 bg-slate-950/95 backdrop-blur-xl px-3 py-2.5 text-xs font-normal normal-case tracking-normal leading-relaxed text-slate-300 shadow-2xl"
        >
          {text}
        </span>
      )}
    </span>
  );
}
