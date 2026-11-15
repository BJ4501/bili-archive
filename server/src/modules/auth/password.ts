import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/** 保留 scrypt$盐$摘要 的旧存储格式，固定参数以复用历史密码哈希。 */
export async function hashPassword(password: string, salt = randomBytes(16)): Promise<string> {
  const digest = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 2 ** 14, r: 8, p: 1 }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });

  return `scrypt$${salt.toString('hex')}$${digest.toString('hex')}`;
}

/** 等长字节串使用恒定时间比较；长度不同先返回 false，避免 timingSafeEqual 抛错。 */
export function constantEqual(left: string, right: string): boolean {
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 非法哈希封装返回 false；重新推导使用原盐，底层 scrypt 异常仍向调用方抛出。 */
export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const match = /^scrypt\$([\da-f]+)\$([\da-f]{128})$/.exec(stored);
  if (!match || match[1]!.length % 2 !== 0) return false;

  return constantEqual(await hashPassword(password, Buffer.from(match[1]!, 'hex')), stored);
}
