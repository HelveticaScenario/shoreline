/** What the performance view shows of a keyframe editor: its graph, and where
 *  it plays in place of the toolbar. */
import { tokens } from '../design';
import type { BlockPicture } from '../performance/inlineBlocks';
import { paintText } from '../performance/paintText';
import { makeGeometry, paintKeyframes } from './keyframesCanvas';
import { curveHandles } from './keyframesHandles';
import { KEYFRAMES_GRAPH_HEIGHT } from './KeyframesPanel';
import { type KeyframesPanel, shownKeyframes } from './keyframesPanelRuntime';

const READOUT_HEIGHT = 20;
const READOUT_GAP = 16;

export function keyframesPicture(panel: KeyframesPanel): BlockPicture {
    return {
        height: () => KEYFRAMES_GRAPH_HEIGHT + READOUT_HEIGHT,
        paint: (ctx, width) => {
            const { accent, bg, status, text } = tokens.color;
            const geometry = makeGeometry(width, KEYFRAMES_GRAPH_HEIGHT);
            const shown = shownKeyframes(panel);
            const { lane, lanes, output, playhead, wrap } = shown;
            paintKeyframes(ctx, geometry, {
                ...shown,
                activeHandle: null,
                handleGround: bg.primary,
                handles: panel.pen.on
                    ? []
                    : curveHandles(geometry, lanes[lane] ?? [], wrap),
                hovered: null,
                selected: null,
            });
            const midY = KEYFRAMES_GRAPH_HEIGHT + READOUT_HEIGHT / 2 - 2;
            let x = geometry.left;
            const write = (label: string, color: string) => {
                x += paintText(ctx, label, x, midY, { color }) + READOUT_GAP;
            };
            if (lanes.length > 1) {
                write(`lane ${lane + 1}/${lanes.length}`, text.secondary);
            }
            write(
                wrap ? 'wrap' : 'no wrap',
                wrap ? accent.primary : text.secondary,
            );
            if (playhead !== null) {
                write(playhead.toFixed(2), text.secondary);
            }
            if (output !== null) {
                write(`${output.toFixed(2)} V`, status.warning);
            }
        },
    };
}
