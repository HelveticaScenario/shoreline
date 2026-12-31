/**
 * Kits: patterns of named hits, each symbol playing a lane of its own.
 *
 * `.kit(symbols)` resolves every word of the pattern's value sources to the
 * `{ Kit: lane }` atom of its symbol, by its text, so the engine never sees a
 * symbol. Structure and number arguments (`.struct`, `.fast` factors) stay
 * as they are. `kit.k.bd` is a kit of its own, of that one symbol's hits.
 */

import type { SourceSpan } from '@shoreline/lang';
import type { AtomValue, MiniAST, ParsedPattern } from './ast';
import { MiniParseError } from './parser';
import type { KitPattern, PatternPayload } from './index';

/** The kit `.kit()` plays when given no symbols; `DEFAULT_KIT` in the pattern crate lists the same hits. */
export const DEFAULT_KIT = ['bd', 'sd', 'ch', 'oh', 'cp', 'rs', 'lt', 'ht'];

/** The most symbols a kit holds. */
const MAX_KIT_SYMBOLS = 16;

const SYMBOL = /^[a-zA-Z][a-zA-Z0-9]*$/;

/** `symbols` checked as a kit: words, unique, at least one. */
export function kitSymbolsArg(symbols: unknown): string[] {
    if (
        !Array.isArray(symbols) ||
        !symbols.every((s): s is string => typeof s === 'string')
    ) {
        throw new MiniParseError(
            "kit() expects an array of symbols, like ['bd', 'sd']",
        );
    }
    if (symbols.length === 0 || symbols.length > MAX_KIT_SYMBOLS) {
        throw new MiniParseError(
            `a kit holds 1 to ${MAX_KIT_SYMBOLS} symbols, got ${symbols.length}`,
        );
    }
    for (const [i, symbol] of symbols.entries()) {
        if (!SYMBOL.test(symbol)) {
            throw new MiniParseError(
                `kit symbol '${symbol}' must be a letter then letters and digits`,
            );
        }
        if (symbols.indexOf(symbol) !== i) {
            throw new MiniParseError(`kit symbol '${symbol}' is given twice`);
        }
    }
    return [...symbols];
}

/** A kit's `.k`: what `read` gives for each symbol's lane, by name, read once. */
export function kitLanes(
    symbols: readonly string[],
    read: (lane: number) => unknown,
): object {
    const lanes = {};
    const made: unknown[] = [];
    symbols.forEach((symbol, lane) => {
        Object.defineProperty(lanes, symbol, {
            enumerable: true,
            get: () => (made[lane] ??= read(lane)),
        });
    });
    return Object.freeze(lanes);
}

/**
 * Give `root`, the `$cycle` playing a kit, its `.k`: each symbol's lane by
 * name, so `seq.k.sd` is `seq[1]` with every output. Its lanes are made on
 * first read.
 */
export function attachKitLanes(root: object, symbols: readonly string[]): void {
    Object.defineProperty(root, 'k', {
        value: kitLanes(
            symbols,
            (lane) => (root as Record<number, unknown>)[lane],
        ),
    });
}

/**
 * Give `copy`, a root with the lanes of `root`, a `.k` of its own if `root`
 * has one, so a lane read by name belongs to the copy.
 */
export function carryKitLanes(copy: object, root: object): void {
    const { k } = root as { k?: object };
    if (k) {
        attachKitLanes(copy, Object.keys(k));
    }
}

/** The symbols of the kit `pattern` plays; none unless it is a kit. */
export function kitSymbols(
    pattern: PatternPayload,
): readonly string[] | undefined {
    switch (pattern.__kind) {
        case 'KitPattern':
            return pattern.symbols;
        case 'FastPattern':
        case 'SlowPattern':
        case 'StructPattern':
        case 'BeatPattern':
            return kitSymbols(pattern.pattern);
        case 'ArrangePattern':
            return kitSymbols(pattern.sections[0].pattern);
        default:
            return undefined;
    }
}

