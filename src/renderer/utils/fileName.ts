/** The last part of a file path, with either separator. */
export const fileName = (path: string): string =>
    path.split(/[/\\]/).at(-1) ?? path;
