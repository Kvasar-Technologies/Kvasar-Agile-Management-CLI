import { Command } from 'commander';
import { authService } from '../../core/auth.js';
import { AuthApiError, PublicUser } from '../../core/auth-api.js';
import { HeadlessInputOptions, resolveRegistrationInput } from './input.js';
import {
  AuthOutputOptions,
  formatStructuredOutput,
  getAuthCommandOptions,
  resolveAuthOutputFormat,
} from './format.js';

export interface RegisterOptions extends HeadlessInputOptions, AuthOutputOptions {
  force?: boolean;
  headless?: boolean;
}

export interface RegisterExecutionResult {
  success: boolean;
  authenticated?: boolean;
  alreadyAuthenticated?: boolean;
  method?: string | null;
  user?: PublicUser | null;
  message?: string;
  code?: string;
}

/**
 * Execute headless account registration and automatic login.
 * Collects only the fields required by POST /api/v1/register:
 * email, username, name, password.
 */
export async function executeRegister(options: RegisterOptions = {}): Promise<RegisterExecutionResult> {
  await authService.initialize();

  if (!options.force && authService.isAuthenticated()) {
    return {
      success: false,
      authenticated: true,
      alreadyAuthenticated: true,
      method: authService.getAuthMethod(),
      user: await authService.whoami(),
      message: 'Already authenticated. Log out before registering a new account.',
    };
  }

  let passwordForSanitizing = options.password;
  try {
    const input = await resolveRegistrationInput(options);
    passwordForSanitizing = input.password;
    const result = await authService.registerHeadless(input);
    const user = (await authService.whoami()) ?? result.user;
    return {
      success: true,
      authenticated: true,
      method: result.method,
      user,
    };
  } catch (error: any) {
    let message = error instanceof Error ? error.message : String(error);
    if (passwordForSanitizing) {
      message = message.split(passwordForSanitizing).join('***');
    }
    return {
      success: false,
      authenticated: false,
      code: error instanceof AuthApiError ? error.code : undefined,
      message,
    };
  }
}

export function createRegisterCommand(): Command {
  return new Command('register')
    .description('Create a Kvasar account and authenticate without a browser')
    .option('--headless', 'Use terminal-only registration (no browser or GUI)')
    .option('--email <email>', 'Account email')
    .option('--username <username>', 'Account username')
    .option('--name <name>', 'Display name')
    .option('--password-stdin', 'Read password from stdin (never pass passwords as arguments)')
    .option('--non-interactive', 'Never prompt; fail if required input is missing')
    .option('--force', 'Register even if a session is already active')
    .option('--output <format>', 'Output format: json (default), pretty, or text', 'json')
    .option('--pretty', 'Shorthand for --output pretty')
    .option('--json', 'Output in JSON format')
    .option('--quiet', 'Suppress output')
    .action(async (localOptions: RegisterOptions, command: Command) => {
      const options = getAuthCommandOptions<RegisterOptions>(command);
      const format = resolveAuthOutputFormat(options, 'json');
      const result = await executeRegister(options);

      if (result.success) {
        if (!options.quiet) {
          if (format === 'text') {
            const who = result.user?.email || result.user?.username;
            console.log(`✓ Account created and authenticated${who ? ` as ${who}` : ''}.`);
          } else {
            console.log(formatStructuredOutput(result, format));
          }
        }
        return;
      }

      if (!options.quiet) {
        if (format === 'text') {
          console.error(result.message || 'Registration failed');
        } else {
          console.log(formatStructuredOutput({
            success: false,
            authenticated: Boolean(result.authenticated),
            error: result.code || 'REGISTRATION_FAILED',
            message: result.message || 'Registration failed',
          }, format));
        }
      }
      process.exitCode = 1;
    });
}

export const registerCommand = createRegisterCommand();
