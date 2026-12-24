#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#endif

#include "runtime.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>

#ifdef _WIN32
#include <direct.h>
#include <io.h>
#include <windows.h>
#define JSC_STAT _stat64
#define JSC_STAT_FN _stat64
#define JSC_MKDIR(p) _mkdir(p)
#define JSC_RMDIR(p) _rmdir(p)
#define JSC_UNLINK(p) _unlink(p)
#define JSC_ACCESS(p, m) _access(p, m)
#define JSC_GETPID() ((unsigned long)GetCurrentProcessId())
#else
#include <dirent.h>
#include <unistd.h>
#define JSC_STAT struct stat
#define JSC_STAT_FN stat
#define JSC_MKDIR(p) mkdir(p, 0777)
#define JSC_RMDIR(p) rmdir(p)
#define JSC_UNLINK(p) unlink(p)
#define JSC_ACCESS(p, m) access(p, m)
#define JSC_GETPID() ((unsigned long)getpid())
#endif

static const char *errno_code_name(int err) {
    switch (err) {
        case ENOENT: return "ENOENT";
        case EACCES: return "EACCES";
        case EEXIST: return "EEXIST";
        case ENOTDIR: return "ENOTDIR";
        case EISDIR: return "EISDIR";
        case ENOTEMPTY: return "ENOTEMPTY";
        case EINVAL: return "EINVAL";
        case EPERM: return "EPERM";
        default: return "EIO";
    }
}

static void fs_throw_errno(const char *op, const char *path, int err) {
    const char *code = errno_code_name(err);
    const char *desc = strerror(err);
    size_t len = strlen(code) + strlen(desc) + strlen(op) + strlen(path) + 16;
    char *msg = (char *)js_alloc((int64_t)len);
    snprintf(msg, len, "%s: %s, %s '%s'", code, desc, op, path);
    js_throw(js_error_new_named("Error", msg));
}

static void fs_throw_errno_pair(const char *op, const char *p1, const char *p2, int err) {
    const char *code = errno_code_name(err);
    const char *desc = strerror(err);
    size_t len = strlen(code) + strlen(desc) + strlen(op) + strlen(p1) + strlen(p2) + 24;
    char *msg = (char *)js_alloc((int64_t)len);
    snprintf(msg, len, "%s: %s, %s '%s' -> '%s'", code, desc, op, p1, p2);
    js_throw(js_error_new_named("Error", msg));
}

static bool fs_is_dir_path(const char *path) {
    struct JSC_STAT st;
    if (JSC_STAT_FN(path, &st) != 0) return false;
#ifdef _WIN32
    return (st.st_mode & _S_IFDIR) != 0;
#else
    return S_ISDIR(st.st_mode);
#endif
}

static char *fs_join_child(const char *dir, const char *name) {
    size_t dlen = strlen(dir);
    size_t nlen = strlen(name);
    bool need_sep = dlen > 0 && dir[dlen - 1] != '/' && dir[dlen - 1] != '\\';
    char *out = (char *)malloc(dlen + (need_sep ? 1 : 0) + nlen + 1);
    if (!out) return NULL;
    memcpy(out, dir, dlen);
    size_t pos = dlen;
    if (need_sep) out[pos++] = '/';
    memcpy(out + pos, name, nlen);
    out[pos + nlen] = '\0';
    return out;
}

bool js_fs_exists_sync(const char *path) {
    if (!path) return false;
    struct JSC_STAT st;
    return JSC_STAT_FN(path, &st) == 0;
}

char *js_fs_read_file_sync(const char *path) {
    if (!path) js_throw(js_error_new_named("TypeError", "The \"path\" argument must be of type string"));
    if (fs_is_dir_path(path)) {
        fs_throw_errno("read", path, EISDIR);
    }
    FILE *fp = fopen(path, "rb");
    if (!fp) {
        fs_throw_errno("open", path, errno);
    }
    size_t cap = 4096;
    size_t len = 0;
    char *buf = (char *)malloc(cap);
    if (!buf) {
        fclose(fp);
        js_throw(js_error_new_named("Error", "Out of memory reading file"));
    }
    for (;;) {
        if (len + 4096 + 1 > cap) {
            cap *= 2;
            char *next = (char *)realloc(buf, cap);
            if (!next) {
                free(buf);
                fclose(fp);
                js_throw(js_error_new_named("Error", "Out of memory reading file"));
            }
            buf = next;
        }
        size_t n = fread(buf + len, 1, 4096, fp);
        len += n;
        if (n < 4096) {
            if (ferror(fp)) {
                int err = errno;
                free(buf);
                fclose(fp);
                fs_throw_errno("read", path, err ? err : EIO);
            }
            break;
        }
    }
    fclose(fp);
    char *out = js_str_dup_len(buf, len);
    free(buf);
    return out;
}

