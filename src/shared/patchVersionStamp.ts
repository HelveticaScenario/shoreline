/**
 * Shoreline records the app version that last wrote a patch in a metadata block
 * at the top of the file. The block looks like a JSDoc comment whose first tag
 * is `@shoreline`, followed by `@version <semver>` and, on a patch with a
 * history, `@id <history id>`, which keeps the two together when the file is
 * renamed.
 *
 * The block is written on save and stripped when the patch is loaded into the
 * editor, so it never appears to the user but always travels with the file on
 * disk (and through git, copy, zip, etc.). `@shoreline` identifies the block as
 * ours rather than a user's own JSDoc; the closing delimiter terminates it.
 *
 * Functions here are pure string transforms with no Electron dependency, so the
 * main-process file handlers and the unit tests share the same logic.
 */

/**
 * Leading block comment, tolerating a UTF-8 BOM and surrounding whitespace.
 * Non-greedy up to the first closing delimiter so it captures exactly one
 * comment.
 */
const LEADING_BLOCK_COMMENT = /^\uFEFF?\s*\/\*[\s\S]*?\*\//;

/** The blank-line separator written between the block and the patch body. */
const TRAILING_SEPARATOR = /^[^\S\n]*\r?\n(?:[^\S\n]*\r?\n)?/;

/**
 * Whether `block` is Shoreline's metadata block — it carries the `@shoreline`
 * tag as a standalone token, not merely as a substring inside other text.
 */
function isShorelineBlock(block: string): boolean {
    return /(^|[^\w@])@shoreline(?![\w-])/.test(block);
}

/** An `@id` line; the id names the history's file, so it holds no path. */
const ID_LINE = /^[\s*]*@id[ \t]+([\w-]{1,64})[ \t]*\r?$/m;

function buildBlock(version: string, id: string | null): string {
    return [
        '/**',
        ' * @shoreline',
        ` * @version ${version}`,
        ...(id === null ? [] : [` * @id ${id}`]),
        ' */',
    ].join('\n');
}

/** The Shoreline metadata block at the top of `content`, or null without one. */
function leadingBlock(content: string): string | null {
    const block = LEADING_BLOCK_COMMENT.exec(content)?.[0];
    return block !== undefined && isShorelineBlock(block) ? block : null;
}

/** The history id in the metadata block of `content`, or null without one. */
export function patchIdOf(content: string): string | null {
    return ID_LINE.exec(leadingBlock(content) ?? '')?.[1] ?? null;
}

/**
 * Remove a leading Shoreline metadata block (and the blank line after it) when
 * present. A leading comment without the `@shoreline` tag — a user's own header
 * — is left untouched, as is a file that was never stamped. Idempotent.
 */
export function stripPatchVersionStamp(content: string): string {
    const block = leadingBlock(content);
    return block === null
        ? content
        : content.slice(block.length).replace(TRAILING_SEPARATOR, '');
}

/**
 * Return `content` with a fresh metadata block for `version`, and history `id`
 * when it has one, at the top. Any existing block is replaced first, so
 * re-stamping is idempotent and always reflects the version that wrote the file
 * last.
 */
export function stampPatchVersionSource(
    content: string,
    version: string,
    id: string | null = null,
): string {
    const body = stripPatchVersionStamp(content);
    const block = buildBlock(version, id);
    return body.length === 0 ? `${block}\n` : `${block}\n\n${body}`;
}
