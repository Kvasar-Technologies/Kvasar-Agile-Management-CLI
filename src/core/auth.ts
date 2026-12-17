import { CONFIG, validateConfig } from './config.js';
import { tokenStore } from './token-store.js';
import { executeDeviceFlow, refreshAccessToken, TokenResponse } from '../auth0/device-flow.js';
import {
  AuthApiError,
  AuthMethod,
  LoginCredentials,
  PublicUser,
  RegisterPayload,
  computeExpiresAt,
  decodeJwtPayload,
  loginUser,
  mergePublicUsers,
  prepareRegistrationPayload,
  refreshKvasarToken,
  registerUser,
  toPublicUser,
  verifyKvasarWorkspace,
} from './auth-api.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  idToken?: string;
  expiresAt: number; // Unix timestamp in seconds
  authMethod?: AuthMethod;
}

export interface AuthStatus {
  authenticated: boolean;
  method: AuthMethod | null;
  expired: boolean;
  expiringSoon: boolean;
  expiresAt?: number;
  user?: PublicUser | null;
  workspaceAccess?: boolean;
  workspaceCount?: number;
  error?: string;
}

export interface HeadlessLoginResult {
  user: PublicUser | null;
  method: AuthMethod;
}

export interface RegistrationResult {
  user: PublicUser | null;
  method: AuthMethod;
}

const VALID_AUTH_METHODS: AuthMethod[] = ['auth0-device', 'password', 'env', 'override', 'stored'];

function normalizeAuthMethod(raw: string | null): AuthMethod | null {
  if (raw && (VALID_AUTH_METHODS as string[]).includes(raw)) {
    return raw as AuthMethod;
  }
  return null;
}

/**
 * Authentication Service
 * Manages login (Auth0 device flow and headless backend credential login),
 * headless registration, logout, token refresh, and validity checks.
 */
export class AuthService {
  private currentTokens: AuthTokens | null = null;
  private currentUser: PublicUser | null = null;
  private overrideToken: string | null = null;
  private overrideSource: AuthMethod | null = null;
  private initialized: boolean = false;

  constructor() {
    // Don't load tokens automatically; call initialize() explicitly
  }

  /**
   * Initialize the auth service by loading tokens from storage.
   * Also picks up KVASAR_API_TOKEN when present (useful for CI/agents).
   */
  async initialize(force: boolean = false): Promise<void> {
    if (this.initialized && !force) return;
    if (!force && !this.overrideToken) {
      const envToken = process.env.KVASAR_API_TOKEN;
      if (envToken && envToken.trim().length > 0) {
        this.overrideToken = envToken.trim();
        this.overrideSource = 'env';
      }
    }
    await this.loadTokensFromStorage();
    this.initialized = true;
  }

  /**
   * Reset in-memory state (used between tests; does not delete stored tokens).
   */
  resetForTests(): void {
    this.currentTokens = null;
    this.currentUser = null;
    this.overrideToken = null;
    this.overrideSource = null;
    this.initialized = false;
  }

  /**
   * Load tokens and safe profile metadata from secure storage
   */
  private async loadTokensFromStorage(): Promise<void> {
    const [
      accessToken,
      refreshToken,
      expiresAt,
      idToken,
      storedMethod,
      storedProfile,
    ] = await Promise.all([
      tokenStore.getAccessToken(),
      tokenStore.getRefreshToken(),
      tokenStore.getExpiresAt(),
      tokenStore.getIdToken(),
      tokenStore.getAuthMethod(),
      tokenStore.getUserProfile(),
    ]);

    if (accessToken && expiresAt) {
      const authMethod =
        normalizeAuthMethod(storedMethod) ??
        (refreshToken || idToken ? 'auth0-device' : 'stored');
      this.currentTokens = {
        accessToken,
        refreshToken: refreshToken || '',
        ...(idToken && { idToken }),
        expiresAt,
        authMethod,
      };

      const storedUser = storedProfile ? toPublicUser(storedProfile) : null;
      const idUser = idToken ? toPublicUser(decodeJwtPayload(idToken)) : null;
      const accessUser = toPublicUser(decodeJwtPayload(accessToken));
      this.currentUser = mergePublicUsers(
        mergePublicUsers(storedUser, idUser),
        accessUser
      );
    } else {
      this.currentTokens = null;
      this.currentUser = null;
    }
  }

