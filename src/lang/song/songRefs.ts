import { isIdentifier, type Program, type ShorelineNode } from '../ast';
import { callArguments, stringLiteral } from '../astLiterals';
import { LineIndex } from '../lineIndex';
import { keyName } from '../nodeQueries';
import { parseShoreline } from '../parser';
import type { SourceSpan } from '../spans';
import { walkAst } from '../walk';

/** One slot of a per-slot cue map: `bass: 'drop-a'`. */
export interface SongMapEntry {
    /** The slot's name, or null for a computed key. */
    slot: string | null;
    /** The scene or node it plays, or null when not a string literal. */
    name: string | null;
    span: SourceSpan;
    /** The span of what it plays. */
    valueSpan: SourceSpan;
}

/** What a `cue` or `queue` plays, as the script writes it. */
export type SongRefTarget =
    | { kind: 'node'; name: string }
    | { kind: 'map'; entries: SongMapEntry[] }
    | { kind: 'dynamic' };

/** A `cue(...)` or `queue(...)` call, by the span of its first argument. */
export interface SongRef {
    target: SongRefTarget;
    span: SourceSpan;
    /** 1-based. */
    line: number;
}

/** A `scope(...)` call. */
export interface SongScopeCall {
    /** Its string literal arguments, in order. */
    slots: string[];
    /** Whether it is a statement of the script's top level. */
    topLevel: boolean;
    span: SourceSpan;
    line: number;
}

/** What a song script says about the cues it can reach, before it runs. */
export interface SongScript {
    refs: SongRef[];
    scopes: SongScopeCall[];
    /** Whether the script exports `arrange`. */
    arrange: boolean;
    /** Its `import` and `require` statements, which a song never has. */
    imports: { span: SourceSpan; line: number }[];
    syntaxError: { message: string; span: SourceSpan; line: number } | null;
}

const calleeName = (call: ShorelineNode): string | null =>
    call.type === 'CallExpression' && isIdentifier(call.callee)
        ? call.callee.name
        : null;

const spanOf = ({ end, start }: ShorelineNode): SourceSpan => ({ end, start });

function targetOf(argument: ShorelineNode | undefined): SongRefTarget {
    const name = stringLiteral(argument);
    if (name !== null) {
        return { kind: 'node', name };
    }
    if (argument?.type !== 'ObjectExpression') {
        return { kind: 'dynamic' };
    }
    const entries: SongMapEntry[] = [];
    for (const property of argument.properties) {
        if (property.type !== 'Property') {
            return { kind: 'dynamic' };
        }
        entries.push({
            name: stringLiteral(property.value),
            slot: keyName(property.key, property.computed),
            span: spanOf(property),
            valueSpan: spanOf(property.value),
        });
    }
    return { entries, kind: 'map' };
}

/** Whether `name`, a declared or exported name, is `arrange`. */
const namesArrange = (name: ShorelineNode | null | undefined): boolean =>
    (isIdentifier(name) && name.name === 'arrange') ||
    stringLiteral(name) === 'arrange';

/** Whether top-level statement `statement` exports `arrange`. */
function exportsArrange(statement: ShorelineNode): boolean {
    if (statement.type !== 'ExportNamedDeclaration') {
        return false;
    }
    const { declaration, specifiers } = statement;
    if (declaration?.type === 'FunctionDeclaration') {
        return namesArrange(declaration.id);
    }
    if (declaration?.type === 'VariableDeclaration') {
        return declaration.declarations.some(({ id }) => namesArrange(id));
    }
    return specifiers.some(
        (specifier) =>
            specifier.type === 'ExportSpecifier' &&
            namesArrange(specifier.exported),
    );
}

/** Whether `node` brings in code from elsewhere, which a song never does. */
const imports = (node: ShorelineNode): boolean =>
    node.type === 'ImportDeclaration' ||
    node.type === 'ImportExpression' ||
    node.type === 'TSImportEqualsDeclaration' ||
    calleeName(node) === 'require';

/**
 * Reads the `cue` and `queue` refs of song script `text`, literal or not,
 * its `scope` calls, whether it exports `arrange`, and its imports.
 */
export function readSongScript(text: string): SongScript {
    const lines = new LineIndex(text);
    const lineOf = (offset: number) => lines.positionAt(offset).line + 1;
    const script: SongScript = {
        arrange: false,
        imports: [],
        refs: [],
        scopes: [],
        syntaxError: null,
    };
    let program: Program;
    try {
        program = parseShoreline(text, { recover: false }).program;
    } catch (error) {
        const pos = (error as { pos?: number }).pos ?? 0;
        script.syntaxError = {
            line: lineOf(pos),
            message: (error as Error).message.replace(/ \(\d+:\d+\)$/, ''),
            span: { end: Math.min(text.length, pos + 1), start: pos },
        };
        return script;
    }
    const topLevel = new Set<ShorelineNode>();
    for (const statement of program.body) {
        script.arrange ||= exportsArrange(statement);
        if (statement.type === 'ExpressionStatement') {
            topLevel.add(statement.expression);
        }
    }
    walkAst(program, (node) => {
        if (imports(node)) {
            script.imports.push({
                line: lineOf(node.start),
                span: spanOf(node),
            });
        }
        const name = calleeName(node);
        const args = callArguments(node);
        if (name === 'cue' || name === 'queue') {
            const [argument] = args;
            const span = spanOf(argument ?? node);
            script.refs.push({
                line: lineOf(span.start),
                span,
                target: targetOf(argument),
            });
        } else if (name === 'scope') {
            script.scopes.push({
                line: lineOf(node.start),
                slots: args.flatMap((arg) => stringLiteral(arg) ?? []),
                span: spanOf(node),
                topLevel: topLevel.has(node),
            });
        }
    });
    return script;
}
