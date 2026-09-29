-- Presentation/input preferences only. Hardware identity is intentionally transient.
CREATE TABLE couch_settings (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    startup_fullscreen INTEGER NOT NULL CHECK(startup_fullscreen IN (0,1)),
    deadzone REAL NOT NULL CHECK(deadzone BETWEEN 0.15 AND 0.75),
    bindings_json TEXT NOT NULL CHECK(json_valid(bindings_json) AND json_type(bindings_json)='array' AND json_array_length(bindings_json)=10),
    allow_unmapped INTEGER NOT NULL CHECK(allow_unmapped IN (0,1))
) STRICT;
INSERT INTO couch_settings VALUES(1,0,0.3,'[0,1,2,3,4,5,6,7,9,8]',0);
