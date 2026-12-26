import type { FacetParamResolver } from '@shoreline/lang';
import type { PlayedRuns } from '../playedRuns';
import type { HistoryFold } from './historyFold';
import type { HeadNode } from './historyHeads';
import type { PatchHistory } from './openHistory';
import type { PatchHistories } from './patchHistories';

/** A live edit of a control. */
export interface ControlEdit {
    /** The control edited (`controlKeyOf`), or null for an edit that leaves audio alone. */
    key: string | null;
    /** The name of the session player who made it. */
    by?: string;
}

export interface HistoryRecorderDeps {
    playedRuns: Pick<PlayedRuns, 'check' | 'waiting' | 'watchPlayed'>;
    /** The tempo and bar of the transport now. */
    transport: () => { bpm: number; bar: number };
    resolveParamName?: () => FacetParamResolver | undefined;
    /** The name of session peer `peerId`, while in a session. */
    peerName?: (peerId: string) => string | undefined;
}

export type RecorderStore = Pick<
    PatchHistories,
    | 'append'
    | 'changed'
    | 'finishSaves'
    | 'flush'
    | 'moved'
    | 'open'
    | 'read'
    | 'savedAs'
    | 'untitledClosed'
>;

/** An update of `history`, which is one of `store`'s. */
export interface StoredNode {
    store: RecorderStore;
    history: PatchHistory;
    node: HeadNode;
}

/** A history as recorded so far, its pending control update included. */
export interface RecordedHistory {
    history: PatchHistory;
    fold: HistoryFold;
    /** The update the next run follows: the one restored, or else last played. */
    head: HeadNode | null;
    /** The update the engine plays now, when it plays this patch. */
    sounding: HeadNode | null;
}

/** When a change in what plays was heard, and the control edit that made it. */
export interface Heard {
    ts: number;
    bar: number;
    bpm: number;
    /** The control edit that made it; unset for a run. */
    control?: ControlEdit;
}
