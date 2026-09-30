use super::manifest::MAX_WASM;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use wasmi::{Config, EnforcedLimits, Engine, Linker, Module, Store, StoreLimitsBuilder};

pub const MAX_INPUT: usize = 32 * 1024;
pub const MAX_OUTPUT: usize = 64 * 1024;
const MAX_WIRE: usize = 512 * 1024;
const FUEL: u64 = 2_000_000;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerRequest {
    pub wasm: String,
    pub input: String,
    pub validate_only: bool,
}

fn engine() -> Engine {
    let mut config = Config::default();
    config
        .consume_fuel(true)
        .allow_start_fn(false)
        .ignore_custom_sections(true)
        .wasm_multi_memory(false)
        .wasm_reference_types(false)
        .wasm_tail_call(false)
        .set_max_recursion_depth(128)
        .set_max_stack_height(256 * 1024)
        .enforced_limits(EnforcedLimits::strict());
    Engine::new(&config)
}

/// Called only inside the trusted worker, or with synthetic unit-test bytes.
pub fn evaluate(request: WorkerRequest) -> Result<String, String> {
    if request.input.len() > MAX_INPUT {
        return Err("input_limit".into());
    }
    let bytes = STANDARD
        .decode(request.wasm)
        .map_err(|_| "invalid_module")?;
    if bytes.len() > MAX_WASM {
        return Err("module_limit".into());
    }
    let engine = engine();
    let module = Module::new(&engine, &bytes).map_err(|_| "invalid_module")?;
    // No WASI, host imports, SQL, credentials, network, process or filesystem API.
    if module.imports().next().is_some() {
        return Err("imports_denied".into());
    }
    let limits = StoreLimitsBuilder::new()
        .memory_size(8 * 1024 * 1024)
        .memories(1)
        .tables(1)
        .table_elements(1024)
        .instances(1)
        .trap_on_grow_failure(true)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|limits| limits);
    store.set_fuel(FUEL).map_err(|_| "fuel_setup")?;
    let instance = Linker::new(&engine)
        .instantiate_and_start(&mut store, &module)
        .map_err(|_| "module_limits")?;
    let memory = instance
        .get_memory(&store, "memory")
        .ok_or("missing_memory")?;
    let function = instance
        .get_typed_func::<i32, i64>(&store, "shadow_handle")
        .map_err(|_| "invalid_entrypoint")?;
    if request.validate_only {
        return Ok("null".into());
    }
    memory
        .write(&mut store, 0, request.input.as_bytes())
        .map_err(|_| "input_memory")?;
    let packed = function
        .call(&mut store, request.input.len() as i32)
        .map_err(|_| "execution_trapped_or_fuel_exhausted")? as u64;
    let offset = (packed >> 32) as usize;
    let len = (packed & 0xffff_ffff) as usize;
    if len > MAX_OUTPUT {
        return Err("output_limit".into());
    }
    let mut output = vec![0; len];
    memory
        .read(&store, offset, &mut output)
        .map_err(|_| "output_memory")?;
    let output = String::from_utf8(output).map_err(|_| "output_encoding")?;
    serde_json::from_str::<serde_json::Value>(&output).map_err(|_| "output_json")?;
    Ok(output)
}

/// Must run before Tauri, data-root, logging, or credential initialization.
pub fn worker_main() -> i32 {
    let run = || -> Result<String, String> {
        let mut bytes = Vec::new();
        std::io::stdin()
            .take((MAX_WIRE + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "worker_input")?;
        if bytes.len() > MAX_WIRE {
            return Err("wire_limit".into());
        }
        let request = serde_json::from_slice(&bytes).map_err(|_| "worker_protocol")?;
        evaluate(request)
    };
    let result = std::panic::catch_unwind(run).unwrap_or_else(|_| Err("worker_panic".into()));
    match serde_json::to_vec(&result) {
        Ok(bytes)
            if bytes.len() <= MAX_OUTPUT * 2 + 1024
                && std::io::stdout().write_all(&bytes).is_ok() =>
        {
            0
        }
        _ => 2,
    }
}

pub fn supervised(
    executable: &Path,
    request: WorkerRequest,
    cancelled: Arc<AtomicBool>,
) -> Result<String, String> {
    #[cfg(not(windows))]
    {
        let _ = (executable, request, cancelled);
        Err("extension_runtime_windows_only".into())
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let bytes = serde_json::to_vec(&request).map_err(|_| "worker_protocol")?;
        if bytes.len() > MAX_WIRE {
            return Err("wire_limit".into());
        }
        if cancelled.load(Ordering::Acquire) {
            return Err("cancelled".into());
        }
        let mut child = Command::new(executable)
            .arg("--shadow-extension-worker-v1")
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|_| "worker_start")?;
        let job = match super::windows::WorkerJob::attach(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        let input = child.stdin.take().ok_or("worker_stdin")?;
        let output = child.stdout.take().ok_or("worker_stdout")?;
        let result = std::thread::scope(|scope| {
            let writer = scope.spawn(move || {
                let mut input = input;
                input.write_all(&bytes)
            });
            let reader = scope.spawn(move || {
                let mut bytes = Vec::new();
                output
                    .take((MAX_OUTPUT * 2 + 1025) as u64)
                    .read_to_end(&mut bytes)
                    .map(|_| bytes)
            });
            let deadline = Instant::now() + Duration::from_secs(3);
            let status = loop {
                if cancelled.load(Ordering::Acquire) {
                    break Err("cancelled");
                }
                if Instant::now() >= deadline {
                    break Err("execution_timeout");
                }
                match child.try_wait() {
                    Ok(Some(status)) if status.success() => break Ok(()),
                    Ok(Some(_)) => break Err("worker_failed"),
                    Err(_) => break Err("worker_wait"),
                    Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                }
            };
            // Kill/wait before joining pipe threads; never leak timed-out workers.
            if status.is_err() {
                let _ = child.kill();
            }
            let _ = child.wait();
            let sent = writer.join().map_err(|_| "worker_writer")?;
            let received = reader
                .join()
                .map_err(|_| "worker_reader")?
                .map_err(|_| "worker_reader")?;
            status?;
            sent.map_err(|_| "worker_writer")?;
            if received.len() > MAX_OUTPUT * 2 + 1024 {
                return Err("wire_limit");
            }
            Ok(received)
        });
        drop(job);
        let response: Result<String, String> =
            serde_json::from_slice(&result.map_err(str::to_owned)?)
                .map_err(|_| "worker_protocol")?;
        response
    }
}
