import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { DashboardError, loadDashboard, type Dashboard, type DashboardProblem, type DashboardQuery } from "./dashboard-client.js";
import { DashboardContent, timestamp, type Translate } from "./dashboard-content.js";
import { ChevronDownIcon, MemoryMarkIcon } from "./icons.js";
import type { UiKey } from "./locales.js";

interface Props {
  sessionId: string;
  chamberBasePath?: string;
  t: Translate;
}

const HOME = { view: "handbook", start: 1 } as const;
const REFRESH_MS = 15_000;
const TIMEOUT_MS = 12_000;

/** One serial, cancellable read at a time, only while the board is open.
 * Keep the current page mounted during a refresh, never after a denial. */
function useDashboard({ sessionId, chamberBasePath }: Props, request: DashboardQuery) {
  const [result, setResult] = useState<{ request: DashboardQuery; board?: Dashboard; problem?: DashboardProblem }>();
  const refresh = useRef<() => void>(() => {});
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    let active: AbortController | undefined;
    const read = async () => {
      if (disposed || active || document.hidden) return;
      const controller = new AbortController();
      active = controller;
      setBusy(true);
      const timeout = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const board = await loadDashboard(sessionId, chamberBasePath, request, controller.signal);
        if (!disposed && active === controller) setResult({ request, board });
      } catch (error) {
        if (!disposed && active === controller) setResult({
          request, problem: error instanceof DashboardError ? error.problem : "boardError",
        });
      } finally {
        window.clearTimeout(timeout);
        if (!disposed && active === controller) {
          active = undefined;
          setBusy(false);
          if (!document.hidden) timer = window.setTimeout(read, REFRESH_MS);
        }
      }
    };
    const pause = () => {
      window.clearTimeout(timer);
      active?.abort();
      active = undefined;
    };
    const visibility = () => {
      pause();
      if (!document.hidden) void read();
    };
    document.addEventListener("visibilitychange", visibility);
    refresh.current = visibility;
    void read();
    return () => {
      disposed = true;
      pause();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [sessionId, chamberBasePath, request]);
  return { board: result?.board, problem: result?.problem, ready: result?.request === request,
    busy, refresh: () => refresh.current() };
}

function health(board: Dashboard): UiKey {
  const { consolidation, queue, stage, notes, capacity, versions } = board;
  if (board.recovering) return "boardRecovering";
  if (board.readOnly) return "boardReadOnly";
  if (queue.blocked || queue.dead || consolidation.blocked || consolidation.paused || consolidation.attempts ||
      capacity.overHard || capacity.overSoft || versions.disputed || notes.deferred || board.injection === "recheck") return "boardAttention";
  if (queue.processing) return "boardWorking";
  if (queue.pending) return "boardWaiting";
  if (stage.pending || notes.pending) return "boardAwaitingMerge";
  return "boardHealthy";
}

function Overview({ board, t, showStatus }: { board: Dashboard; t: Translate; showStatus: () => void }) {
  const { versions, scope, workspace } = board;
  const status = health(board);
  const shared = scope === "global" || !workspace;
  const stat = (label: UiKey, count = 0) => <div><dt>{t(label)}</dt><dd>{count}</dd></div>;
  return <>
    <div className="mc-line mc-scope">
      {shared ? <span>{t(scope === "global" ? "boardGlobal" : "boardFallback")}</span> :
        <span title={workspace} className="mc-ellipsis" dir="rtl"><bdi dir="ltr">{workspace}</bdi></span>}
      <button type="button" title={t("boardStatus")} className="mc-health" data-health={status} onClick={showStatus}>
        {t(status)}
      </button>
    </div>
    <dl className="mc-stats">
      {stat("boardAdopted", versions.active)}
      {stat("boardPending", versions.pending)}
      {stat("boardDisputed", versions.disputed)}
    </dl>
    {board.recovering ? <p className="mc-alert">{t("boardRecovery")}</p> :
      !!versions.disputed && <p className="mc-alert">{t("boardDisputeNote")}</p>}
  </>;
}

