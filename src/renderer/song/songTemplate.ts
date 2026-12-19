/** A new song script: one cue, with how to name the scene it plays. */
export const SONG_TEMPLATE = `// Name a scene from a History row's menu, then cue it here.

export async function arrange() {
    await cue('intro', { bars: 8 });
}
`;
