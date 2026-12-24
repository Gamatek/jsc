#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE
#endif

#include "runtime.h"

#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#endif

// ==================== Dynamic Byte Buffer ====================

typedef struct {
    uint8_t *data;
    size_t len;
    size_t cap;
} DynBuf;

static void dynbuf_init(DynBuf *b) {
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

static void dynbuf_append(DynBuf *b, const uint8_t *src, size_t n) {
    if (n == 0) return;
    if (b->len + n > b->cap) {
        size_t next = b->cap > 0 ? b->cap * 2 : 4096;
        while (next < b->len + n) next *= 2;
        b->data = (uint8_t *)js_xrealloc(b->data, next);
        b->cap = next;
    }
    memcpy(b->data + b->len, src, n);
    b->len += n;
}

static JSBuffer *dynbuf_to_jsbuffer(DynBuf *b) {
    JSBuffer *out = js_buffer_alloc((int64_t)b->len, 0);
    if (b->len > 0 && b->data) {
        memcpy(out->data, b->data, b->len);
    }
    if (b->data) {
        free(b->data);
        b->data = NULL;
    }
    b->len = 0;
    b->cap = 0;
    return out;
}

// ==================== Child Process Structs ====================

struct JSCpResult {
    double pid;
    JSBuffer *stdout_buf;
    JSBuffer *stderr_buf;
    double status;
    const char *signal_name;
    JSError *error;
};

#ifdef _WIN32
typedef struct {
    HANDLE hPipe;
    DynBuf buf;
} WinPipeReaderCtx;

typedef struct {
    HANDLE hPipe;
    const uint8_t *data;
    size_t len;
} WinPipeWriterCtx;

static DWORD WINAPI win_pipe_reader_thread(LPVOID raw) {
    WinPipeReaderCtx *ctx = (WinPipeReaderCtx *)raw;
    uint8_t tmp[4096];
    DWORD nread = 0;
    while (ReadFile(ctx->hPipe, tmp, sizeof(tmp), &nread, NULL) && nread > 0) {
        dynbuf_append(&ctx->buf, tmp, (size_t)nread);
    }
    CloseHandle(ctx->hPipe);
    return 0;
}

static DWORD WINAPI win_pipe_writer_thread(LPVOID raw) {
    WinPipeWriterCtx *ctx = (WinPipeWriterCtx *)raw;
    size_t off = 0;
    while (off < ctx->len) {
        DWORD chunk = (ctx->len - off > 65536) ? 65536 : (DWORD)(ctx->len - off);
        DWORD written = 0;
        if (!WriteFile(ctx->hPipe, ctx->data + off, chunk, &written, NULL) || written == 0) {
            break;
        }
        off += (size_t)written;
    }
    CloseHandle(ctx->hPipe);
    return 0;
}

static void win_append_quoted_arg(DynBuf *cmd, const char *arg) {
    if (!arg) arg = "";
    size_t len = strlen(arg);
    bool need_quotes = (len == 0);
    for (size_t i = 0; i < len && !need_quotes; i++) {
        if (arg[i] == ' ' || arg[i] == '\t' || arg[i] == '\n' || arg[i] == '\v' || arg[i] == '"') {
            need_quotes = true;
        }
    }
    if (!need_quotes) {
        dynbuf_append(cmd, (const uint8_t *)arg, len);
        return;
    }
    uint8_t q = '"';
    uint8_t bs = '\\';
    dynbuf_append(cmd, &q, 1);
    for (size_t i = 0; i < len; ) {
        size_t num_bs = 0;
        while (i < len && arg[i] == '\\') { num_bs++; i++; }
        if (i == len) {
            for (size_t k = 0; k < num_bs * 2; k++) dynbuf_append(cmd, &bs, 1);
            break;
        } else if (arg[i] == '"') {
            for (size_t k = 0; k < num_bs * 2 + 1; k++) dynbuf_append(cmd, &bs, 1);
            dynbuf_append(cmd, &q, 1);
            i++;
        } else {
            for (size_t k = 0; k < num_bs; k++) dynbuf_append(cmd, &bs, 1);
            dynbuf_append(cmd, (const uint8_t *)(arg + i), 1);
            i++;
        }
    }
    dynbuf_append(cmd, &q, 1);
}

static char *win_build_cmdline(const char *command, const JSArray *args, uint8_t use_shell) {
    DynBuf cmd;
    dynbuf_init(&cmd);
    if (use_shell) {
        const char *comspec = getenv("COMSPEC");
        if (!comspec || comspec[0] == '\0') comspec = "cmd.exe";
        win_append_quoted_arg(&cmd, comspec);
        const char *prefix = " /d /s /c \"";
        dynbuf_append(&cmd, (const uint8_t *)prefix, strlen(prefix));
        dynbuf_append(&cmd, (const uint8_t *)command, strlen(command));
        if (args && args->length > 0) {
            char **items = (char **)args->data;
            for (int64_t i = 0; i < args->length; i++) {
                uint8_t sp = ' ';
                dynbuf_append(&cmd, &sp, 1);
                dynbuf_append(&cmd, (const uint8_t *)items[i], strlen(items[i]));
            }
        }
        uint8_t q = '"';
        dynbuf_append(&cmd, &q, 1);
    } else {
        win_append_quoted_arg(&cmd, command);
        if (args && args->length > 0) {
            char **items = (char **)args->data;
            for (int64_t i = 0; i < args->length; i++) {
                uint8_t sp = ' ';
                dynbuf_append(&cmd, &sp, 1);
                win_append_quoted_arg(&cmd, items[i]);
            }
        }
    }
    uint8_t nul = '\0';
    dynbuf_append(&cmd, &nul, 1);
    return (char *)cmd.data;
}
#else
static const char *posix_signal_name(int sig) {
    switch (sig) {
        case SIGHUP: return "SIGHUP";
        case SIGINT: return "SIGINT";
        case SIGQUIT: return "SIGQUIT";
        case SIGKILL: return "SIGKILL";
        case SIGTERM: return "SIGTERM";
        case SIGABRT: return "SIGABRT";
        case SIGSEGV: return "SIGSEGV";
        case SIGPIPE: return "SIGPIPE";
        default: return "SIGTERM";
    }
}

static uint64_t monotonic_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static int parse_signal_num(const char *sig) {
    if (!sig || sig[0] == '\0') return SIGTERM;
    if (strcmp(sig, "SIGKILL") == 0) return SIGKILL;
    if (strcmp(sig, "SIGINT") == 0) return SIGINT;
    if (strcmp(sig, "SIGHUP") == 0) return SIGHUP;
    if (strcmp(sig, "SIGQUIT") == 0) return SIGQUIT;
    if (strcmp(sig, "SIGABRT") == 0) return SIGABRT;
    return SIGTERM;
}
#endif

// ==================== Synchronous Spawn Core ====================

JSCpResult *js_cp_spawn_sync(
    const char *command,
    const JSArray *args,
    const char *cwd,
    const JSBuffer *input,
    uint8_t use_shell,
    double timeout_ms_d
) {
    JSCpResult *res = (JSCpResult *)js_alloc((int64_t)sizeof(JSCpResult));
    res->pid = 0.0;
    res->stdout_buf = js_buffer_alloc(0, 0);
    res->stderr_buf = js_buffer_alloc(0, 0);
    res->status = -1.0;
    res->signal_name = NULL;
    res->error = NULL;

    if (!command || command[0] == '\0') {
        res->error = js_error_new_named("Error", "spawnSync ENOENT: empty command");
        return res;
    }

#ifdef _WIN32
    SECURITY_ATTRIBUTES sa;
    memset(&sa, 0, sizeof(sa));
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE stdin_r = NULL, stdin_w = NULL;
    HANDLE stdout_r = NULL, stdout_w = NULL;
    HANDLE stderr_r = NULL, stderr_w = NULL;

    if (!CreatePipe(&stdin_r, &stdin_w, &sa, 0) ||
        !CreatePipe(&stdout_r, &stdout_w, &sa, 0) ||
        !CreatePipe(&stderr_r, &stderr_w, &sa, 0)) {
        if (stdin_r) CloseHandle(stdin_r);
        if (stdin_w) CloseHandle(stdin_w);
        if (stdout_r) CloseHandle(stdout_r);
        if (stdout_w) CloseHandle(stdout_w);
        if (stderr_r) CloseHandle(stderr_r);
        if (stderr_w) CloseHandle(stderr_w);
        res->error = js_error_new("Failed to create pipes");
        return res;
    }

    SetHandleInformation(stdin_w, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(stdout_r, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(stderr_r, HANDLE_FLAG_INHERIT, 0);

    char *cmdline = win_build_cmdline(command, args, use_shell);
    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = stdin_r;
    si.hStdOutput = stdout_w;
    si.hStdError = stderr_w;

    const char *work_dir = (cwd && cwd[0] != '\0') ? cwd : NULL;
    BOOL ok = CreateProcessA(NULL, cmdline, NULL, NULL, TRUE, 0, NULL, work_dir, &si, &pi);
    DWORD create_err = ok ? 0 : GetLastError();
    free(cmdline);

    CloseHandle(stdin_r);
    CloseHandle(stdout_w);
    CloseHandle(stderr_w);

    if (!ok) {
        CloseHandle(stdin_w);
        CloseHandle(stdout_r);
        CloseHandle(stderr_r);
        char msg[256];
        if (create_err == ERROR_FILE_NOT_FOUND || create_err == ERROR_PATH_NOT_FOUND) {
            snprintf(msg, sizeof(msg), "spawnSync %s ENOENT", command);
        } else {
            snprintf(msg, sizeof(msg), "spawnSync %s failed (error %lu)", command, (unsigned long)create_err);
        }
        res->error = js_error_new(msg);
        return res;
    }

    res->pid = (double)pi.dwProcessId;
    CloseHandle(pi.hThread);

    // Start reader threads for stdout & stderr, and writer thread for stdin if needed
    WinPipeReaderCtx out_ctx = { stdout_r, { NULL, 0, 0 } };
    WinPipeReaderCtx err_ctx = { stderr_r, { NULL, 0, 0 } };
    HANDLE hOutThread = CreateThread(NULL, 0, win_pipe_reader_thread, &out_ctx, 0, NULL);
    HANDLE hErrThread = CreateThread(NULL, 0, win_pipe_reader_thread, &err_ctx, 0, NULL);

    HANDLE hInThread = NULL;
    WinPipeWriterCtx in_ctx = { stdin_w, NULL, 0 };
    if (input && input->length > 0) {
        in_ctx.data = input->data;
        in_ctx.len = (size_t)input->length;
        hInThread = CreateThread(NULL, 0, win_pipe_writer_thread, &in_ctx, 0, NULL);
    } else {
        CloseHandle(stdin_w);
    }

    DWORD wait_ms = (timeout_ms_d > 0.0) ? (DWORD)timeout_ms_d : INFINITE;
    DWORD wres = WaitForSingleObject(pi.hProcess, wait_ms);
    bool timed_out = false;
    if (wres == WAIT_TIMEOUT) {
        timed_out = true;
        TerminateProcess(pi.hProcess, 1);
        WaitForSingleObject(pi.hProcess, 5000);
    }

    DWORD exit_code = 0;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    CloseHandle(pi.hProcess);

    if (hInThread) { WaitForSingleObject(hInThread, INFINITE); CloseHandle(hInThread); }
    if (hOutThread) { WaitForSingleObject(hOutThread, INFINITE); CloseHandle(hOutThread); }
    if (hErrThread) { WaitForSingleObject(hErrThread, INFINITE); CloseHandle(hErrThread); }

    res->stdout_buf = dynbuf_to_jsbuffer(&out_ctx.buf);
    res->stderr_buf = dynbuf_to_jsbuffer(&err_ctx.buf);
    if (timed_out) {
        res->status = -1.0;
        res->signal_name = "SIGTERM";
        res->error = js_error_new("spawnSync ETIMEDOUT");
    } else {
        res->status = (double)exit_code;
    }
    return res;
#else
    int in_pipe[2], out_pipe[2], err_pipe[2], exec_pipe[2];
    if (pipe(in_pipe) != 0 || pipe(out_pipe) != 0 || pipe(err_pipe) != 0 || pipe(exec_pipe) != 0) {
        res->error = js_error_new("Failed to create pipes");
        return res;
    }
    fcntl(exec_pipe[1], F_SETFD, FD_CLOEXEC);

    pid_t pid = fork();
    if (pid < 0) {
        close(in_pipe[0]); close(in_pipe[1]);
        close(out_pipe[0]); close(out_pipe[1]);
        close(err_pipe[0]); close(err_pipe[1]);
        close(exec_pipe[0]); close(exec_pipe[1]);
        res->error = js_error_new("fork() failed");
        return res;
    }

    if (pid == 0) {
        dup2(in_pipe[0], STDIN_FILENO);
        dup2(out_pipe[1], STDOUT_FILENO);
        dup2(err_pipe[1], STDERR_FILENO);
        close(in_pipe[0]); close(in_pipe[1]);
        close(out_pipe[0]); close(out_pipe[1]);
        close(err_pipe[0]); close(err_pipe[1]);
        close(exec_pipe[0]);

        if (cwd && cwd[0] != '\0') {
            if (chdir(cwd) != 0) {
                int e = errno;
                (void)write(exec_pipe[1], &e, sizeof(e));
                _exit(127);
            }
        }

        if (use_shell) {
            DynBuf full;
            dynbuf_init(&full);
            dynbuf_append(&full, (const uint8_t *)command, strlen(command));
            if (args && args->length > 0) {
                char **items = (char **)args->data;
                for (int64_t i = 0; i < args->length; i++) {
                    uint8_t sp = ' ';
                    dynbuf_append(&full, &sp, 1);
                    dynbuf_append(&full, (const uint8_t *)items[i], strlen(items[i]));
                }
            }
            uint8_t nul = '\0';
            dynbuf_append(&full, &nul, 1);
            char *argv[4];
            argv[0] = (char *)"/bin/sh";
            argv[1] = (char *)"-c";
            argv[2] = (char *)full.data;
            argv[3] = NULL;
            execv("/bin/sh", argv);
        } else {
            int64_t argc = args ? args->length : 0;
            char **argv = (char **)malloc((size_t)(argc + 2) * sizeof(char *));
            argv[0] = (char *)command;
            if (args) {
                char **items = (char **)args->data;
                for (int64_t i = 0; i < argc; i++) argv[i + 1] = items[i];
            }
            argv[argc + 1] = NULL;
            execvp(command, argv);
        }
        int e = errno;
        (void)write(exec_pipe[1], &e, sizeof(e));
        _exit(127);
    }

    // Parent
    close(in_pipe[0]);
    close(out_pipe[1]);
    close(err_pipe[1]);
    close(exec_pipe[1]);

    res->pid = (double)pid;

    int child_errno = 0;
    ssize_t en = read(exec_pipe[0], &child_errno, sizeof(child_errno));
    close(exec_pipe[0]);

    if (en == (ssize_t)sizeof(child_errno) && child_errno != 0) {
        close(in_pipe[1]);
        close(out_pipe[0]);
        close(err_pipe[0]);
        int st = 0;
        waitpid(pid, &st, 0);
        char msg[256];
        snprintf(msg, sizeof(msg), "spawnSync %s %s", command, child_errno == ENOENT ? "ENOENT" : strerror(child_errno));
        res->error = js_error_new(msg);
        return res;
    }

    int in_fd = in_pipe[1];
    size_t in_off = 0;
    size_t in_len = (input && input->length > 0) ? (size_t)input->length : 0;
    if (in_len == 0) {
        close(in_fd);
        in_fd = -1;
    } else {
        fcntl(in_fd, F_SETFL, fcntl(in_fd, F_GETFL, 0) | O_NONBLOCK);
    }

    int out_fd = out_pipe[0];
    int err_fd = err_pipe[0];
    fcntl(out_fd, F_SETFL, fcntl(out_fd, F_GETFL, 0) | O_NONBLOCK);
    fcntl(err_fd, F_SETFL, fcntl(err_fd, F_GETFL, 0) | O_NONBLOCK);

    DynBuf out_buf, err_buf;
    dynbuf_init(&out_buf);
    dynbuf_init(&err_buf);

    uint64_t deadline = (timeout_ms_d > 0.0) ? (monotonic_ms() + (uint64_t)timeout_ms_d) : 0;
    bool timed_out = false;

    while (in_fd >= 0 || out_fd >= 0 || err_fd >= 0) {
        struct pollfd pfds[3];
        int nfds = 0;
        int idx_in = -1, idx_out = -1, idx_err = -1;
        if (in_fd >= 0) { idx_in = nfds; pfds[nfds].fd = in_fd; pfds[nfds].events = POLLOUT; nfds++; }
        if (out_fd >= 0) { idx_out = nfds; pfds[nfds].fd = out_fd; pfds[nfds].events = POLLIN; nfds++; }
        if (err_fd >= 0) { idx_err = nfds; pfds[nfds].fd = err_fd; pfds[nfds].events = POLLIN; nfds++; }

        int poll_timeout = -1;
        if (deadline > 0) {
            uint64_t now = monotonic_ms();
            if (now >= deadline) {
                timed_out = true;
                kill(pid, SIGTERM);
                break;
            }
            poll_timeout = (int)(deadline - now);
        }

        int pr = poll(pfds, (nfds_t)nfds, poll_timeout);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0 && deadline > 0) {
            timed_out = true;
            kill(pid, SIGTERM);
            break;
        }

        if (idx_in >= 0 && (pfds[idx_in].revents & (POLLOUT | POLLERR | POLLHUP))) {
            ssize_t w = write(in_fd, input->data + in_off, in_len - in_off);
            if (w > 0) {
                in_off += (size_t)w;
                if (in_off >= in_len) { close(in_fd); in_fd = -1; }
            } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                /* retry */
            } else {
                close(in_fd); in_fd = -1;
            }
        }
        if (idx_out >= 0 && (pfds[idx_out].revents & (POLLIN | POLLHUP | POLLERR))) {
            uint8_t tmp[4096];
            ssize_t n = read(out_fd, tmp, sizeof(tmp));
            if (n > 0) dynbuf_append(&out_buf, tmp, (size_t)n);
            else if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) {
                close(out_fd); out_fd = -1;
            }
        }
        if (idx_err >= 0 && (pfds[idx_err].revents & (POLLIN | POLLHUP | POLLERR))) {
            uint8_t tmp[4096];
            ssize_t n = read(err_fd, tmp, sizeof(tmp));
            if (n > 0) dynbuf_append(&err_buf, tmp, (size_t)n);
            else if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) {
                close(err_fd); err_fd = -1;
            }
        }
    }

    if (in_fd >= 0) close(in_fd);
    if (out_fd >= 0) close(out_fd);
    if (err_fd >= 0) close(err_fd);

    int wstatus = 0;
    while (waitpid(pid, &wstatus, 0) < 0 && errno == EINTR) {}

    res->stdout_buf = dynbuf_to_jsbuffer(&out_buf);
    res->stderr_buf = dynbuf_to_jsbuffer(&err_buf);

    if (timed_out) {
        res->status = -1.0;
        res->signal_name = "SIGTERM";
        res->error = js_error_new("spawnSync ETIMEDOUT");
    } else if (WIFEXITED(wstatus)) {
        res->status = (double)WEXITSTATUS(wstatus);
    } else if (WIFSIGNALED(wstatus)) {
        res->status = -1.0;
        res->signal_name = posix_signal_name(WTERMSIG(wstatus));
    }
    return res;
