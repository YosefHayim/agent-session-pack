import type { ProviderAdapter } from '../providers/types.js';

export interface PromptOption<Choice extends string> {
  readonly value: Choice;
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
}

interface PromptSpinner {
  start: (message?: string) => void;
  stop: (message?: string) => void;
  message: (message?: string) => void;
  error: (message?: string) => void;
}

export interface TextQuestion {
  readonly message: string;
  readonly initialValue?: string;
  readonly placeholder?: string;
  readonly validate?: (answer: string | undefined) => string | undefined;
}

export interface PromptAdapter {
  intro: (title?: string) => void;
  note: (message?: string, title?: string) => void;
  outro: (message?: string) => void;
  cancel: (message?: string) => void;
  isCancel: (answer: unknown) => answer is symbol;
  select: <Choice extends string>(question: {
    readonly message: string;
    readonly options: ReadonlyArray<PromptOption<Choice>>;
    readonly initialValue?: Choice;
  }) => Promise<Choice | symbol>;
  multiselect: <Choice extends string>(question: {
    readonly message: string;
    readonly options: ReadonlyArray<PromptOption<Choice>>;
    readonly initialValues?: ReadonlyArray<Choice>;
    readonly required?: boolean;
  }) => Promise<ReadonlyArray<Choice> | symbol>;
  text: (question: TextQuestion) => Promise<string | symbol>;
  confirm: (question: {
    readonly message: string;
    readonly active?: string;
    readonly inactive?: string;
    readonly initialValue?: boolean;
  }) => Promise<boolean | symbol>;
  spinner: () => PromptSpinner;
}

export interface InteractiveCliRequest {
  readonly home?: string;
  readonly now?: Date;
  readonly olderThanMs?: number;
  readonly prompts?: PromptAdapter;
  readonly providers?: ReadonlyArray<ProviderAdapter>;
}

interface SpinnerTaskRequest<Produced> {
  readonly prompts: PromptAdapter;
  readonly startMessage: string;
  readonly stopMessage: string;
  readonly task: () => Promise<Produced>;
}

export async function runWithSpinner<Produced>(
  request: SpinnerTaskRequest<Produced>,
): Promise<Produced> {
  const spinner = request.prompts.spinner();
  spinner.start(request.startMessage);

  try {
    const produced = await request.task();
    spinner.stop(request.stopMessage);
    return produced;
  } catch (error) {
    spinner.error('Operation failed.');
    throw error;
  }
}
