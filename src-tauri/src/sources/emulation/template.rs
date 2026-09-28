use std::{ffi::OsString, path::Path};

const MAX_ARGUMENTS: usize = 64;
const MAX_TEMPLATE_CHARS: usize = 4096;

pub fn validate_argument_template(template: &str) -> Result<(), String> {
    let probe = expand_arguments(
        template,
        Path::new(r"C:\ROM Library\Probe Ω.iso"),
        "Probe Ω",
    )?;
    if probe.is_empty() {
        return Err("The argument template must produce at least one argument.".into());
    }
    Ok(())
}

pub fn expand_arguments(
    template: &str,
    rom: &Path,
    game_title: &str,
) -> Result<Vec<OsString>, String> {
    if template.is_empty() || template.chars().count() > MAX_TEMPLATE_CHARS {
        return Err("The argument template must contain 1–4096 characters.".into());
    }
    if game_title.contains('\0') || rom.as_os_str().to_string_lossy().contains('\0') {
        return Err("Launch values contain an invalid NUL character.".into());
    }
    let tokens = parse_tokens(template)?;
    if tokens.len() > MAX_ARGUMENTS {
        return Err("The argument template produces too many arguments.".into());
    }
    let rom_text = rom.as_os_str().to_string_lossy();
    let directory = rom
        .parent()
        .ok_or("The ROM path has no parent directory.")?
        .as_os_str()
        .to_string_lossy();
    let mut rom_references = 0;
    let mut output = Vec::with_capacity(tokens.len());
    for token in tokens {
        validate_placeholders(&token)?;
        rom_references += token.matches("{rom}").count();
        let expanded = token
            .replace("{rom}", &rom_text)
            .replace("{rom_directory}", &directory)
            .replace("{game_title}", game_title);
        if expanded.contains('\0') {
            return Err("An expanded launch argument contains a NUL character.".into());
        }
        output.push(OsString::from(expanded));
    }
    if rom_references != 1 {
        return Err("The argument template must contain {rom} exactly once.".into());
    }
    Ok(output)
}

fn parse_tokens(template: &str) -> Result<Vec<String>, String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut escaped = false;
    let mut started = false;
    for character in template.chars() {
        if escaped {
            if character != '"' && character != '\\' {
                current.push('\\');
            }
            current.push(character);
            escaped = false;
            started = true;
            continue;
        }
        match character {
            '\\' if quoted => escaped = true,
            '"' => {
                quoted = !quoted;
                started = true;
            }
            value if value.is_whitespace() && !quoted => {
                if started {
                    tokens.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            value if value.is_control() => {
                return Err("The argument template contains a control character.".into());
            }
            value => {
                current.push(value);
                started = true;
            }
        }
    }
    if escaped || quoted {
        return Err("The argument template contains an unterminated quote or escape.".into());
    }
    if started {
        tokens.push(current);
    }
    Ok(tokens)
}

fn validate_placeholders(token: &str) -> Result<(), String> {
    let mut rest = token;
    while let Some(open) = rest.find('{') {
        let after = &rest[open..];
        let close = after
            .find('}')
            .ok_or("The argument template contains an unterminated placeholder.")?;
        let placeholder = &after[..=close];
        if !matches!(placeholder, "{rom}" | "{rom_directory}" | "{game_title}") {
            return Err(format!("Unsupported argument placeholder: {placeholder}"));
        }
        rest = &after[close + 1..];
    }
    if rest.contains('}') {
        return Err("The argument template contains an unmatched closing brace.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expansion_is_structured_and_preserves_spaces_unicode_and_metacharacters() {
        let arguments = expand_arguments(
            r#"-e "{rom}" --title="{game_title}" --dir "{rom_directory}""#,
            Path::new(r"C:\ROM Library\Ω & calc.exe\Game.iso"),
            "Game; shutdown /s",
        )
        .unwrap();
        assert_eq!(arguments.len(), 5);
        assert_eq!(arguments[0], "-e");
        assert_eq!(
            arguments[1],
            OsString::from(r"C:\ROM Library\Ω & calc.exe\Game.iso")
        );
        assert_eq!(arguments[2], "--title=Game; shutdown /s");
        assert_eq!(arguments[3], "--dir");
        assert_eq!(arguments[4], OsString::from(r"C:\ROM Library\Ω & calc.exe"));
    }

    #[test]
    fn malformed_unknown_or_missing_rom_placeholders_are_rejected() {
        for value in [
            "--game {unknown}",
            "--game {rom",
            "--game rom}",
            "--menu",
            "{rom} {rom}",
            "\"{rom}",
        ] {
            assert!(validate_argument_template(value).is_err(), "{value}");
        }
    }
}
