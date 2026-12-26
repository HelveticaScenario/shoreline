import type { QueuedTrigger } from '@modular/core';
import * as fc from 'fast-check';
import { expect } from 'vitest';
import {
    ADDABLE_MODS,
    CONST_POOL,
    HOST,
    PARAM_POOL,
    PEERS,
    PREFIXES,
    brokenBy,
    commitRun,
    dirtyUnits,
    hasPendingAdd,
    hasPendingRemove,
    holding,
    isReordered,
    settleFixedTrack,
    unitValue,
    locate,
    touch,
    touchByControl,
    unitKey,
    type Model,
    type TrackModel,
} from './facetFuzzModel';
import type { SessionSim } from './sessionSim';

const TRIGGERS: QueuedTrigger[] = ['Immediate', 'NextBar', 'NextBeat'];

/**
 * One peer action. Indices pick among the choices the model offers at that
 * step (modulo their count), so every shrunk sequence still runs; an action
 * with nothing to pick is skipped.
 */
export type Op =
    | {
          k: 'value';
          peer: number;
          pick: number;
          val: number;
          how: 'edits' | 'retypes' | 'turns';
      }
    | { k: 'state'; peer: number; track: number; solo: boolean; ui: boolean }
    | {
          k: 'add';
          peer: number;
          track: number;
          mod: number;
          pos: number;
          val: number;
      }
    | { k: 'remove'; peer: number; track: number; pick: number }
    | { k: 'reorder'; peer: number; track: number; pick: number }
    | {
          k: 'break';
          peer: number;
          track: number;
          pick: number;
          unclosed: boolean;
      }
    | { k: 'fix'; peer: number; pick: number; val: number }
    | { k: 'undo'; peer: number }
    | { k: 'disconnect'; peer: number }
    | { k: 'reconnect'; pick: number }
    | { k: 'commit'; peer: number; trigger: number };

const n = fc.nat({ max: 15 });
const peer = fc.nat({ max: PEERS.length - 1 });

export const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
    {
        arbitrary: fc.record({
            how: fc.constantFrom(
                'edits' as const,
                'retypes' as const,
                'turns' as const,
            ),
            k: fc.constant('value' as const),
            peer,
            pick: n,
            val: n,
        }),
        weight: 6,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('state' as const),
            peer,
            solo: fc.boolean(),
            track: n,
            ui: fc.boolean(),
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('add' as const),
            mod: n,
            peer,
            pos: n,
            track: n,
            val: n,
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('remove' as const),
            peer,
            pick: n,
            track: n,
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('reorder' as const),
            peer,
            pick: n,
            track: n,
        }),
        weight: 1,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('break' as const),
            peer,
            pick: n,
            track: n,
            unclosed: fc.boolean(),
        }),
        weight: 1,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('fix' as const),
            peer,
            pick: n,
            val: n,
        }),
        weight: 2,
    },
    {
        arbitrary: fc.record({ k: fc.constant('undo' as const), peer }),
        weight: 2,
    },
    {
        arbitrary: fc.record({ k: fc.constant('disconnect' as const), peer }),
        weight: 1,
    },
    {
        arbitrary: fc.record({ k: fc.constant('reconnect' as const), pick: n }),
        weight: 1,
    },
    {
        arbitrary: fc.record({
            k: fc.constant('commit' as const),
            peer,
            trigger: fc.nat({ max: 2 }),
        }),
        weight: 4,
    },
);

type UndoEntry =
    | {
          kind: 'value';
          key: string;
          version: number;
          restore: () => void;
          /** Who held it before, and what of it played. */
          before: ReturnType<typeof holding>;
      }
    | { kind: 'opaque' };

/** Drives a `SessionSim` and its model in lockstep. */
export class FuzzDriver {
    private readonly undoStacks = new Map<string, UndoEntry[]>(
        PEERS.map((p) => [p, []]),
    );
    readonly trace: string[] = [];

    constructor(
        readonly sim: SessionSim,
        readonly model: Model,
    ) {}

    /** The host never leaves, so someone is always connected. */
    private peerAt(i: number): string {
        const connected = PEERS.filter((p) => this.model.connected.has(p));
        return connected[i % connected.length];
    }

    private rejoinOneOf(pick: number): string | null {
        const gone = PEERS.filter((p) => !this.model.connected.has(p));
        return gone.length === 0
            ? null
            : this.reconnect(gone[pick % gone.length]);
    }

    reconnect(p: string): string {
        this.sim.reconnect(p);
        this.model.connected.add(p);
        this.undoStacks.set(p, []);
        return `${p} reconnects`;
    }