  /**
   * Check if we have valid (non-expired) tokens
   */
  isAuthenticated(): boolean {
    if (this.overrideToken) {
      return true; // Explicit override/env token is always considered authenticated
    }
    if (!this.currentTokens) {
      return false;
    }
    // Consider token expired if less than 60 seconds remaining
    const now = Math.floor(Date.now() / 1000);
    return this.currentTokens.expiresAt > now + 60;
  }

  /**
   * Set an access token override (for --access-token flag or KVASAR_API_TOKEN)
   */
  setOverrideToken(token: string, source: AuthMethod = 'override'): void {
    this.overrideToken = token;
    this.overrideSource = source;
  }

  /**
   * Clear the access token override
   */
  clearOverrideToken(): void {
    this.overrideToken = null;
    this.overrideSource = null;
  }

  /**
   * Return the active authentication method without exposing any token.
   */
  getAuthMethod(): AuthMethod | null {
    if (this.overrideToken) {
      return this.overrideSource || 'override';
    }
    if (this.currentTokens) {
      return this.currentTokens.authMethod || (this.currentTokens.refreshToken ? 'auth0-device' : 'stored');
    }
    return null;
  }

  private canRefresh(): boolean {
    if (!this.currentTokens) return false;
    if (this.currentTokens.refreshToken) return true;
    return this.currentTokens.authMethod === 'password' || this.currentTokens.authMethod === 'stored';
  }

  /**
   * Get current access token, refreshing if needed
   */
  async getAccessToken(): Promise<string> {
    if (this.overrideToken) {
      return this.overrideToken;
    }
    if (!this.currentTokens) {
      throw new Error('Not authenticated. Run `kvasar login` or `kvasar auth login --headless` first.');
    }
    if (!this.isAuthenticated()) {
      if (this.canRefresh()) {
        await this.refresh();
      } else {
        throw new Error('Session expired. Please run `kvasar auth login --headless` again.');
      }
    }

    return this.currentTokens!.accessToken;
  }

  /**
   * Login using Auth0 Device Flow (browser/device verification).
   * Kept for backwards compatibility; --headless uses the backend credential API.
   */
  async login(): Promise<void> {
    const validation = validateConfig();
    if (!validation.valid) {
      throw new Error(`Configuration error: ${validation.errors.join(', ')}`);
    }

    console.log('Starting authentication...');

    const tokens = await executeDeviceFlow(async (verificationUri, userCode) => {
      console.log('');
      console.log('┌─────────────────────────────────────────────────────┐');
      console.log('│               Kvasar Authentication                │');
      console.log('├─────────────────────────────────────────────────────┤');
      console.log(`│  Browser: ${verificationUri.padEnd(44)} │`);
      console.log(`│  Code:    ${userCode.padEnd(44)} │`);
      console.log('└─────────────────────────────────────────────────────┘');
      console.log('Waiting for authorization...');
    });

    await this.storeAuth0Tokens(tokens);
    console.log('✓ Authentication successful!');
  }

  /**
   * Headless login using the Kvasar backend credential endpoint.
   * Does not open a browser or start a localhost callback server.
   */
  async loginHeadless(
    credentials: Partial<LoginCredentials>,
    options: { user?: PublicUser | null } = {}
  ): Promise<HeadlessLoginResult> {
    const response = await loginUser(credentials);
    const expiresAt = computeExpiresAt(response.expiresIn, response.accessToken);
    const now = Math.floor(Date.now() / 1000);
    if (expiresAt <= now) {
      throw new AuthApiError(
        'AUTH_ERROR',
        'Kvasar API returned an expired session. Please try again.'
      );
    }

    const identifier = {
      ...(credentials.email ? { email: credentials.email.trim() } : {}),
      ...(credentials.username ? { username: credentials.username.trim() } : {}),
    };
    const tokenUser = toPublicUser(decodeJwtPayload(response.accessToken));
    const user = mergePublicUsers(
      options.user ?? null,
      mergePublicUsers(tokenUser, identifier)
    );

    await this.persistSession({
      accessToken: response.accessToken,
      refreshToken: '',
      idToken: undefined,
      expiresAt,
      authMethod: 'password',
      user,
      preserveExisting: false,
    });

    return { user: this.currentUser, method: 'password' };
  }

