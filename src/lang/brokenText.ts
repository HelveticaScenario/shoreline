import type { SourceSpan } from './ast';
import { textEnd } from './brokenLines';
import { NAME_PART } from './nodeQueries';
import type { ScopeIndex } from './scope';
import { LET_DECL_FEATURES, type SpanEmitter } from './spanEmitter';

/** A `name := value` in text that does not parse. */
interface WrittenBinding extends SourceSpan {
    name: string;
    operatorStart: number;
}

/** Text that does not parse, as far as its brackets and quotes tell. */
interface BrokenText extends SourceSpan {
    /** Closes what it leaves open. */
    closers: string;
    bindings: WrittenBinding[];
}

const BINDING_OPERATOR = ':=';

const CLOSERS: ReadonlyMap<string, string> = new Map([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
]);

const NAME_AT_END = new RegExp(`[\\p{ID_Start}$_]${NAME_PART}*$`, 'u');

/** The name `:=` sets at `operatorStart`, before its type if it has one. */
function writtenBinding(
    text: string,
    operatorStart: number,
    inObject: boolean,
): WrittenBinding | null {
    const nameBefore = (offset: number) => {
        const end = text.slice(0, offset).trimEnd().length;
        const name = NAME_AT_END.exec(text.slice(0, end))?.[0];
        return name ? { end, name, start: end - name.length } : null;
    };
    const last = nameBefore(operatorStart);
    if (!last) {
        return null;
    }
    const before = text.slice(0, last.start).trimEnd();
    const named =
        before.endsWith(':') && !inObject
            ? nameBefore(before.length - 1)
            : last;
    return named && { ...named, operatorStart };
}

/** Reads the text of `source` in `span`, which does not parse. */
function readBrokenText(
    source: string,
    { end, start }: SourceSpan,
): BrokenText {
    const text = source.slice(0, end);
    const open: string[] = [];
    const bindings: WrittenBinding[] = [];
    let i = start;
    while (i < end) {
        const char = text[i];
        const closer = CLOSERS.get(char);
        const inTemplate = open.at(-1) === '`';
        const textAfter = inTemplate ? null : textEnd(text, i);
        if (inTemplate) {
            if (char === '\\') {
                i++;
            } else if (char === '`') {
                open.pop();
            } else if (char === '$' && text[i + 1] === '{') {
                open.push('}');
                i++;
            }
        } else if (text.startsWith('/*', i) && !text.includes('*/', i + 2)) {
            open.push('*/');
            break;
        } else if (textAfter !== null) {
            i = textAfter;
            continue;
        } else if (char === '`') {
            open.push('`');
        } else if (closer) {
            open.push(closer);
        } else if (char === ')' || char === ']' || char === '}') {
            const match = open.lastIndexOf(char);
            if (match > open.lastIndexOf('`')) {
                open.length = match;
            }
        } else if (/^:=(?![=>])/.test(text.slice(i, i + 3))) {
            const binding = writtenBinding(text, i, open.at(-1) === '}');
            if (binding && binding.start >= start) {
                bindings.push(binding);
            }
            i += BINDING_OPERATOR.length - 1;
        }
        i++;
    }
    return { bindings, closers: open.reverse().join(''), end, start };
}

/** Declares the `:=` names in text that does not parse, each name once. */
export class BrokenNames {
    private readonly declared = new Set<string>();

    constructor(
        private readonly emitter: SpanEmitter,
        private readonly scopes: ScopeIndex,
        private readonly sl2 = false,
    ) {}

    /** Declares the names in `start` to `end` of `broken`, and returns the text. */
    declare(broken: SourceSpan, start: number, end: number): BrokenText {
        const text = readBrokenText(this.emitter.source, { end, start });
        if (this.sl2) {
            return text;
        }
        for (const binding of text.bindings) {
            if (!this.isDeclared(binding.name, broken)) {
                this.declared.add(binding.name);
                this.emitter.writeSynthetic('let ');
                this.emitter.writeVerbatim(
                    binding.start,
                    binding.end,
                    LET_DECL_FEATURES,
                );
                this.emitter.writeSynthetic('; ');
            }
        }
        return text;
    }

    private isDeclared(name: string, { end, start }: SourceSpan): boolean {
        const binding = this.scopes.root.bindings.get(name);
        const isOfThisText =
            binding?.kind === 'inline' &&
            start <= binding.node.start &&
            binding.node.start < end;
        return (
            this.declared.has(name) || (binding !== undefined && !isOfThisText)
        );
    }
}

/**
 * Writes `text`, closed off by `after`, with `:=` as plain assignment. The
 * closers go after its last comment and blank space, where more of it may be
 * typed.
 */
export function writeBrokenText(
    emitter: SpanEmitter,
    text: BrokenText,
    after: string,
): void {
    let cursor = text.start;
    for (const { operatorStart } of text.bindings) {
        emitter.writeVerbatim(cursor, operatorStart);
        emitter.writeSynthetic('=');
        cursor = operatorStart + BINDING_OPERATOR.length;
    }
    emitter.writeVerbatim(cursor, text.end);
    // A new line ends a string or comment that is still open.
    const lineBreak = /[\n\r]$/.test(emitter.code) ? '' : '\n';
    emitter.writeSynthetic(`${lineBreak}${text.closers}${after}`);
}
