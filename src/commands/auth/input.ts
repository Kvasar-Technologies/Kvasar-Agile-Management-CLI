import type { RegisterPayload } from '../../core/auth-api.js';

export interface HeadlessInputOptions {
  email?: string;
  username?: string;
  name?: string;
  passwordStdin?: boolean;
  nonInteractive?: boolean;
  /** Programmatic-only password value. Never exposed as a CLI flag. */
  password?: string;
  /** Programmatic-only stream override for testing --password-stdin. */
  inputStream?: NodeJS.ReadableStream;
}

export interface ResolvedLoginInput {
  email?: string;
  username?: string;
  password: string;
}

/**
 * Determine whether it is safe to prompt interactively for missing input.
 * Agents/CI should pass --non-interactive or simply have no TTY; in both
 * cases the CLI fails with a clear message instead of hanging.
 */
export function isInteractive(options: { nonInteractive?: boolean }): boolean {
  return !options.nonInteractive && Boolean(process.stdin.isTTY);
}

function stripSingleTrailingNewline(value: string): string {
  return value.replace(/\r?\n$/, '');
}

/**
 * Read a password from stdin without echoing it. Reads until EOF so callers can
 * pipe a secret from a password manager or CI secret without putting it in
 * command arguments or shell history.
 */
export async function readPasswordFromStdin(
  stream: NodeJS.ReadableStream = process.stdin
): Promise<string> {
  let data = '';
  for await (const chunk of stream as any) {
    data += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8');
  }
  return stripSingleTrailingNewline(data);
}

export async function resolvePassword(
  options: HeadlessInputOptions,
  config: { label?: string; confirm?: boolean } = {}
): Promise<string> {
  if (options.password !== undefined) {
    return options.password;
  }

  if (options.passwordStdin) {
    const password = await readPasswordFromStdin(options.inputStream ?? process.stdin);
    if (!password) {
      throw new Error('No password received on stdin. Pipe the password to --password-stdin.');
    }
    return password;
  }

  const envPassword = process.env.KVASAR_PASSWORD;
  if (envPassword) {
    return envPassword;
  }

  if (isInteractive(options)) {
    const { password } = await import('@inquirer/prompts');
    const value = await password({
      message: config.label || 'Password',
      mask: '*',
    });
    if (config.confirm) {
      const confirmation = await password({
        message: 'Confirm password',
        mask: '*',
      });
      if (value !== confirmation) {
        throw new Error('Passwords do not match.');
      }
    }
    return value;
  }

  throw new Error(
    'Password is required in non-interactive mode. Pipe it to --password-stdin or provide KVASAR_PASSWORD.'
  );
}

export async function resolveLoginInput(
  options: HeadlessInputOptions
): Promise<ResolvedLoginInput> {
  let email = options.email?.trim();
  let username = options.username?.trim();

  if (email && username) {
    throw new Error('Provide either --email or --username, not both.');
  }

  if (!email && !username) {
    if (!isInteractive(options)) {
      throw new Error(
        'Email or username is required in non-interactive mode. Use --email <email> or --username <username>.'
      );
    }
    const { input } = await import('@inquirer/prompts');
    const identifier = (
      await input({
        message: 'Email or username',
        validate: (value: string) => value.trim().length > 0 || 'Email or username is required',
      })
    ).trim();
    if (identifier.includes('@')) {
      email = identifier;
    } else {
      username = identifier;
    }
  }

  const password = await resolvePassword(options, { label: 'Password' });
  return {
    ...(email ? { email } : {}),
    ...(username ? { username } : {}),
    password,
  };
}

export async function resolveRegistrationInput(
  options: HeadlessInputOptions
): Promise<RegisterPayload> {
  let email = options.email?.trim();
  let username = options.username?.trim();
  let name = options.name?.trim();

  if (isInteractive(options)) {
    const { input } = await import('@inquirer/prompts');
    if (!email) {
      email = (
        await input({
          message: 'Email',
          validate: (value: string) => value.trim().length > 0 || 'Email is required',
        })
      ).trim();
    }
    if (!username) {
      username = (
        await input({
          message: 'Username',
          validate: (value: string) => value.trim().length > 0 || 'Username is required',
        })
      ).trim();
    }
    if (!name) {
      name = (
        await input({
          message: 'Name',
          validate: (value: string) => value.trim().length > 0 || 'Name is required',
        })
      ).trim();
    }
  } else {
    const missing: string[] = [];
    if (!email) missing.push('--email');
    if (!username) missing.push('--username');
    if (!name) missing.push('--name');
    if (missing.length > 0) {
      throw new Error(
        `Missing required options for non-interactive registration: ${missing.join(', ')}.`
      );
    }
  }

  const passwordProvided =
    options.password !== undefined ||
    Boolean(options.passwordStdin) ||
    Boolean(process.env.KVASAR_PASSWORD);

  const password = await resolvePassword(options, {
    label: 'Password',
    confirm: !passwordProvided && isInteractive(options),
  });

  return {
    email: email!,
    username: username!,
    name: name!,
    password,
  };
}
