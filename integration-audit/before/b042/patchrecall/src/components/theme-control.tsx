"use client";
import { useEffect, useState } from "react";
import { MoonStars, Sun, Desktop } from "@phosphor-icons/react";

type Theme = "dark" | "light" | "system";
const key = "automatecli.theme";
export function ThemeControl() {
  const [theme, setTheme] = useState<Theme>("light");
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    function sync() {
      let next: Theme = "light";
      try { const saved = localStorage.getItem(key); if (saved === "light" || saved === "system" || saved === "dark") next = saved; } catch { /* Browser storage can be disabled. */ }
      setTheme(next);
      document.documentElement.dataset.theme = next === "system" ? media.matches ? "dark" : "light" : next;
    }
    sync(); media.addEventListener("change", sync); window.addEventListener("storage", sync);
    return () => { media.removeEventListener("change", sync); window.removeEventListener("storage", sync); };
  }, []);
  const Icon = theme === "light" ? Sun : theme === "system" ? Desktop : MoonStars;
  return <label className="theme-control" title="Color theme"><Icon size={16} weight="regular" /><span className="sr-only">Color theme</span><select aria-label="Color theme" value={theme} onChange={event => {
    const next = event.target.value as Theme; setTheme(next);
    document.documentElement.dataset.theme = next === "system" ? matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" : next;
    try { localStorage.setItem(key, next); } catch { /* The selected theme still works for this session. */ }
  }}><option value="dark">Dark</option><option value="light">Light</option><option value="system">System</option></select></label>;
}
