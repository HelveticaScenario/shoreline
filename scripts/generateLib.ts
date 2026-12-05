import schemas from '@modular/core/schemas.json';
import { buildDeclarations } from '../src/main/dsl/typescriptLibGen';
import * as fs from 'fs';
import * as path from 'path';

async function main() {
    console.log(`Found ${schemas.length} module schemas`);

    console.log('Building library source...');
    const { docsIndex, libSource } = buildDeclarations(schemas);

    const outputPath = path.join(__dirname, '../generated/dsl.d.ts');
    const outputDir = path.dirname(outputPath);

    // Ensure output directory exists
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
    }

    fs.writeFileSync(outputPath, libSource, 'utf-8');
    console.log(`✓ Library source written to ${outputPath}`);
    console.log(`  Size: ${Math.round(libSource.length / 1024)} KB`);

    const indexPath = path.join(outputDir, 'docs-index.json');
    fs.writeFileSync(indexPath, JSON.stringify(docsIndex), 'utf-8');
    console.log(`✓ Docs index written to ${indexPath}`);
}

main().catch((error) => {
    console.error('Error:', error);
    process.exit(1);
});
