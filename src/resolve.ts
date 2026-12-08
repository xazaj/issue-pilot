import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import dotenv from "dotenv";

export const GLOBAL_DIR = path.join(os.homedir(), ".issue-pilot");

export type WorkflowSource =
  | { type: "file"; path: string }
  | { type: "directory"; path: string };

function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve the workflow source using a multi-level lookup:
 *   1. Explicit CLI argument (file or directory)
 *   2. ./workflows/ directory
 *   3. ./WORKFLOW.md file
 *   4. ~/.issue-pilot/workflows/ directory
 *   5. ~/.issue-pilot/WORKFLOW.md file
 *
 * Returns the resolved source, or exits with an error message.
 */
export function resolveWorkflowSource(cliArg?: string): WorkflowSource {
  if (cliArg) {
    const resolved = path.resolve(cliArg);
    if (!fs.existsSync(resolved)) {
      console.error(`Workflow path not found: ${resolved}`);
      process.exit(1);
    }
    return isDirectory(resolved)
      ? { type: "directory", path: resolved }
      : { type: "file", path: resolved };
  }

  const cwdDir = path.resolve("workflows");
  if (isDirectory(cwdDir)) return { type: "directory", path: cwdDir };

  const cwdFile = path.resolve("WORKFLOW.md");
  if (fs.existsSync(cwdFile)) return { type: "file", path: cwdFile };

  const globalDir = path.join(GLOBAL_DIR, "workflows");
  if (isDirectory(globalDir)) return { type: "directory", path: globalDir };

  const globalFile = path.join(GLOBAL_DIR, "WORKFLOW.md");
  if (fs.existsSync(globalFile)) return { type: "file", path: globalFile };

  console.error(
    [
      "No workflow source found. Searched:",
      `  1. ${cwdDir}/`,
      `  2. ${cwdFile}`,
      `  3. ${globalDir}/`,
      `  4. ${globalFile}`,
      "",
      "Create a single workflow:",
      "  cp WORKFLOW.example.md WORKFLOW.md",
      "",
      "Or create a workflows directory for multi-workflow mode:",
      "  mkdir workflows && cp WORKFLOW.example.md workflows/triage.md",
      "",
      "Or specify a path:",
      "  issue-pilot /path/to/WORKFLOW.md",
      "  issue-pilot /path/to/workflows/",
    ].join("\n")
  );
  process.exit(1);
}

/**
 * Resolve the workflow file path (backward-compatible, single file only).
 */
export function resolveWorkflowPath(cliArg?: string): string {
  const source = resolveWorkflowSource(cliArg);
  if (source.type === "directory") {
    console.error(
      `Expected a workflow file but found a directory: ${source.path}\n` +
      `Use resolveWorkflowSource() for multi-workflow support.`
    );
    process.exit(1);
  }
  return source.path;
}

/**
 * Load environment variables from .env files.
 * Priority: process env > cwd .env > ~/.issue-pilot/.env
 * (dotenv never overwrites existing variables)
 */
export function loadEnv(): void {
  dotenv.config();
  dotenv.config({ path: path.join(GLOBAL_DIR, ".env") });
}
