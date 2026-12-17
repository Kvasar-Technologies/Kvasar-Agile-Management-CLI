import { CONFIG } from './config.js';

/**
 * Kvasar backend authentication API contract.
 *
 * The backend OpenAPI contract (api-docs.txt) exposes:
 *   - POST /api/v1/register      { email, password, username, name } -> User
 *   - POST /api/v1/login         { email|username, password } -> { access_token, expiresIn }
 *   - GET  /api/v1/refresh_token -> { access_token, expiresIn }
 *
 * These endpoints make terminal-only (headless) login and registration possible
 * without opening a browser or starting a localhost callback server.
 */

export type AuthMethod = 'auth0-device' | 'password' | 'env' | 'override' | 'stored';

export interface PublicUser {
  id?: string;
  sub?: string;
  email?: string;
  name?: string;
  username?: string;
  orgId?: string;
  organizations?: string[];
  roles?: string[];
  [key: string]: unknown;
}

export interface RegisterPayload {
  email: string;
  password: string;
  username: string;
  name: string;
}

export interface LoginCredentials {
  email?: string;
  username?: string;
  password: string;
}

export interface UserTokenResponse {
  accessToken: string;
  expiresIn?: number;
  tokenType?: string;
}

export type AuthErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_EXISTS'
  | 'NETWORK_ERROR'
  | 'AUTH_ERROR'
  | 'WORKSPACE_FORBIDDEN'
  | 'SERVER_ERROR'
  | 'LOGIN_AFTER_REGISTER_FAILED';

export class AuthApiError extends Error {
  code: AuthErrorCode;
  status?: number;
  details?: string[];

