import { describe, expect, test } from 'vitest';
import { ServerDocuments, documentPath } from './serverDocuments';

const root =
    'file:///Users/me/Library/Application%20Support/Shoreline%20Dev%20(branch)/language-service';
const info = {
    buffersUri: `${root}/buffers`,
    libUri: `${root}/dsl-lib.d.ts`,
};
const libModel = 'file:///modular/dsl-lib.d.ts';

describe('documentPath', () => {
    test('reads a path however its characters are encoded', () => {
        expect(documentPath('file:///a%20b/(c).sl')).toBe('/a b/(c).sl');
        expect(documentPath('file:///a%20b/%28c%29.sl')).toBe('/a b/(c).sl');
    });
});

describe('ServerDocuments', () => {
    test('names a model by a document in the buffers directory and back', () => {
        const documents = new ServerDocuments(info, libModel);
        const model = 'file:///Users/me/Documents/Big%20Dog/song.sl.mts';
        const server = documents.toServer(model);
        expect(server.startsWith(`${info.buffersUri}/`)).toBe(true);
        expect(server.endsWith('.sl')).toBe(true);
        expect(documents.toModel(server)).toBe(model);
    });

    test('knows a document the server encodes its own way', () => {
        const documents = new ServerDocuments(info, libModel);
        const model = 'file:///Users/me/Documents/Big%20Dog/song.sl.mts';
        const server = documents.toServer(model).replace(/\(/g, '%28');
        expect(documents.toModel(server.replace(/\)/g, '%29'))).toBe(model);
    });

    test('maps the lib to its model, however it is encoded', () => {
        const documents = new ServerDocuments(info, libModel);
        expect(documents.toServer(libModel)).toBe(info.libUri);
        const encoded = info.libUri.replace('(', '%28').replace(')', '%29');
        expect(documents.isLib(encoded)).toBe(true);
        expect(documents.toModel(encoded)).toBe(libModel);
    });

    test('keeps a document the editor has no model for', () => {
        const documents = new ServerDocuments(info, libModel);
        const other = 'file:///elsewhere/lib.es5.d.ts';
        expect(documents.isLib(other)).toBe(false);
        expect(documents.toModel(other)).toBe(other);
    });
});
