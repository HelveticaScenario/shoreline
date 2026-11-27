/**
 * Questions for the TypeScript 7 language server's own checker, asked
 * through the API session it opens on request. Every question reads the
 * server's current snapshot, so it sees each patch as the content mapper
 * hands it over: the patch's text, then one declaration per track.
 */
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { API, SymbolFlags, TypeFlags } from 'typescript-7/async';
import type { Checker, Project, Type } from 'typescript-7/async';
import type { Node as RemoteNode, TypeNode } from 'typescript-7/ast';
import {
    isIdentifier,
    isTypeReferenceNode,
    isVariableStatement,
} from 'typescript-7/ast/is';
import type { TrackKinds } from '../../shared/ipcTypes';
import { patchReading, type PatchReading } from './slContentMapper';
import { TRACK_BINDING } from '../../shared/dsl/lowerPatch';
import {
    type FileCall,
    type SignalSite,
    type SignalSiteTables,
    type SignalSiteTypes,
    type TypeFacts,
    collectSignalSites,
} from '../../shared/dsl/signalSites';

/** What a question not yet answered reads as: anything, so the walk goes on. */
const UNANSWERED: TypeFacts = {
    nullish: false,
    output: false,
    plain: false,
    unknown: true,
};

/** Walks a patch's facts can need no more rounds than this many. */
const MAX_ROUNDS = 12;

const PLAIN =
    TypeFlags.NumberLike |
    TypeFlags.StringLike |
    TypeFlags.BooleanLike |
    TypeFlags.Undefined |
    TypeFlags.Null |
    TypeFlags.Void;

/** The facts of the server checker's types, each read once. */
function remoteFacts(checker: Checker) {
    const known = new Map<number, TypeFacts>();
    const factsOf = async (type: Type): Promise<TypeFacts> => {
        const seen = known.get(type.id);
        if (seen) {
            return seen;
        }
        // Filled in place, so a type that contains itself finds this entry.
        const facts: TypeFacts = {
            nullish:
                (type.flags & (TypeFlags.Undefined | TypeFlags.Null)) !== 0,
            output: false,
            plain: (type.flags & PLAIN) !== 0,
            unknown: (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) !== 0,
        };
        known.set(type.id, facts);
        const symbol = await type.getSymbol();
        const named = (await type.getAliasSymbol()) ?? symbol;
        if (named) {
            // A lib declaration is global; its name drops that prefix.
            facts.name = (await checker.getFullyQualifiedName(named)).replace(
                /^global\./,
                '',
            );
        }
        facts.symbol = symbol?.name;
        if (type.isUnionType()) {
            facts.union = await Promise.all(
                ((await type.getTypes()) ?? []).map(factsOf),
            );
        } else if (
            type.isTupleType() ||
            (type.isTypeReference() &&
                ['Array', 'ReadonlyArray'].includes(
                    (await (await type.getTarget()).getSymbol())?.name ?? '',
                ))
        ) {
            facts.elements = type.isTypeReference()
                ? await Promise.all(
                      (await checker.getTypeArguments(type)).map(factsOf),
                  )
                : [];
        }
        facts.output =
            (await checker.getPropertyOfType(type, 'track')) !== undefined;
        return facts;
    };
    return factsOf;
}

/** `pos:end`, which a node shares with any node of the same span. */
const spanKey = (node: { pos: number; end: number }) =>
    `${node.pos}:${node.end}`;

/** The lib type a track's name is bound as. */
export type TrackKind = TrackKinds['kinds'][string];

/**
 * The track name a mapper declaration binds and the type of the track's value
 * it is bound from, if `statement` is one.
 */
function trackBinding(
    statement: RemoteNode,
): { name: string; value: TypeNode } | null {
    if (!isVariableStatement(statement)) {
        return null;
    }
    const [declaration] = statement.declarationList.declarations;
    const type = declaration?.type;
    if (
        !declaration ||
        !isIdentifier(declaration.name) ||
        !type ||
        !isTypeReferenceNode(type) ||
        !isIdentifier(type.typeName) ||
        type.typeName.text !== TRACK_BINDING ||
        type.typeArguments?.length !== 1
    ) {
        return null;
    }
    return { name: declaration.name.text, value: type.typeArguments[0] };
}

