use std::borrow::Cow;

use crate::borrowed::JValue;
use crate::types::Provider;

/// Selection states are the finite tree fragments declared by claudeUsageFormat/codexUsageFormat.
/// `All` corresponds to a `true` leaf in SelectedFields; once it is reached every descendant is
/// retained. The other states are partial object nodes. This encoding avoids allocating path strings
/// while scanning every object key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Selection {
    None,
    All,
    ClaudeRoot,
    ClaudeMessage,
    CodexRoot,
    CodexPayload,
    CodexThreadSettings,
    CodexSource,
    CodexSubagent,
    CodexThreadSpawn,
    CodexInfo,
    GrokRoot,
    GrokParams,
    GrokMeta,
    GrokUpdate,
    PiRoot,
    PiMessage,
    MuseRoot,
    MuseStream,
    MusePayload,
    MuseEvent,
}

impl Selection {
    fn root(provider: Provider) -> Self {
        match provider {
            Provider::Claude => Self::ClaudeRoot,
            Provider::Codex => Self::CodexRoot,
            Provider::Grok => Self::GrokRoot,
            Provider::Pi => Self::PiRoot,
            Provider::Muse => Self::MuseRoot,
        }
    }

    fn object_child(self, key: &str) -> Self {
        match self {
            Self::All => Self::All,
            Self::ClaudeRoot => match key {
                "type" | "timestamp" | "requestId" | "sessionId" | "costUSD" => Self::All,
                "message" => Self::ClaudeMessage,
                _ => Self::None,
            },
            Self::ClaudeMessage => match key {
                "id" | "model" | "usage" => Self::All,
                _ => Self::None,
            },
            Self::CodexRoot => match key {
                "type" | "timestamp" => Self::All,
                "payload" => Self::CodexPayload,
                _ => Self::None,
            },
            Self::CodexPayload => match key {
                "type" | "id" | "session_id" | "model_provider" | "turn_id" | "response_id"
                | "model" | "forked_from_id" => Self::All,
                "thread_settings" => Self::CodexThreadSettings,
                "source" => Self::CodexSource,
                "info" => Self::CodexInfo,
                "usage" => Self::All,
                _ => Self::None,
            },
            Self::CodexThreadSettings => match key {
                "service_tier" => Self::All,
                _ => Self::None,
            },
            Self::CodexSource => match key {
                "subagent" => Self::CodexSubagent,
                _ => Self::None,
            },
            Self::CodexSubagent => match key {
                "thread_spawn" => Self::CodexThreadSpawn,
                _ => Self::None,
            },
            Self::CodexThreadSpawn => match key {
                "parent_thread_id" => Self::All,
                _ => Self::None,
            },
            Self::CodexInfo => match key {
                "last_token_usage" | "total_token_usage" => Self::All,
                _ => Self::None,
            },
            Self::GrokRoot => match key {
                "timestamp" => Self::All,
                "params" => Self::GrokParams,
                _ => Self::None,
            },
            Self::GrokParams => match key {
                "sessionId" => Self::All,
                "_meta" => Self::GrokMeta,
                "update" => Self::GrokUpdate,
                _ => Self::None,
            },
            Self::GrokMeta => match key {
                "agentTimestampMs" => Self::All,
                _ => Self::None,
            },
            Self::GrokUpdate => match key {
                "sessionUpdate" | "prompt_id" => Self::All,
                "usage" => Self::All,
                _ => Self::None,
            },
            Self::PiRoot => match key {
                "type" | "id" | "timestamp" | "provider" | "model" | "usage" => Self::All,
                "message" => Self::PiMessage,
                _ => Self::None,
            },
            Self::PiMessage => match key {
                "role" | "provider" | "model" | "responseModel" | "usage" => Self::All,
                _ => Self::None,
            },
            Self::MuseRoot => match key {
                "schema_version"
                | "record_type"
                | "payload_type"
                | "payload_schema_version"
                | "id"
                | "recorded_at" => Self::All,
                "stream" => Self::MuseStream,
                "payload" => Self::MusePayload,
                _ => Self::None,
            },
            Self::MuseStream => match key {
                "kind" | "id" => Self::All,
                _ => Self::None,
            },
            Self::MusePayload => match key {
                "source_run_record_id" => Self::All,
                "event" => Self::MuseEvent,
                _ => Self::None,
            },
            Self::MuseEvent => match key {
                "kind" | "model" | "usage" => Self::All,
                _ => Self::None,
            },
            Self::None => Self::None,
        }
    }

