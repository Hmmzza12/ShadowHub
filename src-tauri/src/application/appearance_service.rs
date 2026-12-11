use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use tokio::sync::Mutex;
use uuid::Uuid;

const COMPATIBILITY_VERSION: u32 = 1;
const DEFAULT_THEME: &str = "obsidian";
const MAX_FILES: usize = 128;
const MAX_TOTAL_BYTES: usize = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES: usize = 128 * 1024;
const MAX_CSS_BYTES: usize = 64 * 1024;
const MAX_ASSET_BYTES: usize = 4 * 1024 * 1024;

/// Phase 5 preset ids, still accepted wherever a stored or synced theme id is read (D43).
const THEME_ALIASES: &[(&str, &str)] = &[
    ("shadow-dark", "obsidian"),
    ("shadow-light", "obsidian"),
    ("console-blue", "aurora"),
    ("console-green", "obsidian"),
];

/// A theme changes colours and corner radius only; custom themes may set these tokens.
const THEME_TOKEN_NAMES: &[&str] = &[
    "--sh-background",
    "--sh-foreground",
    "--sh-surface",
    "--sh-surface-raised",
    "--sh-card",
    "--sh-card-foreground",
    "--sh-muted",
    "--sh-muted-foreground",
    "--sh-accent",
    "--sh-accent-foreground",
    "--sh-accent-hover",
    "--sh-border",
    "--sh-input",
    "--sh-ring",
    "--sh-success",
    "--sh-warning",
    "--sh-danger",
    "--sh-scrim",
    "--sh-sunk",
    "--sh-raise",
    "--sh-text-2",
    "--sh-text-3",
    "--sh-line",
    "--sh-line-2",
    "--sh-saves",
    "--sh-problems",
    "--sh-radius-small",
    "--sh-radius-medium",
    "--sh-radius-large",
    "--sh-radius-chip",
    "--sh-radius-card",
    "--sh-radius-pill",
];

/// Tokens older custom themes may still carry. They are accepted so those themes keep
/// loading, and ignored because they would change more than colour and radius.
const IGNORED_TOKEN_NAMES: &[&str] = &[
    "--sh-shadow-card",
    "--sh-shadow-overlay",
    "--sh-font-sans",
    "--sh-font-display",
    "--sh-motion-fast",
    "--sh-motion-normal",
    "--sh-space-density",
    "--sh-space-1",
    "--sh-space-2",
    "--sh-space-3",
    "--sh-space-4",
    "--sh-space-5",
    "--sh-space-6",
];

