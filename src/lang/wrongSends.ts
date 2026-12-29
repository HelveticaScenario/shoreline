import {
    isIdentifier,
    outerRange,
    type Program,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { isGlobal, rootOf } from './effects/values';
import { propertyName } from './nodeQueries';
import type { ScopeIndex } from './scope';
import { entriesOf, sendEntries } from './sends';
import { containsSpan, isSameSpan } from './spans';
import { nodesAt } from './walk';

/** What a track's name is; `unknown` for a value of any type. */
export type TrackKind = 'group' | 'bus' | 'track' | 'video' | 'unknown';

/** Where a type error is in a `sends` option. */
interface SendsPlace {
    /** The option's value. */
    value: ShorelineNode;
    /** The part of the value the error is on; null if on the option's name. */
    part: ShorelineNode | null;
}

/** A part of a `sends` option that is wrong as a bus, or as a level. */
interface WrongSend extends SourceSpan {
    isLevel: boolean;
}

/** What to blame for an error, and whether it is all of a `sends` option. */
interface Blame extends WrongSend {
    isVague: boolean;
}

type ValueKind = 'bus' | 'track' | 'other' | 'unknown';

/** The place `span` is at, if that is a `sends` option or an entry of one. */
export function sendsPlaceAt(
    program: Program,
    span: SourceSpan,
): SendsPlace | null {
    const path = nodesAt(program, span.start);
    const at = path.findLastIndex((node) => propertyName(node) === 'sends');
    const option = path[at];
    if (option?.type !== 'Property') {
        return null;
    }
    const { key, value } = option;
    if (isSameSpan(key, span)) {
        return { part: null, value };
    }
    const inside = path.slice(at + 1);
    const part = inside.find(
        (node) => isSameSpan(node, span) || isSameSpan(outerRange(node), span),
    );
    return part &&
        inside.slice(0, inside.indexOf(part)).every((node) => entriesOf(node))
        ? { part, value }
        : null;
}

/** Tells what is wrong with a `sends` option from what its parts name. */
export class SendsReader {
    constructor(
        private readonly scopes: ScopeIndex,
        private readonly kinds: ReadonlyMap<string, TrackKind>,
    ) {}

    /**
     * What to blame for an error at `place`: every wrong part of its option,
     * or none for the place itself. tsc reports a wrong send on the option's
     * name or on a correct entry, and only the first of several.
     */
    blame({ part, value }: SendsPlace): Blame[] {
        const wrong = this.wrongParts(value);
        const isInPart = wrong.some(
            (span) => part === null || containsSpan(part, span),
        );
        if (
            !isInPart &&
            (part === null || (!entriesOf(part) && !this.isBus(part)))
        ) {
            return [];
        }
        return wrong.length > 0
            ? wrong.map((span) => ({ ...span, isVague: false }))
            : [
                  {
                      end: value.end,
                      isLevel: false,
                      isVague: true,
                      start: value.start,
                  },
              ];
    }

    /**
     * Whether tsc, which found no signal at `place`, looked for the wrong
     * thing: a bus's name is right in a pair, and wrong as its level.
     */
    isMistaken({ part, value }: SendsPlace): boolean {
        return (
            this.wrongParts(value).length > 0 ||
            (entriesOf(value) ?? []).some(
                (entry) => part !== null && entriesOf(entry)?.[0] === part,
            )
        );
    }

    private isBus(node: ShorelineNode): boolean {
        return this.kindOf(node) === 'bus';
    }

    private wrongParts(value: ShorelineNode): WrongSend[] {
        return sendEntries(value, (node) => this.isBus(node)).flatMap(
            ({ node, pair }) =>
                pair ? this.wrongInPair(pair, node) : this.wrongBus(node),
        );
    }

    private wrongInPair(
        pair: ShorelineNode[],
        node: ShorelineNode,
    ): WrongSend[] {
        if (pair.some(({ type }) => type === 'SpreadElement')) {
            return [];
        }
        if (pair.length !== 2) {
            return [{ end: node.end, isLevel: false, start: node.start }];
        }
        const [bus, level] = pair;
        const isWrongLevel = ['bus', 'track'].includes(this.kindOf(level));
        return [
            ...this.wrongBus(bus),
            ...(isWrongLevel
                ? [{ end: level.end, isLevel: true, start: level.start }]
                : []),
        ];
    }

    private wrongBus(node: ShorelineNode): WrongSend[] {
        return ['other', 'track'].includes(this.kindOf(node))
            ? [{ end: node.end, isLevel: false, start: node.start }]
            : [];
    }

    /** What `node` is the name of, followed through constants. */
    private kindOf(
        node: ShorelineNode,
        followed: ReadonlySet<ShorelineNode> = new Set(),
    ): ValueKind {
        if (node.type === 'Literal') {
            return 'other';
        }
        if (!isIdentifier(node)) {
            return this.isModuleCall(node) ? 'other' : 'unknown';
        }
        const binding = this.scopes.resolve(node);
        if (binding?.kind === 'track') {
            const kind = this.kinds.get(node.name) ?? 'unknown';
            return kind === 'group'
                ? 'track'
                : kind === 'video'
                  ? 'other'
                  : kind;
        }
        const isFollowed =
            binding?.kind === 'const' &&
            binding.init !== null &&
            !binding.node.typeAnnotation &&
            !followed.has(binding.node);
        return isFollowed
            ? this.kindOf(binding.init!, new Set([...followed, binding.node]))
            : 'unknown';
    }

    /** Whether `node` is a call such as `$saw(1).amp(2)`. */
    private isModuleCall(node: ShorelineNode): boolean {
        const root = rootOf(node, this.scopes);
        return (
            node.type === 'CallExpression' &&
            isGlobal(root, this.scopes) &&
            root.name.startsWith('$')
        );
    }
}
