//! Platform process control for the kernel process plane (M6-S5 P1).
//!
//! Two platform mechanisms with one goal: a daemon death must never orphan a
//! provider child tree.
//!
//! ## Windows — Job Object with KILL_ON_JOB_CLOSE
//!
//! The daemon creates one unnamed job object at process-plane startup, sets
//! `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, and assigns **itself** to it. From that
//! point every child the daemon spawns (and every grandchild those children
//! spawn) automatically belongs to the job — Windows associates children of job
//! members with the job unless breakaway is requested, and the job does not
//! permit breakaway. Self-assignment removes the spawn/assign race entirely:
//! there is no window in which a child could create descendants outside the job.
//!
//! The job handle is created non-inheritable (default security attributes), so
//! no child can keep the job object alive. When the daemon process dies — clean
//! exit, crash, or TerminateProcess — the kernel closes the last job handle and
//! the job object terminates every remaining process in the tree.
//!
//! If self-assignment fails (e.g. a restrictive outer job on a downlevel host
//! without nested-job support), the plane degrades to per-child assignment after
//! spawn, which carries a small documented race, and reports `jobProtected` per
//! spawn so the client can observe the degradation.
//!
//! ## Unix — process groups
//!
//! Each child is made a process-group leader (`process_group(0)`), and kills are
//! delivered to the whole group with `killpg` per the M6-S4 production plan.
//! Unix has no job-object equivalent: nothing automatically reaps the tree if
//! the daemon itself dies. Graceful daemon shutdown kills every session group
//! explicitly; a hard daemon crash can still orphan descendants on Unix — a
//! documented platform limitation, not a regression over direct Node spawn.
//!
//! ## Kill semantics
//!
//! `kill_session_child` mirrors Node `child.kill()` intent for the data plane
//! user: Windows terminates the direct child process (as does libuv); Unix
//! signals the child's process group per the production plan in
//! `crates-scratch/m6-s4/REPORT.md` §7.3. Tree hygiene beyond that is the job
//! object's job, not the kill path's.

use std::sync::OnceLock;

/// Whether process-tree protection is active for spawned children.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TreeProtection {
    /// Every spawned child automatically joins the daemon job object (Windows
    /// self-assignment succeeded): no spawn/assign race, whole-tree coverage.
    DaemonJob,
    /// Per-child assignment after spawn succeeded at least once. Small race:
    /// a child that spawns a grandchild in the microseconds before assignment
    /// can leak that grandchild outside the job.
    PerChildJob,
    /// No job/process-group tree protection available on this platform run.
    None,
}

impl TreeProtection {
    pub fn is_protected(self) -> bool {
        !matches!(self, TreeProtection::None)
    }
}

#[cfg(windows)]
mod imp {
    use super::TreeProtection;
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE, TerminateProcess,
    };

    /// Shared handle wrapper: the job handle is only ever used read-only after
    /// creation (assignments), and CloseHandle happens implicitly at process
    /// exit — we deliberately never close it so KILL_ON_JOB_CLOSE stays armed.
    struct SendSyncHandle(HANDLE);
    unsafe impl Send for SendSyncHandle {}
    unsafe impl Sync for SendSyncHandle {}

    // The handle fields are never read through the enum: their purpose is
    // ownership — keeping the job object alive (and KILL_ON_JOB_CLOSE armed)
    // for the daemon's lifetime. Process exit closes them implicitly.
    #[allow(dead_code)]
    enum JobState {
        /// Daemon self-assigned: children auto-join; no per-child work needed.
        DaemonWide(SendSyncHandle),
        /// Self-assign failed; fall back to per-child assignment after spawn.
        PerChild(SendSyncHandle),
        Unavailable,
    }

    static JOB_STATE: OnceLock<JobState> = OnceLock::new();

    fn init_job() -> JobState {
        unsafe {
            // null security attributes: the handle is non-inheritable, so no
            // child process can pin the job object open across daemon death.
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() || job == INVALID_HANDLE_VALUE {
                return JobState::Unavailable;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                CloseHandle(job);
                return JobState::Unavailable;
            }
            let handle = SendSyncHandle(job);
            if AssignProcessToJobObject(job, GetCurrentProcess()) != 0 {
                JobState::DaemonWide(handle)
            } else {
                JobState::PerChild(handle)
            }
        }
    }

    fn job_state() -> &'static JobState {
        JOB_STATE.get_or_init(init_job)
    }

    /// Called once when the process plane starts so the daemon is inside its
    /// job before any child exists. Returns the resulting protection mode.
    pub fn initialize() -> TreeProtection {
        match job_state() {
            JobState::DaemonWide(_) => TreeProtection::DaemonJob,
            JobState::PerChild(_) => TreeProtection::PerChildJob,
            JobState::Unavailable => TreeProtection::None,
        }
    }

    /// Fallback assignment for the per-child degradation path. With daemon-wide
    /// assignment the child is already in the job at creation and this is a no-op.
    pub fn assign_child(pid: u32) -> bool {
        let job = match job_state() {
            JobState::DaemonWide(_) => return true,
            JobState::PerChild(job) => job.0,
            JobState::Unavailable => return false,
        };
        unsafe {
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                return false;
            }
            let ok = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            ok != 0
        }
    }

    /// Terminate the direct child process — Node `child.kill()` parity. The job
    /// object, not this call, is what eventually reaps descendants.
    pub fn kill_process(pid: u32, _signal: &str) -> Result<(), String> {
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if handle.is_null() {
                return Err(format!("OpenProcess({pid}) failed"));
            }
            let ok = TerminateProcess(handle, 1) != 0;
            CloseHandle(handle);
            if ok {
                Ok(())
            } else {
                Err(format!("TerminateProcess({pid}) failed"))
            }
        }
    }
}

