pub mod detect;
pub mod rom_suggestions;
mod scanner;
mod service;
mod source;
mod template;

pub use scanner::count_games;
pub use service::{
    EmulationGameDetails, EmulationService, EmulatorPreset, EmulatorProfileInput,
    EmulatorProfileView, RomFileView, RomSourceInput, RomSourceView,
};
pub use source::EmulationSource;
pub use template::{expand_arguments, validate_argument_template};

pub const SOURCE_INSTANCE_ID: &str = "emulation-local";
pub const SOURCE_TYPE_ID: &str = "emulation";
