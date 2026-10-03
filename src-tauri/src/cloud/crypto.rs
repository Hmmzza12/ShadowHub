use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use zeroize::Zeroizing;

pub const CHUNK_BYTES: usize = 4 * 1024 * 1024;
pub const ENVELOPE_OVERHEAD: usize = 44;
type Result<T> = std::result::Result<T, String>;

/// Deliberately neither Debug nor Serialize. Only explicit secure-store encoding.
pub struct Key(Zeroizing<[u8; 32]>);
impl Key {
    pub fn generate() -> Result<Self> {
        let mut key = Zeroizing::new([0; 32]);
        SystemRandom::new()
            .fill(&mut *key)
            .map_err(|_| "cloud_random_failed")?;
        Ok(Self(key))
    }
    pub fn decode(value: &str) -> Result<Self> {
        if value.len() != 43 {
            return Err("cloud_invalid_key".into());
        }
        let decoded = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(value)
                .map_err(|_| "cloud_invalid_key")?,
        );
        let bytes: [u8; 32] = decoded
            .as_slice()
            .try_into()
            .map_err(|_| "cloud_invalid_key")?;
        Ok(Self(Zeroizing::new(bytes)))
    }
    pub fn encode_for_secure_store(&self) -> Zeroizing<String> {
        Zeroizing::new(URL_SAFE_NO_PAD.encode(self.0.as_slice()))
    }
    pub fn seal(&self, context: &str, plaintext: &[u8]) -> Result<Vec<u8>> {
        if plaintext.len() > CHUNK_BYTES || context.len() > 512 {
            return Err("cloud_object_limit".into());
        }
        let mut nonce = [0; 24];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| "cloud_random_failed")?;
        let cipher =
            XChaCha20Poly1305::new_from_slice(&*self.0).map_err(|_| "cloud_invalid_key")?;
        let aad = format!("SHADOW-HUB-CLOUD/1/{context}");
        let encrypted = cipher
            .encrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: plaintext,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| "cloud_encrypt_failed")?;
        let mut envelope = Vec::with_capacity(encrypted.len() + 28);
        envelope.extend_from_slice(b"SHC1");
        envelope.extend_from_slice(&nonce);
        envelope.extend_from_slice(&encrypted);
        Ok(envelope)
    }
    pub fn open(&self, context: &str, envelope: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
        if envelope.len() < ENVELOPE_OVERHEAD
            || envelope.len() > CHUNK_BYTES + ENVELOPE_OVERHEAD
            || envelope.get(..4) != Some(b"SHC1")
            || context.len() > 512
        {
            return Err("cloud_invalid_envelope".into());
        }
        let nonce: [u8; 24] = envelope[4..28]
            .try_into()
            .map_err(|_| "cloud_invalid_envelope")?;
        let cipher =
            XChaCha20Poly1305::new_from_slice(&*self.0).map_err(|_| "cloud_invalid_key")?;
        let aad = format!("SHADOW-HUB-CLOUD/1/{context}");
        cipher
            .decrypt(
                &XNonce::from(nonce),
                Payload {
                    msg: &envelope[28..],
                    aad: aad.as_bytes(),
                },
            )
            .map(Zeroizing::new)
            .map_err(|_| "cloud_authentication_failed".into())
    }
    /// Keyed identity prevents exposing a dictionary-testable plaintext content hash.
    pub fn content_identity(&self, identity: &str) -> String {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &*self.0);
        let tag = hmac::sign(
            &key,
            format!("SHADOW-HUB-CLOUD/content/1/{identity}").as_bytes(),
        );
        tag.as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }
    pub fn wrap(&self, account: &str, recovery: &Key) -> Result<String> {
        Ok(URL_SAFE_NO_PAD.encode(recovery.seal(&format!("{account}/key-wrap"), &*self.0)?))
    }
    pub fn recover(account: &str, wrapped: &str, recovery: &Key) -> Result<Self> {
        if wrapped.len() > 256 {
            return Err("cloud_invalid_wrapped_key".into());
        }
        let envelope = URL_SAFE_NO_PAD
            .decode(wrapped)
            .map_err(|_| "cloud_invalid_wrapped_key")?;
        let plain = recovery.open(&format!("{account}/key-wrap"), &envelope)?;
        let bytes: [u8; 32] = plain
            .as_slice()
            .try_into()
            .map_err(|_| "cloud_invalid_wrapped_key")?;
        Ok(Self(Zeroizing::new(bytes)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn envelope_authenticates_context_bytes_version_and_key() {
        let key = Key::generate().unwrap();
        let one = key.seal("account/object", b"synthetic save").unwrap();
        let two = key.seal("account/object", b"synthetic save").unwrap();
        assert_ne!(one, two);
        assert_eq!(
            &**key.open("account/object", &one).unwrap(),
            b"synthetic save"
        );
        assert!(key.open("other/object", &one).is_err());
        assert!(Key::generate()
            .unwrap()
            .open("account/object", &one)
            .is_err());
        for index in [0, 4, 28, one.len() - 1] {
            let mut corrupted = one.clone();
            corrupted[index] ^= 1;
            assert!(key.open("account/object", &corrupted).is_err());
        }
        assert!(key.open("account/object", &one[..30]).is_err());
        assert!(key
            .seal("account/object", &vec![0; CHUNK_BYTES + 1])
            .is_err());
    }
    #[test]
    fn recovery_is_account_bound_and_wrong_material_cannot_decrypt() {
        let key = Key::generate().unwrap();
        let recovery = Key::generate().unwrap();
        let wrapped = key.wrap("account", &recovery).unwrap();
        assert_eq!(
            *Key::recover("account", &wrapped, &recovery)
                .unwrap()
                .encode_for_secure_store(),
            *key.encode_for_secure_store()
        );
        assert!(Key::recover("other", &wrapped, &recovery).is_err());
        assert!(Key::recover("account", &wrapped, &Key::generate().unwrap()).is_err());
        assert_eq!(key.content_identity("hash"), key.content_identity("hash"));
        assert_ne!(
            key.content_identity("hash"),
            recovery.content_identity("hash")
        );
        assert!(Key::decode("bad key").is_err());
    }
}
