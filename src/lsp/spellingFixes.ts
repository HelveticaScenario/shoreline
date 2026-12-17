import type { CodeAction, Diagnostic } from 'vscode-languageserver-protocol';
import {
    getTouchingToken,
    SpanMapFeature,
    type Node as RemoteNode,
} from 'typescript-7/ast';
import {
    isBinaryExpression,
    isBindingElement,
    isPropertyAccessExpression,
    isPropertyAssignment,
    isShorthandPropertyAssignment,
} from 'typescript-7/ast/is';
import { SymbolFlags } from 'typescript-7/async';
import {
    isGeneratedName,
    isSameSpan,
    nodesAt,
    quoteText,
    valueNameOfGenerated,
    type PatchDialect,
    type ShorelineNode,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import { isIdentifierText } from 'typescript-7/ast/scanner';
import type { CheckerContext } from './checker';
import { diagnosticFix } from './diagnosticFix';
import type { OpenDocumentState } from './documentStore';
import { offsetRangeFromLspRange } from './lspHelpers';

const UNKNOWN_NAME = 2304;
const UNKNOWN_PROPERTY = 2339;
/** Errors of names, whose message ends with the name they should be. */
const SUGGESTED = new Set<Diagnostic['code']>([2551, 2552, 2561]);
/** Errors about the key of a property, not its value. */
const ABOUT_KEYS = new Set<Diagnostic['code']>([2339, 2551, 2561]);

const SUGGESTION = /Did you mean (?:to write )?'(.+)'\?$/s;

/** The most of a name that can be wrong for it to be the same name misspelt. */
const MAX_WRONG = 0.4;

/** How many letters to insert, delete, change or swap to make `a` be `b`. */
function editDistance(a: string, b: string): number {
    let beforeLast: number[] = [];
    let last = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(
                last[j] + 1,
                row[j - 1] + 1,
                last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
            );
            if (a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                row[j] = Math.min(row[j], beforeLast[j - 2] + 1);
            }
        }
        beforeLast = last;
        last = row;
    }
    return last[b.length];
}

/** The one of `names` that `written` is most likely a misspelling of. */
export function closestName(
    written: string,
    names: Iterable<string>,
): string | null {
    let best: string | null = null;
    let bestWrong = MAX_WRONG;
    for (const name of names) {
        const longer = Math.max(name.length, written.length);
        if (
            name === written ||
            Math.abs(name.length - written.length) > bestWrong * longer
        ) {
            continue;
        }
        const wrong =
            editDistance(written.toLowerCase(), name.toLowerCase()) / longer;
        if (wrong < bestWrong) {
            best = name;
            bestWrong = wrong;
        }
    }
    return best;
}

/** A name with an error, and what it is written in. */
interface WrongName extends SourceSpan {
    code: Diagnostic['code'];
    written: string;
    /** What the name is part of, outermost first. */
    ancestors: ShorelineNode[];
}

function wrongNameAt(
    doc: OpenDocumentState,
    diagnostic: Diagnostic,
): WrongName {
    const span = offsetRangeFromLspRange(doc.lines, diagnostic.range);
    return {
        ...span,
        ancestors: nodesAt(doc.parsed.program, span.start).slice(0, -1),
        code: diagnostic.code,
        written: doc.text.slice(span.start, span.end),
    };
}

