import type { PatchLocation, RunTable } from '@shoreline/lang';
import { atLine } from './captureSourceLocation';

/**
 * Reject any control or group that the Control panel, which reads the patch's
 * text alone, does not place where the run put it.
 */
export function assertControlsPlaced(
    placements: RunTable['controls'],
    controls: Array<{
        label: string;
        group: string[];
        sourceLocation?: PatchLocation;
    }>,
): void {
    const placed = new Map(
        placements.map(({ anchor, group }) => [anchor, group]),
    );
    for (const { label, group, sourceLocation: loc } of controls) {
        if (!loc) {
            continue;
        }
        const scanned = placed.get(loc.offset);
        if (!scanned) {
            throw new Error(
                `Control "${label}"${atLine(loc)} must be created by a direct $slider/$btn/$toggleBtn/$cGroup call whose group, if given, is a $cGroup(...) call or a binding to one ($cGroup params written as an object literal), so the Control panel can place it`,
            );
        }
        if (JSON.stringify(scanned) !== JSON.stringify(group)) {
            throw new Error(
                `Control "${label}"${atLine(loc)} is in group "${group.join(' / ')}" when evaluated, but the Control panel would place it in "${scanned.join(' / ')}" — pass the group as a $cGroup(...) call or a binding to one that no other binding shadows`,
            );
        }
    }
}
