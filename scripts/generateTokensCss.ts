import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderTokensCss } from '../src/renderer/design/cssTokens';

const target = path.resolve(
    import.meta.dirname,
    '../src/renderer/design/tokens.css',
);
fs.writeFileSync(target, renderTokensCss(), 'utf8');
console.log(`Wrote ${path.relative(process.cwd(), target)}`);
