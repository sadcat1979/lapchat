import type { LdapConfig } from '../config.js';

export interface LdapAuthResult {
  login: string;
  displayName: string;
}

/**
 * Optional LDAP / Active Directory integration point.
 *
 * The MVP ships with a disabled stub. To enable real LDAP auth:
 *  1. Implement `authenticate()` using an LDAP client (e.g. `ldapts`):
 *     bind with LDAP_BIND_DN / LDAP_BIND_PASSWORD, search under LDAP_BASE_DN
 *     with LDAP_USER_FILTER ({{login}} placeholder), then bind as the found DN
 *     with the supplied password.
 *  2. Return the normalized login and display name on success.
 *  3. Set LDAP_ENABLED=true and the LDAP_* environment variables.
 *
 * Users with auth_source='ldap' are authenticated through this provider and
 * provisioned just-in-time on first successful login.
 */
export interface LdapProvider {
  readonly enabled: boolean;
  authenticate(login: string, password: string): Promise<LdapAuthResult | null>;
}

export class DisabledLdapProvider implements LdapProvider {
  readonly enabled = false;

  constructor(readonly config: LdapConfig) {}

  async authenticate(): Promise<LdapAuthResult | null> {
    return null;
  }
}

export function createLdapProvider(config: LdapConfig): LdapProvider {
  // Real implementation is intentionally not bundled in the MVP.
  // Even with LDAP_ENABLED=true the stub refuses authentication until a
  // concrete provider is wired in (see README, section "LDAP / Active Directory").
  return new DisabledLdapProvider(config);
}
