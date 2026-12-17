import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
    ErrorCodes,
    LSPErrorCodes,
    ResponseError,
    type Diagnostic,
} from 'vscode-languageserver-protocol';
import type { CheckerAccess } from '../checker';
import { handleDiagnostic } from '../diagnostics';
import { DocumentStore } from '../documentStore';
import type { ServerServices } from '../serverServices';
import { createLspTestClient, getRealDeclarations } from './lspTestHarness';
import { killTsc } from './tscFixtures';

const URI = 'file:///patch.sl';
const logged = vi.spyOn(console, 'error');

beforeEach(() => {
    logged.mockReset().mockImplementation(() => {});
});

afterAll(() => {
    logged.mockRestore();
});

/** A patch open in a server whose tsc answers with `ask` and `check`. */
async function openPatch(
    text: string,
    answers: {
        ask: () => Promise<{ items: Diagnostic[] }>;
        check?: () => Promise<unknown>;
        getSchemas?: ServerServices['getSchemas'];
    },
) {
    const ask = vi.fn(answers.ask);
    const bridge = {
        closeOverlay() {},
        request: ask,
        syncOverlay() {},
    } as unknown as ServerServices['bridge'];
    const docs = new DocumentStore(
        {
            virtualUri: (id: string) => `file:///checked/${id}.ts`,
        } as never,
        bridge,
    );
    docs.onDidOpen({
        textDocument: { languageId: 'shoreline', text, uri: URI, version: 1 },
    });
    const check = vi.fn(
        answers.check ?? (async () => ({ diagnostics: [], kinds: new Map() })),
    );
    const abort = new AbortController();
    const services = {
        bridge,
        checker: { withChecker: check } as unknown as CheckerAccess,
        docs,
        getSchemas: answers.getSchemas ?? (() => getRealDeclarations().schemas),
        paths: { libPath: '/lib.d.ts' },
    } as unknown as ServerServices;
    return {
        abort,
        ask,
        check,
        diagnose: async () => {
            const { items } = await handleDiagnostic(
                { services, signal: abort.signal },
                { textDocument: { uri: URI } },
            );
            return items.map(({ code, severity }) => [code, severity]);
        },
        docs,
    };
}

const fails = (code: number) => () =>
    Promise.reject(new ResponseError(code, 'stopped'));

/** Fails with `code`, `times` times, and then answers `answer`. */
function failsAtFirst<T>(code: number, times: number, answer: T) {
    let left = times;
    return () =>
        left-- > 0
            ? Promise.reject(new ResponseError(code, 'stopped'))
            : Promise.resolve(answer);
}

const typeError: Diagnostic = {
    code: 2304,
    message: "Cannot find name 'x'.",
    range: {
        end: { character: 1, line: 0 },
        start: { character: 0, line: 0 },
    },
    severity: 1,
};
const someErrors = { items: [typeError] };
const trackError = {
    diagnostics: [{ code: 'SL2001', end: 1, message: 'taken', start: 0 }],
    kinds: new Map(),
};
/** A patch with one valid track and one refused label. */
const WITH_LABEL_ERROR = 'const _x = x;\na: $saw(1)\nm$q: 1';

describe('a check that fails', () => {
    test('in tsc keeps every other error and says so', async () => {
        const { diagnose } = await openPatch(WITH_LABEL_ERROR, {
            ask: fails(ErrorCodes.InternalError),
            check: async () => trackError,
        });
        expect(await diagnose()).toEqual([
            ['SL1002', 1],
            ['SL2001', 1],
            ['SL2000', 2],
        ]);
        expect(logged).toHaveBeenCalledOnce();
    });

    test.each([
        ['times out', fails(LSPErrorCodes.ServerCancelled)],
        ['throws', () => Promise.reject(new TypeError('a bug'))],
    ])(
        'where the check of tracks %s keeps every other error',
        async (_, check) => {
            const { diagnose } = await openPatch(WITH_LABEL_ERROR, {
                ask: async () => someErrors,
                check,
            });
            expect(await diagnose()).toEqual([
                ['SL1002', 1],
                [2304, 1],
                ['SL2000', 2],
            ]);
            expect(logged).toHaveBeenCalledOnce();
        },
    );

    test('as tsc is down leaves it to the type checker status', async () => {
        const { diagnose } = await openPatch(WITH_LABEL_ERROR, {
            ask: fails(LSPErrorCodes.ServerCancelled),
            check: fails(LSPErrorCodes.ServerCancelled),
        });
        expect(await diagnose()).toEqual([['SL1002', 1]]);
        expect(logged).not.toHaveBeenCalled();
    });
});

