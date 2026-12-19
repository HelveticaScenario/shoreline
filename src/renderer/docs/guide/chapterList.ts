/**
 * The guide's chapters in reading order. Each `id` names its page,
 * `<id>.mdx` beside this file; the first is the welcome page, which has no
 * chapter number.
 */
export interface GuideChapter {
    id: string;
    title: string;
    /** The line under the page's heading. */
    lede: string;
    /** The page's heading, when it differs from the title in the nav. */
    heading?: string;
}

export const GUIDE_CHAPTERS: readonly GuideChapter[] = [
    {
        heading: 'Shoreline',
        id: 'welcome',
        lede: 'A modular synthesizer you play by writing code. Every line builds modules and patches them together. Change a line, update, and the music carries on without missing a beat.',
        title: 'Welcome',
    },
    {
        id: 'start',
        lede: 'Tracks, updating, and where everything lives.',
        title: 'Start here',
    },
    {
        id: 'sound',
        lede: 'Pitches, chaining modules, and modulating any parameter.',
        title: 'Pitch & sound',
    },
    {
        id: 'patterns',
        lede: 'Melodies, rhythms and drums in mini-notation.',
        title: 'Patterns',
    },
    {
        id: 'controls',
        lede: 'Sliders, buttons, MIDI, your computer keyboard and audio in to play a patch by hand.',
        title: 'Playing live',
    },
    {
        id: 'scopes',
        lede: 'Oscilloscopes and piano rolls to see what your signals are doing.',
        title: 'Scopes & piano rolls',
    },
    {
        id: 'mixing',
        lede: 'Levels and panning, shared effects and groups.',
        title: 'Mixing & routing',
    },
    {
        id: 'language',
        lede: 'TypeScript, naming values as you go, and tracks as names.',
        title: 'The Shoreline language',
    },
    {
        id: 'sessions',
        lede: 'Live multiplayer editing, synced playback and shared workspaces (experimental).',
        title: 'Multiplayer sessions',
    },
    {
        id: 'history',
        lede: 'Every update and save of a patch, kept so you can go back to any moment and branch from it.',
        title: 'History',
    },
    {
        id: 'song',
        lede: 'A script beside a patch that plays its History scenes bar by bar, while you play everything else.',
        title: 'Song scripts',
    },
    {
        id: 'cheatsheet',
        lede: 'Everything on one page.',
        title: 'Cheat sheet',
    },
];

/** The anchor id of a section heading. */
export const sectionId = (heading: string) =>
    heading
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
