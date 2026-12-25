import { facetCovers } from '@shoreline/lang';

/**
 * The reference model the multi-peer facet fuzz checks the host against: a
 * patch of one shared const and a few tracks, each held as committed and live
 * values per editable unit, with the peer that owns each dirty unit.
 */

export const PEERS = ['host', 'g1', 'g2'] as const;
export const HOST = PEERS[0];

const MOD_PARAM: Record<string, string> = {
    amp: 'factor',
    fold: 'amount',
    hpf: 'cutoff',
    lpf: 'cutoff',
    reverb: 'amount',
};
export const ADDABLE_MODS = ['hpf', 'reverb', 'amp', 'fold'] as const;
export const CONST_POOL = ['800', '1200', '400', '2000'];
export const PARAM_POOL = ['1', '2', '3', '4.5', '0.25', '300'];
/** Track prefixes for (mute, solo). */
export const PREFIXES = ['', '_', 's_', 's__'] as const;

interface TrackSpec {
    name: string;
    call: string;
    srcParam: string;
    srcPool: string[];
    usesConst: boolean;
    mods: Array<[name: string, value: string]>;
}

const TRACK_SPECS: TrackSpec[] = [
    {
        call: '$saw',
        mods: [
            ['lpf', 'cutoff'],
            ['reverb', '2'],
        ],
        name: 'bass',
        srcParam: 'saw.freq',
        srcPool: ["'c2'", "'d2'", "'g1'"],
        usesConst: true,
    },
    {
        call: '$sine',
        mods: [
            ['hpf', '300'],
            ['lpf', 'cutoff'],
        ],
        name: 'lead',
        srcParam: 'sine.freq',
        srcPool: ["'e4'", "'g4'", "'c5'"],
        usesConst: true,
    },
    {
        call: '$tr808.kick',
        mods: [['amp', '4']],
        name: 'kick',
        srcParam: 'tr808.kick.trigger',
        srcPool: ['$`x ~ x ~`', '$`x x ~ x`', '$`x ~ ~ x`', '$`[x x] ~`'],
        usesConst: false,
    },
];

export interface Pair<T> {
    committed: T;
    live: T;
}

export interface ModModel {
    /** `null` when the module is absent from that side. */
    committed: string | null;
    live: string | null;
    /** Reads the shared const: never edited, removed or broken. */
    fixed: boolean;
}

export interface TrackModel {
    spec: TrackSpec;
    prefix: Pair<string>;
    src: Pair<string>;
    mods: Map<string, ModModel>;
    committedOrder: string[];
    liveOrder: string[];
    /** The modules last retyped in another order. */
    swapped: readonly string[];
    /** Units, in the order of the chain, whose edits are one edit. */
    groups: readonly (readonly string[])[];
    broken: {
        mod: string;
        style: 'unclosed' | 'dangling';
        /** The peer whose edit broke the track. */
        breaker: string;
        /** Dirty units when the track broke, with their values and owners. */
        before: Map<
            string,
            {
                value: string | null;
                owner: string;
                /** Whether the break deleted it, until it is typed back. */
                isDeleted: boolean;
            }
        >;
    } | null;
}

export interface Model {
    constVal: Pair<string>;
    tracks: TrackModel[];
    /** The last editor of each dirty unit, who may have left. */
    owners: Map<string, string>;
    connected: Set<string>;
    /** Bumped on every live change of a unit, so an undo only reverts its own edit. */
    versions: Map<string, number>;
}

export function createModel(): Model {
    return {
        connected: new Set(PEERS),
        constVal: { committed: CONST_POOL[0], live: CONST_POOL[0] },
        owners: new Map(),
        tracks: TRACK_SPECS.map((spec) => ({
            broken: null,
            committedOrder: spec.mods.map(([n]) => n),
            groups: [],
            liveOrder: spec.mods.map(([n]) => n),
            mods: new Map(
                spec.mods.map(([n, v]) => [
                    n,
                    { committed: v, fixed: v === 'cutoff', live: v },
                ]),
            ),
            prefix: { committed: '', live: '' },
            spec,
            src: { committed: spec.srcPool[0], live: spec.srcPool[0] },
            swapped: [],
        })),
        versions: new Map(),
    };
}

export const unitKey = {
    body: (t: TrackModel) => `${t.spec.name}:body`,
    const: 'const',
    mod: (t: TrackModel, name: string) => `${t.spec.name}:mod:${name}`,
    src: (t: TrackModel) => `${t.spec.name}:src`,
    state: (t: TrackModel) => `${t.spec.name}:state`,
};