#endif
}

double js_cp_res_pid(const JSCpResult *r) { return r ? r->pid : 0.0; }
JSBuffer *js_cp_res_stdout_buf(const JSCpResult *r) { return r ? r->stdout_buf : js_buffer_alloc(0, 0); }
JSBuffer *js_cp_res_stderr_buf(const JSCpResult *r) { return r ? r->stderr_buf : js_buffer_alloc(0, 0); }
char *js_cp_res_stdout_str(const JSCpResult *r, const char *enc) {
    return js_buffer_to_string(r ? r->stdout_buf : NULL, enc && enc[0] ? enc : "utf8");
}
char *js_cp_res_stderr_str(const JSCpResult *r, const char *enc) {
    return js_buffer_to_string(r ? r->stderr_buf : NULL, enc && enc[0] ? enc : "utf8");
}
double js_cp_res_status(const JSCpResult *r) { return r ? r->status : -1.0; }
const char *js_cp_res_signal(const JSCpResult *r) { return r ? r->signal_name : NULL; }
JSError *js_cp_res_error(const JSCpResult *r) { return r ? r->error : NULL; }

JSBuffer *js_cp_exec_sync_buf(
    const char *command,
    const JSArray *args,
    const char *cwd,
    const JSBuffer *input,
    uint8_t use_shell,
    double timeout_ms_d
) {
    JSCpResult *r = js_cp_spawn_sync(command, args, cwd, input, use_shell, timeout_ms_d);
    if (r->error) js_throw(r->error);
    if (r->status != 0.0) {
        char msg[256];
        snprintf(msg, sizeof(msg), "Command failed: %s (exit code %d)", command, (int)r->status);
        js_throw(js_error_new(msg));
    }
    return r->stdout_buf;
}

