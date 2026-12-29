import {
    isIdentifier,
    isInlineBindingExpression,
    isTrackStatement,
    type FunctionNode,
    type Identifier,
    type ShorelineNode,
} from './ast';
import { callArguments } from './astLiterals';
import { madeBy, MAKERS, PICTURE_TYPES } from './dslKinds';
import { HeldValues } from './heldValues';
import {
    anyOf,
    kindGivenBy,
    memberKinds,
    PICTURE_GROUP,
    pictureOrSound,
    SOUND,
    UNTOLD,
    VIDEO,
    type Kinds,
    type TrackValueKind,
} from './kindSets';
import {
    branchesOf,
    declaredTypes,
    dotMember,
    returnedValues,
    unwrapAssertions,
    VALUE_WRAPPERS,
    writtenType,
    type DotMember,
} from './nodeQueries';
import { oncePer } from './oncePer';
import type { Binding, ScopeIndex } from './scope';
import { containsSpan } from './spans';
import { MISSING_MEMBERS } from './videoErrors';
import { isPictureName, pictureMethod } from './videoNames';

/** The members of a picture that are pictures. */
export const CHANNELS: ReadonlySet<string> = new Set(['r', 'g', 'b', 'a']);

/** What the parameters of a function are given where it is read. */
interface Frame {
    fn: FunctionNode;
    params: ReadonlyMap<Binding, Kinds>;
    /** The frame of the function around it. */
    outer: Frame | null;
    /** Tells the frames of one function apart. */
    key: string;
}

/** A step that turns the kinds of `of` into the kinds of what it is part of. */
interface Link {
    of: ShorelineNode;
    kindsFrom: (kinds: Kinds) => Kinds;
}

/** What is known of a value in one frame. */
interface Known {
    kinds: Kinds;
    /** The last pass that read it. */
    pass: number;
    isOpen: boolean;
    /** Something read it while it was open, and has to read it again. */
    isAwaited: boolean;
    /** It is the value of a track. */
    isTrack: boolean;
}

/** The frame of the innermost function around `node`, of `frame` and outwards. */
function frameAround(node: ShorelineNode, frame: Frame | null): Frame | null {
    let around = frame;
    while (around && (around.fn === node || !containsSpan(around.fn, node))) {
        around = around.outer;
    }
    return around;
}

/**
 * Reads, from how a value is written, whether it is a bus, a group or a
 * picture. It follows the patch's consts, `:=` names, functions and the names
 * of its tracks, and never asks for a type. The name of a picture's track is a
 * picture, and so is that of a group of pictures. The name of a bus or a group
 * is its sound.
 *
 * A function can call itself, and a track can read itself. The inner use starts
 * with no kinds, and the whole is read again until the inner use has the kinds
 * that the value turns out to have. What still has none then only leads back to
 * itself: a method that no sound's name has, or a picture given to one of its
 * methods, makes it a picture, and a track without one cannot be told. All tracks
 * are read together, and take each of these steps together, so what a track is
 * never depends on which one is asked about first.
 */
class KindReader {
    /** What each value asked about, and each track's, turned out to be. */
    private readonly settled = new Map<ShorelineNode, Kinds>();
    private readonly known = new Map<ShorelineNode, Map<string, Known>>();
    /** What the current pass has read. */
    private read: Known[] = [];
    private pass = 0;
    private isStale = false;
    /** Whether what has no kinds yet is known to lead only to itself. */
    private isEnding = false;
    private readonly patchTypes: ReadonlySet<string>;
    private readonly values: HeldValues;

    constructor(private readonly scopes: ScopeIndex) {
        this.patchTypes = new Set(
            declaredTypes(scopes.root.node).map(({ name }) => name),
        );
        this.values = new HeldValues(scopes);
    }

    /** All that `value`, which is in no function, can be. */
    kindsOf(value: ShorelineNode): Kinds {
        if (!this.settled.has(value)) {
            const { node } = this.scopes.root;
            const tracks =
                node.type === 'Program'
                    ? node.body.filter(isTrackStatement)
                    : [];
            this.settle(new Set([...tracks.map(({ body }) => body), value]));
        }
        return this.settled.get(value)!;
    }

