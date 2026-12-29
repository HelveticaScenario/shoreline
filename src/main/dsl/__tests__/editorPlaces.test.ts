/**
 * A performer's update in a session leaves out what others typed, so the patch
 * run and the text in the editor differ. Places in its errors and results are
 * where the same code is in the editor.
 */
import { validatePatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import type { ExecutedPatch } from '../patchExecution';
import { patchRefusal } from '../patchRefusal';
import { executed, refused } from './execution';

const COMMENTS = ['// 1', '// 2', '// 3', '// 4', '// 5'];
const text = (...lines: string[]) => lines.join('\n');

describe('the line an error names', () => {
    const chain = (call: string) => [call, '    .gain($hzToV(k))'];

    it.each([
        [
            "the editor's, below lines the patch lacks",
            ['const k = -3', 'lead: $sine($hzToV(k))'],
            [...COMMENTS, 'const k = -3', 'lead: $sine($hzToV(k))'],
            / \(line 7\)$/,
        ],
        [
            "the editor's, in a chain whose first line someone else edited",
            ['const k = -3', 'lead: $sine(1)', ...chain("bass: $saw('c3')")],
            [
                ...COMMENTS,
                'const k = -3',
                'lead: $sine(1)',
                ...chain("bass: $saw('d3')"),
            ],
            / \(line 9\)$/,
        ],
        [
            'the first of its statement when the failing text is gone from the editor',
            ['const k = -3', ...chain("bass: $saw('c3')")],
            [...COMMENTS, 'const k = -3', '', "bass: $saw('c3')"],
            / \(line 8\)$/,
        ],
        [
            'left out when the editor lacks the statement',
            ['const k = -3', ...chain("bass: $saw('c3')")],
            ['const k = -3'],
            /positive$/,
        ],
        [
            'that of its own statement, below a like one the patch lacks',
            ['let k = 1', 'k = $hzToV(-3)', 'lead: $sine(k)'],
            ['let k = 1', 'k = 2', 'k = $hzToV(-3)', 'lead: $sine(k)'],
            / \(line 3\)$/,
        ],
        [
            'that of its own statement, which does not parse in the editor',
            ['let k = 1', 'k = $hzToV(-3)'],
            ['let k = 1', 'k = 2', 'k = $hzToV(-3'],
            / \(line 3\)$/,
        ],
    ])('is %s', async (_which, played, editor, line) => {
        const { errors } = await refused(played, {
            editorSource: text(...editor),
        });
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('Frequency must be positive');
        expect(errors[0]).toMatch(line);
    });

    it.each([
        ['unfinished', 'bass: $saw("c2").'],
        ['with a token too many', 'bass: $saw(])'],
        ['in a comment that never ends', 'bass: $saw(1)\n/* lead: $saw(2)'],
        ['that throws', "throw new Error('no cue')"],
        [
            'that throws with lines of its own',
            "throw new Error('(line 1) at line 1')",
        ],
        ['in the middle of the message', 'lead: $sine("60m")'],
    ])(
        'is all that differs from the patch run alone: %s',
        async (_which, played) => {
            const alone = await refused(played);
            const [message] =
                alone.diagnostics.length > 0
                    ? [patchRefusal(played, alone.diagnostics).message]
                    : alone.errors;
            const { diagnostics, errors } = await refused(played, {
                editorSource: text(...COMMENTS, played),
            });
            expect(diagnostics).toEqual([]);
            expect(errors).toEqual([
                message.replace(/(\(line |at line )1(?=\)$|:)/, '$16'),
            ]);
        },
    );

    it("is the editor's for a module the engine cannot play", async () => {
        const played = ['bass: $saw("c2")', 'lead: $saw("e4")'];
        const { errors } = await refused(played, {
            editorSource: text(...COMMENTS, ...played),
            validatePatch: () => [
                { field: 'freq', message: 'bad', moduleId: 'lead/$saw-1' },
            ],
        });
        expect(errors).toEqual(['freq: bad (line 7)']);
    });
});

describe('what a patch shows in the editor', () => {
    interface Placed {
        sourceLocation?: { offset: number; line: number };
    }
    const offsetOf = (placed: object | undefined) =>
        (placed as Placed | undefined)?.sourceLocation?.offset;

    /** The text in `editor` where the pattern of track `track` plays. */
    function patternIn(
        { execution }: ExecutedPatch,
        track: string,
        editor: string,
    ): string | null {
        const { params } = execution.patch.modules.find(
            ({ id, moduleType }) =>
                id.startsWith(`${track}/`) && moduleType === '$cycle',
        )!;
        const spans = (
            params as {
                __argument_spans?: Record<
                    string,
                    { start: number; end: number }
                >;
            }
        ).__argument_spans;
        const [span] = Object.values(spans ?? {});
        return span ? editor.slice(span.start, span.end) : null;
    }

    const KICK =
        'kick: $tr808.kick($`x ~ x x`, { tone: 0.5 }).lpf($slider("cutoff", 1200, 100, 5000)).scope()';

    it('stays on its code when others edit the same track', async () => {
        const editorSource = `_${KICK.replace('0.5', '0.85')}`;
        const patch = await executed(KICK, { editorSource });
        const { patch: graph, sliders } = patch.execution;
        expect(offsetOf(graph.vuMeters[0])).toBe(0);
        expect(offsetOf(sliders[0])).toBe(editorSource.indexOf('$slider'));
        expect(offsetOf(graph.scopes[0])).toBe(
            offsetOf((await executed(editorSource)).execution.patch.scopes[0]),
        );
        expect(patternIn(patch, 'kick', editorSource)).toContain('x ~ x x');
    });

    it('is hidden where its own code has changed', async () => {
        const editorSource = KICK.replace('x ~ x x', 'x x x x');
        const patch = await executed(KICK, { editorSource });
        expect(patternIn(patch, 'kick', editorSource)).toBeNull();
        expect(offsetOf(patch.execution.sliders[0])).toBe(
            editorSource.indexOf('$slider'),
        );
    });

    it('stays on its code below a track that is broken or gone', async () => {
        const lead = 'lead: $saw($`c4 e4 b4`)';
        const editorSource = text('const note = (', '', lead);
        const patch = await executed(text('bass: $saw("c2").lpf(800)', lead), {
            editorSource,
        });
        const { patch: graph, sourceLocationMap } = patch.execution;
        expect(patternIn(patch, 'lead', editorSource)).toContain('c4 e4 b4');
        expect(sourceLocationMap.get('lead/$saw-1')?.line).toBe(3);
        expect(sourceLocationMap.get('bass/$saw-1')).toBeUndefined();
        expect(validatePatchGraph(graph)).toEqual([]);
    });

    it('stays on its own statement, below a like one the patch lacks', async () => {
        const played = [
            'let level = $sine(1)',
            'level = level.add($saw(2))',
            'lead: $sine(level)',
        ];
        const { execution } = await executed(played, {
            editorSource: text(
                played[0],
                'level = level.add($tri(9))',
                ...played.slice(1),
            ),
        });
        const [saw] = [...execution.sourceLocationMap].filter(([id]) =>
            id.includes('$saw'),
        );
        expect(saw[1].line).toBe(3);
    });

    it('is back once the text it was in is', async () => {
        const source = text(
            'bass: $tr808.kick($`x ~ x x`).lpf($slider("cut", 1200, 100, 5000)).scope()',
            'lead: $sine("c4")',
        );
        const places = ({ execution }: ExecutedPatch) =>
            structuredClone({
                calls: [execution.callEndLines, execution.moduleChannels],
                modules: execution.sourceLocationMap,
                patch: execution.patch,
                patterns: execution.interpolationResolutions,
                shown: execution.sliders,
                tracks: execution.outputResolutions,
            });
        const patch = await executed(source);
        const ran = places(patch);
        patch.remapForEditor(source.replace(').lpf', '.lpf'));
        expect(places(patch)).not.toEqual(ran);
        patch.remapForEditor(source);
        expect(places(patch)).toEqual(ran);
    });

    it('stays on the label of each picture, below a track that is new, and nowhere for Main', async () => {
        const played = ['back: $v.osc(9)', 'trail$1: $v.src(1)'];
        const editorSource = text(
            ...COMMENTS,
            played[0],
            'glow: $v.shape()',
            '_trail$1: $v.src(1).hue(0.1)',
        );
        const { execution, remapForEditor } = await executed(text(...played), {
            editorSource,
        });
        const placed = () => execution.videoStrips.map(offsetOf);
        expect(placed()).toEqual([
            editorSource.indexOf('back'),
            editorSource.indexOf('_trail'),
            undefined,
        ]);
        remapForEditor(played[1]);
        expect(placed()).toEqual([undefined, 0, undefined]);
    });

    it('is below a call that takes more lines in the editor', async () => {
        const call = (...params: string[]) =>
            text('kick: $tr808.kick($`x ~ x x`, {', ...params, '}).scope()');
        const { execution } = await executed(call('  tone: 0.5,'), {
            editorSource: call('  tone: 0.5,', '  decay: 0.4,'),
        });
        expect(Math.max(...Object.values(execution.callEndLines))).toBe(4);
    });

    it('moves along when the editor changes again', async () => {
        const source = 'bass: $saw("c2").scope()';
        const { execution, remapForEditor } = await executed(source);
        const scopeAt = () => offsetOf(execution.patch.scopes[0]);
        const before = scopeAt()!;
        const once = `// one\n${source}`;
        const twice = `// two\n${once}`;
        remapForEditor(once);
        expect(scopeAt()).toBe(before + once.indexOf(source));
        remapForEditor(twice);
        expect(scopeAt()).toBe(before + twice.indexOf(source));
    });
});
