#!/usr/bin/env node
import { needsAction, parseArgs, UsageError, type ParsedArgs } from './args.js'
import { feedSecret, type SecretState } from './secret-input.js'
import {
  EXIT_ERROR,
  EXIT_FINDINGS,
  HELP,
  runMap,
  runRestore,
  runScan,
  runMapsAdopt,
  runScrub,
  type Io,
} from './commands.js'
import { commandHelp } from './flags.js'
import {
  runLogin,
  runLogout,
  runWhoami,
  runMapsList,
  runMapsPull,
  runMapsPush,
  runMapsRm,
  runMapsUpdate,
  runTeamUnlock,
  runTeamLock,
  runTeamTrust,
  runKeysFingerprint,
  runVaultUnlock,
  runVaultLock,
  runProjectsList,
  runProjectsUse,
  runRulesPull,
  teamLayerFor,
  teamNamespaceForScrub,
} from './cloud-commands.js'
import { resolveMapPath, StoreRefusal } from './store.js'
import { guardHint } from './guard-hint.js'
import { createInterface } from 'node:readline'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { VERSION } from './version.js'

export { VERSION }

/** Testable entry point: everything that touches the process is injected. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  let args
  try {
    args = parseArgs(argv)
  } catch (err) {
    if (err instanceof UsageError) {
      const who = err.command ? `veilio ${err.command}` : 'veilio'
      // A line of flags with no command gets the general help with the error,
      // so the reader sees the commands those flags belong to.
      const tail = err.showHelp ? `\n${HELP}` : `\nRun "veilio --help" for usage.\n`
      io.stderr(`${who}: ${err.message}\n${tail}`)
      return EXIT_ERROR
    }
    throw err
  }
  // Spec 070: only with a real environment - an Io without one (a test, an embedder) gets no hint.
  if (io.env && !args.quiet) {
    const hint = guardHint('cli', io.env, io.home)
    if (hint) io.stderr(`${hint}\n`)
  }
  return run(args, io)
}

/**
 * Run parsed arguments. Separate from \`main\` so a test can hand it \`args\`
 * wrapped in a Proxy and see every field each command reads.
 */
