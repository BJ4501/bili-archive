import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export async function hashPassword(password: string, salt = randomBytes(16)): Promise<string> {
  const digest = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 2 ** 14, r: 8, p: 1 }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
  return `scrypt$${salt.toString('hex')}$${digest.toString('hex')}`;
}

export function constantEqual(left: string, right: string): boolean {
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const match = /^scrypt\$([\da-f]+)\$([\da-f]{128})$/.exec(stored);
  if (!match || match[1]!.length % 2 !== 0) return false;
  return constantEqual(await hashPassword(password, Buffer.from(match[1]!, 'hex')), stored);
}
