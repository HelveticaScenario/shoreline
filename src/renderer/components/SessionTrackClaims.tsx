import { useEffect, useMemo, useState } from 'react';
import {
    belongsToSlot,
    buildPatchDocumentTree,
    formatFacetLabel,
    parseFacetId,
    parseShoreline,
} from '@shoreline/lang';
import electronAPI from '../electronAPI';
import { slotDisplayName } from '../app/slotDisplayName';
import { toSessionBufferPath } from '../session/sessionBridge';
import type { SessionPeer, SessionSnapshot } from '../../shared/sessionTypes';
import { SONG_PEER_ID } from '../../shared/song/songTypes';
import { listClaimableSlots } from './monaco/slotFoldingController';

/** The host's song, which holds claims on the slots it plays as a peer would. */
const SONG_PEER: SessionPeer = {
    color: 'var(--palette-mauve)',
    id: SONG_PEER_ID,
    name: 'Song',
    role: 'host',
};

/** The active buffer's tracks and bindings, with who claimed each and the controls to claim, take or release them. */
export function SessionTrackClaims({
    snapshot,
    activeBufferId,
    activeCode,
}: {
    snapshot: SessionSnapshot;
    activeBufferId?: string | null;
    activeCode?: string;
}) {
    const activeRelPath = activeBufferId
        ? toSessionBufferPath(activeBufferId)
        : null;
    const bufferClaims = activeRelPath
        ? snapshot.claims?.[activeRelPath]
        : undefined;
    const [debounced, setDebounced] = useState({
        bufferId: activeBufferId,
        code: activeCode,
    });
    useEffect(() => {
        const timer = setTimeout(
            () => setDebounced({ bufferId: activeBufferId, code: activeCode }),
            120,
        );
        return () => clearTimeout(timer);
    }, [activeBufferId, activeCode]);
    // Typing waits for the debounce, but another buffer's slots never show
    // under this one's path.
    const debouncedCode =
        debounced.bufferId === activeBufferId ? debounced.code : activeCode;

    const trackSlots = useMemo(() => {
        if (!activeRelPath) {
            return [];
        }
        const liveSlots = debouncedCode
            ? listClaimableSlots(
                  buildPatchDocumentTree(
                      parseShoreline(debouncedCode, {
                          cache: false,
                          recover: true,
                      }),
                  ),
              )
            : [];
        if (!bufferClaims) {
            return liveSlots;
        }
        const seen = new Set(liveSlots.map((s) => s.id));
        const deletedSlots = [];
        for (const rec of Object.values(bufferClaims)) {
            const { facetKey, slotId } = parseFacetId(rec.slotId);
            if (facetKey === 'delete' && !seen.has(slotId)) {
                seen.add(slotId);
                deletedSlots.push({
                    id: slotId,
                    kind: 'track' as const,
                    name: slotDisplayName(slotId),
                });
            }
        }
        return deletedSlots.length > 0
            ? [...liveSlots, ...deletedSlots]
            : liveSlots;
    }, [activeRelPath, debouncedCode, bufferClaims]);

    const peerById = useMemo(
        () =>
            new Map(
                [...snapshot.peers, SONG_PEER].map((p) => [p.id, p] as const),
            ),
        [snapshot.peers],
    );
    const ownedTrackIds = useMemo(() => {
        if (!bufferClaims || !snapshot.selfId) {
            return [];
        }
        return Object.values(bufferClaims)
            .filter((rec) => rec.peerId === snapshot.selfId)
            .map((rec) => rec.slotId);
    }, [bufferClaims, snapshot.selfId]);

    if (!activeRelPath || trackSlots.length === 0) {
        return null;
    }

    return (
        <div className="session-section">
            <div className="session-section-header">
                <span>Tracks &amp; Bindings</span>
                {ownedTrackIds.length > 0 && (
                    <button
                        type="button"
                        className="session-release-all-btn"
                        onClick={() => {
                            for (const slotId of ownedTrackIds) {
                                void electronAPI.session
                                    .releaseSlot(activeRelPath, slotId)
                                    .catch(() => {});
                            }
                        }}
                    >
                        Release all
                    </button>
                )}
            </div>
            <ul className="session-track-list">
                {trackSlots.map((slot) => {
                    const claim = bufferClaims?.[slot.id];
                    const subClaims = bufferClaims
                        ? Object.values(bufferClaims).filter(
                              (rec) =>
                                  rec.slotId !== slot.id &&
                                  belongsToSlot(rec.slotId, slot.id),
                          )
                        : [];
                    const owner = claim
                        ? peerById.get(claim.peerId)
                        : undefined;
                    const isSelf =
                        claim !== undefined && claim.peerId === snapshot.selfId;
                    const hasOtherSubClaims = subClaims.some(
                        (rec) => rec.peerId !== snapshot.selfId,
                    );
                    const canTake =
                        !isSelf && (owner !== undefined || hasOtherSubClaims);
                    return (
                        <li key={slot.id} className="session-track-group">
                            <div className="session-track-row">
                                <span
                                    className={`session-peer-dot${owner ? '' : ' is-unclaimed'}`}
                                    style={
                                        owner
                                            ? {
                                                  backgroundColor: owner.color,
                                              }
                                            : undefined
                                    }
                                />
                                <div className="session-track-info">
                                    <span className="session-track-name">
                                        {slot.name}
                                    </span>
                                    <span className="session-track-owner">
                                        {isSelf
                                            ? 'You'
                                            : owner
                                              ? owner.name
                                              : subClaims.length > 0
                                                ? `${subClaims.length} active edit${subClaims.length === 1 ? '' : 's'}`
                                                : 'Unclaimed'}
                                    </span>
                                </div>
                                {isSelf ? (
                                    <button
                                        type="button"
                                        className="session-track-action-btn is-release"
                                        onClick={() =>
                                            void electronAPI.session
                                                .releaseSlot(
                                                    activeRelPath,
                                                    slot.id,
                                                )
                                                .catch(() => {})
                                        }
                                    >
                                        Release
                                    </button>
                                ) : canTake ? (
                                    <button
                                        type="button"
                                        className="session-track-action-btn"
                                        title={
                                            owner
                                                ? `Take over from ${owner.name}`
                                                : `Take over ${slot.name}`
                                        }
                                        onClick={() =>
                                            void electronAPI.session
                                                .claimSlot(
                                                    activeRelPath,
                                                    slot.id,
                                                    'explicit',
                                                    true,
                                                )
                                                .catch(() => {})
                                        }
                                    >
                                        Take
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        className="session-track-action-btn"
                                        onClick={() =>
                                            void electronAPI.session
                                                .claimSlot(
                                                    activeRelPath,
                                                    slot.id,
                                                    'explicit',
                                                )
                                                .catch(() => {})
                                        }
                                    >
                                        Claim
                                    </button>
                                )}
                            </div>
                            {subClaims.length > 0 && (
                                <ul className="session-facet-list">
                                    {subClaims.map((sub) => {
                                        const subOwner = peerById.get(
                                            sub.peerId,
                                        );
                                        const subIsSelf =
                                            sub.peerId === snapshot.selfId;
                                        const { facetKey } = parseFacetId(
                                            sub.slotId,
                                        );
                                        const facetLabel =
                                            formatFacetLabel(facetKey);
                                        return (
                                            <li
                                                key={sub.slotId}
                                                className="session-facet-row"
                                            >
                                                <span
                                                    className="session-peer-dot"
                                                    style={
                                                        subOwner
                                                            ? {
                                                                  backgroundColor:
                                                                      subOwner.color,
                                                              }
                                                            : undefined
                                                    }
                                                />
                                                <span className="session-facet-name">
                                                    {facetLabel}
                                                </span>
                                                <span className="session-facet-owner">
                                                    {subIsSelf
                                                        ? 'You'
                                                        : (subOwner?.name ??
                                                          'Peer')}
                                                </span>
                                                {subIsSelf ? (
                                                    <button
                                                        type="button"
                                                        className="session-track-action-btn is-release"
                                                        onClick={() =>
                                                            void electronAPI.session
                                                                .releaseSlot(
                                                                    activeRelPath,
                                                                    sub.slotId,
                                                                )
                                                                .catch(() => {})
                                                        }
                                                    >
                                                        Release
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="session-track-action-btn"
                                                        onClick={() =>
                                                            void electronAPI.session
                                                                .claimSlot(
                                                                    activeRelPath,
                                                                    sub.slotId,
                                                                    'explicit',
                                                                    true,
                                                                )
                                                                .catch(() => {})
                                                        }
                                                    >
                                                        Take
                                                    </button>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
