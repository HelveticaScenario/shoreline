import type { Program, ShorelineNode, SourceSpan } from './ast';
import { lineHead } from './edits/sourceText';
import { isListed } from './nodeQueries';
import { parseShoreline, type ParseResult } from './parser';
import { overlaps } from './spans';
import { nodesAround, walkAst } from './walk';

/** Text that can be formatted on its own, at `indent`. */
export interface FormatUnit extends SourceSpan {
    indent: string;
    /** The statement, with `indent` taken off the lines after its first. */
    code: string;
}

/** `text` with `indent` before each line after the first that holds text. */
export function indentLines(text: string, indent: string): string {
    return text.replace(/(\r\n|\r|\n)(?=[^\r\n])/g, `$1${indent}`);
}

/** `text` with `indent` taken off each line after the first that has it. */
export function dedentLines(text: string, indent: string): string {
    return text.replace(/(\r\n|\r|\n)([ \t]*)/g, (_all, lineBreak, space) =>
        (space as string).startsWith(indent)
            ? `${lineBreak}${space.slice(indent.length)}`
            : `${lineBreak}${space}`,
    );
}

/** The smallest statement around `span` and those around it, innermost first. */
function statementsAround(
    program: ShorelineNode,
    span: SourceSpan,
): ShorelineNode[] {
    return nodesAround(program, span, { touching: true })
        .filter(({ path }) => path.length > 0 && isListed(path.at(-1)!))
        .map(({ node }) => node)
        .reverse();
}

function touchedStatements(
    program: Program,
    span: SourceSpan,
): ShorelineNode[] {
    return program.body.filter((node) => overlaps(node, span));
}

/** A template's lines are its value, which a new indent would change. */
function hasMultilineTemplate(node: ShorelineNode, text: string): boolean {
    let found = false;
    walkAst(node, (current) => {
        if (
            current.type === 'TemplateLiteral' &&
            /[\r\n]/.test(text.slice(current.start, current.end))
        ) {
            found = true;
        }
        return !found;
    });
    return found;
}

function unitOf(
    node: ShorelineNode,
    text: string,
    dialect: ParseResult['dialect'],
): FormatUnit | null {
    const { end, start } = node;
    const indent = lineHead(text, start);
    if (
        node.loose ||
        indent.trim() !== '' ||
        !/^[ \t]*(?:\/\/|[\r\n]|$)/.test(text.slice(end)) ||
        (indent !== '' && hasMultilineTemplate(node, text))
    ) {
        return null;
    }
    const code = dedentLines(text.slice(start, end), indent);
    return parseShoreline(code, { cache: false, dialect }).recovered
        ? null
        : { code, end, indent, start };
}

/**
 * For each span, the innermost statement around it that has its lines to
 * itself and parses alone, or the patch's own statements it touches when none
 * is around it. In source order and without overlaps.
 */
export function formatUnits(
    { dialect, program, source }: ParseResult,
    spans: readonly SourceSpan[],
): FormatUnit[] {
    const units = new Map<number, FormatUnit>();
    const add = (candidates: readonly ShorelineNode[]): void => {
        for (const statement of candidates) {
            const unit = unitOf(statement, source, dialect);
            if (unit) {
                const other = units.get(unit.start);
                if (!other || other.end < unit.end) {
                    units.set(unit.start, unit);
                }
                return;
            }
        }
    };
    for (const span of spans) {
        const around = statementsAround(program, span);
        if (around.length > 0) {
            add(around);
        } else {
            touchedStatements(program, span).forEach((one) => add([one]));
        }
    }
    let covered = 0;
    return [...units.values()]
        .sort((a, b) => a.start - b.start)
        .filter((unit) => {
            const free = unit.start >= covered;
            covered = Math.max(covered, unit.end);
            return free;
        });
}
