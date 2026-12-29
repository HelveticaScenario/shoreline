import { tokens } from '../design';

export interface TextLook {
    color: string;
    bold?: boolean;
    /** Default `xs`. */
    size?: 'xs' | 'sm' | 'base' | 'xl';
    align?: 'left' | 'center' | 'right';
    /** Text wider than this is squeezed to fit. */
    maxWidth?: number;
}

function fontOf({ bold, size = 'xs' }: Pick<TextLook, 'bold' | 'size'>) {
    return `${bold ? 'bold ' : ''}${tokens.text[size]} ${tokens.font.mono}`;
}

/** Writes `text` at `x`, centred on `midY`, and returns the width it takes. */
export function paintText(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    midY: number,
    look: TextLook,
): number {
    const { align = 'left', color, maxWidth = Infinity } = look;
    if (text === '' || maxWidth <= 0) return 0;
    const width = Math.min(maxWidth, textWidth(ctx, text, look));
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(text, x, midY, width);
    return width;
}

/** The width of `text` in the font of `look`, which it leaves set. */
export function textWidth(
    ctx: CanvasRenderingContext2D,
    text: string,
    look: Pick<TextLook, 'bold' | 'size'>,
): number {
    ctx.font = fontOf(look);
    return ctx.measureText(text).width;
}

/** The words of `text` on as few lines as keep each within `maxWidth`. */
export function wrapWords(
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
    look: Pick<TextLook, 'bold' | 'size'>,
): string[] {
    const lines: string[] = [];
    for (const word of text.split(' ')) {
        const longer = lines.length > 0 ? `${lines.at(-1)} ${word}` : word;
        if (lines.length > 0 && textWidth(ctx, longer, look) <= maxWidth) {
            lines[lines.length - 1] = longer;
        } else {
            lines.push(word);
        }
    }
    return lines;
}

/** Runs `paint` with (0, 0) at (`x`, `y`), clipped to `width` by `height`. */
export function paintWithin(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    paint: () => void,
): void {
    if (width <= 0 || height <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    paint();
    ctx.restore();
}
