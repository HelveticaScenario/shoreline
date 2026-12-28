import type { SourceSpan } from '../ast';
import { listParts, type Part, spanOf } from './listParts';

/** An entry of a list, or a method of a chain. */
export interface Entry extends SourceSpan {
    /** The name that it starts with: of a method, a module, an option or a const. */
    readonly name: SourceSpan | null;
    readonly isMethod: boolean;
}

const NAME = /^[$_a-z][\w$]*/i;
/** What the arguments of a method follow, and the name that is of, if any. */
const METHOD = /([\w$]*)((?:\.[$_a-z][\w$]*)+)$/i;

/** Every entry and method in a text, whether or not it parses. */
export function entriesIn(source: string): Entry[] {
    const { parts, pieces } = listParts(source);
    const found: Entry[] = [];
    const add = (part: Part, isEntry: boolean) => {
        const { end, start } = spanOf(pieces, part);
        if (isEntry) {
            const [name] = NAME.exec(source.slice(start, end)) ?? [];
            found.push({
                end,
                isMethod: false,
                name: name ? { end: start + name.length, start } : null,
                start,
            });
        }
        for (const list of part.lists) {
            const { end: last, start: first } = spanOf(pieces, list);
            const [, of, names] = METHOD.exec(source.slice(start, first)) ?? [];
            // What comes after the name of a module is part of that.
            if (list.kind === '(' && names && !of.startsWith('$')) {
                found.push({
                    end: last,
                    isMethod: true,
                    name: {
                        end: first,
                        start: first - names.length + 1,
                    },
                    start: first - names.length,
                });
            }
            list.parts.forEach((each) => add(each, true));
        }
    };
    parts.forEach((part) => add(part, false));
    return found;
}
