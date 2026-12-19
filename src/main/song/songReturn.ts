import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { withLiveControl } from '../committedSlots';
import { SlotRegistry, type CommittedSlot } from '../dsl/slotRegistry';
import type { LiveControlCommitOptions } from '../session/hostCommittedControl';
import { slotTextsOf, withSlotFrom } from './composeCue';

/** A run's slot snapshots and source. */
export interface ReturnRun {
    snapshots: ReadonlyMap<string, CommittedSlot>;
    source: string;
}

/** `source` as a run of it commits its slots. */
export function runOfSource(source: string): ReturnRun {
    const plan = new SlotRegistry().planMerge(
        buildPatchDocumentTree(parseShoreline(source, { recover: true })),
    );
    return { snapshots: plan.nextCommitted, source };
}

/**
 * What the song's slots return to when it stops: the buffer's committed
 * text of each as the song took it, revised by live control edits, and by
 * a re-attach, which hands the song the slot as the buffer's run left it.
 * It is also each slot's reference: a run of the buffer whose text of an
 * attached slot is its reference leaves the song's text playing there.
 */
export class SongReturn {
    private texts: Map<string, string> | null = null;

    constructor(private run: ReturnRun) {}

    /** The text slot `name` returns to, or null when it returns to nothing. */
    textOf(name: string): string | null {
        this.texts ??= slotTextsOf(this.run.source);
        return this.texts.get(name) ?? null;
    }

    /** Commits a live control edit into the return point. */
    revise(
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): void {
        const revised = withLiveControl(this.run, intent, options);
        if (revised) {
            this.set(revised);
        }
    }

    /** Makes slot `name` return to its text in `from`. */
    adopt(name: string, from: string): void {
        this.set(runOfSource(withSlotFrom(this.run.source, from, name)));
    }

    /**
     * `base` with each slot of `names` as it returns; a slot with nowhere
     * to go in `base`, which has a slot that doesn't parse, stays as it is.
     */
    over(base: string, names: Iterable<string>): string {
        let source = base;
        for (const name of names) {
            try {
                source = withSlotFrom(source, this.run.source, name);
            } catch {
                continue;
            }
        }
        return source;
    }

    private set(run: ReturnRun): void {
        this.run = run;
        this.texts = null;
    }
}
