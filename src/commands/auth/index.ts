import { Command } from 'commander';
import { createLoginCommand, loginCommand } from './login.js';
import { createLogoutCommand, logoutCommand } from './logout.js';
import { createWhoamiCommand, whoamiCommand } from './whoami.js';
import { createRegisterCommand, registerCommand } from './register.js';
import { createStatusCommand, statusCommand } from './status.js';

/**
 * Auth subcommand group (`kvasar auth status|login|register|logout|whoami`).
 * Legacy top-level commands (`kvasar login`, `kvasar logout`, `kvasar whoami`,
 * `kvasar register`) remain registered for backwards compatibility.
 */
export function createAuthCommand(): Command {
  return new Command('auth')
    .description('Authentication, registration, and session management')
    .addCommand(createStatusCommand())
    .addCommand(createLoginCommand())
    .addCommand(createRegisterCommand())
    .addCommand(createLogoutCommand())
    .addCommand(createWhoamiCommand());
}

export const authCommand = createAuthCommand();

export function registerAuthCommands(program: Command): void {
  program.addCommand(authCommand);
}

// Legacy top-level command instances (kept exported for compatibility)
export const authCommands = [loginCommand, logoutCommand, whoamiCommand, registerCommand, statusCommand];
