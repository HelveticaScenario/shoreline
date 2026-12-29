import { useEffect, useRef } from 'react';
import { useNearScreen } from '../hooks/useNearScreen';
import { stripPictures } from '../video/stripPictures';
import { CELL } from '../video/StripSheet';

/** The live picture of a video track, before its fader, mute and blend. It is
 *  drawn only while the strip shows it. */
export function StripPicture({ trackKey }: { trackKey: string }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const visible = useNearScreen(canvasRef);
    useEffect(() => {
        if (!visible) {
            return;
        }
        const canvas = canvasRef.current!;
        const context = canvas.getContext('2d', { alpha: false })!;
        return stripPictures.subscribe(
            trackKey,
            (image, { x, y, width, height }) =>
                context.drawImage(
                    image,
                    x,
                    y,
                    width,
                    height,
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                ),
        );
    }, [visible, trackKey]);
    return (
        <canvas
            ref={canvasRef}
            className="strip-picture"
            width={CELL.width}
            height={CELL.height}
            aria-hidden="true"
        />
    );
}
