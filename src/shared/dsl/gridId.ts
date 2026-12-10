/** The module id of a patch run's nth `$grid`, which plays through a `$cycle`
 *  of that id. */
export function gridId(n: number): string {
    return `$grid-${n}`;
}

/** The n of a `$grid`'s module id, or null for any other id. */
export function gridNumber(id: string): number | null {
    const match = /^\$grid-(\d+)$/.exec(id);
    return match ? Number(match[1]) : null;
}
