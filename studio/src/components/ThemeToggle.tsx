import { useEffect, useState } from "react";

/**
 * Three-state theme control: System → Light → Dark → System. Default is
 * System, which tracks the OS via the CSS `prefers-color-scheme` media query
 * (no `data-theme` attribute). Picking Light/Dark writes `data-theme` on the
 * root and persists the choice; the anti-flash script in index.html replays it
 * on the next load before first paint.
 */
type Pref = "system" | "light" | "dark";
const KEY = "mandate-theme";
const ORDER: Pref[] = ["system", "light", "dark"];

function read(): Pref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function apply(pref: Pref) {
  const root = document.documentElement;
  if (pref === "system") delete root.dataset.theme;
  else root.dataset.theme = pref;
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* private mode — in-memory only */
  }
}

const ICON: Record<Pref, string> = { system: "◐", light: "☀", dark: "☾" };
const LABEL: Record<Pref, string> = { system: "Theme: system", light: "Theme: light", dark: "Theme: dark" };

export function ThemeToggle() {
  const [pref, setPref] = useState<Pref>(read);

  useEffect(() => {
    apply(pref);
  }, [pref]);

  const next = () => setPref((p) => ORDER[(ORDER.indexOf(p) + 1) % ORDER.length]);

  return (
    <button className="theme-toggle" onClick={next} title={`${LABEL[pref]} — click to change`} aria-label={LABEL[pref]}>
      <span aria-hidden="true">{ICON[pref]}</span>
    </button>
  );
}
