import { type DbDriver } from "./sqlite.js";
type Masks = Map<string, Set<string>>;
export interface FactTargets {
    sources: Set<string>;
    digests: () => Set<string>;
    origins: boolean;
}
export declare function exclusionsReady(db: DbDriver): boolean;
export declare function rebuildExclusions(db: DbDriver): void;
/** Read one SQLite snapshot. Match individual withdrawals by digest,
 * and whole-source rejections by name. Never enumerate a file's history.
 * A live copy can support the summary but cannot rehabilitate a withdrawn
 * source. Outstanding disputes still suppress the summary as a whole. */
export declare function readFactMasks(root: string, targets: FactTargets): {
    pending: Masks;
    rejected: Masks;
    unsupported: Set<string>;
    preferences: Masks;
    hasWithdrawals: boolean;
};
export {};
