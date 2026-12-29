import { useRef } from 'react';
import type { VideoStripDef } from '../../shared/video/videoMix';
import { useMixerSnapshot } from '../mixer/mixerStore';
import { GroupedStrips, type StripPlace } from './GroupedStrips';
import { type MixerPanelProps, useMixerPanel } from './useMixerPanel';
import { VideoStrip } from './VideoStrip';
import './mixerPanel.css';
import './mixerStrip.css';
import './VideoMixerPanel.css';

/**
 * The video mixer: a strip for each video track, in the order of their lines, a
 * group's tracks beside it, then Main, which stays in view while they scroll.
 */
export function VideoMixerPanel({ mixer, onHistory, onJump }: MixerPanelProps) {
    const { videoStrips, ghosts } = useMixerSnapshot(mixer.store);
    const tracks = videoStrips.filter((strip) => !strip.main);
    const main = videoStrips.find((strip) => strip.main);
    const panelRef = useRef<HTMLDivElement>(null);
    const { jumpClass, onPointerMove } = useMixerPanel(panelRef, {
        mixer,
        onHistory,
    });
    const renderStrip = (strip: VideoStripDef, place?: StripPlace) => (
        <VideoStrip
            key={strip.key}
            mixer={mixer}
            strip={strip}
            ghost={ghosts.get(strip.key)}
            suppressed={place?.suppressed ?? false}
            fold={place?.fold}
            onJump={onJump}
        />
    );
    return (
        <div
            ref={panelRef}
            className={`mixer-panel video-mixer-panel ${jumpClass}`}
            onPointerMove={onPointerMove}
        >
            <div className="mixer-panel-scroll">
                {tracks.length === 0 ? (
                    <div className="mixer-panel-empty">
                        no video tracks — label a picture to show it: shape:
                        $v.polygon(5)
                    </div>
                ) : (
                    <GroupedStrips
                        store={mixer.store}
                        strips={tracks}
                        renderStrip={renderStrip}
                    />
                )}
            </div>
            {main && renderStrip(main)}
        </div>
    );
}
