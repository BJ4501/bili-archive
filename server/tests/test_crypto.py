import pytest

from bili_archive.crypto import CredentialCipher, DecryptionError, derive_key

from .conftest import TEST_SECRET


def test_roundtrip() -> None:
    cipher = CredentialCipher(TEST_SECRET)
    blob = cipher.encrypt("SESSDATA=abc; bili_jct=def", aad=b"account:1:cookie")
    assert b"SESSDATA" not in blob
    assert cipher.decrypt_str(blob, aad=b"account:1:cookie") == "SESSDATA=abc; bili_jct=def"


def test_nonce_is_random() -> None:
    cipher = CredentialCipher(TEST_SECRET)
    assert cipher.encrypt("x") != cipher.encrypt("x")


def test_wrong_key_fails() -> None:
    blob = CredentialCipher(TEST_SECRET).encrypt("token")
    with pytest.raises(DecryptionError):
        CredentialCipher(TEST_SECRET + "-other").decrypt(blob)


def test_wrong_aad_fails() -> None:
    cipher = CredentialCipher(TEST_SECRET)
    blob = cipher.encrypt("token", aad=b"account:1:cookie")
    with pytest.raises(DecryptionError):
        cipher.decrypt(blob, aad=b"account:2:cookie")


@pytest.mark.parametrize(
    "mutate", [lambda b: b[:10], lambda b: b"\x09" + b[1:], lambda b: b[:-1] + bytes([b[-1] ^ 1])]
)
def test_tampered_blob_fails(mutate) -> None:
    cipher = CredentialCipher(TEST_SECRET)
    with pytest.raises(DecryptionError):
        cipher.decrypt(mutate(cipher.encrypt("token")))


def test_derived_keys_are_purpose_bound() -> None:
    assert derive_key(TEST_SECRET, "a") != derive_key(TEST_SECRET, "b")
    assert len(derive_key(TEST_SECRET, "a")) == 32
