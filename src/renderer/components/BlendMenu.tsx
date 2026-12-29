import type { VideoBlend } from '@modular/core';
import { VIDEO_BLENDS } from '../../shared/video/videoMix';
import type { MixerController } from '../mixer/MixerController';
import { isJumpGesture, UnsyncedMarker } from './controlPanel/controlChrome';
import { Select } from './ui';

/** The blend as the menu reads: `softLight` as "Soft light". */
function blendLabel(blend: VideoBlend): string {
    const words = blend.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
    return words[0].toUpperCase() + words.slice(1);
}

const OPTIONS = VIDEO_BLENDS.map((blend) => ({
    label: blendLabel(blend),
    value: blend,
}));

/**
 * The menu of a video track's blends. A pick plays at once and writes the code,
 * or with Ctrl/Cmd writes the code alone, which a dot marks until an update
 * plays it.
 */
export function BlendMenu({
    mixer,
    trackKey,
    label,
    blend,
    ghost,
}: {
    mixer: MixerController;
    trackKey: string;
    /** The track's name as its strip shows it. */
    label: string;
    /** The blend that plays. */
    blend: VideoBlend;
    /** The code's blend while it differs from the one that plays. */
    ghost: VideoBlend | undefined;
}) {
    const inCode =
        ghost && `The code has ${blendLabel(ghost)} — update to apply it`;
    return (
        <div className="blend-menu">
            <Select
                size="xs"
                className="blend-menu-select"
                aria-label={`${label}: Blend`}
                title={`${inCode ? `${inCode}\n` : ''}Blend (⌃/⌘ pick: edit code only; right-click: reset; ⌃/⌘ right-click: revert)`}
                value={blend}
                options={OPTIONS}
                returnFocusAfterPress
                // Picking the blend that plays puts the code back to it.
                reportsReselect={ghost !== undefined}
                onChange={(picked, keys) =>
                    mixer.video.setBlend(
                        trackKey,
                        picked as VideoBlend,
                        isJumpGesture(keys),
                    )
                }
                onContextMenu={(e) => {
                    // A Ctrl-click on macOS also arrives here, with the button
                    // that opens the menu.
                    if (e.button !== 2) {
                        return;
                    }
                    e.preventDefault();
                    if (isJumpGesture(e)) {
                        mixer.video.revertBlend(trackKey);
                    } else {
                        mixer.video.setBlend(trackKey, 'normal', false);
                    }
                }}
            />
            {inCode && <UnsyncedMarker message={inCode} />}
        </div>
    );
}
