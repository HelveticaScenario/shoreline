import { SpanMapFeature } from 'typescript-7/ast';
import { isIdentifierStart } from 'typescript-7/ast/scanner';
import type { SourceSpan } from './ast';
import { textEnd } from './brokenLines';
import { isBindingColon } from './colonPlugin';
import { NAME_PART } from './nodeQueries';
import type { ScopeIndex } from './scope';
import {
    LET_DECL_FEATURES,
    valueBindingVarName,
    type SpanEmitter,
} from './spanEmitter';
import { valueBindingNameError } from './trackLabels';

/** A `name := value` in text that does not parse. */
interface WrittenBinding extends SourceSpan {
    name: string;
    operatorStart: number;
}

interface BrokenRewrite extends SourceSpan {
    kind: 'assign' | 'valueBindingDecl' | 'valueBindingRef';
    name?: string;
}

/** Text that does not parse, as far as its brackets and quotes tell. */
interface BrokenText extends SourceSpan {
    /** Closes what it leaves open. */
    closers: string;
    bindings: WrittenBinding[];
    rewrites: BrokenRewrite[];
}

const BINDING_OPERATOR = ':=';

const CLOSERS: ReadonlyMap<string, string> = new Map([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
]);

const NAME_AT_END = new RegExp(`[\\p{ID_Start}$_]${NAME_PART}*$`, 'u');
const TILDE_IDENT_RE = new RegExp(`${NAME_PART}+`, 'uy');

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
    sl2: boolean,
): BrokenText {
    const text = source.slice(0, end);
    const open: string[] = [];
    const bindings: WrittenBinding[] = [];
    const rewrites: BrokenRewrite[] = [];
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
        } else if (sl2 && char === '~' && i + 1 < end) {
            const afterTilde = i + 1;
            const cp = text.codePointAt(afterTilde)!;
            if (isIdentifierStart(cp)) {
                TILDE_IDENT_RE.lastIndex = afterTilde;
                const match = TILDE_IDENT_RE.exec(text);
                if (
                    match &&
                    text[afterTilde + match[0].length] !== '\\' &&
                    valueBindingNameError(match[0]) === null
                ) {
                    const name = match[0];
                    const nameEnd = afterTilde + name.length;
                    const lineStart = text.lastIndexOf('\n', i - 1) + 1;
                    const atLineStart = !/\S/.test(text.slice(lineStart, i));
                    let colonPos = nameEnd;
                    while (
                        colonPos < end &&
                        (text[colonPos] === ' ' || text[colonPos] === '\t')
                    ) {
                        colonPos++;
                    }
                    if (
                        open.length === 0 &&
                        atLineStart &&
                        text[colonPos] === ':' &&
                        !isBindingColon(text, colonPos + 1)
                    ) {
                        rewrites.push({
                            end: colonPos + 1,
                            kind: 'valueBindingDecl',
                            name,
                            start: i,
                        });
                        i = colonPos + 1;
                        continue;
                    }
                    rewrites.push({
                        end: nameEnd,
                        kind: 'valueBindingRef',
                        name,
                        start: i,
                    });
                    i = nameEnd;
                    continue;
                }
            }
        } else if (/^:=(?![=>])/.test(text.slice(i, i + 3))) {
            const binding = writtenBinding(text, i, open.at(-1) === '}');
            if (binding && binding.start >= start) {
                bindings.push(binding);
                rewrites.push({
                    end: i + BINDING_OPERATOR.length,
                    kind: 'assign',
                    start: i,
                });
            }
            i += BINDING_OPERATOR.length - 1;
        }
        i++;
    }
    return { bindings, closers: open.reverse().join(''), end, rewrites, start };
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
        const text = readBrokenText(
            this.emitter.source,
            { end, start },
            this.sl2,
        );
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
 * Writes `text`, closed off by `after`, with `:=` as plain assignment (and
 * `.sl2` `~name:` / `~name` lowered). The closers go after its last comment
 * and blank space, where more of it may be typed.
 */
export function writeBrokenText(
    emitter: SpanEmitter,
    text: BrokenText,
    after: string,
): void {
    let cursor = text.start;
    for (const rewrite of text.rewrites) {
        emitter.writeVerbatim(cursor, rewrite.start);
        if (rewrite.kind === 'assign') {
            emitter.writeSynthetic('=');
        } else if (rewrite.kind === 'valueBindingDecl') {
            const labelEnd = rewrite.start + 1 + rewrite.name!.length;
            emitter.writeSynthetic('const ');
            emitter.writeAtom(
                valueBindingVarName(rewrite.name!),
                rewrite.start,
                labelEnd,
                SpanMapFeature.All,
            );
            emitter.writeSynthetic(' =');
        } else {
            emitter.writeAtom(
                valueBindingVarName(rewrite.name!),
                rewrite.start,
                rewrite.end,
                SpanMapFeature.All,
            );
        }
        cursor = rewrite.end;
    }
    emitter.writeVerbatim(cursor, text.end);
    // A new line ends a string or comment that is still open.
    const lineBreak = /[\n\r]$/.test(emitter.code) ? '' : '\n';
    emitter.writeSynthetic(`${lineBreak}${text.closers}${after}`);
}
