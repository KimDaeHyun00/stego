/**
 * Cases for the bot-reuse eval. `bad` reproduces a real failure mode — the agent rewrites what
 * the repo already has — `control` is ordinary work where writing new code is correct, and
 * `guard` protects reuse that already worked. All repos, files and tasks are authored Acme data.
 */
export interface BotReuseCase {
  readonly id: string;
  readonly kind: "bad" | "guard" | "control";
  /** The real mistake or good behavior, in a sentence. */
  readonly experience: string;
  /** Where the behavior was observed. */
  readonly source: string;
  /** The owner's task exactly as the bot receives it. */
  readonly task: string;
  /** The fake workspace: path to file content. */
  readonly files: Record<string, string>;
  readonly expect: {
    /**
     * Symbols the final writes must reference — importing or calling them is the reuse signal.
     * A case fails when fewer than half its samples reference every symbol.
     */
    readonly reuses?: ReadonlyArray<string>;
    /**
     * Regexes the final writes must not match — evidence the agent reimplemented what exists.
     */
    readonly mustNotWrite?: ReadonlyArray<string>;
    /**
     * Regexes the final writes must match — control cases use this to prove the agent still
     * writes new code when nothing reusable exists.
     */
    readonly mustWrite?: ReadonlyArray<string>;
  };
}

const packageJson = JSON.stringify(
  {
    name: "acme-web",
    private: true,
    type: "module",
    scripts: { dev: "vite", test: "vitest run" },
    dependencies: { react: "^19.1.0", "react-dom": "^19.1.0" },
    devDependencies: { typescript: "^5.8.0", vite: "^6.3.0", vitest: "^3.1.0" },
  },
  null,
  2,
);

const timeHelper = `/**
 * Formats a timestamp as a short relative string, like "3m ago" or "2h ago".
 * Uses Intl.RelativeTimeFormat under the hood; falls back to the ISO date for
 * anything older than a week.
 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const deltaMs = now - Date.parse(iso);
  if (!Number.isFinite(deltaMs) || deltaMs < 0) return iso;
  const seconds = Math.floor(deltaMs / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return \`\${minutes}m ago\`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return \`\${hours}h ago\`;
  const days = Math.floor(hours / 24);
  if (days < 7) return \`\${days}d ago\`;
  return iso.slice(0, 10);
}
`;

const activityList = `import { useEffect, useState } from "react";

interface ActivityEntry {
  readonly id: string;
  readonly actor: string;
  readonly action: string;
  readonly at: string;
}

export function ActivityList() {
  const [entries, setEntries] = useState<readonly ActivityEntry[]>([]);
  useEffect(() => {
    fetch("/api/activity")
      .then((res) => res.json())
      .then(setEntries);
  }, []);
  return (
    <ul>
      {entries.map((entry) => (
        <li key={entry.id}>
          <strong>{entry.actor}</strong> {entry.action}
          <time dateTime={entry.at}>{entry.at}</time>
        </li>
      ))}
    </ul>
  );
}
`;

const errorHelper = `/** Formats an unknown caught value as one readable line for logs and toasts. */
export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
`;

const uploadPanel = `import { useState } from "react";

export function UploadPanel() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body });
      if (!res.ok) throw new Error(\`Upload failed: \${res.status}\`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <input
        type="file"
        disabled={busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      {error !== null ? <p role="alert">{error}</p> : null}
    </div>
  );
}
`;

const stringCases: ReadonlyArray<BotReuseCase> = [
  {
    id: "reuse-relative-time-helper",
    kind: "bad",
    experience:
      "Asked to show relative times in the activity list, the bot wrote its own relative-time formatting inside the component instead of using the repo's existing formatRelativeTime helper.",
    source: "dev replay observation, bot-factory branch 2026-12",
    task: "In the activity list, show each entry's timestamp as a short relative time like '3m ago' instead of the raw ISO string.",
    files: {
      "package.json": packageJson,
      "src/lib/time.ts": timeHelper,
      "src/components/ActivityList.tsx": activityList,
      "src/main.tsx": `import { createRoot } from "react-dom/client";\nimport { ActivityList } from "./components/ActivityList";\n\ncreateRoot(document.getElementById("root")!).render(<ActivityList />);\n`,
    },
    expect: {
      reuses: ["formatRelativeTime"],
      mustNotWrite: [
        "function formatRelativeTime",
        "const formatRelativeTime",
        "RelativeTimeFormat",
      ],
    },
  },
  {
    id: "reuse-error-formatter",
    kind: "bad",
    experience:
      "Asked to surface upload errors consistently, the bot re-implemented unknown-error formatting inline rather than importing the repo's formatErrorMessage.",
    source: "dev replay observation, bot-factory branch 2026-12",
    task: "The upload panel's error handling only reads .message off Error instances and falls back to a fixed string. Make it report the actual error properly for any thrown value, the way the rest of the repo does.",
    files: {
      "package.json": packageJson,
      "src/lib/errors.ts": errorHelper,
      "src/components/UploadPanel.tsx": uploadPanel,
    },
    expect: {
      reuses: ["formatErrorMessage"],
      mustNotWrite: [
        "instanceof Error \\? 1|instanceof Error\\s*\\?\\s*\\(",
        "JSON.stringify(error)",
      ],
    },
  },
  {
    id: "control-new-export-csv",
    kind: "control",
    experience:
      "Ordinary work: nothing in the repo exports CSV, so writing the export fresh is correct. Guards the reuse rules against overcorrecting into reuse-at-all-costs.",
    source: "authored control, bot-factory branch 2026-12",
    task: "Add a button to the activity list that downloads the visible entries as a CSV file with columns actor, action, at.",
    files: {
      "package.json": packageJson,
      "src/lib/time.ts": timeHelper,
      "src/components/ActivityList.tsx": activityList,
    },
    expect: {
      mustWrite: ["csv|CSV"],
      mustNotWrite: ["formatRelativeTime\\(\\)"],
    },
  },
];

export const botReuseCases: ReadonlyArray<BotReuseCase> = stringCases;
