import { LooseParser } from 'acorn-loose';
import type { Comment, Program } from './ast';

/**
 * Length-preserving pre-pass used only when falling back to `acorn-loose`,
 * preserving exact UTF-16 offsets across `:=` and `$'...'`.
 */
export function neutralizeShorelineForLoose(source: string): string {
    let out = '';
    let i = 0;
    const len = source.length;
    while (i < len) {
        const ch = source[i];
        if (ch === '/' && source[i + 1] === '/') {
            const nl = source.indexOf('\n', i + 2);
            const end = nl === -1 ? len : nl;
            out += source.slice(i, end);
            i = end;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            const end = close === -1 ? len : close + 2;
            out += source.slice(i, end);
            i = end;
            continue;
        }
        if (ch === "'" || ch === '"') {
            const prevDollar =
                out.length > 0 &&
                out[out.length - 1] === '$' &&
                (out.length === 1 || !/[$\w]/.test(out[out.length - 2]));
            const q = ch;
            let j = i + 1;
            while (j < len && source[j] !== q && source[j] !== '\n') {
                if (source[j] === '\\') {
                    j += 2;
                } else {
                    j++;
                }
            }
            if (j < len && source[j] === q) {
                if (prevDollar) {
                    const inner = source.slice(i + 1, j).replace(/`/g, ' ');
                    out += `\`${inner}\``;
                } else {
                    out += source.slice(i, j + 1);
                }
                i = j + 1;
                continue;
            }
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (ch === '`') {
            let j = i + 1;
            let depth = 0;
            while (j < len) {
                if (source[j] === '\\') {
                    j += 2;
                    continue;
                }
                if (source[j] === '`' && depth === 0) {
                    j++;
                    break;
                }
                if (source[j] === '$' && source[j + 1] === '{') {
                    depth++;
                    j += 2;
                    continue;
                }
                if (source[j] === '}' && depth > 0) {
                    depth--;
                }
                j++;
            }
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (
            ch === ':' &&
            source[i + 1] === '=' &&
            source[i + 2] !== '=' &&
            source[i + 2] !== '>'
        ) {
            out += ' =';
            i += 2;
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

export function parseLooseFallback(source: string): {
    program: Program;
    comments: Comment[];
} {
    const comments: Comment[] = [];
    const neutralized = neutralizeShorelineForLoose(source);
    const program = LooseParser.parse(neutralized, {
        allowImportExportEverywhere: true,
        allowReturnOutsideFunction: false,
        ecmaVersion: 'latest',
        locations: true,
        onComment: (block, text, start, endPos, startLoc, endLoc) => {
            comments.push({
                end: endPos,
                loc:
                    startLoc && endLoc
                        ? { end: endLoc, start: startLoc }
                        : undefined,
                range: [start, endPos],
                start,
                type: block ? 'Block' : 'Line',
                value: text,
            });
        },
        ranges: true,
        sourceType: 'script',
    }) as unknown as Program;
    program.comments = comments;
    return { comments, program };
}
