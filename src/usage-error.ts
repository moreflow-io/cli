/**
 * The command line itself was wrong: nothing was sent to the API. It names the
 * command that shows the correct form, so the caller recovers in one step.
 */
export class CliUsageError extends Error {
  readonly helpCommand: string;

  constructor(message: string, helpCommand = 'moreflow --help') {
    super(message);
    this.name = 'CliUsageError';
    this.helpCommand = helpCommand;
  }
}