char *js_cp_exec_sync_str(
    const char *command,
    const JSArray *args,
    const char *cwd,
    const JSBuffer *input,
    uint8_t use_shell,
    double timeout_ms_d,
    const char *enc
) {
    JSBuffer *b = js_cp_exec_sync_buf(command, args, cwd, input, use_shell, timeout_ms_d);
    return js_buffer_to_string(b, enc && enc[0] ? enc : "utf8");
}

// ==================== Asynchronous ChildProcess (spawn / exec / execFile) ====================

struct JSChildProcess {
    double pid;
    double exit_code;
    bool has_exit_code;
    bool killed;
    bool finished;
    const char *signal_name;
    JSError *spawn_error;
    JSEventEmitter *ee;
    JSEventEmitter *stdout_ee;
    JSEventEmitter *stderr_ee;
    // Pending process resources
    const char *command_copy;
    double timeout_ms;
    // Optional exec/execFile callback
    void *exec_cb_fn;
    void *exec_cb_env;
    JSCpExecInvokeFn exec_cb_invoke;
    uint8_t exec_enc_is_buf;
    const char *exec_encoding;
#ifdef _WIN32
    HANDLE hProcess;
    HANDLE hOutThread;
    HANDLE hErrThread;
    WinPipeReaderCtx *out_ctx;
    WinPipeReaderCtx *err_ctx;
#else
    pid_t raw_pid;
    int out_fd;
    int err_fd;
#endif
};

