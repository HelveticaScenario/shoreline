import type { FacetParamResolver } from '@shoreline/lang';
import type { UpdateLedger } from '../updateLedger';
import type { HistoryFold } from './historyFold';
import type { UpdateRecord } from './historyRecords';
import type { HistoryStore, PatchHistory } from './historyStore';

/** Consecutive edits of one control this close together make one update. */
export const CONTROL_WINDOW_MS = 10_000;

/** Where a run submitted to the engine came from. */
export interface SubmittedRunOrigin {
    sourceId: string | null;
    /** The patch file of the buffer run, absolute; none for an untitled buffer. */
    filePath?: string;
    /** The id of the session peer who sent the run. */
    senderId?: string;
    /** The buffer text the run was submitted from. */
    bufferText?: string;
    /** The history node the run auditions, whose text it plays. */
    plays?: HeadNode;
    /** Set for a cue of a song, which history records nothing of. */
    songCue?: true;
}

/** A live control edit as history credits it. */
export interface ControlEdit {
    /** The control edited (`controlKeyOf`); null for an edit that leaves audio alone. */
    key: string | null;
    /** The id of the session peer who made it. */
    senderId?: string;
}

export interface HistoryRecorderDeps {
    ledger: Pick<UpdateLedger, 'played' | 'watchPlayed'>;
    /** The tempo and bar of the transport now. */
    transport: () => { bpm: number; bar: number };
    resolveParamName?: () => FacetParamResolver | undefined;
    /** The name of session peer `peerId`, while in a session. */
    peerName?: (peerId: string) => string | undefined;
}

export type RecorderStore = Pick<
    HistoryStore,
    'append' | 'changed' | 'flush' | 'moved' | 'open' | 'read'
>;

export interface HeadNode {
    id: string;
    src: string;
}

/** A history as recorded so far, its pending control update included. */
export interface RecordedHistory {
    history: PatchHistory;
    fold: HistoryFold;
    /** The update the next run follows. */
    head: string | null;
    /** The update the engine plays now, when it plays this patch. */
    sounding: HeadNode | null;
}

/** When a change in what plays was heard, and the edit that made it. */
export interface Heard {
    ts: number;
    bar: number;
    bpm: number;
    /** Set for a control edit, with the name of the peer who made it. */
    control?: { key: string | null; author?: string };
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
