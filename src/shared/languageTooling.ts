/** Names and shapes the main process, the language server and the renderer share. */

/** The folder every docs example's model lives in, apart from any buffer. */
export const DOCS_EXAMPLE_ROOT = 'file:///shoreline-docs/examples/';

export const isDocsExample = (uri: string): boolean =>
    uri.startsWith(DOCS_EXAMPLE_ROOT);

/** How the name of every folder the language server makes starts. */
export const SESSION_DIR_PREFIX = 'shoreline-lsp-';

const DOCS_SYMBOL_TYPES = [
    'type',
    'module',
    'namespace',
    'global',
    'video',
    'song',
] as const;

export type DocsSymbolType = (typeof DOCS_SYMBOL_TYPES)[number];

export const isDocsSymbolType = (value: unknown): value is DocsSymbolType =>
    DOCS_SYMBOL_TYPES.some((t) => t === value);

/** A symbol to reveal in the Docs panel, such as the target of a JSDoc link. */
export interface DocsTarget {
    symbolType: DocsSymbolType;
    name: string;
}

/** Editor command: opens the Docs panel at a {@link DocsTarget}. */
export const OPEN_DOCS_COMMAND = 'shoreline.openDocs';
/** Editor command: starts a rename at a 0-based line and character of a URI. */
export const RENAME_AT_POSITION_COMMAND = 'shoreline.renameAtPosition';
/** Editor command: puts the cursor at a 0-based line and character of a URI. */
export const PLACE_CURSOR_COMMAND = 'shoreline.placeCursor';

/** LSP request: the edits that format the statement at a position. */
export const FORMAT_STATEMENT_REQUEST = 'shoreline/formatStatement';

export type TypeCheckerState =
    'starting' | 'ready' | 'restarting' | 'paused' | 'missing';

export interface LanguageStatus {
    server: 'starting' | 'ready' | 'restarting' | 'failed';
    typeChecker: TypeCheckerState;
    message?: string;
    /**
     * Set while making the DSL's types fails: `stale` when patches are checked
     * against the last ones that were made, `missing` when none ever were.
     */
    declarations?: 'stale' | 'missing';
}
