import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { assembleSnapshots, SlotRegistry } from '../dsl/slotRegistry';
import {
    commitControlToRegistry,
    patchRunSource,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import { deleteMapKeysUnder, remapMapKeys } from './sessionPathMaps';

/** A buffer's committed slots and the source its last run played as. */
interface Baseline {
    registry: SlotRegistry;
    source: string;
}

/**
 * The committed baseline of the buffer the session plays: the slots claims,
 * scoped runs and live control commits work against, and the source its last
 * run played, which Back to buffer replays. Only that buffer keeps one, and
 * an audition never replaces it.
 */
export class HostBaselines {
    private readonly baselines = new Map<string, Baseline>();

    /** `normalizedPath`'s committed slots, or undefined when it has none. */
    registry(normalizedPath: string): SlotRegistry | undefined {
        return this.baselines.get(normalizedPath)?.registry;
    }

    /** Makes `registry`, which played as `source`, the only baseline: `normalizedPath`'s. */
    commit(
        normalizedPath: string,
        registry: SlotRegistry,
        source: string,
    ): void {
        this.baselines.clear();
        this.baselines.set(normalizedPath, { registry, source });
    }

    clear(): void {
        this.baselines.clear();
    }

    remapPath(oldNorm: string, newNorm: string): void {
        remapMapKeys(this.baselines, oldNorm, newNorm);
    }

    deletePath(normalized: string): void {
        deleteMapKeysUnder(this.baselines, normalized);
    }

    /** The source Back to buffer plays for `normalizedPath`, or null without a baseline. */
    returnSource(normalizedPath: string): string | null {
        const baseline = this.baselines.get(normalizedPath);
        return baseline?.registry.snapshots.size ? baseline.source : null;
    }

    /**
     * The registry a run of `normalizedPath` merges over: the baseline, which
     * its commit advances, or a detached one for a buffer without a baseline,
     * which joins only when `commit` takes it, so a run that fails or is
     * superseded leaves every baseline untouched. An audition always merges
     * over an empty one: it plays its node whole.
     */
    runRegistry(normalizedPath: string, audition: boolean): SlotRegistry {
        const baseline = audition ? undefined : this.registry(normalizedPath);
        return baseline ?? new SlotRegistry();
    }

    /**
     * Commits a live control edit into `normalizedPath`'s baseline and the
     * source it plays as. Returns the slot text it changed, or null when it
     * changes nothing.
     */
    commitControl(
        normalizedPath: string,
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions,
    ): ReturnType<typeof commitControlToRegistry> {
        const baseline = this.baselines.get(normalizedPath);
        const committed =
            baseline &&
            commitControlToRegistry(baseline.registry, intent, options);
        if (!baseline || !committed) {
            return null;
        }
        // The slots hold the edit even where the source cannot place it.
        baseline.source =
            patchRunSource(baseline.source, committed, intent, options) ??
            assembleSnapshots(baseline.registry.snapshots);
        return committed;
    }
}
