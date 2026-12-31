import { z } from 'zod';
import { CURSOR_STYLES } from './cursorStyle';
import { MONOSPACE_FONTS } from './fonts';

const MonospaceFontSchema = z.enum(MONOSPACE_FONTS);

const QuoteStyleSchema = z.enum(['single', 'double', 'backtick']);

/** Keeps the keys it does not list, so config.json can set other Prettier options. */
const PrettierConfigSchema = z.looseObject({
    quotes: QuoteStyleSchema.optional(),
    trailingComma: z.enum(['all', 'es5', 'none']).optional(),
    semi: z.boolean().optional(),
    tabWidth: z.number().optional(),
    printWidth: z.number().optional(),
    bracketSpacing: z.boolean().optional(),
    useTabs: z.boolean().optional(),
    /** Keep `.wet()` on the line of the effect it mixes. */
    wetOnSameLine: z.boolean().optional(),
});

/** The shape of config.json, which main parses with it. */
export const AppConfigSchema = z.object({
    audioConfig: z
        .object({
            hostId: z.string().optional(),
            inputDeviceId: z.string().nullable().optional(),
            outputDeviceId: z.string().optional(),
            sampleRate: z.number().optional(),
            bufferSize: z.number().optional(),
        })
        .optional(),
    cursorStyle: z.enum(CURSOR_STYLES).optional(),
    font: MonospaceFontSchema.optional(),
    fontLigatures: z.boolean().optional(),
    fontSize: z.number().min(8).max(72).optional(),
    lastOpenedFolder: z.string().optional(),
    /** App version whose release notes were last shown; absent until the first launch records it. */
    lastSeenVersion: z.string().optional(),
    prettier: PrettierConfigSchema.optional(),
    skippedUpdateVersion: z.string().optional(),
    /** Whether the editor shows the code that still plays beside each edit yet to be applied. Default true. */
    showPlayingCode: z.boolean().optional(),
    /** Opacity of the dark backing behind each line of code, scope and panel while video shows behind the code. Default 0.6. */
    codeBackdropOpacity: z.number().min(0).max(1).optional(),
    /** Shape of the performance window: a fixed aspect ratio, or free. Default 'free'. */
    performanceAspect: z
        .enum(['free', '16:9', '4:3', '1:1', '9:16'])
        .optional(),
    /** Fraction of the performance window's pixels the picture is drawn at. Default 1. */
    performanceScale: z.number().min(0.1).max(1).optional(),
    /** Whether the performance window shows the code. Default true. */
    performanceCodeVisible: z.boolean().optional(),
    /** Opacity of the code in the performance window while it shows. Default 1. */
    performanceCodeOpacity: z.number().min(0).max(1).optional(),
    /** Opacity of the backing behind each line of code, scope and panel in the performance window. Default 0.6. */
    performanceCodeBacking: z.number().min(0).max(1).optional(),
    /** Monospace font of the code in the performance window. Default 'Fira Code'. */
    performanceFont: MonospaceFontSchema.optional(),
    /** Font size of the code in the performance window. Default 28. */
    performanceFontSize: z.number().min(8).max(160).optional(),
    /** Line height of the code in the performance window, as a multiple of its font size. Default 1.4. */
    performanceLineHeight: z.number().min(1).max(3).optional(),
    /** Font ligatures in the performance window. Default false. */
    performanceFontLigatures: z.boolean().optional(),
    /** Line numbers in the performance window. Default false. */
    performanceLineNumbers: z.boolean().optional(),
    /** How quickly the performance window's code scrolls to follow the editor; 1 jumps. Default 0.5. */
    performanceScrollSpeed: z.number().min(0).max(1).optional(),
    /** Which side of the window the sidebar sits on. Default 'right'. */
    sidebarSide: z.enum(['left', 'right']).optional(),
    /** The panel open under the editor; absent leaves it collapsed. */
    bottomPanel: z.enum(['mixer', 'videoMixer', 'docs']).optional(),
    /** Where the docs open: a panel under the editor or a sidebar tab. Default 'bottom'. */
    docsLocation: z.enum(['bottom', 'sidebar']).optional(),
    /** Height in px of the panel under the editor. Default 200. */
    bottomPanelHeight: z.number().min(84).optional(),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;
export type PrettierConfig = z.infer<typeof PrettierConfigSchema>;
/** How Format Document quotes strings. `backtick` prints each string as a
 *  template literal wherever the syntax allows one. */
export type QuoteStyle = z.infer<typeof QuoteStyleSchema>;
