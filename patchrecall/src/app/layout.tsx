import type { Metadata } from "next";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/newsreader/400.css";
import "@fontsource/newsreader/500.css";
import "lenis/dist/lenis.css";
import { SmoothScroll } from "@/components/smooth-scroll";
import "./globals.css";
import "./workspace.css";
import "./apple-workspace.css";
import "./studio-workspace.css";
import "./details.css";
import "./landing.css";
import "./workspace-skin.css";
export const metadata: Metadata = { title: "AutomateCLI — automated fixes for bugs, vulnerabilities and open issues", description: "AutomateCLI picks up a bug report, a review finding or an open GitHub issue, writes the patch in an isolated worktree and proves it with checks before and after and a review bound to the exact commit." };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" data-theme="dark" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: `(function(){try{var t=localStorage.getItem('automatecli.theme');document.documentElement.dataset.theme=t==='light'?'light':t==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):'dark'}catch(e){}})()` }} /></head><body><SmoothScroll />{children}</body></html>;
}