#[derive(Clone)]
pub struct AppearanceService {
    pool: SqlitePool,
    themes_dir: PathBuf,
    mutation: Arc<Mutex<()>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceState {
    pub active_theme_id: String,
    pub resolved_theme_id: String,
    pub fell_back: bool,
    pub library_layout: String,
    pub tile_size: i64,
    pub reduce_motion: bool,
    /// Whether the desktop detail pane is open; per PC, not synced.
    pub detail_pane_open: bool,
    /// The desktop library's sort (`name`, `recent`, `added`, `playtime`); per PC, not synced.
    pub library_sort: String,
    /// Whether the desktop library shows installed games only; per PC, not synced.
    pub library_installed_only: bool,
    pub themes: Vec<ThemeDefinition>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeDefinition {
    pub id: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub description: String,
    pub compatibility_version: u32,
    pub builtin: bool,
    pub tokens: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceUpdate {
    pub theme_id: String,
    pub library_layout: String,
    pub tile_size: i64,
    pub reduce_motion: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThemeImportFile {
    pub path: String,
    pub contents_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ThemeManifest {
    id: String,
    name: String,
    version: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    description: String,
    compatibility_version: u32,
    #[serde(default)]
    tokens: BTreeMap<String, String>,
    /// Phase 5 layout overrides. Accepted so older packages still load, then ignored:
    /// layouts are chosen separately from themes (D43).
    #[serde(default)]
    layout: Option<serde_json::Value>,
}

#[derive(FromRow)]
struct StoredAppearance {
    theme_id: String,
    library_layout: String,
    tile_size: i64,
    reduce_motion: bool,
    detail_pane_open: bool,
    library_sort: String,
    library_installed_only: bool,
}

impl AppearanceService {
    pub fn new(pool: SqlitePool, data_root: &Path) -> Result<Self, String> {
        let themes_dir = data_root.join("themes");
        fs::create_dir_all(&themes_dir)
            .map_err(|error| format!("Themes directory could not be prepared: {error}"))?;
        Ok(Self {
            pool,
            themes_dir,
            mutation: Arc::new(Mutex::new(())),
        })
    }

    pub async fn state(&self) -> Result<AppearanceState, String> {
        let stored = sqlx::query_as::<_, StoredAppearance>(
            "SELECT theme_id,library_layout,tile_size,reduce_motion,detail_pane_open,library_sort,library_installed_only FROM presentation_settings WHERE singleton=1",
        )
        .fetch_one(&self.pool)
        .await
        .map_err(|_| "Appearance preferences could not be read.".to_owned())?;
        let (themes, warnings) = self.load_themes();
        let active = canonical_theme_id(&stored.theme_id).to_owned();
        let resolved = themes.iter().any(|theme| theme.id == active);
        Ok(AppearanceState {
            active_theme_id: active.clone(),
            resolved_theme_id: if resolved {
                active
            } else {
                DEFAULT_THEME.to_owned()
            },
            fell_back: !resolved,
            library_layout: stored.library_layout,
            tile_size: stored.tile_size,
            reduce_motion: stored.reduce_motion,
            detail_pane_open: stored.detail_pane_open,
            library_sort: stored.library_sort,
            library_installed_only: stored.library_installed_only,
            themes,
            warnings,
        })
    }

    pub async fn update(&self, mut update: AppearanceUpdate) -> Result<AppearanceState, String> {
        validate_update(&update)?;
        update.theme_id = canonical_theme_id(&update.theme_id).to_owned();
        let (themes, _) = self.load_themes();
        if !themes.iter().any(|theme| theme.id == update.theme_id) {
            return Err("The selected theme is not installed or is invalid.".into());
        }
        sqlx::query(
            "UPDATE presentation_settings SET theme_id=?,library_layout=?,tile_size=?,reduce_motion=?,updated_at=? WHERE singleton=1",
        )
        .bind(&update.theme_id)
        .bind(&update.library_layout)
        .bind(update.tile_size)
        .bind(update.reduce_motion)
        .bind(unix_milliseconds()?)
        .execute(&self.pool)
        .await
        .map_err(|_| "Appearance preferences could not be saved.".to_owned())?;
        self.state().await
    }

    /// Remembers whether the detail pane is open. Leaves `updated_at` alone so this per-PC
    /// choice never counts as a settings change for Cloud sync.
    /// Remembers the library's sort and Installed toggle, per PC like the detail pane.
    pub async fn set_library_view(
        &self,
        sort: &str,
        installed_only: bool,
    ) -> Result<AppearanceState, String> {
        // "rating" (Your rating) is a sort for the session: the column that remembers the sort cannot hold it.
        if !matches!(sort, "name" | "recent" | "added" | "playtime") {
            return Err("That library sort is not available.".into());
        }
        sqlx::query(
            "UPDATE presentation_settings SET library_sort=?,library_installed_only=? WHERE singleton=1",
        )
        .bind(sort)
        .bind(installed_only)
        .execute(&self.pool)
        .await
        .map_err(|_| "The library view could not be saved.".to_owned())?;
        self.state().await
    }

    pub async fn set_detail_pane_open(&self, open: bool) -> Result<AppearanceState, String> {
        sqlx::query("UPDATE presentation_settings SET detail_pane_open=? WHERE singleton=1")
            .bind(open)
            .execute(&self.pool)
            .await
            .map_err(|_| "The detail pane setting could not be saved.".to_owned())?;
        self.state().await
    }

    pub async fn restore_defaults(&self) -> Result<AppearanceState, String> {
        self.update(AppearanceUpdate {
            theme_id: DEFAULT_THEME.into(),
            library_layout: "cover_grid".into(),
            tile_size: 180,
            reduce_motion: false,
        })
        .await
    }

    pub async fn import_theme(
        &self,
        files: Vec<ThemeImportFile>,
    ) -> Result<AppearanceState, String> {
        let _guard = self.mutation.lock().await;
        let package = decode_package(files)?;
        let manifest = validate_package(&package)?;
        if reserved_id(&manifest.id) {
            return Err("Built-in theme identifiers are reserved.".into());
        }
        let target = self.themes_dir.join(&manifest.id);
        if target
            .try_exists()
            .map_err(|_| "The theme destination could not be inspected.")?
        {
            return Err("A theme with this identifier is already installed.".into());
        }
        let staging = self.themes_dir.join(format!(".install-{}", Uuid::new_v4()));
        fs::create_dir(&staging)
            .map_err(|_| "A temporary theme directory could not be created.".to_owned())?;
        let write_result = write_package(&staging, &package);
        if let Err(error) = write_result {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
        if let Err(error) = fs::rename(&staging, &target) {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!(
                "The validated theme could not be installed: {error}"
            ));
        }
        tracing::info!(event = "theme_installed", theme_id = %manifest.id, "A custom theme was installed");
        self.state().await
    }

    pub async fn remove_theme(&self, id: &str) -> Result<AppearanceState, String> {
        let _guard = self.mutation.lock().await;
        validate_id(id)?;
        if reserved_id(id) {
            return Err("Built-in themes cannot be removed.".into());
        }
        let target = self.themes_dir.join(id);
        let metadata = fs::symlink_metadata(&target)
            .map_err(|_| "The selected custom theme is not installed.".to_owned())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("The custom theme location is invalid.".into());
        }
        let current = self.state().await?;
        if current.active_theme_id == id {
            sqlx::query(
                "UPDATE presentation_settings SET theme_id=?,updated_at=? WHERE singleton=1",
            )
            .bind(DEFAULT_THEME)
            .bind(unix_milliseconds()?)
            .execute(&self.pool)
            .await
            .map_err(|_| "The default theme could not be restored before removal.".to_owned())?;
        }
        let removal = self.themes_dir.join(format!(".remove-{}", Uuid::new_v4()));
        fs::rename(&target, &removal)
            .map_err(|_| "The custom theme could not be isolated for removal.".to_owned())?;
        fs::remove_dir_all(&removal)
            .map_err(|_| "The custom theme could not be removed completely.".to_owned())?;
        tracing::info!(
            event = "theme_removed",
            theme_id = id,
            "A custom theme was removed"
        );
        self.state().await
    }

    fn load_themes(&self) -> (Vec<ThemeDefinition>, Vec<String>) {
        let mut themes = builtin_themes();
        let mut warnings = Vec::new();
        let Ok(entries) = fs::read_dir(&self.themes_dir) else {
            warnings.push("Custom themes could not be enumerated.".into());
            return (themes, warnings);
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(folder) = path.file_name().and_then(|name| name.to_str()) else {
                warnings.push("A theme folder with an unsupported name was ignored.".into());
                continue;
            };
            if folder.starts_with('.') {
                continue;
            }
            match load_installed_theme(&path) {
                Ok((theme, ignored)) if theme.id == folder && !reserved_id(&theme.id) => {
                    if ignored {
                        warnings.push(format!(
                            "Theme '{folder}' sets more than colours and corner radius; the rest is ignored."
                        ));
                    }
                    themes.push(theme)
                }
                Ok(_) => warnings.push(format!(
                    "Theme folder '{folder}' does not match its manifest and was ignored."
                )),
                Err(error) => {
                    warnings.push(format!("Theme folder '{folder}' was ignored: {error}"))
                }
            }
        }
        themes.sort_by(|left, right| left.id.cmp(&right.id));
        (themes, warnings)
    }
}

fn validate_update(update: &AppearanceUpdate) -> Result<(), String> {
    validate_id(&update.theme_id)?;
    if !matches!(
        update.library_layout.as_str(),
        "cover_grid" | "detailed_list" | "compact_list"
    ) {
        return Err("The selected library layout is unsupported.".into());
    }
    if !(120..=280).contains(&update.tile_size) {
        return Err("Tile size must be between 120 and 280 pixels.".into());
    }
    Ok(())
}

fn decode_package(files: Vec<ThemeImportFile>) -> Result<BTreeMap<PathBuf, Vec<u8>>, String> {
    if files.is_empty() || files.len() > MAX_FILES {
        return Err("A theme package must contain between 1 and 128 files.".into());
    }
    let mut decoded = Vec::with_capacity(files.len());
    for file in files {
        let path = normalize_import_path(&file.path)?;
        let contents = STANDARD
            .decode(file.contents_base64)
            .map_err(|_| format!("Theme file '{}' is not valid base64.", file.path))?;
        decoded.push((path, contents));
    }
    let prefix = common_root(&decoded);
    let mut package = BTreeMap::new();
    let mut total = 0usize;
    for (path, contents) in decoded {
        let relative = if let Some(prefix) = &prefix {
            path.strip_prefix(prefix).unwrap_or(&path).to_path_buf()
        } else {
            path
        };
        if relative.as_os_str().is_empty() || package.contains_key(&relative) {
            return Err("The theme package contains duplicate or empty paths.".into());
        }
        total = total
            .checked_add(contents.len())
            .ok_or_else(|| "The theme package is too large.".to_owned())?;
        if total > MAX_TOTAL_BYTES {
            return Err("The theme package exceeds the 16 MiB limit.".into());
        }
        package.insert(relative, contents);
    }
    Ok(package)
}

fn normalize_import_path(value: &str) -> Result<PathBuf, String> {
    if value.is_empty() || value.contains('\0') || value.contains('\\') || value.starts_with('/') {
        return Err("Theme file paths must be safe relative paths.".into());
    }
    let path = Path::new(value);
    if path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Theme file paths may not escape the theme folder.".into());
    }
    if path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_none_or(|part| part.is_empty() || part.len() > 100 || part.ends_with(['.', ' ']))
    }) {
        return Err("A theme file path contains an unsupported component.".into());
    }
    Ok(path.to_path_buf())
}

fn common_root(files: &[(PathBuf, Vec<u8>)]) -> Option<PathBuf> {
    let first = files.first()?;
    let first_component = first.0.components().next()?.as_os_str();
    if files.iter().all(|(path, _)| {
        path.components().count() > 1
            && path
                .components()
                .next()
                .is_some_and(|part| part.as_os_str() == first_component)
    }) {
        Some(PathBuf::from(first_component))
    } else {
        None
    }
}

fn validate_package(package: &BTreeMap<PathBuf, Vec<u8>>) -> Result<ThemeManifest, String> {
    let manifest_bytes = package
        .get(Path::new("theme.json"))
        .ok_or_else(|| "The theme package is missing theme.json.".to_owned())?;
    if manifest_bytes.len() > MAX_MANIFEST_BYTES {
        return Err("theme.json exceeds the 128 KiB limit.".into());
    }
    let mut manifest: ThemeManifest = serde_json::from_slice(manifest_bytes)
        .map_err(|error| format!("theme.json is invalid: {error}"))?;
    validate_manifest(&manifest)?;
    if let Some(css) = package.get(Path::new("theme.css")) {
        if css.len() > MAX_CSS_BYTES {
            return Err("theme.css exceeds the 64 KiB limit.".into());
        }
        let css = std::str::from_utf8(css).map_err(|_| "theme.css must be UTF-8.".to_owned())?;
        for (name, value) in parse_css_tokens(css)? {
            manifest.tokens.insert(name, value);
        }
    }
    for (path, contents) in package {
        if path == Path::new("theme.json") || path == Path::new("theme.css") {
            continue;
        }
        let mut components = path.components();
        if components.next().map(|part| part.as_os_str()) != Some("assets".as_ref())
            || components.next().is_none()
        {
            return Err(format!("Unsupported theme file '{}'.", path.display()));
        }
        validate_asset(path, contents)?;
    }
    Ok(manifest)
}

fn validate_manifest(manifest: &ThemeManifest) -> Result<(), String> {
    validate_id(&manifest.id)?;
    if manifest.name.trim().is_empty() || manifest.name.chars().count() > 80 {
        return Err("Theme name must contain between 1 and 80 characters.".into());
    }
    if manifest.version.trim().is_empty() || manifest.version.chars().count() > 32 {
        return Err("Theme version must contain between 1 and 32 characters.".into());
    }
    if manifest.author.chars().count() > 80 || manifest.description.chars().count() > 400 {
        return Err("Theme author or description is too long.".into());
    }
    if manifest.compatibility_version != COMPATIBILITY_VERSION {
        return Err(format!(
            "Theme compatibility version {} is unsupported; expected {COMPATIBILITY_VERSION}.",
            manifest.compatibility_version
        ));
    }
    for (name, value) in &manifest.tokens {
        validate_token(name, value)?;
    }
    Ok(())
}

fn validate_id(value: &str) -> Result<(), String> {
    if !(2..=64).contains(&value.len())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        || value.starts_with('-')
        || value.ends_with('-')
    {
        return Err(
            "Theme identifiers must use 2-64 lowercase letters, digits, or interior hyphens."
                .into(),
        );
    }
    Ok(())
}

fn validate_token(name: &str, value: &str) -> Result<(), String> {
    if !THEME_TOKEN_NAMES.contains(&name) && !IGNORED_TOKEN_NAMES.contains(&name) {
        return Err(format!("Theme token '{name}' is not supported."));
    }
    let lower = value.to_ascii_lowercase();
    if value.trim().is_empty()
        || value.len() > 180
        || value.chars().any(char::is_control)
        || lower.contains("url(")
        || lower.contains("@import")
        || lower.contains("expression(")
        || lower.contains("javascript:")
        || lower.contains("http:")
        || lower.contains("https:")
        || lower.contains("file:")
        || lower.contains("data:")
        || lower.contains("blob:")
        || lower.contains("image(")
        || lower.contains("image-set(")
        || lower.contains("cross-fade(")
        || lower.contains("src(")
        || lower.contains("!important")
        || value.contains([';', '{', '}', '\\'])
    {
        return Err(format!("Theme token '{name}' contains an unsafe value."));
    }
    Ok(())
}

fn parse_css_tokens(css: &str) -> Result<BTreeMap<String, String>, String> {
    if css.contains("/*") || css.contains("@") {
        return Err("theme.css may contain only a :root custom-property block.".into());
    }
    let (selector, body) = css
        .split_once('{')
        .ok_or_else(|| "theme.css is missing its declaration block.".to_owned())?;
    if selector.trim() != ":root" || body.matches('{').next().is_some() {
        return Err("theme.css may contain only a :root custom-property block.".into());
    }
    let body = body
        .strip_suffix('}')
        .ok_or_else(|| "theme.css is missing its closing brace.".to_owned())?;
    if body.contains('}') {
        return Err("theme.css contains more than one declaration block.".into());
    }
    let mut tokens = BTreeMap::new();
    for declaration in body.split(';').filter(|entry| !entry.trim().is_empty()) {
        let (name, value) = declaration
            .split_once(':')
            .ok_or_else(|| "theme.css contains a malformed declaration.".to_owned())?;
        let name = name.trim();
        let value = value.trim();
        validate_token(name, value)?;
        if tokens.insert(name.to_owned(), value.to_owned()).is_some() {
            return Err(format!("theme.css repeats token '{name}'."));
        }
    }
    Ok(tokens)
}

fn validate_asset(path: &Path, contents: &[u8]) -> Result<(), String> {
    if contents.is_empty() || contents.len() > MAX_ASSET_BYTES {
        return Err(format!(
            "Theme asset '{}' exceeds its size limit.",
            path.display()
        ));
    }
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" | "jpg" | "jpeg" | "webp" => {
            let reader = image::ImageReader::new(std::io::Cursor::new(contents))
                .with_guessed_format()
                .map_err(|_| format!("Theme asset '{}' is not a valid image.", path.display()))?;
            let (width, height) = reader
                .into_dimensions()
                .map_err(|_| format!("Theme asset '{}' is not a valid image.", path.display()))?;
            if width == 0 || height == 0 || width > 4096 || height > 4096 {
                return Err(format!(
                    "Theme asset '{}' has unsupported dimensions.",
                    path.display()
                ));
            }
        }
        "woff2" if contents.starts_with(b"wOF2") => {}
        _ => {
            return Err(format!(
                "Theme asset '{}' has an unsupported type.",
                path.display()
            ))
        }
    }
    Ok(())
}