  constructor(
    code: AuthErrorCode,
    message: string,
    status?: number,
    details?: string[],
    cause?: unknown
  ) {
    super(message);
    this.name = 'AuthApiError';
    this.code = code;
    this.status = status;
    this.details = details;
    if (cause !== undefined) {
      (this as any).cause = cause;
    }
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function apiBaseUrl(): string {
  return CONFIG.api.baseUrl.replace(/\/+$/, '');
}

/**
 * Decode a JWT payload without verifying the signature.
 * Used only to read display claims and expiry from a token we just received or
 * stored. Never returns or logs the raw token.
 */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    let payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (payload.length % 4) payload += '=';
    const parsed = JSON.parse(Buffer.from(payload, 'base64').toString('utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Convert a backend User object or JWT claim payload into a safe, whitelisted
 * public user profile. Tokens and credentials are never included.
 */
export function toPublicUser(input: any): PublicUser | null {
  if (!input || typeof input !== 'object') return null;
  const user: PublicUser = {};

  const copyString = (key: 'id' | 'sub' | 'email' | 'name', value: unknown) => {
    if (typeof value === 'string' && value.length > 0) {
      user[key] = value;
    }
  };

  copyString('id', input.id);
  copyString('sub', input.sub);
  copyString('email', input.email);
  copyString('name', input.name ?? input.given_name);

  const username = input.username ?? input.preferred_username ?? input.nickname;
  if (typeof username === 'string' && username.length > 0) {
    user.username = username;
  }

  const orgId =
    input['https://api.kvasar.io/org_id'] ??
    input.orgId ??
    input.org_id;
  if (typeof orgId === 'string' && orgId.length > 0) {
    user.orgId = orgId;
    // Preserve the Auth0 custom-claim key for backwards compatibility.
    user['https://api.kvasar.io/org_id'] = orgId;
  }

  if (Array.isArray(input.organizations)) {
    const orgs = input.organizations.filter((v: unknown): v is string => typeof v === 'string');
    if (orgs.length > 0) user.organizations = orgs;
  }

  const rolesSource = Array.isArray(input.roles)
    ? input.roles
    : Array.isArray(input.rolesArray)
      ? input.rolesArray
      : null;
  if (rolesSource) {
    const roles = rolesSource.filter((v: unknown): v is string => typeof v === 'string');
    if (roles.length > 0) user.roles = roles;
  }

  return Object.keys(user).length > 0 ? user : null;
}

export function mergePublicUsers(
  primary: PublicUser | null | undefined,
  secondary: PublicUser | null | undefined
): PublicUser | null {
  if (!primary && !secondary) return null;
  const merged: PublicUser = {};
  for (const source of [secondary, primary]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined && value !== null && value !== '') {
        merged[key] = value;
      }
    }
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

/**
 * Compute a Unix-seconds expiry timestamp from either a JWT `exp` claim or the
 * backend `expiresIn` value. Some backends return milliseconds; normalize
 * large duration values to seconds.
 */
export function computeExpiresAt(expiresIn?: number, accessToken?: string): number {
  if (accessToken) {
    const claims = decodeJwtPayload(accessToken);
    if (claims && typeof claims.exp === 'number' && Number.isFinite(claims.exp)) {
      return Math.floor(claims.exp);
    }
  }

  let seconds = 3600;
  if (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0) {
    seconds = expiresIn;
    if (seconds > 1_000_000) {
      // Likely milliseconds (e.g. 3600000 ms for one hour)
      seconds = seconds / 1000;
    }
  }
  return Math.floor(Date.now() / 1000) + Math.floor(seconds);
}

export function validateRegistrationPayload(input: Partial<RegisterPayload>): string[] {
  const errors: string[] = [];
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  const username = typeof input.username === 'string' ? input.username.trim() : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';

  if (!email) {
    errors.push('Email is required');
  } else if (email.length > 50) {
    errors.push('Email must be at most 50 characters');
  } else if (!EMAIL_RE.test(email)) {
    errors.push('Email address is invalid');
  }

  if (!username) {
    errors.push('Username is required');
  } else if (username.length > 50) {
    errors.push('Username must be at most 50 characters');
  }

  if (!name) {
    errors.push('Name is required');
  } else if (name.length > 50) {
    errors.push('Name must be at most 50 characters');
  }

  if (!password) {
    errors.push('Password is required');
  } else if (password.length > 120) {
    errors.push('Password must be at most 120 characters');
  }

  return errors;
}

export function prepareRegistrationPayload(input: Partial<RegisterPayload>): RegisterPayload {
  const errors = validateRegistrationPayload(input);
  if (errors.length > 0) {
    throw new AuthApiError('VALIDATION_ERROR', errors.join('; '), undefined, errors);
  }
  return {
    email: String(input.email).trim(),
    username: String(input.username).trim(),
    name: String(input.name).trim(),
    password: String(input.password),
  };
}

export function prepareLoginCredentials(input: Partial<LoginCredentials>): LoginCredentials {
  const errors: string[] = [];
  const email = typeof input.email === 'string' ? input.email.trim() : undefined;
  const username = typeof input.username === 'string' ? input.username.trim() : undefined;
  const password = typeof input.password === 'string' ? input.password : '';

  if (!email && !username) {
    errors.push('Email or username is required');
  }
  if (!password) {
    errors.push('Password is required');
  }
  if (email && email.length > 50) {
    errors.push('Email must be at most 50 characters');
  }
  if (username && username.length > 50) {
    errors.push('Username must be at most 50 characters');
  }

  if (errors.length > 0) {
    throw new AuthApiError('VALIDATION_ERROR', errors.join('; '), undefined, errors);
  }

  return {
    ...(email ? { email } : {}),
    ...(username ? { username } : {}),
    password,
  };
}

function sanitizeMessage(message: string, secrets: string[] = []): string {
  let result = message;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      result = result.split(secret).join('***');
    }
  }
  return result;
}

function extractServerMessage(body: any, text: string): string {
  const candidates = [
    body?.message,
    body?.error_description,
    body?.error,
    body?.detail,
    body?.title,
    typeof body === 'string' ? body : undefined,
    text,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      const trimmed = candidate.trim();
      return trimmed.length > 300 ? `${trimmed.slice(0, 300)}...` : trimmed;
    }
  }
  return '';
}

async function parseResponseBody(response: any): Promise<{ body: any; text: string }> {
  let text = '';
  let body: any = null;

  if (typeof response.text === 'function') {
    try {
      text = await response.text();
    } catch {
      text = '';
    }
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
  }

  if (body === null && typeof response.json === 'function') {
    try {
      body = await response.json();
      if (text === '') {
        try {
          text = JSON.stringify(body);
        } catch {
          text = '';
        }
      }
    } catch {
      // Not JSON; leave body null and use text if available
    }
  }

  return { body, text: typeof text === 'string' ? text : '' };
}

async function requestJson(
  url: string,
  init: RequestInit,
  secrets: string[] = []
): Promise<{ ok: boolean; status: number; body: any; text: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
  let response: any;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
  } catch (error: any) {
    const message = sanitizeMessage(error?.message || 'request failed', secrets);
    if (error?.name === 'AbortError') {
      throw new AuthApiError(
        'NETWORK_ERROR',
        `Request to Kvasar API timed out after ${Math.round(CONFIG.requestTimeoutMs / 1000)}s.`,
        undefined,
        undefined,
        error
      );
    }
    throw new AuthApiError(
      'NETWORK_ERROR',
      `Network error contacting Kvasar API: ${message}`,
      undefined,
      undefined,
      error
    );
  } finally {
    clearTimeout(timeout);
  }

  const { body, text } = await parseResponseBody(response);
  const status = typeof response.status === 'number'
    ? response.status
    : response.ok
      ? 200
      : 500;
  const ok = typeof response.ok === 'boolean' ? response.ok : status >= 200 && status < 300;

  return { ok, status, body, text };
}

