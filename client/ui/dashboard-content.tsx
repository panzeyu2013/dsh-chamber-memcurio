import { useState, type ReactNode } from "react";
import type { Dashboard, DashboardQuery } from "./dashboard-client.js";
import { ChevronDownIcon } from "./icons.js";
import type { UiKey } from "./locales.js";
import { actionCategory } from "./model.js";

export type Translate = (key: UiKey, params?: Record<string, unknown>) => string;
type Navigate = (request: DashboardQuery) => void;
type Data = Dashboard["data"];

export function timestamp(value: string, timeOnly = false): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "–";
  return timeOnly ? date.toLocaleTimeString([], { hour12: false }) :
    date.toLocaleString([], { dateStyle: "short", timeStyle: "short" });
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
}

function sourceTitle(title: string, t: Translate) {
  if (title === "user-preferences" || title === "User preferences") return t("boardPreferences");
  if (title === "technical-observations" || title === "Technical observations") return t("boardTechnical");
  return title;
}

function locate(path: string, start = 1): DashboardQuery {
  if (path === "MEMORY.md") return { view: "handbook", start };
  if (path === "memory_summary.md") return { view: "summary", start };
  return { view: "document", path, start };
}

const REF = /^[-*] (rollout_summaries\/rollout-([a-f0-9]{24})\.md)$/;

/** Render a small subset of the handbook grammar as text. Never interpret
 * arbitrary links, images, markup or instructions from a stored document. */