fn write_package(root: &Path, package: &BTreeMap<PathBuf, Vec<u8>>) -> Result<(), String> {
    for (relative, contents) in package {
        let destination = root.join(relative);
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|_| {
                format!(
                    "Theme directory '{}' could not be created.",
                    relative.display()
                )
            })?;
        }
        fs::write(&destination, contents)
            .map_err(|_| format!("Theme file '{}' could not be written.", relative.display()))?;
    }
    Ok(())
}

fn load_installed_theme(path: &Path) -> Result<(ThemeDefinition, bool), String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "folder metadata is unavailable")?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("the entry is not a regular directory".into());
    }
    let mut package = BTreeMap::new();
    let mut total_bytes = 0_u64;
    for entry in walk_theme_files(path, path, 0, &mut total_bytes)? {
        package.insert(entry.0, entry.1);
    }
    let manifest = validate_package(&package)?;
    Ok(theme_definition(manifest))
}

fn walk_theme_files(
    root: &Path,
    directory: &Path,
    depth: usize,
    total_bytes: &mut u64,
) -> Result<Vec<(PathBuf, Vec<u8>)>, String> {
    if depth > 3 {
        return Err("theme folder nesting is too deep".into());
    }
    let mut result = Vec::new();
    for entry in fs::read_dir(directory).map_err(|_| "theme folder cannot be read")? {
        let entry = entry.map_err(|_| "a theme entry cannot be read")?;
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|_| "theme entry metadata is unavailable")?;
        if metadata.file_type().is_symlink() {
            return Err("symbolic links are not allowed".into());
        }
        if metadata.is_dir() {
            result.extend(walk_theme_files(
                root,
                &entry.path(),
                depth + 1,
                total_bytes,
            )?);
        } else if metadata.is_file() {
            *total_bytes = total_bytes
                .checked_add(metadata.len())
                .ok_or("theme size overflow")?;
            if *total_bytes > MAX_TOTAL_BYTES as u64 {
                return Err("theme exceeds the 16 MiB limit".into());
            }
            let relative = entry
                .path()
                .strip_prefix(root)
                .map_err(|_| "theme path escaped its folder")?
                .to_path_buf();
            result.push((
                relative,
                fs::read(entry.path()).map_err(|_| "a theme file cannot be read")?,
            ));
            if result.len() > MAX_FILES {
                return Err("theme contains too many files".into());
            }
        } else {
            return Err("special files are not allowed".into());
        }
    }
    Ok(result)
}