    fn array_child(self) -> Self {
        // A numeric array index can pass through only a `true` selection. Partial object selections
        // have no numeric properties, matching selectUsageFields in usageTranscriptReader.ts.
        match self {
            Self::All => Self::All,
            _ => Self::None,
        }
    }

    fn selected(self) -> bool {
        self != Self::None
    }
}

/// Project a complete JSON value to the provider's SelectedFields shape. Skipped subtrees are
/// validated byte-by-byte but never unescaped, allocated, or materialized.
///
/// This is a whole-input implementation of the same projection contract used by the TypeScript
/// streaming reader for lines over 8 MiB. Applying it to every line is behavior-preserving for
/// valid JSON because the usage reducers consume only selected fields.
pub fn project_json_for_provider(input: &str, provider: Provider) -> Option<JValue<'_>> {
    let mut parser = Projector::new(input);
    parser.skip_ws();
    let value = parser.parse_value(Selection::root(provider)).ok()??;
    parser.finish()?;
    Some(value)
}

/// Validate one complete JSON value without retaining any of it. Used by benchmarks to separate
/// cursor/scanner cost from projection allocation cost.
pub fn validate_json_syntax(input: &str) -> bool {
    let mut parser = Projector::new(input);
    parser.skip_ws();
    if parser.parse_value(Selection::None).is_err() {
        return false;
    }
    parser.finish().is_some()
}

impl<'a> Projector<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            input: input.as_bytes(),
            pos: 0,
            depth: 0,
        }
    }

    fn finish(&mut self) -> Option<()> {
        self.skip_ws();
        (self.pos == self.input.len()).then_some(())
    }
}

struct Projector<'a> {
    input: &'a [u8],
    pos: usize,
    depth: usize,
}

/// Find the next JSON string delimiter or forbidden control byte. The hot loop is a SWAR scan:
/// eight payload bytes are classified per machine-word operation instead of branching once per byte.
/// The less-than-0x20 lane trick can set an extra bit immediately after a real control byte, but the
/// first hit is exact, which is the only hit this scanner consumes before restarting the scan.
#[inline]
fn find_string_special(input: &[u8], start: usize) -> Option<(usize, u8)> {
    const ONES: u64 = 0x0101_0101_0101_0101;
    const HIGH_BITS: u64 = 0x8080_8080_8080_8080;

    #[inline]
    fn zero_byte_mask(value: u64) -> u64 {
        value.wrapping_sub(ONES) & !value & HIGH_BITS
    }

    #[inline]
    fn special_mask(chunk: u64) -> u64 {
        let control = chunk.wrapping_sub(ONES * 0x20) & !chunk & HIGH_BITS;
        let quote = zero_byte_mask(chunk ^ (ONES * u64::from(b'"')));
        let backslash = zero_byte_mask(chunk ^ (ONES * 92u64));
        control | quote | backslash
    }

    let bytes = &input[start..];
    let mut chunks = bytes.chunks_exact(8);
    let mut offset = 0usize;
    for chunk in &mut chunks {
        let word = u64::from_le_bytes(chunk.try_into().expect("chunks_exact yields 8 bytes"));
        let mask = special_mask(word);
        if mask != 0 {
            let lane = (mask.trailing_zeros() / 8) as usize;
            let index = start + offset + lane;
            return Some((index, input[index]));
        }
        offset += 8;
    }
    for (tail_offset, byte) in chunks.remainder().iter().enumerate() {
        if *byte == b'"' || *byte == 92 || *byte < 0x20 {
            return Some((start + offset + tail_offset, *byte));
        }
    }
    None
}

