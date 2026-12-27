/**
 * Formatting lays out the code and is nobody's edit: whatever each performer
 * holds, and what their update plays, is the same after it.
 */

import { diffEdits, parseShoreline, sameProgram } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { formatShorelineText } from '../../../lsp/formatting';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type { EditKind } from '../../../shared/sessionTypes';
import { createHostSim } from './hostSim';

const PATH = 'song.sl';
const [ANA, BEN, CY] = ['ana', 'ben', 'cy'];

const isSame = (one: string, other: string) =>
    sameProgram(parseShoreline(one), parseShoreline(other));

async function session(...lines: string[]) {
    const sim = await createHostSim({ [PATH]: lines.join('\n') });
    const { edit, host, replace, run } = sim;
    const text = () => host.docs.getContent(PATH)!;
    const layOut = (peer: string, next: string) =>
        edit(
            peer,
            PATH,
            (doc) => {
                for (const each of diffEdits(text(), next).reverse()) {
                    doc.delete(each.start, each.end - each.start);
                    doc.insert(each.start, each.text);
                }
            },
            'format',
        );
    await run(ANA, PATH);
    return {
        ...sim,
        /** Formats the whole patch, as Format Document does. */
        format: async (peer: string) =>
            layOut(
                peer,
                await formatShorelineText(text(), resolvePrettierOptions()),
            ),
        layOut,
        owners: () => sim.owners(PATH),
        run: (peer: string) => run(peer, PATH),
        text,
        type: (
            peer: string,
            search: string,
            written: string,
            kind?: EditKind,
        ) => replace(peer, PATH, search, written, kind),
    };
}