async function kindOf(checker: Checker, type: Type): Promise<TrackKind> {
    if (type.flags & TypeFlags.Any) {
        return 'unknown';
    }
    if (type.isTypeReference() && (await type.getSymbol())?.name === 'Track') {
        [type] = await checker.getTypeArguments(type);
    }
    // A chained module with several outputs is its receiver's type joined
    // with those outputs.
    const parts = type.isIntersectionType()
        ? ((await type.getTypes()) ?? [])
        : [type];
    const names = await Promise.all(
        parts.map(async (part) => (await part.getSymbol())?.name),
    );
    const is = (...signals: string[]) =>
        names.some((name) => name !== undefined && signals.includes(name));
    return is('GroupSignal', 'RangedGroupSignal')
        ? 'group'
        : is('BusSignal', 'RangedBusSignal')
          ? 'bus'
          : 'track';
}

export class CheckerSession {
    private constructor(private readonly api: API<true>) {}

    static async open(pipe: string): Promise<CheckerSession> {
        return new CheckerSession(await API.fromLSPConnection({ pipe }));
    }

    /**
     * The signal sites of the patch `text`, open in the server at `uri`,
     * walked on a local parse of the TypeScript the server checks and read
     * back as positions in `text`. The walk asks its questions of answers
     * fetched so far; what it could not yet ask is fetched, and the walk runs
     * again until it asks nothing new. A server that has not yet taken in
     * `text` has no sites for it.
     */
    async signalSites(
        uri: string,
        text: string,
        tables: SignalSiteTables,
    ): Promise<SignalSite[]> {
        const file = fileURLToPath(uri);
        const snapshot = await this.api.getCurrentLanguageServerSnapshot();
        try {
            const project = await snapshot.getDefaultProjectForFile(file);
            const remote = await project?.program.getSourceFile(file);
            const patch = patchReading(text);
            if (!project || !remote || remote.text !== patch.text) {
                return [];
            }
            return sitesInPatch(
                await walkSignalSites(project, file, remote, tables),
                patch,
            );
        } finally {
            await snapshot.dispose();
        }
    }

    close(): void {
        void this.api.close();
    }

    /**
     * What each named track is bound as, and which of the names a global
     * already has, for the server document at `uri`.
     */
    async trackKinds(uri: string, names: string[]): Promise<TrackKinds> {
        const file = fileURLToPath(uri);
        const snapshot = await this.api.getCurrentLanguageServerSnapshot();
        try {
            const project = await snapshot.getDefaultProjectForFile(file);
            const sourceFile = await project?.program.getSourceFile(file);
            if (!project || !sourceFile) {
                return { kinds: {}, taken: [] };
            }
            const { checker } = project;
            const wanted = new Set(names);
            const kinds: TrackKinds['kinds'] = {};
            // The mapper's declarations, `declare const name: __TrackBinding<…>`;
            // the patch's own statements may be half written.
            for (const statement of sourceFile.statements) {
                const binding = trackBinding(statement);
                if (binding && wanted.has(binding.name)) {
                    kinds[binding.name] = await kindOf(
                        checker,
                        await checker.getTypeFromTypeNode(binding.value),
                    );
                }
            }
            // A label's declaration sits in the patch's module, where it
            // would shadow a global without complaint; the run cannot.
            const libFile = fileURLToPath(
                new URL('../dsl-lib.d.ts', uri).toString(),
            );
            const taken: string[] = [];
            for (const name of names) {
                const symbol = await checker.resolveName(
                    name,
                    SymbolFlags.Value,
                    { document: libFile, position: 0 },
                );
                if (symbol) {
                    taken.push(name);
                }
            }
            return { kinds, taken };
        } finally {
            await snapshot.dispose();
        }
    }
}

/** Offsets at which each line of `text` starts. */
function lineStarts(text: string): number[] {
    const starts = [0];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
        starts.push(i + 1);
    }
    return starts;
}

/**
 * `sites`, walked on the server's text, as positions in the patch; a site in
 * text written for the patch has none.
 */