    private edit(peerId: string, start: number, del: number, text: string) {
        this.sim.editAt(peerId, start, del, text);
    }

    private endLocalOp(peerId: string, entry: UndoEntry) {
        this.sim.peer(peerId).undo.stopCapturing();
        this.undoStacks.get(peerId)!.push(entry);
    }

    /**
     * Whether `key` may change: nothing in a broken track does but its
     * fix, as a run rewinds that track to before the break and its claims
     * only settle once it parses.
     */
    private editable(key: string): boolean {
        const t = this.model.tracks.find((x) => x.broken);
        return !t || !key.startsWith(`${t.spec.name}:`);
    }

    private track(i: number): TrackModel {
        return this.model.tracks[i % this.model.tracks.length];
    }

    /** Applies `op`, returning a description, or `null` when it is skipped. */
    async apply(op: Op): Promise<string | null> {
        const desc =
            op.k === 'reconnect'
                ? this.rejoinOneOf(op.pick)
                : await this.applyAs(op, this.peerAt(op.peer));
        if (desc !== null) {
            this.trace.push(desc);
        }
        return desc;
    }

    private async applyAs(
        op: Exclude<Op, { k: 'reconnect' }>,
        p: string,
    ): Promise<string | null> {
        const m = this.model;
        switch (op.k) {
            case 'value':
                return this.valueEdit(op, p);
            case 'state': {
                const t = this.track(op.track);
                if (t.broken) {
                    return null;
                }
                const idx = PREFIXES.indexOf(
                    t.prefix.live as (typeof PREFIXES)[number],
                );
                const next = PREFIXES[op.solo ? idx ^ 2 : idx ^ 1];
                const key = `${t.spec.name}:prefix`;
                const [start, len] = locate(m, key);
                const before = t.prefix.live;
                if (before === '') {
                    t.bareBy = null;
                }
                if (op.ui) {
                    this.sim.hostControlEdit(p, start, start + len, next);
                    touchByControl(m, unitKey.state(t), p, () => {
                        t.prefix.live = next;
                    });
                } else {
                    const was = holding(m, unitKey.state(t));
                    this.edit(p, start, len, next);
                    t.prefix.live = next;
                    // Whoever types what plays is done with the edit.
                    const isPlayed = next === t.prefix.committed;
                    if (before === '' && !isPlayed && was.holder !== p) {
                        t.bareBy = was.holder;
                    }
                    // Deleting what was added to an edit gives it back.
                    const isBack = next === '' && t.prefix.committed !== '';
                    touch(m, unitKey.state(t), (isBack && t.bareBy) || p);
                    this.pushValueUndo(p, unitKey.state(t), was, () => {
                        t.prefix.live = before;
                    });
                }
                return `${p} ${op.ui ? 'mixer' : 'types'} ${t.spec.name} prefix '${before}' -> '${next}'`;
            }
            case 'add': {
                const t = this.track(op.track);
                if (t.broken || isReordered(t) || hasPendingRemove(t)) {
                    return null;
                }
                const free = ADDABLE_MODS.filter((x) => !t.mods.has(x));
                if (free.length === 0) {
                    return null;
                }
                const name = free[op.mod % free.length];
                const pos = op.pos % (t.liveOrder.length + 1);
                const at = t.liveOrder[pos];
                const [start] = locate(
                    m,
                    at ? `${t.spec.name}:m:${at}:open` : `${t.spec.name}:end`,
                );
                const val = PARAM_POOL[op.val % PARAM_POOL.length];
                this.edit(p, start, 0, `.${name}(${val})`);
                t.mods.set(name, { committed: null, fixed: false, live: val });
                t.liveOrder.splice(pos, 0, name);
                touch(m, unitKey.mod(t, name), p);
                this.endLocalOp(p, { kind: 'opaque' });
                return `${p} adds .${name}(${val}) to ${t.spec.name} at ${pos}`;
            }
            case 'remove': {
                const t = this.track(op.track);
                if (t.broken || isReordered(t) || hasPendingAdd(t)) {
                    return null;
                }
                const choices = t.liveOrder.filter(
                    (x) => !t.mods.get(x)!.fixed,
                );
                if (choices.length === 0) {
                    return null;
                }
                const name = choices[op.pick % choices.length];
                const [start] = locate(m, `${t.spec.name}:m:${name}:open`);
                const [closeAt, closeLen] = locate(
                    m,
                    `${t.spec.name}:m:${name}:close`,
                );
                this.edit(p, start, closeAt + closeLen - start, '');
                t.mods.get(name)!.live = null;
                t.liveOrder = t.liveOrder.filter((x) => x !== name);
                if (t.mods.get(name)!.committed === null) {
                    t.mods.delete(name);
                }
                touch(m, unitKey.mod(t, name), p);
                this.endLocalOp(p, { kind: 'opaque' });
                return `${p} removes .${name} from ${t.spec.name}`;
            }
            case 'reorder': {
                const t = this.track(op.track);
                if (
                    t.broken ||
                    isReordered(t) ||
                    hasPendingAdd(t) ||
                    hasPendingRemove(t) ||
                    t.liveOrder.length < 2
                ) {
                    return null;
                }
                const i = op.pick % (t.liveOrder.length - 1);
                const a = t.liveOrder[i];
                const b = t.liveOrder[i + 1];
                const [start] = locate(m, `${t.spec.name}:m:${a}:open`);
                const [closeAt, closeLen] = locate(
                    m,
                    `${t.spec.name}:m:${b}:close`,
                );
                const text = (x: string) => `.${x}(${t.mods.get(x)!.live})`;
                this.edit(
                    p,
                    start,
                    closeAt + closeLen - start,
                    text(b) + text(a),
                );
                t.liveOrder.splice(i, 2, b, a);
                t.swapped = [a, b];
                // Both modules are retyped, so neither earlier edit can be undone.
                for (const x of [a, b]) {
                    const key = unitKey.mod(t, x);
                    m.versions.set(key, (m.versions.get(key) ?? 0) + 1);
                }
                touch(m, unitKey.order(t), p);
                this.endLocalOp(p, { kind: 'opaque' });
                return `${p} swaps .${a} and .${b} in ${t.spec.name}`;
            }
            case 'break': {
                const t = this.track(op.track);
                // One track breaks at a time: the parser recovers two
                // consecutive broken statements as one broken stretch.
                if (m.tracks.some((x) => x.broken) || isReordered(t)) {
                    return null;
                }
                const choices = t.liveOrder.filter(
                    (x) => !t.mods.get(x)!.fixed,
                );
                if (choices.length === 0) {
                    return null;
                }
                const name = choices[op.pick % choices.length];
                const live = t.mods.get(name)!.live!;
                const [start] = locate(m, `${t.spec.name}:m:${name}:val`);
                if (op.unclosed) {
                    this.edit(p, start, live.length + 1, '');
                } else {
                    this.edit(p, start + live.length, 0, ' +');
                }
                t.broken = {
                    before: new Map(
                        dirtyUnits(m)
                            .filter((u) => u.track === t)
                            // Whoever fixes what one performer typed and broke
                            // takes it over, as does whoever types some of a
                            // module that never played again.
                            .filter(
                                ({ key }) =>
                                    key !== unitKey.mod(t, name) ||
                                    (m.owners.get(key) !== p &&
                                        (t.mods.get(name)!.committed !== null ||
                                            !op.unclosed)),
                            )
                            .map((u) => [
                                u.key,
                                {
                                    isDeleted:
                                        op.unclosed &&
                                        u.key === unitKey.mod(t, name),
                                    isTaken:
                                        u.key === unitKey.mod(t, name) &&
                                        t.mods.get(name)!.committed === null,
                                    owner: m.owners.get(u.key)!,
                                    value: unitValue(t, u.key),
                                },
                            ]),
                    ),
                    breaker: p,
                    mod: name,
                    style: op.unclosed ? 'unclosed' : 'dangling',
                };
                touch(m, unitKey.mod(t, name), p);
                this.endLocalOp(p, { kind: 'opaque' });
                return `${p} breaks .${name} in ${t.spec.name} (${t.broken.style})`;
            }
            case 'fix': {
                const brokenTracks = m.tracks.filter((x) => x.broken);
                if (brokenTracks.length === 0) {
                    return null;
                }
                const t = brokenTracks[op.pick % brokenTracks.length];
                return this.fix(t, p, PARAM_POOL[op.val % PARAM_POOL.length]);
            }
            case 'undo':
                return this.undo(p);
            case 'disconnect': {
                if (p === HOST) {
                    return null;
                }
                this.sim.disconnect(p);
                m.connected.delete(p);
                return `${p} disconnects`;
            }
            case 'commit':
                return this.commit(p, TRIGGERS[op.trigger % TRIGGERS.length]);
        }
    }

