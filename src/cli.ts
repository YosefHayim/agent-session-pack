#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runNamedCommand } from './cli/commands.js';
import { createCommandUsage } from './cli/help.js';
import { type CliRead, readCliInvocation, rewriteCommandFlagAliases } from './cli/invocation.js';
import { canRunInteractiveCli, runInteractiveCli } from './cli/main-menu.js';
import { readPackageVersion } from './cli/package-version.js';
import { type CommandExit, EXIT_CODES } from './shared/exit-codes.js';

const modulePath = fileURLToPath(import.meta.url);

if (isCliEntrypoint(process.argv[1], modulePath)) {
  const argv = rewriteCommandFlagAliases(process.argv);
  const commandExit = await runCli(argv);
  process.exitCode = commandExit.exitCode;
}

// npm starts the CLI through a link in its bin folder, so both paths are resolved first.
export function isCliEntrypoint(
  entrypointPath: string | undefined,
  modulePath: string,
  realpath: (filePath: string) => string = realpathSync,
): boolean {
  if (entrypointPath == null) {
    return false;
  }

  return realpath(entrypointPath) == realpath(modulePath);
}

async function runCli(argv: ReadonlyArray<string>): Promise<CommandExit> {
  const canShowMenu = canRunInteractiveCli({
    argv,
    stdinIsTty: process.stdin.isTTY == true,
    stdoutIsTty: process.stdout.isTTY == true,
  });

  try {
    if (canShowMenu) {
      return await runInteractiveCli();
    }

    const cliRead = readCliInvocation(argv.slice(2));

    return await answerCliRead(cliRead);
  } catch (error) {
    console.error(error);
    return { exitCode: EXIT_CODES.failed };
  }
}

async function answerCliRead(cliRead: CliRead): Promise<CommandExit> {
  switch (cliRead.status) {
    case 'ok':
      return runNamedCommand(cliRead.invocation);
    case 'help':
      process.stdout.write(createCommandUsage(cliRead.commandName));
      return { exitCode: EXIT_CODES.success };
    case 'version':
      console.log(readPackageVersion());
      return { exitCode: EXIT_CODES.success };
    case 'unknown-command':
      process.stdout.write(createCommandUsage(null));
      process.stderr.write(`Unknown command: ${cliRead.commandName}\n`);
      return { exitCode: EXIT_CODES.wrongUsage };
    case 'bad-usage':
      process.stdout.write(createCommandUsage(null));
      process.stderr.write(`${cliRead.message}\n`);
      return { exitCode: EXIT_CODES.wrongUsage };
  }
}
