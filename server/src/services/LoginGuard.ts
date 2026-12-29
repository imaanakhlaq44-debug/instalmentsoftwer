import { ipKeyGenerator } from 'express-rate-limit';

import { AppError } from '../utils/AppError.js';

/** Wrong passwords for one account from one network before that network must wait. */
export const MAX_FAILED_ATTEMPTS = 5;
/** Wrong passwords for one account from everywhere together before everyone must wait. */
export const MAX_FAILED_ATTEMPTS_ALL_NETWORKS = 50;
export const LOCKOUT_MINUTES = 15;

const LOCKOUT_MS = LOCKOUT_MINUTES * 60_000;
/** Accounts remembered before expired ones are swept out. */
const SWEEP_AT = 5_000;

interface Tally {
  count: number;
  until: number;
}

interface AccountTally extends Tally {
  networks: Map<string, Tally>;
}

/**
 * Limits password guessing without letting a stranger lock the owner out.
 *
 * Wrong passwords are counted per account AND network: whoever guesses is made
 * to wait, while the owner signs in from their own connection. A second, higher
 * limit over all networks stops guessing spread over many addresses.
 *
 * The key is whatever email was typed, whether or not an account has it, so an
 * unknown address answers exactly as a real one. An attempt is counted before
 * the password is checked — requests arriving together cannot slip past — and
 * a correct password clears it again.
 *
 * Kept in memory, like the request rate limits: the API is a single process,
 * and a restart costs an attacker's tally only.
 */
export class LoginGuard {
  private static readonly accounts = new Map<string, AccountTally>();

  /** Counts an attempt, or refuses it. Returns the network's tally including this attempt. */
  public static attempt(account: string, ipAddress: string | undefined): number {
    const now = Date.now();
    const key = this.accountKey(account);
    const network = this.networkKey(ipAddress);

    if (this.accounts.size >= SWEEP_AT) this.sweep(now);

    let entry = this.accounts.get(key);
    if (!entry || entry.until <= now) {
      entry = { count: 0, until: 0, networks: new Map() };
      this.accounts.set(key, entry);
    }
    let own = entry.networks.get(network);
    if (!own || own.until <= now) {
      own = { count: 0, until: 0 };
      entry.networks.set(network, own);
    }

    const waitUntil =
      own.count >= MAX_FAILED_ATTEMPTS
        ? own.until
        : entry.count >= MAX_FAILED_ATTEMPTS_ALL_NETWORKS
        ? entry.until
        : 0;
    if (waitUntil > now) {
      const minutesLeft = Math.ceil((waitUntil - now) / 60_000);
      throw new AppError(`Too many failed login attempts. Try again in ${minutesLeft} minute(s).`, 429);
    }

    own.count += 1;
    entry.count += 1;
    own.until = entry.until = now + LOCKOUT_MS;
    return own.count;
  }

  /** The password was right: this network's attempts no longer count. */
  public static succeeded(account: string, ipAddress: string | undefined): void {
    const entry = this.accounts.get(this.accountKey(account));
    const network = this.networkKey(ipAddress);
    const own = entry?.networks.get(network);
    if (!entry || !own) return;
    entry.count = Math.max(0, entry.count - own.count);
    entry.networks.delete(network);
  }

  /** A new password was set: nobody has guessed at that one yet. */
  public static forget(account: string): void {
    this.accounts.delete(this.accountKey(account));
  }

  /** Tests only. */
  public static reset(): void {
    this.accounts.clear();
  }

  private static accountKey(account: string): string {
    return account.trim().toLowerCase();
  }

  /** One IPv6 customer holds a whole range of addresses, so the range is the network. */
  private static networkKey(ipAddress: string | undefined): string {
    return ipAddress && ipAddress !== 'unknown' ? ipKeyGenerator(ipAddress) : 'unknown';
  }

  private static sweep(now: number): void {
    for (const [key, entry] of this.accounts) if (entry.until <= now) this.accounts.delete(key);
  }
}
