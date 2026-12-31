import type { SourceSpan } from '@shoreline/lang';

/**
 * Key used for internal metadata field storing argument source spans.
 * Must match modular_core::types::ARGUMENT_SPANS_KEY in Rust.
 */
export const ARGUMENT_SPANS_KEY = '__argument_spans';

/**
 * Type for argument spans attached to module params
 */
export type ArgumentSpans = Record<string, SourceSpan>;
