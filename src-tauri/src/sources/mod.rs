pub mod battle_net;
pub mod ea;
pub mod emulation;
pub mod epic;
pub mod folder;
pub mod gog;
pub mod local_support;
pub mod manual;
pub mod ps3;
pub mod steam;
pub mod ubisoft;

/// Emulator libraries whose every game is one system (source instance, system id), so the library can
/// count and filter their games by system beside games from ROM folders. This is the one place core code
/// learns that a source is a system; the sidebar's `EMULATOR_SOURCES` (src/components/shell/sidebar.tsx)
/// lists the same source names and must follow any change here.
pub const ONE_SYSTEM_SOURCES: &[(&str, &str)] =
    &[(ps3::library::SOURCE_INSTANCE_ID, ps3::PLATFORM)];
