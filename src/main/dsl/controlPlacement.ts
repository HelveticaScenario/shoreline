import { LineIndex, parseShoreline } from '@shoreline/lang';
import { findControlCalls } from '../../shared/dsl/controlCalls';
import { callSiteKey } from './astPosition';

/**
 * Reject any control or group the static scan does not place where
 * evaluation put it.
 */
export function assertControlsPlaced(
    source: string,
    controls: Array<{
        label: string;
        group: string[];
        sourceLocation?: { line: number; column: number };
    }>,
): void {
    const parsed = parseShoreline(source, { recover: true });
    const lines = new LineIndex(source);
    const placed = new Map(
        findControlCalls(parsed.program).map(
            ({ name, group }) =>
                [callSiteKey(lines, name.start), group] as const,
        ),
    );
    for (const { label, group, sourceLocation: loc } of controls) {
        if (!loc) {
            continue;
        }
        const scanned = placed.get(`${loc.line}:${loc.column}`);
        if (!scanned) {
            throw new Error(
                `Control "${label}" at line ${loc.line} must be created by a direct $slider/$btn/$toggleBtn/$cGroup call whose group, if given, is a $cGroup(...) call or a const bound to one ($cGroup params written as an object literal), so the Control panel can place it`,
            );
        }
        if (JSON.stringify(scanned) !== JSON.stringify(group)) {
            throw new Error(
                `Control "${label}" at line ${loc.line} is in group "${group.join(' / ')}" when evaluated, but the Control panel would place it in "${scanned.join(' / ')}" — pass the group as a $cGroup(...) call or a const bound to one that no other binding shadows`,
            );
        }
    }
}
