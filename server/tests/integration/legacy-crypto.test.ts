import { describe, expect, it } from 'vitest';
import { CredentialCipher, deriveKey } from '../../src/infrastructure/crypto/credentials.js';
import { checkPassword, hashPassword } from '../../src/modules/auth/password.js';
import { SessionSigner, UrlSigner, hashToken } from '../../src/modules/auth/signatures.js';
import { fixtureJson } from '../support/fixtures.js';

interface Golden {
  secret: string;
  password: string;
  passwordHash: string;
  now: string;
  keys: Record<string, string>;
  credentials: { purpose: string; plaintext: string; aad: string; hex: string }[];
  session: string;
  token: string;
  tokenHash: string;
  media: { path: string; exp: number; tokenId: number; sig: string };
}

const golden = await fixtureJson<Golden>('crypto.json');

describe('Python credential and authentication compatibility', () => {
  it.each(Object.entries(golden.keys))('derives the existing %s key', (purpose, expected) => {
    expect(deriveKey(golden.secret, purpose).toString('hex')).toBe(expected);
  });

  it.each(golden.credentials)('decrypts the $purpose credential without modifying it', (vector) => {
    const cipher = new CredentialCipher(golden.secret);
    const encrypted = Buffer.from(vector.hex, 'hex');
    expect(cipher.decrypt(encrypted, vector.aad).toString('utf8')).toBe(vector.plaintext);
    expect(encrypted.toString('hex')).toBe(vector.hex);
    const roundtrip = cipher.encrypt(vector.plaintext, vector.aad);
    expect(roundtrip[0]).toBe(1);
    expect(roundtrip.length).toBe(Buffer.byteLength(vector.plaintext) + 29);
    expect(cipher.decrypt(roundtrip, vector.aad).toString('utf8')).toBe(vector.plaintext);
    expect(() => cipher.decrypt(encrypted, `${vector.aad}-wrong`)).toThrow();
    expect(() => new CredentialCipher('different-synthetic-key').decrypt(encrypted, vector.aad)).toThrow();
    const damaged = Buffer.from(encrypted);
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
    expect(() => cipher.decrypt(damaged, vector.aad)).toThrow();
  });

  it('rejects truncated and unsupported credential formats', () => {
    const cipher = new CredentialCipher(golden.secret);
    expect(() => cipher.decrypt(Buffer.alloc(28))).toThrow('malformed');
    expect(() => cipher.decrypt(Buffer.alloc(29, 2))).toThrow('malformed');
  });

  it('preserves scrypt parameters and the 64-byte digest', async () => {
    expect(await hashPassword(golden.password, Buffer.from([...Array(16).keys()]))).toBe(golden.passwordHash);
    expect(await checkPassword(golden.password, golden.passwordHash)).toBe(true);
    expect(await checkPassword('wrong', golden.passwordHash)).toBe(false);
    expect(await checkPassword(golden.password, 'broken')).toBe(false);
  });

  it('accepts existing cookies and rejects expired or modified cookies', () => {
    const signer = new SessionSigner(golden.secret, golden.passwordHash);
    const now = Date.parse(golden.now) / 1000;
    expect(signer.validate(golden.session, now)).toBe(true);
    expect(signer.validate(golden.session, now + 7 * 86400 + 1)).toBe(false);
    expect(signer.validate(`${golden.session}x`, now)).toBe(false);
    expect(signer.validate(signer.issue(now), now)).toBe(true);
  });

  it('preserves bearer hashes and signed URL bytes', () => {
    expect(hashToken(golden.token)).toBe(golden.tokenHash);
    const signer = new UrlSigner(golden.secret);
    const { path, exp, tokenId, sig } = golden.media;
    expect(signer.sign(path, exp, tokenId)).toBe(sig);
    expect(signer.verify(path, exp, tokenId, sig, exp)).toBe(true);
    expect(signer.verify(path, exp, tokenId, sig, exp + 1)).toBe(false);
    expect(signer.verify(`${path}1`, exp, tokenId, sig, exp)).toBe(false);
  });
});
