import type { Metadata } from "next";
import { HostedConsole } from "@/components/hosted-console";
import "./hosted.css";

export const metadata: Metadata = {
  title: "Hosted workspaces | AutomateCLI",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function HostedPage() {
  return <HostedConsole />;
}
