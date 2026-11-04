mod achievement_provider;
mod library_source;
mod metadata_provider;
mod registries;

pub use achievement_provider::AchievementProvider;
pub use library_source::{
    ConfigurationFieldDescriptor, ConfigurationFieldKind, LibrarySource, ScanSink,
    SourceCapabilities, SourceDescriptor, StoreHandoff,
};
pub use metadata_provider::MetadataProvider;
pub use registries::{
    AchievementProviderRegistry, LibrarySourceRegistry, MetadataProviderRegistry, RegistryError,
};
