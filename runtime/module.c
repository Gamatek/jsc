#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE
#endif

#include "runtime.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef _WIN32
#include <direct.h>
#define MOD_STAT _stat64
#define MOD_GETCWD(b, s) _getcwd(b, (int)(s))
#else
#include <unistd.h>
#define MOD_STAT struct stat
#define MOD_GETCWD(b, s) getcwd(b, s)
#endif

static const char *const NODE_BUILTIN_MODULES[] = {
    "_http_agent",
    "_http_client",
    "_http_common",
    "_http_incoming",
    "_http_outgoing",
    "_http_server",
    "_stream_duplex",
    "_stream_passthrough",
    "_stream_readable",
    "_stream_transform",
    "_stream_wrap",
    "_stream_writable",
    "_tls_common",
    "_tls_wrap",
    "assert",
    "assert/strict",
    "async_hooks",
    "buffer",
    "child_process",
    "cluster",
    "console",
    "constants",
    "crypto",
    "dgram",
    "diagnostics_channel",
    "dns",
    "dns/promises",
    "domain",
    "events",
    "fs",
    "fs/promises",
    "http",
    "http2",
    "https",
    "inspector",
    "inspector/promises",
    "module",
    "net",
    "os",
    "path",
    "path/posix",
    "path/win32",
    "perf_hooks",
    "process",
    "punycode",
    "querystring",
    "readline",
    "readline/promises",
    "repl",
    "stream",
    "stream/consumers",
    "stream/promises",
    "stream/web",
    "string_decoder",
    "sys",
    "timers",
    "timers/promises",
    "tls",
    "trace_events",
    "tty",
    "url",
    "util",
    "util/types",
    "v8",
    "vm",
    "wasi",
    "worker_threads",
    "zlib",
    "node:sea",
    "node:sqlite",
    "node:test",
    "node:test/reporters",
};

static const size_t NODE_BUILTIN_COUNT =
    sizeof(NODE_BUILTIN_MODULES) / sizeof(NODE_BUILTIN_MODULES[0]);

JSArray *js_module_builtin_modules(void) {
    JSArray *arr = js_array_new_sized((int64_t)sizeof(char *), (int64_t)NODE_BUILTIN_COUNT);
    char **items = (char **)arr->data;
    for (size_t i = 0; i < NODE_BUILTIN_COUNT; i++) {
        items[i] = js_str_dup_len(NODE_BUILTIN_MODULES[i], strlen(NODE_BUILTIN_MODULES[i]));
    }
    return arr;
}

bool js_module_is_builtin(const char *name) {
    if (!name || name[0] == '\0') return false;
    bool has_prefix = strncmp(name, "node:", 5) == 0;
    const char *bare = has_prefix ? name + 5 : name;
    for (size_t i = 0; i < NODE_BUILTIN_COUNT; i++) {
        const char *entry = NODE_BUILTIN_MODULES[i];
        if (strcmp(entry, name) == 0) return true;
        if (has_prefix && strncmp(entry, "node:", 5) != 0 && strcmp(entry, bare) == 0) {
            return true;
        }
    }
    return false;
}

JSArray *js_module_global_paths(void) {
    JSArray *arr = js_array_new((int64_t)sizeof(char *), 4);
    const char *env = getenv("NODE_PATH");
    if (!env || env[0] == '\0') return arr;
#ifdef _WIN32
    char delim = ';';
#else
    char delim = ':';
#endif
    const char *p = env;
    while (*p) {
        const char *sep = strchr(p, delim);
        size_t len = sep ? (size_t)(sep - p) : strlen(p);
        if (len > 0) {
            char **slot = (char **)js_array_push_slot(arr);
            *slot = js_str_dup_len(p, len);
        }
        if (!sep) break;
        p = sep + 1;
    }
    return arr;
}

static bool mod_is_file(const char *p) {
    struct MOD_STAT st;
    if (MOD_STAT(p, &st) != 0) return false;
#ifdef _WIN32
    return (st.st_mode & _S_IFREG) != 0;
#else
    return S_ISREG(st.st_mode);
#endif
}

static bool mod_is_dir(const char *p) {
    struct MOD_STAT st;
    if (MOD_STAT(p, &st) != 0) return false;
#ifdef _WIN32
    return (st.st_mode & _S_IFDIR) != 0;
#else
    return S_ISDIR(st.st_mode);
#endif
}

char *js_module_find_package_json(const char *specifier, const char *base) {
    if (!specifier || specifier[0] == '\0') return NULL;
    char cwd_buf[4096];
    const char *start_dir = NULL;
    if (base && base[0] != '\0') {
        const char *b = base;
        if (strncmp(b, "file://", 7) == 0) {
            b = js_url_file_url_to_path(b);
        }
        start_dir = mod_is_dir(b) ? b : js_path_dirname(b, -1);
    } else if (MOD_GETCWD(cwd_buf, sizeof(cwd_buf))) {
        start_dir = js_str_dup_len(cwd_buf, strlen(cwd_buf));
    } else {
        start_dir = ".";
    }

    bool is_rel = (specifier[0] == '.' || js_path_is_absolute(specifier, -1));
    if (is_rel) {
        JSArray *parts = js_array_new_sized((int64_t)sizeof(char *), 2);
        ((char **)parts->data)[0] = (char *)start_dir;
        ((char **)parts->data)[1] = (char *)specifier;
        char *resolved = js_path_resolve(parts, -1);
        char *cur = mod_is_dir(resolved) ? resolved : js_path_dirname(resolved, -1);
        while (cur && cur[0] != '\0') {
            JSArray *jp = js_array_new_sized((int64_t)sizeof(char *), 2);
            ((char **)jp->data)[0] = cur;
            ((char **)jp->data)[1] = (char *)"package.json";
            char *cand = js_path_join(jp, -1);
            if (mod_is_file(cand)) return cand;
            char *parent = js_path_dirname(cur, -1);
            if (strcmp(parent, cur) == 0) break;
            cur = parent;
        }
        return NULL;
    }

    // Bare package specifier: walk up node_modules/<pkg>/package.json
    const char *pkg_end = specifier;
    if (specifier[0] == '@') {
        const char *s1 = strchr(specifier, '/');
        if (!s1) return NULL;
        const char *s2 = strchr(s1 + 1, '/');
        pkg_end = s2 ? s2 : specifier + strlen(specifier);
    } else {
        const char *s1 = strchr(specifier, '/');
        pkg_end = s1 ? s1 : specifier + strlen(specifier);
    }
    char *pkg_name = js_str_dup_len(specifier, (size_t)(pkg_end - specifier));

    char *cur = (char *)start_dir;
    while (cur && cur[0] != '\0') {
        JSArray *jp = js_array_new_sized((int64_t)sizeof(char *), 4);
        ((char **)jp->data)[0] = cur;
        ((char **)jp->data)[1] = (char *)"node_modules";
        ((char **)jp->data)[2] = pkg_name;
        ((char **)jp->data)[3] = (char *)"package.json";
        char *cand = js_path_join(jp, -1);
        if (mod_is_file(cand)) return cand;
        char *parent = js_path_dirname(cur, -1);
        if (strcmp(parent, cur) == 0) break;
        cur = parent;
    }
    return NULL;
}

const char *js_module_get_compile_cache_dir(void) {
    return NULL;
}

void js_module_noop(void) {}