function Panel({ anchor, close, id, ...props }: Props & {
  anchor: RefObject<HTMLButtonElement | null>; close: () => void; id: string;
}) {
  const { t } = props;
  const panel = useRef<HTMLElement>(null);
  const [trail, setTrail] = useState<DashboardQuery[]>([HOME]);
  const [query, setQuery] = useState("");
  const request = trail.at(-1) ?? HOME;
  const { board, problem, ready, busy, refresh } = useDashboard(props, request);
  const base = trail[0]?.view;
  const section = base === "status" ? "status" : base === "sources" || base === "notes" ? "sources" : "memory";
  const open = (page: DashboardQuery) => setTrail(history => [...history, page]);
  const go = (page: DashboardQuery) => {
    setTrail([page]);
    setQuery("");
  };
  const next = ready && board && "next" in board.data ? board.data.next : undefined;
  const back = trail.length > 1;
  const dismiss = () => {
    close();
    anchor.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const element = panel.current;
    const button = anchor.current;
    if (!element || !button) return;
    // The native top layer avoids clipping by the conversation header. Older
    // webviews without the Popover API still render a fixed-position panel.
    const place = () => {
      const rect = button.getBoundingClientRect();
      const top = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 230));
      const right = Math.max(12, Math.min(window.innerWidth - rect.right, window.innerWidth - element.offsetWidth - 12));
      element.style.top = top + "px";
      element.style.right = right + "px";
      element.style.maxHeight = Math.min(660, window.innerHeight - top - 12) + "px";
    };
    element.showPopover?.();
    place();
    element.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(element) && !path.includes(button)) close();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      button.focus({ preventScroll: true });
    };
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", keydown, true);
      element.hidePopover?.();
    };
  }, [anchor, close]);

  const choice = (label: UiKey, page: DashboardQuery, selected: boolean, count?: number) =>
    <button type="button" aria-pressed={selected} onClick={() => go(page)}>{t(label)}
      {count !== undefined && <span className="mc-count">{count}</span>}</button>;
  return <section ref={panel} className="memcurio-board" id={id} popover="manual" role="dialog"
    tabIndex={-1} aria-label={t("boardTitle")}>
    <header className="mc-line">
      <h2><MemoryMarkIcon size={18} />{t("boardTitle")}</h2>
      {board && <time dateTime={board.at} title={timestamp(board.at)}>{t("boardUpdated", { time: timestamp(board.at, true) })}</time>}
      <button type="button" className="mc-icon" aria-label={t("boardRefresh")} title={t("boardRefresh")} disabled={busy} onClick={refresh}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 5v5h-5M20 10a8 8 0 1 0-.7 6" />
        </svg>
      </button>
      <button type="button" className="mc-icon" aria-label={t("boardClose")} title={t("boardClose")} onClick={dismiss}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
          strokeLinecap="round" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9" /></svg>
      </button>
    </header>
    {board && <Overview board={board} t={t} showStatus={() => go({ view: "status", start: 1 })} />}
    {board && <div className="mc-tabs">
      {choice("boardMemory", HOME, section === "memory")}
      {choice("boardSources", { view: "sources", start: 1 }, section === "sources")}
      {choice("boardStatus", { view: "status", start: 1 }, section === "status")}
    </div>}
    <div className="mc-scroll" key={JSON.stringify(request)} aria-busy={busy}>
      {problem && <p role="status" className="mc-empty">{t(problem)}</p>}
      {board && !board.recovering && <>
        {back && <button className="mc-back" type="button" onClick={() => setTrail(history => history.slice(0, -1))}>
          <ChevronDownIcon />{t("boardBack")}
        </button>}
        {!back && section === "memory" && <>
          <form onSubmit={event => {
            event.preventDefault();
            if (query.trim().length >= 2) setTrail([{ view: "search", query: query.trim() }]);
          }}>
            <input type="search" autoComplete="off" aria-label={t("boardSearch")} placeholder={t("boardPlaceholder")}
              minLength={2} maxLength={160} value={query} onChange={e => {
                setQuery(e.target.value);
                if (!e.target.value && base === "search") go(HOME);
              }} />
            <button type="submit" disabled={query.trim().length < 2}>{t("boardSearch")}</button>
          </form>
          {base === "search" ? <button className="mc-back" type="button" onClick={() => go(HOME)}>
            <ChevronDownIcon />{t("boardClear")}</button> :
            <div className="mc-choice">
              {choice("boardHandbook", HOME, base === "handbook")}
              {choice("boardSummary", { view: "summary", start: 1 }, base === "summary")}
            </div>}
        </>}
        {!back && section === "sources" && <div className="mc-choice">
          {choice("boardRecaps", { view: "sources", start: 1 }, base === "sources", board.stage.selected)}
          {choice("boardNotes", { view: "notes", start: 1 }, base === "notes", board.notes.remembers)}
        </div>}
      </>}
      {!problem && !ready && <p role="status" className="mc-empty">{t("boardLoading")}</p>}
      {ready && board && <DashboardContent board={board} request={request} open={open} t={t} />}
      {next !== undefined && request.view !== "search" &&
        <button className="mc-next" type="button" onClick={() => open({ ...request, start: next })}>{t("boardNext")}<ChevronDownIcon /></button>}
    </div>
  </section>;
}

function DashboardControl(props: Props) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  return <>
    <button type="button" ref={anchor} className="memcurio-board-button" title={props.t("boardTitle")}
      aria-label={props.t("boardTitle")} aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
      onClick={() => setOpen(!open)}>
      <MemoryMarkIcon size={16} />
    </button>
    {open && <Panel {...props} anchor={anchor} id={id} close={close} />}
  </>;
}

/** Discard both the navigation history and all data on a session switch. */
export function MemoryDashboardButton(props: Props) {
  return <DashboardControl key={JSON.stringify([props.chamberBasePath, props.sessionId])} {...props} />;
}