void js_fs_write_file_sync(const char *path, const char *data, uint8_t append) {
    if (!path) js_throw(js_error_new_named("TypeError", "The \"path\" argument must be of type string"));
    if (!data) data = "";
    FILE *fp = fopen(path, append ? "ab" : "wb");
    if (!fp) {
        fs_throw_errno("open", path, errno);
    }
    size_t len = strlen(data);
    if (len > 0 && fwrite(data, 1, len, fp) != len) {
        int err = errno;
        fclose(fp);
        fs_throw_errno("write", path, err ? err : EIO);
    }
    if (fclose(fp) != 0) {
        fs_throw_errno("close", path, errno);
    }
}

void js_fs_unlink_sync(const char *path) {
    if (JSC_UNLINK(path) != 0) {
        fs_throw_errno("unlink", path, errno);
    }
}

void js_fs_rename_sync(const char *old_path, const char *new_path) {
    if (rename(old_path, new_path) != 0) {
        fs_throw_errno_pair("rename", old_path, new_path, errno);
    }
}

void js_fs_copy_file_sync(const char *src, const char *dest, int32_t mode) {
    // COPYFILE_EXCL = 1
    if ((mode & 1) != 0 && js_fs_exists_sync(dest)) {
        fs_throw_errno_pair("copyfile", src, dest, EEXIST);
    }
    FILE *in = fopen(src, "rb");
    if (!in) {
        fs_throw_errno_pair("copyfile", src, dest, errno);
    }
    FILE *out = fopen(dest, "wb");
    if (!out) {
        int err = errno;
        fclose(in);
        fs_throw_errno_pair("copyfile", src, dest, err);
    }
    char buf[65536];
    for (;;) {
        size_t n = fread(buf, 1, sizeof(buf), in);
        if (n > 0 && fwrite(buf, 1, n, out) != n) {
            int err = errno;
            fclose(in);
            fclose(out);
            fs_throw_errno_pair("copyfile", src, dest, err ? err : EIO);
        }
        if (n < sizeof(buf)) {
            if (ferror(in)) {
                int err = errno;
                fclose(in);
                fclose(out);
                fs_throw_errno_pair("copyfile", src, dest, err ? err : EIO);
            }
            break;
        }
    }
    fclose(in);
    if (fclose(out) != 0) {
        fs_throw_errno_pair("copyfile", src, dest, errno);
    }
}

void js_fs_mkdir_sync(const char *path, uint8_t recursive) {
    if (!path || path[0] == '\0') {
        fs_throw_errno("mkdir", path ? path : "", ENOENT);
    }
    if (!recursive) {
        if (JSC_MKDIR(path) != 0) {
            fs_throw_errno("mkdir", path, errno);
        }
        return;
    }
    size_t len = strlen(path);
    char *tmp = (char *)malloc(len + 1);
    if (!tmp) js_throw(js_error_new_named("Error", "Out of memory creating directory"));
    memcpy(tmp, path, len + 1);

    size_t start = 0;
#ifdef _WIN32
    if (len >= 2 && tmp[1] == ':') {
        start = (len >= 3 && (tmp[2] == '\\' || tmp[2] == '/')) ? 3 : 2;
    }
#else
    if (tmp[0] == '/') start = 1;
#endif

    for (size_t i = start; i <= len; i++) {
        if (i == len || tmp[i] == '/' || tmp[i] == '\\') {
            if (i == start) continue;
            char saved = tmp[i];
            tmp[i] = '\0';
            if (JSC_MKDIR(tmp) != 0) {
                if (errno != EEXIST || !fs_is_dir_path(tmp)) {
                    int err = errno;
                    free(tmp);
                    fs_throw_errno("mkdir", path, err);
                }
            }
            tmp[i] = saved;
        }
    }
    free(tmp);
}

void js_fs_rmdir_sync(const char *path) {
    if (JSC_RMDIR(path) != 0) {
        fs_throw_errno("rmdir", path, errno);
    }
}

