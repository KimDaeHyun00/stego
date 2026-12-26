//! JSON parser matching `JSON.parse` acceptance byte-exactly.
//!
//! This parser exists because `serde_json` rejects inputs that `JSON.parse` accepts:
//! lone `\uXXXX` surrogate escapes and numbers that overflow binary64 to ±Infinity
//! (e.g. `1e999`). Both reach the codex app-server wire in principle, and the
//! ingestion core's parse acceptance decides protocol termination — a divergence
//! here would kill sessions the TypeScript pipeline survives. See QUIRKS.md.
//!
//! Acceptance rules replicated from ECMA-262 `JSON.parse`:
//! - whitespace is exactly space, tab, LF, CR
//! - strings: control characters U+0000..U+001F must be escaped; `\uXXXX` escapes
//!   may be unpaired surrogates (lone surrogates are *accepted* and flagged, since
//!   Rust `String` cannot hold them — callers treat such frames as passthrough)
//! - numbers: JSON grammar, parsed to binary64 with correct rounding; overflow
//!   yields ±Infinity, underflow yields subnormals/zero — identical to V8
//! - duplicate object keys: last wins (lookup scans in reverse)
//! - nesting depth is unbounded (iterative parser; V8 dies around a few thousand
//!   frames deep with a RangeError — pathological depth is a documented fidelity
//!   gap, never hit by realistic traffic)
//!
//! Strings without escapes borrow the input verbatim; escaped strings decode once.

use std::borrow::Cow;

#[derive(Debug, Clone, PartialEq)]
pub enum Json<'a> {
    Null,
    Bool(bool),
    /// binary64 exactly as `JSON.parse` produces, including ±Infinity for overflow.
    Number(f64),
    Str(JsonStr<'a>),
    Array(Vec<Json<'a>>),
    /// Insertion-ordered entries; duplicate keys are preserved and last-wins on lookup.
    Object(Vec<(JsonStr<'a>, Json<'a>)>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct JsonStr<'a> {
    pub text: Cow<'a, str>,
    /// The string contained at least one unpaired surrogate escape (`\ud800` etc).
    /// JavaScript strings hold such code units natively; Rust strings cannot, so
    /// `text` carries U+FFFD in their place and this flag marks the loss.
    pub has_lone_surrogate: bool,
}

impl<'a> JsonStr<'a> {
    fn borrowed(text: &'a str) -> Self {
        JsonStr {
            text: Cow::Borrowed(text),
            has_lone_surrogate: false,
        }
    }
}

impl<'a> Json<'a> {
    /// Last-wins object key lookup, matching JavaScript object construction.
    pub fn get(&self, key: &str) -> Option<&Json<'a>> {
        let Json::Object(entries) = self else {
            return None;
        };
        entries
            .iter()
            .rev()
            .find(|(k, _)| k.text.as_ref() == key)
            .map(|(_, v)| v)
    }

    /// Whether the object contains the key at all — JavaScript `"key" in value`,
    /// which is key *presence*, independent of the value's type.
    pub fn has_key(&self, key: &str) -> bool {
        match self {
            Json::Object(entries) => entries.iter().any(|(k, _)| k.text.as_ref() == key),
            _ => false,
        }
    }

    pub fn is_object(&self) -> bool {
        matches!(self, Json::Object(_))
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s.text.as_ref()),
            _ => None,
        }
    }

    pub fn as_number(&self) -> Option<f64> {
        match self {
            Json::Number(n) => Some(*n),
            _ => None,
        }
    }

    /// Whether any string anywhere in this value carries a lone surrogate escape.
    pub fn any_lone_surrogate(&self) -> bool {
        match self {
            Json::Null | Json::Bool(_) | Json::Number(_) => false,
            Json::Str(s) => s.has_lone_surrogate,
            Json::Array(items) => items.iter().any(Json::any_lone_surrogate),
            Json::Object(entries) => entries
                .iter()
                .any(|(k, v)| k.has_lone_surrogate || v.any_lone_surrogate()),
        }
    }

    /// Deep-copy this value into the `'static` lifetime by owning every string.
    /// Claude reduction keeps the first hot delta frame as a synthetic-frame
    /// template after the input line backing it has been dropped.
    pub fn to_owned_static(&self) -> Json<'static> {
        match self {
            Json::Null => Json::Null,
            Json::Bool(value) => Json::Bool(*value),
            Json::Number(value) => Json::Number(*value),
            Json::Str(text) => Json::Str(JsonStr {
                text: Cow::Owned(text.text.as_ref().to_owned()),
                has_lone_surrogate: text.has_lone_surrogate,
            }),
            Json::Array(items) => Json::Array(items.iter().map(Json::to_owned_static).collect()),
            Json::Object(entries) => Json::Object(
                entries
                    .iter()
                    .map(|(key, value)| {
                        (
                            JsonStr {
                                text: Cow::Owned(key.text.as_ref().to_owned()),
                                has_lone_surrogate: key.has_lone_surrogate,
                            },
                            value.to_owned_static(),
                        )
                    })
                    .collect(),
            ),
        }
    }

    /// JavaScript `typeof`-style payload kind used by the protocol's unroutable diagnostics.
    pub fn payload_kind(&self) -> &'static str {
        match self {
            Json::Null => "null",
            Json::Bool(_) => "boolean",
            Json::Number(_) => "number",
            Json::Str(_) => "string",
            Json::Array(_) => "array",
            Json::Object(_) => "object",
        }
    }
}

