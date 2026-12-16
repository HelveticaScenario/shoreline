import {
    isValueBindingReference,
    isValueBindingStatement,
    outerRange,
    type Identifier,
    type ShorelineNode,
    type SourceSpan,
    type ValueBindingReference,
    type VariableDeclarator,
} from '../ast';
import { parseShoreline, type ParseResult } from '../parser';
import { sameProgram } from '../sameProgram';
import { isInList, type ScopeIndex } from '../scope';
import { containsSpan, spanOf } from '../spans';
import { applyEdits } from '../textEdit';
import type { InlineTarget } from './meaning';

/** Text to replace, and what with: the last of `forms` is always right. */
interface Slot extends SourceSpan {
    forms: readonly string[];
}

/** A patch, and where in it each replaced name's value is. */
interface InlinedText {
    text: string;
    spans: readonly SourceSpan[];
}

/** Whether a blank line, or an end of the patch, is beside `offset`. */
function isBlankBefore(text: string, offset: number): boolean {
    return /(?:^|\n|\r)[ \t]*$/.test(
        text.slice(0, offset).replace(/(?:\r\n|\r|\n)$/, ''),
    );
}

/** The text of `statement` to delete: its lines, when it has them to itself. */
function statementSpan(statement: ShorelineNode, text: string): SourceSpan {
    const before = /[ \t]*$/.exec(text.slice(0, statement.start))![0].length;
    const after = /^[ \t]*/.exec(text.slice(statement.end))![0].length;
    const start = statement.start - before;
    const end = statement.end + after;
    const startsLine = start === 0 || /[\r\n]/.test(text[start - 1]);
    const lineBreak = /^(?:\r\n|\r|\n)/.exec(text.slice(end))?.[0];
    if (!startsLine) {
        return lineBreak === undefined && end < text.length
            ? { end, start: statement.start }
            : { end, start };
    }
    if (lineBreak === undefined) {
        return { end, start: statement.start };
    }
    const next = end + lineBreak.length;
    const blank = isBlankBefore(text, start)
        ? /^[ \t]*(?:\r\n|\r|\n)/.exec(text.slice(next))
        : null;
    return { end: next + (blank?.[0].length ?? 0), start };
}

/** The text that declares `target`, or null when it holds a comment to keep. */
function declarationSlot(
    { declarator, statement, value }: InlineTarget,
    { comments, source }: ParseResult,
): Slot | null {
    if (isValueBindingStatement(statement)) {
        const span = statementSpan(statement, source);
        const lost = comments.some(
            (comment) =>
                containsSpan(statement, comment) &&
                !containsSpan(value, comment),
        );
        if (lost) {
            return null;
        }
        const indent = /^[ \t]*/.exec(source.slice(span.end))![0];
        return {
            end: span.end + indent.length,
            forms: [indent, `${indent};`],
            start: span.start,
        };
    }
    const all = statement.declarations;
    const at = all.indexOf(declarator as VariableDeclarator);
    let span: SourceSpan;
    let kept = statement as SourceSpan;
    if (all.length === 1) {
        span = statementSpan(statement, source);
    } else if (at + 1 < all.length) {
        span = { end: all[at + 1].start, start: declarator.start };
        kept = span;
    } else {
        span = {
            end: outerEnd(declarator as VariableDeclarator),
            start: outerEnd(all[at - 1]),
        };
        kept = span;
    }
    const lost = comments.some(
        (comment) =>
            containsSpan(kept, comment) && !containsSpan(value, comment),
    );
    if (lost) {
        return null;
    }
    // Without the declaration, the statements around it may read as one.
    const indent = /^[ \t]*/.exec(source.slice(span.end))![0];
    return {
        end: span.end + indent.length,
        forms: all.length === 1 ? [indent, `${indent};`] : [indent],
        start: span.start,
    };
}

function outerEnd(declarator: VariableDeclarator): number {
    return declarator.init
        ? Math.max(declarator.end, outerRange(declarator.init).end)
        : declarator.end;
}

/** Whether `use` is the first thing in a statement of a list. */
function startsStatement(use: ShorelineNode, scopes: ScopeIndex): boolean {
    for (
        let around: ShorelineNode | null = use;
        around && outerRange(around).start <= use.start;
        around = scopes.parentOf(around)
    ) {
        if (around.type === 'ExpressionStatement') {
            return around.start === use.start && isInList(around, scopes);
        }
    }
    return false;
}

function useSlot(
    use: Identifier | ValueBindingReference,
    value: string,
    scopes: ScopeIndex,
): Slot {
    const span = isValueBindingReference(use)
        ? { end: use.end, start: use.start }
        : { end: use.start + use.name.length, start: use.start };
    const parent = scopes.parentOf(use);
    const key =
        !isValueBindingReference(use) &&
        parent?.type === 'Property' &&
        parent.shorthand
            ? `${use.name}: `
            : '';
    const guard = startsStatement(use, scopes) ? ';' : '';
    return {
        ...span,
        forms: ['', guard].flatMap((start) => [
            `${start}${key}${value}`,
            `${start}${key}(${value})`,
        ]),
    };
}

/**
 * The patch with `target`'s value in place of each use and its declaration
 * gone, or null when that loses a comment. It has parentheses and semicolons
 * that formatting takes out, unless the patch reads the same without any.
 */
export function inlinedText(
    target: InlineTarget,
    parsed: ParseResult,
    scopes: ScopeIndex,
): InlinedText | null {
    const { source } = parsed;
    const { uses, value } = target;
    const declaration = declarationSlot(target, parsed);
    if (!declaration) {
        return null;
    }
    const valueText = source.slice(value.start, value.end);
    const slots = [
        declaration,
        ...uses.map((use) => useSlot(use, valueText, scopes)),
    ].sort((a, b) => a.start - b.start);
    const write = (forms: { declaration: number; use: number }) => {
        const { spans, text } = applyEdits(
            source,
            slots.map((slot) => ({
                ...spanOf(slot),
                text: slot.forms.at(
                    slot === declaration ? forms.declaration : forms.use,
                )!,
            })),
        );
        return {
            parsed: parseShoreline(text, {
                cache: false,
                dialect: parsed.dialect,
            }),
            spans: spans.filter((_, i) => slots[i] !== declaration),
            text,
        };
    };
    const safe = write({ declaration: -1, use: -1 });
    if (safe.parsed.recovered) {
        return null;
    }
    for (const declarationForm of declaration.forms.keys()) {
        for (let use = 0; use < 4; use++) {
            const tried = write({ declaration: declarationForm, use });
            if (
                !tried.parsed.recovered &&
                sameProgram(tried.parsed, safe.parsed)
            ) {
                return tried;
            }
        }
    }
    return safe;
}
