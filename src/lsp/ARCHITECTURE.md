# Language server architecture

`shoreline-lsp` gives the editor its errors, completions, hovers, renames,
refactors and formatting, and compiles each patch that is run. It speaks LSP,
the standard protocol between editors and language tools. TypeScript 7's `tsc`
knows types but not Shoreline, so the server shows it a TypeScript version of
the patch and turns each answer back into one about the patch.

**Covers:** `src/lsp/`, `src/main/languageService/`, `src/renderer/components/monaco/languageServer/`

[The language page](../lang/ARCHITECTURE.md) covers parsing, **lowering**
(writing a patch as TypeScript) and the **span map**, which ties lowered code to
the patch text it came from.

## Processes

```
Monaco ── LSP over a MessagePort ── shoreline-lsp ─┬─ LSP over stdio ─── tsc
                                          │        └─ API session ────── (same tsc)
main ──── start, ping, state, compile ────┘
```

- **Main** starts the server (`entry.ts`) in an Electron utility process
  (`src/main/languageService/supervisor.ts`). It pings the server and restarts
  it after a crash or a hang. After too many failures in a short time it stops,
  and the editor offers a retry.
- **The connection** is a `MessagePort` pair that main makes, giving one end to
  the server and one to the renderer, so editor requests never pass through
  main. After a restart,
  `src/renderer/components/monaco/languageServer/languageClient.ts` starts a new
  client on a new port.
- **State** the server cannot find out itself comes from main as messages
  (`protocol.ts`): the declarations of everything a patch can call, module
  schemas, formatting settings, MIDI inputs, workspace files, and what the last
  run chose. Main remembers the latest of each and sends them to every new
  server.
- **tsc** is the server's child process. `tscBridge.ts` keeps one running
  (`tscProcess.ts`), and gives a new one the open files again. Requests wait
  while it starts or restarts. After repeated crashes, or if it cannot run, they
  fail at once.

## What tsc sees

The server makes a temporary folder (`sessionDir.ts`) holding a TypeScript
config, the DSL's declarations and a small prelude for the names that lowering
adds. Patches are never written there: tsc holds each one's lowered code in
memory, as an open file.

There are two ways to ask tsc:

- **LSP requests**, such as hover or completion (`tscQuery.ts`).
- **The API session** (`checker.ts`), for what LSP has no request for, such as a
  value's type. tsc takes in edits only when it answers an LSP request, so
  `checker.ts` makes one first, and then checks that the snapshot holds the code
  it expects.

## From a keystroke to an error

1. The client sends the edit. `documentStore.ts` applies it, parses, checks and
   lowers the whole patch, and gives tsc the new code.
2. The code around a `:=` can expect a type of its value. The server reads these
   types from tsc (`expectedTypeReader.ts`) and, if they changed, lowers the
   same text again with them. Requests that read types wait for this.
3. The editor asks for errors after a short pause in typing
   (`src/renderer/components/monaco/languageServer/middleware.ts`).
4. `diagnostics.ts` gathers the language's own errors, control errors, tsc's
   errors, and track errors that need types, such as a soloed bus or a sound
   from a list in a group of pictures (`trackSemantics.ts`), or a const of options
   that the track does not take (`trackOptionChecks.ts`). tsc finds such an option
   only where it is written in the call. To tsc, the name of a picture whose line does
   not show its kind is a sound, so a track made from one takes its kind from that
   picture.
5. `tscDiagnostics.ts` maps tsc's errors to the patch and drops those that one
   of the patch's own already covers. `tscMessages.ts` takes generated names out
   and rewords errors about buses, sends, pictures in a list of sounds, `.track()`
   options that the track does not take, a file's sound read from a picture
   track's name, members of `$v` and of pictures in `MISSING_MEMBERS`
   (`src/lang/videoErrors.ts`), and tracks whose kind does not show.
   `pictureOptionMessages.ts` words a wrong value of a picture's option, or of
   `$v.setMainOpacity`, as the run does, and `videoCallMessages.ts` what `$v.src`,
   `$v.group` and `$v.setEndOfChainCb` cannot take.

If tsc stops during a check, the check starts over. If tsc cannot run, the
patch's own errors still show.

