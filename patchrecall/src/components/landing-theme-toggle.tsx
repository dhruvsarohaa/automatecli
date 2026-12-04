"use client";

import { useEffect, useState } from "react";
import { MoonStars, Sun } from "@phosphor-icons/react/dist/ssr";

/* Same storage key and attribute as the workspace's ThemeControl, so the choice carries over. */
const key = "automatecli.theme";

type Theme = "light" | "dark";

const current = (): Theme => document.documentElement.dataset.theme === "light" ? "light" : "dark";

/** One-click light/dark switch for the landing page. Both icons render; CSS shows the one for the other mode. */
export function LandingThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    setTheme(current());
    const observer = new MutationObserver(() => setTheme(current()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  function toggle() {
    const root = document.documentElement;
    const next: Theme = current() === "light" ? "dark" : "light";
    // Colours ease across for the switch only, so hovers keep their own quick timing.
    root.classList.add("lp-theming");
    window.setTimeout(() => root.classList.remove("lp-theming"), 500);
    root.dataset.theme = next;
    try { localStorage.setItem(key, next); } catch { /* The choice still applies for this visit. */ }
    setTheme(next);
  }

  const label = theme === null ? "Switch colour theme" : theme === "light" ? "Switch to dark mode" : "Switch to light mode";
  return <button type="button" className="lp-theme" onClick={toggle} aria-label={label} title={label}>
    <MoonStars className="lp-theme-moon" size={18} aria-hidden="true" />
    <Sun className="lp-theme-sun" size={18} aria-hidden="true" />
  </button>;
}