#[allow(clippy::result_unit_err)] // position-free acceptance oracle: pass/fail is the entire contract
pub fn parse(input: &str) -> Result<Json<'_>, ()> {
    let mut parser = Parser {
        bytes: input.as_bytes(),
        pos: 0,
        len: input.len(),
    };
    parser.skip_ws();
    let value = parser.parse_value()?;
    parser.skip_ws();
    if parser.pos != parser.len {
        return Err(());
    }
    Ok(value)
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
    len: usize,
}

/// Open container on the explicit stack. Objects carry the key whose member value
/// is being parsed — the key and its colon are consumed before the frame is pushed,
/// so every loop iteration starts exactly at a value position.
enum Frame<'a> {
    Array(Vec<Json<'a>>),
    Object(Vec<(JsonStr<'a>, Json<'a>)>, JsonStr<'a>),
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.len {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\n' | b'\r' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Result<Json<'a>, ()> {
        let mut stack: Vec<Frame<'a>> = Vec::new();
        'expect_value: loop {
            // Step 1: parse one value header. Scalars and empty containers complete
            // immediately; non-empty containers push a frame and loop back to expect
            // their first element/member value.
            let mut value: Json<'a> = match self.peek() {
                None => return Err(()),
                Some(b'n') => {
                    self.literal(b"null")?;
                    Json::Null
                }
                Some(b't') => {
                    self.literal(b"true")?;
                    Json::Bool(true)
                }
                Some(b'f') => {
                    self.literal(b"false")?;
                    Json::Bool(false)
                }
                Some(b'"') => Json::Str(self.parse_string()?),
                Some(b'-' | b'0'..=b'9') => Json::Number(self.parse_number()?),
                Some(b'[') => {
                    self.pos += 1;
                    self.skip_ws();
                    if self.peek() == Some(b']') {
                        self.pos += 1;
                        Json::Array(Vec::new())
                    } else {
                        stack.push(Frame::Array(Vec::new()));
                        continue 'expect_value;
                    }
                }
                Some(b'{') => {
                    self.pos += 1;
                    self.skip_ws();
                    if self.peek() == Some(b'}') {
                        self.pos += 1;
                        Json::Object(Vec::new())
                    } else {
                        let key = self.parse_member_key()?;
                        stack.push(Frame::Object(Vec::new(), key));
                        continue 'expect_value;
                    }
                }
                _ => return Err(()),
            };
            // Step 2: fold the complete value upward through open containers.
            loop {
                let Some(frame) = stack.pop() else {
                    return Ok(value);
                };
                match frame {
                    Frame::Array(mut items) => {
                        items.push(value);
                        self.skip_ws();
                        match self.peek() {
                            Some(b',') => {
                                self.pos += 1;
                                self.skip_ws();
                                stack.push(Frame::Array(items));
                                continue 'expect_value;
                            }
                            Some(b']') => {
                                self.pos += 1;
                                value = Json::Array(items);
                                // keep folding upward
                            }
                            _ => return Err(()),
                        }
                    }
                    Frame::Object(mut entries, key) => {
                        entries.push((key, value));
                        self.skip_ws();
                        match self.peek() {
                            Some(b',') => {
                                self.pos += 1;
                                self.skip_ws();
                                let key = self.parse_member_key()?;
                                stack.push(Frame::Object(entries, key));
                                continue 'expect_value;
                            }
                            Some(b'}') => {
                                self.pos += 1;
                                value = Json::Object(entries);
                                // keep folding upward
                            }
                            _ => return Err(()),
                        }
                    }
                }
            }
        }
    }

    /// Parse `"key"` followed by `:`, positioned after it with whitespace consumed.
    fn parse_member_key(&mut self) -> Result<JsonStr<'a>, ()> {
        if self.peek() != Some(b'"') {
            return Err(());
        }
        let key = self.parse_string()?;
        self.skip_ws();
        if self.peek() != Some(b':') {
            return Err(());
        }
        self.pos += 1;
        self.skip_ws();
        Ok(key)
    }

    fn literal(&mut self, lit: &[u8]) -> Result<(), ()> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(())
        } else {
            Err(())
        }
    }

    fn parse_string(&mut self) -> Result<JsonStr<'a>, ()> {
        debug_assert_eq!(self.peek(), Some(b'"'));
        let start = self.pos + 1;
        self.pos += 1;
        // Fast path: scan for the closing quote, first escape, or a control byte.
        let mut cursor = self.pos;
        while cursor < self.len {
            let byte = self.bytes[cursor];
            if byte == b'"' {
                let span = &self.bytes[start..cursor];
                // Input was a valid UTF-8 &str, so the span is valid UTF-8.
                let text = std::str::from_utf8(span).map_err(|_| ())?;
                self.pos = cursor + 1;
                return Ok(JsonStr::borrowed(text));
            }
            if byte == b'\\' {
                return self.parse_string_slow(start, cursor);
            }
            if byte < 0x20 {
                return Err(());
            }
            cursor += 1;
        }
        Err(())
    }

    fn parse_string_slow(&mut self, start: usize, first_escape: usize) -> Result<JsonStr<'a>, ()> {
        let prefix = std::str::from_utf8(&self.bytes[start..first_escape]).map_err(|_| ())?;
        let mut out = String::with_capacity(prefix.len() + 8);
        out.push_str(prefix);
        let mut lone_surrogate = false;
        let mut cursor = first_escape;
        loop {
            if cursor >= self.len {
                return Err(());
            }
            let byte = self.bytes[cursor];
            if byte == b'"' {
                self.pos = cursor + 1;
                return Ok(JsonStr {
                    text: Cow::Owned(out),
                    has_lone_surrogate: lone_surrogate,
                });
            }
            if byte == b'\\' {
                cursor += 1;
                if cursor >= self.len {
                    return Err(());
                }
                let esc = self.bytes[cursor];
                cursor += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let hi = self.parse_hex4(&mut cursor)?;
                        if (0xD800..0xDC00).contains(&hi) {
                            // High surrogate: pairs only with an immediate \uDC00..\uDFFF escape.
                            if self.bytes.get(cursor) == Some(&b'\\')
                                && self.bytes.get(cursor + 1) == Some(&b'u')
                            {
                                let mut probe = cursor + 2;
                                if let Ok(lo) = self.parse_hex4(&mut probe)
                                    && (0xDC00..0xE000).contains(&lo)
                                {
                                    let scalar = 0x10000
                                        + (((hi - 0xD800) as u32) << 10)
                                        + (lo - 0xDC00) as u32;
                                    out.push(char::from_u32(scalar).ok_or(())?);
                                    cursor = probe;
                                    continue;
                                }
                            }
                            lone_surrogate = true;
                            out.push('\u{FFFD}');
                        } else if (0xDC00..0xE000).contains(&hi) {
                            lone_surrogate = true;
                            out.push('\u{FFFD}');
                        } else {
                            out.push(char::from_u32(hi as u32).ok_or(())?);
                        }
                    }
                    _ => return Err(()),
                }
                continue;
            }
            if byte < 0x20 {
                return Err(());
            }
            // Non-escape content byte: copy one maximal UTF-8 sequence verbatim.
            let width = utf8_width(byte);
            if width == 0 || cursor + width > self.len {
                return Err(());
            }
            let span = &self.bytes[cursor..cursor + width];
            let s = std::str::from_utf8(span).map_err(|_| ())?;
            out.push_str(s);
            cursor += width;
        }
    }

    fn parse_hex4(&self, cursor: &mut usize) -> Result<u16, ()> {
        if *cursor + 4 > self.len {
            return Err(());
        }
        let mut value: u16 = 0;
        for i in 0..4 {
            let digit = self.bytes[*cursor + i];
            let nib = match digit {
                b'0'..=b'9' => digit - b'0',
                b'a'..=b'f' => digit - b'a' + 10,
                b'A'..=b'F' => digit - b'A' + 10,
                _ => return Err(()),
            };
            value = (value << 4) | nib as u16;
        }
        *cursor += 4;
        Ok(value)
    }

    fn parse_number(&mut self) -> Result<f64, ()> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err(());
                }
            }
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(()),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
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
        let token = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|_| ())?;
        // Rust's f64 parser is correctly rounded and maps overflow to ±inf,
        // byte-identical to V8's binary64 conversion (verified in probes).
        token.parse::<f64>().map_err(|_| ())
    }
}

