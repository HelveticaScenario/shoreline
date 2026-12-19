import type { SongScript } from '@shoreline/lang';
import { cueLabel, writtenCue } from '../../shared/song/songCues';
import type { SongProblem } from '../../shared/song/songTypes';
import type { CueRef } from '../../song/protocol';
import { SlotRegistry } from '../dsl/slotRegistry';
import type { PlaybackValidationResult } from '../session/sessionTypesInternal';
import { composeCue, slotTextsOf } from './composeCue';
import { realTimers, type ClockTimers } from './songClock';
import type { ReturnRun } from './songReturn';

/** The background check waits this long after the last change before it runs. */
export const VALIDATION_DEBOUNCE_MS = 500;

/** A slot that does not play as written, and why. */
export interface SlotProblem {
    slot: string;
    message: string;
}

/** What a run of a cue's patch does not play; throws when it does not run at all. */
export type CueValidator = (
    source: string,
    base: ReturnRun,
) => Promise<SlotProblem[]>;

export interface SongValidationHost {
    /** The run the song's cues compose over: the buffer as it plays. */
    base(): ReturnRun;
    attached(): ReadonlySet<string>;
    /** The text of scene or node `name` as the song plays it, or null when the history lacks it. */
    nodeText(name: string): string | null;
    validate: CueValidator;
    /** The problems changed. */
    changed(): void;
}

/** The slot problems of a validation `raw`, by slot name. */
function slotProblemsOf(raw: PlaybackValidationResult): SlotProblem[] {
    if (!('runtimeErrors' in raw)) {
        return [...raw].map(([slot, message]) => ({ message, slot }));
    }
    const problems = (raw.plan?.slotStatuses ?? [])
        .filter(
            ({ reason, status }) =>
                status !== 'synced' && reason !== 'unclaimed',
        )
        .map(({ id, message, name, reason }) => ({
            id,
            message: message ?? reason ?? 'It does not run',
            slot: name ?? id,
        }));
    const covered = new Set(problems.map(({ id }) => id));
    return [
        ...problems.map(({ message, slot }) => ({ message, slot })),
        ...[...raw.runtimeErrors]
            .filter(([id]) => !covered.has(id))
            .map(([slot, message]) => ({ message, slot })),
    ];
}

/**
 * A `CueValidator` that runs a cue's patch as a session host validates a
 * run, over `base`'s slots.
 */
export function candidateValidator(
    validate: (
        source: string,
        registry: SlotRegistry,
    ) => Promise<PlaybackValidationResult>,
): CueValidator {
    return async (source, base) => {
        const registry = new SlotRegistry();
        registry.commit(base.snapshots);
        return slotProblemsOf(await validate(source, registry));
    };
}

type Outcome = SlotProblem[] | { error: string };

/**
 * Why each key of a map cue names no slot: neither `base` nor the node it
 * plays has a slot of that name.
 */
function unknownSlots(
    cue: CueRef,
    base: string,
    nodeText: (name: string) => string | null,
): string[] {
    if (typeof cue === 'string') {
        return [];
    }
    const slots = new Set(slotTextsOf(base).keys());
    return Object.entries(cue).flatMap(([slot, name]) => {
        const text = nodeText(name);
        return slots.has(slot) || (text !== null && slotTextsOf(text).has(slot))
            ? []
            : [`No slot is named ${slot}, in the patch or in ${name}`];
    });
}

/**
 * The song's background check: composes each cue the script names
 * literally over the buffer as it plays and runs it, so a cue that will not
 * play as written shows before the playhead reaches it. Checks run one cue
 * at a time, and a newer check ends an older one; outcomes are kept by the
 * text they ran.
 */
export class SongValidation {
    problems: SongProblem[] = [];
    private generation = 0;
    private timer: unknown = null;
    private outcomes = new Map<string, Outcome>();

    constructor(
        private readonly script: SongScript,
        private readonly host: SongValidationHost,
        private readonly timers: ClockTimers = realTimers,
    ) {}

    /** Checks again once nothing changed for `VALIDATION_DEBOUNCE_MS`. */
    schedule(): void {
        this.cancelTimer();
        this.timer = this.timers.setTimeout(() => {
            this.timer = null;
            void this.check();
        }, VALIDATION_DEBOUNCE_MS);
    }

    /** Checks every literal cue now. */
    async check(): Promise<void> {
        this.cancelTimer();
        const generation = ++this.generation;
        const current = () => generation === this.generation;
        const base = this.host.base();
        const attached = this.host.attached();
        const outcomes = new Map<string, Outcome>();
        const run = async (source: string): Promise<Outcome> => {
            const outcome =
                outcomes.get(source) ??
                this.outcomes.get(source) ??
                (await this.host
                    .validate(source, base)
                    .catch((error: unknown) => ({
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    })));
            outcomes.set(source, outcome);
            return outcome;
        };
        const before = await run(base.source);
        const failing = new Set(
            'error' in before ? [] : before.map(({ slot }) => slot),
        );
        const problems: SongProblem[] = [];
        for (const ref of this.script.refs) {
            if (!current()) {
                return;
            }
            const cue = writtenCue(ref);
            if (cue === null) {
                if (this.script.scopes.length === 0) {
                    problems.push({
                        line: ref.line,
                        message:
                            'Name the slots this cue plays with scope(...): its scene is not written out.',
                        ref: '(computed)',
                    });
                }
                continue;
            }
            const problem = await this.problemOf(
                cue,
                base,
                attached,
                run,
                failing,
            );
            if (problem !== null) {
                problems.push({
                    line: ref.line,
                    message: problem,
                    ref: cueLabel(cue),
                });
            }
        }
        if (!current()) {
            return;
        }
        this.outcomes = outcomes;
        if (JSON.stringify(problems) !== JSON.stringify(this.problems)) {
            this.problems = problems;
            this.host.changed();
        }
    }

    dispose(): void {
        this.generation++;
        this.cancelTimer();
    }

    /** Why `cue` will not play as written, or null when it will. */
    private async problemOf(
        cue: CueRef,
        base: ReturnRun,
        attached: ReadonlySet<string>,
        run: (source: string) => Promise<Outcome>,
        failing: ReadonlySet<string>,
    ): Promise<string | null> {
        const nodeText = (name: string) => this.host.nodeText(name);
        const problems = unknownSlots(cue, base.source, nodeText);
        const composed = composeCue(base.source, cue, nodeText, attached);
        problems.push(...composed.failures.map(({ error }) => error));
        const outcome = await run(composed.source);
        if ('error' in outcome) {
            problems.push(outcome.error);
        } else {
            problems.push(
                ...outcome
                    .filter(({ slot }) => !failing.has(slot))
                    .map(({ message, slot }) => `${slot}: ${message}`),
            );
        }
        return problems.length === 0 ? null : problems.join('; ');
    }

    private cancelTimer(): void {
        if (this.timer !== null) {
            this.timers.clearTimeout(this.timer);
            this.timer = null;
        }
    }
}