/** The track's modules kept on both sides sit in a different order. */
export function isReordered(t: TrackModel): boolean {
    const common = (order: string[]) =>
        order.filter((n) => {
            const m = t.mods.get(n)!;
            return m.committed !== null && m.live !== null;
        });
    return common(t.committedOrder).join(',') !== common(t.liveOrder).join(',');
}

export function hasPendingAdd(t: TrackModel): boolean {
    return [...t.mods.values()].some(
        (m) => m.committed === null && m.live !== null,
    );
}

export function hasPendingRemove(t: TrackModel): boolean {
    return [...t.mods.values()].some(
        (m) => m.committed !== null && m.live === null,
    );
}

export interface DirtyUnit {
    key: string;
    facetId: string;
    track: TrackModel | null;
}

/** Every unit whose live value differs from its committed one. */
export function dirtyUnits(model: Model): DirtyUnit[] {
    const out: DirtyUnit[] = [];
    if (model.constVal.committed !== model.constVal.live) {
        out.push({ facetId: 'const:cutoff::body', key: 'const', track: null });
    }
    for (const t of model.tracks) {
        const slot = `track:${t.spec.name}`;
        if (t.prefix.committed !== t.prefix.live) {
            out.push({
                facetId: `${slot}::state`,
                key: unitKey.state(t),
                track: t,
            });
        }
        if (isReordered(t)) {
            out.push({
                facetId: `${slot}::body`,
                key: unitKey.body(t),
                track: t,
            });
        }
        if (t.src.committed !== t.src.live) {
            out.push({
                facetId: `${slot}::${t.spec.srcParam}`,
                key: unitKey.src(t),
                track: t,
            });
        }
        for (const [name, m] of t.mods) {
            if (m.committed === m.live) {
                continue;
            }
            const both = m.committed !== null && m.live !== null;
            out.push({
                facetId: both
                    ? `${slot}::${name}.${MOD_PARAM[name]}`
                    : `${slot}::${name}`,
                key: unitKey.mod(t, name),
                track: t,
            });
        }
    }
    return out;
}

/**
 * Where the host's claims disagree with the model: each dirty unit outside a
 * broken track must sit under a claim of its owner (the most specific claim
 * covering it), whether or not that owner is still there, and every claim
 * must cover a dirty unit. The one claim on a reordered chain is of someone who
 * edited something in it.
 */
export function ownershipProblems(
    model: Model,
    claims: Record<string, string>,
): string[] {
    const broken = brokenTrackNames(model);
    const inBroken = (id: string) =>
        broken.has(id.split('::')[0].slice('track:'.length));
    const dirty = dirtyUnits(model).filter((u) => !inBroken(u.facetId));
    const problems: string[] = [];
    for (const u of dirty) {
        const isInReordered =
            u.track && isReordered(u.track) && u.key !== unitKey.state(u.track);
        if (isInReordered) {
            const owner = claims[`track:${u.track!.spec.name}::body`];
            const prefix = `${u.track!.spec.name}:`;
            const owners = dirty
                .filter(({ key }) => key.startsWith(prefix))
                .map(({ key }) => model.owners.get(key));
            if (!owners.includes(owner)) {
                problems.push(`${u.facetId} is owned by ${owner}`);
            }
            continue;
        }
        const expected = model.owners.get(u.key) ?? null;
        const claimId = coveringClaim(claims, u.facetId);
        const actual = claimId === null ? null : claims[claimId];
        if (actual !== expected) {
            problems.push(
                `${u.facetId} is owned by ${actual ?? 'nobody'}${claimId ? ` (${claimId})` : ''}, expected ${expected ?? 'nobody'}`,
            );
        }
    }
    for (const claimId of Object.keys(claims)) {
        if (
            !inBroken(claimId) &&
            !dirty.some((u) => facetCovers(claimId, u.facetId))
        ) {
            problems.push(`${claimId} claims no dirty facet`);
        }
    }
    return problems;
}

/** The most specific claim covering `facetId`, if any. */
export function coveringClaim(
    claims: Record<string, string>,
    facetId: string,
): string | null {
    const covering = Object.keys(claims).filter((c) => facetCovers(c, facetId));
    covering.sort((a, b) => b.length - a.length);
    return covering[0] ?? null;
}

/** The value of a track unit, as it is or as it plays. */
export function unitValue(
    t: TrackModel,
    key: string,
    side: 'committed' | 'live' = 'live',
): string | null {
    if (key === unitKey.state(t)) {
        return t.prefix[side];
    }
    if (key === unitKey.src(t)) {
        return t.src[side];
    }
    const name = key.slice(`${t.spec.name}:mod:`.length);
    return t.mods.get(name)?.[side] ?? null;
}

