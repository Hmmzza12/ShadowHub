use crate::{
    domain::SourceInstanceId, plugins::LibrarySourceRegistry, sources::local_support::safe_absolute,
};
use std::{collections::BTreeSet, path::Path, sync::Arc};

#[derive(Clone)]
pub struct SourcePathSettings {
    pool: sqlx::SqlitePool,
    registry: Arc<LibrarySourceRegistry>,
}
impl SourcePathSettings {
    pub fn new(pool: sqlx::SqlitePool, registry: Arc<LibrarySourceRegistry>) -> Self {
        Self { pool, registry }
    }
    fn validate_source(&self, id: &str) -> Result<(), String> {
        let source = self
            .registry
            .get(&SourceInstanceId::new(id))
            .ok_or("The source is not registered.")?;
        if !source
            .descriptor()
            .required_configuration
            .iter()
            .any(|field| {
                field.key == "scanPaths"
                    && field.kind == crate::plugins::ConfigurationFieldKind::Text
            })
        {
            return Err("This source does not accept scan directories.".into());
        }
        Ok(())
    }
    pub async fn paths(&self, id: &str) -> Result<Vec<String>, String> {
        self.validate_source(id)?;
        sqlx::query_scalar(
            "SELECT path FROM source_scan_paths WHERE source_instance_id=? ORDER BY path",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await
        .map_err(|_| "Source directories could not be read.".into())
    }
    pub async fn save(&self, id: &str, paths: Vec<String>) -> Result<(), String> {
        self.validate_source(id)?;
        if paths.len() > 32
            || paths
                .iter()
                .any(|path| path.chars().count() > 512 || !safe_absolute(Path::new(path)))
        {
            return Err("Use at most 32 absolute directories, without parent traversal, each at most 512 characters.".into());
        }
        let paths: BTreeSet<_> = paths.into_iter().collect();
        let mut tx = self
            .pool
            .begin()
            .await
            .map_err(|_| "Source directories could not be saved.")?;
        sqlx::query("DELETE FROM source_scan_paths WHERE source_instance_id=?")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|_| "Source directories could not be saved.")?;
        for path in paths {
            sqlx::query("INSERT INTO source_scan_paths VALUES(?,?)")
                .bind(id)
                .bind(path)
                .execute(&mut *tx)
                .await
                .map_err(|_| "Source directories could not be saved.")?;
        }
        tx.commit()
            .await
            .map_err(|_| "Source directories could not be saved.".into())
    }
}
