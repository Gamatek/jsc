#include "runtime.h"

#include <ctype.h>
#include <errno.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

char *js_util_strip_vt(const char *str) {
    if (!str) return js_str_dup_len("", 0);
    size_t len = strlen(str);
    char *buf = (char *)malloc(len + 1);
    size_t o = 0;
    for (size_t i = 0; i < len; ) {
        unsigned char c = (unsigned char)str[i];
        if (c == 0x1B && i + 1 < len) {
            unsigned char n = (unsigned char)str[i + 1];
            if (n == '[') {
                // CSI sequence: ESC [ params intermediate final(0x40..0x7E)
                i += 2;
                while (i < len) {
                    unsigned char x = (unsigned char)str[i++];
                    if (x >= 0x40 && x <= 0x7E) break;
                }
                continue;
            }
            if (n == ']') {
                // OSC sequence: ESC ] ... (BEL or ESC \)
                i += 2;
                while (i < len) {
                    if (str[i] == 0x07) { i++; break; }
                    if (str[i] == 0x1B && i + 1 < len && str[i + 1] == '\\') { i += 2; break; }
                    i++;
                }
                continue;
            }
            i += 2;
            continue;
        }
        buf[o++] = (char)c;
        i++;
    }
    buf[o] = '\0';
    char *out = js_str_dup_len(buf, o);
    free(buf);
    return out;
}

static const char *ansi_open(const char *style) {
    if (!style) return "";
    if (strcmp(style, "reset") == 0) return "\x1b[0m";
    if (strcmp(style, "bold") == 0) return "\x1b[1m";
    if (strcmp(style, "dim") == 0) return "\x1b[2m";
    if (strcmp(style, "italic") == 0) return "\x1b[3m";
    if (strcmp(style, "underline") == 0) return "\x1b[4m";
    if (strcmp(style, "black") == 0) return "\x1b[30m";
    if (strcmp(style, "red") == 0) return "\x1b[31m";
    if (strcmp(style, "green") == 0) return "\x1b[32m";
    if (strcmp(style, "yellow") == 0) return "\x1b[33m";
    if (strcmp(style, "blue") == 0) return "\x1b[34m";
    if (strcmp(style, "magenta") == 0) return "\x1b[35m";
    if (strcmp(style, "cyan") == 0) return "\x1b[36m";
    if (strcmp(style, "white") == 0) return "\x1b[37m";
    if (strcmp(style, "gray") == 0 || strcmp(style, "grey") == 0) return "\x1b[90m";
    return "";
}

static const char *ansi_close(const char *style) {
    if (!style) return "";
    if (strcmp(style, "bold") == 0 || strcmp(style, "dim") == 0) return "\x1b[22m";
    if (strcmp(style, "italic") == 0) return "\x1b[23m";
    if (strcmp(style, "underline") == 0) return "\x1b[24m";
    if (ansi_open(style)[0] != '\0') return "\x1b[39m";
    return "";
}

char *js_util_style_text(const char *style, const char *text) {
    const char *t = text ? text : "";
    const char *open = ansi_open(style);
    if (open[0] == '\0') return js_str_dup_len(t, strlen(t));
    void *sb = js_sb_new(strlen(t) + 16);
    js_sb_append(sb, open);
    js_sb_append(sb, t);
    js_sb_append(sb, ansi_close(style));
    return js_sb_finish(sb);
}

char *js_util_format_args(const char *fmt, const JSArray *args) {
    const char *f = fmt ? fmt : "";
    void *sb = js_sb_new(strlen(f) + 32);
    char **items = args ? (char **)args->data : NULL;
    int64_t n = args ? args->length : 0;
    int64_t ai = 0;

    for (size_t i = 0; f[i] != '\0'; i++) {
        if (f[i] == '%' && f[i + 1] != '\0') {
            char spec = f[i + 1];
            if (spec == '%') {
                js_sb_append(sb, "%");
                i++;
                continue;
            }
            if (ai < n && (spec == 's' || spec == 'd' || spec == 'i' || spec == 'f' || spec == 'j' || spec == 'o' || spec == 'O')) {
                js_sb_append(sb, items[ai++]);
                i++;
                continue;
            }
        }
        char ch[2] = { f[i], '\0' };
        js_sb_append(sb, ch);
    }

    while (ai < n) {
        js_sb_append(sb, " ");
        js_sb_append(sb, items[ai++]);
    }
    return js_sb_finish(sb);
}

const char *js_util_sys_err_name(int32_t code) {
    int e = code < 0 ? -code : code;
    switch (e) {
        case ENOENT: return "ENOENT";
        case EACCES: return "EACCES";
        case EEXIST: return "EEXIST";
        case ENOTDIR: return "ENOTDIR";
        case EISDIR: return "EISDIR";
        case ENOTEMPTY: return "ENOTEMPTY";
        case EINVAL: return "EINVAL";
        case EPERM: return "EPERM";
        case EBADF: return "EBADF";
        case EMFILE: return "EMFILE";
        case ENOSPC: return "ENOSPC";
        case EROFS: return "EROFS";
        case EBUSY: return "EBUSY";
        case EPIPE: return "EPIPE";
        case ETIMEDOUT: return "ETIMEDOUT";
        case ECONNREFUSED: return "ECONNREFUSED";
        case ECONNRESET: return "ECONNRESET";
        default: return "UNKNOWN";
    }
}