/** What of a unit plays, and who holds an edit of its own to it. */
export function holding(model: Model, key: string) {
    const unit = dirtyUnits(model).find((each) => each.key === key);
    const t = model.tracks.find((each) => key.startsWith(`${each.spec.name}:`));
    return {
        holder:
            unit && !(t && isReordered(t) && key !== unitKey.state(t))
                ? (model.owners.get(key) ?? null)
                : null,
        played: t ? unitValue(t, key, 'committed') : model.constVal.committed,
    };
}

/**
 * Settles ownership once a broken track parses again: a unit left as it was
 * when the track broke keeps its owner from then; the rest, and one typed
 * again, go to whoever edited them last.
 */
export function settleFixedTrack(model: Model, t: TrackModel): void {
    const { before } = t.broken!;
    t.broken = null;
    for (const u of dirtyUnits(model)) {
        const then = before.get(u.key);
        if (
            u.track === t &&
            then &&
            !then.isDeleted &&
            then.value === unitValue(t, u.key)
        ) {
            model.owners.set(u.key, then.owner);
        }
    }
}

/** The track whose syntax error `peer`'s own edit made, if any. */
export function brokenBy(model: Model, peer: string): TrackModel | null {
    return model.tracks.find((t) => t.broken?.breaker === peer) ?? null;
}

/**
 * Shows the live model as another peer's run sees it: the broken track as it
 * was before it broke. Returns the function that puts the break back.
 */
function enterView(model: Model): () => void {
    const t = model.tracks.find((x) => x.broken);
    if (!t) {
        return () => {};
    }
    const broken = t.broken;
    t.broken = null;
    return () => {
        t.broken = broken;
    };
}

export function brokenTrackNames(model: Model): Set<string> {
    return new Set(
        model.tracks.filter((t) => t.broken).map((t) => t.spec.name),
    );
}

/** Records `peer` as the editor of a unit, and of all it is one edit with. */
export function touch(model: Model, key: string, peer: string): void {
    model.versions.set(key, (model.versions.get(key) ?? 0) + 1);
    model.owners.set(key, peer);
    for (const t of model.tracks) {
        takeOver(model, t, key, peer);
        regroup(model, t, peer);
    }
}

/**
 * Records that a control `peer` moved wrote a unit, which `write` does. It stays
 * with whoever holds it, and is an edit of `peer`'s only where nobody does.
 */
export function touchByControl(
    model: Model,
    key: string,
    peer: string,
    write: () => void,
): void {
    const isHeld =
        dirtyUnits(model).some((unit) => unit.key === key) ||
        model.tracks.some(
            (t) => isReordered(t) && groupsWith(t, [key]).length > 0,
        );
    write();
    if (isHeld) {
        model.versions.set(key, (model.versions.get(key) ?? 0) + 1);
    } else {
        touch(model, key, peer);
    }
}

const swappedKeys = (t: TrackModel) =>
    t.swapped.map((name) => unitKey.mod(t, name));

const chainKeys = (t: TrackModel) => [
    unitKey.src(t),
    ...t.liveOrder.map((name) => unitKey.mod(t, name)),
];

/** The parts of `t` that are one edit each and have any of `keys` in them. */
function groupsWith(t: TrackModel, keys: readonly string[]) {
    const chain = chainKeys(t);
    return t.groups.filter((group) => {
        const places = group.map((each) => chain.indexOf(each));
        return keys.some((each) => {
            const at = chain.indexOf(each);
            return Math.min(...places) <= at && at <= Math.max(...places);
        });
    });
}

/** An edit inside what is one edit takes over all of it. */
function takeOver(
    model: Model,
    t: TrackModel,
    key: string,
    peer: string,
): void {
    const chain = chainKeys(t);
    const edited = key === unitKey.body(t) ? swappedKeys(t) : [key];
    const taken = groupsWith(t, edited);
    const keys = [...edited, ...taken.flat()].filter((each) =>
        chain.includes(each),
    );
    for (const each of keys) {
        model.owners.set(each, peer);
    }
    if (keys.some((each) => swappedKeys(t).includes(each))) {
        model.owners.set(unitKey.body(t), peer);
    }
}

/**
 * Whoever reordered a chain changed all of it, up to what others have changed
 * in it: the units on either side of those are one edit each.
 */
