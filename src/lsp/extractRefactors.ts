import type { CodeAction } from 'vscode-languageserver-protocol';
import {
    buildScopes,
    hasItsNames,
    LineIndex,
    applyEdits,
    namesIn,
    paramsTypedAround,
    paramTypeEdits,
    parseShoreline,
    unusedName,
    type Binding,
    type PatchDialect,
    type ShorelineNode,
    type SourceEdit,
    type SourceSpan,
    PatchFacts,
    canRunAt,
    capturesOf,
    constantEdits,
    constantPlace,
    functionEdits,
    listedStatement,
    namesDeclaredBy,
    needsItsFunction,
    rangeEdits,
    statementsAt,
    valueText,
    valuesAt,
    type PlacedNode,
} from '@shoreline/lang';
import { RENAME_AT_POSITION_COMMAND } from '../shared/languageTooling';
import { REFACTOR_TIMEOUT_MS, type CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { EditChecker } from './editCheck';
import {
    NO_TYPES,
    plainNames,
    readTypes,
    type WrittenTypes,
} from './extractTypes';
import { formatChangedStatements, minimalTextEdits } from './formatting';
import { versionedWorkspaceEdit } from './lspHelpers';
import type { RequestContext } from './serverServices';

export type ExtractKind =
    'refactor.extract.constant' | 'refactor.extract.function';

/** One way to extract the selected code. */
interface Extraction {
    kind: ExtractKind;
    name: string;
    /** The value it extracts; null for statements. */
    value: ShorelineNode | null;
    /** The names whose types it writes. */
    typed: readonly ShorelineNode[];
    /** The names that have to hold a plain value for it to be the same. */
    plain?: ReadonlySet<Binding>;
    /** Whether it is the same when only `plain` have a plain value. */
    readonly isSame?: (plain: ReadonlySet<Binding>) => boolean;
    readonly write: (types: WrittenTypes) => SourceEdit[];
}

/** Finds what can be extracted from one version of one patch. */
class Extractor {
    private readonly uses: PatchFacts;
    private readonly edits: EditChecker;
    private readonly taken: ReadonlySet<string>;

    constructor(
        private readonly ctx: RequestContext,
        private readonly doc: OpenDocumentState,
        private readonly kinds: ReadonlySet<ExtractKind>,
    ) {
        this.uses = new PatchFacts(doc.parsed.program, doc.scopes);
        this.edits = new EditChecker(doc, ctx.services.getSchemas());
        this.taken = namesIn(doc.parsed.program);
    }

    /** What can be extracted at `selection`, as far as the text alone tells. */
    find(selection: SourceSpan): Extraction[] {
        for (const value of valuesAt(this.doc.parsed, selection)) {
            const found = [
                this.constantOf(value),
                this.functionOf(value),
            ].filter((one) => one !== null && this.isOffered(one));
            if (found.length > 0) {
                return found as Extraction[];
            }
        }
        const range = this.functionOfStatements(selection);
        return range && this.isOffered(range) ? [range] : [];
    }

    private isOffered({ kind, write }: Extraction): boolean {
        return (
            this.kinds.has(kind) &&
            this.edits.lowered(
                applyEdits(this.doc.text, write(NO_TYPES)).text,
            ) !== null
        );
    }

    private constantOf(value: PlacedNode): Extraction | null {
        const { parsed } = this.doc;
        const { node } = value;
        const place = constantPlace(value);
        const plain = new Set<Binding>();
        if (
            !place ||
            (place.perInstance && needsItsFunction(node, this.uses.scopes)) ||
            !hasItsNames(place, node, this.uses) ||
            !canRunAt(place, node, this.uses, (one) => !!plain.add(one))
        ) {
            return null;
        }
        const isTopLevelSl2 =
            parsed.dialect === 'sl2' &&
            place.kind === 'statement' &&
            place.owner.type === 'Program';
        const bare = unusedName('extracted', this.taken, '', 1);
        const name = isTopLevelSl2 ? `~${bare}` : bare;
        return {
            isSame: (names) =>
                canRunAt(place, node, this.uses, (one) => names.has(one)),
            kind: 'refactor.extract.constant',
            name,
            plain,
            typed: paramsTypedAround(node),
            value: node,
            write: (types) => {
                const text = valueText(
                    parsed,
                    node,
                    paramTypeEdits(parsed.source, node, types.of),
                );
                if (isTopLevelSl2) {
                    const expr = types.expected
                        ? `(${text}) satisfies ${types.expected}`
                        : text;
                    return constantEdits(
                        parsed,
                        value,
                        place,
                        name,
                        `${name}: ${expr}`,
                    );
                }
                const type = types.expected ? `: ${types.expected}` : '';
                return constantEdits(
                    parsed,
                    value,
                    place,
                    name,
                    `const ${name}${type} = ${text};`,
                );
            },
        };
    }

    private functionOf(value: PlacedNode): Extraction | null {
        const { parsed } = this.doc;
        const { node } = value;
        const captures = capturesOf(value, parsed.source, this.uses);
        if (!captures) {
            return null;
        }
        const { list: statementList, statement } = listedStatement(value);
        const isTopLevelSl2 =
            parsed.dialect === 'sl2' && statementList.type === 'Program';
        const bare = unusedName('extractedFn', this.taken, '', 1);
        const name = isTopLevelSl2 ? `~${bare}` : bare;
        const uses = captures.params.map(({ use }) => use);
        return {
            kind: 'refactor.extract.function',
            name,
            typed: [...uses, ...paramsTypedAround(node)],
            value: node,
            write: (types) => {
                const params = captures.params.map(({ name: param, use }) => {
                    const type = types.of(use);
                    return type === null ? param : `${param}: ${type}`;
                });
                const expected =
                    types.expected &&
                    node.type === 'Literal' &&
                    typeof node.value === 'string'
                        ? parsed.source.slice(node.start, node.end)
                        : types.expected;
                const returnType = expected ? `: ${expected}` : '';
                const own = captures.typeParameters([...params, returnType]);
                const list = (parts: string[]) =>
                    parts.length > 0 ? `<${parts.join(', ')}>` : '';
                const args = captures.params.map((param) => param.name);
                return functionEdits(
                    parsed,
                    node,
                    statement,
                    valueText(
                        parsed,
                        node,
                        paramTypeEdits(parsed.source, node, types.of),
                    ),
                    {
                        call: `${name}${list(own.map((param) => param.name))}(${args.join(', ')})`,
                        name,
                        params: params.join(', '),
                        returnType,
                        typeParameters: list(own.map(({ text }) => text)),
                        valueBinding: isTopLevelSl2,
                    },
                );
            },
        };
    }

    private functionOfStatements(selection: SourceSpan): Extraction | null {
        const { parsed } = this.doc;
        const range = statementsAt(parsed, selection);
        const declared = range && namesDeclaredBy(range, this.uses);
        if (!declared) {
            return null;
        }
        // Extracting the final ExpressionStatement of a BlockExpression would
        // drop the block's return value (turning the block into `undefined`).
        if (range.list.type === 'BlockExpression') {
            const lastInBlock = range.list.body.at(-1);
            if (
                lastInBlock?.type === 'ExpressionStatement' &&
                range.statements.at(-1) === lastInBlock
            ) {
                return null;
            }
        }
        const name = unusedName('extractedFn', this.taken, '', 1);
        const names = declared.map((binding) => binding.name);
        const returned =
            names.length > 1 ? `{ ${names.join(', ')} }` : names.join();
        return {
            kind: 'refactor.extract.function',
            name,
            typed: [],
            value: null,
            write: () =>
                rangeEdits(parsed, range, returned, {
                    call: `${returned ? `const ${returned} = ` : ''}${name}();`,
                    name,
                    params: '',
                    returnType: '',
                    typeParameters: '',
                }),
        };
    }

    /** The action that makes `extraction`, unless it adds an error. */
    async action(
        extraction: Extraction,
        context: CheckerContext,
    ): Promise<CodeAction | null> {
        const { doc } = this;
        const { isSame, plain = new Set(), typed, value, write } = extraction;
        const [types, known] = await Promise.all([
            readTypes(context, doc, typed, value),
            plainNames(context, doc, plain),
        ]);
        if (isSame && !isSame(known)) {
            return null;
        }
        const attempts: WrittenTypes[] = [{ ...types, expected: null }];
        if (types.expected !== null) {
            attempts.push(types);
        }
        for (const attempt of attempts) {
            const { spans, text } = applyEdits(doc.text, write(attempt));
            const code = this.edits.lowered(text);
            if (code !== null && (await this.edits.hasTypes(context, code))) {
                return this.written(extraction, text, spans);
            }
        }
        return null;
    }

    private async written(
        { kind, name }: Extraction,
        text: string,
        spans: readonly SourceSpan[],
    ): Promise<CodeAction> {
        const { doc } = this;
        const { dialect } = doc.parsed;
        const formatted = await formatChangedStatements(
            text,
            spans,
            this.ctx.services.getSettings(),
            dialect,
        );
        const { character, line } = new LineIndex(formatted).positionAt(
            declaredAt(formatted, name, dialect),
        );
        const what =
            kind === 'refactor.extract.constant' ? 'constant' : 'function';
        return {
            command: {
                arguments: [doc.uri, line, character],
                command: RENAME_AT_POSITION_COMMAND,
                title: `Rename extracted ${what}`,
            },
            edit: versionedWorkspaceEdit(doc, minimalTextEdits(doc, formatted)),
            kind,
            title: `Extract to ${what}`,
        };
    }
}

/** Where `text` declares `name`, which it declares once. */
function declaredAt(
    text: string,
    name: string,
    dialect?: PatchDialect,
): number {
    const { program } = parseShoreline(text, { cache: false, dialect });
    const scopes = [...buildScopes(program).all];
    const scope = scopes.find(({ bindings }) => bindings.has(name));
    return scope?.bindings.get(name)?.node.start ?? 0;
}

/** The actions of `kinds` that extract the code at `selection`. */
export async function computeExtractRefactors(
    ctx: RequestContext,
    doc: OpenDocumentState,
    selection: SourceSpan,
    kinds: ReadonlySet<ExtractKind>,
): Promise<CodeAction[]> {
    const extractor = new Extractor(ctx, doc, kinds);
    const found = extractor.find(selection);
    if (found.length === 0) {
        return [];
    }
    return ctx.services.checker.withChecker(
        doc,
        { signal: ctx.signal, timeoutMs: REFACTOR_TIMEOUT_MS },
        async (context) => {
            const actions = await Promise.all(
                found.map((one) => extractor.action(one, context)),
            );
            return actions.filter((action) => action !== null);
        },
    );
}
