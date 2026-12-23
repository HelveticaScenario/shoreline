import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PEER_PALETTE } from '../../shared/palette';
import { tokens } from './tokens';

const RENDERER_DIR = path.resolve(import.meta.dirname, '..');
const SRC_DIR = path.resolve(RENDERER_DIR, '..');
const TOKENS_CSS_PATH = path.resolve(import.meta.dirname, 'tokens.css');
const TOKENS_TS_PATH = path.resolve(import.meta.dirname, 'tokens.ts');
const UI_CSS_PATH = path.resolve(RENDERER_DIR, 'components/ui/ui.css');
const APP_CSS_PATH = path.resolve(RENDERER_DIR, 'App.css');
const COMMAND_PALETTE_CSS_PATH = path.resolve(
    RENDERER_DIR,
    'components/CommandPalette.css',
);

/** Tokens mirrored between `tokens.ts` and `tokens.css`. */
const SHARED_CSS_TOKENS: Readonly<Record<string, string>> = {
    '--font-mono': tokens.font.mono,
    '--text-xs': tokens.text.xs,
    '--text-sm': tokens.text.sm,
    '--text-md': tokens.text.md,
    '--text-base': tokens.text.base,
    '--text-lg': tokens.text.lg,
    '--text-xl': tokens.text.xl,
    '--leading-none': tokens.leading.none,
    '--leading-tight': tokens.leading.tight,
    '--leading-normal': tokens.leading.normal,
    '--leading-relaxed': tokens.leading.relaxed,

    '--space-0-5': tokens.space['0-5'],
    '--space-1': tokens.space['1'],
    '--space-1-5': tokens.space['1-5'],
    '--space-2': tokens.space['2'],
    '--space-2-5': tokens.space['2-5'],
    '--space-3': tokens.space['3'],
    '--space-4': tokens.space['4'],
    '--space-5': tokens.space['5'],
    '--space-6': tokens.space['6'],

    '--control-sm': tokens.control.sm,
    '--control-md': tokens.control.md,
    '--control-lg': tokens.control.lg,

    '--bg-canvas': tokens.color.bg.canvas,
    '--bg-primary': tokens.color.bg.primary,
    '--bg-secondary': tokens.color.bg.secondary,
    '--bg-tertiary': tokens.color.bg.tertiary,
    '--bg-hover': tokens.color.bg.hover,
    '--bg-active': tokens.color.bg.active,
    '--bg-surface': tokens.color.bg.surface,

    '--border-subtle': tokens.color.border.subtle,
    '--border-default': tokens.color.border.default,
    '--border-strong': tokens.color.border.strong,

    '--text-primary': tokens.color.text.primary,
    '--text-secondary': tokens.color.text.secondary,
    '--text-tertiary': tokens.color.text.tertiary,
    '--text-muted': tokens.color.text.muted,
    '--text-meter': tokens.color.text.meter,
    '--text-inverse': tokens.color.text.inverse,
    '--color-white': tokens.color.text.white,

    '--palette-teal': tokens.color.palette.teal,
    '--palette-apricot': tokens.color.palette.apricot,
    '--palette-mauve': tokens.color.palette.mauve,
    '--palette-sky': tokens.color.palette.sky,
    '--palette-coral': tokens.color.palette.coral,
    '--palette-frost': tokens.color.palette.frost,
    '--palette-gold': tokens.color.palette.gold,
    '--palette-amber': tokens.color.palette.amber,

    '--accent-primary': tokens.color.accent.primary,
    '--accent-secondary': tokens.color.accent.secondary,
    '--accent-muted': tokens.color.accent.muted,

    '--status-success': tokens.color.status.success,
    '--status-warning': tokens.color.status.warning,
    '--status-error': tokens.color.status.error,
    '--status-info': tokens.color.status.info,
    '--status-danger-fill': tokens.color.status.dangerFill,
    '--status-danger-ink': tokens.color.status.dangerInk,

    '--session-accent': tokens.color.session.accent,
    '--session-warning': tokens.color.session.warning,
    '--session-orphaned': tokens.color.session.orphaned,

    '--editor-active-seq-step': tokens.color.editor.activeSeqStep,
    '--viz-scope-trigger': tokens.color.viz.scopeTrigger,
    '--viz-scope-lane-r': tokens.color.viz.scopeLanes[0],

    '--radius-xs': tokens.radius.xs,
    '--radius-sm': tokens.radius.sm,
    '--radius-md': tokens.radius.md,
    '--radius-lg': tokens.radius.lg,
    '--radius-pill': tokens.radius.pill,

    '--scrim': tokens.elevation.scrim,
    '--shadow-popover': tokens.elevation.shadowPopover,
    '--shadow-dialog': tokens.elevation.shadowDialog,

    '--z-sash': tokens.z.sash,
    '--z-popover': tokens.z.popover,
    '--z-modal': tokens.z.modal,
    '--z-toast': tokens.z.toast,
    '--z-dropdown': tokens.z.dropdown,
    '--z-alert': tokens.z.alert,

    '--transition-fast': tokens.transition.fast,
};

