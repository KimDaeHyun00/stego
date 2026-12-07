use std::io;

#[cfg(windows)]
pub struct JobObject {
    handle: usize,
}

#[cfg(windows)]
impl JobObject {
    pub fn close(self) {
        close_job_handle(self.handle);
    }
}

// Windows job handles are kernel object handles and may be closed from a
// different thread than the one that created them. Access is serialized by the
// Mutex in SidecarState.
#[cfg(windows)]
unsafe impl Send for JobObject {}

#[cfg(not(windows))]
pub struct JobObject;

#[cfg(not(windows))]
impl JobObject {
    pub fn close(self) {}
}

/// Assigns a child to an object whose last close terminates the child.
///
/// Posix needs a process-group/session design instead of this Windows Job
/// Object implementation; that follow-up is intentionally explicit rather than
/// hidden behind a silent no-op.
#[cfg(windows)]
pub fn assign_kill_on_close(pid: u32) -> Result<Option<JobObject>, String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(format!(
                "CreateJobObjectW failed: {}",
                io::Error::last_os_error()
            ));
        }

        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            let error = io::Error::last_os_error();
            CloseHandle(job);
            return Err(format!("SetInformationJobObject failed: {error}"));
        }

        let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if process.is_null() {
            let error = io::Error::last_os_error();
            CloseHandle(job);
            return Err(format!("OpenProcess({pid}) failed: {error}"));
        }

        let assigned = AssignProcessToJobObject(job, process);
        let assign_error = io::Error::last_os_error();
        CloseHandle(process);
        if assigned == 0 {
            CloseHandle(job);
            return Err(format!("AssignProcessToJobObject failed: {assign_error}"));
        }

        Ok(Some(JobObject {
            handle: job as usize,
        }))
    }
}

#[cfg(not(windows))]
pub fn assign_kill_on_close(_pid: u32) -> Result<Option<JobObject>, String> {
    // The child is still explicitly killed during normal shutdown. Abrupt-shell
    // cleanup on posix requires the dedicated process-group implementation
    // documented in apps/desktop-tauri/README.md.
    Ok(None)
}

#[cfg(windows)]
fn close_job_handle(job: usize) {
    unsafe {
        windows_sys::Win32::Foundation::CloseHandle(job as windows_sys::Win32::Foundation::HANDLE);
    }
}
