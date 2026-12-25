import {
    isIdentifier,
    isTrackStatement,
    type ShorelineNode,
    type Statement,
    type TSImportEqualsDeclaration,
} from '../ast';
import type { ScopeIndex } from '../scope';
import { MISSING_NAME, patternNames } from '../scopeNames';
import {
    topLevelConstBinding,
    topLevelGlobalCall,
} from '../topLevelStatements';
import { parseTrackLabel } from '../trackLabels';
import { trackMixerOf } from '../trackTypes';
import { declaresTypesOnly } from '../validator';
import { walkAst } from '../walk';
import { statementEffects } from './effects';
import { GLOBAL_SETTING_CALLEES, type PatchSlotKind } from './types';

const BROKEN_DECL_RE =
    /^(?:(?:async\s+)?function\s*\*?|(?:abstract\s+)?class|const|let|var|enum|namespace)\s+([A-Za-z_$][\w$]*)\b/;
const BROKEN_LABEL_RE = /^([A-Za-z_$][\w$]*)\s*:(?!=)/;
const BROKEN_GLOBAL_CALL_RE =
    /^((?:\$[\w$]*|console)(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/;

/** What a top-level statement is as a slot, before its ID is made unique. */
export interface SlotIdentity {
    readonly kind: PatchSlotKind;
    /** The slot ID when no earlier slot shares it. */
    readonly key: string;
    readonly name: string | null;
    readonly declaredNames: readonly string[];
}

/**
 * Whether the name `alias` stands for has a value at run time. An alias of a
 * namespace that holds only types is erased with it.
 */
function aliasesValue(
    alias: TSImportEqualsDeclaration,
    scopes: ScopeIndex,
    seen: ReadonlySet<ShorelineNode> = new Set(),
): boolean {
    let root: ShorelineNode = alias.moduleReference;
    while (root.type === 'TSQualifiedName') {
        root = root.left;
    }
    if (!isIdentifier(root) || seen.has(alias)) {
        return false;
    }
    const binding = scopes.root.bindings.get(root.name);
    return (
        !binding ||
        scopes.declarationsOf(binding).some((name) => {
            const declaration = scopes.parentOf(name);
            return declaration?.type === 'TSImportEqualsDeclaration'
                ? aliasesValue(declaration, scopes, new Set([...seen, alias]))
                : !declaresTypesOnly(declaration);
        })
    );
}

/**
 * Whether `stmt` runs nothing: type declarations, ambient declarations, and
 * empty statements (a stray `;`).
 */
function isTypeOnlyTopLevel(stmt: Statement, scopes: ScopeIndex): boolean {
    if (stmt.type === 'TSImportEqualsDeclaration') {
        return !aliasesValue(stmt, scopes);
    }
    return (
        declaresTypesOnly(stmt) ||
        stmt.type === 'TSDeclareFunction' ||
        stmt.type === 'EmptyStatement' ||
        Boolean((stmt as { declare?: boolean }).declare)
    );
}

/** The names of the values that `stmt`, which runs, declares at the top level. */
function topLevelDeclaredNames(stmt: Statement): string[] {
    let names: string[] = [];
    if (stmt.type === 'VariableDeclaration') {
        names = stmt.declarations.flatMap((decl) =>
            patternNames(decl.id).map((id) => id.name),
        );
    } else if (
        (stmt.type === 'FunctionDeclaration' ||
            stmt.type === 'ClassDeclaration' ||
            stmt.type === 'TSEnumDeclaration' ||
            stmt.type === 'TSImportEqualsDeclaration' ||
            stmt.type === 'TSModuleDeclaration') &&
        stmt.id &&
        isIdentifier(stmt.id)
    ) {
        names = [stmt.id.name];
    }
    return [...new Set(names.filter((name) => name !== MISSING_NAME))];
}

/** Root `var` bindings declared inside `node` (`if (x) { var y = 1 }`). */
function nestedRootVarsIn(node: ShorelineNode, scopes: ScopeIndex): string[] {
    const names = new Set<string>();
    walkAst(node, (inner) => {
        if (inner.type === 'VariableDeclaration' && inner.kind === 'var') {
            inner.declarations
                .flatMap(({ id }) => patternNames(id))
                .filter((id) => scopes.resolve(id)?.scope === scopes.root)
                .forEach(({ name }) => names.add(name));
        }
    });
    return [...names];
}

/** The name in a type-only statement's key: its own name, or what it is. */
function typeKeyName(stmt: Statement): string {
    const id = (stmt as { id?: ShorelineNode | null }).id;
    if (id && isIdentifier(id)) {
        return id.name;
    }
    if (id?.type === 'Literal' && typeof id.value === 'string') {
        return id.value;
    }
    if (stmt.type === 'VariableDeclaration') {
        const names = stmt.declarations.flatMap((decl) =>
            patternNames(decl.id).map((n) => n.name),
        );
        if (names.length > 0) {
            return names.join(',');
        }
    }
    return stmt.type;
}

/**
 * The key of a statement slot: the root `var`s it declares, else the top-level
 * names it writes, else those it calls, else the first it reads.
 */
function statementKey(
    nestedVars: readonly string[],
    stmt: Statement,
    scopes: ScopeIndex,
): string {
    if (nestedVars.length > 0) {
        return [...nestedVars].sort().join(',');
    }
    const { callees, reads, writes } = statementEffects(stmt, scopes);
    for (const names of [writes, callees]) {
        if (names.size > 0) {
            return [...names].sort().join(',');
        }
    }
    return reads.size > 0 ? [...reads].sort()[0] : 'top';
}

function identity(
    fields: Pick<SlotIdentity, 'kind' | 'key'> & Partial<SlotIdentity>,
): SlotIdentity {
    return {
        declaredNames: [],
        name: null,
        ...fields,
    };
}

/** What `stmt` is as a top-level slot. */
export function slotIdentity(
    stmt: Statement,
    scopes: ScopeIndex,
): SlotIdentity {
    if (isTrackStatement(stmt)) {
        const name = stmt.label.parsed.name;
        const mixer = trackMixerOf(stmt.body, scopes);
        return identity({
            key: `track:${name}`,
            kind: mixer === 'bus' || mixer === 'group' ? mixer : 'track',
            name,
        });
    }
    if (isTypeOnlyTopLevel(stmt, scopes)) {
        const named =
            (stmt.type === 'TSTypeAliasDeclaration' ||
                stmt.type === 'TSInterfaceDeclaration') &&
            isIdentifier(stmt.id);
        return identity({
            key: `type:${typeKeyName(stmt)}`,
            kind: 'type',
            name: named ? typeKeyName(stmt) : null,
        });
    }
    const constBinding = topLevelConstBinding(stmt);
    if (constBinding) {
        return identity({
            declaredNames: [constBinding.name],
            key: `const:${constBinding.name}`,
            kind: 'const',
            name: constBinding.name,
        });
    }
    const declaredNames = topLevelDeclaredNames(stmt);
    if (declaredNames.length > 0) {
        return identity({
            declaredNames,
            key: `const:${declaredNames.join(',')}`,
            kind: 'const',
            name: declaredNames[0],
        });
    }
    const globalCall = topLevelGlobalCall(stmt);
    if (globalCall) {
        return callIdentity(globalCall.calleeName);
    }
    const nestedVars = nestedRootVarsIn(stmt, scopes);
    return identity({
        declaredNames: nestedVars,
        key: `stmt:${statementKey(nestedVars, stmt, scopes)}`,
        kind: 'statement',
    });
}

function callIdentity(calleeName: string): SlotIdentity {
    const isSetting = GLOBAL_SETTING_CALLEES.has(calleeName);
    return identity({
        key: `${isSetting ? 'setting' : 'call'}:${calleeName}`,
        kind: isSetting ? 'globalSetting' : 'globalCall',
    });
}

function hasMissingName(found: SlotIdentity): boolean {
    return (
        found.name === MISSING_NAME ||
        found.declaredNames.includes(MISSING_NAME) ||
        found.key.includes(MISSING_NAME)
    );
}

/**
 * The identity text that does not parse would have once it does, read from
 * the statements recovered from it, or else from how its text starts. A type
 * gives none: its slot runs nothing.
 */
export function recoverBrokenIdentity(
    text: string,
    looseStatements: readonly Statement[],
    scopes: ScopeIndex,
): SlotIdentity | null {
    for (const stmt of looseStatements) {
        const found = slotIdentity(stmt, scopes);
        if (found.kind !== 'type' && !hasMissingName(found)) {
            return found;
        }
    }
    const start = text.trimStart();
    const declared = BROKEN_DECL_RE.exec(start)?.[1];
    if (declared) {
        return identity({
            declaredNames: [declared],
            key: `const:${declared}`,
            kind: 'const',
            name: declared,
        });
    }
    const label = BROKEN_LABEL_RE.exec(start)?.[1];
    if (label) {
        const parsed = parseTrackLabel(label);
        if (!('error' in parsed)) {
            return identity({
                key: `track:${parsed.name}`,
                kind: 'track',
                name: parsed.name,
            });
        }
    }
    const callee = BROKEN_GLOBAL_CALL_RE.exec(start)?.[1];
    return callee ? callIdentity(callee.replace(/\s+/g, '')) : null;
}

/** Makes slot IDs unique, numbering repeats of a key in source order. */
export class SlotIds {
    private readonly used = new Set<string>();
    /** The number to try next for each key that is taken. */
    private readonly numbers = new Map<string, number>();
    private broken = 0;

    take(key: string): string {
        let id: string;
        let n = this.numbers.get(key) ?? 0;
        do {
            id = n === 0 ? key : `${key}#${n}`;
            n += 1;
        } while (this.used.has(id));
        this.used.add(id);
        this.numbers.set(key, n);
        return id;
    }

    takeBroken(): string {
        return this.take(`broken:${this.broken++}`);
    }
}
