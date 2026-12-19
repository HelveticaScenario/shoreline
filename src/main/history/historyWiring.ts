import type { ModuleSchema } from '@modular/core';
import { controlApplyEventToIntent } from '../../shared/liveControlSlotSync';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionSnapshot,
} from '../../shared/sessionTypes';
import type { AuditionReturns } from '../audition/auditionReturns';
import { applyLiveControl } from '../committedSlots';
import type { LiveControlCommitOptions } from '../session/hostCommittedControl';
import type { SessionManager } from '../session/sessionManager';
import { cachedFacetParamResolver } from '../session/facetParamResolver';
import { guestHistoryClient } from '../session/guestHistoryClient';
import type { UpdateLedger } from '../updateLedger';
import { localHistory, type HistoryReader } from './historyAccess';
import { controlKeyOf } from './historyControls';
import { registerHistoryIpc, type RegisterIPCHandler } from './historyIpc';
import { HistoryRecorder } from './historyRecorder';
import type {
    HistoryRecorderDeps,
    SubmittedRunOrigin,
} from './historyRecorderTypes';
import { HistoryStore } from './historyStore';
import { hostHistoryHooks, peerNameIn } from './sessionHistory';

/** A peer's control edit counts toward the live control commit within this long of it. */
const REMOTE_CONTROL_MS = 2_000;

export interface HistoryWiringDeps {
    ledger: UpdateLedger;
    returns: Pick<AuditionReturns, 'isAudition' | 'reviseControl'>;
    transport: HistoryRecorderDeps['transport'];
    schemas: () => readonly ModuleSchema[] | undefined;
    session: () => Pick<
        SessionManager,
        'getSnapshot' | 'notifyHistoryChanged' | 'sendHostRpc'
    >;
    /** Tells the window the history of the patch file at `filePath` gained records. */
    notifyWindow: (filePath: string) => void;
    /** `filePath` in the session workspace, or null outside it. */
    sessionRelPath: (filePath: string) => string | null;
    /** The file at `relPath` in the session workspace, or null when there is none. */
    sessionFilePath: (relPath: string) => string | null;
}

const isGuest = (snapshot: SessionSnapshot): boolean =>
    snapshot.role === 'guest' && snapshot.status !== 'disconnected';

/**
 * The app's patch histories: the recorder, the workspace's store it records
 * into, and how a session shares them. A session guest records nothing, as
 * the host records every peer's runs, control edits and saves; it reads the
 * host's histories instead, and hears when they change.
 */
export function createHistoryWiring(deps: HistoryWiringDeps) {
    const snapshot = () => deps.session().getSnapshot();
    const recorder = new HistoryRecorder({
        ledger: deps.ledger,
        peerName: (peerId) => peerNameIn(snapshot(), peerId),
        resolveParamName: cachedFacetParamResolver(deps.schemas),
        transport: deps.transport,
    });
    const local = localHistory(recorder);
    const guestReader = guestHistoryClient(
        (method, params) => deps.session().sendHostRpc(method, params),
        deps.sessionRelPath,
    );
    let store: HistoryStore | null = null;
    let paused = false;
    /** The peer whose edit of each control, by control key, the host relayed last. */
    const remoteControls = new Map<string, { senderId: string; at: number }>();

    const changed = (filePath: string) => {
        deps.notifyWindow(filePath);
        if (snapshot().role === 'host') {
            const rel = deps.sessionRelPath(filePath);
            if (rel !== null) {
                deps.session().notifyHistoryChanged(rel);
            }
        }
    };

    const hooks = hostHistoryHooks(recorder, local, snapshot);

    return {
        recorder,
        /** This app's own histories. */
        local,
        /** The histories the window shows: the host's while a session guest. */
        shown: (): HistoryReader => (paused ? guestReader : local),
        /** The session bridge's history hooks. */
        bridge: {
            history: hooks.history,
            onFileSaved: hooks.onFileSaved,
            onPathRenamed: hooks.onPathRenamed,
            onHistoryChanged: (relPath: string) => {
                const filePath = deps.sessionFilePath(relPath);
                if (filePath !== null) {
                    deps.notifyWindow(filePath);
                }
            },
            /** Notes who made a control edit the host relays to its window. */
            onControlApply: (
                event: SessionControlApplyEvent,
                senderId?: string,
            ) => {
                const intent = controlApplyEventToIntent(event);
                const key = intent && controlKeyOf(intent);
                if (key && senderId !== undefined) {
                    remoteControls.set(key, { at: Date.now(), senderId });
                }
            },
        },

        /** Records into the histories of the workspace folder `root`, or none. */
        setWorkspaceRoot(root: string | null): void {
            store = root
                ? new HistoryStore(root, { onChanged: changed })
                : null;
            recorder.setStore(paused ? null : store);
        },

        /** Follows the session: a guest records nothing. */
        sessionChanged(next: SessionSnapshot): void {
            if (isGuest(next) !== paused) {
                paused = !paused;
                recorder.setStore(paused ? null : store);
            }
        },

        /** Notes where run `updateId` came from, unless a guest ran it here. */
        noteSubmitted(updateId: number, origin: SubmittedRunOrigin): void {
            if (!isGuest(snapshot())) {
                recorder.noteSubmitted(updateId, origin);
            }
        },

        /**
         * Commits a live control edit the window made, crediting whoever made
         * it, into the buffer's runs and its return point. Auditions keep
         * their nodes' text.
         */
        commitLiveControl(
            intent: SemanticControlIntent,
            options: LiveControlCommitOptions,
        ): void {
            const key = controlKeyOf(intent);
            const remote = key === null ? undefined : remoteControls.get(key);
            if (key !== null) {
                remoteControls.delete(key);
            }
            const self = snapshot();
            const senderId =
                remote && Date.now() - remote.at <= REMOTE_CONTROL_MS
                    ? remote.senderId
                    : self.status === 'disconnected'
                      ? undefined
                      : (self.selfId ?? undefined);
            recorder.controlEdit({ key, senderId }, () => {
                applyLiveControl(deps.ledger, deps.returns, intent, options);
                deps.returns.reviseControl(intent, options);
            });
        },

        registerIpc(register: RegisterIPCHandler): void {
            registerHistoryIpc(register, local, () =>
                paused ? guestReader : null,
            );
        },

        flush: () => recorder.flush(),
    };
}
