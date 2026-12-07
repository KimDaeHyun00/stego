#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bootstrap;
mod process_job;
mod server;

use process_job::JobObject;
use server::{READINESS_INTERVAL, READINESS_TIMEOUT, ShellConfig, SpawnedSidecar};
use std::process::{Child, ExitStatus};
use std::sync::Mutex;
use std::thread;
use std::time::Instant;
use tauri::{Manager, RunEvent};

struct SidecarState {
    child: Mutex<Option<Child>>,
    job: Mutex<Option<JobObject>>,
}

fn main() {
    let config = match ShellConfig::from_env() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("[stego-tauri] invalid shell configuration: {error}");
            std::process::exit(2);
        }
    };

    let spawned = match server::spawn_sidecar(&config) {
        Ok(spawned) => spawned,
        Err(error) => {
            eprintln!("[stego-tauri] failed to spawn Stego server sidecar: {error}");
            std::process::exit(2);
        }
    };

    let SpawnedSidecar {
        child,
        job,
        port,
        bootstrap_token,
    } = spawned;
    let state = SidecarState {
        child: Mutex::new(Some(child)),
        job: Mutex::new(job),
    };

    let app = tauri::Builder::default()
        .manage(state)
        .setup(move |app| {
            start_readiness_thread(app.handle().clone(), port, bootstrap_token);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Stego Tauri shell");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            cleanup_sidecar(app_handle);
        }
    });
}

fn start_readiness_thread(app_handle: tauri::AppHandle, port: u16, bootstrap_token: String) {
    thread::spawn(move || {
        let started = Instant::now();
        while started.elapsed() < READINESS_TIMEOUT {
            if http_ready_and_navigate(&app_handle, port, &bootstrap_token, started) {
                return;
            }
            if let Some(status) = sidecar_exit_status(&app_handle) {
                eprintln!(
                    "[stego-tauri] sidecar exited with {status} before its readiness endpoint answered"
                );
                return;
            }
            thread::sleep(READINESS_INTERVAL);
        }
        eprintln!(
            "[stego-tauri] timed out after {:?} waiting for sidecar readiness on port {port}",
            READINESS_TIMEOUT
        );
    });
}

fn http_ready_and_navigate(
    app_handle: &tauri::AppHandle,
    port: u16,
    bootstrap_token: &str,
    started: Instant,
) -> bool {
    if !server::http_ready(port) {
        return false;
    }

    println!(
        "[stego-tauri] sidecar readiness endpoint is HTTP 200 after {:?}; navigating webview",
        started.elapsed()
    );
    // Foundation auth bridge: the web auth gate consumes #token and removes it
    // with history.replaceState. This is deliberately not the production
    // desktopBridge design; see README.md for the exact security gap.
    let target = format!("http://127.0.0.1:{port}/#token={bootstrap_token}");
    match tauri::Url::parse(&target) {
        Ok(url) => {
            if let Some(window) = app_handle.get_webview_window("main") {
                if let Err(error) = window.navigate(url) {
                    eprintln!("[stego-tauri] webview navigation failed: {error}");
                }
            } else {
                eprintln!("[stego-tauri] webview window 'main' not found");
            }
        }
        Err(error) => eprintln!("[stego-tauri] bootstrap navigation URL parse failed: {error}"),
    }
    true
}

fn sidecar_exit_status(app_handle: &tauri::AppHandle) -> Option<ExitStatus> {
    let state = app_handle.state::<SidecarState>();
    let mut guard = state.child.lock().ok()?;
    let child = guard.as_mut()?;
    match child.try_wait() {
        Ok(status) => status,
        Err(error) => {
            eprintln!(
                "[stego-tauri] could not poll sidecar pid={} exit state: {error}",
                child.id()
            );
            None
        }
    }
}

fn cleanup_sidecar(app_handle: &tauri::AppHandle) {
    let state = app_handle.state::<SidecarState>();
    let child = state.child.lock().ok().and_then(|mut guard| guard.take());
    if let Some(mut child) = child {
        let pid = child.id();
        println!("[stego-tauri] stopping sidecar pid={pid}");
        let already_exited = matches!(child.try_wait(), Ok(Some(_)));
        if !already_exited && let Err(error) = child.kill() {
            eprintln!("[stego-tauri] sidecar kill pid={pid} failed: {error}");
        }
        match child.wait() {
            Ok(status) => println!("[stego-tauri] sidecar pid={pid} exited with {status}"),
            Err(error) => eprintln!("[stego-tauri] sidecar wait pid={pid} failed: {error}"),
        }
    }

    let job = state.job.lock().ok().and_then(|mut guard| guard.take());
    if let Some(job) = job {
        job.close();
    }
}
