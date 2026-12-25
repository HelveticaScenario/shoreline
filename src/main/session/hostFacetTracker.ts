import type { ModuleSchema } from '@modular/core';
import {
    diffSlotFacets,
    type DirtySlotFacet,
    type FacetParamResolver,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { DocTextMutation } from './docTextMutation';
import { cachedFacetParamResolver } from './facetParamResolver';
import type { HostClaimStore } from './hostClaims';
import { EditLog } from './hostEditLog';
import { isSlotBroken, isSlotValid, parseTree } from './hostSlotTree';
import {
    deletionOf,
    editorOfFacet,
    facetState,
    NO_OWNERS,
    overlappingOwner,
    ownersOf,
    renumberedFacet,
    type BufferEdits,
    type EditContext,
    type PendingFacet,
    type PendingFacets,
    type PendingOwners,
} from './pendingFacets';
import { deleteMapKeysUnder, remapMapKeys } from './sessionPathMaps';

/**
 * Decides who owns each pending edit of the playing buffer: every slot and
 * facet that differs from what plays belongs to its last editor. An edit that
 * leaves a facet as it was leaves it with its owner. While a slot does not
 * parse its owners stay as they were, and once it does the edit log tells who
 * made what changed meanwhile.
 */
export class HostFacetTracker {
    private readonly buffers = new Map<string, BufferEdits>();

    private readonly paramResolver: () => FacetParamResolver | undefined;

    constructor(getSchemas?: () => readonly ModuleSchema[] | undefined) {
        this.paramResolver = cachedFacetParamResolver(getSchemas);
    }

    /** `text` of `path` parsed, reusing the last edit's tree. */
    treeOf(path: string, text: string): PatchDocumentTree {
        const buffer = this.buffers.get(path);
        return buffer?.log.text === text ? buffer.tree : parseTree(text);
    }

    /** Records an edit and updates `claims`; returns whether any changed. */
    handleMutation(
        { afterText, author, beforeText, delta, filePath }: DocTextMutation,
        committed: ReadonlyMap<string, string> | null,
        claims: HostClaimStore,
    ): boolean {
        if (!committed) {
            return false;
        }
        const buffer = this.bufferAt(filePath, beforeText);
        const before = buffer.tree;
        const after = parseTree(afterText);
        buffer.log.apply(delta, afterText, author);
        buffer.tree = after;

        const edit: EditContext = { author, before, buffer };
        let changed = false;
        for (const slot of after.slots) {
            if (!isSlotValid(slot)) {
                continue;
            }
            const committedText = committed.get(slot.id);
            const pending =
                committedText === undefined
                    ? this.pendingNewSlot(edit, slot)
                    : this.pendingFacets(edit, slot, committedText);
            buffer.pending.set(slot.id, pending);
            buffer.ranges.set(slot.id, buffer.log.rangeOf(slot.span));
            buffer.deletedBy.delete(slot.id);
            changed =
                claims.setSlot(filePath, slot.id, ownersOf(pending)) || changed;
        }
        for (const id of this.settledMissing(buffer, committed)) {
            if (!buffer.deletedBy.has(id)) {
                const range = buffer.ranges.get(id);
                const deleter = isSlotValid(before.byId.get(id))
                    ? author
                    : range && buffer.log.editorOfRange(range);
                buffer.deletedBy.set(
                    id,
                    deleter === undefined ? author : deleter,
                );
            }
            changed =
                claims.setSlot(
                    filePath,
                    id,
                    committed.has(id) ? deletionOf(buffer, id) : NO_OWNERS,
                ) || changed;
        }
        return changed;
    }

    /**
     * Judges every pending edit against a new committed baseline, keeping its
     * owner. Returns whether any claim changed.
     */
    onPlaybackCommitted(
        path: string,
        liveSource: string | null,
        committed: ReadonlyMap<string, string> | null,
        claims: HostClaimStore,
    ): boolean {
        if (!committed || liveSource === null) {
            this.buffers.delete(path);
            return claims.deletePath(path);
        }
        const buffer = this.bufferAt(path, liveSource);
        const { log, tree } = buffer;
        const clean: SourceSpan[] = [];
        const live = new Set<string>();
        let changed = false;
        for (const slot of tree.slots) {
            live.add(slot.id);
            if (!isSlotValid(slot)) {
                continue;
            }
            const old = buffer.pending.get(slot.id);
            const pending = new Map<string, PendingFacet>();
            for (const { facet, id, state } of this.dirtyFacets(
                slot,
                committed.get(slot.id),
                liveSource,
            )) {
                const owner =
                    old?.get(id)?.owner ??
                    log.editorOf(facet?.span ?? slot.span) ??
                    overlappingOwner(old, id) ??
                    null;
                pending.set(id, { owner, state });
            }
            if (pending.size === 0) {
                clean.push(slot.span);
            }
            buffer.pending.set(slot.id, pending);
            buffer.ranges.set(slot.id, log.rangeOf(slot.span));
            changed =
                claims.setSlot(path, slot.id, ownersOf(pending)) || changed;
        }
        const missing = this.settledMissing(buffer, committed);
        for (const id of missing) {
            if (!committed.has(id)) {
                buffer.deletedBy.delete(id);
            }
            changed =
                claims.setSlot(path, id, deletionOf(buffer, id)) || changed;
        }
        for (const id of [...buffer.ranges.keys()]) {
            if (!committed.has(id) && !live.has(id)) {
                buffer.pending.delete(id);
                buffer.ranges.delete(id);
                buffer.deletedBy.delete(id);
            }
        }
        if (missing.length === 0 && clean.length === tree.slots.length) {
            this.buffers.delete(path);
        } else {
            log.forget(clean);
        }
        return changed;
    }

    /**
     * The committed slots gone from the live text of `path` that a stretch
     * which does not parse may yet turn out to hold.
     */
    unsettledMissing(
        path: string,
        committed: ReadonlyMap<string, string> | null,
    ): string[] {
        const buffer = this.buffers.get(path);
        if (!buffer || !committed) {
            return [];
        }
        const settled = new Set(this.settledMissing(buffer, committed));
        return [...committed.keys()].filter(
            (id) => !buffer.tree.byId.has(id) && !settled.has(id),
        );
    }

    /** Who owns the pending edits of each buffer, to give back with `restoreOwners`. */
    captureOwners(): PendingOwners {
        return new Map(
            [...this.buffers].map(([path, { deletedBy, pending }]) => [
                path,
                { deletedBy: new Map(deletedBy), pending: new Map(pending) },
            ]),
        );
    }

    /**
     * Gives edits of `path` that stopped being pending since `owners` was
     * captured their owners back. An edit someone made since stays theirs.
     */
    restoreOwners(path: string, text: string, owners: PendingOwners): void {
        const captured = owners.get(path);
        if (!captured) {
            return;
        }
        const buffer = this.bufferAt(path, text);
        for (const [slotId, facets] of captured.pending) {
            const merged = new Map(facets);
            for (const [id, facet] of buffer.pending.get(slotId) ?? []) {
                if (facet.owner !== null || !merged.has(id)) {
                    merged.set(id, facet);
                }
            }
            buffer.pending.set(slotId, merged);
        }
        for (const [slotId, owner] of captured.deletedBy) {
            if (!buffer.deletedBy.has(slotId)) {
                buffer.deletedBy.set(slotId, owner);
            }
        }
    }

    clearAll(): void {
        this.buffers.clear();
    }

    clearExcept(keepPaths: readonly (string | null)[]): void {
        for (const path of [...this.buffers.keys()]) {
            if (!keepPaths.includes(path)) {
                this.buffers.delete(path);
            }
        }
    }

    deletePath(path: string): void {
        deleteMapKeysUnder(this.buffers, path);
    }

    remapPath(oldPath: string, newPath: string): void {
        remapMapKeys(this.buffers, oldPath, newPath);
    }

    private bufferAt(path: string, text: string): BufferEdits {
        const existing = this.buffers.get(path);
        if (existing?.log.text === text) {
            return existing;
        }
        const log = new EditLog(text);
        const tree = parseTree(text);
        const buffer: BufferEdits = {
            deletedBy: new Map(),
            log,
            pending: new Map(),
            ranges: new Map(
                tree.slots
                    .filter((slot) => isSlotValid(slot))
                    .map((slot) => [slot.id, log.rangeOf(slot.span)]),
            ),
            tree,
        };
        this.buffers.set(path, buffer);
        return buffer;
    }

    /** What of `slot` differs from what plays: its facets, or all of a new slot. */
    private dirtyFacets(
        slot: PatchSlotNode,
        committedText: string | undefined,
        source: string,
    ): { facet?: DirtySlotFacet; id: string; state: string }[] {
        if (committedText === undefined) {
            return [{ id: slot.id, state: slot.sourceText }];
        }
        return this.diff(committedText, slot).map((facet) => ({
            facet,
            id: facet.facetId,
            state: facetState(source, facet),
        }));
    }

    private diff(
        committedText: string,
        slot: PatchSlotNode,
    ): readonly DirtySlotFacet[] {
        return committedText === slot.sourceText
            ? []
            : diffSlotFacets(
                  committedText,
                  slot.sourceText,
                  slot.id,
                  slot.span.start,
                  this.paramResolver(),
              );
    }

    /** Whether an edit left `slot` meaning what it meant, reformatted at most. */
    private isUnchanged({ before }: EditContext, slot: PatchSlotNode): boolean {
        const old = before.byId.get(slot.id);
        return isSlotValid(old) && this.diff(old.sourceText, slot).length === 0;
    }

    private pendingNewSlot(
        edit: EditContext,
        slot: PatchSlotNode,
    ): PendingFacets {
        const { author, before, buffer } = edit;
        const state = slot.sourceText;
        const old = buffer.pending.get(slot.id)?.get(slot.id);
        const keeps =
            old && (old.state === state || this.isUnchanged(edit, slot));
        let owner: string | null | undefined = keeps ? old.owner : author;
        if (!keeps && !isSlotValid(before.byId.get(slot.id))) {
            owner = buffer.log.editorOf(slot.span);
        }
        return new Map([
            [slot.id, { owner: owner === undefined ? author : owner, state }],
        ]);
    }

    private pendingFacets(
        edit: EditContext,
        slot: PatchSlotNode,
        committedText: string,
    ): PendingFacets {
        const old = edit.buffer.pending.get(slot.id);
        const unchanged = this.isUnchanged(edit, slot);
        const facets = this.diff(committedText, slot);
        const stateOf = (facet: DirtySlotFacet) =>
            facetState(edit.buffer.log.text, facet);
        const states = new Map(facets.map((f) => [f.facetId, stateOf(f)]));
        return new Map(
            facets.map((facet) => {
                const state = stateOf(facet);
                const same = old?.get(facet.facetId);
                const last =
                    same?.state === state || facet.kind === 'removed'
                        ? same
                        : (renumberedFacet(old, states, facet.facetId) ?? same);
                const owner =
                    last && (unchanged || last.state === state)
                        ? last.owner
                        : editorOfFacet(edit, slot, facet, facets, old);
                return [facet.facetId, { owner, state }];
            }),
        );
    }

    /**
     * The slots that are gone from the live text, leaving out any whose text
     * is in a stretch that does not parse, which may yet turn out to hold it.
     */
    private settledMissing(
        { log, ranges, tree }: BufferEdits,
        committed: ReadonlyMap<string, string>,
    ): string[] {
        const broken = tree.slots.filter(isSlotBroken).map((s) => s.span);
        return [...new Set([...committed.keys(), ...ranges.keys()])].filter(
            (id) => {
                if (tree.byId.has(id)) {
                    return false;
                }
                const range = ranges.get(id);
                if (!range) {
                    return broken.length === 0;
                }
                const { end, start } = log.liveSpanOf(range);
                return (
                    start === end ||
                    !broken.some((b) => b.start < end && start < b.end)
                );
            },
        );
    }
}