describe('formatting', () => {
    it('is nobody’s edit where nobody has edited', async () => {
        const { format, owners, run, text } = await session(
            "a:$saw('c2',{sync:2,fm:1})",
            'b: $sine("e4")',
        );
        await format(BEN);
        const formatted = [
            "a: $saw('c2', { sync: 2, fm: 1 })",
            "b: $sine('e4')",
        ].join('\n');
        expect(text()).toBe(formatted);
        expect(owners()).toEqual([]);
        expect(await run(CY)).toBe(formatted);
    });

    it('leaves an edit with whoever holds it', async () => {
        const { format, owners, run, text, type } = await session(
            "a: $saw('c2', { fm: 1 })",
        );
        type(BEN, 'fm: 1', 'fm: 1,sync:2');
        await format(CY);
        expect(text()).toBe("a: $saw('c2', { fm: 1, sync: 2 })");
        expect(owners()).toEqual([BEN]);
        expect(await run(BEN)).toBe("a: $saw('c2', { fm: 1, sync: 2 })");
        expect(owners()).toEqual([]);
    });

    it('leaves what others hold out of an update after it', async () => {
        const { format, owners, run, type } = await session(
            "a: $saw('c2',{fm:1})",
            "b: $sine('e4').lpf(800)",
        );
        type(ANA, 'fm:1', 'fm:3');
        type(BEN, '.lpf(800)', '');
        type(CY, "b: $sine('e4')", "z:$tri('c3')\nb: $sine('e4')");
        await format(ANA);
        expect(new Set(owners())).toEqual(new Set([ANA, BEN, CY]));
        expect(await run(ANA)).toBe(
            "a: $saw('c2', { fm: 3 })\nb: $sine('e4').lpf(800)",
        );
        expect(new Set(owners())).toEqual(new Set([BEN, CY]));
        expect(await run(CY)).toBe(
            "a: $saw('c2', { fm: 3 })\nz: $tri('c3')\nb: $sine('e4').lpf(800)",
        );
        expect(owners()).toEqual([BEN]);
    });

    it('that is undone is nobody’s edit either', async () => {
        const { format, layOut, owners, run, text, type } = await session(
            "a:$saw('c2',{fm:1})",
            "b: $sine('e4')",
        );
        type(BEN, 'fm:1', 'fm:1,sync:2');
        const before = text();
        await format(CY);
        layOut(CY, before);
        expect(text()).toBe(before);
        expect(owners()).toEqual([BEN]);
        expect(await run(CY)).toBe("a:$saw('c2',{fm:1})\nb: $sine('e4')");
    });

    it('that is undone where someone deleted some of it leaves no layout with anyone', async () => {
        const { format, layOut, run, text, type } = await session(
            'a:$saw("c2",{fm:1})',
            'b:$sine("e4")',
        );
        await format(CY);
        type(BEN, "'c2', ", '');
        // The undo finds its quotes and not what was between them.
        layOut(CY, 'a:$saw(""{fm:1})\nb:$sine("e4")');
        expect(await run(ANA)).toBe('a:$saw(\'c2\', {fm:1})\nb:$sine("e4")');
        type(CY, '""', '');
        expect(await run(BEN)).toBe(text());
    });

    it('while an update is on its way is not left to anyone', async () => {
        const { format, hold, land, owners, run, text, type } = await session(
            "a:$saw('c2',{fm:1})",
            "b:$sine('e4')",
        );
        type(BEN, 'fm:1', 'fm:4');
        hold();
        const update = run(BEN);
        await format(CY);
        land();
        await update;
        expect(owners()).toEqual([]);
        expect(await run(CY)).toBe(text());
        expect(text()).toBe("a: $saw('c2', { fm: 4 })\nb: $sine('e4')");
    });

    it('goes in an update that no longer parses without it', async () => {
        const { format, owners, run, text, type } = await session(
            'const level = 3',
            "a: $saw('c2')",
            '    .amp(2)',
        );
        type(BEN, "a: $saw('c2')\n", '');
        await format(CY);
        expect(text()).toBe('const level = (3).amp(2)');
        expect(new Set(owners())).toEqual(new Set([BEN]));
        expect(isSame(await run(BEN), 'const level = (3).amp(2)')).toBe(true);
    });

    it('that takes out the line break between two edits asks before it plays one without the other', async () => {
        const { format, run, text, type } = await session(
            'a: $saw("c2")',
            '    .lpf(800)',
            '    .amp(2)',
            'b: $sine("e4")',
        );
        type(ANA, 'a: ', 'z: $tri(1)\na: ');
        type(BEN, 'a: $saw("c2")\n', '');
        await format(CY);
        expect(text()).toBe("z: $tri(1).lpf(800).amp(2)\nb: $sine('e4')");
        await expect(run(ANA)).rejects.toThrow('"kind":"needs"');
    });

    it('that ends a statement with a line leaves the update it is in alone', async () => {
        const { format, run, type } = await session("a: $saw('c2')");
        type(ANA, 'a: ', "z: $tri('c1')\na: ");
        type(CY, 'z: ', 'const k = 3;z: ');
        await format(BEN);
        expect(await run(CY)).toBe("const k = 3\na: $saw('c2')");
    });

    it('that breaks a chain keeps a module and what it replaced apart', async () => {
        const { format, run, type } = await session(
            "b: $mix([$sine('e4'),$tri('g3')]).hpf(200).track({gain:4})",
        );
        type(CY, 'track', 'reverb');
        await format(BEN);
        type(CY, 'hpf', 'lpf');
        type(ANA, 'gain: 4', 'gain: 5');
        expect(await run(ANA)).toBe(
            [
                "b: $mix([$sine('e4'), $tri('g3')])",
                '  .hpf(200)',
                '  .reverb({ gain: 5 })',
            ].join('\n'),
        );
    });

    it.each([ANA, BEN])(
        'keeps a renamed track whole in the update of %s',
        async (peer) => {
            const { format, run, type } = await session(
                "bass:$saw('c2',{fm:1}).lpf(800)",
                "lead: $sine('e4')",
            );
            type(ANA, 'bass', 'low');
            await format(CY);
            type(BEN, '800', '900');
            await expect(run(peer)).rejects.toThrow('"kind":"needs"');
        },
    );

    it.each([
        ['an option', 'fm: 1', 'fm: 1,sync:2', ['sync: 2', 'sync: 4']],
        [
            'a track',
            'a: ',
            "z:$tri('c1',{fm:1})\na: ",
            ["$tri('c1'", "$tri('c3'"],
        ],
    ] as const)(
        'leaves %s to be given back when a change to it is undone',
        async (_, search, added, [was, is]) => {
            const { format, owners, type } = await session(
                "a: $saw('c2', { fm: 1 })",
            );
            type(BEN, search, added);
            type(CY, was.replaceAll(' ', ''), is.replaceAll(' ', ''));
            expect(owners()).toEqual([CY]);
            await format(ANA);
            type(CY, is, was, 'undo');
            expect(owners()).toEqual([BEN]);
        },
    );

    it('beside a line that someone emptied leaves it theirs when a track is added', async () => {
        const { edit, format, run, text, type } = await session(
            "a: $saw('c2')",
            '',
            "b: $sine('e3')",
            '',
            'c: $noise()',
            '',
        );
        type(BEN, 'c: $noise()', '');
        await format(ANA);
        const end = text().indexOf("'e3')") + "'e3')".length;
        edit(ANA, PATH, (doc) => doc.insert(end, "\nt: $tri('a1')"));
        expect(await run(ANA)).toContain('c: $noise()');
        expect(await run(BEN)).not.toContain('$noise');
    });

    it('before a control moves leaves nothing of it with who moved it', async () => {
        const { format, hold, host, land, owners, run, text, type } =
            await session('a: $saw("c2").lpf($slider("x",1,0,5))');
        hold();
        const update = run(ANA);
        await format(BEN);
        host.onControlApply(
            {
                bufferPath: PATH,
                group: ['a'],
                kind: 'slider',
                label: 'x',
                value: 2,
            },
            BEN,
        );
        type(BEN, "'x', 1", "'x', 2", 'control');
        await host.commitControlIntent(
            {
                action: { type: 'gain', value: 3 },
                bufferPath: PATH,
                kind: 'mixer',
                main: false,
                trackKey: 'a',
            },
            BEN,
        );
        land();
        await update;
        expect(owners()).toEqual([]);
        expect(text()).toBe(
            "a: $saw('c2').lpf($slider('x', 2, 0, 5)).track({ gain: 3 })",
        );
    });

    it('before a session starts is not the host’s edit', async () => {
        const played = "a:$mix([$saw('c2').lpf(800),$tri('g3')]).lpf(4000)";
        const added = played.replace("$tri('g3')", "$tri('g3'),$sine('e4')");
        const text = "a: $mix([$saw('c2').lpf(800), $tri('g3')]).lpf(4000)";
        const { replace, run } = await createHostSim(
            { [PATH]: text },
            undefined,
            played,
        );
        replace(BEN, PATH, "$tri('g3')", "$tri('g3'), $sine('e4')");
        expect(isSame(await run(BEN, PATH), added)).toBe(true);
    });

    it('that changed a value leaves it with whoever holds the code', async () => {
        const { layOut, owners, type } = await session("a: $saw('c2',{fm:1})");
        type(BEN, 'fm:1', 'fm:1,sync:2');
        layOut(CY, "a: $saw('c2', { fm: 1, sync: 3 })");
        expect(owners()).toEqual([BEN]);
    });
});