    /** Reads `values` until nothing adds a kind to any of them. */
    private settle(values: ReadonlySet<ShorelineNode>): void {
        this.isEnding = false;
        do {
            this.pass += 1;
            this.isStale = false;
            this.read = [];
            values.forEach((value) => {
                this.settled.set(value, this.heldKinds(value, null));
            });
        } while (this.isStale || this.endLoops());
    }

    /**
     * Takes the next step to settle what leads only to itself, once nothing else
     * adds a kind; false when there is none left to take.
     */
    private endLoops(): boolean {
        const loops = this.read.filter(({ kinds }) => kinds === 0);
        if (!this.isEnding) {
            this.isEnding = loops.length > 0;
            return this.isEnding;
        }
        const tracks = loops.filter(({ isTrack }) => isTrack);
        tracks.forEach((known) => {
            known.kinds = UNTOLD;
        });
        return tracks.length > 0;
    }

    /** Reads the value at `node` once in a pass for each `frame`. */
    private once(
        node: ShorelineNode,
        frame: Frame | null,
        read: () => Kinds,
    ): Kinds {
        const inFrames = this.known.get(node) ?? new Map<string, Known>();
        this.known.set(node, inFrames);
        const key = frame?.key ?? '';
        const known = inFrames.get(key) ?? {
            isAwaited: false,
            isOpen: false,
            isTrack: isTrackStatement(this.scopes.parentOf(node)),
            kinds: 0,
            pass: 0,
        };
        inFrames.set(key, known);
        if (known.pass === this.pass) {
            known.isAwaited ||= known.isOpen;
            return known.kinds;
        }
        known.pass = this.pass;
        known.isOpen = true;
        known.isAwaited = false;
        this.read.push(known);
        const kinds = known.kinds | read();
        known.isOpen = false;
        this.isStale ||= known.isAwaited && kinds !== known.kinds;
        known.kinds = kinds;
        return kinds;
    }

    /** What `node`, a chain of any length, can be in `frame`. */
    private kindsIn(node: ShorelineNode, frame: Frame | null): Kinds {
        const links: Link[] = [];
        let start = node;
        let link = this.linkOf(start, frame);
        while (link) {
            links.push(link);
            start = link.of;
            link = this.linkOf(start, frame);
        }
        return links.reduceRight(
            (kinds, { kindsFrom }) => kindsFrom(kinds),
            this.startKinds(start, frame),
        );
    }

    /** The last link of the chain that `node` is, or null at its start. */
    private linkOf(node: ShorelineNode, frame: Frame | null): Link | null {
        if (isInlineBindingExpression(node)) {
            const type = writtenType(node.typeAnnotation);
            return {
                kindsFrom: (kinds) => this.typedKinds(kinds, type),
                of: node.right,
            };
        }
        if (
            (VALUE_WRAPPERS.has(node.type) ||
                node.type === 'ChainExpression') &&
            'expression' in node
        ) {
            const type = 'typeAnnotation' in node ? node.typeAnnotation : null;
            return {
                kindsFrom: (kinds) => this.typedKinds(kinds, type),
                of: node.expression as ShorelineNode,
            };
        }
        const isCall = node.type === 'CallExpression';
        const member = dotMember(isCall ? unwrapAssertions(node.callee) : node);
        if (
            !member ||
            this.isVideoNamespace(member.object) ||
            this.values.ownsMembers(member.object)
        ) {
            return null;
        }
        const { name, object } = member;
        return {
            kindsFrom: (kinds) => {
                if (kinds === PICTURE_GROUP) {
                    // It has only `.track()`. After a mistake it is still a
                    // group, so that the tracks in it have no errors of their own.
                    return kinds;
                }
                if (isCall) {
                    return this.methodKinds(member, kinds, node, frame);
                }
                return CHANNELS.has(name)
                    ? pictureOrSound(kinds)
                    : memberKinds(kinds, name);
            },
            of: object,
        };
    }