fn utf8_width(first: u8) -> usize {
    match first {
        0x00..=0x7F => 1,
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF7 => 4,
        _ => 0,
    }
}

/// JavaScript `String.prototype.trim` whitespace test (WhiteSpace ∪ LineTerminator):
/// unlike Rust's `char::is_whitespace`, this includes U+FEFF and excludes U+0085.
pub fn js_trim_empty(text: &str) -> bool {
    text.chars().all(|c| {
        matches!(
            c,
            '\u{0009}'
                | '\u{000A}'
                | '\u{000B}'
                | '\u{000C}'
                | '\u{000D}'
                | '\u{0020}'
                | '\u{00A0}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200A}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202F}'
                    | '\u{205F}'
                    | '\u{3000}'
                    | '\u{FEFF}'
        )
    })
}

/// JavaScript `Number.isSafeInteger` semantics for wire indexes and request IDs.
pub(crate) fn safe_integer(value: Option<&Json<'_>>) -> Option<i64> {
    let number = value?.as_number()?;
    if number == number.trunc() && number.abs() < 9007199254740992.0 {
        Some(number as i64)
    } else {
        None
    }
}

/// Last-wins mutable object member lookup matching JavaScript object semantics.
pub(crate) fn object_get_mut<'a>(
    value: &'a mut Json<'static>,
    key: &str,
) -> Option<&'a mut Json<'static>> {
    let Json::Object(entries) = value else {
        return None;
    };
    entries
        .iter_mut()
        .rev()
        .find(|(entry_key, _)| entry_key.text.as_ref() == key)
        .map(|(_, entry_value)| entry_value)
}

