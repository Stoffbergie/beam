use std::fmt::Write;

const DEFAULT_URL: &str = "https://beam.stoff.dev";

fn server() -> String {
    let custom = std::env::var("BEAM_URL").ok().filter(|url| !url.is_empty());
    let server = custom.as_deref().unwrap_or(DEFAULT_URL);
    server.trim_end_matches('/').to_string()
}

pub fn server_host() -> String {
    let server = server();
    let host = server.split_once("://").map_or(&*server, |(_, host)| host);
    host.replace([':', '/'], "-")
}

pub fn socket_url(name: &str) -> String {
    let base = server();
    let (scheme, rest) = if let Some(rest) = base.strip_prefix("https://") {
        ("wss://", rest)
    } else if let Some(rest) = base.strip_prefix("http://") {
        ("ws://", rest)
    } else {
        ("", base.as_str())
    };
    format!("{scheme}{rest}/{name}/connect")
}

pub fn random_name() -> anyhow::Result<String> {
    const ALPHABET: &[u8] = b"23456789abcdefghjkmnpqrstuvwxyz";
    let mut name = String::new();
    while name.len() < 8 {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).map_err(|error| anyhow::anyhow!("{error}"))?;
        for byte in bytes {
            if byte < 248 && name.len() < 8 {
                name.push(ALPHABET[byte as usize % ALPHABET.len()] as char);
            }
        }
    }
    Ok(name)
}

pub fn connection_token() -> anyhow::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| anyhow::anyhow!("{error}"))?;
    let mut token = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(token, "{byte:02x}")?;
    }
    Ok(token)
}

#[derive(Debug)]
pub struct Refused(pub u16, pub Option<u64>);

impl std::fmt::Display for Refused {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match (self.0, self.1) {
            (400, _) => write!(
                formatter,
                "names use 1-32 lowercase letters, digits and dashes (400)"
            ),
            (422, _) => write!(
                formatter,
                "that name is reserved by beam; choose another with --name (422)"
            ),
            (409, Some(seconds)) => write!(
                formatter,
                "that beam name is held for its owner to reconnect; try again in {seconds} seconds (409)"
            ),
            (409, None) => write!(
                formatter,
                "that beam name is already in use; choose another with --name (409)"
            ),
            (4000, _) => write!(formatter, "another beam took over this name"),
            (code, _) => write!(formatter, "beam refused to connect ({code})"),
        }
    }
}

impl std::error::Error for Refused {}
