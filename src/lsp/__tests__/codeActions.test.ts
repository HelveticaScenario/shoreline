import { afterEach, expect, test } from 'vitest';
import {
    LSPErrorCodes,
    type CodeAction,
    type Diagnostic,
} from 'vscode-languageserver-protocol';
import { selectionIn } from './extractHarness';
import { whileCheckerIsDown } from './lspTestHarness';
import { client, startClient } from './sharedClient';

const URI = 'file:///code-actions.sl';
const AUTOMATIC = 2;
const INVOKED = 1;

startClient();

afterEach(() => client.close(URI));

/** The kinds of the code actions at the selection in `marked`. */
async function kindsAt(
    marked: string,
    context: {
        diagnostics?: Diagnostic[];
        only?: string[];
        triggerKind?: number;
    } = {},
): Promise<(string | undefined)[]> {
    const { range, source } = selectionIn(marked);
    client.open(URI, source);
    const actions = await client.request<CodeAction[]>(
        'textDocument/codeAction',
        {
            context: { diagnostics: [], triggerKind: INVOKED, ...context },
            range,
            textDocument: { uri: URI },
        },
    );
    return actions.map(({ kind }) => kind);
}

const CONSTANT = 'refactor.extract.constant';
const FUNCTION = 'refactor.extract.function';
const INLINE = 'refactor.inline.variable';
const USE = 'const a = 1 + 2\nkick: $saw(«a»)';
const SUM = 'const a = «1 + 2»\nkick: $saw(a)';

test.each([
    ['can be read offers to extract it', '', [CONSTANT, FUNCTION]],
    ['cannot be read offers no refactor', '\nconst b = (', []],
])('a selection in a patch that %s', async (_name, tail, kinds) => {
    const offered = await kindsAt(`${SUM}${tail}`);
    expect(offered.filter((kind) => kind?.startsWith('refactor'))).toEqual(
        kinds,
    );
});

test.each<[only: string[] | undefined, marked: string, kinds: string[]]>([
    [undefined, SUM, [CONSTANT, FUNCTION]],
    [[''], SUM, [CONSTANT, FUNCTION]],
    [['refactor'], SUM, [CONSTANT, FUNCTION]],
    [['refactor.extract'], SUM, [CONSTANT, FUNCTION]],
    [[CONSTANT], SUM, [CONSTANT]],
    [[FUNCTION], SUM, [FUNCTION]],
    [['refactor.extract.constant.global'], SUM, []],
    [['refactor.inline'], SUM, []],
    [['refactor.ext'], SUM, []],
    [['quickfix'], SUM, []],
    [['source.organizeImports'], SUM, []],
    [[], SUM, []],
    [['refactor.inline'], USE, [INLINE]],
    [['refactor.extract'], USE, []],
])('asked for %j in %j, gives %j', async (only, marked, kinds) => {
    expect(await kindsAt(marked, { only })).toEqual(kinds);
});

test('an unasked request at a cursor offers no extract', async () => {
    const marked = 'const a = 1 +¦ 2\nkick: $saw(a)';
    expect(await kindsAt(marked, { triggerKind: AUTOMATIC })).toEqual([]);
});

test.each([
    ['at a use offers no inline', 'const freq = 1\nkick: $saw(fr¦eq)', []],
    [
        'at a declaration offers its inline',
        'const fr¦eq = 1\nkick: $saw(freq)',
        [INLINE],
    ],
])('an unasked request %s', async (_name, marked, kinds) => {
    expect(
        await kindsAt(marked, { only: ['refactor'], triggerKind: AUTOMATIC }),
    ).toEqual(kinds);
});

test('an unasked request with a selection offers its extracts', async () => {
    expect(await kindsAt(SUM, { triggerKind: AUTOMATIC })).toEqual([
        CONSTANT,
        FUNCTION,
    ]);
});

test('no extract is offered while the checker is not ready', async () => {
    await expect(
        whileCheckerIsDown(client, () =>
            kindsAt(SUM, { only: ['refactor.extract'] }),
        ),
    ).rejects.toMatchObject({ code: LSPErrorCodes.ServerCancelled });
});

test('quick fixes are offered while the checker is not ready', async () => {
    const marked = "kick: $saw(1).gain($b¦tn('go'))";
    expect(await kindsAt(marked)).toEqual(
        expect.arrayContaining(['quickfix', CONSTANT]),
    );
    client.close(URI);
    const kinds = await whileCheckerIsDown(client, () => kindsAt(marked));
    expect(new Set(kinds)).toEqual(new Set(['quickfix']));
});
