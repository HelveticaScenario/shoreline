import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll } from 'vitest';
import { API, type Program } from 'typescript-7/async';
import { lowerShoreline, parseShoreline, type LoweredResult } from '../index';
import schemas from '../../../crates/modular/schemas.json';
import { SessionDirectory } from '../../lsp/sessionDir';
import { buildDeclarations } from '../../main/dsl/typescriptLibGen';

export interface CheckedPatch {
    lowered: LoweredResult;
    file: string;
    /** Each type error, as its code and the text it covers. */
    errors: string[];
}

interface TscHarness {
    api: API;
    /** Checks patches as the language server's project does. */
    check(sources: readonly string[]): Promise<CheckedPatch[]>;
    /** The type the checker gives the first `name` after `marker`. */
    typeAt(patch: CheckedPatch, marker: string, name: string): Promise<string>;
    close(): Promise<void>;
}

/** Codes for a type that is not written, which a patch need not write. */
const IMPLICIT_ANY = /^7\d{3}$/;

function startTsc(): TscHarness {
    const session = new SessionDirectory();
    session.updateDeclarations(buildDeclarations(schemas).libSource);
    const api = new API();
    let program: Program | null = null;
    let count = 0;

    return {
        api,
        async check(sources) {
            const patches = sources.map((source) => {
                const lowered = lowerShoreline(
                    parseShoreline(source, { cache: false }),
                    'check',
                );
                const uri = session.virtualUri(`patch-${count++}`, 'patches');
                const file = fileURLToPath(uri);
                fs.writeFileSync(file, lowered.code);
                return { file, lowered, source };
            });
            const { options } = await api.parseConfigFile(
                path.join(session.paths.patchesDir, 'tsconfig.json'),
            );
            const checked = await api.createProgram(
                [
                    session.paths.libPath,
                    session.paths.preludePath,
                    ...patches.map((p) => p.file),
                ],
                options,
            );
            program = checked;
            return Promise.all(
                patches.map(async ({ file, lowered, source }) => {
                    const found = [
                        ...(await checked.getSyntacticDiagnostics(file)),
                        ...(await checked.getSemanticDiagnostics(file)),
                    ];
                    const errors = found
                        .filter(({ code }) => !IMPLICIT_ANY.test(String(code)))
                        .map(({ code, end, pos }) => {
                            const { range } =
                                lowered.spanMap.virtualToOriginalSpan({
                                    end,
                                    pos,
                                });
                            return `TS${code} ${source.slice(range.pos, range.end)}`;
                        });
                    return { errors, file, lowered };
                }),
            );
        },
        async typeAt({ file, lowered }, marker, name) {
            if (!program) {
                throw new Error('nothing has been checked');
            }
            const at = lowered.code.indexOf(
                name,
                lowered.code.indexOf(marker) + marker.length,
            );
            const { checker } = program.getProject();
            const type = await checker.getTypeAtPosition(file, at);
            return type ? checker.typeToString(type) : 'none';
        },
        async close() {
            await api.close();
            session.cleanup();
        },
    };
}

/** The checker that the tests of a file share. */
export let tsc: TscHarness;

/** Starts `tsc` before the tests of a file, and stops it after them. */
export function setUpTsc(): void {
    beforeAll(() => {
        tsc = startTsc();
    });
    afterAll(() => tsc.close());
}

export async function errorsOf(source: string): Promise<string[]> {
    const [{ errors }] = await tsc.check([source]);
    return errors;
}
