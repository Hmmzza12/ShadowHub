#[path = "support/extension_fixtures.rs"]
mod fixtures;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/extension-examples");
    std::fs::create_dir_all(&root)?;
    for (name, bytes) in fixtures::packages() {
        let path = root.join(name);
        std::fs::write(&path, bytes)?;
        println!("{}", path.display());
    }
    Ok(())
}
