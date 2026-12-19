import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { SlotRegistry } from '../dsl/slotRegistry';
import {
    commitControlToRegistry,
    patchRunSource,
    type LiveControlCommitOptions,
} from './hostCommittedControl';

interface ControlEdit {
    intent: SemanticControlIntent;
    options: LiveControlCommitOptions;
}

/**
 * Control edits committed into the latest prepared run's buffer since it
 * was prepared, which its commit replays over its own merge so a run that
 * waited on validation or the prepare barrier never reverts them.
 */
export class PreparedControlEdits<Prepared extends object> {
    private tracked: {
        prepared: Prepared;
        path: string;
        edits: ControlEdit[];
    } | null = null;

    /** Records edits to `path` for `prepared`, or nothing when it is null. */
    track(prepared: Prepared | null, path: string): void {
        this.tracked = prepared && { edits: [], path, prepared };
    }

    forget(): void {
        this.tracked = null;
    }

    note(
        path: string,
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): void {
        if (this.tracked?.path === path) {
            this.tracked.edits.push({ intent, options });
        }
    }

    /**
     * Commits the edits noted for `prepared` into `registry`, which holds its
     * merge, and returns `source` with them, then forgets them.
     */
    replay(prepared: Prepared, registry: SlotRegistry, source: string): string {
        const edits =
            this.tracked?.prepared === prepared ? this.tracked.edits : [];
        this.tracked = null;
        let replayed = source;
        for (const { intent, options } of edits) {
            const committed = commitControlToRegistry(
                registry,
                intent,
                options,
            );
            if (committed) {
                replayed =
                    patchRunSource(replayed, committed, intent, options) ??
                    replayed;
            }
        }
        return replayed;
    }
}
