import type { ApiJsonValue } from '@moreflow/api/transport';
import type { CliIo } from './io.js';
import { CliUsageError } from './usage-error.js';

const inputForms =
  'Pass the input as one JSON object: inline (\'{"limit":5}\'), from a file (@input.json) or from stdin (-).';

function isJsonObject(value: unknown): value is Record<string, ApiJsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function inputText(argument: string, io: CliIo, helpCommand: string): Promise<string> {
  if (argument === '-') return io.readStdin();
  if (!argument.startsWith('@')) return argument;
  const path = argument.slice(1);
  try {
    return await io.readFile(path);
  } catch (cause) {
    throw new CliUsageError(
      `Cannot read the input file ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      helpCommand
    );
  }
}

/**
 * Reads an operation's input. It is always one JSON object with the exact
 * property names of the operation contract, so the CLI needs no schema to
 * type a value and its own options can never collide with an input property.
 */
export async function readOperationInput(
  argument: string | undefined,
  io: CliIo,
  helpCommand: string
): Promise<Record<string, ApiJsonValue>> {
  if (argument === undefined) return {};
  const text = await inputText(argument, io, helpCommand);
  if (text.trim().length === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new CliUsageError(
      `The input is not valid JSON (${cause instanceof Error ? cause.message : String(cause)}). ${inputForms}`,
      helpCommand
    );
  }
  if (!isJsonObject(value)) {
    throw new CliUsageError(`The input must be a JSON object. ${inputForms}`, helpCommand);
  }
  return value;
}