describe('code too deep to walk', () => {
    const overflow = () => {
        throw new RangeError('Maximum call stack size exceeded');
    };

    test('for its controls keeps every other error and says so', async () => {
        const { diagnose } = await openPatch(WITH_LABEL_ERROR, {
            ask: async () => someErrors,
            getSchemas: overflow,
        });
        expect(await diagnose()).toEqual([
            ['SL1002', 1],
            [2304, 1],
            ['SL2000', 2],
        ]);
        expect(logged).toHaveBeenCalledOnce();
    });

    test('for its type errors keeps every other error and says so', async () => {
        const { diagnose, docs } = await openPatch(WITH_LABEL_ERROR, {
            ask: async () => someErrors,
            check: async () => trackError,
        });
        Object.defineProperty(docs.get(URI)!, 'virtualLines', {
            get: overflow,
        });
        expect(await diagnose()).toEqual([
            ['SL1002', 1],
            ['SL2001', 1],
            ['SL2000', 2],
        ]);
        expect(logged).toHaveBeenCalledOnce();
    });
});

describe('a check that is interrupted', () => {
    test.each([LSPErrorCodes.ContentModified, LSPErrorCodes.RequestCancelled])(
        'with %i starts over',
        async (code) => {
            const { ask, diagnose } = await openPatch('const _x = x', {
                ask: failsAtFirst(code, 3, someErrors),
            });
            expect(await diagnose()).toEqual([[2304, 1]]);
            expect(ask).toHaveBeenCalledTimes(4);
            expect(logged).not.toHaveBeenCalled();
        },
    );

    test('in its tracks starts over', async () => {
        const { check, diagnose } = await openPatch('a: $saw(1)', {
            ask: async () => ({ items: [] }),
            check: failsAtFirst(LSPErrorCodes.ContentModified, 1, trackError),
        });
        expect(await diagnose()).toEqual([['SL2001', 1]]);
        expect(check).toHaveBeenCalledTimes(2);
    });

    test('every time fails in the end', async () => {
        const { ask, diagnose } = await openPatch('const _x = x', {
            ask: fails(LSPErrorCodes.ContentModified),
        });
        expect(await diagnose()).toEqual([['SL2000', 2]]);
        expect(ask).toHaveBeenCalledTimes(10);
    });

    test('by its own cancellation stops', async () => {
        const { abort, ask, diagnose } = await openPatch('const _x = x', {
            ask: fails(LSPErrorCodes.RequestCancelled),
        });
        abort.abort();
        await expect(diagnose()).rejects.toMatchObject({
            code: LSPErrorCodes.RequestCancelled,
        });
        expect(ask).toHaveBeenCalledOnce();
    });

    test('by an edit stops', async () => {
        const { ask, diagnose, docs } = await openPatch('const _x = x', {
            async ask() {
                docs.onDidChange({
                    contentChanges: [{ text: 'const _y = y' }],
                    textDocument: { uri: URI, version: 2 },
                });
                throw new ResponseError(
                    LSPErrorCodes.ContentModified,
                    'edited',
                );
            },
        });
        await expect(diagnose()).rejects.toMatchObject({
            code: LSPErrorCodes.ContentModified,
        });
        expect(ask).toHaveBeenCalledOnce();
    });

    test('by closing the patch stops without logging', async () => {
        const { diagnose, docs } = await openPatch('const _x = x', {
            async ask() {
                docs.onDidClose({ textDocument: { uri: URI } });
                throw new ResponseError(
                    ErrorCodes.InternalError,
                    'no project found for URI',
                );
            },
        });
        await expect(diagnose()).rejects.toMatchObject({
            code: ErrorCodes.InternalError,
        });
        expect(logged).not.toHaveBeenCalled();
    });
});

test('an error that comes twice shows once', async () => {
    const { diagnose } = await openPatch('const _x = x', {
        ask: async () => ({ items: [typeError, typeError] }),
    });
    expect(await diagnose()).toEqual([[2304, 1]]);
});

test('two errors on the same text both show', async () => {
    const other: Diagnostic = {
        ...typeError,
        code: 2552,
        message: "Cannot find name 'x'. Did you mean 'X'?",
    };
    const { diagnose } = await openPatch('const _x = x', {
        ask: async () => ({ items: [typeError, other] }),
    });
    expect(await diagnose()).toEqual([
        [2304, 1],
        [2552, 1],
    ]);
});

test('a patch without tracks asks only tsc', async () => {
    const { check, diagnose } = await openPatch('const _x = x', {
        ask: async () => someErrors,
    });
    await diagnose();
    expect(check).not.toHaveBeenCalled();
});

test('a check that tsc dies during still finds its errors', async () => {
    const client = await createLspTestClient();
    const text = 'a: $saw(1)\nb: $saw(nope)';
    client.open(URI, text);
    const before = await client.diagnostics(URI);
    expect(before).toMatchObject([{ code: 2304 }]);
    for (let round = 0; round < 2; round++) {
        const after = client.diagnostics(URI);
        killTsc(client.server.bridge);
        expect(await after).toEqual(before);
    }
    await client.dispose();
}, 30_000);
