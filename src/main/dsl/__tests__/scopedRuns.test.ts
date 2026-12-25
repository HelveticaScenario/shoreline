import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { describe, expect, it } from 'vitest';
import { slotTranspiler } from '../../../lsp/__tests__/tscCompiler';
import { executeSlotSubprograms } from '../slotExecutor';
import { SlotRegistry } from '../slotRegistry';

function update(
    registry: SlotRegistry,
    lines: readonly string[],
    targets?: readonly string[],
    editorLines?: readonly string[],
) {
    return executeSlotSubprograms(
        lines.join('\n'),
        schemas,
        registry,
        slotTranspiler,
        {
            editorSource: editorLines?.join('\n'),
            sampleRate: 48_000,
            targetSlotIds: targets && new Set(targets),
            validatePatch: validatePatchGraph,
        },
    );
}

/** A registry that plays `lines`. */
async function playing(...lines: string[]): Promise<SlotRegistry> {
    const registry = new SlotRegistry();
    expect((await update(registry, lines)).status).toBe('ok');
    return registry;
}

async function errorsOf(run: ReturnType<typeof update>) {
    const result = await run;
    expect(result.status).toBe('refused');
    return result.status === 'refused' ? result.errors : [];
}

describe('the line an error of a scoped run names', () => {
    const chain = (call: string) => [call, '    .gain($hzToV(k))'];
    const comments = ['// 1', '// 2', '// 3', '// 4', '// 5'];

    it("is the editor's, in a chain whose first line someone else edited", async () => {
        const registry = await playing(
            'const k = 3',
            'lead: $sine(1)',
            ...chain("bass: $saw('c3')"),
        );
        const edited = [
            ...comments,
            'const k = -3',
            'lead: $sine(1)',
            ...chain("bass: $saw('d3')"),
        ];
        expect(await errorsOf(update(registry, edited, ['const:k']))).toEqual([
            expect.stringMatching(/Frequency must be positive.*\(line 9\)$/),
        ]);
    });

    it('is the first of the statement when the failing text is gone from the editor', async () => {
        const registry = await playing(
            'const k = 3',
            ...chain("bass: $saw('c3')"),
        );
        const edited = [...comments, 'const k = -3', '', "bass: $saw('c3')"];
        expect(await errorsOf(update(registry, edited, ['const:k']))).toEqual([
            expect.stringMatching(/Frequency must be positive.*\(line 8\)$/),
        ]);
    });

    it('is left out when the editor lacks the statement', async () => {
        const registry = await playing(
            'const k = 3',
            ...chain("bass: $saw('c3')"),
        );
        const [error] = await errorsOf(
            update(registry, ['const k = -3'], ['const:k']),
        );
        expect(error).toContain('Frequency must be positive');
        expect(error).not.toMatch(/line/);
    });

    it('is that of the failing text, in a statement that does not parse', async () => {
        const made = ['bass: $saw(', '  1 2', ')'];
        expect(
            await errorsOf(
                update(new SlotRegistry(), made, undefined, [
                    ...comments,
                    ...made,
                ]),
            ),
        ).toEqual([expect.stringMatching(/\(line 7\)$/)]);
    });

    it('is that of the failing text, below a comment someone else wrote above it', async () => {
        const made = ["bass: $saw('c2')", '  .lpf(', '    $hzToV(-3))'];
        const live = [...made.slice(0, 2), '    // bright', made[2]];
        expect(
            await errorsOf(update(new SlotRegistry(), made, undefined, live)),
        ).toEqual([
            expect.stringMatching(/Frequency must be positive.*\(line 4\)$/),
        ]);
    });

    it('is that of the live buffer when the run comes from a text made for it', async () => {
        const registry = await playing('lead: $sine(1)');
        const made = ['const k = -3', 'lead: $sine($hzToV(k))'];
        const live = [...comments, ...made];
        expect(
            await errorsOf(
                update(registry, made, ['const:k', 'track:lead'], live),
            ),
        ).toEqual([
            expect.stringMatching(/Frequency must be positive.*\(line 7\)$/),
        ]);
    });
});

describe('an error in a type', () => {
    it.each(["type X = typeof import('y')", 'abstract interface I {}'])(
        'refuses an update of the whole patch and leaves a scoped one alone: %s',
        async (type) => {
            const registry = await playing('lead: $sine(1)');
            const edited = [type, 'lead: $sine(2)'];
            const whole = await update(registry, edited);
            expect(whole.status).toBe('refused');
            const scoped = await update(registry, edited, ['track:lead']);
            expect(scoped.status).toBe('ok');
        },
    );
});

describe('the slots a scoped run leaves alone', () => {
    const plays = (registry: SlotRegistry) =>
        [...registry.snapshots.values()]
            .sort((a, b) => a.order - b.order)
            .map(({ sourceText }) => sourceText);

    it('stay in the order they play in when someone else moves one', async () => {
        const registry = await playing(
            'const cfg = { a: 1 }',
            'cfg.a = 2',
            'x: $saw(cfg.a)',
            'z: $sine(1)',
        );
        const moved = [
            'const cfg = { a: 1 }',
            'x: $saw(cfg.a)',
            'cfg.a = 2',
            'y: $pulse(1)',
            'z: $sine(1)',
        ];
        const res = await update(registry, moved, ['track:y']);
        expect(res.status).toBe('ok');
        expect(plays(registry)).toEqual([
            'const cfg = { a: 1 }',
            'cfg.a = 2',
            'y: $pulse(1)',
            'x: $saw(cfg.a)',
            'z: $sine(1)',
        ]);
    });

    it('keep a slot the editor lacks after the one it followed', async () => {
        const registry = await playing(
            'a: $saw(1)',
            'gone: $sine(1)',
            'b: $pulse(1)',
        );
        await update(
            registry,
            ['a: $saw(2)', 'c: $sine(3)', 'b: $pulse(1)'],
            ['track:a', 'track:c'],
        );
        expect(plays(registry)).toEqual([
            'a: $saw(2)',
            'gone: $sine(1)',
            'c: $sine(3)',
            'b: $pulse(1)',
        ]);
    });

    it('keep a change to a value out of the run of a track that reads it', async () => {
        const registry = await playing('const cfg = { a: 1 }', 'x: $saw(1)');
        const res = await update(
            registry,
            [
                'const cfg = { a: 1 }',
                'cfg.a = 2',
                'x: $saw(1)',
                'z: $saw(cfg.a)',
            ],
            ['track:z'],
        );
        expect(res.status).toBe('ok');
        expect(plays(registry)).toEqual([
            'const cfg = { a: 1 }',
            'x: $saw(1)',
            'z: $saw(cfg.a)',
        ]);
    });
});

describe('a track that reads a broken value', () => {
    it("keeps its modules' places in the editor", async () => {
        const registry = await playing(
            'const note = "c2"',
            'bass: $saw(note)',
            'lead: $sine(1)',
        );
        const res = await update(
            registry,
            [
                'const note = (',
                '',
                'bass: $saw(note).lpf(800)',
                'lead: $sine(2)',
            ],
            ['track:lead'],
        );
        expect(res.status).toBe('ok');
        if (res.status !== 'ok') return;
        expect(res.execution.sourceLocationMap.get('bass/$saw-1')?.line).toBe(
            3,
        );
    });
});