static void cp_invoke_buf(void *fn_ptr, void *env_ptr, const void *payload) {
    typedef void (*Fn)(void *, JSBuffer *);
    ((Fn)fn_ptr)(env_ptr, *(JSBuffer *const *)payload);
}

static void cp_invoke_num(void *fn_ptr, void *env_ptr, const void *payload) {
    typedef void (*Fn)(void *, double);
    ((Fn)fn_ptr)(env_ptr, *(const double *)payload);
}

static void cp_invoke_err(void *fn_ptr, void *env_ptr, const void *payload) {
    typedef void (*Fn)(void *, JSError *);
    ((Fn)fn_ptr)(env_ptr, *(JSError *const *)payload);
}

static void cp_invoke_void(void *fn_ptr, void *env_ptr, const void *payload) {
    (void)payload;
    typedef void (*Fn)(void *);
    ((Fn)fn_ptr)(env_ptr);
}

static void cp_finalize_and_emit(void *raw) {
    JSChildProcess *cp = (JSChildProcess *)raw;
    if (!cp || cp->finished) return;
    cp->finished = true;

    JSBuffer *stdout_buf = js_buffer_alloc(0, 0);
    JSBuffer *stderr_buf = js_buffer_alloc(0, 0);
    JSError *err = cp->spawn_error;

    if (!err) {
#ifdef _WIN32
        DWORD wait_ms = (cp->timeout_ms > 0.0) ? (DWORD)cp->timeout_ms : INFINITE;
        DWORD wres = WaitForSingleObject(cp->hProcess, wait_ms);
        bool timed_out = false;
        if (wres == WAIT_TIMEOUT) {
            timed_out = true;
            TerminateProcess(cp->hProcess, 1);
            WaitForSingleObject(cp->hProcess, 5000);
        }
        DWORD exit_code = 0;
        GetExitCodeProcess(cp->hProcess, &exit_code);
        CloseHandle(cp->hProcess);
        cp->hProcess = NULL;

        if (cp->hOutThread) { WaitForSingleObject(cp->hOutThread, INFINITE); CloseHandle(cp->hOutThread); cp->hOutThread = NULL; }
        if (cp->hErrThread) { WaitForSingleObject(cp->hErrThread, INFINITE); CloseHandle(cp->hErrThread); cp->hErrThread = NULL; }
        if (cp->out_ctx) { stdout_buf = dynbuf_to_jsbuffer(&cp->out_ctx->buf); free(cp->out_ctx); cp->out_ctx = NULL; }
        if (cp->err_ctx) { stderr_buf = dynbuf_to_jsbuffer(&cp->err_ctx->buf); free(cp->err_ctx); cp->err_ctx = NULL; }

        if (timed_out) {
            cp->exit_code = -1.0;
            cp->signal_name = "SIGTERM";
            err = js_error_new("Command timed out");
        } else {
            cp->exit_code = (double)exit_code;
            cp->has_exit_code = true;
        }
#else
        DynBuf out_b, err_b;
        dynbuf_init(&out_b);
        dynbuf_init(&err_b);
        int out_fd = cp->out_fd;
        int err_fd = cp->err_fd;
        cp->out_fd = -1;
        cp->err_fd = -1;
        if (out_fd >= 0) fcntl(out_fd, F_SETFL, fcntl(out_fd, F_GETFL, 0) | O_NONBLOCK);
        if (err_fd >= 0) fcntl(err_fd, F_SETFL, fcntl(err_fd, F_GETFL, 0) | O_NONBLOCK);

        uint64_t deadline = (cp->timeout_ms > 0.0) ? (monotonic_ms() + (uint64_t)cp->timeout_ms) : 0;
        bool timed_out = false;
        while (out_fd >= 0 || err_fd >= 0) {
            struct pollfd pfds[2];
            int nfds = 0, io = -1, ie = -1;
            if (out_fd >= 0) { io = nfds; pfds[nfds].fd = out_fd; pfds[nfds].events = POLLIN; nfds++; }
            if (err_fd >= 0) { ie = nfds; pfds[nfds].fd = err_fd; pfds[nfds].events = POLLIN; nfds++; }
            int pt = -1;
            if (deadline > 0) {
                uint64_t now = monotonic_ms();
                if (now >= deadline) { timed_out = true; kill(cp->raw_pid, SIGTERM); break; }
                pt = (int)(deadline - now);
            }
            int pr = poll(pfds, (nfds_t)nfds, pt);
            if (pr < 0) { if (errno == EINTR) continue; break; }
            if (pr == 0 && deadline > 0) { timed_out = true; kill(cp->raw_pid, SIGTERM); break; }
            if (io >= 0 && (pfds[io].revents & (POLLIN | POLLHUP | POLLERR))) {
                uint8_t tmp[4096];
                ssize_t n = read(out_fd, tmp, sizeof(tmp));
                if (n > 0) dynbuf_append(&out_b, tmp, (size_t)n);
                else if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) { close(out_fd); out_fd = -1; }
            }
            if (ie >= 0 && (pfds[ie].revents & (POLLIN | POLLHUP | POLLERR))) {
                uint8_t tmp[4096];
                ssize_t n = read(err_fd, tmp, sizeof(tmp));
                if (n > 0) dynbuf_append(&err_b, tmp, (size_t)n);
                else if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) { close(err_fd); err_fd = -1; }
            }
        }
        if (out_fd >= 0) close(out_fd);
        if (err_fd >= 0) close(err_fd);

        int wstatus = 0;
        while (waitpid(cp->raw_pid, &wstatus, 0) < 0 && errno == EINTR) {}
        stdout_buf = dynbuf_to_jsbuffer(&out_b);
        stderr_buf = dynbuf_to_jsbuffer(&err_b);
        if (timed_out) {
            cp->exit_code = -1.0;
            cp->signal_name = "SIGTERM";
            err = js_error_new("Command timed out");
        } else if (WIFEXITED(wstatus)) {
            cp->exit_code = (double)WEXITSTATUS(wstatus);
            cp->has_exit_code = true;
        } else if (WIFSIGNALED(wstatus)) {
            cp->exit_code = -1.0;
            cp->signal_name = posix_signal_name(WTERMSIG(wstatus));
        }