impl<'a> Projector<'a> {
    fn parse_value(&mut self, selection: Selection) -> Result<Option<JValue<'a>>, ()> {
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(selection),
            Some(b'[') => self.parse_array(selection),
            Some(b'"') => {
                let (start, end, escaped) = self.scan_string()?;
                if !selection.selected() {
                    return Ok(None);
                }
                let raw = &self.input[start..end];
                let decoded = if escaped {
                    Cow::Owned(serde_json::from_slice::<String>(raw).map_err(|_| ())?)
                } else {
                    // Projector input always comes from valid UTF-8 (&str), so this is a zero-copy
                    // borrow of the bytes inside the surrounding quotes.
                    Cow::Borrowed(std::str::from_utf8(&raw[1..raw.len() - 1]).map_err(|_| ())?)
                };
                Ok(Some(JValue::String(decoded)))
            }
            Some(b'-' | b'0'..=b'9') => {
                let (start, end) = self.scan_number()?;
                if !selection.selected() {
                    return Ok(None);
                }
                let raw = std::str::from_utf8(&self.input[start..end]).map_err(|_| ())?;
                // Rust and ECMAScript both use correctly rounded binary64 conversion for decimal
                // input. Overflow to infinity is part of JavaScript JSON.parse semantics and is
                // filtered later by finite/safe-integer validation exactly as in TS.
                let number = raw.parse::<f64>().map_err(|_| ())?;
                Ok(Some(JValue::Number(number)))
            }
            Some(b't') => {
                self.consume_literal(b"true")?;
                Ok(selection.selected().then_some(JValue::Bool(true)))
            }
            Some(b'f') => {
                self.consume_literal(b"false")?;
                Ok(selection.selected().then_some(JValue::Bool(false)))
            }
            Some(b'n') => {
                self.consume_literal(b"null")?;
                Ok(selection.selected().then_some(JValue::Null))
            }
            _ => Err(()),
        }
    }

    fn parse_object(&mut self, selection: Selection) -> Result<Option<JValue<'a>>, ()> {
        self.enter()?;
        self.pos += 1; // {
        let selected = selection.selected();
        let mut object = selected.then(Vec::new);
        self.skip_ws();
        if self.consume_byte(b'}') {
            self.leave();
            return Ok(selected.then_some(JValue::Object(object.unwrap_or_default())));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(());
            }
            let (key_start, key_end, key_escaped) = self.scan_string()?;
            let raw_key = &self.input[key_start..key_end];
            let key = if selection.selected() {
                if key_escaped {
                    Cow::Owned(serde_json::from_slice::<String>(raw_key).map_err(|_| ())?)
                } else {
                    Cow::Borrowed(
                        std::str::from_utf8(&raw_key[1..raw_key.len() - 1]).map_err(|_| ())?,
                    )
                }
            } else {
                Cow::Borrowed("")
            };
            self.skip_ws();
            if !self.consume_byte(b':') {
                return Err(());
            }
            let child_selection = if selection.selected() {
                selection.object_child(key.as_ref())
            } else {
                Selection::None
            };
            let child = self.parse_value(child_selection)?;
            if let (Some(object), Some(child)) = (object.as_mut(), child) {
                // Keep source order and duplicates; js_get scans backward, reproducing JSON.parse's
                // observable last-duplicate-key-wins behavior for this reducer.
                object.push((key, child));
            }
            self.skip_ws();
            if self.consume_byte(b',') {
                continue;
            }
            if self.consume_byte(b'}') {
                self.leave();
                return Ok(selected.then_some(JValue::Object(object.unwrap_or_default())));
            }
            return Err(());
        }
    }

    fn parse_array(&mut self, selection: Selection) -> Result<Option<JValue<'a>>, ()> {
        self.enter()?;
        self.pos += 1; // [
        let selected = selection.selected();
        let mut values = selected.then(Vec::new);
        let child_selection = selection.array_child();
        self.skip_ws();
        if self.consume_byte(b']') {
            self.leave();
            return Ok(selected.then_some(JValue::Array(values.unwrap_or_default())));
        }
        loop {
            let child = self.parse_value(child_selection)?;
            if let (Some(values), Some(child)) = (values.as_mut(), child) {
                values.push(child);
            }
            self.skip_ws();
            if self.consume_byte(b',') {
                continue;
            }
            if self.consume_byte(b']') {
                self.leave();
                return Ok(selected.then_some(JValue::Array(values.unwrap_or_default())));
            }
            return Err(());
        }
    }

    /// Scan a string token. Returns the byte range including quotes and whether it contains escapes.
    /// The input is known-valid UTF-8 because callers pass &str; bytes >= 0x80 cannot be ASCII
    /// syntax and are consumed as ordinary string payload bytes.
    fn scan_string(&mut self) -> Result<(usize, usize, bool), ()> {
        let start = self.pos;
        if self.peek() != Some(b'"') {
            return Err(());
        }
        let mut cursor = self.pos + 1;
        let mut escaped = false;
        loop {
            let Some((delimiter, byte)) = find_string_special(self.input, cursor) else {
                return Err(());
            };
            match byte {
                b'"' => {
                    self.pos = delimiter + 1;
                    return Ok((start, self.pos, escaped));
                }
                0x00..=0x1f => return Err(()),
                92 => {
                    escaped = true;
                    let escape_index = delimiter + 1;
                    let Some(escape) = self.input.get(escape_index).copied() else {
                        return Err(());
                    };
                    cursor = match escape {
                        b'"' | 92 | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => escape_index + 1,
                        b'u' => {
                            let hex_start = escape_index + 1;
                            let hex_end = hex_start + 4;
                            if hex_end > self.input.len()
                                || !self.input[hex_start..hex_end]
                                    .iter()
                                    .all(|byte| byte.is_ascii_hexdigit())
                            {
                                return Err(());
                            }
                            hex_end
                        }
                        _ => return Err(()),
                    };
                }
                _ => unreachable!("string special byte is quote, backslash, or control"),
            }
        }
    }

    /// Scan and validate the JSON number grammar. Semantic conversion is deferred unless selected,
    /// so the skipped path only pays for cursor movement.
    fn scan_number(&mut self) -> Result<(usize, usize), ()> {
        let start = self.pos;
        if self.consume_byte(b'-') && self.peek().is_none() {
            return Err(());
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(()),
        }
        if self.consume_byte(b'.') {
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        Ok((start, self.pos))
    }

    fn consume_literal(&mut self, literal: &[u8]) -> Result<(), ()> {
        if self.input.len() - self.pos >= literal.len()
            && &self.input[self.pos..self.pos + literal.len()] == literal
        {
            self.pos += literal.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    #[inline]
    fn consume_byte(&mut self, byte: u8) -> bool {
        if self.peek() == Some(byte) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    #[inline]
    fn peek(&self) -> Option<u8> {
        self.input.get(self.pos).copied()
    }

    fn enter(&mut self) -> Result<(), ()> {
        // TypeScript's streaming reader is configured with maxDepth Infinity for usage scanning.
        // Recursive descent still needs a defense against hostile pathological input; this generous
        // ceiling is far beyond provider transcripts and prevents Rust stack overflow.
        self.depth += 1;
        if self.depth > 2048 {
            return Err(());
        }
        Ok(())
    }

    fn leave(&mut self) {
        self.depth -= 1;
    }
}
