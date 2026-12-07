use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::OnceLock;

fn secret_patterns() -> &'static [(Regex, &'static str)] {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    PATTERNS.get_or_init(|| vec![
        (Regex::new(r"(?s)-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----").unwrap(), "[REDACTED PRIVATE KEY]"),
        (Regex::new(r"\bglpat-[A-Za-z0-9_.-]{20,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\bsk-[A-Za-z0-9_-]{16,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\bAKIA[0-9A-Z]{16}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\bAIza[0-9A-Za-z_-]{35}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b").unwrap(), "[REDACTED]"),
        (Regex::new(r"https://hooks\.slack\.com/services/[A-Za-z0-9/_-]+").unwrap(), "[REDACTED]"),
        (Regex::new(r"(?i)(\b(?:aws_secret_access_key|secret_access_key)\s*[:=]\s*)[A-Za-z0-9/+=]{40}\b").unwrap(), "${1}[REDACTED]"),
        (Regex::new(r"(?i)(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}").unwrap(), "${1}[REDACTED]"),
        (Regex::new(r"(?i)(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|libsql|amqp|amqps)://[^:\s/@]+:)([^@\s/]+)(@)").unwrap(), "${1}[REDACTED]$3"),
        (Regex::new(r"(?i)(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|refresh[_-]?token|session[_-]?token|secret|password|passwd|pwd|token)\s*[:=]\s*)([^\s,;]+)").unwrap(), "${1}[REDACTED]"),
    ])
}
fn shannon_entropy(value: &str) -> f64 {
    let mut counts = HashMap::new();
    for character in value.chars() {
        *counts.entry(character).or_insert(0usize) += 1;
    }
    let length = value.chars().count() as f64;
    counts
        .values()
        .map(|count| {
            let probability = *count as f64 / length;
            -probability * probability.log2()
        })
        .sum()
}
fn high_entropy(token: &str) -> bool {
    if token.len() < 32
        || !token.bytes().any(|b| b.is_ascii_lowercase())
        || !token.bytes().any(|b| b.is_ascii_uppercase())
        || !token.bytes().any(|b| b.is_ascii_digit())
    {
        return false;
    }
    let hex = token.bytes().all(|b| b.is_ascii_hexdigit());
    let uuid = Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
        .unwrap()
        .is_match(token);
    !hex && !uuid && shannon_entropy(token) >= 4.2
}
pub fn redact_secrets(text: &str) -> String {
    let mut output = text.to_string();
    for (pattern, replacement) in secret_patterns() {
        output = pattern.replace_all(&output, *replacement).into_owned();
    }
    let token_re = Regex::new(r"\b[A-Za-z0-9+=_-]{32,200}\b").unwrap();
    token_re
        .replace_all(&output, |captures: &regex::Captures| {
            if high_entropy(&captures[0]) {
                "[REDACTED]".to_string()
            } else {
                captures[0].to_string()
            }
        })
        .into_owned()
}
pub fn escape_memory_delimiters(text: &str) -> String {
    let mut output = text.to_string();
    for tag in [
        "memory_context",
        "main_memories",
        "secondary_memories",
        "session_handoff",
        "project_map",
        "memory_mode",
    ] {
        output = output
            .replace(&format!("<{tag}"), &format!("&lt;{tag}"))
            .replace(&format!("</{tag}"), &format!("&lt;/{tag}"));
    }
    output
}
fn utf16_truncate(text: &str, max: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(max).collect::<Vec<_>>())
}
pub fn normalize_title(text: &str, max: usize) -> String {
    let flat = Regex::new(r"\s+")
        .unwrap()
        .replace_all(text, " ")
        .trim()
        .to_string();
    if flat.encode_utf16().count() <= max {
        flat
    } else {
        format!("{}…", utf16_truncate(&flat, max.saturating_sub(1)))
    }
}
pub fn content_hash(title: &str, body: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{title}\n{body}"));
    hex::encode(hasher.finalize())
}