char *js_util_sys_err_message(int32_t code) {
    int e = code < 0 ? -code : code;
    const char *msg = strerror(e);
    return msg ? js_str_dup_len(msg, strlen(msg)) : js_str_dup_len("Unknown error", 13);
}

JSMap *js_util_parse_env(const char *content) {
    JSMap *m = js_map_new(1, (int64_t)sizeof(char *)); // key_kind=1 (string)
    if (!content) return m;
    const char *p = content;
    while (*p != '\0') {
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
        if (*p == '\0') break;
        if (*p == '#') {
            while (*p != '\0' && *p != '\n') p++;
            continue;
        }
        if (strncmp(p, "export ", 7) == 0 || strncmp(p, "export\t", 7) == 0) {
            p += 7;
            while (*p == ' ' || *p == '\t') p++;
        }
        const char *kstart = p;
        while (*p != '\0' && *p != '=' && *p != '\n' && *p != '\r') p++;
        if (*p != '=') {
            while (*p != '\0' && *p != '\n') p++;
            continue;
        }
        const char *kend = p;
        while (kend > kstart && (kend[-1] == ' ' || kend[-1] == '\t')) kend--;
        char *key = js_str_dup_len(kstart, (size_t)(kend - kstart));
        p++; // skip '='
        while (*p == ' ' || *p == '\t') p++;

        char *val;
        if (*p == '"' || *p == '\'') {
            char q = *p++;
            size_t cap = 64, o = 0;
            char *buf = (char *)malloc(cap);
            while (*p != '\0' && *p != q) {
                if (q == '"' && *p == '\\' && p[1] != '\0') {
                    p++;
                    char esc = *p++;
                    char ch = esc;
                    if (esc == 'n') ch = '\n';
                    else if (esc == 'r') ch = '\r';
                    else if (esc == 't') ch = '\t';
                    if (o + 2 > cap) { cap *= 2; buf = (char *)realloc(buf, cap); }
                    buf[o++] = ch;
                } else {
                    if (o + 2 > cap) { cap *= 2; buf = (char *)realloc(buf, cap); }
                    buf[o++] = *p++;
                }
            }
            if (*p == q) p++;
            while (*p != '\0' && *p != '\n') p++;
            buf[o] = '\0';
            val = js_str_dup_len(buf, o);
            free(buf);
        } else {
            const char *vstart = p;
            while (*p != '\0' && *p != '\n' && *p != '\r' && *p != '#') p++;
            const char *vend = p;
            while (vend > vstart && (vend[-1] == ' ' || vend[-1] == '\t')) vend--;
            val = js_str_dup_len(vstart, (size_t)(vend - vstart));
            while (*p != '\0' && *p != '\n') p++;
        }

        if (key[0] != '\0') {
            char **slot = (char **)js_map_set_slot(m, (uint64_t)(uintptr_t)key);
            *slot = val;
        }
    }
    return m;
}

JSMimeType *js_util_mime_parse(const char *input) {
    JSMimeType *mt = (JSMimeType *)js_alloc((int64_t)sizeof(JSMimeType));
    const char *s = input ? input : "";
    while (*s == ' ' || *s == '\t') s++;
    const char *semi = strchr(s, ';');
    const char *end = semi ? semi : (s + strlen(s));
    while (end > s && (end[-1] == ' ' || end[-1] == '\t')) end--;
    const char *slash = memchr(s, '/', (size_t)(end - s));
    if (!slash || slash == s || slash + 1 >= end) {
        js_throw(js_error_new_named("TypeError", "Invalid MIME type"));
    }
    size_t tl = (size_t)(slash - s);
    size_t sl = (size_t)(end - slash - 1);
    char *tbuf = (char *)malloc(tl + 1);
    char *sbuf = (char *)malloc(sl + 1);
    for (size_t i = 0; i < tl; i++) tbuf[i] = (char)tolower((unsigned char)s[i]);
    tbuf[tl] = '\0';
    for (size_t i = 0; i < sl; i++) sbuf[i] = (char)tolower((unsigned char)slash[1 + i]);
    sbuf[sl] = '\0';
    mt->type = js_str_dup_len(tbuf, tl);
    mt->subtype = js_str_dup_len(sbuf, sl);
    free(tbuf);
    free(sbuf);
    mt->essence = js_string_concat(js_string_concat(mt->type, "/"), mt->subtype);
    return mt;
}

const char *js_util_mime_type(const JSMimeType *mt) { return mt->type; }
const char *js_util_mime_subtype(const JSMimeType *mt) { return mt->subtype; }
const char *js_util_mime_essence(const JSMimeType *mt) { return mt->essence; }