export async function run(args: ParsedArgs, io: Io): Promise<number> {
  try {
    switch (args.command) {
      case 'help':
        io.stdout(args.helpTopic ? commandHelp(args.helpTopic) : HELP)
        return 0
      case 'version':
        io.stdout(`${VERSION}\n`)
        return 0
      case 'scrub':
        return await runScrub(args, io, () => teamNamespaceForScrub(io.home, io.env))
      case 'restore':
        return await runRestore(args, io, (missing) => teamLayerFor(io.home, missing, io.env))
      case 'scan':
        return await runScan(args, io)
      case 'map':
        return await runMap(args, io)
      case 'login':
        return await runLogin(args.instance, io, { device: args.device })
      case 'logout':
        return await runLogout(io)
      case 'whoami':
        return runWhoami(io)
      case 'maps': {
        // Resolved only by the actions that use the local map, so that
        // \`--map\` is read exactly where the flag table gives it.
        const mapPath = (): string => resolveMapPath(args.mapPath, io.cwd)
        switch (args.mapsAction) {
          case 'list':
            return await runMapsList(io)
          case 'pull':
            return await runMapsPull(args.files[0] ?? null, mapPath(), io, { force: args.force })
          case 'push':
            return await runMapsPush(args.files[0] ?? null, mapPath(), io, args.team)
          case 'update':
            return await runMapsUpdate(args.files[0] ?? null, mapPath(), io, {
              allowDrop: args.allowDrop,
            })
          case 'rm':
            return await runMapsRm(args.files[0] ?? null, io)
          case 'adopt':
            return await runMapsAdopt(mapPath(), io, { yes: args.yes })
          default:
            io.stderr(`veilio: ${needsAction('maps')}\n`)
            return EXIT_ERROR
        }
      }
      case 'team': {
        switch (args.teamAction) {
          case 'unlock':
            return await runTeamUnlock(
              io,
              args.days ?? undefined,
              resolveMapPath(args.mapPath, io.cwd),
              args.forgetRefused
            )
          case 'lock':
            return runTeamLock(io)
          case 'trust':
            return await runTeamTrust(args.files[0] ?? null, args.files[1] ?? null, io)
          default:
            io.stderr(`veilio: ${needsAction('team')}\n`)
            return EXIT_ERROR
        }
      }
      case 'vault': {
        switch (args.vaultAction) {
          case 'unlock':
            return await runVaultUnlock(io, args.days ?? undefined)
          case 'lock':
            return runVaultLock(io)
          default:
            io.stderr(`veilio: ${needsAction('vault')}\n`)
            return EXIT_ERROR
        }
      }
      case 'guard': {
        const { runGuardInstall, runGuardUninstall } = await import('./guard-install.js')
        switch (args.guardAction) {
          case 'install':
            return await runGuardInstall(
              { agent: args.agent, acceptUnverified: args.acceptUnverified },
              io
            )
          case 'uninstall':
            return await runGuardUninstall({ agent: args.agent }, io)
          case 'status': {
            const { runGuardStatus } = await import('./guard-status.js')
            return runGuardStatus(io)
          }
          default:
            io.stderr(`veilio: ${needsAction('guard')}\n`)
            return EXIT_ERROR
        }
      }
      case 'keys':
        if (args.keysAction === 'fingerprint') return await runKeysFingerprint(io)
        io.stderr(`veilio: ${needsAction('keys')}\n`)
        return EXIT_ERROR
      case 'projects':
        if (args.projectsAction === 'use') return await runProjectsUse(args.files[0] ?? null, io)
        return await runProjectsList(io)
      case 'rules':
        if (args.rulesAction === 'pull') return await runRulesPull(io)
        io.stderr(`veilio: ${needsAction('rules')}\n`)
        return EXIT_ERROR
    }
  } catch (err) {
    io.stderr(`veilio: ${err instanceof Error ? err.message : String(err)}\n`)
    // A store refused for what it is (tracked, a link) stops the pipeline like a finding.
    return err instanceof StoreRefusal ? EXIT_FINDINGS : EXIT_ERROR
  }
}

// A piped/scripted session (no TTY) commonly delivers every line in ONE data
// chunk — `echo "email\npassword" | veilio login`, or any single-`input`
// spawn. `readline.Interface` parses every complete line out of a chunk
// synchronously as that chunk arrives, emitting one 'line' event per line
// BEFORE returning control to the event loop — so if the first line's
// `question()` callback resolves a promise and only THEN (on a later
// microtask) calls `question()` again for the next line, that second line's
// 'line' event already fired with no listener attached to catch it and is
// simply dropped. `question()` recreating the interface per call has the
// same failure one layer up: a fresh interface attaches to an
// already-ended stream with nothing left to read, and its `question()`
// never answers — with nothing else keeping the event loop alive, the
// process just exits 0 having attempted nothing.
//
// The fix: one interface for the whole process's non-TTY prompts, with a
// PERMANENT 'line' listener attached from the moment stdin starts flowing,
// so a line that arrives before anything is waiting for it is queued
// instead of dropped.
let pipedInterface: ReturnType<typeof createInterface> | undefined
const pipedQueuedLines: string[] = []
const pipedWaiters: Array<(line: string) => void> = []

function ensurePipedInterface(): void {
  if (pipedInterface) return
  pipedInterface = createInterface({ input: process.stdin, output: process.stderr })
  pipedInterface.on('line', (line) => {
    const waiter = pipedWaiters.shift()
    if (waiter) waiter(line)
    else pipedQueuedLines.push(line)
  })
  // EOF with a prompt still pending (fewer lines piped than the command
  // asked for) resolves it to '' rather than hanging forever — matches the
  // existing "no email/password given" handling in the callers.
  pipedInterface.on('close', () => {
    let waiter: ((line: string) => void) | undefined
    while ((waiter = pipedWaiters.shift())) waiter('')
  })
}

function readPipedLine(label: string): Promise<string> {
  process.stderr.write(label)
  ensurePipedInterface()
  const queued = pipedQueuedLines.shift()
  if (queued !== undefined) return Promise.resolve(queued)
  return new Promise((resolvePromise) => pipedWaiters.push(resolvePromise))
}

