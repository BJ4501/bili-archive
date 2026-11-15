import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** 凭证格式或认证失败的统一错误类型，不透传底层密码学异常。 */
export class DecryptionError extends Error {
  override readonly name = 'DecryptionError';
}

/** 通过 HKDF 的用途标签隔离子密钥，同一主密钥不直接复用于不同协议。 */
export function deriveKey(secret: string, purpose: string, length = 32): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(secret), Buffer.alloc(0), Buffer.from(`bili-archive/v1/${purpose}`), length),
  );
}

/** 保留 Python 密文的版本、12 字节 nonce 和末尾 16 字节 GCM tag。 */
export class CredentialCipher {
  readonly #key: Buffer;

  constructor(secret: string) {
    this.#key = deriveKey(secret, 'credential-enc');
  }

  /** 每次生成新的 nonce；AAD 参与认证但不写入密文，解密时须由调用方提供。 */
  encrypt(plaintext: string | Buffer, aad: string | Buffer = ''): Buffer {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce);
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([Buffer.from([1]), nonce, encrypted, cipher.getAuthTag()]);
  }

  /** 解码固定版本的凭证封装，格式或认证失败统一抛出 DecryptionError。 */
  decrypt(blob: Buffer, aad: string | Buffer = ''): Buffer {
    // 最短封装为 1 字节版本、12 字节 nonce 和 16 字节 tag，可容纳空明文。
    if (blob.length < 29 || blob[0] !== 1) throw new DecryptionError('malformed credential blob');

    try {
      const cipher = createDecipheriv('aes-256-gcm', this.#key, blob.subarray(1, 13));
      cipher.setAAD(Buffer.from(aad));
      cipher.setAuthTag(blob.subarray(-16));
      return Buffer.concat([cipher.update(blob.subarray(13, -16)), cipher.final()]);
    } catch {
      throw new DecryptionError('credential decryption failed');
    }
  }
}
