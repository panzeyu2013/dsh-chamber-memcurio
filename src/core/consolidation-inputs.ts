import { createHash } from "node:crypto";
import { NOTE_DIR, safeNoteText } from "./adhoc.js";
import type { AdHocNoteRow, Index } from "./db.js";
import { noteRevision } from "./memory-lifecycle.js";
import { listWorkspaceFiles, loadBaseline, readWorkspaceText } from "./workspace.js";

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Usage influences retention, but reading an active row does not revise it. */
export function stageRevision(idx: Index): string {
  const rows = idx.stageList().sort((a, b) => a.rolloutKey.localeCompare(b.rolloutKey));
  return digest(rows.map(({ lastUsage: _lastUsage, usageCount: _usageCount, ...row }) => row));
}

/** Never enumerate archived note bodies into a model view. Newly arriving
 * notes are independent work. Check only the supplied revisions at commit. */
export function publishedInputs(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of listWorkspaceFiles(root)) {
    if (!rel.replaceAll("\\", "/").startsWith(NOTE_DIR)) out[rel] = readWorkspaceText(root, rel);
  }
  return out;
}

export function workspaceRevision(root: string, files = publishedInputs(root)): string {
  const sorted = (values: Record<string, string>) => Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
  return digest([sorted(files), sorted(loadBaseline(root))]);
}

export function candidateInputs(
  published: Record<string, string>,
  artifacts: Record<string, string>,
  notes: readonly AdHocNoteRow[],
): Record<string, string> {
  const out = { ...published };
  for (const [rel, content] of Object.entries(artifacts)) {
    // Deletion candidates stay readable so the writer can rescue a citation.
    if (content || rel === "raw_memories.md") out[rel] = content;
  }
  for (const note of notes) out[NOTE_DIR + note.filename] = note.content;
  return out;
}

/** Applies to every note the model could read, including unreported ones. */
export function notesCurrent(root: string, idx: Index, notes: readonly AdHocNoteRow[]): boolean {
  return notes.every((note) => {
    const row = idx.noteGet(note.id);
    return row?.revokedAt === null && row.filename === note.filename &&
      (!row.applied || noteRevision(idx, row.id)?.invalidatedAt === undefined) &&
      row.kind === note.kind && row.applied === note.applied &&
      safeNoteText(root, note.filename) === note.content;
  });
}

export function settleNotes(idx: Index, notes: readonly AdHocNoteRow[]): void {
  const applied = new Set(idx.noteMarkApplied(notes.filter((n) => !n.applied).map((n) => n.id)));
  for (const note of notes) {
    if (!note.applied && !applied.has(note.id)) throw new Error("note unavailable at commit");
    idx.noteSyncContent(note.id, note.content);
  }
}