fn builtin_ids() -> HashSet<&'static str> {
    ["obsidian", "aurora", "studio", "glass"]
        .into_iter()
        .collect()
}

/// Built-in ids and the Phase 5 ids that now point at them; custom themes may not use them.
fn reserved_id(id: &str) -> bool {
    builtin_ids().contains(id) || THEME_ALIASES.iter().any(|(alias, _)| *alias == id)
}

/// Maps a Phase 5 preset id to its launch theme; any other id is returned unchanged.
pub fn canonical_theme_id(id: &str) -> &str {
    THEME_ALIASES
        .iter()
        .find(|(alias, _)| *alias == id)
        .map_or(id, |(_, theme)| theme)
}

fn builtin_themes() -> Vec<ThemeDefinition> {
    // Tokens for built-in themes live in the frontend stylesheet (src/index.css).
    [
        (
            "obsidian",
            "Obsidian",
            "Near-black with a lime accent. Saves show in ice blue.",
        ),
        (
            "aurora",
            "Aurora",
            "Calm violet with soft corners. Saves show in green.",
        ),
        (
            "studio",
            "Studio",
            "Charcoal and sand with one electric blue. Light headings, monospaced numbers, a track-list library.",
        ),
        (
            "glass",
            "Glass",
            "Frosted panels over the game you are on, softly blurred. White text, a white primary button.",
        ),
    ]
    .into_iter()
    .map(|(id, name, description)| ThemeDefinition {
        id: id.into(),
        name: name.into(),
        version: env!("CARGO_PKG_VERSION").into(),
        author: "SHADOW HUB".into(),
        description: description.into(),
        compatibility_version: COMPATIBILITY_VERSION,
        builtin: true,
        tokens: BTreeMap::new(),
    })
    .collect()
}

