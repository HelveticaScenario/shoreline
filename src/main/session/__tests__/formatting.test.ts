/**
 * Formatting lays out the code and is nobody's edit: whatever each performer
 * holds, and what their update plays, is the same after it.
 */

import { diffEdits, parseShoreline, sameProgram } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { formatShorelineText } from '../../../lsp/formatting';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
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
        type: (peer: string, search: string, written: string) =>
            replace(peer, PATH, search, written),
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

    it('that changed a value leaves it with whoever holds the code', async () => {
        const { layOut, owners, type } = await session("a: $saw('c2',{fm:1})");
        type(BEN, 'fm:1', 'fm:1,sync:2');
        layOut(CY, "a: $saw('c2', { fm: 1, sync: 3 })");
        expect(owners()).toEqual([BEN]);
    });
});
