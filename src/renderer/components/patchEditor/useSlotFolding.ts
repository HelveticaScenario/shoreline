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
    findClaimableSlotAtOffset,
} from '../monaco/slotFoldingController';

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
 * drives multiplayer track claim/release commands.
 */
export function useSlotFolding({ editor, monaco }: UseSlotFoldingParams): void {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const connected = snapshot.status === 'connected';
    const claims = snapshot.claims;
    const selfId = snapshot.selfId;

    const claimsRef = useRef(claims);
    const selfIdRef = useRef(selfId);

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
        selfIdRef.current = selfId;
    }, [claims, selfId]);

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
}
