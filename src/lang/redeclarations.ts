import {
    isIdentifier,
    type Identifier,
    type Program,
    type Statement,
} from './ast';
import { patternNames } from './scopeNames';

/** Declarations whose name no other top-level statement may declare. */
const LEXICAL_KINDS: ReadonlySet<string> = new Set([
    'const',
    'let',
    'using',
    'await using',
]);

/** The value names `stmt` declares at the top level, and whether they are lexical. */
function declared(stmt: Statement): { names: Identifier[]; lexical: boolean } {
    if (stmt.type === 'VariableDeclaration' && !stmt.declare) {
        return {
            lexical: LEXICAL_KINDS.has(stmt.kind),
            names: stmt.declarations.flatMap((decl) => patternNames(decl.id)),
        };
    }
    const { id } = stmt as { id?: unknown };
    if (
        (stmt.type === 'ClassDeclaration' ||
            stmt.type === 'FunctionDeclaration' ||
            stmt.type === 'TSEnumDeclaration' ||
            stmt.type === 'TSModuleDeclaration') &&
        !(stmt as { declare?: boolean }).declare &&
        isIdentifier(id)
    ) {
        return { lexical: stmt.type === 'ClassDeclaration', names: [id] };
    }
    return { lexical: false, names: [] };
}

/**
 * Each top-level name declared again where JavaScript refuses it: by
 * `const`, `let` or `class` beside any other declaration of it. Each
 * statement runs as a slot of its own, so the run does not refuse it itself.
 */
export function redeclaredNames(program: Program): Identifier[] {
    const seen = new Map<string, boolean>();
    const found: Identifier[] = [];
    for (const stmt of program.body) {
        const { lexical, names } = declared(stmt);
        for (const name of names) {
            const earlier = seen.get(name.name);
            if (earlier !== undefined && (earlier || lexical)) {
                found.push(name);
            }
            seen.set(name.name, (earlier ?? false) || lexical);
        }
    }
    return found;
}
