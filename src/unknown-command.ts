import { commandNames } from './help.js';
import { callCommand, describeCommand, findCommand, type InvocationTarget } from './suggested-command.js';
import { CliUsageError } from './usage-error.js';

const operationIdPattern = /^[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)+$/u;
const wordPattern = /^\p{L}+$/u;

/** The usage error for a word that is no command; its next step is always a read, never the operation itself. */
export function unknownCommandError(command: string, rest: readonly string[], target: InvocationTarget): CliUsageError {
  if (operationIdPattern.test(command)) {
    return new CliUsageError(
      `${command} looks like an operation ID, not a command. Run it with ${callCommand(command, {}, target)}.`,
      describeCommand(command, target)
    );
  }
  const words = command === 'search' ? rest : [command, ...rest];
  if (rest.length > 0 && words.every((word) => wordPattern.test(word))) {
    const search = findCommand(words.join(' '), target);
    return new CliUsageError(`Unknown command ${command}. Search the operations with ${search}.`, search);
  }
  return new CliUsageError(`Unknown command ${command}. Commands: ${commandNames.join(', ')}.`);
}
