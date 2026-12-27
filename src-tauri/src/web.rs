//! The deck's connections beyond this PC: the FleetYards and Star Citizen Wiki lookups and the check
//! for a new version, all of which the player turns on or asks for. Every one uses an agent made here.
//!
//! - TLS 1.3 only, with the TLS library's own TLS 1.3 ciphers.
//! - The server's certificate must lead to one of the few root certificates in roots.pem, each with
//!   an RSA 4096 or P-384 key. The roots in Windows are not used, so one added to this PC (by
//!   malware, a workplace or an antivirus program) cannot be used to read or change an answer.
//!   The wiki has a list of its own, roots-wiki.pem, as its authority is not one the others use.
//! - HTTPS only, no redirects (one could send the request to another host), and no proxy picked up
//!   from the environment (`HTTPS_PROXY` and the like).
//!
//! If a site moves to an authority that is not in roots.pem, its connection fails until the deck is
//! updated. That is on purpose.

use std::io::Read;
use std::sync::Arc;
use std::time::Duration;

use rustls::crypto::{aws_lc_rs, CryptoProvider};
use ureq::tls::{parse_pem, Certificate, PemItem, RootCerts, TlsConfig};

/// ISRG (Let's Encrypt), which GitHub's API and FleetYards.net use now, then Sectigo, USERTrust and
/// DigiCert, which GitHub has also used. Checked against Mozilla's list by SHA-256 fingerprint.
const ROOTS: &[u8] = include_bytes!("roots.pem");
/// Google Trust Services, which api.star-citizen.wiki uses. Trusted for the wiki alone. Checked the same way.
const WIKI_ROOTS: &[u8] = include_bytes!("roots-wiki.pem");

/// ureq always offers every TLS version the ciphers allow, so TLS 1.3 only means TLS 1.3 ciphers only.
fn tls13_only() -> CryptoProvider {
    let mut provider = aws_lc_rs::default_provider();
    provider.cipher_suites.retain(|suite| suite.tls13().is_some());
    provider
}

fn roots(pem: &[u8]) -> Vec<Certificate<'static>> {
    parse_pem(pem)
        .filter_map(|item| match item {
            Ok(PemItem::Certificate(certificate)) => Some(certificate),
            _ => None,
        })
        .collect()
}

pub fn agent(timeout: Duration) -> ureq::Agent {
    agent_trusting(ROOTS, timeout)
}

/// For api.star-citizen.wiki only.
pub fn wiki_agent(timeout: Duration) -> ureq::Agent {
    agent_trusting(WIKI_ROOTS, timeout)
}

fn agent_trusting(pem: &[u8], timeout: Duration) -> ureq::Agent {
    let tls = TlsConfig::builder()
        .unversioned_rustls_crypto_provider(Arc::new(tls13_only()))
        .root_certs(RootCerts::new_with_certs(&roots(pem)))
        .build();
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .https_only(true)
        .max_redirects(0)
        .proxy(None)
        .tls_config(tls)
        .build()
        .into()
}

/// The answer's body, up to `max_bytes`; the rest is not read.
pub fn get(agent: &ureq::Agent, url: &str, user_agent: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    get_if_found(agent, url, user_agent, max_bytes)?.ok_or_else(|| "not found (404)".into())
}

/// The same, or `None` if the server says there is no such page.
pub fn get_if_found(agent: &ureq::Agent, url: &str, user_agent: &str, max_bytes: u64) -> Result<Option<Vec<u8>>, String> {
    let mut response = match agent.get(url).header("User-Agent", user_agent).call() {
        Err(ureq::Error::StatusCode(404)) => return Ok(None),
        answer => answer.map_err(|e| e.to_string())?,
    };
    let mut body = Vec::new();
    response.body_mut().as_reader().take(max_bytes).read_to_end(&mut body).map_err(|e| e.to_string())?;
    Ok(Some(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_only_tls_1_3() {
        let provider = tls13_only();
        assert!(!provider.cipher_suites.is_empty());
        assert!(provider.cipher_suites.iter().all(|suite| suite.version().version == rustls::ProtocolVersion::TLSv1_3));
    }

    /// The key of each root, from its SubjectPublicKeyInfo: P-384 by its curve id, RSA by its size
    /// (a 4096-bit key takes 512 bytes and a few more for the exponent and the wrapping).
    #[test]
    fn trusts_only_strong_roots() {
        assert_eq!((roots(ROOTS).len(), roots(WIKI_ROOTS).len()), (7, 1));
        let certificates = [roots(ROOTS), roots(WIKI_ROOTS)].concat();
        let mut store = rustls::RootCertStore::empty();
        for certificate in &certificates {
            store.add(certificate.der().to_vec().into()).unwrap();
        }
        const P384: &[u8] = &[0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22];
        const RSA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];
        let has = |key: &[u8], id: &[u8]| key.windows(id.len()).any(|part| part == id);
        for root in &store.roots {
            let key = root.subject_public_key_info.as_ref();
            assert!(has(key, P384) || (has(key, RSA) && key.len() > 512), "a root's key is too weak");
        }
    }

    /// Calls other sites: run by hand with `cargo test -- --ignored refuses_weaker`.
    #[test]
    #[ignore = "calls other sites"]
    fn refuses_weaker_connections() {
        let agent = agent(Duration::from_secs(20));
        let get = |url| get(&agent, url, "PedestrianFlightDeck", 1 << 10);
        get("https://api.github.com/").unwrap();
        // A server with TLS 1.2 only, a root that is not in roots.pem, and plain HTTP.
        get("https://tls-v1-2.badssl.com:1012/").unwrap_err();
        assert!(get("https://www.google.com/").unwrap_err().contains("UnknownIssuer"));
        get("http://api.github.com/").unwrap_err();
        // The wiki's authority is trusted for the wiki alone, and the wiki's list for nothing else.
        assert!(get("https://api.star-citizen.wiki/").unwrap_err().contains("UnknownIssuer"));
        let wiki = wiki_agent(Duration::from_secs(20));
        assert!(super::get(&wiki, "https://api.github.com/", "PedestrianFlightDeck", 1 << 10).unwrap_err().contains("UnknownIssuer"));
    }
}
