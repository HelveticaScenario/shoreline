import {
    isIdentifier,
    isNode,
    isTrackStatement,
    isValueBindingReference,
    isValueBindingStatement,
    type Expression,
    type Identifier,
    type Program,
    type ShorelineNode,
    type TrackStatement,
    type ValueBindingReference,
    type ValueBindingStatement,
    type VariableDeclaration,
} from './ast';
import { hoistsIn } from './hoistAnalysis';
import { openNode } from './nodeBase';
import type { Binding, BindingKind, Scope } from './scope';
import {
    nameMeaning,
    patternNames,
    writtenNames,
    type NameMeaning,
} from './scopeNames';
import { walkAst } from './walk';

/** Nodes that hold names of their own, beside those that take parameters. */
const SCOPE_TYPES = new Set([
    'BlockExpression',
    'BlockStatement',
    'CatchClause',
    'ClassDeclaration',
    'ClassExpression',
    'ForInStatement',
    'ForOfStatement',
    'ForStatement',
    'MethodDefinition',
    'StaticBlock',
    'SwitchStatement',
    'TSConditionalType',
    'TSEnumDeclaration',
    'TSInterfaceDeclaration',
    'TSMappedType',
    'TSModuleDeclaration',
    'TSTypeAliasDeclaration',
]);

/** Nodes that take parameters, and the key they are under. */
const PARAM_KEYS: ReadonlyMap<string, string> = new Map([
    ['ArrowFunctionExpression', 'params'],
    ['FunctionDeclaration', 'params'],
    ['FunctionExpression', 'params'],
    ['TSCallSignatureDeclaration', 'parameters'],
    ['TSConstructSignatureDeclaration', 'parameters'],
    ['TSConstructorType', 'parameters'],
    ['TSDeclareFunction', 'params'],
    ['TSDeclareMethod', 'params'],
    ['TSFunctionType', 'parameters'],
    ['TSIndexSignature', 'parameters'],
    ['TSMethodSignature', 'parameters'],
]);

/** Declarations that name themselves in the scope they sit in. */
const DECLARATION_KINDS: ReadonlyMap<string, BindingKind> = new Map([
    ['ClassDeclaration', 'class'],
    ['FunctionDeclaration', 'function'],
    ['TSDeclareFunction', 'function'],
    ['TSEnumDeclaration', 'enum'],
    ['TSImportEqualsDeclaration', 'import'],
    ['TSModuleDeclaration', 'namespace'],
]);

const VALUE_ONLY: readonly NameMeaning[] = ['value'];
const KIND_MEANINGS: Partial<Record<BindingKind, readonly NameMeaning[]>> = {
    class: ['value', 'type'],
    enum: ['value', 'type', 'namespace'],
    import: ['value', 'type', 'namespace'],
    namespace: ['value', 'namespace'],
};

/** The name `acorn-loose` gives a name it cannot read. */
const MISSING_NAME = '✖';

class ScopeRecord implements Scope {
    readonly bindings = new Map<string, Binding>();
    /** Names of type parameters, aliases and interfaces. */
    readonly typeNames = new Set<string>();
    /** The scope a `var` written here belongs to. */
    readonly varScope: ScopeRecord;

    constructor(
        readonly node: ShorelineNode,
        readonly parent: ScopeRecord | null,
        ownsVars: boolean,
    ) {
        this.varScope = ownsVars || !parent ? this : parent.varScope;
    }
}

/** Each `:=` name, under the node its declaration goes before or around. */
function hoistedNames(program: Program) {
    const names = [...hoistsIn(program)].flatMap(([{ id, right }, resolved]) =>
        isIdentifier(id) && 'target' in resolved
            ? [{ id, right, target: resolved.target }]
            : [],
    );
    return Map.groupBy(names, ({ target }) => target.node);
}

/** Reads every scope, declaration and use of a name in one program. */
export class ScopeBuilder {
    readonly root: ScopeRecord;
    readonly all = new Set<ScopeRecord>();
    /** The scope that each node makes or is in. */
    readonly scopes = new Map<ShorelineNode, ScopeRecord>();
    readonly parents = new Map<ShorelineNode, ShorelineNode>();
    /** What each identifier names. */
    readonly bindings = new Map<ShorelineNode, Binding>();
    readonly references = new Map<
        Binding,
        (Identifier | ValueBindingReference)[]
    >();
    /** The scope around each `switch`, which makes one of its own. */
    private readonly around = new Map<ShorelineNode, ScopeRecord>();
    private readonly meanings = new Map<Binding, Set<NameMeaning>>();
    /** What each use of a name must mean. */
    readonly uses = new Map<ShorelineNode, NameMeaning>();
    private readonly writes: Identifier[] = [];
    /** The bodies of each enum and namespace, which can have several. */
    private readonly bodies = new Map<Binding, ScopeRecord[]>();
    private readonly hoists: ReturnType<typeof hoistedNames>;

