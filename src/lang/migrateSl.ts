import {
    isIdentifier,
    isNode,
    isTrackStatement,
    type Identifier,
    type ShorelineNode,
} from './ast';
import { parseShoreline } from './parser';
import { buildScopes } from './scope';
import { namesIn, unusedName } from './scopeNames';
import { sl2ConstBinding, sl2GlobalCall } from './sl2TopLevel';
import { GLOBAL_SETTING_CALLEES } from './slotTree';
import { applyEdits, type SourceEdit } from './textEdit';
import { validateShorelineAst } from './validator';

function inferBindingBase(stmtText: string): string {
    const trimmed = stmtText.trim();
    if (/^\$scopeXY\b/.test(trimmed)) return 'xy';
    if (/^\$v\./.test(trimmed) || /\.out\s*\(/.test(trimmed)) return 'video';
    if (/\.scope\s*\(/.test(trimmed)) return 'view';
    if (/^['"`]/.test(trimmed)) return 'val';
    if (/^\$`/.test(trimmed)) return 'pat';
    return 'expr';
}

function isVoidGlobalCall(calleeName: string): boolean {
    return (
        GLOBAL_SETTING_CALLEES.has(calleeName) ||
        calleeName.startsWith('console.')
    );
}

/**
 * Whether `source` fails strict `.sl2` validation while parsing cleanly under
 * the legacy `.sl` grammar, indicating a legacy `.sl` patch that can be
 * migrated with {@link migrateSlToSl2}.
 */
export function needsSl2Migration(source: string): boolean {
    const v2 = parseShoreline(source, {
        cache: false,
        dialect: 'sl2',
        recover: false,
    });
    if (
        v2.diagnostics.length === 0 &&
        validateShorelineAst(v2).diagnostics.length === 0
    ) {
        return false;
    }
    const v1 = parseShoreline(source, {
        cache: false,
        dialect: 'sl',
        recover: false,
    });
    return (
        v1.diagnostics.length === 0 &&
        validateShorelineAst(v1).diagnostics.length === 0
    );
}

/**
 * Best-effort AST rewriter converting legacy `.sl` patches to `.sl2`:
 * - Keeps top-level single-named `const` bindings, track labels, types, and void global calls.
 * - Rewrites top-level `let`/`var` bindings to `const`.
 * - Rewrites top-level `function` declarations to `const name = (...) => { ... }`.
 * - Wraps bare top-level expressions in `const <inferred> = ...`.
 * - Groups imperative video/buffer `.write()`/`.set()` patches into a `const video = { ... }` block.
 * - Strips explicit `{ id: '...' }` module options forbidden in `.sl2`.
 */
export function migrateSlToSl2(source: string): string {
    const parsed = parseShoreline(source, { cache: false, dialect: 'sl' });
    const { body } = parsed.program;
    const scopes = buildScopes(parsed.program);
    const taken = new Set<string>(namesIn(parsed.program));

    const hasWriteStmt = body.some(
        (s) =>
            s.type === 'ExpressionStatement' &&
            /\.(write|set)\s*\(/.test(source.slice(s.start, s.end)),
    );
    if (hasWriteStmt && !body.some(isTrackStatement)) {
        const indented = source
            .split('\n')
            .map((line) => (line.trim() === '' ? '' : `  ${line}`))
            .join('\n');
        const name = unusedName('video', taken, '', 1);
        return `const ${name} = {\n${indented}\n}`;
    }

    const edits: SourceEdit[] = [];

    for (const stmt of body) {
        if (
            isTrackStatement(stmt) ||
            sl2ConstBinding(stmt) ||
            stmt.type === 'TSTypeAliasDeclaration' ||
            stmt.type === 'TSInterfaceDeclaration'
        ) {
            continue;
        }
        const call = sl2GlobalCall(stmt, scopes);
        if (call && isVoidGlobalCall(call.calleeName)) {
            continue;
        }
        if (stmt.type === 'VariableDeclaration') {
            const decls = (stmt as unknown as { declarations: ShorelineNode[] })
                .declarations;
            if (decls.length === 1) {
                const decl = decls[0] as unknown as {
                    id: ShorelineNode;
                    init: ShorelineNode | null;
                };
                if (isIdentifier(decl.id) && decl.init) {
                    edits.push({
                        end: decl.id.start,
                        start: stmt.start,
                        text: 'const ',
                    });
                    continue;
                }
            }
        }
        if (stmt.type === 'FunctionDeclaration') {
            const fn = stmt as unknown as {
                id: Identifier | null;
                body: ShorelineNode;
                typeParameters?: ShorelineNode;
            };
            if (fn.id) {
                const sigStart = fn.typeParameters
                    ? fn.typeParameters.start
                    : source.indexOf('(', fn.id.end);
                edits.push({
                    end: sigStart,
                    start: stmt.start,
                    text: `const ${fn.id.name} = `,
                });
                edits.push({
                    end: fn.body.start,
                    start: fn.body.start,
                    text: '=> ',
                });
                continue;
            }
        }
        if (stmt.type === 'ExpressionStatement' && isNode(stmt.expression)) {
            const exprText = source.slice(
                stmt.expression.start,
                stmt.expression.end,
            );
            const base = inferBindingBase(exprText);
            const name = unusedName(base, taken, '', 1);
            taken.add(name);
            edits.push({
                end: stmt.start,
                start: stmt.start,
                text: `const ${name} = `,
            });
        }
    }

    let out = applyEdits(source, edits).text;
    out = out.replace(/,\s*\{\s*id:\s*['"`][^'"`]+['"`]\s*\}/g, '');
    out = out.replace(/\{\s*id:\s*['"`][^'"`]+['"`]\s*,\s*/g, '{ ');
    out = out.replace(/,\s*id:\s*['"`][^'"`]+['"`]\s*/g, '');
    return out;
}