    /** What a call of `method` on a value of the kinds `on` gives. */
    private methodKinds(
        { name, object }: DotMember,
        on: Kinds,
        call: ShorelineNode,
        frame: Frame | null,
    ): Kinds {
        const args = callArguments(call);
        switch (name) {
            case 'track':
                return on;
            case 'toCV':
                return SOUND;
            case 'pipe':
                // With a list, it gives a list.
                return args.length === 1
                    ? this.givenBy(args[0], () => [on], frame)
                    : UNTOLD;
            case 'reduce':
                return args.length === 2
                    ? this.givenBy(
                          args[0],
                          () => [this.kindsIn(args[1], frame)],
                          frame,
                      )
                    : UNTOLD;
        }
        const whose = pictureMethod(name);
        if (whose === null) {
            return memberKinds(on, name);
        }
        if (this.values.declaresMethod(name)) {
            // On a value that cannot be told, the patch's own can be the one called.
            return pictureOrSound(on);
        }
        if (whose === 'picture') {
            return this.values.isLibrary(object) ? SOUND : VIDEO;
        }
        const isUntold = (on & UNTOLD) !== 0;
        if (!isUntold && !(this.isEnding && on === 0)) {
            return pictureOrSound(on);
        }
        if (on === 0 && isPictureName(name)) {
            return VIDEO;
        }
        // Only what the method is given can tell what it is called on.
        const given = args.map((arg) => this.kindsIn(arg, frame));
        const isGivenPicture = given.some((kinds) => kinds & VIDEO);
        const canBeOther = isUntold && given.every((kinds) => kinds & ~VIDEO);
        return (
            (pictureOrSound(on) & ~UNTOLD) |
            (isGivenPicture ? VIDEO : 0) |
            (canBeOther ? UNTOLD : 0)
        );
    }

    private startKinds(node: ShorelineNode, frame: Frame | null): Kinds {
        const branches = branchesOf(node);
        if (branches) {
            return anyOf(branches.map((branch) => this.kindsIn(branch, frame)));
        }
        if (isIdentifier(node)) {
            return this.namedKinds(node, frame);
        }
        if (node.type === 'CallExpression') {
            const args = callArguments(node);
            const spread = args.findIndex(
                ({ type }) => type === 'SpreadElement',
            );
            const placed = spread === -1 ? args : args.slice(0, spread);
            return this.givenBy(
                node.callee,
                () => placed.map((arg) => this.kindsIn(arg, frame)),
                frame,
            );
        }
        if (node.type === 'TaggedTemplateExpression') {
            return this.globalKinds(node.tag);
        }
        const member = dotMember(node);
        return member?.name === 'time' && this.isVideoNamespace(member.object)
            ? VIDEO
            : UNTOLD;
    }

    /** What `node`, or a call of it, gives when it can only be a global. */
    private globalKinds(node: ShorelineNode): Kinds {
        const name = this.values.globalAt(node);
        if (name !== null && MISSING_MEMBERS.global.has(name)) {
            // A picture in all its uses, so that they are no more errors.
            return VIDEO;
        }
        return name?.startsWith('$') ? SOUND : UNTOLD;
    }

    private isVideoNamespace(node: ShorelineNode): boolean {
        return this.values.globalAt(node) === '$v';
    }

    private namedKinds(id: Identifier, frame: Frame | null): Kinds {
        const binding = this.scopes.resolve(id);
        if (!binding) {
            // The start of a picture's `$v.osc(1)` is no sound yet.
            return ['$', '$v'].includes(id.name)
                ? UNTOLD
                : this.globalKinds(id);
        }
        const track = this.scopes.parentOf(binding.node);
        if (isTrackStatement(track)) {
            return pictureOrSound(this.heldKinds(track.body, null));
        }
        let at = frame;
        while (at && !at.params.has(binding)) {
            at = at.outer;
        }
        return this.typedKinds(
            at?.params.get(binding) ??
                (binding.init ? this.heldKinds(binding.init, frame) : UNTOLD),
            writtenType(binding.node.typeAnnotation),
        );
    }

