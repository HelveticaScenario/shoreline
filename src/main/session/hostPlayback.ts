import type { QueuedTrigger } from '@modular/core';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { extractPatchTempoMeta } from '../../shared/sessionAst';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { assembleCommittedSource, SlotRegistry } from '../dsl/slotRegistry';
import { barAtHostMs, defaultClock, toLocalClockConfig } from './clockSync';
import type { SessionHostBridge } from './sessionTypesInternal';

const PLAY_START_LEAD_MS = 220;

/** Convert a wall-clock lead time in ms to bars at the given tempo and time signature. */
function msToBars(
    ms: number,
    tempo: number,
    numerator: number,
    denominator: number,
): number {
    const quartersPerBar =
        (Math.max(1, numerator) * 4) / Math.max(1, denominator);
    return (ms * tempo) / (60_000 * quartersPerBar);
}

export function remapPath(
    value: string,
    oldNorm: string,
    newNorm: string,
): string {
    if (value === oldNorm) {
        return newNorm;
    }
    const prefix = `${oldNorm}/`;
    if (value.startsWith(prefix)) {
        return `${newNorm}/${value.slice(prefix.length)}`;
    }
    return value;
}

export function matchesOrUnder(value: string, target: string): boolean {
    return value === target || value.startsWith(`${target}/`);
}

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private readonly committedRegistries = new Map<string, SlotRegistry>();

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly broadcastPlayback: (
            command: SessionPlaybackCommand,
        ) => void,
    ) {}

    getClock(): SessionClockState {
        return this.clock;
    }

    isPlaying(): boolean {
        return this.clock.playing;
    }

    getLastPlayback(): SessionPlaybackCommand | null {
        return this.lastPlayback;
    }

    publishInitialClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
    }

    remapPath(oldNorm: string, newNorm: string): void {
        if (this.lastPlayback?.kind === 'run') {
            this.lastPlayback = {
                ...this.lastPlayback,
                bufferPath: remapPath(
                    this.lastPlayback.bufferPath,
                    oldNorm,
                    newNorm,
                ),
            };
        }
        const nextRegs = new Map<string, SlotRegistry>();
        for (const [path, reg] of this.committedRegistries) {
            nextRegs.set(remapPath(path, oldNorm, newNorm), reg);
        }
        this.committedRegistries.clear();
        for (const [path, reg] of nextRegs) {
            this.committedRegistries.set(path, reg);
        }
    }

    deletePath(normalized: string): void {
        if (
            this.lastPlayback?.kind === 'run' &&
            matchesOrUnder(this.lastPlayback.bufferPath, normalized)
        ) {
            this.lastPlayback = null;
        }
        for (const path of [...this.committedRegistries.keys()]) {
            if (matchesOrUnder(path, normalized)) {
                this.committedRegistries.delete(path);
            }
        }
    }

    private lastCommittedSlotIds: string[] = [];

    getLastCommittedSlotIds(): readonly string[] {
        return this.lastCommittedSlotIds;
    }

    run(
        normalizedPath: string,
        source: string,
        trigger: QueuedTrigger,
        senderId: string,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        targetSlotIds?: readonly string[],
    ): SessionPlaybackCommand {
        const parsed = parseShoreline(source, {
            cache: false,
            recover: true,
        });
        const tree = buildPatchDocumentTree(parsed);
        let registry = this.committedRegistries.get(normalizedPath);
        if (!registry) {
            registry = new SlotRegistry();
            this.committedRegistries.set(normalizedPath, registry);
        }
        const targetSet =
            targetSlotIds !== undefined ? new Set(targetSlotIds) : undefined;
        const plan = registry.planMerge(tree, undefined, targetSet);

        let effectiveSource: string;
        if (plan.isComplete && !targetSet) {
            effectiveSource = source;
            registry.commit(plan.nextCommitted);
        } else if (plan.orderedCommitted.length > 0 || plan.isComplete) {
            effectiveSource = assembleCommittedSource(plan.orderedCommitted);
            registry.commit(plan.nextCommitted);
        } else if (targetSet && targetSet.size === 0) {
            throw new Error(
                'Cannot run claimed tracks: you have no claimed tracks in this buffer',
            );
        } else {
            throw new Error(
                'Cannot start playback: no valid slots in patch yet',
            );
        }

        const now = Date.now();
        const parsedMeta = extractPatchTempoMeta(
            effectiveSource,
            normalizedPath,
        );
        const nextTempo =
            tempoMeta?.tempo ?? parsedMeta.tempo ?? this.clock.tempo;
        const nextNum =
            tempoMeta?.numerator ??
            parsedMeta.numerator ??
            this.clock.numerator;
        const nextDen =
            tempoMeta?.denominator ??
            parsedMeta.denominator ??
            this.clock.denominator;

        let atBar: number | undefined;
        if (!this.clock.playing) {
            this.clock = {
                denominator: nextDen,
                numerator: nextNum,
                originBar: 0,
                originHostMs: now + PLAY_START_LEAD_MS,
                playing: true,
                tempo: nextTempo,
            };
            atBar = 0;
        } else {
            const currentBar = barAtHostMs(this.clock, now);
            if (
                nextTempo !== this.clock.tempo ||
                nextNum !== this.clock.numerator ||
                nextDen !== this.clock.denominator
            ) {
                this.clock = {
                    denominator: nextDen,
                    numerator: nextNum,
                    originBar: currentBar,
                    originHostMs: now,
                    playing: true,
                    tempo: nextTempo,
                };
            }
            const leadBars = msToBars(
                PLAY_START_LEAD_MS,
                this.clock.tempo,
                this.clock.numerator,
                this.clock.denominator,
            );
            if (trigger === 'NextBar') {
                atBar = Math.ceil(currentBar + leadBars);
            } else if (trigger === 'NextBeat') {
                const beatStep = 1 / Math.max(1, this.clock.numerator);
                atBar =
                    Math.ceil((currentBar + leadBars) / beatStep) * beatStep;
            }
        }

        const updatedSlots = [
            ...plan.diff.addedSlots,
            ...plan.diff.updatedSlots,
        ];
        const command: SessionPlaybackCommand = {
            atBar,
            bufferPath: normalizedPath,
            clock: { ...this.clock },
            kind: 'run',
            senderId,
            seq: ++this.playbackSeq,
            source: effectiveSource,
            ...(plan.diff.staleSlots.length > 0
                ? { staleSlots: [...plan.diff.staleSlots] }
                : {}),
            ...(targetSlotIds !== undefined
                ? { targetSlotIds: [...targetSlotIds] }
                : {}),
            trigger,
            ...(updatedSlots.length > 0 ? { updatedSlots } : {}),
        };
        this.lastCommittedSlotIds = [
            ...plan.diff.addedSlots,
            ...plan.diff.updatedSlots,
            ...plan.diff.unchangedSlots,
        ];
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    stop(senderId: string): SessionPlaybackCommand {
        this.committedRegistries.clear();
        this.lastCommittedSlotIds = [];
        const now = Date.now();
        this.clock = {
            ...this.clock,
            originBar: barAtHostMs(this.clock, now),
            originHostMs: now,
            playing: false,
        };
        const command: SessionPlaybackCommand = {
            clock: { ...this.clock },
            kind: 'stop',
            senderId,
            seq: ++this.playbackSeq,
        };
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }
}
