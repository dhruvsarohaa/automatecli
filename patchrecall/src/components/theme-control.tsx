"use client";
import { useEffect, useRef, useState } from "react";
import { CaretDown, Check, MoonStars, Sun, Desktop } from "@phosphor-icons/react";

type Theme = "dark" | "light" | "system";
const key = "automatecli.theme";
export function ThemeControl() {
  const [theme, setTheme] = useState<Theme>("light");
  const [open, setOpen] = useState(false);
  const controlRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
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
  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (!controlRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", onKeyDown); };
  }, [open]);
  const Icon = theme === "light" ? Sun : theme === "system" ? Desktop : MoonStars;
  function selectTheme(next: Theme) {
    setTheme(next);
    document.documentElement.dataset.theme = next === "system" ? matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" : next;
    try { localStorage.setItem(key, next); } catch { /* The selected theme still works for this session. */ }
    setOpen(false);
    triggerRef.current?.focus();
  }
  const options: { value: Theme; label: string; icon: typeof Sun }[] = [
    { value: "light", label: "Light", icon: Sun },
    { value: "dark", label: "Dark", icon: MoonStars },
    { value: "system", label: "System", icon: Desktop },
  ];
  return <div className="theme-control" ref={controlRef}>
    <button ref={triggerRef} type="button" className="theme-trigger" aria-label={`Color theme: ${theme}`} aria-expanded={open} aria-controls="theme-options" onClick={() => setOpen(value => !value)}>
      <Icon size={16} weight="regular" /><span>{options.find(option => option.value === theme)?.label}</span><CaretDown size={14} weight="regular" />
    </button>
    {open && <div className="theme-options" id="theme-options" role="group" aria-label="Color theme options">
      {options.map(option => <button key={option.value} type="button" aria-pressed={theme === option.value} onClick={() => selectTheme(option.value)}>
        <option.icon size={16} weight="regular" /><span>{option.label}</span>{theme === option.value && <Check size={16} weight="regular" />}
      </button>)}
    </div>}
  </div>;
}
