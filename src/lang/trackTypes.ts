import {
    isIdentifier,
    isValueBindingReference,
    type Identifier,
    type ShorelineNode,
    type ValueBindingReference,
} from './ast';
import {
    dotMember,
    isFunction,
    resultsOf,
    returnedValues,
    unwrapExpression,
} from './nodeQueries';
import type { Binding, ScopeIndex } from './scope';
import { SL_TAP_TYPES } from './spanEmitter';

type Mixer = 'bus' | 'group';

/** The globals that make a bus or a group. */
const MIXERS: ReadonlyMap<string, Mixer> = new Map([
    ['$bus', 'bus'],
    ['$group', 'group'],
]);

/**
 * Reads, from how a value is written, whether it is a bus or a group: a call
 * of `$bus` or `$group`, its `.track(…)`, or a const, `:=` name or function
 * of the patch that gives one. It never reads a type, and a track's name is
 * never a bus or a group, so it never reaches another track's value.
 */
class MixerReader {
    /** The names being read, so a name that holds itself ends the search. */
    private readonly reading = new Set<Binding>();

    constructor(private readonly scopes: ScopeIndex) {}

    /** The mixer `node` gives however it ends, or null if not always one. */
    mixerOf(node: ShorelineNode): Mixer | null {
        return sameMixer(
            resultsOf(node).map((result) => this.resultMixer(result)),
        );
    }

    private resultMixer(written: ShorelineNode): Mixer | null {
        const node = unwrapExpression(written);
        if (isIdentifier(node) || isValueBindingReference(node)) {
            return this.read(node, (held) =>
                isFunction(held) ? null : this.mixerOf(held),
            );
        }
        if (node.type !== 'CallExpression') {
            return null;
        }
        const { callee } = node;
        if (isIdentifier(callee)) {
            return this.scopes.resolve(callee)
                ? this.read(callee, (called) =>
                      isFunction(called) ? this.returnedMixer(called) : null,
                  )
                : (MIXERS.get(callee.name) ?? null);
        }
        if (isValueBindingReference(callee)) {
            return this.read(callee, (called) =>
                isFunction(called) ? this.returnedMixer(called) : null,
            );
        }
        const member = dotMember(callee);
        return member?.name === 'track' ? this.mixerOf(member.object) : null;
    }

    private returnedMixer(
        fn: Parameters<typeof returnedValues>[0],
    ): Mixer | null {
        return sameMixer(
            returnedValues(fn).map((value) => this.mixerOf(value)),
        );
    }

    /** `read` of what the name `id` always holds, one name at a time. */
    private read(
        id: Identifier | ValueBindingReference,
        read: (held: ShorelineNode) => Mixer | null,
    ): Mixer | null {
        const binding = this.scopes.resolve(id);
        const held = binding && this.heldBy(binding);
        if (!binding || !held || this.reading.has(binding)) {
            return null;
        }
        this.reading.add(binding);
        try {
            return read(unwrapExpression(held));
        } finally {
            this.reading.delete(binding);
        }
    }

    /** What a name always holds: a const's or `:=`'s value, or a function. */
    private heldBy(binding: Binding): ShorelineNode | null {
        if (binding.kind !== 'function') {
            return binding.kind === 'track' ? null : binding.init;
        }
        const [declared, ...more] = this.scopes.declarationsOf(binding);
        const node = declared && !more.length && this.scopes.parentOf(declared);
        return node && isFunction(node) ? node : null;
    }
}

/** The mixer each of `mixers` is, when they are all the same one. */
function sameMixer(mixers: readonly (Mixer | null)[]): Mixer | null {
    const [first] = mixers;
    return first && mixers.every((mixer) => mixer === first) ? first : null;
}

/**
 * Whether the track whose value is `value` is a bus or a group track: its
 * value gives a bus, or a group, however it ends.
 */
export function trackMixerOf(
    value: ShorelineNode,
    scopes: ScopeIndex,
): Mixer | null {
    return new MixerReader(scopes).mixerOf(value);
}

/**
 * The type of the name of a track whose value is `value`. It is read from how
 * the value is written, never from its type, so tracks can read each other
 * freely.
 */
export function trackTypeOf(value: ShorelineNode, scopes: ScopeIndex): string {
    return SL_TAP_TYPES[trackMixerOf(value, scopes) ?? 'track'];
}

/** What a track whose value may be a bus or a group, unseen, says. */
export function unwrittenMixerMessage(kind: Mixer): string {
    return `This track's value can be a ${kind}, but the patch can't tell from how it is written. Give the track $${kind}(…) itself, or a const or function that always gives one.`;
}
