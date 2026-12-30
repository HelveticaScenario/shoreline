import { isLiveAppliedControlIntent } from '../../shared/playingControls';
import type { SemanticControlIntent } from '../../shared/sessionTypes';

/**
 * The control `intent` edits, without the value it sets, so consecutive edits
 * of one control share a key; null for an edit that leaves audio alone. EQ
 * and keyframe edits are told apart by their call's anchor.
 */
export function controlKeyOf(intent: SemanticControlIntent): string | null {
    if (!isLiveAppliedControlIntent(intent)) {
        return null;
    }
    switch (intent.kind) {
        case 'slider':
        case 'button':
            return JSON.stringify([
                intent.kind,
                intent.bufferPath,
                intent.group,
                intent.label,
            ]);
        case 'tempo':
            return JSON.stringify([intent.kind, intent.bufferPath]);
        case 'mixer': {
            const { action } = intent;
            return JSON.stringify([
                intent.kind,
                intent.bufferPath,
                intent.trackKey,
                intent.main ?? false,
                action.type,
                action.type === 'state' ? action.prop : null,
                'target' in action ? action.target : null,
                'level' in action ? action.level : null,
            ]);
        }
        case 'eq':
        case 'keyframes':
            return JSON.stringify([
                intent.kind,
                intent.bufferPath,
                intent.anchorRelPos ?? intent.anchorOffset ?? null,
            ]);
        case 'groupCollapse':
        case 'scope':
            return null;
    }
}
