import { useEffect, useRef, useState } from "react";

/**
 * Rolling-digit odometer (hand-rolled NumberFlow pattern): each digit is a
 * 0-9 column translated to the active row; non-digits render as separators.
 * Tabular width comes from the .odo styles; reduced-motion kills the roll.
 */
export function Odometer({ value, className = "" }: { value: string; className?: string }) {
  const [display, setDisplay] = useState(value);
  const raf = useRef(0);
  useEffect(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setDisplay(value));
    return () => cancelAnimationFrame(raf.current);
  }, [value]);

  return (
    <span className={`odo ${className}`} aria-label={display}>
      {display.split("").map((ch, i) =>
        /\d/.test(ch) ? (
          <span className="digit" key={i} aria-hidden="true">
            <span style={{ transform: `translateY(-${Number(ch)}em)` }}>
              {Array.from({ length: 10 }, (_, d) => (
                <i key={d}>{d}</i>
              ))}
            </span>
          </span>
        ) : (
          <span className="sepchar" key={i} aria-hidden="true">{ch}</span>
        )
      )}
    </span>
  );
}

/** Count-up for hero stats: eases to the target once visible. */
export function CountUp({ to, decimals = 0, duration = 1200 }: { to: number; decimals?: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [val, setVal] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setVal(to);
      return;
    }
    let started = false;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting || started) return;
      started = true;
      const t0 = performance.now();
      const tick = (t: number) => {
        const p = Math.min(1, (t - t0) / duration);
        const eased = 1 - Math.pow(1 - p, 4); // quart-out
        setVal(to * eased);
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [to, duration]);
  return <span ref={ref}>{val.toFixed(decimals)}</span>;
}
