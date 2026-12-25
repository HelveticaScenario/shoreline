import { beforeAll, describe, expect, test } from 'vitest';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { completeAt, typed } from './completionHarness';
import { client, startClient } from './sharedClient';

const INPUTS = ['IAC Driver Bus 1', 'KeyStep 37', "Dan's Keys"];
const DETAIL = /^MIDI input #\d$/;

startClient();

beforeAll(() => {
    client.server.updateMidiInputs(INPUTS);
});

const complete = (patch: string) => completeAt(client, patch);

async function devicesAt(patch: string): Promise<string[]> {
    const { items } = await complete(patch);
    return items
        .filter(({ detail }) => DETAIL.test(detail ?? ''))
        .map(({ label }) => label);
}

describe('a device in quotes', () => {
    test('is one of the inputs, in their order', async () => {
        const { items, labels } = await complete('$midiCV({ device: "|" })');
        expect(labels).toEqual(INPUTS);
        expect(items.map(({ detail }) => detail)).toEqual([
            'MIDI input #0',
            'MIDI input #1',
            'MIDI input #2',
        ]);
        expect(items.map(({ sortText }) => sortText)).toEqual([
            '000',
            '001',
            '002',
        ]);
    });

    test.each([
        // Typing a quote types the closing one too.
        ['$midiCV({ device: "|" })', '$midiCV({ device: "IAC Driver Bus 1" })'],
        ['$midiCV({ device: `|` })', '$midiCV({ device: `IAC Driver Bus 1` })'],
        ['$midiCV({ device: "|', '$midiCV({ device: "IAC Driver Bus 1"'],
        ["$midiCV({ device: '|", "$midiCV({ device: 'IAC Driver Bus 1'"],
        ["$midiCV({ device: '| })", "$midiCV({ device: 'IAC Driver Bus 1' })"],
        [
            '$midiCV({ device: "|IAC" })',
            '$midiCV({ device: "IAC Driver Bus 1" })',
        ],
        [
            '$midiCV({ device: "IAC Dr|" })',
            '$midiCV({ device: "IAC Driver Bus 1" })',
        ],
        [
            "m: $midiCC({ cc: 1, 'device': '|' }).lpf('c4')",
            "m: $midiCC({ cc: 1, 'device': 'IAC Driver Bus 1' }).lpf('c4')",
        ],
    ])('%s', async (patch, accepted) => {
        const { accept } = await complete(patch);
        expect(accept('IAC Driver Bus 1')).toBe(accepted);
    });

    test.each([
        "$midiCV({ device: '|' as any })",
        "$midiCV({ device: '|' satisfies string })",
        "$midiCV({ device: <any>'|' })",
        "$midiCV({ device: ('|') })",
        "$midiCV({ device: (d := '|') })",
        "$midiCV({ device: '|' } as const)",
        "$midiCV(({ device: '|' } as any)!)",
        '$midiCV({ device: `|` as any })',
        "$midiCV({ device: '|' as any",
    ])('%s, under a cast or a name', async (patch) => {
        const { accept, labels } = await complete(patch);
        expect(labels).toEqual(INPUTS);
        const [quote] = /['`]/.exec(patch)!;
        expect(accept('KeyStep 37')).toBe(
            patch.replace(/['`].*?['`]/, `${quote}KeyStep 37${quote}`),
        );
    });

    test('with no closing backtick, above lines that have some', async () => {
        const { accept, labels } = await complete(
            'a: $midiCV({ device: `|\nb: $saw($`c`)',
        );
        expect(labels).toEqual(INPUTS);
        expect(accept('KeyStep 37')).toBe(
            'a: $midiCV({ device: `KeyStep 37`\nb: $saw($`c`)',
        );
    });

    test('with its quote in it takes another', async () => {
        const { accept } = await complete("$midiCV({ device: '|' })");
        expect(accept("Dan's Keys")).toBe(`$midiCV({ device: "Dan's Keys" })`);
    });
});

describe('a device with no quotes yet', () => {
    test.each(['', 'Key|Step', '|KeyStep', 'K|'])('%s', async (value) => {
        const patch = `$midiCV({ device: ${value || '|'} })`;
        const { accept, labels } = await complete(patch);
        expect(labels.slice(0, INPUTS.length)).toEqual(INPUTS);
        expect(accept('KeyStep 37')).toBe("$midiCV({ device: 'KeyStep 37' })");
        expect(accept("Dan's Keys")).toBe(`$midiCV({ device: "Dan's Keys" })`);
    });

    test.each([
        ['$midiCV({ device: |', "$midiCV({ device: 'KeyStep 37'"],
        ['$midiCV({ device:|', "$midiCV({ device:'KeyStep 37'"],
        [
            "$midiCV({ device: |, mode: 'lane' })",
            "$midiCV({ device: 'KeyStep 37', mode: 'lane' })",
        ],
    ])('%s', async (patch, accepted) => {
        const { accept } = await complete(patch);
        expect(accept('KeyStep 37')).toBe(accepted);
    });

    test('is quoted as Format Document would', async () => {
        for (const [style, quote] of [
            ['double', '"'],
            ['backtick', '`'],
            ['single', "'"],
        ] as const) {
            client.server.updateSettings(
                resolvePrettierOptions({ quotes: style }),
            );
            const { accept } = await complete('$midiCV({ device: | })');
            expect(accept('KeyStep 37')).toBe(
                `$midiCV({ device: ${quote}KeyStep 37${quote} })`,
            );
        }
    });

    test('may be in an object that is cast', async () => {
        const { labels } = await complete('$midiCV({ device: | } as any)');
        expect(labels.slice(0, INPUTS.length)).toEqual(INPUTS);
    });

    test('may be a variable', async () => {
        const { labels } = await complete(
            "const myKeys = 'x'\n$midiCV({ device: | })",
        );
        expect(labels).toContain('myKeys');
    });
});

test.each(['bass:|', 'bass:| $saw(1)', 'const x = y ? 1 :|', '$f({ device:|'])(
    'a : in %s opens no list',
    async (patch) => {
        const { items } = await completeAt(client, patch, typed(':'));
        expect(items).toEqual([]);
    },
);

test('a : before a device opens the list of devices alone', async () => {
    const { labels } = await completeAt(
        client,
        '$midiCV({ device:| })',
        typed(':'),
    );
    expect(labels).toEqual(INPUTS);
});

test.each([
    'const o = { device: "|" }',
    '$saw("c2", { device: "|" })',
    '$midiCV({ device: { device: "|" } })',
    '$midiCV({ mode: "|" })',
    '$midiCV("|")',
    'const device = "|"',
    '$v.camera({ device: "|" })',
    '$midiCV({ device: "a"| })',
    '$midiCV({ device: "a", | })',
    '// $midiCV({ device: | })',
    '$midiCV({ [device]: "|" })',
    '$midiCV([{ device: "|" }] as any)',
])('%s is not where a MIDI device goes', async (patch) => {
    expect(await devicesAt(patch)).toEqual([]);
});

test('the list follows the devices', async () => {
    client.server.updateMidiInputs(['New']);
    expect(await devicesAt('$midiCV({ device: "|" })')).toEqual(['New']);
    client.server.updateMidiInputs([]);
    expect(await devicesAt('$midiCV({ device: | })')).toEqual([]);
});