#endif
    }

    if (cp->exec_cb_invoke && cp->exec_cb_fn) {
        JSError *cb_err = err;
        if (!cb_err && cp->exit_code != 0.0) {
            char msg[256];
            snprintf(msg, sizeof(msg), "Command failed: %s (exit code %d)", cp->command_copy ? cp->command_copy : "", (int)cp->exit_code);
            cb_err = js_error_new(msg);
        }
        void *out_arg = cp->exec_enc_is_buf
            ? (void *)stdout_buf
            : (void *)js_buffer_to_string(stdout_buf, cp->exec_encoding && cp->exec_encoding[0] ? cp->exec_encoding : "utf8");
        void *err_arg = cp->exec_enc_is_buf
            ? (void *)stderr_buf
            : (void *)js_buffer_to_string(stderr_buf, cp->exec_encoding && cp->exec_encoding[0] ? cp->exec_encoding : "utf8");
        cp->exec_cb_invoke(cp->exec_cb_fn, cp->exec_cb_env, cb_err, out_arg, err_arg);
    }

    if (err) {
        js_ee_emit(cp->ee, "error", &err, (int64_t)sizeof(JSError *), cp_invoke_err);
    } else {
        js_ee_emit(cp->ee, "spawn", NULL, 0, cp_invoke_void);
    }

    if (stdout_buf->length > 0) {
        js_ee_emit(cp->stdout_ee, "data", &stdout_buf, (int64_t)sizeof(JSBuffer *), cp_invoke_buf);
    }
    if (stderr_buf->length > 0) {
        js_ee_emit(cp->stderr_ee, "data", &stderr_buf, (int64_t)sizeof(JSBuffer *), cp_invoke_buf);
    }
    js_ee_emit(cp->stdout_ee, "end", NULL, 0, cp_invoke_void);
    js_ee_emit(cp->stderr_ee, "end", NULL, 0, cp_invoke_void);

    double code = cp->exit_code;
    js_ee_emit(cp->ee, "exit", &code, (int64_t)sizeof(double), cp_invoke_num);
    js_ee_emit(cp->ee, "close", &code, (int64_t)sizeof(double), cp_invoke_num);
}

