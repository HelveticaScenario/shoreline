import { validatePatchGraph } from '@modular/core';
import schemas from '@modular/core/schemas.json';
import { readSongScript } from '@shoreline/lang';
import { describe, expect, it, vi } from 'vitest';
import { transpile } from '../../../lsp/__tests__/tscCompiler';
import { executeSlotSubprograms } from '../../dsl/slotExecutor';
import type { ClockTimers } from '../songClock';
import { runOfSource } from '../songReturn';
import {
    candidateValidator,
    SongValidation,
    VALIDATION_DEBOUNCE_MS,
    type CueValidator,
    type SongValidationHost,
} from '../songValidation';

const SOURCE_MAP_COMMENT = /(?:^|\n)\/\/# sourceMappingURL=\S*\s*$/;
const STRICT_DIRECTIVE = /^"use strict";/;

/** Runs a cue's patch as a session host validates a run. */
const realValidator: CueValidator = candidateValidator(
    async (source, registry) => {
        const sub = await executeSlotSubprograms(
            source,
            schemas,
            registry,
            {
                async transpile(code: string) {
                    const output = transpile(code);
                    return {
                        jsCode: output.outputText
                            .replace(SOURCE_MAP_COMMENT, '\n')
                            .replace(STRICT_DIRECTIVE, ''),
                        sourceMapText: output.sourceMapText ?? '',
                        status: 'ok' as const,
                    };
                },
            },
            { sampleRate: 48_000, validatePatch: validatePatchGraph },
        );
        if (sub.status !== 'ok') {
            throw new Error('The patch does not run');
        }
        return { plan: sub.plan, runtimeErrors: new Map() };
    },
);

const script = (body: string, scope = '') =>
    readSongScript(`${scope}export async function arrange() {\n${body}\n}\n`);

function validation(
    text: ReturnType<typeof readSongScript>,
    options: {
        base: string;
        scenes: Record<string, string>;
        attached: string[];
        validate?: CueValidator;
        timers?: ClockTimers;
    },
) {
    const changed = vi.fn();
    const host: SongValidationHost = {
        attached: () => new Set(options.attached),
        base: () => runOfSource(options.base),
        changed,
        nodeText: (name) => options.scenes[name] ?? null,
        validate: options.validate ?? (async () => []),
    };
    return {
        changed,
        check: new SongValidation(text, host, options.timers),
    };
}