/// Builds a custom theme from a validated manifest, keeping colour and radius tokens only.
/// The flag reports whether anything else (layout, fonts, motion, spacing) was ignored.
fn theme_definition(manifest: ThemeManifest) -> (ThemeDefinition, bool) {
    let mut ignored = manifest.layout.is_some();
    let mut tokens = BTreeMap::new();
    for (name, value) in manifest.tokens {
        if THEME_TOKEN_NAMES.contains(&name.as_str()) {
            tokens.insert(name, value);
        } else {
            ignored = true;
        }
    }
    (
        ThemeDefinition {
            id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            author: manifest.author,
            description: manifest.description,
            compatibility_version: manifest.compatibility_version,
            builtin: false,
            tokens,
        },
        ignored,
    )
}

fn unix_milliseconds() -> Result<i64, String> {
    use std::time::{SystemTime, UNIX_EPOCH};
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "The system clock is before the Unix epoch.".to_owned())?;
    i64::try_from(duration.as_millis())
        .map_err(|_| "The system clock value is too large.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{infrastructure::storage::StoragePaths, persistence::Database};
    use tempfile::TempDir;

    #[test]
    fn css_parser_accepts_only_supported_custom_properties() {
        let parsed =
            parse_css_tokens(":root { --sh-accent: #00aaff; --sh-radius-medium: 8px; }").unwrap();
        assert_eq!(parsed["--sh-accent"], "#00aaff");
        for unsafe_css in [
            "body { color: red; }",
            ":root { --sh-accent: url(https://example.invalid/x); }",
            "@import 'remote.css';",
            ":root { --unknown: red; }",
        ] {
            assert!(parse_css_tokens(unsafe_css).is_err(), "{unsafe_css}");
        }
    }

    #[test]
    fn imported_paths_cannot_escape_or_use_windows_absolute_forms() {
        for path in [
            "../theme.json",
            "/theme.json",
            "C:/theme.json",
            "folder\\theme.json",
            "",
        ] {
            assert!(normalize_import_path(path).is_err(), "{path}");
        }
        assert_eq!(
            normalize_import_path("theme/assets/icon.png").unwrap(),
            Path::new("theme/assets/icon.png")
        );
    }

    async fn fixture() -> (TempDir, AppearanceService) {
        let temporary = TempDir::new().unwrap();
        let root = temporary.path();
        let paths = StoragePaths {
            root: root.into(),
            database: root.join("library.db"),
            logs: root.join("logs"),
            backups: root.join("backups"),
            temp: root.join("temp"),
            webview: root.join("webview"),
        };
        fs::create_dir_all(&paths.backups).unwrap();
        let database = Database::initialize(&paths).await.unwrap();
        let service = AppearanceService::new(database.pool().clone(), root).unwrap();
        (temporary, service)
    }

    fn encoded(path: &str, contents: &str) -> ThemeImportFile {
        ThemeImportFile {
            path: path.into(),
            contents_base64: STANDARD.encode(contents.as_bytes()),
        }
    }

    fn manifest(id: &str) -> String {
        format!(
            r##"{{"id":"{id}","name":"Fixture","version":"1.0","compatibilityVersion":1,"tokens":{{"--sh-accent":"#2ad4a7"}},"layout":{{"density":"compact","navigation":"top","cards":"sharp"}}}}"##
        )
    }

    #[tokio::test]
    async fn custom_theme_import_persistence_hot_selection_and_removal_are_safe() {
        let (temporary, service) = fixture().await;
        let state = service
            .import_theme(vec![
                encoded("wrapped/theme.json", &manifest("fixture-theme")),
                encoded("wrapped/theme.css", ":root { --sh-radius-medium: 6px; }"),
            ])
            .await
            .unwrap();
        let custom = state
            .themes
            .iter()
            .find(|theme| theme.id == "fixture-theme")
            .unwrap();
        assert!(!custom.builtin);
        assert_eq!(custom.tokens["--sh-accent"], "#2ad4a7");
        assert_eq!(custom.tokens["--sh-radius-medium"], "6px");
        assert!(temporary
            .path()
            .join("themes/fixture-theme/theme.json")
            .is_file());

        let selected = service
            .update(AppearanceUpdate {
                theme_id: "fixture-theme".into(),
                library_layout: "compact_list".into(),
                tile_size: 140,
                reduce_motion: true,
            })
            .await
            .unwrap();
        assert_eq!(selected.resolved_theme_id, "fixture-theme");

        let restarted = AppearanceService::new(service.pool.clone(), temporary.path()).unwrap();
        assert_eq!(restarted.state().await.unwrap(), selected);
        let removed = restarted.remove_theme("fixture-theme").await.unwrap();
        assert_eq!(removed.active_theme_id, DEFAULT_THEME);
        assert!(!removed.fell_back);
        assert!(!temporary.path().join("themes/fixture-theme").exists());
    }

    #[tokio::test]
    async fn invalid_packages_and_missing_active_theme_fall_back_without_startup_failure() {
        let (temporary, service) = fixture().await;
        let invalid = [
            vec![encoded("../theme.json", &manifest("bad-path"))],
            vec![encoded("theme.json", &manifest("shadow-dark"))],
            vec![encoded(
                "theme.json",
                r#"{"id":"bad-token","name":"Bad","version":"1","compatibilityVersion":1,"tokens":{"--unknown":"red"}}"#,
            )],
            vec![encoded(
                "theme.json",
                r#"{"id":"future-theme","name":"Future","version":"1","compatibilityVersion":99}"#,
            )],
            vec![
                encoded("theme.json", &manifest("remote-css")),
                encoded(
                    "theme.css",
                    ":root { --sh-accent: url(https://example.invalid/x); }",
                ),
            ],
        ];
        for package in invalid {
            assert!(service.import_theme(package).await.is_err());
        }
        assert_eq!(
            fs::read_dir(temporary.path().join("themes"))
                .unwrap()
                .count(),
            0
        );

        let corrupt = temporary.path().join("themes/corrupt-theme");
        fs::create_dir(&corrupt).unwrap();
        fs::write(corrupt.join("theme.json"), b"not json").unwrap();
        sqlx::query("UPDATE presentation_settings SET theme_id='corrupt-theme' WHERE singleton=1")
            .execute(&service.pool)
            .await
            .unwrap();
        let state = service.state().await.unwrap();
        assert!(state.fell_back);
        assert_eq!(state.active_theme_id, "corrupt-theme");
        assert_eq!(state.resolved_theme_id, DEFAULT_THEME);
        assert_eq!(state.warnings.len(), 1);
    }

    #[tokio::test]
    async fn appearance_preferences_reject_invalid_values_and_builtins_are_protected() {
        let (_temporary, service) = fixture().await;
        for update in [
            AppearanceUpdate {
                theme_id: DEFAULT_THEME.into(),
                library_layout: "unknown".into(),
                tile_size: 180,
                reduce_motion: false,
            },
            AppearanceUpdate {
                theme_id: DEFAULT_THEME.into(),
                library_layout: "cover_grid".into(),
                tile_size: 500,
                reduce_motion: false,
            },
            AppearanceUpdate {
                theme_id: "not-installed".into(),
                library_layout: "cover_grid".into(),
                tile_size: 180,
                reduce_motion: false,
            },
        ] {
            assert!(service.update(update).await.is_err());
        }
        assert!(service.remove_theme(DEFAULT_THEME).await.is_err());
        let state = service.state().await.unwrap();
        assert_eq!(
            state
                .themes
                .iter()
                .map(|theme| theme.id.as_str())
                .collect::<Vec<_>>(),
            ["aurora", "glass", "obsidian", "studio"]
        );
        assert_eq!(state.active_theme_id, "obsidian");
    }

    #[tokio::test]
    async fn phase_five_theme_ids_resolve_to_the_launch_themes_without_falling_back() {
        let (_temporary, service) = fixture().await;
        for (stored, expected) in [
            ("shadow-dark", "obsidian"),
            ("shadow-light", "obsidian"),
            ("console-blue", "aurora"),
            ("console-green", "obsidian"),
            ("aurora", "aurora"),
        ] {
            // As a Cloud settings sync or a library restore would store it.
            sqlx::query("UPDATE presentation_settings SET theme_id=? WHERE singleton=1")
                .bind(stored)
                .execute(&service.pool)
                .await
                .unwrap();
            let state = service.state().await.unwrap();
            assert_eq!(state.active_theme_id, expected, "{stored}");
            assert_eq!(state.resolved_theme_id, expected, "{stored}");
            assert!(!state.fell_back, "{stored}");
        }

        let selected = service
            .update(AppearanceUpdate {
                theme_id: "console-blue".into(),
                library_layout: "cover_grid".into(),
                tile_size: 180,
                reduce_motion: false,
            })
            .await
            .unwrap();
        assert_eq!(selected.active_theme_id, "aurora");
        let stored: String = sqlx::query_scalar("SELECT theme_id FROM presentation_settings")
            .fetch_one(&service.pool)
            .await
            .unwrap();
        assert_eq!(stored, "aurora");
        assert_eq!(canonical_theme_id("my-custom-theme"), "my-custom-theme");
    }

    #[tokio::test]
    async fn custom_themes_keep_colours_and_radius_only_and_old_ids_stay_reserved() {
        let (_temporary, service) = fixture().await;
        let state = service
            .import_theme(vec![
                encoded(
                    "theme.json",
                    r##"{"id":"legacy-theme","name":"Legacy","version":"1","compatibilityVersion":1,"tokens":{"--sh-accent":"#2ad4a7","--sh-font-sans":"Arial","--sh-space-4":"2rem"},"layout":{"density":"compact","navigation":"rail","cards":"framed"}}"##,
                ),
                encoded("theme.css", ":root { --sh-radius-card: 4px; --sh-motion-fast: 10ms; }"),
            ])
            .await
            .unwrap();
        let custom = state
            .themes
            .iter()
            .find(|theme| theme.id == "legacy-theme")
            .unwrap();
        assert_eq!(
            custom.tokens.keys().map(String::as_str).collect::<Vec<_>>(),
            ["--sh-accent", "--sh-radius-card"]
        );
        assert_eq!(state.warnings.len(), 1);
        assert!(state.warnings[0].contains("colours and corner radius"));

        for reserved in [
            "obsidian",
            "aurora",
            "studio",
            "glass",
            "shadow-dark",
            "console-blue",
        ] {
            assert!(
                service
                    .import_theme(vec![encoded("theme.json", &manifest(reserved))])
                    .await
                    .is_err(),
                "{reserved}"
            );
            assert!(service.remove_theme(reserved).await.is_err(), "{reserved}");
        }
    }

    #[tokio::test]
    async fn the_detail_pane_state_is_remembered_without_counting_as_a_synced_change() {
        let (temporary, service) = fixture().await;
        assert!(service.state().await.unwrap().detail_pane_open);
        let before: i64 = sqlx::query_scalar("SELECT updated_at FROM presentation_settings")
            .fetch_one(&service.pool)
            .await
            .unwrap();
        assert!(
            !service
                .set_detail_pane_open(false)
                .await
                .unwrap()
                .detail_pane_open
        );
        let restarted = AppearanceService::new(service.pool.clone(), temporary.path()).unwrap();
        assert!(!restarted.state().await.unwrap().detail_pane_open);
        let after: i64 = sqlx::query_scalar("SELECT updated_at FROM presentation_settings")
            .fetch_one(&service.pool)
            .await
            .unwrap();
        assert_eq!(before, after);
    }

    #[tokio::test]
    async fn the_library_view_is_remembered_and_checked() {
        let (temporary, service) = fixture().await;
        let first = service.state().await.unwrap();
        assert_eq!(first.library_sort, "recent");
        assert!(!first.library_installed_only);
        let saved = service.set_library_view("playtime", true).await.unwrap();
        assert_eq!(saved.library_sort, "playtime");
        assert!(saved.library_installed_only);
        assert!(service.set_library_view("rating", false).await.is_err());
        let restarted = AppearanceService::new(service.pool.clone(), temporary.path()).unwrap();
        let state = restarted.state().await.unwrap();
        assert_eq!(state.library_sort, "playtime");
        assert!(state.library_installed_only);
    }
}