static void fs_rm_recursive(const char *path, uint8_t force) {
    struct JSC_STAT st;
    if (JSC_STAT_FN(path, &st) != 0) {
        if (force && errno == ENOENT) return;
        fs_throw_errno("rm", path, errno);
    }
#ifdef _WIN32
    bool is_dir = (st.st_mode & _S_IFDIR) != 0;
    if (is_dir) {
        size_t plen = strlen(path);
        char *pattern = (char *)malloc(plen + 3);
        snprintf(pattern, plen + 3, "%s\\*", path);
        WIN32_FIND_DATAA fd;
        HANDLE h = FindFirstFileA(pattern, &fd);
        free(pattern);
        if (h != INVALID_HANDLE_VALUE) {
            do {
                if (strcmp(fd.cFileName, ".") == 0 || strcmp(fd.cFileName, "..") == 0) continue;
                char *child = fs_join_child(path, fd.cFileName);
                if (child) {
                    fs_rm_recursive(child, force);
                    free(child);
                }
            } while (FindNextFileA(h, &fd));
            FindClose(h);
        }
        if (JSC_RMDIR(path) != 0 && !(force && errno == ENOENT)) {
            fs_throw_errno("rmdir", path, errno);
        }
        return;
    }
#else
    if (S_ISDIR(st.st_mode)) {
        DIR *dir = opendir(path);
        if (!dir) {
            if (force && errno == ENOENT) return;
            fs_throw_errno("scandir", path, errno);
        }
        struct dirent *ent;
        while ((ent = readdir(dir)) != NULL) {
            if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
            char *child = fs_join_child(path, ent->d_name);
            if (child) {
                fs_rm_recursive(child, force);
                free(child);
            }
        }
        closedir(dir);
        if (JSC_RMDIR(path) != 0 && !(force && errno == ENOENT)) {
            fs_throw_errno("rmdir", path, errno);
        }
        return;
    }
#endif
    if (JSC_UNLINK(path) != 0 && !(force && errno == ENOENT)) {
        fs_throw_errno("unlink", path, errno);
    }
}

void js_fs_rm_sync(const char *path, uint8_t recursive, uint8_t force) {
    if (recursive) {
        fs_rm_recursive(path, force);
        return;
    }
    struct JSC_STAT st;
    if (JSC_STAT_FN(path, &st) != 0) {
        if (force && errno == ENOENT) return;
        fs_throw_errno("rm", path, errno);
    }
#ifdef _WIN32
    if ((st.st_mode & _S_IFDIR) != 0) {
        fs_throw_errno("rm", path, EISDIR);
    }
#else
    if (S_ISDIR(st.st_mode)) {
        fs_throw_errno("rm", path, EISDIR);
    }
#endif
    if (JSC_UNLINK(path) != 0 && !(force && errno == ENOENT)) {
        fs_throw_errno("unlink", path, errno);
    }
}

