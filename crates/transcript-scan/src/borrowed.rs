use std::borrow::Cow;

/// Zero-copy JSON value used only inside one line parse. Objects retain source order and duplicate
/// keys; lookup scans from the end, which reproduces JSON.parse's observable last-key-wins behavior
/// for the reducer access patterns without paying for an object map.
#[derive(Debug, Clone)]
pub enum JValue<'a> {
    Null,
    Bool(bool),
    /// JavaScript's single number type. The projector uses Rust's correctly rounded f64 parser;
    /// like JSON.parse, overflowing exponents become infinities and are then rejected by usage
    /// validators that require finite/safe-integer values.
    Number(f64),
    String(Cow<'a, str>),
    Array(Vec<JValue<'a>>),
    Object(Vec<(Cow<'a, str>, JValue<'a>)>),
}

impl<'a> JValue<'a> {
    pub fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    pub fn is_object(&self) -> bool {
        matches!(self, Self::Object(_))
    }
}
