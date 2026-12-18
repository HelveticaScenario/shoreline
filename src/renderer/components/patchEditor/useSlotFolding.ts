import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { editor } from 'monaco-editor';
import {
    belongsToSlot,
    buildPatchDocumentTree,
    parseShoreline,
} from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { registerCommand, unregisterCommand } from '../../keybindings/commands';
import {
    getSessionBridgeState,
    modelUriToSessionBufferPath,
    subscribeSessionBridge,
} from '../../session/sessionBridge';
import { PATCH_LANGUAGE } from '../monaco/patchLanguage';
import {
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
 * Registers synchronous top-level slot folding ranges for the editor and
 * drives multiplayer track claim/release commands plus header-line owner badges.
 */
export function useSlotFolding({ editor, monaco }: UseSlotFoldingParams): void {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const connected = snapshot.status === 'connected';
    const claims = snapshot.claims;
    const peers = snapshot.peers;
    const selfId = snapshot.selfId;

    const claimsRef = useRef(claims);
    const peersRef = useRef(peers);
    const selfIdRef = useRef(selfId);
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
        applyRef.current?.();
    }, [claims, peers, selfId]);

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
                const bufClaims = claimsRef.current?.[hit.relPath];
                if (!bufClaims) {
                    return;
                }
                const toRelease = Object.values(bufClaims).filter(
                    (rec) =>
                        belongsToSlot(rec.slotId, hit.slotId) &&
                        rec.peerId === selfIdRef.current,
                );
                await Promise.all(
                    toRelease.map((rec) =>
                        electronAPI.session
                            .releaseSlot(hit.relPath, rec.slotId)
                            .catch((err) => {
                                console.warn(
                                    '[session] releaseSlot failed:',
                                    err,
                                );
                            }),
                    ),
                );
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
            return;
        }
        const decorations = editor.createDecorationsCollection([]);

        const applyBadges = () => {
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
        };

        applyRef.current = applyBadges;

        let modelSub: { dispose: () => void } | null = null;
        let debounceTimer: ReturnType<typeof setTimeout> | null = null;

        const scheduleRefresh = () => {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                applyBadges();
            }, 120);
        };

        const bindActiveModel = () => {
            modelSub?.dispose();
            modelSub = null;
            applyBadges();
            const model = editor.getModel();
            if (!model || model.isDisposed()) {
                return;
            }
            modelSub = model.onDidChangeContent(() => {
                scheduleRefresh();
            });
        };

        bindActiveModel();
        const swapSub = editor.onDidChangeModel(bindActiveModel);

        return () => {
            applyRef.current = null;
            if (debounceTimer) {
                clearTimeout(debounceTimer);
            }
            modelSub?.dispose();
            swapSub.dispose();
            decorations.clear();
        };
    }, [editor, monaco, connected]);
}
