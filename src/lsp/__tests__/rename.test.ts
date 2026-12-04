import { describe, expect, test } from 'vitest';
import type { Range } from 'vscode-languageserver-protocol';
import { shown } from './cursorText';
import {
    CHANNEL,
    NO_NAME,
    NOT_OURS,
    ask,
    declared,
    refusal,
    refusesRename,
    renamed,
    renames,
    taken,
} from './renameHarness';
import { client, startClient } from './sharedClient';

startClient();

const TRACKS = [
    'S_sc: $group()',
    'bass$sc: $saw(seq := $`c2 e2`).amp($perc(seq))',
    'lead: $sine(seq).comp({ sidechain: sc })',
].join('\n');

const cursorAt = (offset: number) =>
    `${TRACKS.slice(0, offset)}|${TRACKS.slice(offset)}`;

describe('a track', () => {
    test.each([
        ['the prefix', 0],
        ['the middle of the prefix', 1],
        ['the name', 2],
        ['the end of the name', 4],
        ['the group suffix', TRACKS.indexOf('$sc:') + 1],
        ['the end of the suffix', TRACKS.indexOf('$sc:') + 3],
        ['a use', TRACKS.indexOf('sidechain: sc') + 12],
    ])('from %s', async (_, offset) => {
        const { answer, text } = await ask<{
            placeholder: string;
            range: Range;
        }>('prepareRename', cursorAt(offset));
        expect(answer.placeholder).toBe('sc');
        expect(shown(text, answer.range)).toMatch(/ sc$/);
        expect(await renamed(cursorAt(offset), 'drum_bus')).toBe(
            TRACKS.replace('S_sc', 'S_drum_bus')
                .replace('$sc:', '$drum_bus:')
                .replace('sidechain: sc', 'sidechain: drum_bus'),
        );
    });
});

renames('a track that', [
    [
        // Tracks that read each other, through a name in generated types.
        'a function reads',
        'const f = (): Collection => $saw(1).amp(aa)\na|a: f()\nbb: $saw(aa)',
        'cc',
        'const f = (): Collection => $saw(1).amp(cc)\ncc: f()\nbb: $saw(cc)',
    ],
    [
        'is a shorthand property',
        'S__k|ick$2: $saw(1)\nconst o = { kick }',
        'kik',
        'S__kik$2: $saw(1)\nconst o = { kick: kik }',
    ],
    ['keeps its name', 'fo|o: $saw(1)', 'foo', 'foo: $saw(1)'],
]);

const NOT_A_TRACK_NAME =
    'is not a track name. A track name is one word that does not start with a digit or _, e.g. bass_line';
const UNREADABLE = 'cannot name a track, since a patch cannot read it as one';

refusesRename('a track cannot be named', [
    [
        'with the mark of a muted track',
        'ki|ck: $saw(1)',
        '_bad',
        'a track name cannot start with _, which marks a muted track',
    ],
    [
        'with the mark of a soloed track',
        'ki|ck: $saw(1)',
        's_bad',
        'a track name cannot start with s_ or S_, which marks a soloed track',
    ],
    ['with a group', 'ki|ck: $saw(1)', 'a$b', `\`a$b\` ${NOT_A_TRACK_NAME}`],
    ['two words', 'ki|ck: $saw(1)', '1 bad', `\`1 bad\` ${NOT_A_TRACK_NAME}`],
    ['a keyword', 'ki|ck: $saw(1)', 'class', `class ${UNREADABLE}`],
    ['a constant', 'ki|ck: $saw(1)', 'null', `null ${UNREADABLE}`],
    ['a word of a statement', 'ki|ck: $saw(1)', 'let', `let ${UNREADABLE}`],
    [
        'as another track',
        'ki|ck: $saw(1)\nsnare: $saw(2)',
        'snare',
        'There is already a track named snare',
    ],
    ['as a variable', 'ki|ck: $saw(1)\nconst x = 1', 'x', declared('x')],
    [
        'as a bound name',
        'ki|ck: $saw(1)\nl: $sine(seq := 1)',
        'seq',
        declared('seq'),
    ],
    [
        'as a global',
        'ki|ck: $saw(1)',
        'Map',
        'Map is already taken by a global',
    ],
    [
        'as a constant that is a global',
        'ki|ck: $saw(1)',
        'undefined',
        'undefined is already taken by a global',
    ],
    [
        'as a parameter where it is read',
        'ki|ck: $saw(1)\nconst f = (x: Signal) => $mix([x, kick])',
        'x',
        taken('x'),
    ],
]);

refusesRename('a track is not renamed from', [
    ['a channel', 'kick$|2: $saw(1)', 'x', CHANNEL],
    ['a mono channel', 'kick$2|m: $saw(1)', 'x', CHANNEL],
    [
        'a group that is no track',
        'kick$n|one: $saw(1)',
        'x',
        'There is no track named none',
    ],
]);

describe('where there is nothing to rename', () => {
    test.each([
        ['kick: $s|aw(220)', NOT_OURS],
        ['kick: $tr9|09.kick(1)', NOT_OURS],
        ['kick: $tr909.ki|ck(1)', NOT_OURS],
        ['kick: $saw(1).am|p(1)', NOT_OURS],
        ['$adsr(1, { att|ack: 1 })', NOT_OURS],
        ['const s: Sig|nal = 1', NOT_OURS],
        ['Math.m|ax(1)', NOT_OURS],
        ['con|sole.log(1)', NOT_OURS],
        ['kick$|2: $saw(1)', CHANNEL],
        ['kick$n|one: $saw(1)', 'There is no track named none'],
        ['if (tr|ue) {}', NO_NAME],
        ['const a = 1|23', NO_NAME],
        ['no|thing(1)', NO_NAME],
        ['const a = 1 // h|i', NO_NAME],
    ])('%j says why', async (marked, message) => {
        await expect(ask('prepareRename', marked)).rejects.toEqual(
            refusal(message),
        );
    });

    test('a docs example answers nothing', async () => {
        const uri = 'file:///shoreline-docs/examples/rename.sl';
        client.open(uri, 'const n = 1');
        const at = {
            position: { character: 6, line: 0 },
            textDocument: { uri },
        };
        expect(
            await client.request('textDocument/prepareRename', at),
        ).toBeNull();
        expect(
            await client.request('textDocument/rename', {
                ...at,
                newName: 'x',
            }),
        ).toBeNull();
        client.close(uri);
    });
});
