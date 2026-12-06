import { LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import { SymbolFlags } from 'typescript-7/async';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
    createCheckerAccess,
    type CheckerAccess,
    type CheckerContext,
} from '../checker';
import { DocumentStore, type OpenDocumentState } from '../documentStore';
import {
    createBridge,
    fakeTsc,
    killTsc,
    posixTest,
    type BridgeFixture,
} from './tscFixtures';

const URI = 'file:///patch.sl';

let fixture: BridgeFixture;
let docs: DocumentStore;
let access: CheckerAccess;

function setUp(options?: Parameters<typeof createBridge>[0]): void {
    fixture = createBridge(options);
    docs = new DocumentStore(fixture.session, fixture.bridge);
    access = createCheckerAccess(fixture.bridge, docs);
}

beforeEach(() => setUp());

afterEach(() => fixture.dispose());

function open(text: string): OpenDocumentState {
    docs.onDidOpen({
        textDocument: { languageId: 'shoreline', text, uri: URI, version: 1 },
    });
    return docs.get(URI)!;
}

function edit(text: string, version: number): OpenDocumentState {
    docs.onDidChange({
        contentChanges: [{ text }],
        textDocument: { uri: URI, version },
    });
    return docs.get(URI)!;
}

function run<T>(
    doc: OpenDocumentState,
    fn: (context: CheckerContext) => Promise<T>,
    { signal = new AbortController().signal, timeoutMs = 10_000 } = {},
): Promise<T> {
    return access.withChecker(doc, { signal, timeoutMs }, fn);
}

async function codeOf(promise: Promise<unknown>): Promise<number | null> {
    try {
        await promise;
        return null;
    } catch (err) {
        expect(err).toBeInstanceOf(ResponseError);
        return (err as ResponseError).code;
    }
}

/** The types of the top-level names of the patch. */
async function typesOf(
    { checker, sourceFile }: CheckerContext,
    names: string[],
): Promise<(string | null)[]> {
    const symbols = await Promise.all(
        names.map((name) =>
            checker.resolveName(name, SymbolFlags.Value, {
                document: sourceFile.fileName,
                position: sourceFile.end,
            }),
        ),
    );
    return Promise.all(
        symbols.map(async (symbol) => {
            const type = symbol && (await checker.getTypeOfSymbol(symbol));
            return type ? checker.typeToString(type) : null;
        }),
    );
}

test('a check right after an edit sees the new text', async () => {
    let doc = open('const v0 = 0;');
    for (let version = 2; version < 12; version++) {
        doc = edit(`const v${version} = ${version};`, version);
        expect(
            await run(doc, async (context) => {
                expect(context.sourceFile.text).toBe(doc.lowered.code);
                return typesOf(context, [`v${version}`, `v${version - 1}`]);
            }),
        ).toEqual([String(version), null]);
    }
}, 20_000);

test('a check of text that has changed since answers ContentModified', async () => {
    const old = open('const a = 1;');
    edit('const b = 1;', 2);
    const fn = vi.fn(async () => {});
    expect(await codeOf(run(old, fn))).toBe(LSPErrorCodes.ContentModified);
    expect(fn).not.toHaveBeenCalled();
});

test('a check overtaken by an edit answers ContentModified', async () => {
    const doc = open('const a = 1;');
    const fn = vi.fn(async () => {});
    const running = codeOf(run(doc, fn));
    fixture.bridge.syncOverlay(doc.virtualUri, 99, 'export {};');
    expect(await running).toBe(LSPErrorCodes.ContentModified);
    expect(fn).not.toHaveBeenCalled();
});

test('a check of a closed patch answers ContentModified', async () => {
    const doc = open('const a = 1;');
    docs.onDidClose({ textDocument: { uri: URI } });
    expect(await codeOf(run(doc, async () => {}))).toBe(
        LSPErrorCodes.ContentModified,
    );
});

/**
 * Starts a check that asks the checker about the patch until a call fails, and
 * counts its calls.
 */
function endless(doc: OpenDocumentState, opts: Parameters<typeof run>[2]) {
    const state = { calls: 0, ended: false };
    const result = run(
        doc,
        async (context) => {
            try {
                while (true) {
                    await typesOf(context, ['a']);
                    state.calls++;
                }
            } finally {
                state.ended = true;
            }
        },
        opts,
    );
    return { result, state };
}

test('cancelling a check rejects it at once and stops its work', async () => {
    const doc = open('const a = 1;');
    await run(doc, async () => {});
    const controller = new AbortController();
    const { result, state } = endless(doc, { signal: controller.signal });
    const code = codeOf(result);
    await vi.waitFor(() => expect(state.calls).toBeGreaterThan(2));
    controller.abort();
    expect(await code).toBe(LSPErrorCodes.RequestCancelled);
    // The answer comes before the work notices that it should stop.
    expect(state.ended).toBe(false);
    await vi.waitFor(() => expect(state.ended).toBe(true));
    expect(
        await codeOf(run(doc, async () => {}, { signal: controller.signal })),
    ).toBe(LSPErrorCodes.RequestCancelled);
});