    async commit(
        p: string,
        trigger: QueuedTrigger = 'Immediate',
    ): Promise<string> {
        const ownError = brokenBy(this.model, p);
        if (ownError) {
            await expect(this.sim.run(p, trigger)).rejects.toThrow(
                /not finished/,
            );
            return `${p} commits (${trigger}), refused by its own syntax error`;
        }
        await this.sim.run(p, trigger);
        commitRun(this.model, p);
        return `${p} commits (${trigger})`;
    }

    fix(t: TrackModel, p: string, val: string): string {
        const broken = t.broken!;
        const mod = t.mods.get(broken.mod)!;
        const [start] = locate(
            this.model,
            `${t.spec.name}:m:${broken.mod}:val`,
        );
        if (broken.style === 'unclosed') {
            this.edit(p, start, 0, `${val})`);
        } else if (mod.live === val) {
            this.edit(p, start + val.length, 2, '');
        } else {
            this.edit(p, start, mod.live!.length + 2, val);
        }
        const key = unitKey.mod(t, broken.mod);
        mod.live = val;
        touch(this.model, key, p);
        settleFixedTrack(this.model, t);
        this.endLocalOp(p, { kind: 'opaque' });
        return `${p} fixes .${broken.mod}(${val}) in ${t.spec.name}`;
    }