function extractTokenResponse(body: any): UserTokenResponse {
  const source = body?.data && typeof body.data === 'object' ? body.data : body;
  const accessToken = source?.access_token ?? source?.accessToken;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new AuthApiError(
      'SERVER_ERROR',
      'Authentication response did not contain an access token.',
      502
    );
  }
  const expiresInRaw = source?.expiresIn ?? source?.expires_in ?? source?.expiresInSeconds;
  const expiresIn = typeof expiresInRaw === 'number'
    ? expiresInRaw
    : typeof expiresInRaw === 'string' && expiresInRaw.trim() !== '' && !Number.isNaN(Number(expiresInRaw))
      ? Number(expiresInRaw)
      : undefined;
  const tokenType = typeof source?.token_type === 'string' ? source.token_type : undefined;
  return { accessToken, expiresIn, tokenType };
}

export async function registerUser(input: Partial<RegisterPayload>): Promise<PublicUser> {
  const payload = prepareRegistrationPayload(input);
  const url = `${apiBaseUrl()}/api/v1/register`;
  const res = await requestJson(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(payload),
    },
    [payload.password]
  );

  if (res.ok) {
    const user = toPublicUser(res.body?.user ?? res.body);
    return user ?? {
      email: payload.email,
      username: payload.username,
      name: payload.name,
    };
  }

  const serverMessage = sanitizeMessage(extractServerMessage(res.body, res.text), [payload.password]);
  if (res.status === 409 || /already|exists?|duplicate|taken/i.test(serverMessage)) {
    throw new AuthApiError(
      'ACCOUNT_EXISTS',
      'An account with this email or username already exists. Try `kvasar auth login --headless` instead.',
      res.status
    );
  }
  if (res.status === 400 || res.status === 422) {
    throw new AuthApiError(
      'VALIDATION_ERROR',
      `Registration failed: ${serverMessage || 'invalid account details'}`,
      res.status
    );
  }
  throw new AuthApiError(
    'SERVER_ERROR',
    `Registration failed (${res.status}): ${serverMessage || 'unexpected server error'}`,
    res.status
  );
}

export async function loginUser(input: Partial<LoginCredentials>): Promise<UserTokenResponse> {
  const credentials = prepareLoginCredentials(input);
  const requestBody: Record<string, string> = { password: credentials.password };
  if (credentials.email) requestBody.email = credentials.email;
  if (credentials.username) requestBody.username = credentials.username;

  const url = `${apiBaseUrl()}/api/v1/login`;
  const res = await requestJson(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify(requestBody),
    },
    [credentials.password]
  );

  if (res.ok) {
    return extractTokenResponse(res.body);
  }

  const serverMessage = sanitizeMessage(extractServerMessage(res.body, res.text), [credentials.password]);
  if ([400, 401, 403, 404].includes(res.status)) {
    throw new AuthApiError(
      'INVALID_CREDENTIALS',
      'Invalid credentials. Check your email/username and password.',
      res.status
    );
  }
  throw new AuthApiError(
    'SERVER_ERROR',
    `Login failed (${res.status}): ${serverMessage || 'unexpected server error'}`,
    res.status
  );
}

export async function refreshKvasarToken(accessToken: string): Promise<UserTokenResponse> {
  const url = `${apiBaseUrl()}/api/v1/refresh_token`;
  const res = await requestJson(
    url,
    {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Authorization': `Bearer ${accessToken}`,
      },
    },
    [accessToken]
  );

  if (res.ok) {
    return extractTokenResponse(res.body);
  }

  const serverMessage = extractServerMessage(res.body, res.text);
  if ([400, 401, 403, 404].includes(res.status)) {
    throw new AuthApiError('AUTH_ERROR', 'Session is no longer valid.', res.status);
  }
  throw new AuthApiError(
    'SERVER_ERROR',
    `Token refresh failed (${res.status}): ${serverMessage || 'unexpected server error'}`,
    res.status
  );
}

export async function verifyKvasarWorkspace(accessToken: string): Promise<{ organizations: unknown[] }> {
  const url = `${apiBaseUrl()}/api/v1/organizations/`;
  const res = await requestJson(
    url,
    {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'Authorization': `Bearer ${accessToken}`,
      },
    },
    [accessToken]
  );

  if (res.ok) {
    const organizations = Array.isArray(res.body)
      ? res.body
      : Array.isArray(res.body?.data)
        ? res.body.data
        : [];
    return { organizations };
  }

  if (res.status === 401) {
    throw new AuthApiError(
      'AUTH_ERROR',
      'Session is invalid or expired.',
      res.status
    );
  }
  if (res.status === 403) {
    throw new AuthApiError(
      'WORKSPACE_FORBIDDEN',
      'Kvasar workspace access was denied for this session.',
      res.status
    );
  }
  const serverMessage = extractServerMessage(res.body, res.text);
  throw new AuthApiError(
    'SERVER_ERROR',
    `Workspace verification failed (${res.status}): ${serverMessage || 'unexpected server error'}`,
    res.status
  );
}
