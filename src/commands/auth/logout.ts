import { Command } from 'commander';
import { authService } from '../../core/auth.js';
import { formatStructuredOutput, getAuthCommandOptions, resolveAuthOutputFormat } from './format.js';

/**
 * Execute logout operation (used by both CLI and MCP)
 */
export async function executeLogout(options: { keepTokens?: boolean } = {}): Promise<{ success: boolean }> {
  await authService.initialize();
  await authService.logout({ keepTokens: options.keepTokens });
  return { success: true };
}

export function createLogoutCommand(): Command {
  return new Command('logout')
    .description('Log out and clear stored credentials')
    .option('--keep-tokens', 'Do not delete tokens (only clear memory)')
    .option('--output <format>', 'Output format: text (default), json, or pretty')
    .option('--json', 'Output in JSON format')
    .option('--pretty', 'Shorthand for --output pretty')
    .option('--quiet', 'Suppress output')
    .action(async (localOptions: { keepTokens?: boolean; output?: string; json?: boolean; pretty?: boolean; quiet?: boolean }, command: Command) => {
      try {
        const options = getAuthCommandOptions<{
          keepTokens?: boolean;
          output?: string;
          json?: boolean;
          pretty?: boolean;
          quiet?: boolean;
        }>(command);
        await executeLogout({ keepTokens: options.keepTokens });
        if (!options.quiet) {
          const format = resolveAuthOutputFormat(options, 'text');
          if (format === 'text') {
            console.log('✓ Logged out successfully');
          } else {
            console.log(formatStructuredOutput({ success: true }, format));
          }
        }
      } catch (error: any) {
        console.error('Logout failed:', error.message);
        process.exitCode = 1;
      }
    });
}

export const logoutCommand = createLogoutCommand();
