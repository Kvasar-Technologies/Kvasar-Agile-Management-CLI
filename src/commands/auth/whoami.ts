import { Command } from 'commander';
import { authService } from '../../core/auth.js';
import { formatStructuredOutput, getAuthCommandOptions, resolveAuthOutputFormat } from './format.js';

export interface WhoAmIResult {
  success: boolean;
  user?: any;
  message?: string;
}

/**
 * Execute whoami operation (used by both CLI and MCP)
 */
export async function executeWhoami(): Promise<WhoAmIResult> {
  await authService.initialize();
  try {
    // Reuse the shared auth validation path so whoami respects the
    // same token validity rules as other authenticated commands.
    await authService.getAccessToken();
  } catch (error: any) {
    return {
      success: false,
      message: 'Not authenticated. Run `kvasar login` or `kvasar auth login --headless` first.',
    };
  }

  const user = await authService.whoami();
  if (!user) {
    // Token is valid but contains no display claims (e.g. opaque env token).
    return {
      success: true,
      user: {},
    };
  }

  return {
    success: true,
    user,
  };
}

export function createWhoamiCommand(): Command {
  return new Command('whoami')
    .description('Display information about the currently authenticated user')
    .option('--json', 'Output in JSON format')
    .option('--pretty', 'Pretty-print JSON output')
    .option('--output <format>', 'Output format: text, json, or pretty')
    .action(async (localOptions: { json?: boolean; pretty?: boolean; output?: string; quiet?: boolean }, command: Command) => {
      try {
        const options = getAuthCommandOptions<{
          json?: boolean;
          pretty?: boolean;
          output?: string;
          quiet?: boolean;
        }>(command);
        const result = await executeWhoami();
        if (!result.success) {
          throw new Error(result.message);
        }
        const user = result.user || {};
        const format = resolveAuthOutputFormat(options, options.json ? 'json' : 'text');
        if (format === 'json' || format === 'pretty') {
          console.log(formatStructuredOutput(user, format));
        } else {
          console.log('Authenticated as:');
          if (user.name) {
            console.log(` Name: ${user.name}`);
          }
          if (user.email) {
            console.log(` Email: ${user.email}`);
          }
          if (user.username) {
            console.log(` Username: ${user.username}`);
          }
          if (user.sub) {
            console.log(` User ID: ${user.sub}`);
          }
          if (user.id) {
            console.log(` ID: ${user.id}`);
          }
          // Check for organization info from Kvasar custom claim
          const orgId = user.orgId || user['https://api.kvasar.io/org_id'];
          if (orgId) {
            console.log(` Organization: ${orgId}`);
          }
          if (!user.name && !user.email && !user.username && !user.sub && !user.id) {
            console.log(' Profile claims are not present in the current token.');
          }
        }
      } catch (error: any) {
        console.error('Error:', error.message);
        process.exitCode = 1;
      }
    });
}

export const whoamiCommand = createWhoamiCommand();