/// Serialize a parsed `Json` tree back into JSON text suitable for `JSON.parse`,
/// preserving binary64 ±Infinity overflow tokens (`1e999` / `-1e999`).
pub(crate) fn write_json(value: &Json<'_>, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(true) => out.push_str("true"),
        Json::Bool(false) => out.push_str("false"),
        Json::Number(number) => {
            if number.is_finite() {
                if number.fract() == 0.0 && number.abs() < 9007199254740992.0 {
                    if *number == 0.0 {
                        if number.is_sign_negative() {
                            out.push_str("-0");
                        } else {
                            out.push('0');
                        }
                    } else {
                        use std::fmt::Write as _;
                        let _ = write!(out, "{}", *number as i64);
                    }
                } else {
                    out.push_str(&serde_json::to_string(number).expect("finite number serializes"));
                }
            } else if *number == f64::INFINITY {
                out.push_str("1e999");
            } else if *number == f64::NEG_INFINITY {
                out.push_str("-1e999");
            } else {
                out.push_str("null");
            }
        }
        Json::Str(text) => write_json_string(text.text.as_ref(), out),
        Json::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index != 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Json::Object(entries) => {
            out.push('{');
            for (index, (key, item)) in entries.iter().enumerate() {
                if index != 0 {
                    out.push(',');
                }
                write_json_string(key.text.as_ref(), out);
                out.push(':');
                write_json(item, out);
            }
            out.push('}');
        }
    }
}

fn write_json_string(text: &str, out: &mut String) {
    out.push_str(&serde_json::to_string(text).expect("string serialization"));
}

