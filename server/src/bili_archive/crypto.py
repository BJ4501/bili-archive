from __future__ import annotations

import os

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

KEY_INFO_PREFIX = b"bili-archive/v1/"
CREDENTIAL_PURPOSE = "credential-enc"
FORMAT_VERSION = 1
NONCE_SIZE = 12


class DecryptionError(ValueError):
    pass


def derive_key(secret: str, purpose: str, length: int = 32) -> bytes:
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=length,
        salt=None,
        info=KEY_INFO_PREFIX + purpose.encode(),
    )
    return hkdf.derive(secret.encode())


class CredentialCipher:
    """AES-256-GCM for stored credentials (F-AUTH-5). Layout: version | nonce | ciphertext+tag."""

    def __init__(self, secret: str) -> None:
        self._aead = AESGCM(derive_key(secret, CREDENTIAL_PURPOSE))

    def encrypt(self, plaintext: str | bytes, aad: bytes = b"") -> bytes:
        data = plaintext.encode() if isinstance(plaintext, str) else plaintext
        nonce = os.urandom(NONCE_SIZE)
        return bytes([FORMAT_VERSION]) + nonce + self._aead.encrypt(nonce, data, aad)

    def decrypt(self, blob: bytes, aad: bytes = b"") -> bytes:
        if len(blob) < 1 + NONCE_SIZE + 16 or blob[0] != FORMAT_VERSION:
            raise DecryptionError("malformed credential blob")
        nonce, ciphertext = blob[1 : 1 + NONCE_SIZE], blob[1 + NONCE_SIZE :]
        try:
            return self._aead.decrypt(nonce, ciphertext, aad)
        except Exception as exc:
            raise DecryptionError("credential decryption failed") from exc

    def decrypt_str(self, blob: bytes, aad: bytes = b"") -> str:
        return self.decrypt(blob, aad).decode()
