import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { fuzzOptions } from '../../../main/song/__tests__/fuzzRuns';
import {
    bindingMatches,
    songMidiBindingSchema,
    type SongMidiBinding,
    type SongMidiEvent,
} from '../songMidi';

const DEVICES = [
    'Launchpad X',
    'LAUNCHPAD Mini MK3',
    'IAC Driver Bus 1',
    'Computer Keyboard',
    'Arturia KeyStep 37',
];

type MatchEvent = Pick<SongMidiEvent, 'kind' | 'number' | 'channel' | 'device'>;

/** Small number and channel ranges, so random bindings and events meet often. */
const number = fc.integer({ min: 0, max: 3 }).map((n) => n * 42);
const channel = fc.integer({ min: 1, max: 3 }).map((c) => (c === 3 ? 16 : c));
const device = fc.constantFrom(...DEVICES);

const bindingArb: fc.Arbitrary<SongMidiBinding> = fc.record(
    {
        kind: fc.constantFrom('note' as const, 'cc' as const),
        number,
        channel,
        device: fc.oneof(
            device,
            fc
                .tuple(device, fc.nat(), fc.nat(), fc.boolean())
                .map(([name, a, b, upper]) => {
                    const start = a % name.length;
                    const end = start + 1 + (b % (name.length - start));
                    const part = name.slice(start, end);
                    return upper ? part.toUpperCase() : part.toLowerCase();
                }),
            fc.constantFrom('Bus 2', 'xyz'),
        ),
    },
    { requiredKeys: ['kind', 'number'] },
);

const eventArb: fc.Arbitrary<MatchEvent> = fc.record({
    kind: fc.constantFrom(
        'press' as const,
        'release' as const,
        'change' as const,
    ),
    number,
    channel,
    device,
});

/** Matching spelled out field by field, independently of `bindingMatches`. */
function reference(binding: SongMidiBinding, event: MatchEvent): boolean {
    const kindAgrees =
        binding.kind === 'note'
            ? event.kind === 'press' || event.kind === 'release'
            : event.kind === 'change';
    if (!kindAgrees || binding.number !== event.number) {
        return false;
    }
    if (binding.channel !== undefined && binding.channel !== event.channel) {
        return false;
    }
    if (binding.device === undefined) {
        return true;
    }
    const name = event.device.toLowerCase();
    const part = binding.device.toLowerCase();
    for (let i = 0; i + part.length <= name.length; i++) {
        if (name.slice(i, i + part.length) === part) {
            return true;
        }
    }
    return false;
}

describe('bindingMatches against a reference matcher', () => {
    test('agrees on random bindings and events, and any binding listening counts', async () => {
        await fc.assert(
            fc.property(
                fc.array(bindingArb, { maxLength: 6 }),
                eventArb,
                (bindings, event) => {
                    for (const binding of bindings) {
                        expect(songMidiBindingSchema.parse(binding)).toEqual(
                            binding,
                        );
                        expect(bindingMatches(binding, event)).toBe(
                            reference(binding, event),
                        );
                    }
                    expect(bindings.some((b) => bindingMatches(b, event))).toBe(
                        bindings.some((b) => reference(b, event)),
                    );
                },
            ),
            fuzzOptions(500),
        );
    });
});
