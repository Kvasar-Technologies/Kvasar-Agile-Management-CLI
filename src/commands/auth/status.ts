import { Command } from 'commander';
import { authService, AuthStatus } from '../../core/auth.js';
import { formatStructuredOutput, getAuthCommandOptions, resolveAuthOutputFormat } from './format.js';

export interface AuthStatusOptions {
  refresh?: boolean;
  verify?: boolean;
  output?: string;
  pretty?: boolean;
  json?: boolean;
  quiet?: boolean;
}

/**
 * Execute the authentication status check (shared by CLI and tests).
 * Does not expose any tokens or secrets.
 */
export async function executeAuthStatus(
  options: AuthStatusOptions = {}
): Promise<AuthStatus> {
  await authService.initialize();
  return authService.getStatus({
    refresh: options.refresh,
    verify: options.verify,
  });
}

export function createStatusCommand(): Command {
  return new Command('status')
    .description('Show authentication status without opening a browser')
    .option('--refresh', 'Attempt to refresh an expired session')
    .option('--verify', 'Verify workspace access against the Kvasar API')
    .option('--output <format>', 'Output format: json (default), pretty, or text', 'json')
    .option('--pretty', 'Shorthand for --output pretty')
    .option('--json', 'Output JSON (default)')
    .option('--quiet', 'Suppress output, exit code only')
    .action(async (localOptions: AuthStatusOptions, command: Command) => {
      try {
        const options = getAuthCommandOptions<AuthStatusOptions>(command);
        const result = await executeAuthStatus(options);
        if (!options.quiet) {
          const format = resolveAuthOutputFormat(options, 'json');
          if (format === 'text') {
            if (result.authenticated) {
              const who = result.user?.email || result.user?.username;
              console.log(`Authenticated${who ? ` as ${who}` : ''} (${result.method || 'session'})`);
            } else if (result.expired) {
              console.log('Session expired. Run `kvasar auth login --headless`.');
            } else {
              console.log('Not authenticated. Run `kvasar auth login --headless` or `kvasar auth register --headless`.');
            }
            if (result.error) {
              console.error(`Error: ${result.error}`);
            }
          } else {
            console.log(formatStructuredOutput(result, format));
          }
        }
        if (!result.authenticated) {
          process.exitCode = 1;
        }
      } catch (error: any) {
        console.error(`Status check failed: ${error?.message || String(error)}`);
        process.exitCode = 1;
      }
    });
}

export const statusCommand = createStatusCommand();
