/** What a cursor in a patch is at. */
import {
    isIdentifier,
    isTrackStatement,
    type Program,
    type ShorelineNode,
    type SourceSpan,
    type TemplateLiteral,
} from './ast';
import { linkBefore, NAME_PART, unwrapExpression } from './nodeQueries';
import type { ParseResult } from './parser';
import { nodesAround, nodesAt } from './walk';

/** The expression that `statement` has a label for, whether or not it is right. */
function labelledValue(statement: ShorelineNode): ShorelineNode | null {
    if (isTrackStatement(statement)) {
        return statement.body;
    }
    return statement.type === 'LabeledStatement' &&
        statement.body.type === 'ExpressionStatement'
        ? statement.body.expression
        : null;
}

/**
 * The word that starts the top-level statement at `offset`, when it is all the
 * statement has or is followed by a `:`, with the value it labels.
 */
export function leadingWord(
    { body }: Program,
    offset: number,
): (SourceSpan & { isLabel: boolean; value: ShorelineNode | null }) | null {
    const statement = body.find(
        ({ end, start }) => start < offset && offset <= end,
    );
    if (!statement) {
        return null;
    }
    const isLabel =
        isTrackStatement(statement) || statement.type === 'LabeledStatement';
    const word = isLabel
        ? statement.label
        : statement.type === 'ExpressionStatement' &&
            isIdentifier(statement.expression)
          ? statement.expression
          : null;
    return word && word.start === statement.start && offset <= word.end
        ? {
              end: word.end,
              isLabel,
              start: word.start,
              value: labelledValue(statement),
          }
        : null;
}

/** A string whose contents hold the cursor. */
export interface StringAtCursor {
    /** The string, with any cast or `:=` name around it. */
    value: ShorelineNode;
    /** The nodes around `value`, the innermost last. */
    ancestors: readonly ShorelineNode[];
    quote: string;
    /** Its text from the quote to the cursor. */
    typed: string;
    /** What a completion replaces. */
    span: SourceSpan;
}

const CLOSED_STRING = /^(['"`])(?:\\.|(?!\1)[^\\])*\1$/s;

const LINE_BREAK = /[\n\r]/;

/** A template with no `${`, or one that nothing closes, read as far as it goes. */
function isPlainTemplate({ expressions }: TemplateLiteral): boolean {
    return expressions.every(({ end, start }) => start === end);
}

/** `path` without its last nodes that only cast or name the value in them. */
export function aroundValue(
    path: readonly ShorelineNode[],
): readonly ShorelineNode[] {
    const last = path.length - 1;
    return last > 0 && unwrapExpression(path[last]) !== path[last]
        ? aroundValue(path.slice(0, last))
        : path;
}

/** The string on one line around `offset`, if `offset` is inside its quotes. */
export function stringAt(
    { program, source }: ParseResult,
    offset: number,
): StringAtCursor | null {
    const path = nodesAt(program, offset - 1);
    const at = path.findLastIndex(
        (around) =>
            around.type === 'TemplateLiteral' ||
            (around.type === 'Literal' && typeof around.value === 'string'),
    );
    const node = path[at];
    if (
        !node ||
        offset <= node.start ||
        path[at - 1]?.type === 'TaggedTemplateExpression'
    ) {
        return null;
    }
    const isTemplate = node.type === 'TemplateLiteral';
    const written = source.slice(node.start, node.end);
    // In code that does not parse, a template may end at a backtick that
    // opens or closes another.
    const runsOn =
        isTemplate &&
        path.some(({ loose }) => loose) &&
        LINE_BREAK.test(written);
    const closed = !runsOn && CLOSED_STRING.test(written);
    // Past the cursor, an unclosed string holds other code.
    const end = closed ? node.end : offset;
    const text = source.slice(node.start, end);
    if (
        (isTemplate &&
            (runsOn ? text.includes('${') : !isPlainTemplate(node))) ||
        (closed && offset === end) ||
        LINE_BREAK.test(text)
    ) {
        return null;
    }
    const ancestors = aroundValue(path.slice(0, at));
    return {
        ancestors,
        quote: text[0],
        span: { end, start: node.start },
        typed: source.slice(node.start + 1, offset),
        value: path[ancestors.length],
    };
}

/** The `:` of a property, and the start of a name after it. */
const VALUE_START = new RegExp(`:\\s*(${NAME_PART}*)$`, 'u');

/** The property whose value, no more than a name so far, goes at `offset`. */
export function typedValueAt(
    { program, source }: ParseResult,
    offset: number,
): {
    property: ShorelineNode;
    /** The nodes around `property`, the innermost last. */
    ancestors: readonly ShorelineNode[];
    /** The name, up to `offset` or its end. */
    span: SourceSpan;
} | null {
    const found = VALUE_START.exec(source.slice(0, offset));
    const ancestors = found ? nodesAt(program, found.index) : [];
    const property = ancestors.pop();
    if (
        !found ||
        property?.type !== 'Property' ||
        found.index < property.key.end
    ) {
        return null;
    }
    const start = offset - found[1].length;
    const { value } = property;
    const end =
        isIdentifier(value) && value.start === start
            ? Math.max(offset, value.end)
            : offset;
    return { ancestors, property, span: { end, start } };
}

/**
 * The calls around `span` that no chain goes on from, outermost first. Text put
 * in at one place is inside a call that goes on past it.
 */
export function wholeCallsAround(
    root: ShorelineNode,
    span: SourceSpan,
): ShorelineNode[] {
    const inset = span.start === span.end ? 1 : 0;
    const inside = { end: span.end + inset, start: span.start - inset };
    return nodesAround(root, inside, { touching: true })
        .filter(
            ({ node, path }) =>
                node.type === 'CallExpression' &&
                linkBefore(path.at(-1)!.node) !== node,
        )
        .map(({ node }) => node);
}
