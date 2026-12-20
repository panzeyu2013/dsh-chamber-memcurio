import type { Session, SessionEvent } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-compaction/types";

export const MEMCURIO_MESSAGE_KIND = "memcurio" as const;

// Capture the exclusive end before queueing any work. Appends after this point
// arrive via session/event and must never also be replayed as history.
export function captureHistory(session: Session) {
  const end = session.seq;
  if (typeof session.readEvents === "function" && end !== undefined) {
    return { nextSeq: Number(end), read: () => session.readEvents(undefined, end) };
  }
  const events = session.snapshotEvents();
  return { nextSeq: Number(events.at(-1)?.seq ?? -1) + 1, read: async () => events };
}

function isInjection(event: SessionEvent | undefined): boolean {
  if (event?.type !== "user/message") return false;
  const source = event.data.source as { kind?: string; plugin?: string } | undefined;
  return source?.kind === MEMCURIO_MESSAGE_KIND ||
    (source?.kind === "plugin" && (source.plugin === "@dsh-chamber/memcurio" || source.plugin === "@memcurio/dsh-plugin"));
}

export function hasVisibleInjection(
  session: Partial<Pick<Session, "surface">>,
  events: readonly SessionEvent[],
  shadowed: readonly number[] = [],
): boolean {
  const nodes = session.surface?.nodes;
  if (nodes !== undefined) {
    return nodes.some((seq) => isInjection(events[seq]) && !shadowed.includes(seq));
  }

  const injections = new Set<number>();
  const pending = new Map<string, readonly number[]>();
  for (const event of events) {
    if (isInjection(event)) {
      injections.add(event.seq);
    } else if (event.type === "compaction/summary") {
      pending.set(event.data.compactionId, event.data.shadowedSeqs);
    } else if (event.type === "compaction/end") {
      const { compactionId, error } = event.data;
      if (error === undefined) {
        for (const seq of pending.get(compactionId) ?? []) injections.delete(seq);
      }
      pending.delete(compactionId);
    }
  }
  return [...injections].some((seq) => !shadowed.includes(seq));
}
