import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import {
    buildPatchDocumentTree,
    LineIndex,
    parseShoreline,
} from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { registerCommand, unregisterCommand } from '../../keybindings/commands';
import { getSlotRunState } from '../../app/slotRunState';
import {
    getSessionBridgeState,
    isSessionApplyingRemote,
    isSessionLocalUndoRedo,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
    trackPendingAutoClaim,
} from '../../session/sessionBridge';
import { formatPath } from '../monaco/monacoHelpers';
import { PATCH_LANGUAGE } from '../monaco/patchLanguage';
import {
    computeEditClaimActions,
    computeScopedFoldTargets,
    computeSlotFoldingRanges,
    computeSlotOwnerBadges,
    findClaimableSlotAtOffset,
} from '../monaco/slotFoldingController';
import './slotOwnerBadges.css';

interface UseSlotFoldingParams {
    editor: editor.IStandaloneCodeEditor | null;
    monaco: Monaco | null;
}

function parseSlTree(source: string) {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
}

/**
 * Drives multiplayer track auto-claiming, subtle chalk-on-slate owner badges on
 * slot header lines, and Scoped View folding (collapsing unowned multiline
 * tracks to their 1-line header when "Focus My Tracks" is enabled).
 */
export function useSlotFolding({ editor, monaco }: UseSlotFoldingParams): void {
    const { focusOwnedSlots, snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const connected = snapshot.status === 'connected';
    const claims = snapshot.claims;
    const peers = snapshot.peers;
    const selfId = snapshot.selfId;
    const role = snapshot.role;

    // Track auto-folded slots per model by `slotId -> lastKnownZeroBasedLine`
    // so line shifts from edits above never unfold the wrong line.
    const foldedByModelRef = useRef(
        new WeakMap<editor.ITextModel, Map<string, number>>(),
    );
    const inFlightClaimsRef = useRef(new Set<string>());
    const claimsRef = useRef(claims);
    const peersRef = useRef(peers);
    const selfIdRef = useRef(selfId);
    const roleRef = useRef(role);
    const focusRef = useRef(focusOwnedSlots);
    const applyRef = useRef<(() => void) | null>(null);

    // Register a synchronous local FoldingRangeProvider for Shoreline patches
    // so every multiline top-level track/const has an exact folding range
    // immediately without racing async LSP folding ranges.
    useEffect(() => {
        if (!monaco) {
            return;
        }
        const disposable = monaco.languages.registerFoldingRangeProvider(
            PATCH_LANGUAGE,
            {
                provideFoldingRanges(model) {
                    if (model.isDisposed()) {
                        return [];
                    }
                    const tree = parseSlTree(model.getValue());
                    return computeSlotFoldingRanges(tree);
                },
            },
        );
        return () => disposable.dispose();
    }, [monaco]);

    useEffect(() => {
        claimsRef.current = claims;
        peersRef.current = peers;
        selfIdRef.current = selfId;
        roleRef.current = role;
        focusRef.current = focusOwnedSlots;
        applyRef.current?.();
    }, [claims, peers, selfId, role, focusOwnedSlots]);

    useEffect(() => {
        if (!editor || !connected) {
            return;
        }
        const slotAtCursor = (): {
            relPath: string;
            slotId: string;
        } | null => {
            const model = editor.getModel();
            const pos = editor.getPosition();
            const relPath = model
                ? modelUriToSessionBufferPath(model.uri)
                : null;
            if (!model || model.isDisposed() || !pos || !relPath) {
                return null;
            }
            const tree = parseSlTree(model.getValue());
            const slot = findClaimableSlotAtOffset(
                tree,
                model.getOffsetAt(pos),
            );
            return slot ? { relPath, slotId: slot.id } : null;
        };

        registerCommand(
            'shoreline.session.claimTrack',
            async () => {
                const hit = slotAtCursor();
                if (!hit) {
                    return;
                }
                await electronAPI.session
                    .claimSlot(hit.relPath, hit.slotId, 'explicit', true)
                    .catch((err) => {
                        console.warn('[session] claimSlot failed:', err);
                    });
            },
            {
                category: 'Session',
                contextMenu: { group: '4_session', order: 1 },
                label: 'Claim Track / Binding at Cursor',
            },
        );
        registerCommand(
            'shoreline.session.releaseTrack',
            async () => {
                const hit = slotAtCursor();
                if (!hit) {
                    return;
                }
                const existing = claimsRef.current?.[hit.relPath]?.[hit.slotId];
                if (
                    existing &&
                    (existing.peerId === selfIdRef.current ||
                        roleRef.current === 'host')
                ) {
                    await electronAPI.session
                        .releaseSlot(hit.relPath, hit.slotId)
                        .catch((err) => {
                            console.warn('[session] releaseSlot failed:', err);
                        });
                }
            },
            {
                category: 'Session',
                contextMenu: { group: '4_session', order: 2 },
                label: 'Release Track / Binding at Cursor',
            },
        );
        registerCommand(
            'shoreline.session.releaseAllTracks',
            async () => {
                const self = selfIdRef.current;
                const allClaims = claimsRef.current;
                if (!self || !allClaims) {
                    return;
                }
                const releases: Promise<unknown>[] = [];
                for (const [bufPath, bufClaims] of Object.entries(allClaims)) {
                    for (const [slotId, record] of Object.entries(bufClaims)) {
                        if (record.peerId === self) {
                            releases.push(
                                electronAPI.session
                                    .releaseSlot(bufPath, slotId)
                                    .catch(() => {}),
                            );
                        }
                    }
                }
                await Promise.all(releases);
            },
            {
                category: 'Session',
                label: 'Release All My Tracks',
            },
        );

        return () => {
            unregisterCommand('shoreline.session.claimTrack');
            unregisterCommand('shoreline.session.releaseTrack');
            unregisterCommand('shoreline.session.releaseAllTracks');
        };
    }, [editor, connected]);

    useEffect(() => {
        if (!editor || !monaco || !connected) {
            applyRef.current = null;
            if (editor) {
                const model = editor.getModel();
                const prev = model ? foldedByModelRef.current.get(model) : null;
                if (model && prev && prev.size > 0) {
                    foldedByModelRef.current.delete(model);
                    editor.trigger('slotFolding', 'editor.unfold', {
                        direction: 'down',
                        levels: 1,
                        selectionLines: [...prev.values()],
                    });
                }
            }
            return;
        }
        const decorations = editor.createDecorationsCollection([]);
        let foldRafId: number | null = null;

        const applyBadgesAndFolds = () => {
            const model = editor.getModel();
            const relPath = model
                ? modelUriToSessionBufferPath(model.uri)
                : null;
            if (!model || model.isDisposed() || !relPath) {
                decorations.set([]);
                return;
            }
            const source = model.getValue();
            const tree = parseSlTree(source);
            const bufferClaims = claimsRef.current?.[relPath];
            const badges = computeSlotOwnerBadges(
                tree,
                bufferClaims,
                peersRef.current,
                selfIdRef.current,
            );
            decorations.set(
                badges.map((b) => ({
                    options: {
                        after: {
                            content: b.isSelf
                                ? ` · ${b.ownerName} (you)`
                                : ` · ${b.ownerName}`,
                            inlineClassName: b.isSelf
                                ? 'shoreline-slot-owner-badge shoreline-slot-owner-badge--self'
                                : 'shoreline-slot-owner-badge',
                        },
                        showIfCollapsed: true,
                        stickiness:
                            monaco.editor.TrackedRangeStickiness
                                .NeverGrowsWhenTypingAtEdges,
                    },
                    range: new monaco.Range(
                        b.lineNumber,
                        b.endColumn,
                        b.lineNumber,
                        b.endColumn,
                    ),
                })),
            );

            const lineIndex = new LineIndex(source);
            const currentSlotLineById = new Map<string, number>();
            for (const slot of tree.slots) {
                currentSlotLineById.set(
                    slot.id,
                    lineIndex.positionAt(slot.span.start).line,
                );
            }

            const targets = computeScopedFoldTargets(
                tree,
                bufferClaims,
                selfIdRef.current,
                focusRef.current,
            );
            const prevMap =
                foldedByModelRef.current.get(model) ??
                new Map<string, number>();
            const nextMap = new Map<string, number>(
                targets.map((t) => [t.slotId, t.startLine]),
            );

            const toUnfold: number[] = [];
            for (const [slotId, prevLine] of prevMap) {
                if (!nextMap.has(slotId)) {
                    const currentLine = currentSlotLineById.get(slotId);
                    toUnfold.push(currentLine ?? prevLine);
                }
            }
            const toFold: number[] = [];
            for (const target of targets) {
                if (!prevMap.has(target.slotId)) {
                    toFold.push(target.startLine);
                }
            }

            if (toUnfold.length > 0 || toFold.length > 0) {
                if (foldRafId !== null) {
                    cancelAnimationFrame(foldRafId);
                }
                // Run after Monaco's folding model refreshes from the synchronous
                // FoldingRangeProvider (especially right after a model swap).
                foldRafId = requestAnimationFrame(() => {
                    foldRafId = null;
                    if (editor.getModel() !== model || model.isDisposed()) {
                        return;
                    }
                    if (toUnfold.length > 0) {
                        editor.trigger('slotFolding', 'editor.unfold', {
                            direction: 'down',
                            levels: 1,
                            selectionLines: toUnfold,
                        });
                    }
                    if (toFold.length > 0) {
                        editor.trigger('slotFolding', 'editor.fold', {
                            direction: 'down',
                            levels: 1,
                            selectionLines: toFold,
                        });
                    }
                });
            }

            if (nextMap.size > 0) {
                foldedByModelRef.current.set(model, nextMap);
            } else {
                foldedByModelRef.current.delete(model);
            }
        };

        applyRef.current = applyBadgesAndFolds;

        let modelSub: { dispose: () => void } | null = null;
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;

        const scheduleRefresh = () => {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                applyBadgesAndFolds();
            }, 120);
        };

        const bindActiveModel = () => {
            modelSub?.dispose();
            modelSub = null;
            applyBadgesAndFolds();
            const model = editor.getModel();
            if (!model || model.isDisposed()) {
                return;
            }
            modelSub = model.onDidChangeContent((event) => {
                scheduleRefresh();
                if (
                    (isSessionApplyingRemote() && !isSessionLocalUndoRedo()) ||
                    event.changes.length === 0
                ) {
                    return;
                }
                const relPath = modelUriToSessionBufferPath(model.uri);
                if (!relPath) {
                    return;
                }
                const tree = parseSlTree(model.getValue());
                const bufferClaims = claimsRef.current?.[relPath];
                const runState = getSlotRunState();
                const expectedUri = runState.bufferId
                    ? monaco.Uri.parse(formatPath(runState.bufferId)).toString()
                    : null;
                const isRunningBuffer =
                    expectedUri !== null &&
                    model.uri.toString() === expectedUri;
                const editOffsets = event.changes.map(
                    (change) => change.rangeOffset + change.text.length,
                );
                const { toClaim, toRelease } = computeEditClaimActions(
                    tree,
                    editOffsets,
                    bufferClaims,
                    selfIdRef.current,
                    {
                        committedSources: isRunningBuffer
                            ? runState.committedSources
                            : new Map(),
                        isRunningBuffer,
                    },
                );

                for (const claimId of toClaim) {
                    const key = `claim:${relPath}::${claimId}`;
                    if (inFlightClaimsRef.current.has(key)) {
                        continue;
                    }
                    inFlightClaimsRef.current.add(key);
                    const req = electronAPI.session
                        .claimSlot(relPath, claimId, 'auto', true)
                        .catch(() => {})
                        .finally(() => {
                            inFlightClaimsRef.current.delete(key);
                        });
                    trackPendingAutoClaim(req);
                }

                for (const claimId of toRelease) {
                    const key = `release:${relPath}::${claimId}`;
                    if (inFlightClaimsRef.current.has(key)) {
                        continue;
                    }
                    inFlightClaimsRef.current.add(key);
                    const req = electronAPI.session
                        .releaseSlot(relPath, claimId)
                        .catch(() => {})
                        .finally(() => {
                            inFlightClaimsRef.current.delete(key);
                        });
                    trackPendingAutoClaim(req);
                }
            });
        };

        bindActiveModel();
        const swapSub = editor.onDidChangeModel(bindActiveModel);

        return () => {
            applyRef.current = null;
            if (foldRafId !== null) {
                cancelAnimationFrame(foldRafId);
            }
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            modelSub?.dispose();
            swapSub.dispose();
            decorations.clear();
        };
    }, [editor, monaco, connected]);
}