/** `pattern` with every word of its value sources resolved in `symbols`. */
export function resolveKit(
    pattern: PatternPayload,
    symbols: readonly string[],
): PatternPayload {
    return mapSources(pattern, {
        kit: () => {
            throw new MiniParseError('this pattern is already a kit');
        },
        parsed: (parsed) => ({
            ...parsed,
            ast: mapAtoms(parsed.ast, (node, span) => ({
                Pure: {
                    node: {
                        Kit: laneOf(
                            node,
                            parsed.source.slice(span.start, span.end),
                            symbols,
                        ),
                    },
                    span,
                },
            })),
        }),
    });
}

/**
 * The hits of one lane of the kit `pattern`, as a kit of that symbol alone.
 * The other hits are rests, so every hit keeps its time and its chance.
 */
export function kitLane(pattern: PatternPayload, lane: number): PatternPayload {
    return mapSources(pattern, {
        kit: (kit) => ({
            ...kit,
            pattern: kitLane(kit.pattern, lane),
            symbols: [kit.symbols[lane]],
        }),
        parsed: (parsed) => ({
            ...parsed,
            ast: mapAtoms(parsed.ast, (node, span) =>
                typeof node === 'object' && 'Kit' in node && node.Kit === lane
                    ? { Pure: { node: { Kit: 0 }, span } }
                    : { Rest: span },
            ),
        }),
    });
}

/**
 * `pattern` with `parsed` applied to its value sources, and `kit` to a kit
 * found on the way to them.
 */
function mapSources(
    pattern: PatternPayload,
    map: {
        parsed: (pattern: ParsedPattern) => ParsedPattern;
        kit: (pattern: KitPattern) => PatternPayload;
    },
): PatternPayload {
    switch (pattern.__kind) {
        case 'ParsedPattern':
            return map.parsed(pattern);
        case 'KitPattern':
            return map.kit(pattern);
        case 'FastPattern':
        case 'SlowPattern':
        case 'StructPattern':
        case 'BeatPattern':
            return { ...pattern, pattern: mapSources(pattern.pattern, map) };
        case 'ArrangePattern':
            return {
                ...pattern,
                sections: pattern.sections.map((section) => ({
                    ...section,
                    pattern: mapSources(section.pattern, map),
                })),
            };
        case 'GlidePattern':
        case 'ScalePattern':
        case 'TransPattern':
        case 'ShiftPattern':
            throw new MiniParseError(
                'a kit has no pitch: call .kit before .glide, .scale, .trans or .shift, or not at all',
            );
    }
}

/**
 * `ast` with each value atom replaced by what `map` gives for it. A number
 * leaf is a modifier argument (`*2`, `(3,8)`) and stays.
 */
function mapAtoms<T>(
    ast: T,
    map: (node: Exclude<AtomValue, number>, span: SourceSpan) => MiniAST,
): T {
    if (Array.isArray(ast)) {
        return ast.map((child: unknown) => mapAtoms(child, map)) as T;
    }
    if (typeof ast !== 'object' || ast === null) {
        return ast;
    }
    if ('Pure' in ast) {
        const { node, span } = (
            ast as { Pure: { node: AtomValue; span: SourceSpan } }
        ).Pure;
        return typeof node === 'number' ? ast : (map(node, span) as T);
    }
    return Object.fromEntries(
        Object.entries(ast).map(([key, child]) => [key, mapAtoms(child, map)]),
    ) as T;
}

/** The lane of the atom `node`, written `text`, in the kit `symbols`. */
function laneOf(
    node: Exclude<AtomValue, number>,
    text: string,
    symbols: readonly string[],
): number {
    const isWord =
        node === 'Truthy' ||
        (typeof node === 'object' && ('Word' in node || 'Note' in node));
    if (!isWord) {
        throw new MiniParseError(
            `a kit plays its symbols (${symbols.join(' ')}), not \`${text}\``,
        );
    }
    const lane = symbols.indexOf(text);
    if (lane < 0) {
        throw new MiniParseError(
            `\`${text}\` isn't in the kit: ${symbols.join(' ')}`,
        );
    }
    return lane;
}