test('a check past its time limit answers ServerCancelled and stops', async () => {
    const doc = open('const a = 1;');
    await run(doc, async () => {});
    const { result, state } = endless(doc, { timeoutMs: 200 });
    expect(await codeOf(result)).toBe(LSPErrorCodes.ServerCancelled);
    await vi.waitFor(() => expect(state.ended).toBe(true));
});

posixTest('the time limit covers waiting for tsc', async () => {
    await fixture.dispose();
    const program = fakeTsc('onMessage(() => {}); setInterval(() => {}, 1e3);');
    setUp({ executablePath: program.executable });
    const doc = open('const a = 1;');
    await expect(
        run(doc, async () => {}, { timeoutMs: 200 }),
    ).rejects.toMatchObject({
        code: LSPErrorCodes.ServerCancelled,
        message: 'The type checker took too long',
    });
    // tsc is still given its own, longer, time to start.
    expect(fixture.statuses.map(({ state }) => state)).toEqual(['starting']);
    program.remove();
});

test('a missing tsc answers ServerCancelled at once', async () => {
    await fixture.dispose();
    setUp({ executablePath: '/no/such/tsc' });
    const doc = open('const a = 1;');
    // An answer that waited for the time limit would say so instead.
    await expect(run(doc, async () => {})).rejects.toMatchObject({
        code: LSPErrorCodes.ServerCancelled,
        message: expect.stringContaining('ENOENT'),
    });
});

test('a check running when tsc is killed answers ContentModified', async () => {
    const doc = open('const a = 1;');
    await run(doc, async () => {});
    for (let round = 0; round < 3; round++) {
        const recovered = fixture.nextRecovery();
        const { result, state } = endless(doc, {});
        const code = codeOf(result);
        await vi.waitFor(() => expect(state.calls).toBeGreaterThan(2));
        killTsc(fixture.bridge);
        expect(await code).toBe(LSPErrorCodes.ContentModified);
        await recovered;
        expect(await run(doc, (c) => typesOf(c, ['a']))).toEqual(['1']);
    }
}, 20_000);

test('an error of the check itself passes through', async () => {
    const doc = open('const a = 1;');
    const bug = new TypeError('a bug');
    await expect(run(doc, () => Promise.reject(bug))).rejects.toBe(bug);
});

test('every snapshot is released, however its check ends', async () => {
    const doc = open('const a = 1;');
    const api = (await fixture.bridge.getApi())!;
    await run(doc, async () => {});
    await run(doc, () => Promise.reject(new Error('a bug'))).catch(() => {});
    await codeOf(endless(doc, { timeoutMs: 50 }).result);
    const { activeSnapshots } = api as unknown as {
        activeSnapshots: Map<number, unknown>;
    };
    await vi.waitFor(() => expect(activeSnapshots.size).toBe(0));
});

test('checks made together run side by side', async () => {
    const doc = open('const a = 1;\nconst b = "x";');
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const first = run(doc, async (context) => {
        await held;
        return typesOf(context, ['a']);
    });
    expect(await run(doc, (context) => typesOf(context, ['b']))).toEqual([
        '"x"',
    ]);
    release();
    expect(await first).toEqual(['1']);
});

test('positions map both ways between the patch and the checked code', async () => {
    const text = "kick: 'x'\nconst after = 1;";
    const doc = open(text);
    await run(doc, async (context) => {
        const { sourceFile } = context;
        const start = text.indexOf('after');
        const virtual = context.toVirtual(start, SpanMapFeature.Hover)!;
        expect(sourceFile.text.slice(virtual, virtual + 5)).toBe('after');
        expect(
            context.toOriginal({ end: virtual + 5, start: virtual }),
        ).toEqual({
            exact: true,
            span: { end: start + 5, start },
        });
        const generated = sourceFile.text.indexOf('__sl_track');
        expect(
            context.toOriginal({ end: generated + 3, start: generated })?.exact,
        ).not.toBe(true);
    });
});

test.each([
    ['holds half of a surrogate pair', `const a = '\uD800';\nconst b = 2;`],
    ['starts with a byte order mark', '\uFEFFconst b = 2;'],
])(
    'a patch that %s is checked, before and after an edit',
    async (_name, text) => {
        const check = (doc: OpenDocumentState) =>
            run(doc, async (context) => {
                const at = context.toVirtual(
                    doc.text.indexOf('b = 2'),
                    SpanMapFeature.Hover,
                )!;
                expect(context.sourceFile.text.slice(at, at + 5)).toBe('b = 2');
                return typesOf(context, ['b']);
            });
        expect(await check(open(text))).toEqual(['2']);
        expect(await check(edit(`${text}\nconst c = 3;`, 2))).toEqual(['2']);
        expect(await check(edit('const b = 2;', 3))).toEqual(['2']);
    },
);