static JSChildProcess *cp_spawn_start(
    const char *command,
    const JSArray *args,
    const char *cwd,
    uint8_t use_shell,
    double timeout_ms
) {
    JSChildProcess *cp = (JSChildProcess *)js_alloc((int64_t)sizeof(JSChildProcess));
    memset(cp, 0, sizeof(*cp));
    cp->exit_code = -1.0;
    cp->ee = js_ee_new();
    cp->stdout_ee = js_ee_new();
    cp->stderr_ee = js_ee_new();
    cp->command_copy = command ? js_str_dup_len(command, strlen(command)) : "";
    cp->timeout_ms = timeout_ms;
#ifndef _WIN32
    cp->out_fd = -1;
    cp->err_fd = -1;
#endif

    if (!command || command[0] == '\0') {
        cp->spawn_error = js_error_new("spawn ENOENT: empty command");
        js_set_timeout(cp_finalize_and_emit, cp, 0.0);
        return cp;
    }

#ifdef _WIN32
    SECURITY_ATTRIBUTES sa;
    memset(&sa, 0, sizeof(sa));
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE stdin_r = NULL, stdin_w = NULL;
    HANDLE stdout_r = NULL, stdout_w = NULL;
    HANDLE stderr_r = NULL, stderr_w = NULL;
    if (!CreatePipe(&stdin_r, &stdin_w, &sa, 0) ||
        !CreatePipe(&stdout_r, &stdout_w, &sa, 0) ||
        !CreatePipe(&stderr_r, &stderr_w, &sa, 0)) {
        cp->spawn_error = js_error_new("Failed to create pipes");
        js_set_timeout(cp_finalize_and_emit, cp, 0.0);
        return cp;
    }
    SetHandleInformation(stdin_w, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(stdout_r, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(stderr_r, HANDLE_FLAG_INHERIT, 0);

    char *cmdline = win_build_cmdline(command, args, use_shell);
    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = stdin_r;
    si.hStdOutput = stdout_w;
    si.hStdError = stderr_w;

    const char *work_dir = (cwd && cwd[0] != '\0') ? cwd : NULL;
    BOOL ok = CreateProcessA(NULL, cmdline, NULL, NULL, TRUE, 0, NULL, work_dir, &si, &pi);
    DWORD create_err = ok ? 0 : GetLastError();
    free(cmdline);

    CloseHandle(stdin_r);
    CloseHandle(stdin_w);
    CloseHandle(stdout_w);
    CloseHandle(stderr_w);

    if (!ok) {
        CloseHandle(stdout_r);
        CloseHandle(stderr_r);
        char msg[256];
        snprintf(msg, sizeof(msg), "spawn %s %s", command, (create_err == ERROR_FILE_NOT_FOUND || create_err == ERROR_PATH_NOT_FOUND) ? "ENOENT" : "failed");
        cp->spawn_error = js_error_new(msg);
        js_set_timeout(cp_finalize_and_emit, cp, 0.0);
        return cp;
    }

    cp->pid = (double)pi.dwProcessId;
    cp->hProcess = pi.hProcess;
    CloseHandle(pi.hThread);

    cp->out_ctx = (WinPipeReaderCtx *)js_xmalloc(sizeof(WinPipeReaderCtx));
    cp->out_ctx->hPipe = stdout_r;
    dynbuf_init(&cp->out_ctx->buf);
    cp->err_ctx = (WinPipeReaderCtx *)js_xmalloc(sizeof(WinPipeReaderCtx));
    cp->err_ctx->hPipe = stderr_r;
    dynbuf_init(&cp->err_ctx->buf);

    cp->hOutThread = CreateThread(NULL, 0, win_pipe_reader_thread, cp->out_ctx, 0, NULL);
    cp->hErrThread = CreateThread(NULL, 0, win_pipe_reader_thread, cp->err_ctx, 0, NULL);
#else
    int out_pipe[2], err_pipe[2], exec_pipe[2];
    if (pipe(out_pipe) != 0 || pipe(err_pipe) != 0 || pipe(exec_pipe) != 0) {
        cp->spawn_error = js_error_new("Failed to create pipes");
        js_set_timeout(cp_finalize_and_emit, cp, 0.0);
        return cp;
    }
    fcntl(exec_pipe[1], F_SETFD, FD_CLOEXEC);

    pid_t pid = fork();
    if (pid < 0) {
        close(out_pipe[0]); close(out_pipe[1]);
        close(err_pipe[0]); close(err_pipe[1]);
        close(exec_pipe[0]); close(exec_pipe[1]);
        cp->spawn_error = js_error_new("fork() failed");
        js_set_timeout(cp_finalize_and_emit, cp, 0.0);
        return cp;
    }
    if (pid == 0) {
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) { dup2(devnull, STDIN_FILENO); close(devnull); }
        dup2(out_pipe[1], STDOUT_FILENO);
        dup2(err_pipe[1], STDERR_FILENO);
        close(out_pipe[0]); close(out_pipe[1]);
        close(err_pipe[0]); close(err_pipe[1]);
        close(exec_pipe[0]);

        if (cwd && cwd[0] != '\0') {
            if (chdir(cwd) != 0) {
                int e = errno;
                (void)write(exec_pipe[1], &e, sizeof(e));
                _exit(127);
            }
        }
        if (use_shell) {
            DynBuf full;
            dynbuf_init(&full);
            dynbuf_append(&full, (const uint8_t *)command, strlen(command));
            if (args && args->length > 0) {
                char **items = (char **)args->data;
                for (int64_t i = 0; i < args->length; i++) {
                    uint8_t sp = ' ';
                    dynbuf_append(&full, &sp, 1);
                    dynbuf_append(&full, (const uint8_t *)items[i], strlen(items[i]));
                }
            }
            uint8_t nul = '\0';
            dynbuf_append(&full, &nul, 1);
            char *argv[4] = { (char *)"/bin/sh", (char *)"-c", (char *)full.data, NULL };
            execv("/bin/sh", argv);
        } else {
            int64_t argc = args ? args->length : 0;
            char **argv = (char **)malloc((size_t)(argc + 2) * sizeof(char *));
            argv[0] = (char *)command;
            if (args) {
                char **items = (char **)args->data;
                for (int64_t i = 0; i < argc; i++) argv[i + 1] = items[i];
            }
            argv[argc + 1] = NULL;
            execvp(command, argv);
        }
        int e = errno;
        (void)write(exec_pipe[1], &e, sizeof(e));
        _exit(127);
    }

    close(out_pipe[1]);
    close(err_pipe[1]);
    close(exec_pipe[1]);
    cp->pid = (double)pid;
    cp->raw_pid = pid;

    int child_errno = 0;
    ssize_t en = read(exec_pipe[0], &child_errno, sizeof(child_errno));
    close(exec_pipe[0]);
    if (en == (ssize_t)sizeof(child_errno) && child_errno != 0) {
        close(out_pipe[0]);
        close(err_pipe[0]);
        int st = 0;
        waitpid(pid, &st, 0);
        char msg[256];
        snprintf(msg, sizeof(msg), "spawn %s %s", command, child_errno == ENOENT ? "ENOENT" : strerror(child_errno));
        cp->spawn_error = js_error_new(msg);
        js_set_timeout(cp_finalize_and_emit, cp, 0.0);
        return cp;
    }
    cp->out_fd = out_pipe[0];
    cp->err_fd = err_pipe[0];
#endif

    js_set_timeout(cp_finalize_and_emit, cp, 0.0);
    return cp;
}

JSChildProcess *js_cp_spawn(
    const char *command,
    const JSArray *args,
    const char *cwd,
    uint8_t use_shell,
    double timeout_ms
) {
    return cp_spawn_start(command, args, cwd, use_shell, timeout_ms);
}

JSChildProcess *js_cp_exec_async(
    const char *command,
    const JSArray *args,
    const char *cwd,
    uint8_t use_shell,
    double timeout_ms,
    uint8_t enc_is_buf,
    const char *encoding,
    void *cb_fn,
    void *cb_env,
    JSCpExecInvokeFn cb_invoke
) {
    JSChildProcess *cp = cp_spawn_start(command, args, cwd, use_shell, timeout_ms);
    cp->exec_cb_fn = cb_fn;
    cp->exec_cb_env = cb_env;
    cp->exec_cb_invoke = cb_invoke;
    cp->exec_enc_is_buf = enc_is_buf;
    cp->exec_encoding = encoding ? js_str_dup_len(encoding, strlen(encoding)) : "utf8";
    return cp;
}

double js_cp_pid(const JSChildProcess *cp) { return cp ? cp->pid : 0.0; }
double js_cp_exit_code(const JSChildProcess *cp) { return cp ? cp->exit_code : -1.0; }
bool js_cp_killed(const JSChildProcess *cp) { return cp ? cp->killed : false; }
JSEventEmitter *js_cp_ee(JSChildProcess *cp) { return cp ? cp->ee : NULL; }
JSEventEmitter *js_cp_stdout(JSChildProcess *cp) { return cp ? cp->stdout_ee : NULL; }
JSEventEmitter *js_cp_stderr(JSChildProcess *cp) { return cp ? cp->stderr_ee : NULL; }

bool js_cp_kill(JSChildProcess *cp, const char *signal_name) {
    if (!cp || cp->finished || cp->killed) return false;
#ifdef _WIN32
    (void)signal_name;
    if (cp->hProcess) {
        BOOL ok = TerminateProcess(cp->hProcess, 1);
        if (ok) cp->killed = true;
        return ok != 0;
    }
    return false;
#else
    if (cp->raw_pid > 0) {
        int sig = parse_signal_num(signal_name);
        if (kill(cp->raw_pid, sig) == 0) {
            cp->killed = true;
            return true;
        }
    }
    return false;
#endif
}
