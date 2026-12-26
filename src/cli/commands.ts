import { runLifecycleCommand } from '../lifecycle/lifecycle-command.js';
import { runMaintainCommand } from '../lifecycle/maintain-command.js';
import { runPreflightCommand } from '../lifecycle/preflight-command.js';
import { runWatchCommand } from '../lifecycle/watch-command.js';
import { runPackCommand } from '../pack/command.js';
import { askApplyConfirmation } from '../prompts/apply-confirmation.js';
import { selectProviders } from '../providers/all.js';
import {
  runEnsureRestoredCommand,
  runOpenCommand,
  runRestoreCommand,
} from '../restore/commands.js';
import { runUnpackCommand } from '../restore/unpack-command.js';
import { runSavingsCommand } from '../savings/command.js';
import { runListCommand } from '../scan/list-command.js';
import { runScanCommand } from '../scan/scan-command.js';
import { runInitCommand } from '../setup/init-command.js';
import { type CommandExit, EXIT_CODES } from '../shared/exit-codes.js';
import { runDoctorCommand } from './doctor.js';
import { COMMANDS_THAT_CHANGE_FILES_WITHOUT_APPLY, runGuideCommand } from './guide.js';
import type { CliInvocation } from './invocation.js';

export async function runNamedCommand(invocation: CliInvocation): Promise<CommandExit> {
  const { json, provider } = invocation;
  const [firstPositional] = invocation.positionals;
  const { isProviderUnknown } = selectProviders(provider);

  // Checked here so a mistyped name never reaches an apply question.
  if (isProviderUnknown) {
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  const dryRunRefusal = findDryRunRefusal(invocation);

  if (dryRunRefusal != null) {
    process.stderr.write(`${dryRunRefusal} Nothing changed.\n`);
    return { exitCode: EXIT_CODES.wrongUsage };
  }

  switch (invocation.commandName) {
    case 'scan':
      return runScanCommand({ provider, json });
    case 'list':
      return runListCommand({ provider, json });
    case 'pack':
      return confirmAndPack(invocation);
    case 'unpack':
      return confirmAndUnpack(invocation);
    case 'restore':
      return runRestoreCommand({ json, provider, selector: firstPositional, to: invocation.to });
    case 'open':
      return runOpenCommand({ json, provider, session: firstPositional });
    case 'ensure-restored':
      return runEnsureRestoredCommand({ json, provider, session: firstPositional });
    case 'guide':
      return runGuideCommand({ json });
    case 'doctor':
      return runDoctorCommand({ json });
    case 'savings':
    case 'check':
      return runSavingsCommand({ provider, json });
    case 'init':
      return runInitCommand({ apply: invocation.apply, json });
    case 'lifecycle':
      return runLifecycleCommand({ action: firstPositional, json });
    case 'maintain':
      return confirmAndMaintain(invocation);
    case 'preflight':
      return runPreflightCommand({
        json,
        provider,
        passthroughArgv: pickProviderArguments(invocation),
      });
    case 'watch':
      return runWatchCommand({
        provider,
        json,
        pollMs: invocation.pollMs,
        execArgv: invocation.execArgv,
      });
  }
}

function findDryRunRefusal(invocation: CliInvocation): string | null {
  if (invocation.dryRun == false) {
    return null;
  }

  let typedCommand: string = invocation.commandName;

  if (invocation.commandName == 'lifecycle') {
    const [lifecycleAction = ''] = invocation.positionals;
    typedCommand = `lifecycle ${lifecycleAction.trim().toLowerCase()}`;
  }

  const hasNoPreview = COMMANDS_THAT_CHANGE_FILES_WITHOUT_APPLY.some(
    function isTypedCommand(warning) {
      return warning.command == typedCommand;
    },
  );

  if (hasNoPreview) {
    return `"${typedCommand}" has no preview, so it can't run with --dry-run.`;
  }

  if (invocation.apply) {
    return 'Choose --dry-run or --apply, not both.';
  }

  return null;
}

function pickProviderArguments(invocation: CliInvocation): ReadonlyArray<string> {
  if (invocation.execArgv.length > 0) {
    return invocation.execArgv;
  }

  return invocation.positionals;
}

async function confirmAndPack(invocation: CliInvocation): Promise<CommandExit> {
  let confirmed: boolean | undefined = false;

  // --max is preview only, so --max --apply is refused without asking.
  if (invocation.max == false || invocation.apply == false) {
    confirmed = await askApplyConfirmation({
      action: 'Pack cold sessions for the selected providers',
      apply: invocation.apply,
      json: invocation.json,
      yes: invocation.yes,
    });
  }

  return runPackCommand({
    allProviders: invocation.allProviders,
    provider: invocation.provider,
    max: invocation.max,
    olderThan: invocation.olderThan,
    dryRun: invocation.dryRun,
    apply: invocation.apply,
    json: invocation.json,
    yes: invocation.yes,
    confirmed,
  });
}

async function confirmAndUnpack(invocation: CliInvocation): Promise<CommandExit> {
  const confirmed = await askApplyConfirmation({
    action: 'Restore archived sessions for the selected providers',
    apply: invocation.apply,
    json: invocation.json,
    yes: invocation.yes,
  });

  return runUnpackCommand({
    allProviders: invocation.allProviders,
    apply: invocation.apply,
    confirmed,
    json: invocation.json,
    provider: invocation.provider,
    yes: invocation.yes,
  });
}

async function confirmAndMaintain(invocation: CliInvocation): Promise<CommandExit> {
  const confirmed = await askApplyConfirmation({
    action: 'Pack cold sessions for continuous storage maintenance',
    apply: invocation.apply,
    json: invocation.json,
    yes: invocation.yes,
  });

  return runMaintainCommand({
    apply: invocation.apply,
    confirmed,
    dryRun: invocation.dryRun,
    json: invocation.json,
    provider: invocation.provider,
    yes: invocation.yes,
  });
}
