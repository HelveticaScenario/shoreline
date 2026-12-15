/**
 * Pure color helpers for deriving alpha and mixed shades from canonical hex
 * tokens at module load time (zero DOM or canvas dependencies).
 */

function parseHexRgb(hex: string): [number, number, number] | null {
    if (!hex.startsWith('#')) return null;
    const body = hex.slice(1);
    if (body.length === 3) {
        return [
            parseInt(body[0] + body[0], 16),
            parseInt(body[1] + body[1], 16),
            parseInt(body[2] + body[2], 16),
        ];
    }
    if (body.length === 6 || body.length === 8) {
        return [
            parseInt(body.slice(0, 2), 16),
            parseInt(body.slice(2, 4), 16),
            parseInt(body.slice(4, 6), 16),
        ];
    }
    return null;
}

/** Returns `#rrggbbaa` for `hex` at `alpha` (0–1), preserving non-hex inputs. */
export function withHexAlpha(hex: string, alpha: number): string {
    const rgb = parseHexRgb(hex);
    if (!rgb) return hex;
    const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
        .toString(16)
        .padStart(2, '0');
    const [r, g, b] = rgb;
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}${a}`;
}

/** Linearly mixes `fromHex` `amount` (0–1) of the way toward `toHex`, returning `rgb(r, g, b)`. */
export function mixHex(fromHex: string, toHex: string, amount: number): string {
    const a = parseHexRgb(fromHex);
    const b = parseHexRgb(toHex);
    if (!a || !b) return fromHex;
    const t = Math.max(0, Math.min(1, amount));
    const ch = (i: number) => Math.round(a[i] + (b[i] - a[i]) * t);
    return `rgb(${ch(0)}, ${ch(1)}, ${ch(2)})`;
}