    constructor(program: Program) {
        this.hoists = hoistedNames(program);
        this.root = this.open(program, null, true);
        this.scopes.set(program, this.root);
        walkAst(program, (node, parent, key) => {
            if (parent && key !== null) {
                this.enter(node, parent, key);
            }
        });
        this.shareMergedBodies();
        this.resolveUses();
        for (const list of this.references.values()) {
            list.sort((a, b) => a.start - b.start);
        }
    }

    private open(
        node: ShorelineNode,
        parent: ScopeRecord | null,
        ownsVars: boolean,
    ): ScopeRecord {
        const scope = new ScopeRecord(node, parent, ownsVars);
        this.all.add(scope);
        return scope;
    }

    private enter(
        node: ShorelineNode,
        parent: ShorelineNode,
        key: string,
    ): void {
        // A switch's value is read outside the names its cases declare.
        const outside =
            parent.type === 'SwitchStatement' && key === 'discriminant';
        const outer = (outside ? this.around : this.scopes).get(parent)!;
        this.parents.set(node, parent);
        this.declareIn(outer, node, parent);
        const around = this.declareHoisted(node, outer);
        this.scopes.set(node, this.enterScope(node, parent, around));
        if (node.type === 'SwitchStatement') {
            this.around.set(node, around);
        }

        this.writes.push(...writtenNames(node));
        if (isValueBindingReference(node)) {
            this.uses.set(node, 'value');
        } else if (isIdentifier(node) && !this.bindings.has(node)) {
            const meaning = nameMeaning(parent, key, (n) =>
                this.parents.get(n),
            );
            if (meaning) {
                this.uses.set(node, meaning);
            }
        }
    }

    /** Declares what `node` names in `scope`, the one it sits in. */
    private declareIn(
        scope: ScopeRecord,
        node: ShorelineNode,
        parent: ShorelineNode,
    ): void {
        if (isTrackStatement(node)) {
            this.declareTrack(scope, node);
        } else if (isValueBindingStatement(node)) {
            this.declareValueBinding(scope, node);
        } else if (node.type === 'VariableDeclaration') {
            this.declareVariables(scope, node);
        } else if (
            node.type === 'TSTypeAliasDeclaration' ||
            node.type === 'TSInterfaceDeclaration'
        ) {
            scope.typeNames.add(node.id.name);
        } else if (node.type === 'TSTypeParameter') {
            scope.typeNames.add(node.name);
        } else if (parent.type === 'ImportDeclaration' && 'local' in node) {
            this.declareAll(scope, node.local, 'import');
        } else if (node.type === 'TSEnumMember') {
            this.declareAll(scope, node.id, 'enum');
        } else {
            const kind = DECLARATION_KINDS.get(node.type);
            const isGlobal = node.type === 'TSModuleDeclaration' && node.global;
            if (kind && 'id' in node && isIdentifier(node.id) && !isGlobal) {
                this.declare(scope, node.id, kind);
            }
        }
    }

    private declareTrack(scope: ScopeRecord, track: TrackStatement): void {
        const { end, start, value } = track.name;
        const name: Identifier = {
            end,
            name: value,
            start,
            type: 'Identifier',
        };
        this.parents.set(name, track);
        this.scopes.set(name, scope);
        this.declare(scope, name, 'track');
    }

    private declareValueBinding(
        scope: ScopeRecord,
        binding: ValueBindingStatement,
    ): void {
        const { end, raw, start } = binding.label;
        const name: Identifier = {
            end,
            name: raw,
            start,
            type: 'Identifier',
        };
        this.parents.set(name, binding);
        this.scopes.set(name, scope);
        this.declare(scope, name, 'const', binding.body);
    }

    private declareVariables(
        scope: ScopeRecord,
        node: VariableDeclaration,
    ): void {
        const kind =
            node.kind === 'var' || node.kind === 'let' ? node.kind : 'const';
        for (const { id, init } of node.declarations) {
            for (const name of patternNames(id)) {
                const target =
                    kind === 'var' ? varTarget(scope.varScope, name) : scope;
                const fixed = kind === 'const' && name === id;
                this.declare(target, name, kind, fixed ? init : null);
            }
        }
    }

    /**
     * Declares the `:=` names whose declarations go before or around `node`,
     * and returns the scope `node` is left in.
     */
    private declareHoisted(
        node: ShorelineNode,
        outer: ScopeRecord,
    ): ScopeRecord {
        const hoisted = this.hoists.get(node);
        if (!hoisted) {
            return outer;
        }
        const scope =
            hoisted[0].target.kind === 'statement'
                ? outer
                : this.open(node, outer, false);
        for (const { id, right } of hoisted) {
            this.declare(scope, id, 'inline', right);
        }
        return scope;
    }

