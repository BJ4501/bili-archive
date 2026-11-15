import { join } from 'node:path';
import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { loadSettings } from '../../src/config/settings.js';
import { CredentialCipher } from '../../src/infrastructure/crypto/credentials.js';
import { Database } from '../../src/infrastructure/database/database.js';
import { BiliClient } from '../../src/integrations/bilibili/client.js';
import { AccountsRepository } from '../../src/modules/accounts/repository.js';
import { AccountsService } from '../../src/modules/accounts/service.js';
import { AuthRepository } from '../../src/modules/auth/repository.js';
import { AuthService } from '../../src/modules/auth/service.js';
import { SettingsRepository } from '../../src/modules/settings/repository.js';
import { SettingsService } from '../../src/modules/settings/service.js';
import { systemClock } from '../../src/shared/time.js';
import { fixtureJson, fixtureText, temporaryDirectory } from '../support/fixtures.js';

const golden = await fixtureJson<{ secret: string; password: string; token: string; session: string; now: string }>(
  'crypto.json',
);
const resources: { db: Database; client: BiliClient }[] = [];
afterEach(async () => {
  for (const { db, client } of resources.splice(0)) {
    await client.close();
    db.close();
  }
});

async function setup() {
  const root = await temporaryDirectory();
  const settings = loadSettings({ APP_SECRET_KEY: golden.secret }, { config_dir: root, data_dir: join(root, 'data') });
  const db = new Database(settings.db_path);
  db.exec(await fixtureText('schema.sql'));
  db.exec(await fixtureText('data.sql'));
  const values = new SettingsService(new SettingsRepository(db), settings);
  const clock = { ...systemClock, now: () => golden.now };
  const dispatcher = new MockAgent();
  dispatcher.disableNetConnect();
  const client = new BiliClient({ dispatcher, rate: 1000000, clock });
  resources.push({ db, client });
  const accounts = new AccountsService(new AccountsRepository(db), new CredentialCipher(golden.secret), client, values);
  accounts.start();
  const auth = new AuthService(new AuthRepository(db), settings, values, clock);
  return { db, accounts, auth, values, client };
}

describe('legacy control data through the new services', () => {
  it('loads old cookie, refresh token and device ciphertext with their original AAD', async () => {
    const { accounts, client } = await setup();
    expect(accounts.loggedIn).toBe(true);
    expect(client.credential?.refreshToken).toBe('synthetic-refresh-token');
    expect(client.credential?.cookies.SESSDATA).toBe('synthetic-cookie');
    expect(client.fingerprint.buvid3).toBe('synthetic-buvid3');
    expect(accounts.current().mid).toBe(9007199254740995n);
    expect(accounts.status()).not.toHaveProperty('cookie_enc');
    expect(accounts.status().fingerprint).not.toHaveProperty('buvid3');
  });
  it('preserves separate mode credentials and the single-current-account invariant', async () => {
    const { db, accounts, client } = await setup();
    const before = db.get<{ cookie_enc: Buffer }>('SELECT cookie_enc FROM account WHERE id=7')!.cookie_enc;
    await accounts.switchMode('main');
    expect(accounts.loggedIn).toBe(false);
    await accounts.switchMode('alt');
    expect(accounts.current().id).toBe(7n);
    expect(client.credential?.refreshToken).toBe('synthetic-refresh-token');
    expect(db.get<{ count: bigint }>('SELECT count(*) AS count FROM account WHERE is_current=1')?.count).toBe(1n);
    expect(db.get<{ cookie_enc: Buffer }>('SELECT cookie_enc FROM account WHERE id=7')!.cookie_enc).toEqual(before);
  });
  it('uses the saved administrator hash, accepts the old session and revokes old bearer tokens', async () => {
    const { auth } = await setup();
    await auth.initialize();
    expect(auth.isAdmin(golden.session)).toBe(true);
    expect(auth.isAdmin(await auth.login(golden.password))).toBe(true);
    expect(auth.bearer(`Bearer ${golden.token}`, 'us:read')?.id).toBe(17n);
    auth.revokeToken(17n);
    expect(auth.bearer(`Bearer ${golden.token}`, 'us:read')).toBeNull();
    expect(auth.activeToken(17n, 'us:read')).toBeNull();
  });
  it('requires an explicit administrator password when no hash exists', async () => {
    const { db, auth } = await setup();
    db.run("DELETE FROM setting WHERE key='admin.password_hash'");
    await expect(auth.initialize()).rejects.toThrow('ADMIN_PASSWORD is required');
    expect(db.get("SELECT value_json FROM setting WHERE key='admin.password_hash'")).toBeUndefined();
  });
  it('reads numeric JSON scalars and validates override updates atomically', async () => {
    const { values } = await setup();
    expect(values.runtime().download_concurrency).toBe(2);
    expect(() => values.update({ download_concurrency: 3, rate_limit_rps: 0 })).toThrow();
    expect(values.runtime().download_concurrency).toBe(2);
    values.update({ download_concurrency: 4 });
    expect(values.runtime().download_concurrency).toBe(4);
    values.update({ download_concurrency: null });
    expect(values.runtime().download_concurrency).toBe(1);
    expect(values.describe().env).not.toHaveProperty('app_secret_key');
    expect(values.describe().env).not.toHaveProperty('admin_password');
  });
});
