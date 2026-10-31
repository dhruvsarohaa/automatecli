import type { Metadata } from "next";
import "@fontsource/ibm-plex-mono/400.css";
import "./globals.css";
import "./workspace.css";
import "./apple-workspace.css";
import "./studio-workspace.css";
import "./details.css";
export const metadata: Metadata = { title: "AutomateCLI — repair, review, remember", description: "AI-assisted code repair, review, testing, and project memory." };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" data-theme="light" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: `(function(){try{var t=localStorage.getItem('automatecli.theme');document.documentElement.dataset.theme=t==='dark'?'dark':t==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):'light'}catch(e){}})()` }} /></head><body>{children}</body></html>;
}
