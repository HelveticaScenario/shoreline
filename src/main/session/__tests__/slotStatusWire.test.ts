import { describe, expect, it } from 'vitest';
import type { SlotStatusEntry } from '../../../shared/dsl/slotTypes';
import type { SlotMergePlan } from '../../dsl/slotRegistry';
import { buildRunCommand } from '../hostRunCommand';
import { ControlMessageSchema } from '../protocolSchemas';
import { SLOT_STATUS_LIMITS } from '../slotStatusWire';

function status(i: number, overrides: Partial<SlotStatusEntry> = {}) {
    return {
        id: `track:t${i}`,
        kind: 'track',
        message: 'x'.repeat(5_000),
        name: 'n'.repeat(1_000),
        reason: 'upstream_error',
        status: i % 2 === 0 ? 'hole' : 'stale_running',
        ...overrides,
    } satisfies SlotStatusEntry;
}

describe('a run command with oversized slot statuses', () => {
    it('still passes the schema every peer validates it with', () => {
        const slotStatuses: SlotStatusEntry[] = [
            status(0, {
                blockers: Array.from({ length: 300 }, () => 'b'.repeat(900)),
            }),
            status(1, { id: `track:${'k'.repeat(600)}` }),
            ...Array.from({ length: 700 }, (_, i) => status(i + 2)),
        ];
        const plan = {
            diff: {
                addedSlots: [],
                holeSlots: [],
                pinnedDeletedSlots: [],
                removedSlots: [],
                staleSlots: [],
                unchangedSlots: [],
                updatedSlots: [],
            },
            slotStatuses,
        } as unknown as SlotMergePlan;
        const command = buildRunCommand({
            atBar: 4,
            bufferPath: 'main.sl',
            clock: {
                denominator: 4,
                numerator: 4,
                originBar: 0,
                originHostMs: 1_000,
                playing: true,
                tempo: 120,
            },
            plan,
            senderId: 'host',
            seq: 1,
            source: 'kick: 1',
            trigger: 'NextBar',
        });

        const parsed = ControlMessageSchema.safeParse({
            command,
            type: 'playback',
        });
        expect(parsed.success).toBe(true);
        if (command.kind !== 'run') {
            throw new Error('expected a run command');
        }
        expect(command.slotStatuses).toHaveLength(SLOT_STATUS_LIMITS.statuses);
        expect(command.slotStatuses?.[0].message?.endsWith('…')).toBe(true);
        // Every hole is still marked, even past the status limit.
        expect(command.holeSlots).toHaveLength(351);
    });
});