function sitesInPatch(
    sites: SignalSite[],
    reading: PatchReading,
): SignalSite[] {
    const serverLines = lineStarts(reading.text);
    const patchLines = lineStarts(reading.source);
    /** The span's patch offsets and the patch line and column of its call. */
    const toPatch = (span: {
        start: number;
        end: number;
        line: number;
        column: number;
    }) => {
        const start = reading.toPatch(span.start);
        const last = reading.toPatch(span.end - 1);
        const call = reading.toPatch(
            serverLines[span.line - 1] + span.column - 1,
        );
        if (start === null || last === null || call === null) {
            return null;
        }
        let line = 0;
        while (line + 1 < patchLines.length && patchLines[line + 1] <= call) {
            line++;
        }
        return {
            column: call - patchLines[line] + 1,
            end: last + 1,
            line: line + 1,
            start,
        };
    };
    return sites.flatMap((site) => {
        const mapped = toPatch(site);
        if (!mapped) {
            return [];
        }
        const { start, end } = mapped;
        // A fold some of whose file calls the patch does not write stays a
        // fold whatever a run finds.
        const calls = site.foldCalls?.map((call) => {
            const at = toPatch(call);
            return at && { ...call, ...at };
        });
        const foldCalls = calls?.every((call): call is FileCall => !!call)
            ? calls
            : undefined;
        // A binding read where it is written stands for all of `name := value`,
        // and nothing can be written after it without changing what the name
        // binds.
        const binding = reading.bindings.find(
            (b) => b.nameStart === start && b.nameEnd === end,
        );
        return [
            {
                ...site,
                column: mapped.column,
                end: binding ? binding.valueEnd : end,
                line: mapped.line,
                start,
                ...(binding && { insertable: false }),
                foldCalls,
            },
        ];
    });
}

async function walkSignalSites(
    project: Project,
    file: string,
    remote: RemoteNode & { text: string },
    tables: SignalSiteTables,
): Promise<SignalSite[]> {
    const { checker } = project;
    const local = ts.createSourceFile(
        'patch.ts',
        remote.text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
    );
    // Both trees parse one text, so a node has the same span in each. The
    // walk asks about the deepest node of a span (an expression, not the
    // statement around it); a declaration is the outermost (a destructured
    // `{ a }`'s element, not its name).
    const remoteAt = new Map<string, RemoteNode>();
    const indexRemote = (node: RemoteNode): void => {
        remoteAt.set(spanKey(node), node);
        node.forEachChild(indexRemote);
    };
    remote.forEachChild(indexRemote);
    const localAt = new Map<string, ts.Node>();
    const indexLocal = (node: ts.Node): void => {
        if (!localAt.has(spanKey(node))) {
            localAt.set(spanKey(node), node);
        }
        ts.forEachChild(node, indexLocal);
    };
    ts.forEachChild(local, indexLocal);

    const factsOf = remoteFacts(checker);
    const types = new Map<ts.Node, TypeFacts>();
    const declarations = new Map<ts.Node, ts.Node | 'elsewhere' | undefined>();
    const askedTypes = new Set<ts.Node>();
    const askedDeclarations = new Set<ts.Identifier>();
    const answers: SignalSiteTypes = {
        declarationOf(name) {
            if (declarations.has(name)) {
                return declarations.get(name);
            }
            askedDeclarations.add(name);
            return undefined;
        },
        typeOf(node) {
            const facts = types.get(node);
            if (facts) {
                return facts;
            }
            askedTypes.add(node);
            return UNANSWERED;
        },
    };
    const ownPath = file.toLowerCase();
    const declarationOf = async (name: ts.Identifier) => {
        const node = remoteAt.get(spanKey(name));
        const declaration =
            node && (await checker.getSymbolAtLocation(node))?.valueDeclaration;
        if (!declaration) {
            return undefined;
        }
        if (declaration.path.toLowerCase() !== ownPath) {
            return 'elsewhere' as const;
        }
        const resolved = await declaration.resolve(project);
        return resolved ? localAt.get(spanKey(resolved)) : undefined;
    };

    let sites: SignalSite[] = [];
    for (let round = 0; round < MAX_ROUNDS; round++) {
        askedTypes.clear();
        askedDeclarations.clear();
        sites = collectSignalSites(ts, local, answers, tables);
        if (askedTypes.size === 0 && askedDeclarations.size === 0) {
            break;
        }
        await Promise.all([
            ...[...askedTypes].map(async (node) => {
                const target = remoteAt.get(spanKey(node));
                types.set(
                    node,
                    target
                        ? await factsOf(await checker.getTypeAtLocation(target))
                        : UNANSWERED,
                );
            }),
            ...[...askedDeclarations].map(async (name) => {
                declarations.set(name, await declarationOf(name));
            }),
        ]);
    }
    return sites;
}
