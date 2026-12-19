/**
 * The name a slot shows in the UI for its canonical ID (`track:bass` → `bass`,
 * `const:x` → `const x`), for slots whose tree entry carries no `name`.
 */
export function slotDisplayName(slotId: string): string {
    if (slotId.startsWith('const:')) {
        return `const ${slotId.slice('const:'.length)}`;
    }
    if (slotId.startsWith('stmt:')) {
        return 'statement';
    }
    const prefix = /^[a-z]+:/.exec(slotId);
    return prefix ? slotId.slice(prefix[0].length) : slotId;
}