    /** The scope inside `node`: its own, or `outer`. */
    private enterScope(
        node: ShorelineNode,
        parent: ShorelineNode,
        outer: ScopeRecord,
    ): ScopeRecord {
        const paramKey = PARAM_KEYS.get(node.type);
        if (!paramKey && !SCOPE_TYPES.has(node.type)) {
            return outer;
        }
        const scope = this.open(
            node,
            outer,
            node.type === 'BlockExpression' ||
                node.type === 'StaticBlock' ||
                node.type === 'TSModuleDeclaration' ||
                (node.type === 'BlockStatement' && PARAM_KEYS.has(parent.type)),
        );
        const params = paramKey ? openNode(node)[paramKey] : null;
        for (const param of Array.isArray(params)
            ? params.filter(isNode)
            : []) {
            this.declareAll(scope, param, 'param');
        }
        if (node.type === 'CatchClause' && isNode(node.param)) {
            this.declareAll(scope, node.param, 'catch');
        }
        if ('id' in node && isIdentifier(node.id)) {
            const merged = this.bindings.get(node.id);
            if (
                merged &&
                (node.type === 'TSEnumDeclaration' ||
                    node.type === 'TSModuleDeclaration')
            ) {
                this.bodies.set(merged, [
                    ...(this.bodies.get(merged) ?? []),
                    scope,
                ]);
            } else if (
                node.type === 'ClassExpression' ||
                (node.type === 'FunctionExpression' &&
                    !scope.bindings.has(node.id.name))
            ) {
                this.declare(
                    scope,
                    node.id,
                    node.type === 'ClassExpression' ? 'class' : 'function',
                );
            }
        }
        return scope;
    }

    private declareAll(
        scope: ScopeRecord,
        pattern: ShorelineNode,
        kind: BindingKind,
    ): void {
        for (const name of patternNames(pattern)) {
            this.declare(scope, name, kind);
        }
    }

    /**
     * Declares `node` in `scope`. A name declared twice is one binding with no
     * fixed value; a track or `:=` name gives way to any other declaration.
     */
    private declare(
        scope: ScopeRecord,
        node: Identifier,
        kind: BindingKind,
        init: Expression | null = null,
    ): void {
        const { name } = node;
        if (name === MISSING_NAME || name === 'this') {
            return;
        }
        const meanings = KIND_MEANINGS[kind] ?? VALUE_ONLY;
        const existing = scope.bindings.get(name);
        if (existing && (givesWay(kind) || !givesWay(existing.kind))) {
            existing.init = null;
            meanings.forEach((m) => this.meanings.get(existing)?.add(m));
            this.bindings.set(node, existing);
            this.references.get(existing)?.push(node);
            return;
        }
        const binding: Binding = {
            init: existing ? null : init,
            kind,
            name,
            node,
            scope,
        };
        scope.bindings.set(name, binding);
        this.meanings.set(binding, new Set(meanings));
        this.bindings.set(node, binding);
        this.references.set(binding, []);
    }

    /** Lets each body of an enum or namespace use what the others export. */
    private shareMergedBodies(): void {
        for (const scopes of this.bodies.values()) {
            for (const scope of scopes) {
                for (const other of scopes) {
                    for (const [name, binding] of other.bindings) {
                        if (
                            !scope.bindings.has(name) &&
                            this.isExported(binding, other)
                        ) {
                            scope.bindings.set(name, binding);
                        }
                    }
                }
            }
        }
    }

    private isExported(binding: Binding, body: ScopeRecord): boolean {
        let node: ShorelineNode | undefined = binding.node;
        while (node && node !== body.node) {
            if (
                node.type === 'ExportNamedDeclaration' ||
                node.type === 'TSEnumMember'
            ) {
                return true;
            }
            node = this.parents.get(node);
        }
        return false;
    }

    private resolveUses(): void {
        for (const [node, meaning] of this.uses) {
            if (isValueBindingReference(node)) {
                const binding = this.lookUpName(node, `~${node.name}`, meaning);
                if (binding) {
                    this.bindings.set(node, binding);
                    this.references.get(binding)?.push(node);
                }
                continue;
            }
            const binding = isIdentifier(node) && this.lookUp(node, meaning);
            if (binding) {
                this.bindings.set(node, binding);
                this.references.get(binding)?.push(node);
            }
        }
        for (const name of this.writes) {
            const binding = this.bindings.get(name);
            if (binding) {
                binding.init = null;
            }
        }
    }

    private lookUp(node: Identifier, meaning: NameMeaning): Binding | null {
        return this.lookUpName(node, node.name, meaning);
    }

    private lookUpName(
        node: ShorelineNode,
        name: string,
        meaning: NameMeaning,
    ): Binding | null {
        let scope: ScopeRecord | null = this.scopes.get(node) ?? null;
        for (; scope; scope = scope.parent) {
            const binding = scope.bindings.get(name);
            if (binding && this.meanings.get(binding)?.has(meaning)) {
                return binding;
            }
            if (meaning === 'type' && scope.typeNames.has(name)) {
                return null;
            }
        }
        return null;
    }
}

function givesWay(kind: BindingKind): boolean {
    return kind === 'track' || kind === 'inline';
}

/** A `var` named after a parameter of its function is that parameter. */
function varTarget(scope: ScopeRecord, { name }: Identifier): ScopeRecord {
    const outer = scope.parent;
    return outer?.bindings.get(name)?.kind === 'param' ? outer : scope;
}
