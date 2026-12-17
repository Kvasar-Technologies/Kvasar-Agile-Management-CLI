import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AuthService } from '../auth.js';
import { AuthApiError } from '../auth-api.js';
import { CONFIG } from '../config.js';
import { tokenStore } from '../token-store.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function textResponse(text: string, status: number): Response {
  return new Response(text, { status, headers: { 'Content-Type': 'text/plain' } });
}

async function putStoredSession(params: {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  idToken?: string;
  authMethod: string;
  user?: Record<string, unknown>;
}): Promise<void> {
  await tokenStore.setMany({
    [CONFIG.tokens.accessTokenKey]: params.accessToken,
    [CONFIG.tokens.refreshTokenKey]: params.refreshToken ?? '',
    [CONFIG.tokens.expiresAtKey]: String(params.expiresAt),
    [CONFIG.tokens.idTokenKey]: params.idToken ?? '',
    [CONFIG.tokens.authMethodKey]: params.authMethod,
    [CONFIG.tokens.userProfileKey]: JSON.stringify(params.user ?? {}),
  });
}

describe('AuthService headless authentication and registration', () => {
  let tempDir: string;
  let service: AuthService;

  const password = 'Sup3r-Secret-Pass!';

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvasar-auth-test-'));
    process.env.KVASAR_CONFIG_DIR = tempDir;
    delete process.env.KVASAR_API_TOKEN;
    delete process.env.KVASAR_PASSWORD;
    delete process.env.KVASAR_USE_KEYTAR;
    service = new AuthService();
  });

  afterEach(() => {
    service.resetForTests();
    delete process.env.KVASAR_CONFIG_DIR;
    delete process.env.KVASAR_API_TOKEN;
    delete process.env.KVASAR_PASSWORD;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('reports an existing authenticated user from persisted storage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'token-opaque-123', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    const result = await service.loginHeadless({
      email: 'ada@example.com',
      password,
    });

    expect(result.method).toBe('password');
    expect(result.user).toMatchObject({ email: 'ada@example.com' });
    expect(service.isAuthenticated()).toBe(true);

    // Credentials file is encrypted, has restrictive permissions, and never
    // contains the password or access token in plaintext.
    const tokenFile = path.join(tempDir, 'tokens.enc');
    expect(fs.existsSync(tokenFile)).toBe(true);
    const raw = fs.readFileSync(tokenFile, 'utf-8');
    expect(raw).not.toContain(password);
    expect(raw).not.toContain('token-opaque-123');
    expect(fs.statSync(tokenFile).mode & 0o777).toBe(0o600);

    // A fresh service instance restores the persisted session.
    const restored = new AuthService();
    await restored.initialize();
    expect(restored.isAuthenticated()).toBe(true);
    const status = await restored.getStatus();
    expect(status).toMatchObject({
      authenticated: true,
      method: 'password',
      expired: false,
    });
    expect(status.user).toMatchObject({ email: 'ada@example.com' });
    expect(JSON.stringify(status)).not.toContain('token-opaque-123');
  });

  it('reports an existing user without an active session', async () => {
    await service.initialize();
    const status = await service.getStatus();
    expect(status).toMatchObject({
      authenticated: false,
      method: null,
      expired: false,
    });
    expect(status.user).toBeNull();
    await expect(service.getAccessToken()).rejects.toThrow(/Not authenticated/);
  });

  it('performs a successful headless login via the backend login endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'api-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    const result = await service.loginHeadless({
      email: '  ada@example.com ',
      password,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${CONFIG.api.baseUrl}/api/v1/login`);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBeUndefined();
    const body = JSON.parse(init.body);
    expect(body).toEqual({ email: 'ada@example.com', password });
    expect(JSON.stringify(result)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain('api-token');
    expect(await service.getAccessToken()).toBe('api-token');
  });

  it('supports username-based headless login', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'api-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    await service.loginHeadless({ username: 'ada', password });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({ username: 'ada', password });
    expect((await service.getStatus()).user).toMatchObject({ username: 'ada' });
  });

  it('registers a new user and then authenticates the resulting session', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: 'user-1',
            email: 'new@example.com',
            username: 'newuser',
            name: 'New User',
          },
          201
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'registered-token', expiresIn: 7200 })
      );
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    const result = await service.registerHeadless({
      email: 'new@example.com',
      username: 'newuser',
      name: 'New User',
      password,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(`${CONFIG.api.baseUrl}/api/v1/register`);
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      email: 'new@example.com',
      username: 'newuser',
      name: 'New User',
      password,
    });

    expect(fetchMock.mock.calls[1][0]).toBe(`${CONFIG.api.baseUrl}/api/v1/login`);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      email: 'new@example.com',
      username: 'newuser',
      password,
    });

    expect(result.method).toBe('password');
    expect(result.user).toMatchObject({
      id: 'user-1',
      email: 'new@example.com',
      username: 'newuser',
      name: 'New User',
    });
    const status = await service.getStatus();
    expect(status.authenticated).toBe(true);
    expect(status.user).toMatchObject({ email: 'new@example.com', name: 'New User' });
    expect(JSON.stringify(result)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain('registered-token');
  });

  it.each([
    [{ username: 'u', name: 'N', password }, 'Email is required'],
    [{ email: 'bad-email', username: 'u', name: 'N', password }, 'Email address is invalid'],
    [{ email: 'a@b.com', username: '', name: 'N', password }, 'Username is required'],
    [{ email: 'a@b.com', username: 'u', name: 'N', password: '' }, 'Password is required'],
    [
      { email: `${'a'.repeat(45)}@b.com`, username: 'u', name: 'N', password },
      'Email must be at most 50 characters',
    ],
    [
      { email: 'a@b.com', username: 'u', name: 'N', password: 'x'.repeat(121) },
      'Password must be at most 120 characters',
    ],
  ])('rejects invalid registration input before calling the API (%s)', async (input, expectedError) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    let caught: unknown;
    try {
      await service.registerHeadless(input as any);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AuthApiError);
    expect((caught as AuthApiError).code).toBe('VALIDATION_ERROR');
    expect((caught as AuthApiError).message).toContain(expectedError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('maps duplicate account registration to a friendly ACCOUNT_EXISTS error', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ message: 'User already exists with this email' }, 409)
    );
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    let caught: unknown;
    try {
      await service.registerHeadless({
        email: 'dup@example.com',
        username: 'dup',
        name: 'Dup',
        password,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AuthApiError);
    expect((caught as AuthApiError).code).toBe('ACCOUNT_EXISTS');
    expect((caught as AuthApiError).message).toContain('already exists');
    expect((caught as AuthApiError).message).toContain('login --headless');
    expect((caught as AuthApiError).message).not.toContain(password);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(service.isAuthenticated()).toBe(false);
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('maps invalid credentials to INVALID_CREDENTIALS without leaking secrets', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'User does not exist.' }, 404));
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    let caught: unknown;
    try {
      await service.loginHeadless({ email: 'missing@example.com', password });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AuthApiError);
    expect((caught as AuthApiError).code).toBe('INVALID_CREDENTIALS');
    expect((caught as AuthApiError).message).toContain('Invalid credentials');
    expect((caught as AuthApiError).message).not.toContain(password);
    expect(service.isAuthenticated()).toBe(false);
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('clears tokens on 401 invalid credentials during login', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(textResponse('unauthorized', 401));
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    await expect(
      service.loginHeadless({ username: 'user', password })
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('refreshes an expired headless session through the backend refresh endpoint', async () => {
    const now = Math.floor(Date.now() / 1000);
    await putStoredSession({
      accessToken: 'old-token',
      expiresAt: now - 120,
      authMethod: 'password',
      user: { email: 'ada@example.com' },
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ access_token: 'refreshed-token', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    const restored = new AuthService();
    await restored.initialize();
    expect(restored.isAuthenticated()).toBe(false);

    const statusBefore = await restored.getStatus();
    expect(statusBefore.authenticated).toBe(false);
    expect(statusBefore.expired).toBe(true);

    const token = await restored.getAccessToken();
    expect(token).toBe('refreshed-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${CONFIG.api.baseUrl}/api/v1/refresh_token`);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer old-token');
    expect(await tokenStore.getAccessToken()).toBe('refreshed-token');
    expect((await restored.getStatus()).authenticated).toBe(true);
  });

  it('clears an expired session when token refresh is rejected', async () => {
    const now = Math.floor(Date.now() / 1000);
    await putStoredSession({
      accessToken: 'expired-token',
      expiresAt: now - 120,
      authMethod: 'password',
      user: { email: 'ada@example.com' },
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(textResponse('expired', 401));
    vi.stubGlobal('fetch', fetchMock);

    const restored = new AuthService();
    await restored.initialize();
    await expect(restored.getAccessToken()).rejects.toThrow(/Session expired/);
    expect(await tokenStore.getAccessToken()).toBeNull();
    expect(restored.isAuthenticated()).toBe(false);
  });

  it('preserves tokens when refresh fails due to a network error', async () => {
    const now = Math.floor(Date.now() / 1000);
    await putStoredSession({
      accessToken: 'expired-token',
      expiresAt: now - 120,
      authMethod: 'password',
      user: { email: 'ada@example.com' },
    });

    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);

    const restored = new AuthService();
    await restored.initialize();
    await expect(restored.getAccessToken()).rejects.toThrow(/Unable to refresh session/);
    expect(await tokenStore.getAccessToken()).toBe('expired-token');
  });

  it('handles expired Auth0 sessions with a refresh token', async () => {
    const now = Math.floor(Date.now() / 1000);
    await putStoredSession({
      accessToken: 'old-auth0-token',
      refreshToken: 'refresh-token-1',
      expiresAt: now - 120,
      authMethod: 'auth0-device',
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: 'new-auth0-token',
        refresh_token: 'refresh-token-2',
        expires_in: 3600,
        token_type: 'Bearer',
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const restored = new AuthService();
    await restored.initialize();
    const token = await restored.getAccessToken();
    expect(token).toBe('new-auth0-token');
    expect(fetchMock.mock.calls[0][0]).toContain('/oauth/token');
    expect(JSON.parse(JSON.stringify(fetchMock.mock.calls[0][1].body))).toBeTruthy();
    expect(await tokenStore.getRefreshToken()).toBe('refresh-token-2');
  });

  it('maps network failures during login and registration without leaking passwords', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    let loginError: unknown;
    try {
      await service.loginHeadless({ email: 'ada@example.com', password });
    } catch (error) {
      loginError = error;
    }
    expect(loginError).toBeInstanceOf(AuthApiError);
    expect((loginError as AuthApiError).code).toBe('NETWORK_ERROR');
    expect((loginError as AuthApiError).message).not.toContain(password);
    expect(await tokenStore.getAccessToken()).toBeNull();

    let registerError: unknown;
    try {
      await service.registerHeadless({
        email: 'ada@example.com',
        username: 'ada',
        name: 'Ada',
        password,
      });
    } catch (error) {
      registerError = error;
    }
    expect(registerError).toBeInstanceOf(AuthApiError);
    expect((registerError as AuthApiError).code).toBe('NETWORK_ERROR');
    expect((registerError as AuthApiError).message).not.toContain(password);
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('reports a distinct error when registration succeeds but automatic login fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: 'user-2',
            email: 'new@example.com',
            username: 'newuser',
            name: 'New User',
          },
          201
        )
      )
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    let caught: unknown;
    try {
      await service.registerHeadless({
        email: 'new@example.com',
        username: 'newuser',
        name: 'New User',
        password,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AuthApiError);
    expect((caught as AuthApiError).code).toBe('LOGIN_AFTER_REGISTER_FAILED');
    expect((caught as AuthApiError).message).toContain('Account was created');
    expect((caught as AuthApiError).message).toContain('auth login --headless');
    expect((caught as AuthApiError).message).not.toContain(password);
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('never exposes a raw token when an id token cannot be decoded', async () => {
    const now = Math.floor(Date.now() / 1000);
    await putStoredSession({
      accessToken: 'opaque-access-token',
      expiresAt: now + 3600,
      idToken: 'raw-id-token-that-is-not-a-jwt',
      authMethod: 'password',
    });

    const restored = new AuthService();
    await restored.initialize();
    const user = await restored.whoami();
    expect(user).toBeNull();
    expect(JSON.stringify(user ?? null)).not.toContain('raw-id-token-that-is-not-a-jwt');
    expect(user ?? {}).not.toHaveProperty('rawToken');
  });

  it('uses KVASAR_API_TOKEN as an environment override without persisting it', async () => {
    process.env.KVASAR_API_TOKEN = 'env-token-value';
    const restored = new AuthService();
    await restored.initialize();

    const status = await restored.getStatus();
    expect(status.authenticated).toBe(true);
    expect(status.method).toBe('env');
    expect(JSON.stringify(status)).not.toContain('env-token-value');
    expect(await tokenStore.getAccessToken()).toBeNull();
  });

  it('logs out and clears persisted credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ access_token: 'token-to-clear', expiresIn: 3600 })
    );
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    await service.loginHeadless({ email: 'ada@example.com', password });
    expect(service.isAuthenticated()).toBe(true);

    await service.logout();
    expect(service.isAuthenticated()).toBe(false);
    expect(await tokenStore.getAccessToken()).toBeNull();
    const restored = new AuthService();
    await restored.initialize();
    expect(restored.isAuthenticated()).toBe(false);
  });

  it('verifies workspace access separately from authentication', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'workspace-token', expiresIn: 3600 })
      )
      .mockResolvedValueOnce(jsonResponse([{ id: 'org-1' }, { id: 'org-2' }]));
    vi.stubGlobal('fetch', fetchMock);

    await service.initialize();
    await service.loginHeadless({ email: 'ada@example.com', password });
    const status = await service.getStatus({ verify: true });

    expect(status.authenticated).toBe(true);
    expect(status.workspaceAccess).toBe(true);
    expect(status.workspaceCount).toBe(2);
    expect(fetchMock.mock.calls[1][0]).toBe(`${CONFIG.api.baseUrl}/api/v1/organizations/`);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer workspace-token');
  });
});