    private valueEdit(
        op: Extract<Op, { k: 'value' }>,
        p: string,
    ): string | null {
        const m = this.model;
        type Target = {
            seg: string;
            key: string;
            pool: string[];
            get: () => string;
            set: (v: string) => void;
        };
        const targets: Target[] = [
            {
                get: () => m.constVal.live,
                key: unitKey.const,
                pool: CONST_POOL,
                seg: 'const:val',
                set: (v) => {
                    m.constVal.live = v;
                },
            },
        ];
        for (const t of m.tracks) {
            targets.push({
                get: () => t.src.live,
                key: unitKey.src(t),
                pool: t.spec.srcPool,
                seg: `${t.spec.name}:src`,
                set: (v) => {
                    t.src.live = v;
                },
            });
            for (const name of t.liveOrder) {
                const mod = t.mods.get(name)!;
                if (mod.fixed || t.broken?.mod === name) {
                    continue;
                }
                targets.push({
                    get: () => mod.live!,
                    key: unitKey.mod(t, name),
                    pool: PARAM_POOL,
                    seg: `${t.spec.name}:m:${name}:val`,
                    set: (v) => {
                        mod.live = v;
                    },
                });
            }
        }
        const editable = targets.filter((x) => this.editable(x.key));
        if (editable.length === 0) {
            return null;
        }
        const target = editable[op.pick % editable.length];
        const before = target.get();
        const options = target.pool.filter((v) => v !== before);
        const next = options[op.val % options.length];
        const [start, len] = locate(m, target.seg);
        const did = `${p} ${op.how} ${target.seg} ${before} -> ${next}`;
        if (op.how === 'turns') {
            this.sim.hostControlEdit(p, start, start + len, next);
            touchByControl(m, target.key, p, () => target.set(next));
            return did;
        }
        const was = holding(m, target.key);
        if (op.how === 'retypes') {
            this.edit(p, start, len, '');
            this.edit(p, start, 0, next);
        } else {
            this.edit(p, start, len, next);
        }
        target.set(next);
        touch(m, target.key, p);
        this.pushValueUndo(p, target.key, was, () => target.set(before));
        return did;
    }

    private pushValueUndo(
        p: string,
        key: string,
        before: ReturnType<typeof holding>,
        restore: () => void,
    ) {
        this.endLocalOp(p, {
            before,
            key,
            kind: 'value',
            restore,
            version: this.model.versions.get(key)!,
        });
    }

    private undo(p: string): string | null {
        const stack = this.undoStacks.get(p)!;
        const top = stack[stack.length - 1];
        if (!top || top.kind !== 'value') {
            return null;
        }
        if (this.model.versions.get(top.key) !== top.version) {
            return null;
        }
        const t = this.model.tracks.find((x) =>
            top.key.startsWith(`${x.spec.name}:`),
        );
        if (
            t &&
            (isReordered(t) ||
                (t.broken && top.key === unitKey.mod(t, t.broken.mod)))
        ) {
            return null;
        }
        if (!this.editable(top.key)) {
            return null;
        }
        stack.pop();
        this.sim.peer(p).undo.undo();
        this.sim.peer(p).undo.stopCapturing();
        top.restore();
        touch(this.model, top.key, p);
        const { holder, played } = top.before;
        if (holder && holding(this.model, top.key).played === played) {
            this.model.owners.set(top.key, holder);
        }
        return `${p} undoes ${top.key}`;
    }
}
