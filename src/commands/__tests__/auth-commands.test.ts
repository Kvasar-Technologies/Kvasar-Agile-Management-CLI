import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { authService } from '../../core/auth.js';
import { CONFIG } from '../../core/config.js';
import { tokenStore } from '../../core/token-store.js';
import {
  executeLogin,
  executeHeadlessLogin,
  createLoginCommand,
} from '../auth/login.js';
import {
  executeRegister,
  createRegisterCommand,
} from '../auth/register.js';
import { executeAuthStatus } from '../auth/status.js';
import { createAuthCommand } from '../auth/index.js';
import {
  readPasswordFromStdin,
  resolveLoginInput,
  resolveRegistrationInput,
} from '../auth/input.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Auth CLI commands', () => {
  let tempDir: string;
  const password = 'Another-S3cret!';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvasar-cli-auth-test-'));
    process.env.KVASAR_CONFIG_DIR = tempDir;
    delete process.env.KVASAR_API_TOKEN;
    delete process.env.KVASAR_PASSWORD;
    delete process.env.KVASAR_USE_KEYTAR;
    authService.resetForTests();
  });

  afterEach(() => {
    authService.resetForTests();
    delete process.env.KVASAR_CONFIG_DIR;
    delete process.env.KVASAR_API_TOKEN;
    delete process.env.KVASAR_PASSWORD;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('exposes headless auth commands with no password option', () => {
    const auth = createAuthCommand();
    const names = auth.commands.map((c) => c.name());
    expect(names).toEqual(expect.arrayContaining(['status', 'login', 'register', 'logout', 'whoami']));

    const login = createLoginCommand();
    const register = createRegisterCommand();
    for (const cmd of [login, register]) {
      expect(cmd.options.some((o) => o.long === '--headless')).toBe(true);
      expect(cmd.options.some((o) => o.long === '--password-stdin')).toBe(true);
      expect(cmd.options.some((o) => o.long === '--non-interactive')).toBe(true);
      expect(cmd.options.some((o) => o.long === '--password')).toBe(false);
    }
  });

  it('reports unauthenticated status without opening a browser', async () => {
    const status = await executeAuthStatus();
    expect(status.authenticated).toBe(false);
    expect(status.method).toBeNull();
  });

  it('authenticates an existing user through headless login', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'headless-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeLogin({
      headless: true,
      email: 'ada@example.com',
      password,
      nonInteractive: true,
    });

    expect(result).toMatchObject({
      success: true,
      authenticated: true,
      method: 'password',
    });
    expect(result.user).toMatchObject({ email: 'ada@example.com' });
    expect(JSON.stringify(result)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain('headless-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${CONFIG.api.baseUrl}/api/v1/login`);

    const status = await executeAuthStatus();
    expect(status.authenticated).toBe(true);
    expect(status.user).toMatchObject({ email: 'ada@example.com' });
  });

  it('does not re-authenticate an already authenticated user unless forced', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'headless-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeHeadlessLogin({ email: 'ada@example.com', password });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await executeLogin({
      headless: true,
      email: 'ada@example.com',
      password,
      nonInteractive: true,
    });
    expect(second.success).toBe(true);
    expect(second.alreadyAuthenticated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Legacy compatibility: existing executeLogin shape for already-authenticated.
    const legacy = await executeLogin({});
    expect(legacy.success).toBe(false);
    expect(legacy.alreadyAuthenticated).toBe(true);
    expect(legacy.user).toMatchObject({ email: 'ada@example.com' });
  });

  it('returns a structured failure for invalid credentials without leaking secrets', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ message: 'User does not exist.' }, 404)
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeLogin({
      headless: true,
      email: 'missing@example.com',
      password,
      nonInteractive: true,
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe('INVALID_CREDENTIALS');
    expect(result.message).toContain('Invalid credentials');
    expect(result.message).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain(password);
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('registers a new user and reports no secrets', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: 'user-9',
            email: 'fresh@example.com',
            username: 'fresh',
            name: 'Fresh User',
          },
          201
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'fresh-token', expiresIn: 3600 })
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeRegister({
      headless: true,
      email: 'fresh@example.com',
      username: 'fresh',
      name: 'Fresh User',
      password,
      nonInteractive: true,
    });

    expect(result).toMatchObject({
      success: true,
      authenticated: true,
      method: 'password',
    });
    expect(result.user).toMatchObject({
      email: 'fresh@example.com',
      username: 'fresh',
      name: 'Fresh User',
    });
    expect(JSON.stringify(result)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain('fresh-token');
    expect((await executeAuthStatus()).authenticated).toBe(true);
  });

  it('reports duplicate account registration through the CLI result', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ message: 'username already taken' }, 400)
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeRegister({
      headless: true,
      email: 'dup@example.com',
      username: 'dup',
      name: 'Dup',
      password,
      nonInteractive: true,
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe('ACCOUNT_EXISTS');
    expect(result.message).toContain('already exists');
    expect(result.message).not.toContain(password);
  });

  it('refuses registration while already authenticated', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ access_token: 'existing-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeLogin({ headless: true, email: 'ada@example.com', password });
    const result = await executeRegister({
      headless: true,
      email: 'other@example.com',
      username: 'other',
      name: 'Other',
      password,
    });

    expect(result.success).toBe(false);
    expect(result.alreadyAuthenticated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('supports non-interactive execution with password supplied via env', async () => {
    process.env.KVASAR_PASSWORD = password;
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'env-pass-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeLogin({
      headless: true,
      email: 'ada@example.com',
      nonInteractive: true,
    });

    expect(result.success).toBe(true);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.password).toBe(password);
    expect(JSON.stringify(result)).not.toContain(password);
  });

  it('supports non-interactive execution with password read from stdin', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'stdin-pass-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeLogin({
      headless: true,
      email: 'ada@example.com',
      passwordStdin: true,
      nonInteractive: true,
      inputStream: Readable.from([`${password}\n`]),
    });

    expect(result.success).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).password).toBe(password);
  });

  it('fails clearly in non-interactive mode when password is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeRegister({
      headless: true,
      email: 'nodata@example.com',
      username: 'nodata',
      name: 'No Data',
      nonInteractive: true,
    });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/password-stdin|KVASAR_PASSWORD/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails clearly in non-interactive mode when login identifier is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await executeLogin({
      headless: true,
      password,
      nonInteractive: true,
    });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/Email or username/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails clearly in non-interactive registration when required fields are missing', async () => {
    await expect(
      resolveRegistrationInput({
        email: 'only@example.com',
        password,
        nonInteractive: true,
      })
    ).rejects.toThrow(/--username, --name/);
  });

  it('reads passwords from stdin and strips a single trailing newline', async () => {
    const stream = Readable.from(['my-secret-password\n']);
    await expect(readPasswordFromStdin(stream)).resolves.toBe('my-secret-password');

    const noNewline = Readable.from(['another-secret']);
    await expect(readPasswordFromStdin(noNewline)).resolves.toBe('another-secret');
  });

  it('resolves login input with --password-stdin without prompting', async () => {
    const input = await resolveLoginInput({
      email: 'ada@example.com',
      passwordStdin: true,
      nonInteractive: true,
      inputStream: Readable.from(['stdin-secret\n']),
    });
    expect(input).toEqual({ email: 'ada@example.com', password: 'stdin-secret' });
  });

  it('rejects both --email and --username in login input', async () => {
    await expect(
      resolveLoginInput({
        email: 'a@b.com',
        username: 'ada',
        password,
        nonInteractive: true,
      })
    ).rejects.toThrow(/either --email or --username/);
  });

  it('does not call Auth0 device flow or localhost during headless login', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'api-only-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await executeLogin({ headless: true, email: 'ada@example.com', password });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0];
    expect(url.startsWith(CONFIG.api.baseUrl)).toBe(true);
    expect(url).not.toContain('localhost');
    expect(url).not.toContain('/oauth/');
  });
});