  /**
   * Headless registration followed by automatic login.
   * If registration succeeds but login fails we surface a distinct error that
   * tells the user the account exists and how to sign in.
   */
  async registerHeadless(payload: Partial<RegisterPayload>): Promise<RegistrationResult> {
    const prepared = prepareRegistrationPayload(payload);
    const registeredUser = await registerUser(prepared);

    try {
      return await this.loginHeadless(
        { email: prepared.email, username: prepared.username, password: prepared.password },
        { user: registeredUser }
      );
    } catch (error: any) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeMessage = rawMessage.split(prepared.password).join('***');
      throw new AuthApiError(
        'LOGIN_AFTER_REGISTER_FAILED',
        `Account was created, but automatic login failed: ${safeMessage}. Run \`kvasar auth login --headless --email ${prepared.email}\` to sign in.`,
        error?.status,
        undefined,
        error
      );
    }
  }

  async loginWithDeviceFlow(): Promise<PublicUser | null> {
    await this.login();
    return this.currentUser;
  }

  /**
   * Logout - clear all stored tokens and cached profile
   */
  async logout(options: { keepTokens?: boolean } = {}): Promise<void> {
    if (!options.keepTokens) {
      await tokenStore.clearAll();
    }
    this.currentTokens = null;
    this.currentUser = null;
    this.overrideToken = null;
    this.overrideSource = null;
  }

  /**
   * Return the current user's safe public profile.
   * Never returns raw tokens, even when a stored token cannot be decoded.
   */
  async whoami(): Promise<PublicUser | null> {
    if (this.overrideToken) {
      return toPublicUser(decodeJwtPayload(this.overrideToken));
    }

    if (!this.currentTokens) {
      return this.currentUser;
    }

    const idUser = this.currentTokens.idToken
      ? toPublicUser(decodeJwtPayload(this.currentTokens.idToken))
      : null;
    const accessUser = toPublicUser(decodeJwtPayload(this.currentTokens.accessToken));
    return mergePublicUsers(
      mergePublicUsers(this.currentUser, idUser),
      accessUser
    );
  }

  /**
   * Build a safe authentication status summary.
   * Optionally attempts a token refresh and/or verifies workspace access.
   */
  async getStatus(options: { refresh?: boolean; verify?: boolean } = {}): Promise<AuthStatus> {
    let statusError: string | undefined;

    if (
      options.refresh &&
      !this.overrideToken &&
      !this.isAuthenticated() &&
      this.canRefresh()
    ) {
      try {
        await this.refresh();
      } catch (error: any) {
        statusError = error instanceof Error ? error.message : String(error);
      }
    }

    const status: AuthStatus = {
      authenticated: this.isAuthenticated(),
      method: this.getAuthMethod(),
      expired: false,
      expiringSoon: false,
    };

    if (this.overrideToken) {
      status.authenticated = true;
      status.user = await this.whoami();
    } else if (this.currentTokens) {
      const now = Math.floor(Date.now() / 1000);
      status.expiresAt = this.currentTokens.expiresAt;
      status.expired = this.currentTokens.expiresAt <= now;
      status.expiringSoon =
        this.currentTokens.expiresAt > now && this.currentTokens.expiresAt <= now + 60;
      status.user = await this.whoami();
    } else {
      status.user = null;
    }

    if (options.verify) {
      if (!status.authenticated) {
        status.workspaceAccess = false;
        status.error = statusError || 'Not authenticated';
        return status;
      }
      try {
        const token = await this.getAccessToken();
        const { organizations } = await verifyKvasarWorkspace(token);
        status.workspaceAccess = true;
        status.workspaceCount = organizations.length;
      } catch (error: any) {
        status.workspaceAccess = false;
        status.error = error instanceof Error ? error.message : String(error);
        if (error instanceof AuthApiError && error.code === 'AUTH_ERROR') {
          await this.clearStoredSession();
          status.authenticated = false;
          status.expired = true;
        }
      }
    }

    if (statusError) {
      status.error = statusError;
    }

    return status;
  }

  /**
   * Verify the current session against the Kvasar workspace API.
   * Returns workspace authorization separately from authentication.
   */
  async verifySession(): Promise<{ workspaceAccess: boolean; organizationCount: number; user: PublicUser | null }> {
    const token = await this.getAccessToken();
    const { organizations } = await verifyKvasarWorkspace(token);
    return {
      workspaceAccess: true,
      organizationCount: organizations.length,
      user: await this.whoami(),
    };
  }

  private deriveUserFromTokens(idToken?: string, accessToken?: string): PublicUser | null {
    const idUser = idToken ? toPublicUser(decodeJwtPayload(idToken)) : null;
    const accessUser = accessToken ? toPublicUser(decodeJwtPayload(accessToken)) : null;
    return mergePublicUsers(idUser, accessUser);
  }

  private async storeAuth0Tokens(tokens: TokenResponse): Promise<void> {
    const expiresAt = computeExpiresAt(tokens.expires_in, tokens.access_token);
    const user = this.deriveUserFromTokens(tokens.id_token, tokens.access_token);
    await this.persistSession({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || '',
      idToken: tokens.id_token,
      expiresAt,
      authMethod: 'auth0-device',
      user,
      preserveExisting: false,
    });
  }

  /**
   * Persist a session atomically. Passwords are never passed here or stored.
   */
  private async persistSession(params: {
    accessToken: string;
    refreshToken?: string;
    idToken?: string;
    expiresAt: number;
    authMethod: AuthMethod;
    user?: PublicUser | null;
    preserveExisting?: boolean;
  }): Promise<void> {
    const previous = this.currentTokens;
    const preserve = params.preserveExisting === true;
    const refreshToken =
      params.refreshToken !== undefined
        ? params.refreshToken
        : preserve
          ? previous?.refreshToken || ''
          : '';
    const idToken =
      params.idToken !== undefined
        ? params.idToken
        : preserve
          ? previous?.idToken
          : undefined;

    let user: PublicUser | null;
    if (params.user !== undefined) {
      user = params.user ?? null;
    } else if (preserve) {
      user = this.currentUser;
    } else {
      user = null;
    }

    // Persist the complete session in one atomic write.
    await tokenStore.setMany({
      [CONFIG.tokens.accessTokenKey]: params.accessToken,
      [CONFIG.tokens.refreshTokenKey]: refreshToken,
      [CONFIG.tokens.expiresAtKey]: String(params.expiresAt),
      // Store empty string when absent so old tokens cannot linger.
      [CONFIG.tokens.idTokenKey]: idToken || '',
      [CONFIG.tokens.authMethodKey]: params.authMethod,
      [CONFIG.tokens.userProfileKey]: JSON.stringify(user || {}),
    });

    this.currentTokens = {
      accessToken: params.accessToken,
      refreshToken,
      ...(idToken && { idToken }),
      expiresAt: params.expiresAt,
      authMethod: params.authMethod,
    };
    this.currentUser = user;
  }

  private async clearStoredSession(): Promise<void> {
    await tokenStore.clearAll();
    this.currentTokens = null;
    this.currentUser = null;
  }

  /**
   * Refresh the access token using Auth0 refresh token or the Kvasar API
   * refresh endpoint (for headless password sessions).
   */
  private async refresh(): Promise<void> {
    if (!this.currentTokens) {
      throw new Error('Not authenticated. Run `kvasar login` or `kvasar auth login --headless` first.');
    }

    const previous = { ...this.currentTokens };

    try {
      if (previous.refreshToken) {
        const tokens = await refreshAccessToken(previous.refreshToken);
        const expiresAt = computeExpiresAt(tokens.expires_in, tokens.access_token);
        const user = mergePublicUsers(
          this.deriveUserFromTokens(tokens.id_token, tokens.access_token),
          this.currentUser
        );
        await this.persistSession({
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          idToken: tokens.id_token,
          expiresAt,
          authMethod: 'auth0-device',
          user,
          preserveExisting: true,
        });
        return;
      }

      const tokens = await refreshKvasarToken(previous.accessToken);
      const expiresAt = computeExpiresAt(tokens.expiresIn, tokens.accessToken);
      const user = mergePublicUsers(
        this.deriveUserFromTokens(undefined, tokens.accessToken),
        this.currentUser
      );
      await this.persistSession({
        accessToken: tokens.accessToken,
        refreshToken: '',
        idToken: undefined,
        expiresAt,
        authMethod: previous.authMethod === 'auth0-device' ? 'password' : previous.authMethod || 'password',
        user,
        preserveExisting: true,
      });
    } catch (error: any) {
      if (error instanceof AuthApiError) {
        if (error.code === 'NETWORK_ERROR') {
          throw new Error(`Unable to refresh session: ${error.message}`);
        }
        if (error.code === 'SERVER_ERROR') {
          throw new Error(`Unable to refresh session: ${error.message}`);
        }
        if (error.code === 'AUTH_ERROR' || error.code === 'INVALID_CREDENTIALS') {
          await this.clearStoredSession();
          throw new Error('Session expired. Please run `kvasar auth login --headless` again.');
        }
      }
      // Auth0 refresh failures are plain Errors; clear the invalid session.
      await this.clearStoredSession();
      throw new Error('Session expired. Please run `kvasar auth login --headless` again.');
    }
  }
}

export const authService = new AuthService();

/**
 * Resolve access token for MCP server and other consumers.
 * Automatically refreshes an expired session when possible.
 */
export async function resolveAccessToken(): Promise<string> {
  return await authService.getAccessToken();
}
