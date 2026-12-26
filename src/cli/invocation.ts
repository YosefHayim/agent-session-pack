import { parseArgs } from 'node:util';

export const COMMAND_NAMES = [
  'scan',
  'pack',
  'restore',
  'guide',
  'list',
  'unpack',
  'open',
  'lifecycle',
  'doctor',
  'savings',
  'check',
  'init',
  'maintain',
  'preflight',
  'watch',
  'ensure-restored',
] as const;

export type CommandName = (typeof COMMAND_NAMES)[number];

export interface CliInvocation {
  readonly commandName: CommandName;
  readonly apply: boolean;
  readonly yes: boolean;
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly allProviders: boolean;
  readonly max: boolean;
  readonly provider: string | undefined;
  readonly olderThan: string | undefined;
  readonly to: string | undefined;
  readonly pollMs: string | undefined;
  readonly positionals: ReadonlyArray<string>;
  readonly execArgv: ReadonlyArray<string>;
}

export type CliRead =
  | { readonly status: 'ok'; readonly invocation: CliInvocation }
  | { readonly status: 'help'; readonly commandName: CommandName | null }
  | { readonly status: 'version' }
  | { readonly status: 'unknown-command'; readonly commandName: string }
  | { readonly status: 'bad-usage'; readonly message: string };

export function readCliInvocation(argumentList: ReadonlyArray<string>): CliRead {
  const [firstArgument] = argumentList;

  if (argumentList.length == 1 && (firstArgument == '--version' || firstArgument == '-v')) {
    return { status: 'version' };
  }

  const { ownArguments, execArgv } = splitAtDoubleDash(argumentList);

  const commandPosition = ownArguments.findIndex(function isNotFlag(argument) {
    return argument.startsWith('-') == false;
  });

  const commandWord = ownArguments[commandPosition];

  const commandName = COMMAND_NAMES.find(function isTypedCommand(knownCommandName) {
    return knownCommandName == commandWord;
  });

  if (ownArguments.includes('--help') || ownArguments.includes('-h')) {
    return { status: 'help', commandName: commandName ?? null };
  }

  if (commandWord != null && commandName == null) {
    return { status: 'unknown-command', commandName: commandWord };
  }

  const commandArguments = ownArguments.filter(function isNotCommandWord(_argument, position) {
    return position != commandPosition;
  });

  try {
    const { values: flags, positionals } = parseFlags(commandArguments);

    return {
      status: 'ok',
      invocation: {
        commandName: commandName ?? 'scan',
        apply: flags.apply == true,
        yes: flags.yes == true,
        json: flags.json == true,
        dryRun: flags['dry-run'] == true,
        allProviders: flags['all-providers'] == true,
        max: flags.max == true,
        provider: flags.provider,
        olderThan: flags['older-than'],
        to: flags.to,
        pollMs: flags['poll-ms'],
        positionals,
        execArgv,
      },
    };
  } catch (error) {
    if (error instanceof Error) {
      return { status: 'bad-usage', message: error.message };
    }

    return { status: 'bad-usage', message: 'Bad usage.' };
  }
}

function splitAtDoubleDash(argumentList: ReadonlyArray<string>): {
  readonly ownArguments: ReadonlyArray<string>;
  readonly execArgv: ReadonlyArray<string>;
} {
  const doubleDashPosition = argumentList.indexOf('--');

  if (doubleDashPosition == -1) {
    return { ownArguments: argumentList, execArgv: [] };
  }

  return {
    ownArguments: argumentList.slice(0, doubleDashPosition),
    execArgv: argumentList.slice(doubleDashPosition + 1),
  };
}

function parseFlags(argumentList: ReadonlyArray<string>) {
  return parseArgs({
    args: [...argumentList],
    strict: true,
    allowPositionals: true,
    options: {
      apply: { type: 'boolean' },
      yes: { type: 'boolean' },
      json: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'all-providers': { type: 'boolean' },
      max: { type: 'boolean' },
      provider: { type: 'string' },
      'older-than': { type: 'string' },
      to: { type: 'string' },
      'poll-ms': { type: 'string' },
    },
  });
}

export function rewriteCommandFlagAliases(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  const [runtimePath, entrypointPath, firstArgument, ...remainingArguments] = argv;

  if (runtimePath == null || entrypointPath == null || firstArgument == null) {
    return argv;
  }

  if (firstArgument == '--') {
    return [runtimePath, entrypointPath, ...remainingArguments];
  }

  const aliasedCommand = COMMAND_NAMES.find(function isTypedAsFlag(commandName) {
    return commandName != 'ensure-restored' && firstArgument == `--${commandName}`;
  });

  if (aliasedCommand == null) {
    return argv;
  }

  return [runtimePath, entrypointPath, aliasedCommand, ...remainingArguments];
}
