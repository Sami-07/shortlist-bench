"use client";

import { useEffect, useRef } from "react";

// Counts up to the value once on load. The server renders the final value, so it reads right
// without JavaScript, and screen readers get only the final value.
export function AnimatedNumber({ value, format }: { value: number; format?: Intl.NumberFormatOptions }) {
  const ref = useRef<HTMLSpanElement>(null);
  const formatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0, ...format });
  const text = formatter.format(value);

  useEffect(() => {
    const element = ref.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const started = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, now - started) / 900);
      element.textContent = formatter.format(value * (1 - (1 - progress) ** 3));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    let frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // Runs once: the value never changes after the server renders it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <span ref={ref} aria-hidden="true">
        {text}
      </span>
      <span className="sr-only">{text}</span>
    </>
  );
}
