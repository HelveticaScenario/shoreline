import type { SongPlan } from '../songPlan';
import type { EngineModel } from './songLaunchModel';

/** A bar the engine model is read at, and where it is not judged. */
export const SAMPLE = 1 / 24;

/**
 * Whatever its plan says, the engine plays one scene through each stretch
 * the arrangement stands still in, but where a launch plays over it or the
 * bar is excused, and from a `'before'` hold the scene that played just
 * before it. Returns what broke that.
 */
export function heldProblems(
    engine: EngineModel,
    windows: readonly { from: number; plan: SongPlan }[],
    skipped: (bar: number) => boolean,
    end: number,
): string[] {
    const problems: string[] = [];
    for (const [w, { from, plan }] of windows.entries()) {
        const until = Math.min(windows[w + 1]?.from ?? end, end - 1.2);
        const points = plan.time.breakpoints;
        const covered = (bar: number) =>
            plan.launches.some(
                ({ at, bars }) =>
                    bar >= at - 1e-6 &&
                    (bars === null || bar < at + bars + 1e-6),
            );
        for (const [i, point] of points.entries()) {
            const stop = Math.min(points[i + 1]?.song ?? Infinity, until);
            if (point.rate !== 0 || stop <= Math.max(point.song, from)) {
                continue;
            }
            const heard = new Set<string | null>();
            for (
                let bar = Math.max(point.song, from) + 0.002;
                bar < stop;
                bar += SAMPLE
            ) {
                if (!skipped(bar) && !covered(bar)) {
                    heard.add(engine.at(bar));
                }
            }
            const before = point.song - SAMPLE;
            if (
                point.holds === 'before' &&
                before > Math.max(from, 0) &&
                !skipped(before) &&
                !covered(before)
            ) {
                heard.add(engine.at(before));
            }
            if (heard.size > 1) {
                problems.push(
                    `held from ${point.song}: ${[...heard].join(', ')}`,
                );
            }
        }
    }
    return problems;
}
