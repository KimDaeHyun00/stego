use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::fmt::Write as _;
use std::time::{SystemTime, UNIX_EPOCH};

type HmacSha256 = Hmac<Sha256>;

// Keep in sync with packages/shared/src/desktopBootstrapToken.ts.
pub const DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS: u64 = 12 * 60 * 60 * 1000;

pub fn random_hex(byte_len: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; byte_len];
    getrandom::fill(&mut bytes).map_err(|error| format!("getrandom failed: {error}"))?;
    Ok(hex_encode(&bytes))
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(&mut out, "{byte:02x}").expect("writing to a String cannot fail");
    }
    out
}

pub fn current_desktop_bootstrap_token(secret: &str, now_ms: u64) -> Result<String, String> {
    let window = now_ms / DESKTOP_BOOTSTRAP_TOKEN_WINDOW_MS;
    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret.as_bytes())
        .map_err(|error| format!("HMAC-SHA256 key init failed: {error}"))?;
    mac.update(format!("t3-desktop-bootstrap:{window}").as_bytes());
    Ok(hex_encode(&mac.finalize().into_bytes()))
}

pub fn current_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::current_desktop_bootstrap_token;

    #[test]
    fn token_matches_server_derivation() {
        let secret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert_eq!(
            current_desktop_bootstrap_token(secret, 86_400_000).expect("token"),
            "48643919cd97f58d58f392e9ebf8c04d3032b45b2155dd8e48f12cc4b94b74f9",
        );
        assert_eq!(
            current_desktop_bootstrap_token("secret", 43_200_000).expect("token"),
            "cafc7bd90664460949f40741d82c4b67a23963ccde52f4da8e32c3b31cdc923e",
        );
    }
}
