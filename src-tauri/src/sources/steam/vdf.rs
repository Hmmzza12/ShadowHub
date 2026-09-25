#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Value {
    String(String),
    Object(Vec<(String, Value)>),
}

pub(super) fn parse(input: &str) -> Result<Vec<(String, Value)>, ParseError> {
    let mut parser = Parser::new(input);
    let values = parser.object(false)?;
    parser.skip_ignored()?;
    if parser.peek().is_some() {
        return Err(ParseError);
    }
    Ok(values)
}

pub(super) fn field<'a>(object: &'a [(String, Value)], name: &str) -> Option<&'a Value> {
    object
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct ParseError;

struct Parser<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            cursor: 0,
        }
    }

    fn object(&mut self, nested: bool) -> Result<Vec<(String, Value)>, ParseError> {
        let mut entries = Vec::new();
        loop {
            self.skip_ignored()?;
            match self.peek() {
                None if !nested => return Ok(entries),
                None => return Err(ParseError),
                Some(b'}') if nested => {
                    self.cursor += 1;
                    return Ok(entries);
                }
                Some(b'}') => return Err(ParseError),
                _ => {}
            }

            let key = self.string()?;
            self.skip_ignored()?;
            let value = match self.peek() {
                Some(b'{') => {
                    self.cursor += 1;
                    Value::Object(self.object(true)?)
                }
                Some(b'"') => Value::String(self.string()?),
                _ => return Err(ParseError),
            };
            entries.push((key, value));
        }
    }

    fn string(&mut self) -> Result<String, ParseError> {
        if self.peek() != Some(b'"') {
            return Err(ParseError);
        }
        self.cursor += 1;
        let mut output = Vec::new();
        while let Some(byte) = self.peek() {
            self.cursor += 1;
            match byte {
                b'"' => return String::from_utf8(output).map_err(|_| ParseError),
                b'\\' => {
                    let escaped = self.peek().ok_or(ParseError)?;
                    self.cursor += 1;
                    match escaped {
                        b'\\' | b'"' => output.push(escaped),
                        b'n' => output.push(b'\n'),
                        b't' => output.push(b'\t'),
                        other => {
                            output.push(b'\\');
                            output.push(other);
                        }
                    }
                }
                other => output.push(other),
            }
        }
        Err(ParseError)
    }

    fn skip_ignored(&mut self) -> Result<(), ParseError> {
        loop {
            while self.peek().is_some_and(|byte| byte.is_ascii_whitespace()) {
                self.cursor += 1;
            }
            if self.peek() == Some(b'/') && self.bytes.get(self.cursor + 1) == Some(&b'/') {
                self.cursor += 2;
                while self.peek().is_some_and(|byte| byte != b'\n') {
                    self.cursor += 1;
                }
                continue;
            }
            if self.peek() == Some(b'/') {
                return Err(ParseError);
            }
            return Ok(());
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.cursor).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nested_objects_escapes_and_comments() {
        let parsed = parse(
            r#"// comment
            "root" { "path" "D:\\Games Ω" "quote" "a\"b" }
            "plain" "value""#,
        )
        .unwrap();
        let Value::Object(root) = field(&parsed, "ROOT").unwrap() else {
            panic!("root was not an object");
        };
        assert_eq!(
            field(root, "path"),
            Some(&Value::String("D:\\Games Ω".into()))
        );
        assert_eq!(field(root, "quote"), Some(&Value::String("a\"b".into())));
    }

    #[test]
    fn rejects_truncated_input() {
        assert!(parse(r#""root" { "value" "unfinished"#).is_err());
    }
}
