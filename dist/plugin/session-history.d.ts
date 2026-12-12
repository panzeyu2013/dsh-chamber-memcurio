import type { Session, SessionEvent } from "@deepseek-ai/dsh-session";
export declare const MEMCURIO_MESSAGE_KIND: "memcurio";
export declare function captureHistory(session: Session): {
    nextSeq: number;
    read: () => Promise<readonly SessionEvent[]>;
};
export declare function hasVisibleInjection(session: Partial<Pick<Session, "surface">>, events: readonly SessionEvent[], shadowed?: readonly number[]): boolean;
