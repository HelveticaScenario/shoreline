# Generate Library Script

This script writes the DSL's TypeScript declarations, and the index from each declaration to its page in the Docs panel, from the Rust module schemas.

## Usage

```bash
pnpm generate-lib
```

This will:

1. Build the native Rust module (`pnpm build-native`)
2. Build both with `buildDeclarations()`, which the app calls too, from `crates/modular/schemas.json`
3. Write them to `generated/dsl.d.ts` and `generated/docs-index.json`

## Output

`dsl.d.ts` contains:

- Console API definitions
- TypeScript type definitions for all DSL modules
- Factory functions with proper typing
- Module output interfaces

## Files

- `scripts/generateLib.ts` - The generation script
- `generated/dsl.d.ts` - The declarations (not committed)
- `generated/docs-index.json` - The Docs page of each declaration (not committed)