/** CSS custom properties set dynamically on elements by JS/CSS layout code. */
const RUNTIME_CSS_VARS = new Set([
    '--anchor-width',
    '--available-height',
    '--chip-color',
    '--code-backdrop-opacity',
    '--lock-color',
    '--pianoroll-ruler',
    '--pianoroll-chords',
    '--pianoroll-cell-padding',
    '--pianoroll-now-width',
    '--shoreline-slot-flash-duration',
]);

function collectFiles(
    dir: string,
    predicate: (name: string) => boolean,
): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectFiles(full, predicate));
        } else if (predicate(entry.name)) {
            out.push(full);
        }
    }
    return out.sort();
}

function collectCssFiles(dir: string): string[] {
    return collectFiles(dir, (name) => name.endsWith('.css'));
}

function collectRendererSourceFiles(dir: string): string[] {
    return collectFiles(
        dir,
        (name) =>
            (name.endsWith('.ts') || name.endsWith('.tsx')) &&
            !name.includes('.test.'),
    );
}

function readNormalized(file: string): string {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function stripCssComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
        match.replace(/[^\n]/g, ''),
    );
}

function parseRootCustomProperties(source: string): Map<string, string> {
    const props = new Map<string, string>();
    for (const match of stripCssComments(source).matchAll(
        /(?:^|[;{\s])(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/gm,
    )) {
        props.set(match[1], match[2].trim());
    }
    return props;
}

function hexToRgb(hex: string): [number, number, number] {
    const h = hex.replace(/^#/, '');
    if (h.length !== 6) {
        throw new Error(`Expected 6-digit hex color, got ${hex}`);
    }
    return [
        parseInt(h.slice(0, 2), 16) / 255,
        parseInt(h.slice(2, 4), 16) / 255,
        parseInt(h.slice(4, 6), 16) / 255,
    ];
}

function srgbToLinear(c: number): number {
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function hexToOklab(hex: string): [l: number, a: number, b: number] {
    const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
    const l_ = Math.cbrt(
        0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    );
    const m_ = Math.cbrt(
        0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    );
    const s_ = Math.cbrt(
        0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
    );
    const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
    const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
    const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
    return [L, A, B];
}

function hexToOklch(hex: string): { l: number; c: number } {
    const [l, a, b] = hexToOklab(hex);
    return { l, c: Math.hypot(a, b) };
}

function relativeLuminance(hex: string): number {
    const [r, g, b] = hexToRgb(hex).map(srgbToLinear);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    const [lighter, darker] = l1 >= l2 ? [l1, l2] : [l2, l1];
    return (lighter + 0.05) / (darker + 0.05);
}

function lineNumberAt(source: string, offset: number): number {
    return source.slice(0, offset).split('\n').length;
}

describe('design tokens', () => {
    it('keeps shared tokens in sync between tokens.ts and tokens.css', () => {
        const cssProps = parseRootCustomProperties(
            readNormalized(TOKENS_CSS_PATH),
        );
        for (const [name, expected] of Object.entries(SHARED_CSS_TOKENS)) {
            expect(cssProps.get(name), name).toBe(expected);
        }
    });

    it('keeps grounds and neutral text pure achromatic and chalk hues within OKLCH bounds', () => {
        const neutrals: Record<string, string> = {
            'bg.canvas': tokens.color.bg.canvas,
            'bg.primary': tokens.color.bg.primary,
            'bg.secondary': tokens.color.bg.secondary,
            'bg.tertiary': tokens.color.bg.tertiary,
            'bg.hover': tokens.color.bg.hover,
            'bg.surface': tokens.color.bg.surface,
            'border.subtle': tokens.color.border.subtle,
            'border.default': tokens.color.border.default,
            'border.strong': tokens.color.border.strong,
            'text.primary': tokens.color.text.primary,
            'text.secondary': tokens.color.text.secondary,
            'text.tertiary': tokens.color.text.tertiary,
            'text.muted': tokens.color.text.muted,
            'text.meter': tokens.color.text.meter,
            'text.inverse': tokens.color.text.inverse,
            'text.white': tokens.color.text.white,
        };
        for (const [name, hex] of Object.entries(neutrals)) {
            const { c } = hexToOklch(hex);
            expect(c, `${name} (${hex}) chroma`).toBeLessThanOrEqual(0.005);
        }

        const chalkHues: Array<[string, string]> = [
            ...Object.entries(tokens.color.palette).map(
                ([k, v]): [string, string] => [`palette.${k}`, v],
            ),
            ['accent.primary', tokens.color.accent.primary],
            ['accent.secondary', tokens.color.accent.secondary],
            ['status.success', tokens.color.status.success],
            ['status.warning', tokens.color.status.warning],
            ['status.error', tokens.color.status.error],
            ['status.info', tokens.color.status.info],
            ['viz.traceOverlay', tokens.color.viz.traceOverlay],
            ['viz.traceBeam', tokens.color.viz.traceBeam],
            ...tokens.color.viz.eqBands.map((v, i): [string, string] => [
                `viz.eqBands[${i}]`,
                v,
            ]),
            ...PEER_PALETTE.map((v, i): [string, string] => [
                `PEER_PALETTE[${i}]`,
                v,
            ]),
        ];
        for (const [name, hex] of chalkHues) {
            const { l, c } = hexToOklch(hex);
            expect(c, `${name} (${hex}) chroma`).toBeLessThanOrEqual(0.145);
            expect(l, `${name} (${hex}) lightness`).toBeGreaterThanOrEqual(
                0.65,
            );
            expect(l, `${name} (${hex}) lightness`).toBeLessThanOrEqual(0.85);
        }

        const crimson = hexToOklch(tokens.color.status.dangerFill);
        expect(crimson.c, 'status.dangerFill chroma').toBeLessThanOrEqual(
            0.155,
        );
        expect(crimson.l, 'status.dangerFill lightness').toBeGreaterThanOrEqual(
            0.5,
        );
        expect(crimson.l, 'status.dangerFill lightness').toBeLessThanOrEqual(
            0.6,
        );

        for (const [i, value] of tokens.color.viz.pianorollRainbow.entries()) {
            const match = value.match(
                /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/,
            );
            expect(match, `pianorollRainbow[${i}]`).not.toBeNull();
            const l = Number(match![1]);
            const c = Number(match![2]);
            expect(c, `pianorollRainbow[${i}] chroma`).toBeLessThanOrEqual(
                0.145,
            );
            expect(
                l,
                `pianorollRainbow[${i}] lightness`,
            ).toBeGreaterThanOrEqual(0.65);
            expect(l, `pianorollRainbow[${i}] lightness`).toBeLessThanOrEqual(
                0.85,
            );
        }
    });

    it('keeps every pair of peer hues far enough apart to tell people by', () => {
        for (const [i, a] of PEER_PALETTE.entries()) {
            for (const b of PEER_PALETTE.slice(i + 1)) {
                const [la, aa, ba] = hexToOklab(a);
                const [lb, ab, bb] = hexToOklab(b);
                expect(
                    Math.hypot(la - lb, aa - ab, ba - bb),
                    `${a} and ${b}`,
                ).toBeGreaterThanOrEqual(0.06);
            }
        }
    });

    it('stacks toasts under dialogs, and dropdowns and alerts over them', () => {
        const { toast, modal, dropdown, alert } = tokens.z;
        const layers = [toast, modal, dropdown, alert].map(Number);
        expect(layers).toEqual([...layers].sort((a, b) => a - b));
    });

    it('meets WCAG 2.2 AA contrast (>= 4.5:1) for readable text and status pairings', () => {
        const darkGrounds = [
            ['bg.primary', tokens.color.bg.primary],
            ['bg.secondary', tokens.color.bg.secondary],
            ['bg.tertiary', tokens.color.bg.tertiary],
        ] as const;

        const readableText: Array<[string, string]> = [
            ['text.primary', tokens.color.text.primary],
            ['text.secondary', tokens.color.text.secondary],
            ['text.tertiary', tokens.color.text.tertiary],
            ['text.meter', tokens.color.text.meter],
            ['accent.primary', tokens.color.accent.primary],
            ['accent.secondary', tokens.color.accent.secondary],
            ['status.success', tokens.color.status.success],
            ['status.warning', tokens.color.status.warning],
            ['status.error', tokens.color.status.error],
            ['status.info', tokens.color.status.info],
            ...Object.entries(tokens.color.palette).map(
                ([k, v]): [string, string] => [`palette.${k}`, v],
            ),
        ];

        for (const [bgName, bg] of darkGrounds) {
            for (const [fgName, fg] of readableText) {
                expect(
                    contrastRatio(fg, bg),
                    `${fgName} (${fg}) on ${bgName} (${bg})`,
                ).toBeGreaterThanOrEqual(4.5);
            }
        }

        const filledChalkSurfaces: Array<[string, string]> = [
            ['accent.primary', tokens.color.accent.primary],
            ['accent.secondary', tokens.color.accent.secondary],
            ['status.success', tokens.color.status.success],
            ['status.warning', tokens.color.status.warning],
            ['status.error', tokens.color.status.error],
            ['status.info', tokens.color.status.info],
            ...Object.entries(tokens.color.palette).map(
                ([k, v]): [string, string] => [`palette.${k}`, v],
            ),
        ];
        for (const [bgName, bg] of filledChalkSurfaces) {
            expect(
                contrastRatio(tokens.color.text.inverse, bg),
                `text.inverse on ${bgName} (${bg})`,
            ).toBeGreaterThanOrEqual(4.5);
        }

        expect(
            contrastRatio(
                tokens.color.status.dangerInk,
                tokens.color.status.dangerFill,
            ),
            'status.dangerInk on status.dangerFill',
        ).toBeGreaterThanOrEqual(4.5);
    });

    it('uses only defined CSS custom properties across renderer stylesheets and sources', () => {
        const defined = parseRootCustomProperties(
            readNormalized(TOKENS_CSS_PATH),
        );
        const unknown: string[] = [];
        for (const file of collectCssFiles(RENDERER_DIR)) {
            const source = stripCssComments(readNormalized(file));
            const localDefs = new Set<string>();
            for (const match of source.matchAll(
                /(?:^|[;{\s])(--[a-zA-Z0-9-]+)\s*:/gm,
            )) {
                localDefs.add(match[1]);
            }
            for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
                const name = match[1];
                if (
                    !defined.has(name) &&
                    !RUNTIME_CSS_VARS.has(name) &&
                    !localDefs.has(name)
                ) {
                    unknown.push(
                        `${path.relative(RENDERER_DIR, file)}: ${name}`,
                    );
                }
            }
        }
        for (const file of collectRendererSourceFiles(RENDERER_DIR)) {
            const source = readNormalized(file);
            for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
                const name = match[1];
                if (!defined.has(name) && !RUNTIME_CSS_VARS.has(name)) {
                    unknown.push(
                        `${path.relative(RENDERER_DIR, file)}: ${name}`,
                    );
                }
            }
        }
        expect(unknown).toEqual([]);
    });

    it('forbids raw color literals outside tokens.css in renderer stylesheets', () => {
        const violations: string[] = [];
        const rawColorPattern =
            /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklch|oklab|color)\s*\(/gi;
        const declarationPattern =
            /([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:\s*([^{};]+)(?=[;}])/g;
        for (const file of collectCssFiles(RENDERER_DIR)) {
            if (file === TOKENS_CSS_PATH) continue;
            const rel = path.relative(RENDERER_DIR, file);
            const source = stripCssComments(readNormalized(file)).replace(
                /url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi,
                (match) => match.replace(/[^\n]/g, ' '),
            );
            for (const decl of source.matchAll(declarationPattern)) {
                const value = decl[2];
                const valueStart = decl.index + decl[0].length - value.length;
                for (const match of value.matchAll(rawColorPattern)) {
                    const line = lineNumberAt(source, valueStart + match.index);
                    violations.push(`${rel}:${line}: ${match[0]}`);
                }
            }
        }
        expect(violations).toEqual([]);
    });

    it('forbids raw color literals outside tokens.ts in renderer TS/TSX and peer palette', () => {
        const violations: string[] = [];
        const rawColorStringPattern =
            /['"`](?:#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})|(?:rgba?|hsla?|oklch|oklab)\s*\([^'"`]*\))['"`]/gi;
        const filesToCheck = [
            ...collectRendererSourceFiles(RENDERER_DIR).filter(
                (file) => file !== TOKENS_TS_PATH,
            ),
            path.resolve(SRC_DIR, 'main/session/hostPeers.ts'),
        ];
        for (const file of filesToCheck) {
            const rel = path.relative(SRC_DIR, file);
            const source = readNormalized(file);
            for (const match of source.matchAll(rawColorStringPattern)) {
                const line = lineNumberAt(source, match.index);
                violations.push(`${rel}:${line}: ${match[0]}`);
            }
        }
        expect(violations).toEqual([]);
    });

    it('enforces tokenized font-size, border-radius, box-shadow, and color-mix in component CSS', () => {
        const violations: string[] = [];
        const declarationPattern =
            /([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:\s*([^{};]+)(?=[;}])/g;

        for (const file of collectCssFiles(RENDERER_DIR)) {
            if (file === TOKENS_CSS_PATH) continue;
            const rel = path.relative(RENDERER_DIR, file);
            const source = stripCssComments(readNormalized(file));

            for (const decl of source.matchAll(declarationPattern)) {
                const prop = decl[1].toLowerCase();
                const value = decl[2].trim();
                const line = lineNumberAt(source, decl.index);

                if (prop === 'font-size') {
                    const allowed =
                        value === 'inherit' ||
                        value === '0' ||
                        /^var\(--text-[a-z0-9-]+\)$/.test(value);
                    if (!allowed) {
                        violations.push(
                            `${rel}:${line}: raw font-size "${value}" (use var(--text-*))`,
                        );
                    }
                }

                if (prop === 'border-radius') {
                    const parts = value.split(/\s+/);
                    const allowed = parts.every(
                        (part) =>
                            part === '0' ||
                            part === '50%' ||
                            part === 'inherit' ||
                            /^var\(--radius-[a-z0-9-]+\)$/.test(part),
                    );
                    if (!allowed) {
                        violations.push(
                            `${rel}:${line}: raw border-radius "${value}" (use var(--radius-*))`,
                        );
                    }
                }

                if (prop === 'box-shadow') {
                    const allowed =
                        value === 'none' ||
                        /^var\(--shadow-[a-z0-9-]+\)$/.test(value) ||
                        /^0\s+0\s+0\s+1px\s+var\(--[a-z0-9-]+\)$/.test(value) ||
                        (file === APP_CSS_PATH &&
                            value.includes('--code-backing'));
                    if (!allowed) {
                        violations.push(
                            `${rel}:${line}: raw box-shadow "${value}" (use var(--shadow-*))`,
                        );
                    }
                }

                if (
                    /\bcolor-mix\s*\(/i.test(value) &&
                    !(
                        file === APP_CSS_PATH &&
                        value.includes('--code-backdrop-opacity')
                    )
                ) {
                    violations.push(
                        `${rel}:${line}: ad-hoc color-mix() in ${prop} (use a --tint-* or --bg-overlay* token)`,
                    );
                }
            }
        }
        expect(violations).toEqual([]);
    });

    it('uses only defined keyframes in renderer stylesheets', () => {
        const sources = collectCssFiles(RENDERER_DIR).map((file) => ({
            rel: path.relative(RENDERER_DIR, file),
            source: stripCssComments(readNormalized(file)),
        }));
        const defined = new Set(
            sources.flatMap(({ source }) =>
                [...source.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]),
            ),
        );
        const unknown = sources.flatMap(({ rel, source }) =>
            [...source.matchAll(/\banimation(?:-name)?\s*:\s*([^;}]+)/g)]
                .map((m) => m[1].trim())
                .filter(
                    (value) =>
                        value !== 'none' &&
                        !value.split(/\s+/).some((word) => defined.has(word)),
                )
                .map((value) => `${rel}: ${value}`),
        );
        expect(unknown).toEqual([]);
    });

    it('forbids bespoke fixed fullscreen modal backdrops outside UI primitives', () => {
        const violations: string[] = [];
        const allowedFiles = new Set([UI_CSS_PATH, COMMAND_PALETTE_CSS_PATH]);
        const rulePattern = /([^{}]+)\{([^{}]+)\}/g;

        for (const file of collectCssFiles(RENDERER_DIR)) {
            if (allowedFiles.has(file) || file === TOKENS_CSS_PATH) continue;
            const rel = path.relative(RENDERER_DIR, file);
            const source = stripCssComments(readNormalized(file));
            for (const match of source.matchAll(rulePattern)) {
                const body = match[2];
                const isFixed = /position\s*:\s*fixed\b/.test(body);
                const isFullscreen =
                    /inset\s*:\s*0\b/.test(body) ||
                    (/top\s*:\s*0\b/.test(body) &&
                        /left\s*:\s*0\b/.test(body) &&
                        /right\s*:\s*0\b/.test(body) &&
                        /bottom\s*:\s*0\b/.test(body));
                const usesScrim =
                    /background(?:-color)?\s*:\s*var\(--scrim\)/.test(body);
                if (isFixed && isFullscreen && usesScrim) {
                    const line = lineNumberAt(source, match.index);
                    violations.push(
                        `${rel}:${line}: bespoke modal backdrop (use <Dialog> from components/ui)`,
                    );
                }
            }
        }
        expect(violations).toEqual([]);
    });
});
