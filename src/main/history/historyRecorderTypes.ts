import type { FacetParamResolver } from '@shoreline/lang';
import type { PlayedRuns } from '../playedRuns';
import type { HistoryFold } from './historyFold';
import type { UpdateRecord } from './historyRecords';
import type { HeadNode } from './historyHeads';
import type { HistoryStore, PatchHistory } from './historyStore';

/** Consecutive edits of one control this close together make one update. */
export const CONTROL_WINDOW_MS = 10_000;

/** Where a run submitted to the engine came from. */
export interface SubmittedRunOrigin {
    sourceId: string | null;
    /** The patch file of the buffer run, absolute; none for an untitled buffer. */
    filePath?: string;
    /** The buffer text the run was submitted from. */
    bufferText?: string;
}

export interface HistoryRecorderDeps {
    playedRuns: Pick<PlayedRuns, 'played' | 'watchPlayed'>;
    /** The tempo and bar of the transport now. */
    transport: () => { bpm: number; bar: number };
    resolveParamName?: () => FacetParamResolver | undefined;
}

export type RecorderStore = Pick<
    HistoryStore,
    'append' | 'changed' | 'flush' | 'moved' | 'open' | 'read'
>;

/** A history as recorded so far, its pending control update included. */
export interface RecordedHistory {
    history: PatchHistory;
    fold: HistoryFold;
    /** The update the next run follows. */
    head: string | null;
    /** The update the engine plays now, when it plays this patch. */
    sounding: HeadNode | null;
}

/** A restored node the next run follows, once one submitted after run `after` lands. */
export interface Branch {
    node: HeadNode;
    after: number;
}

/** Where a restore of node `id` put a history's next run and save, and where they were before. */
export interface Restore {
    id: string;
    branch: Branch | undefined;
    saveHead: HeadNode | undefined;
    before: { branch: Branch | undefined; saveHead: HeadNode | null };
}

/** When a change in what plays was heard, and the control edit that made it. */
export interface Heard {
    ts: number;
    bar: number;
    bpm: number;
    /** The control edited (`controlKeyOf`): null for an edit that leaves audio alone, unset for a run. */
    control?: string | null;
}

/** A control update that later edits of its control within the window replace. */
export interface PendingControl {
    history: PatchHistory;
    node: UpdateRecord;
    parent: HeadNode | null;
    key: string;
    lastTs: number;
    timer?: ReturnType<typeof setTimeout>;
}