/// Count UTF-16 code units matching JavaScript `String.prototype.length`.
pub(crate) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(src: &str) -> Json<'_> {
        parse(src).unwrap_or_else(|_| panic!("should parse: {src}"))
    }
    fn err(src: &str) {
        assert!(parse(src).is_err(), "should reject: {src}");
    }

    #[test]
    fn scalars() {
        assert_eq!(ok("null"), Json::Null);
        assert_eq!(ok("true"), Json::Bool(true));
        assert_eq!(ok(" false "), Json::Bool(false));
        assert_eq!(ok("5"), Json::Number(5.0));
        assert_eq!(ok("-0"), Json::Number(-0.0));
        assert_eq!(ok("1e999"), Json::Number(f64::INFINITY));
        assert_eq!(ok("-1e999"), Json::Number(f64::NEG_INFINITY));
        assert_eq!(ok("1e-999"), Json::Number(0.0));
        err("");
        err("   ");
        err("+1");
        err("01");
        err("0x10");
        err("Infinity");
        err("NaN");
        err("1.");
        err(".5");
        err("1e");
        err("{\"a\":1}x");
    }

    #[test]
    fn rounding_matches_v8() {
        // Reference bit patterns captured from V8 JSON.parse (probe-f64.mjs).
        let cases = [
            ("9007199254740993", 0x4340000000000000u64),
            ("0.1", 0x3fb999999999999au64),
            ("5e-324", 0x0000000000000001u64),
            ("4.9e-324", 0x0000000000000001u64),
            ("2.5e-324", 0x0000000000000001u64),
            ("2.4703282292062327e-324", 0x0000000000000000u64),
            ("1.7976931348623157e308", 0x7fefffffffffffffu64),
            ("1.7976931348623158e308", 0x7fefffffffffffffu64),
            (
                "0.500000000000000166533453693773481063544750213623046875",
                0x3fe0000000000002u64,
            ),
        ];
        for (src, bits) in cases {
            let Json::Number(n) = ok(src) else {
                panic!("number: {src}")
            };
            assert_eq!(n.to_bits(), bits, "bits for {src}");
        }
    }

    #[test]
    fn strings() {
        let Json::Str(s) = ok(r#""abc""#) else {
            panic!()
        };
        assert_eq!(s.text.as_ref(), "abc");
        assert!(!s.has_lone_surrogate);
        let Json::Str(s) = ok(r#""\u0061bc""#) else {
            panic!()
        };
        assert_eq!(s.text.as_ref(), "abc");
        let Json::Str(s) = ok(r#""\ud800""#) else {
            panic!()
        };
        assert!(s.has_lone_surrogate);
        assert_eq!(s.text.as_ref(), "\u{FFFD}");
        let Json::Str(s) = ok(r#""\ud83d\ude00""#) else {
            panic!()
        };
        assert_eq!(s.text.as_ref(), "😀");
        assert!(!s.has_lone_surrogate);
        let Json::Str(s) = ok(r#""\udc00\ud800""#) else {
            panic!()
        };
        assert!(s.has_lone_surrogate);
        err("\"a\tb\"");
        err("\"a\nb\"");
        err(r#""\x"#);
        err(r#""unterminated"#);
        // High surrogate followed by non-escape content: lone.
        let Json::Str(s) = ok(r#""\ud800x""#) else {
            panic!()
        };
        assert!(s.has_lone_surrogate);
        // High surrogate followed by a non-surrogate escape: lone.
        let Json::Str(s) = ok(r#""\ud800\u0041""#) else {
            panic!()
        };
        assert!(s.has_lone_surrogate);
    }

    #[test]
    fn containers() {
        let v = ok(r#"{"a":1,"a":2,"b":[true,null,{"c":"x"}],"empty":{},"arr":[]}"#);
        assert_eq!(v.get("a"), Some(&Json::Number(2.0)));
        assert!(v.get("missing").is_none());
        let Json::Object(entries) = &v else { panic!() };
        assert_eq!(entries.len(), 5, "duplicate keys preserved in order");
        let deep = format!("{}{}", "[".repeat(5000), "]".repeat(5000));
        assert!(
            parse(&deep).is_ok(),
            "iterative parser survives deep nesting"
        );
        let deep_obj = format!("{}{}{}", "{\"a\":".repeat(2000), "1", "}".repeat(2000));
        assert!(parse(&deep_obj).is_ok());
        err("[1,]");
        err("{\"a\":}");
        err("{a:1}");
        err("[1 2]");
        err("{\"a\":1,}");
        err("[");
        err("{");
    }

    #[test]
    fn whitespace_is_exactly_json_ws() {
        err("\u{000B}1"); // vertical tab is not JSON whitespace
        err("\u{00A0}1"); // nbsp neither
        assert_eq!(ok("\t\r\n 1"), Json::Number(1.0));
    }

    #[test]
    fn js_trim_matches_ecmascript() {
        for cp in [
            0x0009u32, 0x000A, 0x000B, 0x000C, 0x000D, 0x0020, 0x00A0, 0x1680, 0x2000, 0x2007,
            0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF,
        ] {
            let c = char::from_u32(cp).unwrap();
            assert!(js_trim_empty(&c.to_string()), "U+{cp:04X} is JS whitespace");
        }
        for cp in [0x0085u32, 0x200B, 0x180E, 0x0041] {
            let c = char::from_u32(cp).unwrap();
            assert!(
                !js_trim_empty(&c.to_string()),
                "U+{cp:04X} is not JS whitespace"
            );
        }
    }
}