/** Read one line from the terminal. */
function readLine(label: string): Promise<string> {
  if (!process.stdin.isTTY) return readPipedLine(label)
  // A TTY closes and recreates the interface per prompt — safe there
  // because a human necessarily delivers each line in its own chunk (typed,
  // then Enter), so the drop above never has a second buffered line to lose
  // — and closing hands raw stdin control back cleanly to `readSecret`'s
  // manual raw-mode path for the password prompt that follows.
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  return new Promise((resolvePromise) => {
    rl.question(label, (answer) => {
      rl.close()
      resolvePromise(answer)
    })
  })
}

/**
 * Read a line without echoing it.
 *
 * The prompt goes to stderr, not stdout, for the same reason every other message
 * in this CLI does: stdout is the pipe, and a password prompt appearing in
 * `veilio scrub x.ts | pbcopy` would be a bug. The echo is suppressed by putting
 * the TTY in raw mode; without a TTY there is nothing to suppress and the line
 * is read normally, which is what a scripted `echo pw | veilio login` needs.
 */
function readSecret(label: string): Promise<string> {
  if (!process.stdin.isTTY) return readLine(label)
  process.stderr.write(label)
  return new Promise((resolvePromise, rejectPromise) => {
    const stdin = process.stdin
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let state: SecretState = { value: '', done: false, cancelled: false }
    const done = (err?: Error): void => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener('data', onData)
      process.stderr.write('\n')
      if (err) rejectPromise(err)
      else resolvePromise(state.value)
    }
    const onData = (chunk: string): void => {
      // Pasted text arrives wrapped in bracketed-paste markers, which
      // `feedSecret` drops along with any other escape sequence.
      state = feedSecret(state, chunk)
      // Ctrl-C must still abort, or raw mode traps the terminal.
      if (state.cancelled) return done(new Error('cancelled'))
      if (state.done) return done()
    }
    stdin.on('data', onData)
  })
}

/** Stdin as it arrives (`scan --blobs`: git's blob stream holds any byte). */
async function* readStdinBytes(): AsyncIterable<Buffer> {
  // A TTY with no piped input would hang forever waiting for EOF. Fail with
  // usage guidance instead of appearing to freeze.
  if (process.stdin.isTTY) throw new Error('no input — pass a file or pipe to stdin')
  for await (const chunk of process.stdin) yield chunk as Buffer
}

/** Stdin as text: its bytes, decoded as UTF-8. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of readStdinBytes()) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Was this file run as a program, or imported?
 *
 * The obvious form of this check — comparing `import.meta.url` to
 * `file://${process.argv[1]}` — is wrong in the one way that matters, and it
 * shipped: npm installs a binary as a SYMLINK in `node_modules/.bin`, so
 * `argv[1]` is the link while `import.meta.url` is the file it resolves to. The
 * two never match, the branch below never runs, and `veilio --version` prints
 * nothing and exits 0. Installed fine, did nothing, said nothing.
 *
 * `realpathSync` resolves the link. `pathToFileURL` handles the rest of what
 * string interpolation got wrong: a path containing a space or any non-ASCII
 * character needs percent-encoding, and a Windows path needs `file:///C:/...`
 * rather than `file://C:\...`.
 *
 * Wrapped because `argv[1]` may name something unstattable — `node --eval`, or a
 * file deleted mid-run. Not a program then, which is the safe reading.
 */
function invokedAsProgram(): boolean {
  const argv1 = process.argv[1]
  if (argv1 === undefined) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(argv1)).href
  } catch {
    return false
  }
}

if (invokedAsProgram()) {
  const io: Io = {
    cwd: process.cwd(),
    stdin: readStdin,
    stdinBytes: readStdinBytes,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    prompt: readLine,
    password: readSecret,
    env: process.env,
  }
  main(process.argv.slice(2), io).then(
    (code) => {
      process.exitCode = code
    },
    (err: unknown) => {
      process.stderr.write(`veilio: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exitCode = EXIT_ERROR
    }
  )
}
