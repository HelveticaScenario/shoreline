import {
    brokenAt,
    columns,
    formatUnits,
    indentAt,
    lineEnd,
    lineHead,
    type PatchDialect,
    type ShorelineNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { ResolvedPrettierOptions } from '../../shared/dsl/prettierOptions';
import type { OpenDocumentState } from '../documentStore';
import { formatChangedStatements } from '../formatting';
import type { ControlFix } from './controlFix';

/** The narrowest column an expression is laid out in. */
const MIN_WIDTH = 30;

/** Part of a patch that is formatted alone. */
export interface FormattedPart extends SourceSpan {
    /** The blank space its lines after the first start with. */
    indent: string;
    /** How many characters its lines hold; unset for a whole statement. */
    width?: number;
}

/** The lines of the smallest statement around `fix` that formats alone. */
function statementLines(
    { parsed, text }: OpenDocumentState,
    fix: ControlFix,
): FormattedPart | null {
    const [unit] = formatUnits(parsed, [fix]);
    if (!unit) {
        return null;
    }
    const { indent, start } = unit;
    return {
        end: lineEnd(text, unit.end),
        indent,
        start: start - indent.length,
    };
}

/** `node` as a part laid out from the column it starts in. */
function expressionPart(
    { text }: OpenDocumentState,
    { end, start }: SourceSpan,
    { printWidth, tabWidth }: ResolvedPrettierOptions,
): Required<FormattedPart> & { startsLine: boolean } {
    const head = lineHead(text, start);
    const indent = indentAt(text, start);
    return {
        end,
        indent,
        start,
        startsLine: head.trim() === '',
        // A comma can follow it.
        width: printWidth - columns(head, tabWidth) - 1,
    };
}

/** Picks what to format with each of the fixes there are at one place. */
export class FormatPicker {
    private readonly statements = new Map<string, FormattedPart | null>();

    constructor(
        private readonly doc: OpenDocumentState,
        private readonly settings: ResolvedPrettierOptions,
    ) {}

    /**
     * The part to format with `fix`: the smallest statement around it, or when
     * that is longer than `limit`, the largest of the `expressions` around it
     * that has a line to itself, or the smallest. Null when none will do.
     */
    pick(
        fix: ControlFix,
        expressions: readonly ShorelineNode[],
        limit: number,
    ): FormattedPart | null {
        const { doc, settings } = this;
        const isShort = ({ end, start }: SourceSpan) => end - start <= limit;
        const broken = brokenAt(doc.parsed, fix);
        if (broken) {
            // The fix may be what makes it parse.
            return isShort(broken)
                ? { end: broken.end, indent: '', start: broken.start }
                : null;
        }
        const statement = this.statementAround(fix);
        if (!statement || isShort(statement)) {
            return statement;
        }
        const parts = expressions
            .filter(isShort)
            .map((node) => expressionPart(doc, node, settings))
            .filter(({ width }) => width >= MIN_WIDTH);
        return (
            parts.find(({ startsLine }) => startsLine) ?? parts.at(-1) ?? null
        );
    }

    /** Fixes at one place change few spans, and this reads the whole patch. */
    private statementAround(fix: ControlFix): FormattedPart | null {
        const key = `${fix.start} ${fix.end}`;
        let statement = this.statements.get(key);
        if (statement === undefined) {
            statement = statementLines(this.doc, fix);
            this.statements.set(key, statement);
        }
        return statement;
    }
}

/** `text`, which is `part` after an edit that wrote `control`, formatted. */
export async function formatPart(
    text: string,
    control: SourceSpan,
    { indent, width }: FormattedPart,
    settings: ResolvedPrettierOptions,
    dialect?: PatchDialect,
): Promise<string> {
    if (width === undefined) {
        return formatChangedStatements(text, [control], settings, dialect);
    }
    const formatted = await formatChangedStatements(
        indent + text,
        [
            {
                end: indent.length + control.end,
                start: indent.length + control.start,
            },
        ],
        {
            ...settings,
            // The statement formatter takes the indent off.
            printWidth: width + columns(indent, settings.tabWidth),
        },
        dialect,
    );
    return formatted.slice(indent.length).replace(/;$/, '');
}