/** Whether `name` is a valid replacement identifier in `dialect`. */
function isValidReplacementName(
    name: string,
    written: string,
    dialect: PatchDialect,
): boolean {
    if (dialect === 'sl2' && name.startsWith('~')) {
        return !written.startsWith('#') && isIdentifierText(name.slice(1));
    }
    return (
        isIdentifierText(name.replace(/^#/, '')) &&
        name.startsWith('#') === written.startsWith('#')
    );
}

/** The edit that writes `name` in place of `wrong`; null when it cannot. */
function renameEdit(
    wrong: WrongName,
    name: string,
    dialect: PatchDialect,
): SourceEdit | null {
    const { ancestors, code, end, start, written } = wrong;
    if (/^['"`]/.test(written)) {
        return { end, start, text: quoteText(name, written[0]) };
    }
    if (!isValidReplacementName(name, written, dialect)) {
        return null;
    }
    const shorthand = ancestors.some(
        (node) =>
            node.type === 'Property' &&
            node.shorthand &&
            isSameSpan(node.key, wrong),
    );
    if (!shorthand) {
        return { end, start, text: name };
    }
    return {
        end,
        start,
        text: ABOUT_KEYS.has(code)
            ? `${name}: ${written}`
            : `${written}: ${name}`,
    };
}

/** Where a type is named, not a value. */
const TYPE_NAMES = new Set([
    'TSExpressionWithTypeArguments',
    'TSQualifiedName',
    'TSTypeReference',
]);

/** The names that can be written where `wrong` is, at `position` for tsc. */
async function namesInScope(
    context: CheckerContext,
    { ancestors }: WrongName,
    position: number,
    dialect: PatchDialect,
): Promise<string[]> {
    const isType = TYPE_NAMES.has(ancestors.at(-1)?.type ?? '');
    const symbols = await context.checker.getSymbolsInScope(
        { document: context.sourceFile.fileName, position },
        isType ? SymbolFlags.Type : SymbolFlags.Value,
    );
    const valueBindings: string[] = [];
    const plain: string[] = [];
    for (const { name } of symbols) {
        if (!isGeneratedName(name)) {
            plain.push(name);
        } else if (!isType && dialect === 'sl2') {
            const bare = valueNameOfGenerated(name);
            if (bare !== null) {
                valueBindings.push(`~${bare}`);
            }
        }
    }
    return [...valueBindings, ...plain];
}

/** What the property name `name` is read from. */
function receiverOf(name: RemoteNode): RemoteNode | null {
    const { parent } = name;
    if (isPropertyAccessExpression(parent)) {
        return parent.name === name ? parent.expression : null;
    }
    if (isBindingElement(parent)) {
        return (parent.propertyName ?? parent.name) === name
            ? parent.parent
            : null;
    }
    if (
        (isPropertyAssignment(parent) ||
            isShorthandPropertyAssignment(parent)) &&
        parent.name === name
    ) {
        // `({ name } = receiver)`
        const pattern = parent.parent;
        const assignment = pattern.parent;
        return isBinaryExpression(assignment) && assignment.left === pattern
            ? assignment.right
            : null;
    }
    return null;
}

/** The properties of what the name at `position` for tsc is read from. */
async function receiverProperties(
    context: CheckerContext,
    position: number,
): Promise<string[]> {
    const receiver = receiverOf(getTouchingToken(context.sourceFile, position));
    if (!receiver) {
        return [];
    }
    const type = await context.checker.getTypeAtLocation(receiver);
    const present = await context.checker.getNonNullableType(type);
    const properties = await present.getApparentProperties();
    return properties.map(({ name }) => name);
}

/** The names that `wrong` may be a misspelling of. */
async function possibleNames(
    context: CheckerContext,
    wrong: WrongName,
    dialect: PatchDialect,
): Promise<string[]> {
    const position = context.toVirtual(wrong.start, SpanMapFeature.Completion);
    if (position === null) {
        return [];
    }
    return wrong.code === UNKNOWN_NAME
        ? namesInScope(context, wrong, position, dialect)
        : receiverProperties(context, position);
}

/** Whether a fix for `diagnostic` has to look up the names there are. */
export function needsNames({ code }: Diagnostic): boolean {
    return code === UNKNOWN_NAME || code === UNKNOWN_PROPERTY;
}

/** The name that `diagnostic` itself says was meant, if it says one. */
function suggestedName({ code, message }: Diagnostic): string | null {
    const text = typeof message === 'string' ? message : message.value;
    return SUGGESTED.has(code) ? (SUGGESTION.exec(text)?.[1] ?? null) : null;
}

/**
 * An action that corrects the name `diagnostic` is about, to the name it
 * suggests, or with a `checker`, to the closest of the names there are.
 */
export async function spellingFix(
    doc: OpenDocumentState,
    diagnostic: Diagnostic,
    checker: CheckerContext | null,
): Promise<CodeAction | null> {
    const { dialect } = doc.parsed;
    const wrong = wrongNameAt(doc, diagnostic);
    const exactValueBinding =
        dialect === 'sl2' &&
        (diagnostic.code === UNKNOWN_NAME ||
            diagnostic.code === 2552 ||
            diagnostic.code === 18004) &&
        !TYPE_NAMES.has(wrong.ancestors.at(-1)?.type ?? '') &&
        !wrong.written.startsWith('~') &&
        doc.validation.validValueBindingByName.has(wrong.written)
            ? `~${wrong.written}`
            : null;
    const suggested = exactValueBinding ?? suggestedName(diagnostic);
    const name =
        exactValueBinding ??
        (checker && needsNames(diagnostic)
            ? closestName(
                  wrong.written.replace(/^(['"])(.*)\1$/s, '$2'),
                  await possibleNames(checker, wrong, dialect),
              )
            : suggested);
    const edit = name === null ? null : renameEdit(wrong, name, dialect);
    return (
        edit &&
        diagnosticFix(doc, diagnostic, edit, {
            isPreferred: suggested !== null,
            title: `Change spelling to '${name}'`,
        })
    );
}
