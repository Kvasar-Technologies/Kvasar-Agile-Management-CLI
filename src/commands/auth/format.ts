import type { Command } from 'commander';
import { formatOutput } from '../../utils/output.js';

export type AuthOutputFormat = 'json' | 'pretty' | 'text';

export interface AuthOutputOptions {
  output?: string;
  pretty?: boolean;
  json?: boolean;
  quiet?: boolean;
}

function getRootCommand(command: Command): Command {
  let current: Command = command;
  while (current.parent) {
    current = current.parent;
  }
  return current;
}

/**
 * Merge local + global Commander options while ignoring the root program's
 * default `--output json` value when the user did not explicitly pass it.
 * This lets legacy commands keep their text default and new commands choose
 * their own default (JSON for auth status/login --headless/register).
 */
export function getAuthCommandOptions<T extends Record<string, any>>(command: Command): T {
  const options = command.optsWithGlobals() as T;
  const root = getRootCommand(command);
  const localSource = typeof (command as any).getOptionValueSource === 'function'
    ? (command as any).getOptionValueSource('output')
    : undefined;
  const rootSource = typeof (root as any).getOptionValueSource === 'function'
    ? (root as any).getOptionValueSource('output')
    : undefined;
  if (localSource !== 'cli' && rootSource !== 'cli') {
    delete (options as any).output;
  }
  return options;
}

export function resolveAuthOutputFormat(
  options: AuthOutputOptions,
  defaultFormat: AuthOutputFormat = 'json'
): AuthOutputFormat {
  if (options.json) return 'json';
  if (options.pretty) return 'pretty';
  if (options.output === 'json' || options.output === 'pretty' || options.output === 'text') {
    return options.output;
  }
  return defaultFormat;
}

export function formatStructuredOutput(
  data: unknown,
  format: 'json' | 'pretty'
): string {
  return formatOutput(data, { output: format });
}
