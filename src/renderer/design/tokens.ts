import { mixHex } from './colorUtils';

const palette = {
    black: '#000000',
    gray950: '#0a0a0a',
    gray900: '#111111',
    gray875: '#141414',
    gray850: '#161616',
    gray800: '#1a1a1a',
    gray750: '#222222',
    gray700: '#2a2a2a',
    gray650: '#3a3a3a',
    gray500: '#555555',
    gray400: '#888888',
    gray200: '#cccccc',
    gray150: '#d8d8d8',
    white: '#ffffff',

    teal900: '#1f3a3a',
    teal700: '#2d6b5f',
    teal600: '#3d7b6f',
    teal400: '#4ec9b0',
    cyan300: '#5ce1e6',

    green400: '#3fb27f',
    amber400: '#d4a855',
    amber350: '#e5b567',
    red400: '#e05561',
    blue400: '#61afef',
    blue500: '#4a7fd4',
    purple400: '#c678dd',
} as const;

/**
 * Single source of truth for Shoreline's Modular Dark design system.
 *
 * Non-DOM surfaces (Monaco, Canvas 2D renderers, Performance Window, video
 * previews) import `tokens` directly. DOM stylesheets consume the matching CSS
 * custom properties generated into `tokens.css` (kept in lockstep by
 * `tokens.test.ts`).
 */
export const tokens = {
    color: {
        bg: {
            /** Pure black backing for video, performance output, and recessed cutouts. */
            canvas: palette.black,
            primary: palette.gray950,
            secondary: palette.gray900,
            tertiary: palette.gray850,
            hover: palette.gray800,
            active: palette.teal900,
            surface: palette.gray700,
        },
        border: {
            subtle: palette.gray750,
            default: palette.gray700,
            strong: palette.gray650,
        },
        text: {
            primary: palette.gray200,
            secondary: palette.gray400,
            muted: palette.gray500,
            bright: palette.white,
            inverse: palette.gray950,
        },
        accent: {
            primary: palette.teal400,
            secondary: palette.cyan300,
            muted: palette.teal700,
            mutedHover: palette.teal600,
        },
        status: {
            success: palette.green400,
            warning: palette.amber400,
            error: palette.red400,
            info: palette.blue400,
        },
        syntax: {
            comment: palette.gray500,
            keyword: palette.teal400,
            string: palette.amber400,
            number: palette.cyan300,
            function: palette.blue400,
            variable: palette.gray200,
            type: palette.teal400,
            punctuation: palette.gray400,
            constant: palette.cyan300,
            magenta: palette.purple400,
        },
        editor: {
            foreground: palette.gray200,
            lineHighlight: palette.gray900,
            selection: palette.teal700,
            inactiveSelection: palette.teal900,
            bracketMatchBg: '#2d6b5f44',
            bracketMatchBorder: palette.teal400,
            cursor: palette.teal400,
            lineNumber: palette.gray500,
            lineNumberActive: palette.gray400,
            activeSeqStep: 'rgba(78, 201, 176, 0.25)',
            transparent: '#00000000',
        },
        overlay: {
            scrim: 'rgba(0, 0, 0, 0.55)',
        },
        viz: {
            /** Trigger threshold line and trigger-mode amber accent on oscilloscopes. */
            scopeTrigger: palette.amber350,
            /** Complementary tints for additional overlaid scope lanes (stereo R / poly). */
            scopeLanes: [
                '#f0a45d',
                '#b48ead',
                '#6cb6ff',
                '#e06c75',
                '#8fbcbb',
                '#e5c07b',
            ] as const,
            /** Per-section node colors in the inline EQ panel, indexed by band. */
            eqBands: [
                '#f0a04b',
                '#5fb3f0',
                '#d47fd8',
                '#9fd94f',
                '#f06a6a',
                '#e8d26a',
                '#6ae0c8',
                '#b49cf5',
            ] as const,
            /**
             * One hue per voice for pianoroll `color: 'rainbow'`: alike in
             * lightness and chroma so no voice stands out over the dark ground.
             */
            pianorollRainbow: [
                'oklch(0.80 0.12 175)',
                'oklch(0.76 0.13 245)',
                'oklch(0.74 0.15 305)',
                'oklch(0.72 0.16 20)',
                'oklch(0.85 0.13 88)',
                'oklch(0.78 0.14 140)',
            ] as const,
            meter: {
                track: palette.gray875,
                low: palette.green400,
                mid: palette.amber400,
                hot: palette.red400,
                peak: palette.gray150,
                solo: palette.blue500,
                clipLow: mixHex(palette.red400, palette.black, 0.45),
                clipMid: mixHex(palette.red400, palette.black, 0.2),
                clipPeak: mixHex(palette.red400, palette.white, 0.55),
            },
            traceOverlay: '#ff5ab4',
            traceBeam: '#5aff8c',
            previewBorder: 'rgba(255, 255, 255, 0.15)',
            previewGuide: 'rgba(255, 255, 255, 0.18)',
            checkerLight: palette.gray400,
            checkerDark: palette.gray500,
        },
    },
    font: {
        mono: "'Fira Code', 'SF Mono', 'Monaco', 'Inconsolata', monospace",
        sizeBase: '18px',
        lineHeight: 1.6,
        size: {
            '2xs': '9px',
            xs: '10px',
            sm: '11px',
            md: '12px',
            base: '13px',
            lg: '14px',
            xl: '16px',
            '2xl': '18px',
            '3xl': '20px',
        },
    },
    space: {
        /** Character-width rhythm units (`1ch ≈ font-size * 0.6`). */
        ch: {
            half: '0.5ch',
            1: '1ch',
            2: '2ch',
        },
        /** Pixel spacing scale for compact controls and overlays. */
        px: {
            1: '4px',
            2: '8px',
            3: '12px',
            4: '16px',
            5: '20px',
            6: '24px',
        },
    },
    radius: {
        none: '0',
        xs: '2px',
        sm: '3px',
        md: '4px',
        lg: '6px',
        xl: '8px',
        pill: '999px',
        full: '50%',
    },
    shadow: {
        md: '0 4px 16px rgba(0, 0, 0, 0.45)',
        lg: '0 12px 40px rgba(0, 0, 0, 0.55)',
    },
    zIndex: {
        backdrop: -1,
        base: 0,
        raised: 1,
        overlay: 2,
        sticky: 5,
        chrome: 10,
        chromeBar: 12,
        sash: 20,
        chromeTop: 25,
        popover: 1000,
        modal: 2000,
        modalTop: 2001,
        conflict: 9998,
        toast: 9999,
        dialogTop: 10000,
    },
    transition: {
        fast: '0.1s ease',
        normal: '0.15s ease',
    },
} as const;