function regroup(model: Model, t: TrackModel, peer: string): void {
    const isTheirs = (key: string) => model.owners.get(key) === peer;
    const groups = t.groups.filter(([first]) => !isTheirs(first));
    if (isReordered(t) && isTheirs(unitKey.body(t))) {
        const dirty = new Set([
            ...dirtyUnits(model).map(({ key }) => key),
            ...swappedKeys(t),
        ]);
        let run: string[] = [];
        for (const key of [...chainKeys(t), null]) {
            if (key !== null && (!dirty.has(key) || isTheirs(key))) {
                run.push(key);
                continue;
            }
            if (run.some((each) => dirty.has(each))) {
                groups.push(run);
                for (const each of run) {
                    model.owners.set(each, peer);
                }
            }
            run = [];
        }
    }
    t.groups = groups;
}

function commitTrackUnit(t: TrackModel, key: string): void {
    if (key === unitKey.state(t)) {
        t.prefix.committed = t.prefix.live;
        return;
    }
    if (key === unitKey.src(t)) {
        t.src.committed = t.src.live;
        return;
    }
    const isInLiveOrder = key === unitKey.body(t) || !isReordered(t);
    for (const [name, m] of t.mods) {
        if (key === unitKey.mod(t, name)) {
            m.committed = m.live;
        }
    }
    const keepsLive = isInLiveOrder && !hasPendingRemove(t);
    t.committedOrder = (keepsLive ? t.liveOrder : t.committedOrder).filter(
        (n) => t.mods.get(n)!.committed !== null,
    );
    for (const [name, m] of [...t.mods]) {
        if (m.committed === null && m.live === null) {
            t.mods.delete(name);
        }
    }
}

/**
 * Applies a run by `peer`, which never has a syntax error of its own: it
 * commits the units that peer owns, each at its value in the peer's view.
 */
export function commitRun(model: Model, peer: string): void {
    // A unit's claim is its owner's while the patch parses; a broken track's
    // claims stay as they were when it broke.
    const claimOwner = new Map<string, string | null>();
    for (const u of dirtyUnits(model)) {
        const before = u.track?.broken?.before;
        const then = before?.get(u.key);
        const owner = before
            ? !then?.isDeleted && then?.owner
            : model.owners.get(u.key);
        claimOwner.set(u.key, owner || null);
    }
    const leave = enterView(model);
    const selected = dirtyUnits(model).filter((u) => {
        const owner = claimOwner.get(u.key) ?? null;
        return owner === peer;
    });
    for (const u of selected) {
        if (u.track === null) {
            model.constVal.committed = model.constVal.live;
        } else {
            commitTrackUnit(u.track, u.key);
        }
    }
    leave();
}

export interface Segment {
    key: string;
    text: string;
}

function trackSegments(t: TrackModel, side: 'committed' | 'live'): Segment[] {
    const n = t.spec.name;
    const segs: Segment[] = [
        { key: `${n}:prefix`, text: t.prefix[side] },
        { key: `${n}:head`, text: `${n}: ${t.spec.call}(` },
        { key: `${n}:src`, text: t.src[side] },
        { key: `${n}:srcClose`, text: ')' },
    ];
    const order = side === 'live' ? t.liveOrder : t.committedOrder;
    for (const name of order) {
        const value = t.mods.get(name)![side]!;
        const broken = side === 'live' && t.broken?.mod === name;
        segs.push(
            { key: `${n}:m:${name}:open`, text: `.${name}(` },
            {
                key: `${n}:m:${name}:val`,
                text:
                    broken && t.broken!.style === 'unclosed'
                        ? ''
                        : broken
                          ? `${value} +`
                          : value,
            },
            {
                key: `${n}:m:${name}:close`,
                text: broken && t.broken!.style === 'unclosed' ? '' : ')',
            },
        );
    }
    segs.push({ key: `${n}:end`, text: '' });
    return segs;
}

export function segments(model: Model, side: 'committed' | 'live'): Segment[] {
    const segs: Segment[] = [
        { key: 'const:head', text: 'const cutoff = ' },
        { key: 'const:val', text: model.constVal[side] },
    ];
    for (const t of model.tracks) {
        segs.push({ key: 'nl', text: '\n' }, ...trackSegments(t, side));
    }
    return segs;
}

export function print(model: Model, side: 'committed' | 'live'): string {
    return segments(model, side)
        .map((s) => s.text)
        .join('');
}

/** Start offset and length of the segment `key` in the live text. */
export function locate(model: Model, key: string): [number, number] {
    let offset = 0;
    for (const s of segments(model, 'live')) {
        if (s.key === key) {
            return [offset, s.text.length];
        }
        offset += s.text.length;
    }
    throw new Error(`No segment ${key}`);
}