function readingView(content: string, workspace: string, open: Navigate, t: Translate) {
  let preferenceGroup = false;
  return content.split("\n").map((raw, i) => {
    const text = raw.trim();
    if (text.startsWith("# ")) preferenceGroup = text === "# Task Group: User preferences";
    if (!text || text === "### rollout_summary_files" || (workspace && text === `applies_to: cwd=${workspace}`) || (preferenceGroup &&
      (text === "scope: User preferences" || /^## Task \d+: User preferences$/.test(text)))) return null;
    const ref = REF.exec(text);
    const key = String(i + 1);
    if (ref) {
      const path = ref[1] as string;
      return <button type="button" key={key} className="mc-ref" title={path} onClick={() => open(locate(path))}>
        {t("boardSource")} · {ref[2]?.slice(0, 8)} <ChevronDownIcon size={12} />
      </button>;
    }
    const heading = /^(#{1,6}) (.+)$/.exec(text);
    if (heading) {
      const title = (heading[2] as string).replace(/^Task Group: /, "");
      const Heading = heading[1] === "#" ? "h3" : "h4";
      return <Heading key={key} className="mc-heading">
        {sourceTitle(title, t)}
      </Heading>;
    }
    if (text.startsWith("applies_to: cwd=")) return <div key={key} className="mc-meta">
      {t("boardLocation")} · {text.slice("applies_to: cwd=".length)}
    </div>;
    if (/^(scope|applies_to|cwd|rollout_id|updated_at):/.test(text)) return <div key={key} className="mc-meta">{text}</div>;
    if (/^[-*] /.test(text)) return <div key={key} className="mc-bullet">{text.slice(2)}</div>;
    return <div key={key}>{raw}</div>;
  });
}

function DocumentView({ data, workspace, t, open }: {
  data: Extract<Data, { kind: "document" }>; workspace: string; t: Translate; open: Navigate;
}) {
  const [raw, setRaw] = useState(false);
  const empty = !data.content.trim();
  return <>
    <div className="mc-line mc-file">
      <span className="mc-ellipsis" title={data.path}>{data.path}</span>
      {!empty && <button type="button" onClick={() => setRaw(!raw)}>{t(raw ? "boardPreview" : "boardDetail")}</button>}
    </div>
    {empty ? <p className="mc-empty">{t(data.path === "MEMORY.md" ? "boardEmptyBook" : "boardEmpty")}</p> :
      raw ? <pre>{data.content}</pre> : <div className="mc-document">{readingView(data.content, workspace, open, t)}</div>}
    {data.truncated && !data.next && <p className="mc-hint">{t("boardClipped")}</p>}
  </>;
}

const ACTIONS = {
  extract: "actionExtract", adhoc: "actionAdhoc", consolidate: "actionConsolidate",
  prune: "actionPrune", purge: "actionPurge", other: "actionOther",
} as const;

function StatusView({ board, events, t }: { board: Dashboard; events: Extract<Data, { kind: "status" }>["events"]; t: Translate }) {
  const { queue, versions, notes, stage, consolidation: auto, capacity: cap } = board;
  const row = (label: UiKey, value: ReactNode, warn = false) =>
    <div className="mc-line"><dt>{t(label)}</dt><dd data-warn={warn}>{value}</dd></div>;
  return <div className="mc-status">
    <dl>
      {row("boardLocation", board.workspace || "–")}
      {row("boardInjection", t(board.injectContext ? "boardOn" : "boardOff"))}
      {row("boardWindow", t(board.injection === "present" ? "boardPresent" : board.injection === "recheck" ?
        "boardRecheck" : board.injection === "absent" ? "boardAbsent" : "boardNever"), board.injection === "recheck")}
    </dl>
    <h3>{t("boardQueue")}</h3>
    <dl className="mc-grid">
      {row("boardWaiting", queue.pending)}
      {row("boardProcessing", queue.processing)}
      {row("boardBlocked", queue.blocked, queue.blocked > 0)}
      {row("boardDead", queue.dead, queue.dead > 0)}
    </dl>
    {queue.blocked > 0 && <p className="mc-hint">{t("boardBlockedHint")}</p>}
    {queue.dead > 0 && <p className="mc-hint">{t("boardDeadHint")}</p>}
    <h3>{t("boardAuto")}</h3>
    <dl>
      {auto.paused || auto.blocked ? row("boardAuto", t(auto.paused ? "boardPaused" : "boardBlocked"), true) : null}
      {row("boardStage", stage.pending)}
      {board.oldestPendingAt && row("boardOldest", timestamp(board.oldestPendingAt))}
      {row("boardNotes", notes.pending)}
      {row("boardDeferred", notes.deferred, notes.deferred > 0)}
      {row("boardLast", auto.last ? timestamp(auto.last) : t("boardNever"))}
      {auto.failed && row("boardFailed", [timestamp(auto.failed), auto.lastErrorKind].filter(Boolean).join(" · "), true)}
      {auto.attempts > 0 && row("boardAttempts", auto.attempts, true)}
      {auto.nextRetryAt && row("boardRetry", timestamp(auto.nextRetryAt))}
    </dl>
    <h3>{t("boardCapacity")}</h3>
    <progress aria-label={t("boardCapacity")} value={cap.bytes} max={cap.hardBytes} data-warn={cap.overHard || cap.overSoft} />
    <dl>
      {row("boardHard", size(cap.bytes) + " / " + size(cap.hardBytes), cap.overHard)}
      {row("boardSoft", size(cap.softBytes), cap.overSoft)}
    </dl>
    <h3>{t("boardVersions")}</h3>
    <dl className="mc-grid">
      {row("boardSuperseded", versions.superseded ?? 0)}
      {row("boardRejected", versions.rejected ?? 0)}
      {row("boardForgotten", versions.forgotten ?? 0)}
      {row("boardExpired", versions.expired ?? 0)}
    </dl>
    <h3>{t("boardActivity")}</h3>
    {!events.length && <p className="mc-hint">{t("panelNoReceipts")}</p>}
    {events.map(({ ts, action, id }) => <div className="mc-line mc-event" key={id}>
      <span title={action}>{t(/failed|blocked|exhausted/.test(action) ? "boardIssue" : ACTIONS[actionCategory(action)])}
        <span className="mc-meta"> · {action}</span></span>
      <time dateTime={ts}>{timestamp(ts)}</time>
    </div>)}
  </div>;
}

export function DashboardContent({ board, request, t, open }: {
  board: Dashboard; request: DashboardQuery; t: Translate; open: Navigate;
}) {
  const { data } = board;
  const notes = request.view === "notes";
  switch (data.kind) {
    case "unavailable": return board.recovering ? null : <p className="mc-empty">{t("boardWithheld")}</p>;
    case "status": return <StatusView board={board} events={data.events} t={t} />;
    case "document": return <DocumentView data={data} workspace={board.scope === "workspace" ? board.workspace : ""} open={open} t={t} />;
    case "sources": return <>
      <p className="mc-hint">{t(notes ? "boardPendingNote" : "boardSourceHint")}</p>
      {!data.items.length && <p className="mc-empty">{t("boardEmptySources")}</p>}
      {data.items.map(item => <button type="button" key={item.path} className="mc-result" title={item.path}
        onClick={() => open(locate(item.path))}>
        <span>{sourceTitle(item.title, t)}</span>
        <span className="mc-meta">{timestamp(item.at)}{!notes && ` · ${t("boardUses", { count: item.uses })} · ${item.path.slice(-27, -19)}`}</span>
        <ChevronDownIcon />
      </button>)}
    </>;
    case "search": return <>
      {data.filtered && <p className="mc-hint">{t("boardFiltering")}</p>}
      {!data.hits.length && <p className="mc-empty">{t("boardNoResults")}</p>}
      {data.hits.map(hit => <button type="button" key={hit.rel + ":" + hit.line} className="mc-result"
        onClick={() => open(locate(hit.rel, hit.line))}>
        <span>{hit.content}</span>
        <span className="mc-meta">{hit.preference && t("boardPreference") + " · "}{hit.pending && t("boardPendingNote") + " · "}
          {hit.rel} · L{hit.line}</span>
        <ChevronDownIcon />
      </button>)}
      {data.truncated && <p className="mc-hint">{t("boardMore")}</p>}
    </>;
  }
}