## From a hover to its answer

1. `server.ts` waits for the `:=` types to settle, then calls `hover.ts`. A `:=`
   name gets its type from the API session; anything else goes on to step 2.
2. The cursor is mapped through the span map into the lowered code. Each mapped
   piece lists the features it answers; elsewhere there is no answer.
3. tsc answers about the lowered code, and the range it gives is mapped back.
4. `docRewriter.ts` turns links to DSL names into links that open the Docs
   panel. It finds the page in the **docs index**, which main builds with the
   declarations. Go to definition uses it too.

Completion takes the same path, and also leaves out what a patch cannot use,
such as imports and generated names.

## Who answers

| Answer comes from      | For                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| The patch's text alone | Syntax errors, formatting, groups and numbers of pictures in labels and `$v.src`                    |
| What main sent         | Sample paths (`assetCompletions.ts`), MIDI devices (`midiCompletions.ts`)                           |
| tsc over LSP           | Most hovers and completions, signature help, definitions, references, rename, outline, folding      |
| tsc's API session      | A `:=` name's type, track kinds, refactors, most control fixes; inlay hints, with the run's choices |

A completion can join the server's items with tsc's, and keeps its own if tsc
fails.

## Edits

How much is proven depends on the edit:

- **Refactors** (`extractRefactors.ts`, `inlineVariable.ts`) are tried first.
  `editCheck.ts` parses, validates and lowers the edited patch, and has tsc
  check it in a temporary copy of the file. A refactor that adds an error is not
  offered. Inlining also has tsc confirm every use of the name.
- **Rename** takes its edits from tsc, maps them back, and refuses a name the
  patch does not declare or a new name that cannot be written there.
- **Quick fixes** (`quickFixes.ts`, `controlFixes/`) fix spelling and pattern
  quotes, or put a control in place of a value and back. A slider becomes a `$c`
  of its value, or the number itself as an option of a picture's `.track()` or in
  `$v.setMainOpacity`, where a signal would take the place of the mixer's
  control. One that adds a syntax error is not offered; the result is not
  type-checked.
- **Formatting** (`formatting.ts`) runs Prettier and keeps the output only if it
  parses as the same program with the same comments.

## Compiling a run

Main validates and lowers the patch (`src/main/dsl/patchExecution.ts`) and sends
the result to the server, where `runtimeCompiler.ts` has tsc's API write
JavaScript and a source map. This finds syntax errors, never type errors, so a
patch with type errors can still run.

`src/main/languageService/compileRequests.ts` holds a request while the server
starts or restarts. One lost with its server goes to the next, once; losing that
one too, or waiting too long, fails the run. Inside the server, `tscBridge.ts`
does the same with a tsc that stops or gets stuck.

## Staleness and cancellation

- `server.ts` answers about one version of the text. If it changes meanwhile,
  the request fails with `ContentModified`. If only the lowered code changed, a
  request that reads it runs again.
- Cancelling a request, or losing its client, aborts it and tells tsc to stop.
- The editor holds a rename or code action to the version it was made for, as a
  menu can stay open while the text changes
  (`src/renderer/components/monaco/languageServer/codeActionGuard.ts`).
- If typing overtakes a completion, the client asks again
  (`src/renderer/components/monaco/languageServer/completionsWhileTyping.ts`).
- What a run chose is followed through later edits, and dropped where its text
  has changed.

## Rules

- **Positions cross only through the span map.** Lowered code has text the patch
  lacks, so an offset used on the wrong side points at other code.
- **Generated names never reach the user.** The user never wrote them, so they
  make no sense in a message.
- **Syntax belongs in `src/lang/`**, so that the server, main and the panels
  read a patch the same way. Checks that need types belong here.
- **Use one document state for a whole answer.** `documentStore.ts` replaces the
  state on each change; mixing two gives positions in different texts.
- **Reach the API through `checker.ts`.** A direct call can read the text from
  before the last edit.
- **Check an edit before offering it.** A refactor promises the same patch, so it
  must pass `editCheck.ts`; a quick fix must at least add no syntax error.
- **Main must remember any new state it sends.** Otherwise a restarted server
  works without it.