    private heldKinds(value: ShorelineNode, frame: Frame | null): Kinds {
        const around = frameAround(value, frame);
        return this.once(value, around, () => this.kindsIn(value, around));
    }

    /** What a call of `callee` gives for arguments of the kinds `readArgs` gives. */
    private givenBy(
        callee: ShorelineNode,
        readArgs: () => readonly Kinds[],
        frame: Frame | null,
    ): Kinds {
        const fn = this.values.functionAt(callee);
        if (fn) {
            const inside = this.frameOf(fn, readArgs(), frame);
            return this.once(fn, inside, () =>
                this.typedKinds(
                    anyOf(
                        returnedValues(fn).map((value) =>
                            this.kindsIn(value, inside),
                        ),
                    ),
                    writtenType(fn.returnType),
                ),
            );
        }
        const member = dotMember(unwrapAssertions(callee));
        if (member) {
            return this.isVideoNamespace(member.object)
                ? madeBy(member.name)
                : this.globalKinds(member.object);
        }
        return (
            MAKERS.get(this.values.globalAt(callee) ?? '') ??
            this.globalKinds(this.values.valueOf(callee))
        );
    }

    /** The frame of `fn`, called in `frame` with arguments of `kinds`. */
    private frameOf(
        fn: FunctionNode,
        kinds: readonly Kinds[],
        frame: Frame | null,
    ): Frame {
        const outer = frameAround(fn, frame);
        const params = new Map<Binding, Kinds>();
        fn.params.forEach((param, i) => {
            const isOptional = param.type === 'AssignmentPattern';
            const name = isOptional ? param.left : param;
            const binding = isIdentifier(name) && this.scopes.resolve(name);
            if (binding) {
                const fallback = isOptional && i >= kinds.length;
                params.set(
                    binding,
                    fallback
                        ? this.kindsIn(param.right, outer)
                        : (kinds[i] ?? UNTOLD),
                );
            }
        });
        const given = [...params.values()].join();
        const key = `${outer?.key ?? ''}/${fn.start}:${given}`;
        return { fn, key, outer, params };
    }

    /** `kinds`, or what the value's written `type` says where it is a picture's. */
    private typedKinds(kinds: Kinds, type: ShorelineNode | null): Kinds {
        const name =
            type?.type === 'TSTypeReference' && isIdentifier(type.typeName)
                ? type.typeName.name
                : '';
        const typed = this.patchTypes.has(name)
            ? undefined
            : PICTURE_TYPES.get(name);
        const isToldAlready =
            typed === (VIDEO | PICTURE_GROUP) &&
            (kinds === VIDEO ||
                kinds === PICTURE_GROUP ||
                // It can still turn out to be one of them.
                (kinds === 0 && !this.isEnding));
        return isToldAlready ? kinds : (typed ?? kinds);
    }
}

const kindReader = oncePer((scopes: ScopeIndex) => new KindReader(scopes));

/**
 * What the track whose value is `value` is: the kind its value has however it
 * ends. Null is a sound, or a value that the patch does not tell the kind of
 * where it is written.
 */
export function trackKindOf(
    value: ShorelineNode,
    scopes: ScopeIndex,
): TrackValueKind | null {
    return kindGivenBy(kindReader(scopes).kindsOf(value));
}

/** Whether a track whose value is `value` is a picture, or can turn out to be one. */
export function canBePicture(
    value: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return (
        (kindReader(scopes).kindsOf(value) &
            (VIDEO | PICTURE_GROUP | UNTOLD)) !==
        0
    );
}

/** Whether a track whose value is `value` is a group of pictures. */
export function isPictureGroup(
    value: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return kindReader(scopes).kindsOf(value) === PICTURE_GROUP;
}

/**
 * Whether a track whose value is `value` is a group of pictures, or can turn out
 * to be one.
 */
export function canBePictureGroup(
    value: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return (kindReader(scopes).kindsOf(value) & (PICTURE_GROUP | UNTOLD)) !== 0;
}
