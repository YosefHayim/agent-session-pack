import { createInterface } from 'node:readline/promises';
import type { PromptAdapter, PromptOption, TextQuestion } from './adapter.js';

const CANCELLED_ANSWER = Symbol('cancelled');

export const terminalPromptAdapter: PromptAdapter = {
  cancel: writeErrorLine,
  confirm: askConfirm,
  intro: writeLine,
  isCancel: isCancelledAnswer,
  multiselect: askMultiselect,
  note: writeNote,
  outro: writeLine,
  select: askSelect,
  spinner: createSpinner,
  text: askText,
};

export async function askTerminalLine(message: string): Promise<string | null> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });

  try {
    return await terminal.question(message);
  } catch (error) {
    console.error({ message, error });
    return null;
  } finally {
    terminal.close();
  }
}

export function isYes(answer: string): boolean {
  return answer.trim().toLowerCase() == 'y';
}

function isCancelledAnswer(answer: unknown): answer is symbol {
  return answer == CANCELLED_ANSWER;
}

function writeLine(message?: string): void {
  if (message != null) {
    process.stdout.write(`${message}\n`);
  }
}

function writeErrorLine(message?: string): void {
  if (message != null) {
    process.stderr.write(`${message}\n`);
  }
}

function writeNote(message?: string, title?: string): void {
  writeLine(title);
  writeLine(message);
}

async function askSelect<Choice extends string>(question: {
  readonly message: string;
  readonly options: ReadonlyArray<PromptOption<Choice>>;
}): Promise<Choice | symbol> {
  const enabledOptions = listEnabledOptions(question.options);
  writeLine(question.message);
  writeNumberedOptions(enabledOptions);

  const answer = await askTerminalLine('> ');

  if (answer == null) {
    return CANCELLED_ANSWER;
  }

  const pickedOption = findOptionByNumber(answer, enabledOptions);

  if (pickedOption == null) {
    return CANCELLED_ANSWER;
  }

  return pickedOption.value;
}

async function askMultiselect<Choice extends string>(question: {
  readonly message: string;
  readonly options: ReadonlyArray<PromptOption<Choice>>;
  readonly required?: boolean;
}): Promise<ReadonlyArray<Choice> | symbol> {
  const enabledOptions = listEnabledOptions(question.options);
  writeLine(question.message);
  writeLine('Enter numbers separated by commas.');
  writeNumberedOptions(enabledOptions);

  const answer = await askTerminalLine('> ');

  if (answer == null) {
    return CANCELLED_ANSWER;
  }

  const pickedValues: Choice[] = [];

  for (const typedNumber of answer.split(',')) {
    const pickedOption = findOptionByNumber(typedNumber, enabledOptions);

    if (pickedOption != null) {
      pickedValues.push(pickedOption.value);
    }
  }

  if (question.required == true && pickedValues.length == 0) {
    return CANCELLED_ANSWER;
  }

  return pickedValues;
}

function listEnabledOptions<Choice extends string>(
  options: ReadonlyArray<PromptOption<Choice>>,
): ReadonlyArray<PromptOption<Choice>> {
  return options.filter(function isEnabled(option) {
    return option.disabled != true;
  });
}

function writeNumberedOptions(options: ReadonlyArray<PromptOption<string>>): void {
  for (const [index, option] of options.entries()) {
    writeLine(`${index + 1}. ${option.label}`);
  }
}

function findOptionByNumber<Choice extends string>(
  typedNumber: string,
  options: ReadonlyArray<PromptOption<Choice>>,
): PromptOption<Choice> | undefined {
  const optionNumber = Number(typedNumber.trim());

  return options[optionNumber - 1];
}

async function askText(question: TextQuestion): Promise<string | symbol> {
  const placeholder = question.placeholder ?? '';
  const promptLine = `${question.message} ${placeholder}`.trimEnd();
  const answer = await askTerminalLine(`${promptLine} `);

  if (answer == null) {
    return CANCELLED_ANSWER;
  }

  const problem = question.validate?.(answer);

  if (problem == null) {
    return answer;
  }

  writeLine(problem);
  return askText(question);
}

async function askConfirm(question: { readonly message: string }): Promise<boolean | symbol> {
  const answer = await askTerminalLine(`${question.message} [y/N] `);

  if (answer == null) {
    return CANCELLED_ANSWER;
  }

  return isYes(answer);
}

function createSpinner() {
  return {
    start: writeErrorLine,
    stop: writeErrorLine,
    message: writeErrorLine,
    error: writeErrorLine,
  };
}
