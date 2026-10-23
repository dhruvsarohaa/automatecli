import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { git } from "./process";
import type { Project, Run } from "./types";

export interface ProjectOverview {
  projectId: string;
  projectName: string;
  commitSha: string;
  readme: {
    present: boolean;
    excerpt: string;
    commitSha: string;
    sourceLabel: string;
    filePath?: string;
  };
  detected: {
    language: string;
    toolchain: string;
    testCommand: string;
    setupCommand?: string;
    scripts?: Record<string, string>;
    sourceLabel: string;
  };
  acceptedConventions: {
    count: number;
    conventions: {
      id: string;
      note: string;
      commitSha?: string;
      createdAt: string;
      sourceLabel: string;
    }[];
    sourceLabel: string;
  };
  suggestedQuestions: string[];
}

export function cleanReadmeExcerpt(text: string, maxLength = 900): string {
  if (!text || typeof text !== "string") return "";
  // Strip markdown badges [![...](...)]
  let cleaned = text.replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, "");
  cleaned = cleaned.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  // Strip raw HTML tags
  cleaned = cleaned.replace(/<[^>]+>/g, "");
  // Normalize whitespace & filter empty lines
  const lines = cleaned.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const content = lines.join("\n\n");
  if (content.length <= maxLength) return content;
  return content.slice(0, maxLength).trim() + "…";
}

export async function buildProjectOverview(
  project: Project,
  runs: Run[] = [],
  fileReader?: (filePath: string) => Promise<string>
): Promise<ProjectOverview> {
  const read = fileReader || (async (p: string) => readFile(p, "utf8"));

  // 1. Get HEAD commit SHA
  let commitSha = "HEAD";
  try {
    const head = (await git(project.path, ["rev-parse", "HEAD"])).trim();
    if (head && !head.startsWith("fatal")) commitSha = head;
  } catch {
    commitSha = "local-head";
  }

  // 2. Read README
  let readmePresent = false;
  let readmeExcerpt = "No README file was found in the repository root.";
  let readmeFile: string | undefined;

  for (const candidate of ["README.md", "README", "readme.md", "Readme.md", "README.txt"]) {
    const fullPath = path.join(project.path, candidate);
    if (existsSync(fullPath)) {
      try {
        const raw = await read(fullPath);
        if (raw.trim()) {
          readmePresent = true;
          readmeFile = candidate;
          readmeExcerpt = cleanReadmeExcerpt(raw);
          break;
        }
      } catch {
        // continue
      }
    }
  }

  // 3. Read package.json scripts if available
  let scripts: Record<string, string> | undefined;
  const pkgPath = path.join(project.path, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(await read(pkgPath));
      if (pkg.scripts && typeof pkg.scripts === "object") {
        scripts = pkg.scripts;
      }
    } catch {
      // ignore
    }
  }

  // 4. Test command and toolchain
  const testCommand = project.checks && project.checks.length > 0
    ? `${project.checks[0].command} ${project.checks[0].args.join(" ")}`.trim()
    : "No validation command configured";

  const setupCommand = project.setup && project.setup.length > 0
    ? `${project.setup[0].command} ${project.setup[0].args.join(" ")}`.trim()
    : undefined;

  // 5. Accepted conventions
  const conventions: ProjectOverview["acceptedConventions"]["conventions"] = [];
  const projectRuns = runs.filter(r => r && r.projectId === project.id && Boolean(r.memoryNote));
  for (const r of projectRuns) {
    if (r.memoryNote) {
      conventions.push({
        id: r.id,
        note: r.memoryNote,
        commitSha: r.candidateSha || r.baseSha,
        createdAt: r.updatedAt || r.createdAt,
        sourceLabel: "Accepted by you",
      });
    }
  }

  return {
    projectId: project.id,
    projectName: project.name,
    commitSha,
    readme: {
      present: readmePresent,
      excerpt: readmeExcerpt,
      commitSha: commitSha.slice(0, 12),
      sourceLabel: "From README",
      filePath: readmeFile,
    },
    detected: {
      language: project.language || "Unknown",
      toolchain: project.runtime?.toolchain || "Custom commands",
      testCommand,
      setupCommand,
      scripts,
      sourceLabel: "Detected from repo",
    },
    acceptedConventions: {
      count: conventions.length,
      conventions,
      sourceLabel: "Accepted by you",
    },
    suggestedQuestions: [
      "What conventions have been accepted?",
      "What test commands and scripts are configured?",
      "How is this project structured?",
    ],
  };
}