#[cfg(unix)]
mod imp {
    use super::TreeProtection;

    /// Unix has no job-object equivalent; protection is limited to process-group
    /// kills while the daemon lives. Reported as `None` because a daemon crash
    /// can still orphan the tree — honest signal for clients/tests.
    pub fn initialize() -> TreeProtection {
        TreeProtection::None
    }

    /// Best-effort hook kept symmetric with Windows; Unix children are placed in
    /// their own process group at spawn time instead. Always "succeeds".
    pub fn assign_child(_pid: u32) -> bool {
        true
    }

    fn parse_signal(signal: &str) -> libc::c_int {
        match signal {
            "SIGKILL" => libc::SIGKILL,
            "SIGTERM" => libc::SIGTERM,
            "SIGINT" => libc::SIGINT,
            "SIGHUP" => libc::SIGHUP,
            "SIGQUIT" => libc::SIGQUIT,
            "SIGPIPE" => libc::SIGPIPE,
            "SIGUSR1" => libc::SIGUSR1,
            "SIGUSR2" => libc::SIGUSR2,
            "SIGSTOP" => libc::SIGSTOP,
            "SIGCONT" => libc::SIGCONT,
            other => other
                .trim_start_matches("SIG")
                .parse::<libc::c_int>()
                .unwrap_or(libc::SIGTERM),
        }
    }

    /// Signal the child's whole process group (killpg per the M6-S4 production
    /// plan). The child is a group leader, so `pid` is also the pgid.
    pub fn kill_process(pid: u32, signal: &str) -> Result<(), String> {
        let sig = parse_signal(signal);
        let result = unsafe { libc::killpg(pid as libc::pid_t, sig) };
        if result == 0 {
            Ok(())
        } else {
            Err(format!(
                "killpg({pid}, {sig}) failed: {}",
                std::io::Error::last_os_error()
            ))
        }
    }
}

#[cfg(not(any(windows, unix)))]
mod imp {
    use super::TreeProtection;

    pub fn initialize() -> TreeProtection {
        TreeProtection::None
    }

    pub fn assign_child(_pid: u32) -> bool {
        false
    }

    pub fn kill_process(_pid: u32, _signal: &str) -> Result<(), String> {
        Err("kill is not implemented on this platform".to_owned())
    }
}

static PROTECTION: OnceLock<TreeProtection> = OnceLock::new();

/// Initialize the process-plane safety layer exactly once per daemon process
/// and remember the resulting protection mode for spawn acknowledgements.
pub fn initialize() -> TreeProtection {
    *PROTECTION.get_or_init(imp::initialize)
}

/// The protection mode established at initialization. `None` before the
/// process plane first initializes — treated as unprotected by callers.
pub fn protection() -> TreeProtection {
    PROTECTION.get().copied().unwrap_or(TreeProtection::None)
}

/// Post-spawn hook: on Windows in the degraded per-child mode this assigns the
/// child to the daemon job; otherwise a no-op. Returns whether the child is
/// inside the protection mechanism.
pub fn protect_child(pid: u32) -> bool {
    imp::assign_child(pid)
}

/// Platform kill of one session's child, mirroring Node kill semantics per the
/// platform split documented in the module comment.
pub fn kill_session_child(pid: u32, signal: &str) -> Result<(), String> {
    imp::kill_process(pid, signal)
}

/// Put the child in its own process group on Unix so later killpg reaches the
/// whole group. No-op elsewhere.
pub fn prepare_command(command: &mut std::process::Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let _ = command;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initialization_is_idempotent() {
        let first = initialize();
        let second = initialize();
        assert_eq!(first, second);
        assert_eq!(protection(), first);
    }

    #[cfg(windows)]
    #[test]
    fn windows_daemon_job_is_active() {
        // In every supported environment (Windows 10+, nested jobs available)
        // self-assignment must succeed; per-child fallback exists only for
        // restrictive outer-job edge cases.
        let protection = initialize();
        assert!(
            protection.is_protected(),
            "expected job protection on windows, got {protection:?}"
        );
    }
}
