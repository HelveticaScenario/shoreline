/** What the server asks of tsc, whichever client it serves. */
export const INITIALIZE_PARAMS = {
    capabilities: {
        general: { positionEncodings: ['utf-16'] },
        textDocument: {
            codeAction: { dynamicRegistration: false },
            completion: {
                completionItem: {
                    documentationFormat: ['markdown', 'plaintext'],
                    labelDetailsSupport: true,
                    resolveSupport: {
                        properties: ['documentation', 'detail'],
                    },
                    snippetSupport: false,
                },
            },
            definition: { linkSupport: true },
            diagnostic: {
                dynamicRegistration: false,
                relatedInformation: true,
                tagSupport: { valueSet: [1, 2] },
            },
            documentHighlight: { dynamicRegistration: false },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            implementation: { linkSupport: true },
            references: { dynamicRegistration: false },
            rename: { prepareSupport: true },
            signatureHelp: {
                signatureInformation: {
                    documentationFormat: ['markdown', 'plaintext'],
                    parameterInformation: { labelOffsetSupport: true },
                },
            },
        },
        workspace: {
            didChangeWatchedFiles: { dynamicRegistration: true },
        },
    },
    initializationOptions: {
        disablePushDiagnostics: true,
        runExternalCode: false,
        // A patch runs as a script, so it cannot import what another exports.
        userPreferences: { includeCompletionsForModuleExports: false },
    },
};