JSArray *js_fs_readdir_sync(const char *path) {
    JSArray *arr = js_array_new((int64_t)sizeof(char *), 16);
#ifdef _WIN32
    size_t plen = strlen(path);
    char *pattern = (char *)malloc(plen + 3);
    if (!pattern) js_throw(js_error_new_named("Error", "Out of memory reading directory"));
    snprintf(pattern, plen + 3, "%s\\*", path);
    WIN32_FIND_DATAA fd;
    HANDLE h = FindFirstFileA(pattern, &fd);
    free(pattern);
    if (h == INVALID_HANDLE_VALUE) {
        fs_throw_errno("scandir", path, fs_is_dir_path(path) ? EACCES : ENOENT);
    }
    do {
        if (strcmp(fd.cFileName, ".") == 0 || strcmp(fd.cFileName, "..") == 0) continue;
        char **slot = (char **)js_array_push_slot(arr);
        *slot = js_str_dup_len(fd.cFileName, strlen(fd.cFileName));
    } while (FindNextFileA(h, &fd));
    FindClose(h);
#else
    DIR *dir = opendir(path);
    if (!dir) {
        fs_throw_errno("scandir", path, errno);
    }
    struct dirent *ent;
    while ((ent = readdir(dir)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
        char **slot = (char **)js_array_push_slot(arr);
        *slot = js_str_dup_len(ent->d_name, strlen(ent->d_name));
    }
    closedir(dir);
#endif
    return arr;
}

JSFsStat *js_fs_stat_sync(const char *path, uint8_t is_lstat) {
    JSFsStat *out = (JSFsStat *)js_alloc((int64_t)sizeof(JSFsStat));
#ifdef _WIN32
    struct JSC_STAT st;
    if (JSC_STAT_FN(path, &st) != 0) {
        fs_throw_errno(is_lstat ? "lstat" : "stat", path, errno);
    }
    DWORD attrs = GetFileAttributesA(path);
    out->size = (double)st.st_size;
    out->mtime_ms = (double)st.st_mtime * 1000.0;
    out->mode = (double)st.st_mode;
    out->is_symlink = (is_lstat && attrs != INVALID_FILE_ATTRIBUTES &&
                       (attrs & FILE_ATTRIBUTE_REPARSE_POINT) != 0) ? 1 : 0;
    out->is_dir = (!out->is_symlink && (st.st_mode & _S_IFDIR) != 0) ? 1 : 0;
    out->is_file = (!out->is_symlink && (st.st_mode & _S_IFREG) != 0) ? 1 : 0;
#else
    struct stat st;
    int rc = is_lstat ? lstat(path, &st) : stat(path, &st);
    if (rc != 0) {
        fs_throw_errno(is_lstat ? "lstat" : "stat", path, errno);
    }
    out->size = (double)st.st_size;
    out->mtime_ms = (double)st.st_mtime * 1000.0;
    out->mode = (double)st.st_mode;
    out->is_symlink = S_ISLNK(st.st_mode) ? 1 : 0;
    out->is_dir = S_ISDIR(st.st_mode) ? 1 : 0;
    out->is_file = S_ISREG(st.st_mode) ? 1 : 0;
#endif
    return out;
}

bool js_fs_stat_is_file(const JSFsStat *st) {
    return st && st->is_file != 0;
}

bool js_fs_stat_is_dir(const JSFsStat *st) {
    return st && st->is_dir != 0;
}

bool js_fs_stat_is_symlink(const JSFsStat *st) {
    return st && st->is_symlink != 0;
}

char *js_fs_realpath_sync(const char *path) {
#ifdef _WIN32
    if (!js_fs_exists_sync(path)) {
        fs_throw_errno("realpath", path, ENOENT);
    }
    char buf[MAX_PATH * 4];
    if (!_fullpath(buf, path, sizeof(buf))) {
        fs_throw_errno("realpath", path, errno ? errno : EINVAL);
    }
    return js_str_dup_len(buf, strlen(buf));
#else
    char *resolved = realpath(path, NULL);
    if (!resolved) {
        fs_throw_errno("realpath", path, errno);
    }
    char *out = js_str_dup_len(resolved, strlen(resolved));
    free(resolved);
    return out;
#endif
}

void js_fs_access_sync(const char *path, int32_t mode) {
#ifdef _WIN32
    int win_mode = 0;
    if ((mode & 4) != 0) win_mode |= 4; // R_OK
    if ((mode & 2) != 0) win_mode |= 2; // W_OK
    if (JSC_ACCESS(path, win_mode) != 0) {
        fs_throw_errno("access", path, errno);
    }
#else
    int posix_mode = F_OK;
    if ((mode & 4) != 0) posix_mode |= R_OK;
    if ((mode & 2) != 0) posix_mode |= W_OK;
    if ((mode & 1) != 0) posix_mode |= X_OK;
    if (JSC_ACCESS(path, posix_mode) != 0) {
        fs_throw_errno("access", path, errno);
    }
#endif
}

char *js_fs_mkdtemp_sync(const char *prefix) {
    static uint32_t counter = 0;
    static const char alphabet[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    size_t plen = prefix ? strlen(prefix) : 0;
    char *buf = (char *)malloc(plen + 7);
    if (!buf) js_throw(js_error_new_named("Error", "Out of memory creating temp directory"));
    if (plen > 0) memcpy(buf, prefix, plen);

    uint64_t seed = ((uint64_t)time(NULL) << 20) ^ ((uint64_t)JSC_GETPID() << 8) ^ (uint64_t)(++counter);
    for (int attempt = 0; attempt < 128; attempt++) {
        uint64_t x = seed + (uint64_t)attempt * 2654435761u;
        for (int i = 0; i < 6; i++) {
            x = x * 6364136223846793005ULL + 1442695040888963407ULL;
            buf[plen + i] = alphabet[(x >> 32) % 62];
        }
        buf[plen + 6] = '\0';
        if (JSC_MKDIR(buf) == 0) {
            char *out = js_str_dup_len(buf, plen + 6);
            free(buf);
            return out;
        }
        if (errno != EEXIST) {
            int err = errno;
            free(buf);
            fs_throw_errno("mkdtemp", prefix ? prefix : "", err);
        }
    }
    free(buf);
    fs_throw_errno("mkdtemp", prefix ? prefix : "", EEXIST);
    return NULL;
}