describe("a song's background check", () => {
    it('names a cue whose scene the history lacks, on its line', async () => {
        const { changed, check } = validation(
            script(
                "    await cue('intro', { bars: 8 });\n    await cue('ghost', { bars: 8 });",
            ),
            {
                attached: ['bass'],
                base: "bass: $saw('c2')",
                scenes: { intro: "bass: $saw('g1')" },
            },
        );
        await check.check();
        expect(check.problems).toEqual([
            {
                line: 3,
                message: 'No scene or history node is named ghost',
                ref: 'ghost',
            },
        ]);
        expect(changed).toHaveBeenCalledTimes(1);
    });

    it('names a cue that breaks a shared const it does not own, and passes one that keeps it', async () => {
        const { check } = validation(
            script(
                "    await cue('keeps', { bars: 4 });\n    await cue('drops', { bars: 4 });",
                "scope('root', 'lead');\n",
            ),
            {
                attached: ['root', 'lead'],
                base: "const root = 'c2'\nbass: $saw(root)\nlead: $sine('e4')",
                scenes: {
                    drops: "lead: $sine('g4')",
                    keeps: "const root = 'd2'\nlead: $sine('a4')",
                },
                validate: realValidator,
            },
        );
        await check.check();
        expect(check.problems).toHaveLength(1);
        expect(check.problems[0]).toMatchObject({ line: 4, ref: 'drops' });
        expect(check.problems[0].message).toMatch(/bass|root/);
    });

    it('runs each composed text once, across cues and checks', async () => {
        const validate = vi.fn<CueValidator>(async () => []);
        const { check } = validation(
            script(
                "    await cue('intro', { bars: 4 });\n    await cue('intro', { bars: 4 });\n    await cue({ bass: 'intro' }, { bars: 4 });",
            ),
            {
                attached: ['bass'],
                base: "bass: $saw('c2')",
                scenes: { intro: "bass: $saw('g1')" },
                validate,
            },
        );
        await check.check();
        await check.check();
        expect(validate).toHaveBeenCalledTimes(2);
        expect(check.problems).toEqual([]);
    });

    it('drops what an older check finds once a newer one starts', async () => {
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        let calls = 0;
        const validate: CueValidator = async (source) => {
            calls++;
            if (calls === 2) {
                await held;
                return [{ message: 'stale', slot: 'bass' }];
            }
            return source.includes("'g1'")
                ? [{ message: 'fresh', slot: 'bass' }]
                : [];
        };
        const { changed, check } = validation(
            script("    await cue('intro', { bars: 4 });"),
            {
                attached: ['bass'],
                base: "bass: $saw('c2')",
                scenes: { intro: "bass: $saw('g1')" },
                validate,
            },
        );
        const older = check.check();
        await vi.waitFor(() => expect(calls).toBe(2));
        await check.check();
        release();
        await older;
        expect(check.problems).toEqual([
            { line: 2, message: 'bass: fresh', ref: 'intro' },
        ]);
        expect(changed).toHaveBeenCalledTimes(1);
    });

    it('checks once things stop changing', async () => {
        let timer: { run: () => void; ms: number } | null = null;
        const validate = vi.fn<CueValidator>(async () => []);
        const { check } = validation(
            script("    await cue('intro', { bars: 4 });"),
            {
                attached: ['bass'],
                base: "bass: $saw('c2')",
                scenes: { intro: "bass: $saw('g1')" },
                timers: {
                    clearTimeout: () => {
                        timer = null;
                    },
                    setTimeout: (run, ms) => (timer = { ms, run }),
                },
                validate,
            },
        );
        check.schedule();
        check.schedule();
        check.schedule();
        expect(timer).toMatchObject({ ms: VALIDATION_DEBOUNCE_MS });
        timer!.run();
        await vi.waitFor(() => expect(validate).toHaveBeenCalledTimes(2));
        check.schedule();
        check.dispose();
        expect(timer).toBeNull();
    });

    it('names a map key that is no slot, and checks the rest of the map', async () => {
        const validate = vi.fn<CueValidator>(async () => []);
        const { check } = validation(
            script(
                "    await cue({ bsas: 'drop', lead: 'drop', bass: 'intor' }, { bars: 4 });",
            ),
            {
                attached: ['bass', 'lead'],
                base: "bass: $saw('c2')\nlead: $sine('e4')",
                scenes: { drop: "bass: $saw('g1')\nlead: $sine('a4')" },
                validate,
            },
        );
        await check.check();
        expect(check.problems).toEqual([
            {
                line: 2,
                message:
                    'No slot is named bsas, in the patch or in drop; No scene or history node is named intor',
                ref: expect.any(String),
            },
        ]);
        expect(validate).toHaveBeenLastCalledWith(
            "bass: $saw('c2')\nlead: $sine('a4')",
            expect.anything(),
        );
    });

    it('asks for scope(...) when a cue computes its scene', async () => {
        const body =
            "    const name = 'intro';\n    await cue(name, { bars: 4 });";
        const unscoped = validation(script(body), {
            attached: [],
            base: "bass: $saw('c2')",
            scenes: {},
        });
        await unscoped.check.check();
        expect(unscoped.check.problems).toMatchObject([{ line: 3 }]);
        const scoped = validation(script(body, "scope('bass');\n"), {
            attached: ['bass'],
            base: "bass: $saw('c2')",
            scenes: {},
        });
        await scoped.check.check();
        expect(scoped.check.problems).toEqual([]);
    });
});
