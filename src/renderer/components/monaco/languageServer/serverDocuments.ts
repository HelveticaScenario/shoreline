import type { LanguageServerInfo } from '../../../../shared/ipcTypes';

/**
 * A `file:` URI's identity: its decoded path. The server writes a path's
 * characters encoded as it chooses (`(` as is or as `%28`), so URIs are never
 * compared as strings.
 */
export function documentPath(uri: string): string {
    const url = new URL(uri);
    return url.protocol === 'file:' ? decodeURIComponent(url.pathname) : uri;
}

/**
 * The names the server knows the editor's documents by. Each model is a
 * virtual `.sl` document in the server's buffers directory, and the DSL lib
 * model is the project's own lib.
 */
export class ServerDocuments {
    private readonly models = new Map<string, string>();
    private readonly libPath: string;

    constructor(
        private readonly info: LanguageServerInfo,
        private readonly libModelUri: string,
    ) {
        this.libPath = documentPath(info.libUri);
    }

    /** The server's URI for the model at `modelUri`. */
    toServer(modelUri: string): string {
        if (modelUri === this.libModelUri) {
            return this.info.libUri;
        }
        const name = encodeURIComponent(modelUri).replace(/%/g, '_');
        const uri = `${this.info.buffersUri}/${name}.sl`;
        this.models.set(documentPath(uri), modelUri);
        return uri;
    }

    /** The model URI a server URI names; one the editor has no model for is kept. */
    toModel(serverUri: string): string {
        if (this.isLib(serverUri)) {
            return this.libModelUri;
        }
        return this.models.get(documentPath(serverUri)) ?? serverUri;
    }

    /** Whether `serverUri` is the project's DSL lib. */
    isLib(serverUri: string): boolean {
        return serverUri.startsWith('file:')
            ? documentPath(serverUri) === this.libPath
            : false;
    }
}
