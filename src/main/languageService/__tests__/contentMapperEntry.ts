// The content mapper as the tests' language server starts it, under tsx.
import { runContentMapper } from '../slContentMapper';

runContentMapper((code) => process.exit(code));
