import { Command } from 'commander';
import { authService } from '../../core/auth.js';
import { AuthApiError, PublicUser } from '../../core/auth-api.js';
import { HeadlessInputOptions, resolveLoginInput } from './input.js';
import {
  AuthOutputOptions,
  formatStructuredOutput,
  getAuthCommandOptions,
  resolveAuthOutputFormat,
} from './format.js';

export interface LoginOptions extends HeadlessInputOptions, AuthOutputOptions {
  force?: boolean;
  headless?: boolean;
}

export interface LoginExecutionResult {
  success: boolean;
  alreadyAuthenticated?: boolean;
  authenticated?: boolean;
  method?: string | null;
  user?: PublicUser | null;
  message?: string;
  code?: string;
}

/**
 * Execute login operation (used by CLI, auth subcommand group, and tests).
 */
export async function executeLogin(options: LoginOptions = {}): Promise<LoginExecutionResult> {
  await authService.initialize();

  // Check if already authenticated (unless forced)
  if (!options.force && authService.isAuthenticated()) {
    const user = await authService.whoami();
    return {
      success: Boolean(options.headless),
      alreadyAuthenticated: true,
      authenticated: true,
      method: authService.getAuthMethod(),
      message: 'Already authenticated',
      user,
    };
  }

  let passwordForSanitizing = options.password;
  try {
    if (options.headless) {
      const credentials = await resolveLoginInput(options);
      passwordForSanitizing = credentials.password;
      const result = await authService.loginHeadless({
        ...(credentials.email ? { email: credentials.email } : {}),
        ...(credentials.username ? { username: credentials.username } : {}),
        password: credentials.password,
      });
      const user = (await authService.whoami()) ?? result.user;
      return {
        success: true,
        authenticated: true,
        method: result.method,
        user,
      };
    }

    // Legacy browser/device-code flow
    await authService.login();
    const user = await authService.whoami();
    return {
      success: true,
      authenticated: true,
      method: authService.getAuthMethod(),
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

/**
 * Legacy helper retained for compatibility with older callers.
 * Prefer executeLogin().
 */
export async function executeHeadlessLogin(options: LoginOptions): Promise<LoginExecutionResult> {
  return executeLogin({ ...options, headless: true });
}

export function createLoginCommand(): Command {
  return new Command('login')
    .description('Authenticate with Kvasar (browser device flow, or --headless for terminal-only login)')
    .option('--headless', 'Authenticate without a browser using email/username and password')
    .option('--email <email>', 'Account email (headless login)')
    .option('--username <username>', 'Account username (headless login)')
    .option('--password-stdin', 'Read password from stdin (never pass passwords as arguments)')
    .option('--non-interactive', 'Never prompt; fail if required input is missing')
    .option('--force', 'Force re-authentication even if already logged in')
    .option('--output <format>', 'Output format: text, json (default for --headless), or pretty')
    .option('--pretty', 'Shorthand for --output pretty')
    .option('--json', 'Output in JSON format')
    .option('--quiet', 'Suppress output')
    .action(async (localOptions: LoginOptions, command: Command) => {
      const options = getAuthCommandOptions<LoginOptions>(command);
      const format = resolveAuthOutputFormat(options, options.headless ? 'json' : 'text');
      const result = await executeLogin(options);

      if (result.alreadyAuthenticated) {
        if (!options.quiet) {
          if (format === 'text') {
            console.log('Already authenticated.');
            if (result.user?.email) {
              console.log(`Currently logged in as: ${result.user.email}`);
            }
          } else {
            console.log(formatStructuredOutput(result, format));
          }
        }
        return;
      }

      if (result.success) {
        if (!options.quiet) {
          if (format === 'text') {
            if (result.user?.email) {
              console.log(`Welcome, ${result.user.name || result.user.email}!`);
            } else {
              console.log('✓ Authentication successful!');
            }
          } else {
            console.log(formatStructuredOutput(result, format));
          }
        }
        return;
      }

      if (!options.quiet) {
        if (format === 'text') {
          console.error(result.message || 'Login failed');
        } else {
          console.log(formatStructuredOutput({
            success: false,
            authenticated: false,
            error: result.code || 'LOGIN_FAILED',
            message: result.message || 'Login failed',
          }, format));
        }
      }
      process.exitCode = 1;
    });
}

export const loginCommand = createLoginCommand();
