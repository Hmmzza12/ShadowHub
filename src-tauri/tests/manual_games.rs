use shadow_hub_lib::application::manual_games::parse_uninstall;
use std::path::Path;

#[test]
fn only_an_existing_exe_or_msiexec_removing_one_product_is_ever_run() {
    let temp = tempfile::tempdir().unwrap();
    let game = temp.path().join("Games").join("Example");
    std::fs::create_dir_all(&game).unwrap();
    let uninstaller = game.join("unins000.exe");
    std::fs::write(&uninstaller, b"MZ").unwrap();
    let system = Path::new(r"C:\Windows");

    let quoted = format!("\"{}\" /SILENT", uninstaller.display());
    let command = parse_uninstall(&quoted, system).unwrap();
    assert_eq!(command.program, uninstaller);
    assert_eq!(command.arguments, ["/SILENT"]);

    let msi = parse_uninstall(
        "MsiExec.exe /I{12345678-1234-1234-1234-123456789ABC}",
        system,
    )
    .unwrap();
    assert_eq!(msi.program, system.join("System32").join("msiexec.exe"));
    assert_eq!(
        msi.arguments,
        ["/x", "{12345678-1234-1234-1234-123456789ABC}"]
    );

    // Anything else is refused: missing files, scripts, msiexec without a product code.
    assert!(parse_uninstall(r#""C:\nowhere\gone.exe""#, system).is_none());
    assert!(parse_uninstall("cmd.exe /c del everything", system).is_none());
    assert!(parse_uninstall("MsiExec.exe /X something", system).is_none());
}
